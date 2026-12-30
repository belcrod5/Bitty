import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createAgentService as createBaseAgentService } from "../src/agent/agent-service.mjs";
import { createAgentWsConnection } from "../src/agent/agent-transport.mjs";
import { createClientStateStore } from "../src/client-state-store.mjs";
import { operationStore, sessionStore, startRequest, status } from "./agent-service-fixtures.mjs";

function createAgentService(options) {
  return createBaseAgentService({
    workspaceAdmission: { assertAllowed: async (_subjectId, cwd) => cwd },
    ...options,
  });
}

test("only the claimed first regular chat turn schedules a background title", async () => {
  const titleCalls = [];
  let releaseTitle;
  const titlePending = new Promise((resolve) => { releaseTitle = resolve; });
  const backend = {
    backendId: "test", getStatus: async () => status(), resolveSessionCwd: async () => "/workspace",
    async startTurn({ sessionRef, resolveSession, emit }) {
      if (!sessionRef) await resolveSession({ backendId: "test", nativeSessionId: "new-chat" });
      emit("turn.started", {});
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    onNewRegularSession: (payload) => { titleCalls.push(payload); return titlePending; },
  });
  const request = startRequest({ input: { blocks: [{ type: "text", text: "最初のメッセージ" }] } });
  const first = await service.startTurn(request, { subjectId: "user-1", regularChat: true });
  await first.completion;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(titleCalls, [{ sessionRef: { backendId: "test", nativeSessionId: "new-chat" }, input: "最初のメッセージ" }]);
  await service.startTurn(request, { subjectId: "user-1", regularChat: true });
  const resumed = await service.startTurn(startRequest({
    sessionRef: { backendId: "test", nativeSessionId: "new-chat" }, cwd: "", clientOperationId: "resumed",
  }), { subjectId: "user-1", regularChat: true });
  await resumed.completion;
  const background = await service.startTurn(startRequest({ clientOperationId: "scheduled" }), { subjectId: "user-1" });
  await background.completion;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(titleCalls.length, 1);
  releaseTitle();
});

test("resumed question actions keep their timestamp and accept results only from the UI consumer", async () => {
  let complete;
  const gate = new Promise((resolve) => { complete = resolve; });
  let nativeEmit;
  const responses = [];
  const backend = {
    backendId: "test", getStatus: async () => status(), resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      nativeEmit = emit;
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      emit("action.requested", { requestId: "question-1", kind: "user_input", decisions: ["result"],
        startedAtMs: 1000, input: { method: "item/tool/requestUserInput", params: { questions: [] } } });
      await gate;
      return { outcome: "completed" };
    },
    async respondToAction(response) {
      responses.push(response);
      nativeEmit("action.resolved", { requestId: response.requestId, outcome: "skipped" });
      complete();
    },
  };
  const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd });
  const run = await service.startTurn(startRequest(), { subjectId: "user-1" });
  await new Promise((resolve) => setImmediate(resolve));
  const consumer = {};
  const events = [];
  const subscription = service.subscribe(run.runId, { actionConsumerId: consumer, actionScope: "approval",
    onEvent: (event) => events.push(event) }, { subjectId: "user-1" });
  assert.equal(subscription.activeActions[0].startedAtMs, 1000);
  const response = { runId: run.runId, requestId: "question-1", decision: "result", result: { answers: {} } };
  await assert.rejects(service.respondToAction(response, { subjectId: "user-1", approvalResponder: true }),
    (error) => error.code === "action_expired");
  await service.respondToAction(response, { subjectId: "user-1", actionConsumerId: consumer });
  await run.completion;
  assert.equal(responses.length, 1);
  assert.deepEqual(responses[0].result, { answers: {} });
  assert.equal(events.filter((event) => event.type === "action.resolved").length, 1);
  subscription.unsubscribe();
});


test("active snapshots report only the owner's pending user input and refresh on changes", async () => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const sessionRef = { backendId: "test", nativeSessionId: "chat" };
  const owner = { subjectId: "owner" };
  let changes = 0;
  const service = createAgentService({ operationStore: operationStore(), sessionStore: sessionStore(), resolveCanonicalCwd: async (cwd) => cwd,
    onActiveSessionsChanged: () => { changes++; },
    backends: [{ backendId: "test", getStatus: async () => status(), resolveSessionCwd: async () => "/workspace",
      async startTurn({ emit, resolveSession }) {
        await resolveSession(sessionRef);
        emit("turn.started", {});
        started.resolve(emit);
        await finish.promise;
        return { outcome: "completed" };
      },
    }] });
  const run = await service.startTurn(startRequest(), owner);
  const emit = await started.promise;
  changes = 0;
  emit("action.requested", { requestId: "text", kind: "turn_input", blocking: false });
  assert.equal(service.getActiveRun(sessionRef, owner).waitingForAction, false);
  assert.deepEqual(await service.countActiveSessions({}, owner), { count: 0 });
  emit("action.resolved", { requestId: "text" });
  emit("action.requested", { requestId: "approve", kind: "approval" });
  assert.deepEqual(await service.countActiveSessions({}, owner), { count: 0 });
  assert.equal(service.hasActiveSessions(), true, "approval in an unregistered directory blocks restart");
  assert.equal(changes, 0);
  const pending = (blocking) => ({ count: 0, pendingUserInputSessions: [{ ...sessionRef, blocking }] });
  emit("action.requested", { requestId: "async", kind: "user_input", title: "Private", blocking: false });
  assert.equal(changes, 1);
  assert.equal(service.hasActiveSessions(), true);
  assert.deepEqual(await service.countActiveSessions({}, owner), pending(false), "unregistered cards are independent of the registered session count");
  assert.deepEqual(await service.countActiveSessions({}, { subjectId: "other" }), { count: 0 });
  emit("action.requested", { requestId: "sync", kind: "user_input" });
  assert.deepEqual(await service.countActiveSessions({}, owner), pending(true));
  emit("action.resolved", { requestId: "async" });
  assert.deepEqual(await service.countActiveSessions({}, owner), pending(true));
  changes = 0;
  emit("action.resolved", { requestId: "sync" });
  assert.equal(changes, 1);
  assert.deepEqual(await service.countActiveSessions({}, owner), { count: 0 });
  emit("action.requested", { requestId: "expired", kind: "user_input" });
  finish.resolve();
  await run.completion;
  assert.equal(service.hasActiveSessions(), false);
  assert.deepEqual(await service.countActiveSessions({}, owner), { count: 0 });
});

test("question subscribers share pending inputs across detach/resume without claiming tools or approvals", async () => {
  let finish, nativeEmit;
  const gate = new Promise((resolve) => { finish = resolve; });
  const responses = [];
  const service = createAgentService({ operationStore: operationStore(), sessionStore: sessionStore(), resolveCanonicalCwd: async (cwd) => cwd,
    backends: [{ backendId: "test", getStatus: async () => status(), resolveSessionCwd: async () => "/workspace",
      async startTurn({ emit, resolveSession }) {
        nativeEmit = emit; await resolveSession({ backendId: "test", nativeSessionId: "session-1" }); emit("turn.started", {});
        for (const kind of ["approval", "dynamic_tool", "user_input"]) emit("action.requested", { requestId: kind, kind,
          decisions: kind === "approval" ? ["allow", "deny"] : ["result"], startedAtMs: 1, input: { params: { questions: [] } } });
        await gate; return { outcome: "completed" };
      },
      async respondToAction(response) { responses.push(response); nativeEmit("action.resolved", { requestId: response.requestId, outcome: "completed" }); },
    }] });
  const run = await service.startTurn(startRequest(), { subjectId: "owner" });
  await new Promise((resolve) => setImmediate(resolve));
  const firstConsumer = {}, secondConsumer = {}, executingConsumer = {};
  const events = [];
  const first = service.subscribe(run.runId, { actionConsumerId: firstConsumer, actionScope: "user_input", onEvent: (event) => events.push(event) }, { subjectId: "owner" });
  const executor = service.subscribe(run.runId, { actionConsumerId: executingConsumer, actionScope: "all", onEvent() {} }, { subjectId: "owner" });
  assert.deepEqual(first.activeActions.map((action) => action.kind), ["user_input"]);
  assert.deepEqual(executor.activeActions.map((action) => action.kind).sort(), ["approval", "dynamic_tool", "user_input"]);
  const second = service.subscribe(run.runId, { actionConsumerId: secondConsumer, actionScope: "user_input", onEvent() {} }, { subjectId: "owner" });
  assert.deepEqual(second.activeActions.map((action) => action.requestId), ["user_input"]);
  nativeEmit("item.started", { itemId: "text", itemType: "assistant" });
  nativeEmit("content.delta", { itemId: "text", delta: "ongoing" });
  assert.equal(events.some((event) => event.type === "content.delta"), false);
  first.unsubscribe();
  const response = { runId: run.runId, requestId: "user_input", decision: "result", result: { answers: {} } };
  await assert.rejects(service.respondToAction(response, { subjectId: "other", actionConsumerId: secondConsumer }));
  await assert.rejects(service.respondToAction(response, { subjectId: "owner", actionConsumerId: firstConsumer }), (error) => error.code === "action_expired");
  await assert.rejects(service.respondToAction({ ...response, requestId: "approval", decision: "allow" }, { subjectId: "owner", actionConsumerId: secondConsumer }));
  const answered = await Promise.allSettled([service.respondToAction(response, { subjectId: "owner", actionConsumerId: secondConsumer }),
    service.respondToAction(response, { subjectId: "owner", actionConsumerId: executingConsumer })]);
  assert.equal(answered.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(responses.length, 1);
  assert.equal(service.subscribe(run.runId, { actionConsumerId: {}, actionScope: "user_input", onEvent() {} }, { subjectId: "owner" }).activeActions.length, 0);
  nativeEmit("action.requested", { requestId: "text", kind: "turn_input", decisions: ["result"], blocking: false });
  const input = { ...response, requestId: "text", result: { text: "continue" } };
  await assert.rejects(service.respondToAction(input, { subjectId: "owner", actionConsumerId: executingConsumer }));
  await service.respondToAction(input, { subjectId: "owner", actionConsumerId: secondConsumer });
  assert.deepEqual(responses.at(-1), input);
  second.unsubscribe(); executor.unsubscribe(); finish(); await run.completion;
});


test("emits one ordered lifecycle and resolves completion to the terminal payload", async () => {
  const activityCalls = [];
  const store = sessionStore();
  store.recordActivity = async (...args) => {
    activityCalls.push(args);
    return { status: "updated" };
  };
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      emit("item.started", { itemId: "item-1", itemType: "assistant" });
      emit("content.delta", { itemId: "item-1", contentIndex: 0, delta: "hello" });
      emit("item.completed", { itemId: "item-1", revision: 1 });
      return { outcome: "completed" };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-1",
    now: () => "2026-08-21T00:00:00.000Z",
    onRunEvent: (event) => {
      if (event.type === "turn.completed") assert.equal(activityCalls.length, 1);
    },
  });

  const run = await service.startTurn(startRequest(), { subjectId: "user-1" });
  const events = [];
  for await (const event of run.events) events.push(event);
  const result = await run.completion;

  assert.deepEqual(events.map((event) => event.type), [
    "turn.accepted",
    "session.resolved",
    "turn.started",
    "item.started",
    "content.delta",
    "item.completed",
    "turn.completed",
  ]);
  assert.deepEqual(events.map((event) => event.sequence), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(events.at(-1).payload, result);
  assert.deepEqual(result, {
    runId: "run-1",
    sessionRef: { backendId: "test", nativeSessionId: "session-1" },
    outcome: "completed",
  });
  assert.deepEqual(activityCalls, [[
    { backendId: "test", nativeSessionId: "session-1" },
    "/workspace",
    "2026-08-21T00:00:00.000Z",
  ]]);
  assert.throws(
    () => service.subscribe(run.runId, { afterSequence: Number.NaN, onEvent() {} }, { subjectId: "user-1" }),
    (error) => error.code === "turn_rejected",
  );
});

test("does not record Agent activity for interrupted or failed turns", async () => {
  const activityCalls = [];
  const store = sessionStore();
  store.recordActivity = async (...args) => {
    activityCalls.push(args);
    return { status: "updated" };
  };
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, input, resolveSession }) {
      await resolveSession({ backendId: "test", nativeSessionId: input.blocks[0].text });
      emit("turn.started", {});
      if (input.blocks[0].text === "failed") throw new Error("failed");
      return { outcome: "interrupted" };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  const interrupted = await service.startTurn(startRequest({
    input: { blocks: [{ type: "text", text: "interrupted" }] },
    clientOperationId: "interrupted-operation",
  }), { subjectId: "user-1" });
  const failed = await service.startTurn(startRequest({
    input: { blocks: [{ type: "text", text: "failed" }] },
    clientOperationId: "failed-operation",
  }), { subjectId: "user-1" });

  assert.equal((await interrupted.completion).outcome, "interrupted");
  assert.equal((await failed.completion).outcome, "failed");
  assert.deepEqual(activityCalls, []);
});

for (const { existing, terminal } of [
  { existing: true, terminal: "interrupted" },
  { existing: true, terminal: "failed" },
  { existing: false, terminal: "interrupted" },
  { existing: false, terminal: "failed" },
]) {
  test(`${existing ? "resumed" : "new"} ${terminal} turn exposes settings before completion`, async () => {
    const store = sessionStore();
    const sessionRef = { backendId: "test", nativeSessionId: existing ? "existing-session" : "new-session" };
    if (existing) await store.bind(sessionRef, "/workspace", "neutral");
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let settingsStored;
    const stored = new Promise((resolve) => { settingsStored = resolve; });
    if (existing) {
      const setSettings = store.setSettings;
      store.setSettings = async (...args) => {
        const result = await setSettings(...args);
        settingsStored();
        return result;
      };
    } else {
      const bind = store.bind;
      store.bind = async (...args) => {
        const result = await bind(...args);
        if (Object.hasOwn(args[3] || {}, "settings")) settingsStored();
        return result;
      };
    }
    const backend = {
      backendId: "test",
      defaultDiscoveredSessionMode: "neutral",
      getStatus: async () => ({
        ...status(),
        capabilities: {
          session: { list: true, history: { read: true } },
          model: { select: true, effort: true, effortOptions: ["low", "high"] },
        },
      }),
      resolveSessionCwd: async () => "/workspace",
      listSessions: async () => ({
        sessions: [{ sessionRef, modelId: "native-old", reasoningEffort: "low" }],
      }),
      readHistory: async () => ({ items: [], modelId: "native-old", reasoningEffort: "low" }),
      async startTurn({ emit, resolveSession }) {
        if (!existing) await resolveSession(sessionRef);
        emit("turn.started", {});
        await gate;
        if (terminal === "failed") {
          const error = new Error("native failed");
          error.nativeActivity = "stopped";
          throw error;
        }
        return { outcome: "interrupted" };
      },
    };
    const service = createAgentService({
      backends: [backend],
      operationStore: operationStore(),
      sessionStore: store,
      resolveCanonicalCwd: async (cwd) => cwd,
    });
    const run = await service.startTurn(startRequest({
      ...(existing ? { sessionRef } : {}),
      model: "selected-model",
      effort: "high",
    }), { subjectId: "user-1" });
    await stored;

    assert.deepEqual(await service.listSessions({ backendId: "test", cwd: "/workspace" }), {
      sessions: [{ sessionRef, modelId: "selected-model", reasoningEffort: "high" }],
    });
    assert.deepEqual(await service.readHistory({ sessionRef }), {
      items: [],
      modelId: "selected-model",
      reasoningEffort: "high",
      sessionRef,
      canonicalCwd: "/workspace",
      activeRun: null,
    });
    release();
    assert.equal((await run.completion).outcome, terminal);
    assert.equal((await store.getBinding(sessionRef)).reasoningEffort, "high");
  });
}

for (const existing of [true, false]) {
  test(`${existing ? "resumed" : "new"} turn fails before native start when settings persistence fails`, async () => {
    const store = sessionStore();
    const sessionRef = { backendId: "test", nativeSessionId: existing ? "existing-session" : "new-session" };
    if (existing) await store.bind(sessionRef, "/workspace", "neutral");
    let restorePersistence;
    if (existing) {
      const setSettings = store.setSettings;
      store.setSettings = async () => { throw new Error("settings disk write failed"); };
      restorePersistence = () => { store.setSettings = setSettings; };
    } else {
      const bind = store.bind;
      store.bind = async (...args) => {
        if (Object.hasOwn(args[3] || {}, "settings")) throw new Error("settings disk write failed");
        return await bind(...args);
      };
      restorePersistence = () => { store.bind = bind; };
    }
    let nativeStarts = 0;
    const backend = {
      backendId: "test",
      defaultDiscoveredSessionMode: "neutral",
      getStatus: async () => ({
        ...status(),
        capabilities: { model: { select: true, effort: true, effortOptions: ["high"] } },
      }),
      resolveSessionCwd: async () => "/workspace",
      async startTurn({ emit, resolveSession }) {
        if (!existing) await resolveSession(sessionRef);
        nativeStarts += 1;
        emit("turn.started", {});
        return { outcome: "completed" };
      },
    };
    const service = createAgentService({
      backends: [backend],
      operationStore: operationStore(),
      sessionStore: store,
      resolveCanonicalCwd: async (cwd) => cwd,
    });
    const run = await service.startTurn(startRequest({
      ...(existing ? { sessionRef } : {}),
      model: "selected-model",
      effort: "high",
    }), { subjectId: "user-1" });
    const result = await run.completion;
    assert.equal(result.outcome, "failed");
    assert.match(result.error.message, /settings disk write failed/);
    assert.equal(nativeStarts, 0);
    if (existing) {
      assert.equal((await store.getMode(sessionRef)).lease, null);
    } else {
      assert.equal(result.sessionRef, undefined);
      assert.equal(await store.getBinding(sessionRef), null);
      assert.equal(await store.getMode(sessionRef), null);
    }
    restorePersistence();
    const retry = await service.startTurn(startRequest({
      ...(existing ? { sessionRef } : {}),
      model: "selected-model",
      effort: "high",
      clientOperationId: "retry-operation",
    }), { subjectId: "user-1" });
    const retryResult = await retry.completion;
    assert.equal(retryResult.outcome, "completed");
    assert.deepEqual(retryResult.sessionRef, sessionRef);
    assert.equal((await store.getBinding(sessionRef)).reasoningEffort, "high");
    assert.equal(nativeStarts, 1);
  });
}

test("accepts a turn during an active compact and executes it after the lease is released", async () => {
  const store = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-1" };
  let releaseCompact;
  const compactGate = new Promise((resolve) => { releaseCompact = resolve; });
  let releaseFirstTurn;
  const firstTurnGate = new Promise((resolve) => { releaseFirstTurn = resolve; });
  const startedInputs = [];
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: {
        ...status().capabilities,
        operations: { compact: true },
        session: { history: { read: true } },
        model: { select: true, effort: true, effortOptions: ["high"] },
      },
    }),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, input }) {
      const text = input.blocks[0].text;
      startedInputs.push(text);
      emit("turn.started", {});
      if (text === "first") await firstTurnGate;
      emit("item.started", { itemId: "item-1", itemType: "assistant" });
      emit("item.completed", { itemId: "item-1", revision: 1 });
      return { outcome: "completed" };
    },
    async compactSession() {
      await compactGate;
      return { sessionRef, accepted: true };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
    compactLeasePollMs: 10,
    compactWaitTimeoutMs: 2000,
    now: () => "2026-08-22T00:00:00.000Z",
  });
  await store.bind(sessionRef, "/workspace", "neutral");

  const compactPromise = service.compactSession({ sessionRef });
  // compactがleaseを取るまで待つ
  while (!(await store.getMode(sessionRef))?.lease) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  // compact中の複数送信はsession_busyにならずFIFOで受理される
  const requests = ["first", "second", "third"].map((text, index) => startRequest({
    sessionRef,
    cwd: "",
    input: { blocks: [{ type: "text", text }] },
    model: `${text}-model`,
    effort: "high",
    clientOperationId: `operation-${index + 1}`,
  }));
  const runs = await Promise.all(requests.map((request) => service.startTurn(request, { subjectId: "user-1" })));
  assert.deepEqual(runs.map((run) => run.queued), [true, true, true]);
  const replayedFirst = await service.startTurn(requests[0], { subjectId: "user-1" });
  assert.equal(replayedFirst.runId, runs[0].runId);
  assert.equal(replayedFirst.queued, true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(startedInputs, []);
  assert.equal((await store.getBinding(sessionRef)).modelId, "third-model");

  releaseCompact();
  await compactPromise;
  while (startedInputs.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal((await store.getBinding(sessionRef)).modelId, "first-model");
  try {
    const replayedSecond = await service.startTurn(requests[1], { subjectId: "user-1" });
    assert.equal(replayedSecond.runId, runs[1].runId);
    assert.equal(replayedSecond.queued, true);
  } finally {
    releaseFirstTurn();
  }
  const results = await Promise.all(runs.map((run) => run.completion));
  assert.deepEqual(results.map((result) => result.outcome), ["completed", "completed", "completed"]);
  assert.deepEqual(startedInputs, ["first", "second", "third"]);
  assert.equal((await store.getBinding(sessionRef)).modelId, "third-model");
  // turn終了後はleaseが解放されている
  assert.equal((await store.getMode(sessionRef))?.lease, null);
});

test("interrupting a turn that waits for compaction settles it as interrupted", async () => {
  const store = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-1" };
  let releaseCompact;
  const compactGate = new Promise((resolve) => { releaseCompact = resolve; });
  const startedInputs = [];
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: {
        ...status().capabilities,
        operations: { compact: true },
        session: { history: { read: true } },
      },
    }),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, input }) {
      startedInputs.push(input.blocks[0].text);
      emit("turn.started", {});
      return { outcome: "completed" };
    },
    async compactSession() {
      await compactGate;
      return { sessionRef, accepted: true };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
    compactLeasePollMs: 10,
    compactWaitTimeoutMs: 2000,
    now: () => "2026-08-22T00:00:00.000Z",
  });
  await store.bind(sessionRef, "/workspace", "neutral");

  const compactPromise = service.compactSession({ sessionRef });
  while (!(await store.getMode(sessionRef))?.lease) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const [run, nextRun] = await Promise.all([
    service.startTurn(startRequest({ sessionRef, cwd: "", input: { blocks: [{ type: "text", text: "first" }] } }), { subjectId: "user-1" }),
    service.startTurn(startRequest({
      sessionRef,
      cwd: "",
      input: { blocks: [{ type: "text", text: "second" }] },
      clientOperationId: "operation-2",
    }), { subjectId: "user-1" }),
  ]);
  const reopened = await service.readHistory({ sessionRef }, { subjectId: "user-1" });
  assert.equal(reopened.activeRun.runId, run.runId);
  assert.equal(reopened.activeRun.state, "queued");
  assert.equal((await service.readHistory({ sessionRef }, { subjectId: "other" })).activeRun, null);
  await service.interrupt(run.runId, { subjectId: "user-1" });
  const result = await run.completion;
  assert.equal(result.outcome, "interrupted");
  assert.deepEqual(startedInputs, []);

  releaseCompact();
  await compactPromise;
  assert.equal((await nextRun.completion).outcome, "completed");
  assert.deepEqual(startedInputs, ["second"]);
});

test("a failed queued head releases the FIFO for the next turn", async () => {
  const store = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-1" };
  let releaseCompact;
  const compactGate = new Promise((resolve) => { releaseCompact = resolve; });
  const startedInputs = [];
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { ...status().capabilities, operations: { compact: true } },
    }),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, input }) {
      const text = input.blocks[0].text;
      startedInputs.push(text);
      if (text === "first") {
        const error = new Error("failed before native start");
        error.nativeActivity = "not_started";
        throw error;
      }
      emit("turn.started", {});
      return { outcome: "completed" };
    },
    async compactSession() {
      await compactGate;
      return { sessionRef, accepted: true };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
    compactLeasePollMs: 10,
    compactWaitTimeoutMs: 2000,
    now: () => "2026-08-22T00:00:00.000Z",
  });
  await store.bind(sessionRef, "/workspace", "neutral");

  const compactPromise = service.compactSession({ sessionRef });
  while (!(await store.getMode(sessionRef))?.lease) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const runs = await Promise.all(["first", "second"].map((text, index) => service.startTurn(startRequest({
    sessionRef,
    cwd: "",
    input: { blocks: [{ type: "text", text }] },
    clientOperationId: `operation-${index + 1}`,
  }), { subjectId: "user-1" })));

  releaseCompact();
  await compactPromise;
  const results = await Promise.all(runs.map((run) => run.completion));
  assert.deepEqual(results.map((result) => result.outcome), ["failed", "completed"]);
  assert.deepEqual(startedInputs, ["first", "second"]);
});

test("fails a queued turn with timeout when compaction never releases the lease", async () => {
  const store = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-1" };
  let releaseCompact;
  const compactGate = new Promise((resolve) => { releaseCompact = resolve; });
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { ...status().capabilities, operations: { compact: true } },
    }),
    resolveSessionCwd: async () => "/workspace",
    async startTurn() { return { outcome: "completed" }; },
    async compactSession() {
      await compactGate;
      return { sessionRef, accepted: true };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
    compactLeasePollMs: 10,
    compactWaitTimeoutMs: 50,
    now: () => "2026-08-22T00:00:00.000Z",
  });
  await store.bind(sessionRef, "/workspace", "neutral");

  const compactPromise = service.compactSession({ sessionRef });
  while (!(await store.getMode(sessionRef))?.lease) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const run = await service.startTurn(startRequest({ sessionRef, cwd: "" }), { subjectId: "user-1" });
  const result = await run.completion;
  assert.equal(result.outcome, "failed");
  assert.equal(result.error.code, "timeout");

  releaseCompact();
  await compactPromise;
});

test("fails a queued turn with session_busy when a non-compact holder takes the lease", async () => {
  const store = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-1" };
  let releaseCompact;
  const compactGate = new Promise((resolve) => { releaseCompact = resolve; });
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { ...status().capabilities, operations: { compact: true } },
    }),
    resolveSessionCwd: async () => "/workspace",
    async startTurn() { return { outcome: "completed" }; },
    async compactSession() {
      await compactGate;
      return { sessionRef, accepted: true };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
    compactLeasePollMs: 10,
    compactWaitTimeoutMs: 2000,
    now: () => "2026-08-22T00:00:00.000Z",
  });
  await store.bind(sessionRef, "/workspace", "neutral");

  const compactPromise = service.compactSession({ sessionRef });
  while (!(await store.getMode(sessionRef))?.lease) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const run = await service.startTurn(startRequest({ sessionRef, cwd: "" }), { subjectId: "user-1" });
  // compact leaseがcompact以外の保持者(通常run)に置き換わったら待機を打ち切る
  const mode = await store.getMode(sessionRef);
  mode.generation += 1;
  mode.lease = { generation: mode.generation, owner: "agent-service", runId: "agent_run_other", state: "active" };
  const result = await run.completion;
  assert.equal(result.outcome, "failed");
  assert.equal(result.error.code, "session_busy");

  releaseCompact();
  await compactPromise;
});

function listBackend(backendId, { sessions, listError, listSupported = true } = {}) {
  return {
    backendId,
    getStatus: async () => ({
      backendId,
      available: true,
      readiness: { ready: true },
      capabilities: { session: { list: listSupported } },
    }),
    resolveSessionCwd: async () => "/workspace",
    startTurn: async () => ({ outcome: "completed" }),
    listSessions: async () => {
      if (listError) throw listError;
      return { sessions };
    },
    readHistory: async () => ({ items: [] }),
  };
}

test("all-backends child query scopes each backend before paging and retains full rows", async (t) => {
  const calls = [];
  const items = [
    { backendId: "codex", id: "main-c", at: "2026-08-22T08:00:00.000Z" },
    { backendId: "claude", id: "main-l", at: "2026-08-22T07:00:00.000Z" },
    { backendId: "codex", id: "child-c", parent: "parent", at: "2026-08-22T06:00:00.000Z" },
    { backendId: "claude", id: "child-l", parent: "parent", at: "2026-08-22T05:00:00.000Z" },
    { backendId: "codex", id: "grandchild", parent: "child-c", at: "2026-08-22T04:00:00.000Z" },
    { backendId: "claude", id: "other", parent: "other-parent", at: "2026-08-22T03:00:00.000Z" },
  ];
  const backends = ["codex", "claude"].map((backendId) => ({
    ...listBackend(backendId, { sessions: [] }),
    listSessions: async ({ parentSessionRefs, cursor, limit }) => {
      calls.push({ backendId, parentSessionRefs });
      const parents = parentSessionRefs && new Set(parentSessionRefs.map((ref) => ref.nativeSessionId));
      const selected = items.filter((item) => item.backendId === backendId && (!parents || parents.has(item.parent)));
      const offset = Number(cursor || 0);
      const page = selected.slice(offset, offset + limit).map((item, index) => ({
        sessionRef: { backendId, nativeSessionId: item.id },
        ...(item.parent ? { parentSessionRef: { backendId, nativeSessionId: item.parent } } : {}),
        updatedAt: item.at, title: `title ${item.id}`, modelId: `${backendId}-model`,
        lastReadAt: "2026-08-21T00:00:00.000Z", isActive: item.id === "child-c",
        cursor: String(offset + index + 1),
      }));
      return { sessions: page, ...(offset + page.length < selected.length ? { cursor: String(offset + page.length) } : {}) };
    },
  }));
  const service = createAgentService({
    backends, operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  async function collect(parentSessionRefs) {
    const sessions = [];
    let cursor = "";
    let requests = 0;
    let bytes = 0;
    do {
      const page = await service.listSessions({ cwd: "/workspace", limit: 1, cursor, ...(parentSessionRefs ? { parentSessionRefs } : {}) });
      sessions.push(...page.sessions);
      requests += 1;
      bytes += Buffer.byteLength(JSON.stringify(page));
      cursor = page.cursor || "";
    } while (cursor);
    return { sessions, requests, bytes };
  }
  const original = await collect();
  calls.length = 0;
  const refs = ["codex", "claude"].map((backendId) => ({ backendId, nativeSessionId: "parent" }));
  const scoped = await collect(refs);
  assert.deepEqual(scoped.sessions, original.sessions.filter((item) => item.parentSessionRef?.nativeSessionId === "parent"));
  assert.deepEqual(scoped.sessions.map((item) => item.sessionRef.nativeSessionId), ["child-c", "child-l"]);
  assert.ok(calls.every(({ backendId, parentSessionRefs }) => parentSessionRefs.length === 1 && parentSessionRefs[0].backendId === backendId));
  assert.equal(original.requests, 6);
  assert.equal(scoped.requests, 2);
  assert.ok(scoped.requests < original.requests, `${scoped.requests} vs ${original.requests} pages`);
  assert.ok(scoped.bytes < original.bytes, `${scoped.bytes} vs ${original.bytes} serialized fixture bytes`);
  t.diagnostic(`mixed fixture: ${original.requests} pages/${original.bytes} bytes → ${scoped.requests} pages/${scoped.bytes} bytes`);
  const grandchildren = await collect([{ backendId: "codex", nativeSessionId: "child-c" }]);
  assert.deepEqual(grandchildren.sessions, original.sessions.filter((item) => item.parentSessionRef?.nativeSessionId === "child-c"));
  const multiple = await collect([...refs, { backendId: "codex", nativeSessionId: "child-c" }]);
  assert.deepEqual(multiple.sessions, original.sessions.filter((item) => ["parent", "child-c"].includes(item.parentSessionRef?.nativeSessionId)));
  assert.deepEqual((await collect([{ backendId: "codex", nativeSessionId: "missing" }])).sessions, []);
  assert.deepEqual((await collect()).sessions, original.sessions);
});

test("all-backends session list merges every listing backend by updatedAt and keeps partial failures diagnosable", async () => {
  const codexRef = { backendId: "codex", nativeSessionId: "codex-1" };
  const claudeRef = { backendId: "claude", nativeSessionId: "claude-1" };
  const codexSessions = [{ sessionRef: codexRef, updatedAt: "2026-08-22T02:00:00.000Z" }];
  const claudeSessions = [
    { sessionRef: claudeRef, updatedAt: "2026-08-22T03:00:00.000Z" },
    { sessionRef: { backendId: "claude", nativeSessionId: "claude-2" }, updatedAt: "2026-08-22T01:00:00.000Z" },
  ];
  const sessions = sessionStore();
  await sessions.bind(codexRef, "/workspace", "neutral");
  await sessions.bind(claudeRef, "/workspace", "neutral");
  (await sessions.getBinding(codexRef)).lastReadAt = "2026-08-22T04:00:00.000Z";
  (await sessions.getBinding(claudeRef)).lastReadAt = "2026-08-22T05:00:00.000Z";
  const service = createAgentService({
    backends: [
      listBackend("codex", { sessions: codexSessions }),
      listBackend("claude", { sessions: claudeSessions }),
      listBackend("nolist", { sessions: [], listSupported: false }),
    ],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const merged = await service.listSessions({ cwd: "/workspace" });
  assert.deepEqual(
    merged.sessions.map((session) => [session.sessionRef.nativeSessionId, session.lastReadAt]),
    [["claude-1", "2026-08-22T05:00:00.000Z"], ["codex-1", "2026-08-22T04:00:00.000Z"], ["claude-2", undefined]]);
  assert.equal(merged.errors, undefined);

  const scoped = await service.listSessions({ backendId: "codex", cwd: "/workspace" });
  assert.equal(scoped.sessions[0].lastReadAt, "2026-08-22T04:00:00.000Z");

  const failure = Object.assign(new Error("claude transcript scan failed"), { code: "history_unavailable" });
  const partialService = createAgentService({
    backends: [
      listBackend("codex", { sessions: codexSessions }),
      listBackend("claude", { listError: failure }),
    ],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const partial = await partialService.listSessions({ backendId: "all", cwd: "/workspace" });
  assert.deepEqual(partial.sessions.map((session) => session.sessionRef.nativeSessionId), ["codex-1"]);
  assert.deepEqual(partial.errors, [{
    code: "history_unavailable",
    backendId: "claude",
    retryable: false,
    message: "claude transcript scan failed",
  }]);
  const scopedPartial = await partialService.listSessions({
    backendId: "all", cwd: "/workspace",
    parentSessionRefs: [
      { backendId: "codex", nativeSessionId: "parent" },
      { backendId: "claude", nativeSessionId: "parent" },
    ],
  });
  assert.deepEqual(scopedPartial.sessions, partial.sessions);
  assert.deepEqual(scopedPartial.errors, partial.errors);

  const allFailedService = createAgentService({
    backends: [listBackend("claude", { listError: failure })],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  await assert.rejects(
    allFailedService.listSessions({ cwd: "/workspace" }),
    (error) => /transcript scan failed/.test(error.message),
  );

  await assert.rejects(
    service.listSessions({ cwd: "/workspace", cursor: "not-a-composite-cursor" }),
    (error) => error.code === "turn_rejected" && /cursor is invalid/.test(error.message),
  );
});

test("session lists mark the authenticated subject's active run as isActive", async () => {
  const sessionRef = { backendId: "test", nativeSessionId: "running-session" };
  const store = sessionStore();
  await store.bind(sessionRef, "/workspace", "neutral");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { ...status().capabilities, session: { list: true } },
    }),
    resolveSessionCwd: async () => "/workspace",
    listSessions: async () => ({
      sessions: [
        { sessionRef, updatedAt: "2026-08-28T00:00:00.000Z" },
        { sessionRef: { backendId: "test", nativeSessionId: "idle-session" }, updatedAt: "2026-08-28T00:00:00.000Z" },
        // Backendがnative観測(spawnされたsubagent等)で実行中と申告した項目は維持される
        { sessionRef: { backendId: "test", nativeSessionId: "native-active" }, updatedAt: "2026-08-28T00:00:00.000Z", isActive: true },
      ],
    }),
    readHistory: async () => ({ items: [] }),
    async startTurn({ emit }) {
      emit("turn.started", {});
      await gate;
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const run = await service.startTurn(startRequest({ sessionRef }), { subjectId: "user-1" });

  const listed = await service.listSessions({ backendId: "test", cwd: "/workspace" }, { subjectId: "user-1" });
  assert.deepEqual(
    listed.sessions.map((session) => [session.sessionRef.nativeSessionId, session.isActive === true]),
    [["running-session", true], ["idle-session", false], ["native-active", true]],
  );

  // 認証subjectが不明な呼び出しへはrun由来のactiveを出さない(Backend申告分は残る)
  const anonymous = await service.listSessions({ backendId: "test", cwd: "/workspace" });
  assert.equal(anonymous.sessions[0].isActive, undefined);
  assert.equal(anonymous.sessions[2].isActive, true);

  release();
  assert.equal((await run.completion).outcome, "completed");
  const after = await service.listSessions({ backendId: "test", cwd: "/workspace" }, { subjectId: "user-1" });
  assert.equal(after.sessions[0].isActive, undefined);
});

test("session list prefers revisioned read state over legacy session timestamps", async () => {
  const explicitRef = { backendId: "claude", nativeSessionId: "explicit" };
  const nativeRef = { backendId: "claude", nativeSessionId: "native" };
  const unboundRef = { backendId: "claude", nativeSessionId: "unbound" };
  const sessions = sessionStore();
  await sessions.bind(explicitRef, "/workspace", "neutral");
  (await sessions.getBinding(explicitRef)).lastReadAt = new Date(0).toISOString();
  sessions.setDirectoryLastReadAt("/workspace", "2026-08-25T01:00:00.000Z");
  const service = createAgentService({
    backends: [listBackend("claude", { sessions: [
      { sessionRef: explicitRef, updatedAt: "2026-08-25T02:00:00.000Z" },
      { sessionRef: nativeRef, updatedAt: "2026-08-25T02:00:00.000Z", lastReadAt: "2026-08-25T00:30:00.000Z" },
      { sessionRef: unboundRef, updatedAt: "2026-08-25T00:30:00.000Z" },
    ] })],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  const listed = await service.listSessions({ backendId: "claude", cwd: "/workspace" });
  assert.deepEqual(listed.sessions.map((session) => session.lastReadAt), [
    "2026-08-25T01:00:00.000Z",
    "2026-08-25T01:00:00.000Z",
    "2026-08-25T01:00:00.000Z",
  ]);
});

test("session state adopts the newer of binding activity and native updatedAt", async () => {
  const boundRef = { backendId: "claude", nativeSessionId: "bound" };
  const staleRef = { backendId: "claude", nativeSessionId: "stale-binding" };
  const sessions = sessionStore();
  await sessions.bind(boundRef, "/workspace", "neutral");
  await sessions.bind(staleRef, "/workspace", "neutral");
  // ターン完了時のrecordActivity相当。native側(rollout mtime由来)より新しい。
  (await sessions.getBinding(boundRef)).updatedAt = "2026-08-27T10:00:00.000Z";
  // 逆にnative側の方が新しいケース(binding記録後にrolloutが更新された)。
  (await sessions.getBinding(staleRef)).updatedAt = "2026-08-27T01:00:00.000Z";
  const service = createAgentService({
    backends: [listBackend("claude", { sessions: [
      { sessionRef: boundRef, updatedAt: "2026-08-27T09:00:00.000Z" },
      { sessionRef: staleRef, updatedAt: "2026-08-27T02:00:00.000Z" },
      { sessionRef: { backendId: "claude", nativeSessionId: "unbound" }, updatedAt: "2026-08-27T03:00:00.000Z" },
    ] })],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  const listed = await service.listSessions({ backendId: "claude", cwd: "/workspace" });
  assert.deepEqual(
    Object.fromEntries(listed.sessions.map((session) => [session.sessionRef.nativeSessionId, session.updatedAt])),
    {
      bound: "2026-08-27T10:00:00.000Z",
      "stale-binding": "2026-08-27T02:00:00.000Z",
      unbound: "2026-08-27T03:00:00.000Z",
    },
  );
});

test("all-scope snapshot tolerates one backend failure and fails only when all fail", async () => {
  const warnings = [];
  let codexFails = false;
  let claudeFails = true;
  const codex = listBackend("codex", { sessions: [] });
  const claude = listBackend("claude", { sessions: [] });
  codex.listSessionsForDirectories = async ({ cwds }) => {
    if (codexFails) throw new Error("codex listing failed");
    return { groups: cwds.map((cwd) => ({ cwd, sessions: [
      { sessionRef: { backendId: "codex", nativeSessionId: "codex-session" }, canonicalCwd: cwd },
    ] })) };
  };
  claude.listSessionsForDirectories = async ({ cwds }) => {
    if (claudeFails) throw new Error("claude listing failed");
    return { groups: cwds.map((cwd) => ({ cwd, sessions: [
      { sessionRef: { backendId: "claude", nativeSessionId: "claude-session" }, canonicalCwd: cwd },
    ] })) };
  };
  const service = createAgentService({
    backends: [codex, claude],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    log: { warn: (message) => warnings.push(String(message)) },
  });

  const snapshot = await service.listSessionSnapshot({ cwds: ["/workspace"] });
  assert.deepEqual(
    snapshot.groups[0].sessions.map((session) => session.sessionRef.backendId),
    ["codex"],
  );
  // 部分失敗の印: 消費側(Skiaボードingest)がウォーターマーク前進を
  // 見送れるよう、欠けているBackendを明示する。
  assert.equal(snapshot.partial, true);
  assert.deepEqual(snapshot.failedBackendIds, ["claude"]);
  assert.match(warnings.join("\n"), /session snapshot skipped backend=claude: claude listing failed/);

  // 全Backend成功時はpartialの印が付かない。
  claudeFails = false;
  const fullSnapshot = await service.listSessionSnapshot({ cwds: ["/workspace"] });
  assert.equal("partial" in fullSnapshot, false);
  assert.equal("failedBackendIds" in fullSnapshot, false);

  codexFails = true;
  claudeFails = true;
  await assert.rejects(
    service.listSessionSnapshot({ cwds: ["/workspace"] }),
    /listing failed/,
  );
});

test("logs run event observer failures instead of silently dropping them", async () => {
  const warnings = [];
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ resolveSession, emit }) {
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      return { outcome: "completed" };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-1",
    onRunEvent: async (event) => {
      if (event.type === "turn.completed") throw new Error("observer failed");
    },
    log: { warn: (message) => warnings.push(String(message)) },
  });

  const run = await service.startTurn(startRequest(), { subjectId: "user-1" });
  const result = await run.completion;
  assert.equal(result.outcome, "completed");
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(
    warnings.join("\n"),
    /run event observer failed type=turn\.completed run=run-1: observer failed/,
  );
});

test("multi-directory snapshot uses backend batch listing and fails closed", async () => {
  const calls = [];
  const backend = listBackend("claude", { sessions: [] });
  backend.listSessionsForDirectories = async (options) => {
    calls.push(options);
    return { groups: options.cwds.map((cwd, index) => ({
      cwd,
      sessions: [{
        sessionRef: { backendId: "claude", nativeSessionId: `session-${index}` },
        canonicalCwd: cwd,
        updatedAt: `2026-08-25T0${index + 1}:00:00.000Z`,
      }],
    })) };
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  const snapshot = await service.listSessionSnapshot({
    cwds: ["/one", "/two"],
    includeSubagents: false,
  });
  assert.deepEqual(calls, [{ cwds: ["/one", "/two"], includeSubagents: false }]);
  assert.deepEqual(snapshot.groups.map((group) => group.sessions[0].sessionRef.nativeSessionId), [
    "session-0",
    "session-1",
  ]);

  backend.listSessionsForDirectories = async () => { throw new Error("catalog failed"); };
  await assert.rejects(
    service.listSessionSnapshot({ cwds: ["/one", "/two"] }),
    /catalog failed/,
  );
});

test("active count includes unassigned main sessions across providers and follows managed runs", async () => {
  const codexRef = { backendId: "codex", nativeSessionId: "same-id" };
  const claudeRef = { backendId: "claude", nativeSessionId: "same-id" };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const codex = listBackend("codex", { sessions: [] });
  codex.listSessionsForDirectories = async () => { throw new Error("count must not scan catalogs"); };
  codex.listActiveSessions = () => [
    { sessionRef: codexRef, canonicalCwd: "/two" },
    { sessionRef: codexRef, canonicalCwd: "/two" },
    { sessionRef: { backendId: "codex", nativeSessionId: "child" }, canonicalCwd: "/two",
      parentSessionRef: codexRef },
  ];
  const claude = listBackend("claude", { sessions: [] });
  claude.getStatus = async () => ({ ...status(), backendId: "claude",
    capabilities: { ...status().capabilities, session: { list: true } } });
  claude.resolveSessionCwd = async () => "/one";
  claude.startTurn = async ({ emit }) => { emit("turn.started", {}); await gate; return { outcome: "completed" }; };
  claude.listSessionsForDirectories = async () => { throw new Error("count must not scan catalogs"); };
  const store = sessionStore();
  let registeredDirectories = ["/alias", "/one", "/two"];
  await store.bind(claudeRef, "/one", "neutral");
  const service = createAgentService({
    backends: [codex, claude], operationStore: operationStore(), sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
    getRegisteredDirectoryPaths: async () => registeredDirectories,
    workspaceAdmission: { assertAllowed: async (_subject, cwd) => cwd === "/alias" ? "/one" : cwd },
    listRawActiveSessions: () => [{ sessionRef: codexRef, canonicalCwd: "/two" }],
  });
  const context = { subjectId: "user-1" };
  assert.deepEqual(await service.countActiveSessions({}, context), { count: 1 });
  const run = await service.startTurn(startRequest({ backendId: "claude", cwd: "/one",
    sessionRef: claudeRef }), context);
  assert.deepEqual(await service.countActiveSessions({}, context), { count: 2 });
  registeredDirectories = ["/two"];
  assert.deepEqual(await service.countActiveSessions({}, context), { count: 1 });
  registeredDirectories = ["/one", "/two"];
  release();
  await run.completion;
  assert.deepEqual(await service.countActiveSessions({}, context), { count: 1 });
  registeredDirectories = [];
  assert.deepEqual(await service.countActiveSessions({}, context), { count: 0 });
});

test("active count uses registered canonical directories and ignores caller scope", async () => {
  const codex = listBackend("codex", { sessions: [] });
  codex.listSessionsForDirectories = async ({ cwds }) => ({ groups: cwds.map((cwd) => ({ cwd, sessions: [] })) });
  const claude = listBackend("claude", { sessions: [] });
  claude.listSessionsForDirectories = async () => { throw new Error("catalog failed"); };
  let resolutionFails = false;
  let allResolutionsFail = false;
  const service = createAgentService({
    backends: [codex, claude], operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => {
      if (allResolutionsFail) throw new Error("directory identity unavailable");
      if (resolutionFails && cwd === "missing") throw new Error("directory identity unavailable");
      if (cwd === "llm_root/test") return "/workspace/llm_root/test";
      return cwd === "missing" ? "/workspace/missing" : cwd;
    },
    getRegisteredDirectoryPaths: async () => ["llm_root/test", "missing"],
    workspaceAdmission: { assertAllowed: async () => { throw new Error("execution admission must not gate count"); } },
    listRawActiveSessions: () => [{ sessionRef: { backendId: "codex", nativeSessionId: "main" },
      canonicalCwd: "/workspace/llm_root/test" }],
    log: { warn() {} },
  });
  assert.deepEqual(await service.countActiveSessions({ cwds: ["/forbidden"] }, { subjectId: "user-1" }), { count: 1 });
  resolutionFails = true;
  assert.deepEqual(await service.countActiveSessions({}, { subjectId: "user-1" }), { count: 1 });
  allResolutionsFail = true;
  await assert.rejects(service.countActiveSessions({}, { subjectId: "user-1" }), /registered directories could not be resolved/);
  await assert.rejects(service.countActiveSessions({}, {}), /authenticated subject/);
});

test("shared active count adds owner executions independently of registered directories", async () => {
  let directories = ["/workspace"];
  let additional = 1;
  const backend = listBackend("codex", { sessions: [] });
  backend.listActiveSessions = () => [
    { sessionRef: { backendId: "codex", nativeSessionId: "delegate" }, canonicalCwd: "/workspace" },
    { sessionRef: { backendId: "codex", nativeSessionId: "child" }, canonicalCwd: "/workspace",
      parentSessionRef: { backendId: "codex", nativeSessionId: "delegate" } },
  ];
  const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    getRegisteredDirectoryPaths: async () => directories,
    getAdditionalActiveSessionCount: ({ subjectId }) => subjectId === "owner" ? additional : 0,
  });
  assert.deepEqual(await service.countActiveSessions({}, { subjectId: "owner" }), { count: 2 });
  directories = [];
  assert.deepEqual(await service.countActiveSessions({}, { subjectId: "owner" }), { count: 1 });
  assert.deepEqual(await service.countActiveSessions({}, { subjectId: "other" }), { count: 0 });
  additional = 0;
  assert.deepEqual(await service.countActiveSessions({}, { subjectId: "owner" }), { count: 0 });
  await assert.rejects(service.countActiveSessions({}, {}), /authenticated subject/);
});

test("active count WebSocket reads legacy relative directories from persisted client state", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "agent-active-count-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const clientState = createClientStateStore(path.join(directory, "client_state.json"));
  await clientState.mutate({ type: "directory.upsert", directory: {
    id: "relative", path: "llm_root/test", displayName: "Test",
  } });
  await clientState.mutate({ type: "directory.upsert", directory: {
    id: "stale", path: "missing", displayName: "Missing",
  } });
  const backend = listBackend("codex", { sessions: [] });
  backend.listActiveSessions = () => [{
    sessionRef: { backendId: "codex", nativeSessionId: "active-main" },
    canonicalCwd: "/workspace/llm_root/test",
  }];
  backend.listSessionsForDirectories = async () => { throw new Error("count must not read catalogs"); };
  const service = createAgentService({ backends: [backend], operationStore: operationStore(),
    sessionStore: sessionStore(),
    getRegisteredDirectoryPaths: clientState.getRegisteredDirectoryPaths,
    resolveCanonicalCwd: async (cwd) => {
      if (cwd === "llm_root/test") return "/workspace/llm_root/test";
      return cwd === "missing" ? "/workspace/missing" : cwd;
    },
    workspaceAdmission: { assertAllowed: async () => { throw new Error("execution admission cannot authorize count"); } },
  });
  const sent = [];
  const connection = createAgentWsConnection({ service, ws: {}, subjectId: "owner",
    workspaceAdmission: {}, sendEnvelope: (_ws, envelope) => sent.push(envelope) });
  assert.equal(connection.handleMessage({ channel: "agent", op: "sessions.active-count", requestId: "count-1" }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.at(-1).op, "sessions.active-count.result");
  assert.deepEqual(sent.at(-1).payload, { count: 1 });
  await clientState.mutate({ type: "directory.remove", id: "relative" });
  connection.handleMessage({ channel: "agent", op: "sessions.active-count", requestId: "count-2",
    payload: { cwds: ["/workspace/llm_root/test"] } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent.at(-1).payload, { count: 0 });
});

test("new unindexed sessions notify on admission, resolution, and settled completion", async () => {
  let resolveNative;
  let finishNative;
  const nativeStarted = new Promise((resolve) => { resolveNative = resolve; });
  const nativeFinish = new Promise((resolve) => { finishNative = resolve; });
  const backend = listBackend("codex", { sessions: [] });
  backend.getStatus = async () => ({ ...status(), backendId: "codex" });
  backend.startTurn = async ({ resolveSession, emit }) => {
    await nativeStarted;
    await resolveSession({ backendId: "codex", nativeSessionId: "new-session" });
    emit("turn.started", {});
    await nativeFinish;
    return { outcome: "completed" };
  };
  backend.listSessionsForDirectories = async () => { throw new Error("catalog is not ready"); };
  const notifications = [];
  let service;
  service = createAgentService({ backends: [backend], operationStore: operationStore(),
    sessionStore: sessionStore(), resolveCanonicalCwd: async (cwd) => cwd,
    getRegisteredDirectoryPaths: async () => ["/workspace"],
    onActiveSessionsChanged: () => { notifications.push(service.countActiveSessions({ cwds: ["/workspace"] }, { subjectId: "user-1" })); } });
  const run = await service.startTurn(startRequest({ backendId: "codex" }), { subjectId: "user-1" });
  assert.deepEqual(await service.countActiveSessions({ cwds: ["/workspace"] }, { subjectId: "user-1" }), { count: 1 });
  assert.deepEqual(await service.countActiveSessions({ cwds: ["/workspace"] }, { subjectId: "user-2" }), { count: 0 });
  resolveNative();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await service.countActiveSessions({ cwds: ["/workspace"] }, { subjectId: "user-1" }), { count: 1 });
  finishNative();
  await run.completion;
  assert.deepEqual(await Promise.all(notifications), [{ count: 1 }, { count: 1 }, { count: 0 }]);
});

test("active count excludes classified child runs before and after native resolution", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const childRef = { backendId: "claude", nativeSessionId: "agent-child" };
  const backend = listBackend("claude", { sessions: [] });
  backend.getStatus = async () => ({ ...status(), backendId: "claude" });
  backend.resolveSessionCwd = async () => "/workspace";
  backend.startTurn = async () => { await gate; return { outcome: "completed" }; };
  const store = sessionStore();
  await store.bind(childRef, "/workspace", "neutral");
  const service = createAgentService({ backends: [backend], operationStore: operationStore(),
    sessionStore: store, resolveCanonicalCwd: async (cwd) => cwd,
    getRegisteredDirectoryPaths: async () => ["/workspace"],
    isSubagentSession: (ref) => ref.nativeSessionId.startsWith("agent-"), });
  const run = await service.startTurn(startRequest({ backendId: "claude", sessionRef: childRef }), { subjectId: "user-1" });
  assert.deepEqual(await service.countActiveSessions({ cwds: ["/workspace"] }, { subjectId: "user-1" }), { count: 0 });
  release();
  await run.completion;
});

test("scoped session snapshot calls only the target backend", async () => {
  const calls = [];
  let codexFails = false;
  let claudeFails = true;
  const codex = listBackend("codex", { sessions: [] });
  const claude = listBackend("claude", { sessions: [] });
  codex.listSessionsForDirectories = async ({ cwds }) => {
    calls.push("codex");
    if (codexFails) throw new Error("codex listing failed");
    return { groups: cwds.map((cwd) => ({ cwd, sessions: [
      { sessionRef: { backendId: "codex", nativeSessionId: "codex-session" }, canonicalCwd: cwd },
    ] })) };
  };
  claude.listSessionsForDirectories = async ({ cwds }) => {
    calls.push("claude");
    if (claudeFails) throw new Error("claude listing failed");
    return { groups: cwds.map((cwd) => ({ cwd, sessions: [
      { sessionRef: { backendId: "claude", nativeSessionId: "claude-session" }, canonicalCwd: cwd },
    ] })) };
  };
  const service = createAgentService({
    backends: [codex, claude, listBackend("nolist", { sessions: [], listSupported: false })],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  const codexSnapshot = await service.listSessionSnapshot({ backendId: "codex", cwds: ["/workspace"] });
  assert.equal(codexSnapshot.groups[0].sessions[0].sessionRef.backendId, "codex");
  assert.deepEqual(calls, ["codex"]);

  codexFails = true;
  claudeFails = false;
  const claudeSnapshot = await service.listSessionSnapshot({ backendId: "claude", cwds: ["/workspace"] });
  assert.equal(claudeSnapshot.groups[0].sessions[0].sessionRef.backendId, "claude");
  assert.deepEqual(calls, ["codex", "claude"]);

  await assert.rejects(
    service.listSessionSnapshot({ backendId: "codex", cwds: ["/workspace"] }),
    /codex listing failed/,
  );
  await assert.rejects(
    service.listSessionSnapshot({ backendId: "missing", cwds: ["/workspace"] }),
    (error) => error.code === "backend_unavailable",
  );
  await assert.rejects(
    service.listSessionSnapshot({ backendId: "nolist", cwds: ["/workspace"] }),
    (error) => error.code === "capability_unsupported",
  );
});

test("session snapshot rejects malformed backend batch groups", async () => {
  let result;
  const backend = listBackend("codex", { sessions: [] });
  backend.listSessionsForDirectories = async () => result;
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const validGroups = () => [
    { cwd: "/one", sessions: [] },
    { cwd: "/two", sessions: [] },
  ];
  const invalidResults = [
    { groups: [{ cwd: "/one", sessions: [] }] },
    { groups: [{ cwd: "/one", sessions: [] }, { cwd: "/one", sessions: [] }] },
    { groups: [{ cwd: "/one", sessions: [] }, { cwd: "/unknown", sessions: [] }] },
    { groups: [{ cwd: "/one" }, validGroups()[1]] },
    { groups: [
      { cwd: "/one", sessions: [{
        sessionRef: { backendId: "claude", nativeSessionId: "wrong-provider" },
        canonicalCwd: "/one",
      }] },
      validGroups()[1],
    ] },
    { groups: [
      { cwd: "/one", sessions: [{
        sessionRef: { backendId: "codex", nativeSessionId: "wrong-cwd" },
        canonicalCwd: "/two",
      }] },
      validGroups()[1],
    ] },
  ];

  for (result of invalidResults) {
    await assert.rejects(
      service.listSessionSnapshot({ backendId: "codex", cwds: ["/one", "/two"] }),
      (error) => error.code === "protocol_error",
    );
  }
});

test("all-backends paging re-queries only backends that returned a cursor", async () => {
  const calls = [];
  function pagingBackend(backendId, pagesByCursor) {
    return {
      backendId,
      getStatus: async () => ({
        backendId,
        available: true,
        readiness: { ready: true },
        capabilities: { session: { list: true } },
      }),
      resolveSessionCwd: async () => "/workspace",
      startTurn: async () => ({ outcome: "completed" }),
      listSessions: async ({ cursor }) => {
        calls.push({ backendId, cursor: String(cursor || "") });
        return pagesByCursor[String(cursor || "")];
      },
      readHistory: async () => ({ items: [] }),
    };
  }
  const service = createAgentService({
    backends: [
      pagingBackend("codex", {
        "": {
          sessions: [{ sessionRef: { backendId: "codex", nativeSessionId: "codex-1" }, updatedAt: "2026-08-22T04:00:00.000Z" }],
          cursor: "codex-p2",
        },
        "codex-p2": {
          sessions: [{ sessionRef: { backendId: "codex", nativeSessionId: "codex-2" }, updatedAt: "2026-08-22T02:00:00.000Z" }],
        },
      }),
      pagingBackend("claude", {
        "": {
          sessions: [{ sessionRef: { backendId: "claude", nativeSessionId: "claude-1" }, updatedAt: "2026-08-22T03:00:00.000Z" }],
        },
      }),
    ],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    now: () => "2026-08-22T00:00:00.000Z",
  });

  // 項目別cursorが無いBackendは全体カット対象外(従来の合成のまま)
  const page1 = await service.listSessions({ cwd: "/workspace", limit: 1 });
  assert.deepEqual(page1.sessions.map((session) => session.sessionRef.nativeSessionId), ["codex-1", "claude-1"]);
  assert.ok(page1.cursor);

  const page2 = await service.listSessions({ cwd: "/workspace", limit: 1, cursor: page1.cursor });
  assert.deepEqual(page2.sessions.map((session) => session.sessionRef.nativeSessionId), ["codex-2"]);
  assert.equal(page2.cursor, undefined);
  // cursorを返さなかった(=出し切った)Backendを2ページ目で先頭から再列挙しない
  assert.deepEqual(calls, [
    { backendId: "codex", cursor: "" },
    { backendId: "claude", cursor: "" },
    { backendId: "codex", cursor: "codex-p2" },
  ]);
});

function keysetBackend(backendId, pagesByCursor) {
  const item = (id, updatedAt) => ({
    sessionRef: { backendId, nativeSessionId: id },
    updatedAt,
    cursor: `${backendId}@${id}`,
  });
  return {
    backend: {
      backendId,
      getStatus: async () => ({
        backendId,
        available: true,
        readiness: { ready: true },
        capabilities: { session: { list: true } },
      }),
      resolveSessionCwd: async () => "/workspace",
      startTurn: async () => ({ outcome: "completed" }),
      listSessions: async ({ cursor }) => pagesByCursor[String(cursor || "")],
      readHistory: async () => ({ items: [] }),
    },
    item,
  };
}

test("session listings use shared title overrides after paging and keep provider identities separate", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "agent-session-titles-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const clientState = createClientStateStore(path.join(directory, "client_state.json"));
  await clientState.mutate({ type: "session.set", backendId: "codex", sessionId: "same", title: "テスト①" });
  await clientState.mutate({ type: "session.set", backendId: "claude", sessionId: "same", markerColor: "red" });

  const codex = keysetBackend("codex", {});
  const claude = keysetBackend("claude", {});
  const c1 = { ...codex.item("same", "2026-08-22T04:00:00.000Z"), title: "こんにちは" };
  const c2 = { ...codex.item("later", "2026-08-22T02:00:00.000Z"), title: "Later native" };
  const l1 = { ...claude.item("same", "2026-08-22T03:00:00.000Z"), title: "Claude native" };
  codex.backend.listSessions = async ({ cursor }) => ({
    "": { sessions: [c1, c2] },
    "codex@same": { sessions: [c2] },
  })[String(cursor || "")];
  claude.backend.listSessions = async () => ({ sessions: [l1] });

  const lookedUp = [];
  const service = createAgentService({
    backends: [codex.backend, claude.backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    getSessionTitles: async (refs) => {
      lookedUp.push(refs);
      return clientState.getSessionTitles(refs);
    },
  });

  const first = await service.listSessions({ cwd: "/workspace", limit: 1 });
  assert.deepEqual(first.sessions.map(({ sessionRef, title }) => [sessionRef.backendId, sessionRef.nativeSessionId, title]), [
    ["codex", "same", "テスト①"],
  ]);
  const second = await service.listSessions({ cwd: "/workspace", limit: 1, cursor: first.cursor });
  assert.deepEqual(second.sessions.map(({ sessionRef, title }) => [sessionRef.backendId, sessionRef.nativeSessionId, title]), [
    ["claude", "same", "Claude native"],
  ]);
  const third = await service.listSessions({ cwd: "/workspace", limit: 1, cursor: second.cursor });
  assert.deepEqual(third.sessions.map(({ sessionRef, title }) => [sessionRef.backendId, sessionRef.nativeSessionId, title]), [
    ["codex", "later", "Later native"],
  ]);
  assert.equal(third.cursor, undefined);
  assert.deepEqual(lookedUp.map((refs) => refs.map((ref) => ref.nativeSessionId)), [["same"], ["same"], ["later"]]);

  const scoped = await service.listSessions({ backendId: "codex", cwd: "/workspace" });
  assert.deepEqual(scoped.sessions.map((session) => session.title), ["テスト①", "Later native"]);
  await clientState.mutate({ type: "session.set", backendId: "claude", sessionId: "same", title: "Claude shared" });
  const claudeScoped = await service.listSessions({ backendId: "claude", cwd: "/workspace" });
  assert.equal(claudeScoped.sessions[0].title, "Claude shared");
  await clientState.mutate({ type: "session.set", backendId: "codex", sessionId: "same", title: "" });
  const cleared = await service.listSessions({ backendId: "codex", cwd: "/workspace" });
  assert.equal(cleared.sessions[0].title, "こんにちは");
});

test("all-backends first page is the global top-limit; deferred items arrive on later pages", async () => {
  const codex = keysetBackend("codex", {});
  const claude = keysetBackend("claude", {});
  // codex: c1(04:00) > c2(02:00)、claude: l1(03:00) > l2(01:00)
  const c1 = codex.item("c1", "2026-08-22T04:00:00.000Z");
  const c2 = codex.item("c2", "2026-08-22T02:00:00.000Z");
  const l1 = claude.item("l1", "2026-08-22T03:00:00.000Z");
  const l2 = claude.item("l2", "2026-08-22T01:00:00.000Z");
  Object.assign(codex.backend, {
    listSessions: async ({ cursor }) => ({
      "": { sessions: [c1, c2] },
      "codex@c1": { sessions: [c2] },
    })[String(cursor || "")],
  });
  Object.assign(claude.backend, {
    listSessions: async ({ cursor }) => ({
      "": { sessions: [l1, l2] },
      "claude@l1": { sessions: [l2] },
    })[String(cursor || "")],
  });
  const service = createAgentService({
    backends: [codex.backend, claude.backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    now: () => "2026-08-22T00:00:00.000Z",
  });

  const page1 = await service.listSessions({ cwd: "/workspace", limit: 2 });
  // 全体の新しい順トップ2だけを返す(古いl2やc2が新しい未返却項目より先に出ない)
  assert.deepEqual(page1.sessions.map((session) => session.sessionRef.nativeSessionId), ["c1", "l1"]);
  assert.equal(page1.sessions.every((session) => !("cursor" in session)), true);
  assert.ok(page1.cursor);

  const page2 = await service.listSessions({ cwd: "/workspace", limit: 2, cursor: page1.cursor });
  assert.deepEqual(page2.sessions.map((session) => session.sessionRef.nativeSessionId), ["c2", "l2"]);
  assert.equal(page2.cursor, undefined);
});

test("all-backends cut keeps a fully deferred backend at its current position", async () => {
  const codex = keysetBackend("codex", {});
  const claude = keysetBackend("claude", {});
  const c1 = codex.item("c1", "2026-08-22T10:00:00.000Z");
  const c2 = codex.item("c2", "2026-08-22T09:00:00.000Z");
  const l1 = claude.item("l1", "2026-08-22T05:00:00.000Z");
  const claudeCalls = [];
  Object.assign(codex.backend, {
    listSessions: async () => ({ sessions: [c1, c2] }),
  });
  Object.assign(claude.backend, {
    listSessions: async ({ cursor }) => {
      claudeCalls.push(String(cursor || ""));
      return { sessions: [l1] };
    },
  });
  const service = createAgentService({
    backends: [codex.backend, claude.backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    now: () => "2026-08-22T00:00:00.000Z",
  });

  const page1 = await service.listSessions({ cwd: "/workspace", limit: 2 });
  assert.deepEqual(page1.sessions.map((session) => session.sessionRef.nativeSessionId), ["c1", "c2"]);
  assert.ok(page1.cursor);

  // codexは出し切ったので再照会されず、claudeは先頭位置のまま2ページ目で返る
  const page2 = await service.listSessions({ cwd: "/workspace", limit: 2, cursor: page1.cursor });
  assert.deepEqual(page2.sessions.map((session) => session.sessionRef.nativeSessionId), ["l1"]);
  assert.equal(page2.cursor, undefined);
  assert.deepEqual(claudeCalls, ["", ""]);
});

test("all-backends paging carries a temporarily failing backend forward and retries it on the next page", async () => {
  const codex = keysetBackend("codex", {});
  const claude = keysetBackend("claude", {});
  const c1 = codex.item("c1", "2026-08-22T10:00:00.000Z");
  const c2 = codex.item("c2", "2026-08-22T09:00:00.000Z");
  const c3 = codex.item("c3", "2026-08-22T08:00:00.000Z");
  const l1 = claude.item("l1", "2026-08-22T07:00:00.000Z");
  Object.assign(codex.backend, {
    listSessions: async ({ cursor }) => ({
      "": { sessions: [c1], cursor: "codex@c1" },
      "codex@c1": { sessions: [c2], cursor: "codex@c2" },
      "codex@c2": { sessions: [c3] },
    })[String(cursor || "")],
  });
  let claudeFailsOnce = false;
  const claudeCalls = [];
  Object.assign(claude.backend, {
    listSessions: async ({ cursor }) => {
      claudeCalls.push(String(cursor || ""));
      if (claudeFailsOnce) {
        claudeFailsOnce = false;
        throw Object.assign(new Error("claude transcript scan failed"), { code: "history_unavailable" });
      }
      return { sessions: [l1] };
    },
  });
  const service = createAgentService({
    backends: [codex.backend, claude.backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    now: () => "2026-08-22T00:00:00.000Z",
  });

  const page1 = await service.listSessions({ cwd: "/workspace", limit: 1 });
  assert.deepEqual(page1.sessions.map((session) => session.sessionRef.nativeSessionId), ["c1"]);

  // 2ページ目でclaudeが一時失敗しても、複合cursorから脱落せず次ページで再試行される
  claudeFailsOnce = true;
  const page2 = await service.listSessions({ cwd: "/workspace", limit: 1, cursor: page1.cursor });
  assert.deepEqual(page2.sessions.map((session) => session.sessionRef.nativeSessionId), ["c2"]);
  assert.equal(page2.errors?.[0]?.backendId, "claude");
  assert.ok(page2.cursor);

  const page3 = await service.listSessions({ cwd: "/workspace", limit: 1, cursor: page2.cursor });
  assert.deepEqual(page3.sessions.map((session) => session.sessionRef.nativeSessionId), ["c3"]);
  assert.equal(page3.errors, undefined);
  assert.ok(page3.cursor);

  const page4 = await service.listSessions({ cwd: "/workspace", limit: 1, cursor: page3.cursor });
  assert.deepEqual(page4.sessions.map((session) => session.sessionRef.nativeSessionId), ["l1"]);
  // claudeは毎ページ先頭位置("")のまま再試行されている
  assert.deepEqual(claudeCalls, ["", "", "", ""]);
});

test("single-backend scope strips per-item cursors from the wire like the all-backends scope", async () => {
  const codex = keysetBackend("codex", {});
  const c1 = codex.item("c1", "2026-08-22T10:00:00.000Z");
  Object.assign(codex.backend, {
    listSessions: async () => ({ sessions: [c1], cursor: "codex@c1" }),
  });
  const service = createAgentService({
    backends: [codex.backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    now: () => "2026-08-22T00:00:00.000Z",
  });

  const page = await service.listSessions({ backendId: "codex", cwd: "/workspace", limit: 1 });
  assert.deepEqual(page.sessions.map((session) => session.sessionRef.nativeSessionId), ["c1"]);
  assert.equal(page.sessions.every((session) => !("cursor" in session)), true);
  assert.equal(page.cursor, "codex@c1");
});

test("deduplicates a client operation and rejects conflicting reuse", async () => {
  let starts = 0;
  let settingWrites = 0;
  let release;
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      starts += 1;
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      await new Promise((resolve) => { release = resolve; });
      return { outcome: "completed" };
    },
  };
  const store = sessionStore();
  const bind = store.bind;
  const setSettings = store.setSettings;
  store.setSettings = async (...args) => {
    settingWrites += 1;
    return await setSettings(...args);
  };
  store.bind = async (...args) => {
    if (Object.hasOwn(args[3] || {}, "settings")) settingWrites += 1;
    return await bind(...args);
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-1",
  });

  const first = await service.startTurn(startRequest(), { subjectId: "user-1" });
  const duplicate = await service.startTurn(startRequest(), { subjectId: "user-1" });
  assert.equal(duplicate.runId, first.runId);
  assert.equal(starts, 1);
  await assert.rejects(
    service.startTurn(startRequest({ input: { blocks: [{ type: "text", text: "different" }] } }), { subjectId: "user-1" }),
    (error) => error.code === "operation_conflict",
  );
  release();
  await first.completion;
  assert.equal(settingWrites, 1);
});

test("linearizes interrupt before a later backend success", async () => {
  let release;
  let interrupted = false;
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      await new Promise((resolve) => { release = resolve; });
      return { outcome: "completed" };
    },
    async interrupt() {
      interrupted = true;
      release();
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-1",
  });
  const run = await service.startTurn(startRequest(), { subjectId: "user-1" });
  await new Promise((resolve) => setImmediate(resolve));
  await service.interrupt(run.runId, { subjectId: "user-1" });
  const result = await run.completion;
  assert.equal(interrupted, true);
  assert.equal(result.outcome, "interrupted");
});

test("serializes admission so concurrent operations cannot start the same native session", async () => {
  let starts = 0;
  let release;
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit }) {
      starts += 1;
      emit("turn.started", {});
      await new Promise((resolve) => { release = resolve; });
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: (() => {
      let id = 0;
      return () => `run-${++id}`;
    })(),
  });
  const sessionRef = { backendId: "test", nativeSessionId: "session-1" };
  const firstPromise = service.startTurn(startRequest({ sessionRef, cwd: "", clientOperationId: "operation-1" }), {
    subjectId: "user-1",
  });
  const secondPromise = service.startTurn(startRequest({ sessionRef, cwd: "", clientOperationId: "operation-2" }), {
    subjectId: "user-1",
  });
  const first = await firstPromise;
  await assert.rejects(secondPromise, (error) => error.code === "session_busy");
  assert.equal(starts, 1);
  release();
  await first.completion;

  // busyで拒否された新規operationIdはclaimされておらず、session解放後に再利用できる。
  const retried = await service.startTurn(startRequest({ sessionRef, cwd: "", clientOperationId: "operation-2" }), {
    subjectId: "user-1",
  });
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.equal((await retried.completion).outcome, "completed");
  assert.equal(starts, 2);
});

test("resolves active actions before the terminal event", async () => {
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      emit("action.requested", { requestId: "approval-1", kind: "approval", decisions: ["allow", "deny"] });
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-1",
  });
  const run = await service.startTurn(startRequest(), { subjectId: "user-1" });
  const types = [];
  for await (const event of run.events) types.push(event.type);
  assert.deepEqual(types.slice(-3), ["action.requested", "action.resolved", "turn.completed"]);
});

test("rejects allow_for_session when the active action did not advertise it", async () => {
  let release;
  let emitAction;
  const actionGate = new Promise((resolve) => { emitAction = resolve; });
  let actionReady;
  const actionWasRequested = new Promise((resolve) => { actionReady = resolve; });
  let backendResponses = 0;
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      await actionGate;
      emit("action.requested", { requestId: "approval-1", kind: "approval", decisions: ["allow", "deny"] });
      actionReady();
      await new Promise((resolve) => { release = resolve; });
      return { outcome: "completed" };
    },
    async respondToAction() { backendResponses += 1; },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-unadvertised-decision",
  });
  const run = await service.startTurn(startRequest(), { subjectId: "user-1" });
  const subscription = service.subscribe(run.runId, {
    onEvent() {},
    actionConsumerId: "consumer-1",
    actionScope: "approval",
  }, { subjectId: "user-1" });
  emitAction();
  await actionWasRequested;
  await assert.rejects(
    service.respondToAction(
      { runId: run.runId, requestId: "approval-1", decision: "allow_for_session" },
      { subjectId: "user-1", actionConsumerId: "consumer-1" },
    ),
    (error) => error.code === "turn_rejected" && /not supported/.test(error.message),
  );
  assert.equal(backendResponses, 0);
  subscription.unsubscribe();
  release();
  await run.completion;
});

test("an authenticated push responder races the current approval consumer without bypassing action validation", async () => {
  let emitAction;
  const actionGate = new Promise((resolve) => { emitAction = resolve; });
  let release;
  let actionReady;
  const actionWasRequested = new Promise((resolve) => { actionReady = resolve; });
  const backendResponses = [];
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      await actionGate;
      emit("action.requested", { requestId: "approval-1", kind: "approval", decisions: ["allow", "deny"] });
      actionReady();
      await new Promise((resolve) => { release = resolve; });
      return { outcome: "completed" };
    },
    async respondToAction(response) { backendResponses.push(response); },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-push-approval",
  });
  const run = await service.startTurn(startRequest(), { subjectId: "user-1" });
  const subscription = service.subscribe(run.runId, {
    onEvent() {},
    actionConsumerId: "ui-consumer",
    actionScope: "approval",
  }, { subjectId: "user-1" });
  emitAction();
  await actionWasRequested;

  await assert.rejects(
    service.respondToAction(
      { runId: run.runId, requestId: "approval-1", decision: "allow" },
      { subjectId: "user-1" },
    ),
    (error) => error.code === "action_expired",
  );
  await assert.rejects(
    service.respondToAction(
      { runId: run.runId, requestId: "approval-1", decision: "allow" },
      { subjectId: "user-1", actionConsumerId: "other-consumer" },
    ),
    (error) => error.code === "action_expired",
  );
  await service.respondToAction(
    { runId: run.runId, requestId: "approval-1", decision: "allow" },
    { subjectId: "user-1", approvalResponder: true },
  );
  assert.equal(backendResponses.length, 1);

  subscription.unsubscribe();
  release();
  await run.completion;
});

test("observes every published event once without subscribers or replay", async () => {
  const observed = [];
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      await resolveSession({ backendId: "test", nativeSessionId: "session-1" });
      emit("turn.started", {});
      emit("action.requested", { requestId: "approval-1", kind: "approval", decisions: ["allow", "deny"] });
      assert.equal(observed.at(-1)?.type, "action.requested");
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-observed",
    onRunEvent: (event) => { observed.push(event); },
  });
  const run = await service.startTurn(startRequest(), { subjectId: "user-1" });
  await run.completion;
  const observedCount = observed.length;
  service.subscribe(run.runId, { onEvent() {} }, { subjectId: "user-1" }).unsubscribe();
  assert.equal(observed.length, observedCount);
  assert.deepEqual(observed.map((event) => event.type), [
    "turn.accepted", "session.resolved", "turn.started", "action.requested", "action.resolved", "turn.completed",
  ]);
});

test("isolates synchronous and asynchronous observer failures from run execution", async () => {
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit }) {
      emit("turn.started", {});
      emit("provider.event", { backendId: "test", nativeType: "async-failure", data: {} });
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    onRunEvent(event) {
      if (event.type === "turn.accepted") throw new Error("sync observer failure");
      if (event.type === "provider.event") return Promise.reject(new Error("async observer failure"));
    },
  });
  const run = await service.startTurn(startRequest({
    sessionRef: { backendId: "test", nativeSessionId: "session-1" },
  }), { subjectId: "user-1" });
  assert.equal((await run.completion).outcome, "completed");
  await new Promise((resolve) => setImmediate(resolve));
});

test("recovers an old-process lease before admitting a resumed turn", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-recovery" };
  await sessions.bind(sessionRef, "/workspace", "neutral");
  const acquired = await sessions.acquire({ sessionRef, mode: "neutral", owner: "old", runId: "old-run" });
  await sessions.settle(sessionRef, acquired.lease.generation, "recovering");
  let recoveryCount = 0;
  const backend = {
    backendId: "test",
    defaultDiscoveredSessionMode: "neutral",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    recoverSession: async ({ lease }) => {
      recoveryCount += 1;
      assert.equal(lease.state, "recovering");
      return { nativeActivity: "stopped" };
    },
    async startTurn({ emit }) {
      emit("turn.started", { nativeTurnId: "turn-recovered" });
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const run = await service.startTurn(startRequest({
    sessionRef,
    cwd: "/workspace",
    clientOperationId: "recover-operation",
  }), { subjectId: "subject" });
  assert.equal((await run.completion).outcome, "completed");
  assert.equal(recoveryCount, 1);
  assert.equal((await sessions.getMode(sessionRef)).lease, null);
});

test("canonicalizes a discovered session cwd before binding it", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-discovered" };
  const backend = {
    backendId: "test",
    defaultDiscoveredSessionMode: "neutral",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace-link",
    async startTurn({ emit }) {
      emit("turn.started", {});
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd === "/workspace-link" ? "/workspace-real" : cwd,
  });

  const run = await service.startTurn(startRequest({
    sessionRef,
    cwd: "",
    clientOperationId: "discover-operation",
  }), { subjectId: "subject" });

  assert.equal((await run.completion).outcome, "completed");
  assert.equal((await sessions.getBinding(sessionRef)).canonicalCwd, "/workspace-real");
});

test("history returns native cwd and repairs an idle raw stale binding", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-history" };
  await sessions.bind(sessionRef, "/stale-workspace", "raw");
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { session: { history: { read: true } } },
    }),
    resolveSessionCwd: async () => "/workspace-link",
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd === "/workspace-link" ? "/workspace-real" : cwd,
  });

  const page = await service.readHistory({ sessionRef });

  assert.equal(page.canonicalCwd, "/workspace-real");
  assert.deepEqual(page.sessionRef, sessionRef);
  assert.equal((await sessions.getBinding(sessionRef)).canonicalCwd, "/workspace-real");
});

test("history exposes only the authenticated subject's active neutral run", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-active" };
  await sessions.bind(sessionRef, "/workspace", "neutral");
  let finishTurn;
  const turnGate = new Promise((resolve) => { finishTurn = resolve; });
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { ...status().capabilities, session: { history: { read: true } } },
    }),
    resolveSessionCwd: async () => "/workspace",
    readHistory: async () => ({ items: [] }),
    async startTurn({ emit }) {
      emit("turn.started", {});
      await turnGate;
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
    generateRunId: () => "run-active",
    now: () => "2026-08-23T00:00:00.000Z",
  });

  const run = await service.startTurn(startRequest({ sessionRef, cwd: "" }), { subjectId: "owner" });
  await new Promise((resolve) => setImmediate(resolve));
  const owned = await service.readHistory({ sessionRef }, { subjectId: "owner" });
  const foreign = await service.readHistory({ sessionRef }, { subjectId: "other" });

  assert.deepEqual(owned.activeRun, {
    runId: "run-active",
    sessionRef,
    state: "running",
    startedAt: "2026-08-23T00:00:00.000Z",
    updatedAt: "2026-08-23T00:00:00.000Z",
    waitingForAction: false,
  });
  assert.equal(foreign.activeRun, null);

  finishTurn();
  await run.completion;
  assert.equal((await service.readHistory({ sessionRef }, { subjectId: "owner" })).activeRun, null);
});

test("a claimed dynamic action stays orphaned and stoppable after its consumer disconnects", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-actions" };
  await sessions.bind(sessionRef, "/workspace", "neutral");
  let finishTurn;
  let emitAction;
  const turnGate = new Promise((resolve) => { finishTurn = resolve; });
  const backendResponses = [];
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit }) {
      emitAction = emit;
      emit("turn.started", {});
      emit("action.requested", {
        requestId: "approval-1",
        kind: "permission",
        decisions: ["allow", "deny"],
      });
      emit("action.requested", {
        requestId: "tool-1",
        kind: "dynamic_tool",
        decisions: ["result"],
      });
      await turnGate;
      return { outcome: "completed" };
    },
    async respondToAction(response) { backendResponses.push(response); },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const run = await service.startTurn(startRequest({ sessionRef, cwd: "" }), { subjectId: "owner" });
  await new Promise((resolve) => setImmediate(resolve));
  const approvalConsumer = {};
  const dynamicConsumer = {};
  const allConsumer = {};
  const approvalEvents = [];
  const dynamicEvents = [];
  const allEvents = [];
  const passiveEvents = [];
  const approvalSubscription = service.subscribe(run.runId, {
    afterSequence: 0,
    actionConsumerId: approvalConsumer,
    actionScope: "approval",
    onEvent: (event) => approvalEvents.push(event),
  }, { subjectId: "owner" });
  const dynamicSubscription = service.subscribe(run.runId, {
    afterSequence: 0,
    actionConsumerId: dynamicConsumer,
    actionScope: "dynamic_tool",
    onEvent: (event) => dynamicEvents.push(event),
  }, { subjectId: "owner" });
  const allSubscription = service.subscribe(run.runId, {
    afterSequence: 0,
    actionConsumerId: allConsumer,
    actionScope: "all",
    onEvent: (event) => allEvents.push(event),
  }, { subjectId: "owner" });
  const passiveSubscription = service.subscribe(run.runId, {
    afterSequence: 0,
    onEvent: (event) => passiveEvents.push(event),
  }, { subjectId: "owner" });

  assert.deepEqual(approvalSubscription.activeActions.map((action) => action.requestId), ["approval-1"]);
  assert.deepEqual(dynamicSubscription.activeActions.map((action) => action.requestId), ["tool-1"]);
  assert.deepEqual(allSubscription.activeActions.map((action) => action.requestId), []);
  assert.equal(approvalEvents.some((event) => event.type === "action.requested"), false);
  assert.equal(dynamicEvents.some((event) => event.type === "action.requested"), false);
  assert.equal(allEvents.some((event) => event.type === "action.requested"), false);
  assert.throws(
    () => service.subscribe(run.runId, { onEvent() {} }, { subjectId: "other" }),
    (error) => error.code === "turn_rejected",
  );
  await assert.rejects(
    service.interrupt(run.runId, { subjectId: "other" }),
    (error) => error.code === "turn_rejected",
  );

  approvalSubscription.unsubscribe();
  assert.deepEqual(
    allEvents.filter((event) => event.type === "action.requested").map((event) => event.payload.requestId),
    ["approval-1"],
  );
  emitAction("action.requested", {
    requestId: "tool-2",
    kind: "dynamic_tool",
    decisions: ["result"],
  });
  assert.equal(passiveEvents.some((event) => event.type === "action.requested"), false);
  assert.equal(dynamicEvents.some((event) => event.payload?.requestId === "tool-2"), true);
  assert.equal(allEvents.some((event) => event.payload?.requestId === "tool-2"), false);
  await assert.rejects(
    service.respondToAction(
      { runId: run.runId, requestId: "approval-1", decision: "deny" },
      { subjectId: "owner", actionConsumerId: approvalConsumer },
    ),
    (error) => error.code === "action_expired",
  );
  await assert.rejects(
    service.respondToAction(
      { runId: run.runId, requestId: "approval-1", decision: "deny" },
      { subjectId: "other", actionConsumerId: allConsumer },
    ),
    (error) => error.code === "turn_rejected",
  );
  await service.respondToAction(
    { runId: run.runId, requestId: "approval-1", decision: "deny" },
    { subjectId: "owner", actionConsumerId: allConsumer },
  );
  await assert.rejects(
    service.claimAction(
      { runId: run.runId, requestId: "tool-1" },
      { subjectId: "other", actionConsumerId: dynamicConsumer },
    ),
    (error) => error.code === "turn_rejected",
  );
  await service.claimAction(
    { runId: run.runId, requestId: "tool-1" },
    { subjectId: "owner", actionConsumerId: dynamicConsumer },
  );
  await service.respondToAction(
    { runId: run.runId, requestId: "tool-1", decision: "result", result: { ok: true } },
    { subjectId: "owner", actionConsumerId: dynamicConsumer },
  );
  await assert.rejects(
    service.respondToAction(
      { runId: run.runId, requestId: "tool-1", decision: "result", result: { ok: false } },
      { subjectId: "owner", actionConsumerId: dynamicConsumer },
    ),
    (error) => error.code === "action_expired",
  );
  assert.deepEqual(backendResponses.map((response) => response.requestId), ["approval-1", "tool-1"]);

  await service.claimAction(
    { runId: run.runId, requestId: "tool-2" },
    { subjectId: "owner", actionConsumerId: dynamicConsumer },
  );
  await assert.rejects(
    service.claimAction(
      { runId: run.runId, requestId: "tool-2" },
      { subjectId: "owner", actionConsumerId: dynamicConsumer },
    ),
    (error) => error.code === "action_expired",
  );
  dynamicSubscription.unsubscribe();
  allSubscription.unsubscribe();
  const replacementConsumer = {};
  const replacementEvents = [];
  const replacement = service.subscribe(run.runId, {
    actionConsumerId: replacementConsumer,
    actionScope: "all",
    onEvent: (event) => replacementEvents.push(event),
  }, { subjectId: "owner" });
  assert.equal(replacement.activeActions.some((action) => action.requestId === "tool-2"), false);
  assert.equal(
    replacementEvents.some((event) => event.type === "action.requested" && event.payload.requestId === "tool-2"),
    false,
  );
  await assert.rejects(
    service.claimAction(
      { runId: run.runId, requestId: "tool-2" },
      { subjectId: "owner", actionConsumerId: replacementConsumer },
    ),
    (error) => error.code === "action_expired",
  );
  await service.interrupt(run.runId, { subjectId: "owner" });
  finishTurn();
  assert.equal((await run.completion).outcome, "interrupted");
  replacement.unsubscribe();
  passiveSubscription.unsubscribe();
});

test("filtered action events preserve run-global ordering for every subscriber", async () => {
  let emitEvent;
  let requestAction;
  let finishTurn;
  const actionGate = new Promise((resolve) => { requestAction = resolve; });
  const turnGate = new Promise((resolve) => { finishTurn = resolve; });
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    async startTurn({ emit, resolveSession }) {
      emitEvent = emit;
      await resolveSession({ backendId: "test", nativeSessionId: "sequence-session" });
      emit("turn.started", {});
      await actionGate;
      emit("action.requested", {
        requestId: "approval-1",
        kind: "permission",
        decisions: ["allow", "deny"],
      });
      await turnGate;
      return { outcome: "completed" };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const run = await service.startTurn(startRequest(), { subjectId: "owner" });
  const consumerEvents = [];
  const passiveEvents = [];
  const replacementEvents = [];
  const consumer = service.subscribe(run.runId, {
    actionConsumerId: {},
    actionScope: "approval",
    onEvent: (event) => consumerEvents.push(event),
  }, { subjectId: "owner" });
  const passive = service.subscribe(run.runId, {
    onEvent: (event) => passiveEvents.push(event),
  }, { subjectId: "owner" });
  const replacement = service.subscribe(run.runId, {
    actionConsumerId: {},
    actionScope: "approval",
    onEvent: (event) => replacementEvents.push(event),
  }, { subjectId: "owner" });
  requestAction();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    consumerEvents.filter((event) => event.type === "action.requested").map((event) => event.payload.requestId),
    ["approval-1"],
  );
  assert.equal(passiveEvents.some((event) => event.type === "action.requested"), false);
  assert.equal(replacementEvents.some((event) => event.type === "action.requested"), false);

  emitEvent("provider.event", { backendId: "test", nativeType: "before-handoff", data: {} });
  const sequenceBeforeHandoff = replacementEvents.at(-1).sequence;
  consumer.unsubscribe();
  const handedOff = replacementEvents.at(-1);
  assert.equal(handedOff.type, "action.requested");
  assert.equal(handedOff.payload.requestId, "approval-1");
  assert.equal(handedOff.sequence > sequenceBeforeHandoff, true);
  emitEvent("action.resolved", { requestId: "approval-1", outcome: "expired" });
  const freshEvents = [];
  const fresh = service.subscribe(run.runId, {
    onEvent: (event) => freshEvents.push(event),
  }, { subjectId: "owner" });
  emitEvent("item.started", { itemId: "assistant-1", itemType: "assistant" });
  emitEvent("content.delta", { itemId: "assistant-1", delta: "after action" });
  emitEvent("item.completed", { itemId: "assistant-1", revision: 1 });
  finishTurn();
  await run.completion;

  for (const events of [replacementEvents, passiveEvents, freshEvents]) {
    assert.equal(events.some((event) => event.type === "action.resolved"), true);
    assert.equal(events.some((event) => event.type === "content.delta"), true);
    assert.equal(events.at(-1).type, "turn.completed");
    assert.equal(events.every((event, index) => index === 0 || event.sequence > events[index - 1].sequence), true);
  }
  assert.equal(freshEvents.some((event) => event.type === "action.requested"), false);
  passive.unsubscribe();
  replacement.unsubscribe();
  fresh.unsubscribe();
});

test("a fresh subscription reports an explicitly truncated replay window", async () => {
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/workspace",
    async startTurn({ emit, resolveSession }) {
      await resolveSession({ backendId: "test", nativeSessionId: "session-truncated" });
      emit("turn.started", {});
      emit("item.started", { itemId: "item-1", itemType: "assistant" });
      emit("content.delta", { itemId: "item-1", delta: "latest" });
      return { outcome: "completed" };
    },
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    replayLimit: 2,
    generateRunId: () => "run-truncated",
  });
  const run = await service.startTurn(startRequest(), { subjectId: "owner" });
  await run.completion;
  const replayed = [];
  const subscription = service.subscribe(
    run.runId,
    { afterSequence: 0, onEvent: (event) => replayed.push(event) },
    { subjectId: "owner" },
  );

  assert.equal(subscription.replayTruncated, true);
  assert.equal(subscription.replayFromSequence, 5);
  assert.deepEqual(replayed.map((event) => event.sequence), [5, 6]);

  const staleReplay = [];
  const stale = service.subscribe(
    run.runId,
    { afterSequence: 1, onEvent: (event) => staleReplay.push(event) },
    { subjectId: "owner" },
  );
  assert.equal(stale.replayTruncated, true);
  assert.equal(stale.replayFromSequence, 5);
  assert.deepEqual(staleReplay.map((event) => event.sequence), [5, 6]);
});

test("turn execution fails closed when native cwd disagrees with its binding", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-mismatch" };
  await sessions.bind(sessionRef, "/bound-workspace", "neutral");
  const backend = {
    backendId: "test",
    getStatus: async () => status(),
    resolveSessionCwd: async () => "/native-workspace",
    async startTurn() {
      assert.fail("Backend turn must not start with a mismatched native cwd");
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  await assert.rejects(
    service.startTurn(startRequest({
      sessionRef,
      cwd: "/native-workspace",
      clientOperationId: "mismatch-operation",
    }), { subjectId: "subject" }),
    (error) => error.code === "session_cwd_mismatch",
  );
  assert.equal((await sessions.getBinding(sessionRef)).canonicalCwd, "/bound-workspace");
});

test("history repairs an idle neutral stale binding toward the native cwd", async () => {
  // native cwdはBackendの真実。idleなら(raw同様)neutral bindingもnativeへ収束させる。
  // 収束先は常にbackend.resolveSessionCwdでありクライアント入力ではないため、
  // requested cwd照合のfail-closed性は変わらない。
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-history-mismatch" };
  await sessions.bind(sessionRef, "/bound-workspace", "neutral");
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { session: { history: { read: true } } },
    }),
    resolveSessionCwd: async () => "/native-workspace",
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  const page = await service.readHistory({ sessionRef });

  assert.equal(page.canonicalCwd, "/native-workspace");
  assert.equal((await sessions.getBinding(sessionRef)).canonicalCwd, "/native-workspace");
});

test("history keeps a leased mismatched binding fail-closed", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-history-leased" };
  await sessions.bind(sessionRef, "/bound-workspace", "neutral");
  await sessions.acquire({ sessionRef, mode: "neutral", owner: "agent-service", runId: "run-leased" });
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { session: { history: { read: true } } },
    }),
    resolveSessionCwd: async () => "/native-workspace",
    readHistory: async () => ({ items: [] }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  await assert.rejects(
    service.readHistory({ sessionRef }),
    (error) => error.code === "session_cwd_mismatch",
  );
  assert.equal((await sessions.getBinding(sessionRef)).canonicalCwd, "/bound-workspace");
});

test("raw handoff clears stored neutral settings so newer native metadata wins", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-raw" };
  await sessions.bind(sessionRef, "/workspace", "neutral");
  await sessions.setSettings(sessionRef, { modelId: "stored-old", reasoningEffort: "high" });
  const released = [];
  const backend = {
    releaseSession: async ({ sessionRef }) => released.push(sessionRef),
    backendId: "test",
    defaultDiscoveredSessionMode: "raw",
    getStatus: async () => ({
      ...status(),
      capabilities: { session: { list: true, history: { read: true } } },
    }),
    resolveSessionCwd: async () => "/workspace",
    listSessions: async () => ({
      sessions: [{ sessionRef, modelId: "native-new", reasoningEffort: "low" }],
    }),
    readHistory: async () => ({ items: [], modelId: "native-new", reasoningEffort: "low" }),
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  assert.equal((await service.handoffSession({ sessionRef, targetMode: "raw" })).mode, "raw");
  assert.deepEqual(released, [sessionRef]);
  assert.equal((await sessions.getBinding(sessionRef)).modelId, undefined);
  assert.deepEqual(await service.listSessions({ backendId: "test", cwd: "/workspace" }), {
    sessions: [{ sessionRef, modelId: "native-new", reasoningEffort: "low" }],
  });
  assert.deepEqual(await service.readHistory({ sessionRef }), {
    items: [],
    modelId: "native-new",
    reasoningEffort: "low",
    sessionRef,
    canonicalCwd: "/workspace",
    activeRun: null,
  });
});

test("compact uses the Backend operation under the neutral session lease", async () => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "test", nativeSessionId: "session-1" };
  await sessions.bind(sessionRef, "/workspace", "neutral");
  let compactCalls = 0;
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { ...status().capabilities, operations: { compact: true } },
    }),
    resolveSessionCwd: async () => "/workspace",
    async compactSession({ sessionRef: received, cwd }) {
      assert.equal(cwd, "/workspace");
      compactCalls += 1;
      return { sessionRef: received, method: "thread/compact/start", accepted: true };
    },
  };
  const service = createAgentService({
    backends: [backend],
    operationStore: operationStore(),
    sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });

  const result = await service.compactSession({ sessionRef });
  assert.equal(compactCalls, 1);
  assert.equal(result.accepted, true);
  assert.equal((await sessions.getMode(sessionRef)).lease, null);
});

test("compact reconnects to one operation and replays its real success or failure", async () => {
  const sessions = sessionStore();
  const firstSession = { backendId: "test", nativeSessionId: "session-1" };
  const secondSession = { backendId: "test", nativeSessionId: "session-2" };
  await sessions.bind(firstSession, "/workspace", "neutral");
  await sessions.bind(secondSession, "/workspace", "neutral");
  const pending = new Map();
  const compactCalls = [];
  const backend = {
    backendId: "test",
    getStatus: async () => ({
      ...status(),
      capabilities: { ...status().capabilities, operations: { compact: true } },
    }),
    resolveSessionCwd: async () => "/workspace",
    compactSession({ sessionRef }) {
      compactCalls.push(sessionRef.nativeSessionId);
      return new Promise((resolve, reject) => {
        pending.set(sessionRef.nativeSessionId, { resolve, reject });
      });
    },
  };
  const service = createAgentService({
    backends: [backend], operationStore: operationStore(), sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const context = { subjectId: "user-1" };
  const firstInput = { sessionRef: firstSession, clientOperationId: "compact-operation-1" };
  const first = service.compactSession(firstInput, context);
  while (!pending.has("session-1")) await new Promise((resolve) => setImmediate(resolve));
  const firstReconnected = service.compactSession(firstInput, context);
  await assert.rejects(
    service.compactSession({ sessionRef: secondSession, clientOperationId: "compact-operation-1" }, context),
    { code: "operation_conflict" },
  );
  const success = { sessionRef: firstSession, method: "thread/compact/start", accepted: true };
  pending.get("session-1").resolve(success);
  assert.deepEqual(await first, success);
  assert.deepEqual(await firstReconnected, success);
  assert.deepEqual(await service.compactSession(firstInput, context), success);
  assert.deepEqual(compactCalls, ["session-1"]);

  const secondInput = { sessionRef: secondSession, clientOperationId: "compact-operation-2" };
  const second = service.compactSession(secondInput, context);
  const secondFailure = assert.rejects(second, { message: "native compact failed" });
  while (!pending.has("session-2")) await new Promise((resolve) => setImmediate(resolve));
  const secondReconnected = service.compactSession(secondInput, context);
  const replayFailure = assert.rejects(secondReconnected, { message: "native compact failed" });
  pending.get("session-2").reject(new Error("native compact failed"));
  await Promise.all([secondFailure, replayFailure]);
  await assert.rejects(service.compactSession(secondInput, context), { message: "native compact failed" });
  assert.deepEqual(compactCalls, ["session-1", "session-2"]);
});

test("session batch preserves scalar pages and read/title state, bounds work to two, and isolates failure", async () => {
  const store = sessionStore();
  store.setDirectoryLastReadAt('/one', '2026-10-27T00:00:00Z');
  let active = 0;
  let maxActive = 0;
  let fail = true;
  const backend = { backendId: 'claude',
    getStatus: async () => ({ readiness: { ready: true }, capabilities: { session: { list: true } } }),
    listSessions: async ({ cwd }) => {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      if (fail && cwd === '/two') throw new Error('fixture failure');
      return { sessions: [{ sessionRef: { backendId: 'claude', nativeSessionId: cwd }, canonicalCwd: cwd, title: 'native' }], cursor: 'next-page' };
    },
  };
  const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: store,
    resolveCanonicalCwd: async (cwd) => cwd, getSessionTitles: async (refs) => refs.map(() => 'shared title') });
  const options = { cwds: ['/one', '/two', '/three'], limit: 5 };
  const context = { subjectId: 'owner' };
  const result = await service.listSessionsBatch(options, context);
  assert.equal(maxActive, 2);
  assert.deepEqual(result.groups[0].payload, await service.listSessions({ cwd: '/one', limit: 5, includeSubagents: false }, context));
  assert.equal(result.groups[0].payload.sessions[0].lastReadAt, '2026-10-27T00:00:00Z');
  assert.equal(result.groups[0].payload.sessions[0].title, 'shared title');
  assert.equal(result.groups[1].error.message, 'fixture failure');
  assert.ok(result.groups[2].payload);
  fail = false;
  assert.ok((await service.listSessionsBatch(options, context)).groups.every((group) => group.payload));
  for (const invalid of [null, {}, { cwds: [], limit: 5 }, { cwds: ['/one'], limit: 0 },
    { cwds: ['/one'], limit: 5, cursor: 'forbidden' }, { cwds: Array(65).fill('/one'), limit: 5 },
    { cwds: ['  '], limit: 5 }, { cwds: [123], limit: 5 },
    { cwds: Array(10).fill('あ'.repeat(3000)), limit: 5 }]) {
    await assert.rejects(service.listSessionsBatch(invalid, context), { code: 'turn_rejected' });
  }
});

test("a timed-out batch directory does not discard successful groups", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const backend = { backendId: 'claude', getStatus: async () => ({ readiness: { ready: true }, capabilities: { session: { list: true } } }),
    listSessions: async ({ cwd }) => cwd === '/slow' ? new Promise(() => {}) : { sessions: [] } };
  const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(), resolveCanonicalCwd: async (cwd) => cwd });
  const pending = service.listSessionsBatch({ cwds: ['/slow', '/fast', '/also-fast'], limit: 5 });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(30_000);
  const { groups } = await pending;
  assert.equal(groups[0].error.code, 'timeout');
  assert.deepEqual(groups[1].payload, { sessions: [] });
  assert.deepEqual(groups[2].payload, { sessions: [] });
});


test("complete list summaries use final stored model/effort/read state for every backend and stay fresh", async () => {
  for (const backendId of ["codex", "claude"]) {
    const ref = { backendId, nativeSessionId: "one" };
    const store = sessionStore();
    await store.bind(ref, "/workspace", "neutral", { settings: { modelId: "selected", reasoningEffort: "high" } });
    store.setDirectoryLastReadAt("/workspace", "2026-10-27T01:00:00Z");
    const contextUsage = backendId === "codex" ? { usedPct: 35 } : null;
    const native = { sessionRef: ref, canonicalCwd: "/workspace", modelId: "native", reasoningEffort: "low",
      lastReadAt: "2026-10-26T00:00:00Z", summary: { contextUsage, modelRef: "native", reasoningEffort: "low", lastReadAt: "" } };
    const service = createAgentService({ backends: [listBackend(backendId, { sessions: [native] })],
      sessionStore: store, operationStore: operationStore(), resolveCanonicalCwd: async (cwd) => cwd });
    const check = async (modelRef, effort, readAt) => {
      const listed = await service.listSessions({ backendId, cwd: "/workspace" });
      const row = listed.sessions[0];
      assert.deepEqual(row.summary, { contextUsage, modelRef, reasoningEffort: effort, lastReadAt: readAt });
      assert.equal(row.modelId, row.summary.modelRef);
      assert.equal(row.reasoningEffort, row.summary.reasoningEffort);
      assert.equal(row.lastReadAt, row.summary.lastReadAt);
    };
    await check("selected", "high", "2026-10-27T01:00:00Z");
    const binding = await store.getBinding(ref);
    delete binding.modelId;
    delete binding.reasoningEffort;
    native.modelId = "native-new";
    native.reasoningEffort = "medium";
    store.setDirectoryLastReadAt("/workspace", "2026-10-27T02:00:00Z");
    await check("native-new", "medium", "2026-10-27T02:00:00Z");
  }
});

test("all list scopes enforce the existing display title contract without changing history", async () => {
  const original = "Synthetic child instructions. ".repeat(1000);
  const cases = [
    ["long", original, `${original.slice(0, 199)}…`],
    ["space", "  alpha\n\t beta  ", "alpha beta"],
    ["emoji200", "😀".repeat(200), "😀".repeat(200)],
    ["emoji201", "😀".repeat(201), `${"😀".repeat(199)}…`],
    ["override", "native", "manual title"],
    ["legacy-override", "native", `${"😀".repeat(199)}…`],
  ];
  const native = cases.map(([id, title]) => ({ sessionRef: { backendId: "codex", nativeSessionId: id }, canonicalCwd: "/workspace", title }));
  const backend = {
    backendId: "codex", getStatus: async () => ({ readiness: { ready: true }, capabilities: { session: { list: true, history: { read: true } } } }),
    resolveSessionCwd: async () => "/workspace",
    listSessions: async () => ({ sessions: native }),
    readHistory: async () => ({ items: [{ id: "message", role: "user", content: [{ type: "text", text: original }] }] }),
  };
  const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd,
    getSessionTitles: async (refs) => refs.map((ref) => ref.nativeSessionId === "override" ? " manual\n title " : ref.nativeSessionId === "legacy-override" ? "😀".repeat(300) : ""),
  });
  const single = await service.listSessions({ backendId: "codex", cwd: "/workspace" });
  const all = await service.listSessions({ cwd: "/workspace" });
  const batch = await service.listSessionsBatch({ cwds: ["/workspace"], limit: 100 });
  for (const result of [single, all, batch.groups[0].payload]) assert.deepEqual(result.sessions.map((row) => row.title), cases.map((row) => row[2]));
  assert.equal(native[0].title, original);
  const history = await service.readHistory({ sessionRef: native[0].sessionRef });
  assert.equal(history.items[0].content[0].text, original);
  console.info(`[child title fixture] nativeListDecodedBytes=${Buffer.byteLength(JSON.stringify({ sessions: native }))} boundedListDecodedBytes=${Buffer.byteLength(JSON.stringify(single))}`);
});

test("child counts batch qualified parents from relationships without listing details or reading stored summaries", async () => {
  const refs = Array.from({ length: 35 }, (_, i) => ({ backendId: i % 2 ? "claude" : "codex", nativeSessionId: `parent-${i}` }));
  refs.push({ backendId: "claude", nativeSessionId: "parent-0" });
  const calls = new Map();
  let removed = false, completed = false;
  const backends = ["codex", "claude"].map((backendId) => ({
    backendId, getStatus: async () => status(),
    listSessions: () => { throw new Error("detail listing must not run"); },
    listSessionChildren: async ({ parentSessionRefs }) => {
      calls.set(backendId, (calls.get(backendId) || 0) + 1);
      return parentSessionRefs.flatMap((parentSessionRef) => removed && parentSessionRef.nativeSessionId === "parent-0" ? [] : [
        { sessionRef: { backendId, nativeSessionId: "child-" + parentSessionRef.nativeSessionId }, parentSessionRef },
        { sessionRef: { backendId, nativeSessionId: "child-" + parentSessionRef.nativeSessionId }, parentSessionRef },
      ]);
    },
    listActiveSessions: () => completed || backendId !== "codex" ? [] : [{ sessionRef: { backendId, nativeSessionId: "child-parent-0" } }],
  }));
  const service = createAgentService({ backends, operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: () => { throw new Error("counts do not need child cwd"); },
    getSessionTitles: () => { throw new Error("counts must not read titles"); },
    listRawActiveSessions: () => completed ? [] : [{ sessionRef: { backendId: "codex", nativeSessionId: "child-parent-0" } }],
  });
  const query = { parentSessionRefs: refs };
  const first = await service.countSessionChildren(query, { subjectId: "owner" });
  assert.deepEqual([...calls.values()], [1, 1]);
  assert.equal(first.counts.length, 36);
  assert.deepEqual(first.counts.find((entry) => entry.sessionRef.backendId === "codex" && entry.sessionRef.nativeSessionId === "parent-0"),
    { sessionRef: refs[0], totalCount: 1, runningCount: 1 });
  assert.equal(first.counts.find((entry) => entry.sessionRef.backendId === "claude" && entry.sessionRef.nativeSessionId === "parent-0").runningCount, 0);
  removed = true;
  assert.equal((await service.countSessionChildren(query, { subjectId: "owner" })).counts.find((entry) => entry.sessionRef.nativeSessionId === "parent-0").totalCount, 0,
    "stale activity cannot resurrect a deleted relationship");
  removed = false; completed = true;
  assert.ok((await service.countSessionChildren(query, { subjectId: "owner" })).counts.every((entry) => entry.runningCount === 0));
  await assert.rejects(service.countSessionChildren({ parentSessionRefs: [null] }, { subjectId: "owner" }), /required/);
  await assert.rejects(service.countSessionChildren({ parentSessionRefs: Array(513).fill(refs[0]) }, { subjectId: "owner" }), /bounded/);
});

test("child counts preserve successful backends when another backend is unavailable", async () => {
  const service = createAgentService({ backends: [
    { backendId: "codex", getStatus: async () => status(), listSessionChildren: async () => [] },
    { backendId: "claude", getStatus: async () => { throw new Error("offline"); }, listSessionChildren: async () => [] },
  ], operationStore: operationStore(), sessionStore: sessionStore(), resolveCanonicalCwd: async (cwd) => cwd });
  const result = await service.countSessionChildren({ parentSessionRefs: [
    { backendId: "codex", nativeSessionId: "parent" }, { backendId: "claude", nativeSessionId: "parent" },
  ] }, { subjectId: "owner" });
  assert.equal(result.counts.length, 1);
  assert.equal(result.errors[0].backendId, "claude");
});

test("parent-filtered detail reads each child's own workspace state in single and all backend scopes", async () => {
  const readCwds = [];
  const store = sessionStore();
  store.getReadState = async (_ref, cwd) => { readCwds.push(cwd); return null; };
  const service = createAgentService({ backends: [{ backendId: "codex", getStatus: async () => ({ ...status(), capabilities: { session: { list: true } } }),
    listSessions: async () => ({ sessions: [{ sessionRef: { backendId: "codex", nativeSessionId: "child" },
      canonicalCwd: "/isolated-child", parentSessionRef: { backendId: "codex", nativeSessionId: "parent" } }] }),
  }], operationStore: operationStore(), sessionStore: store, resolveCanonicalCwd: async (cwd) => cwd });
  for (const backendId of ["codex", "all"]) {
    const result = await service.listSessions({ backendId, cwd: "/parent", parentSessionRefs: [{ backendId: "codex", nativeSessionId: "parent" }] }, { subjectId: "owner" });
    assert.equal(result.sessions[0].canonicalCwd, "/isolated-child");
  }
  assert.deepEqual(readCwds, ["/isolated-child", "/isolated-child"]);
});


test("workspace cancellation releases idle managed sessions on every backend", async () => {
  const released = [];
  const backends = ["codex", "claude"].map((backendId) => ({
    backendId,
    releaseWorkspaceSessions: async (options) => released.push({ backendId, ...options }),
  }));
  const service = createAgentService({ backends, operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd });
  await service.cancelRunsInWorkspace({ subjectId: "user-1", canonicalRoot: "/workspace" });
  assert.deepEqual(released, [
    { backendId: "codex", canonicalRoot: "/workspace" },
    { backendId: "claude", canonicalRoot: "/workspace" },
  ]);
});
