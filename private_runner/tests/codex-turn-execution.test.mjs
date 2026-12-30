import assert from "node:assert/strict";
import test from "node:test";

import { APP_CONTROL_UNAVAILABLE_INSTRUCTION, createCodexBackend, executeCodexTurn, startCodexTurn } from "../src/codex-turn-execution.mjs";
import { serializeAgentError } from "../src/agent/agent-protocol.mjs";
import { CONVERSATION_HISTORY_TOOL_INSTRUCTIONS } from "../src/agent/agent-runtime.mjs";
import { calendarConversationDynamicTools } from "../src/calendar-tool-service.mjs";

function fakeClient(notifications = [{ method: "turn/completed", params: {} }]) {
  const calls = [];
  const listeners = new Set();
  const serverRequestHandlers = new Set();
  return {
    calls,
    listeners,
    serverRequestHandlers,
    serverResponses: [],
    openPromise: Promise.resolve(),
    notify(method, params) { calls.push({ kind: "notify", method, params }); },
    async request(method, params) {
      calls.push({ kind: "request", method, params });
      if (method === "thread/start") return { thread: { id: "thread-new" } };
      if (method === "thread/resume") return { thread: { id: params.threadId } };
      if (method === "model/list") return { data: [], nextCursor: null };
      if (method === "plugin/list") return { marketplaces: [] };
      if (method === "mcpServerStatus/list") return { data: [], nextCursor: null };
      if (method === "turn/start") {
        if (this.serverRequest) {
          for (const handler of serverRequestHandlers) {
            this.serverResponses.push({ id: this.serverRequest.id, result: await handler(this.serverRequest) });
          }
        }
        for (const notification of notifications) {
          const paramsWithOwner = {
            threadId: params.threadId,
            turnId: "turn-1",
            ...notification.params,
          };
          for (const listener of listeners) listener(notification.method, paramsWithOwner);
        }
        return { turn: { id: "turn-1" } };
      }
      return {};
    },
    waitForTurnCompletion() { return Promise.resolve(); },
    addNotificationListener(listener) {
      calls.push({ kind: "listener-added" });
      listeners.add(listener);
      return () => {
        calls.push({ kind: "listener-removed" });
        listeners.delete(listener);
      };
    },
    addServerRequestHandler(handler) {
      serverRequestHandlers.add(handler);
      return () => serverRequestHandlers.delete(handler);
    },
    close() {},
  };
}

function startCodexActionRun({
  method, decision, dynamicTools = null, requestParams, handleDynamicTool, policyProfileId = "codex-on-request", earlyNotification,
}) {
  const client = fakeClient([]);
  let finishTurn;
  const completion = new Promise((resolve) => { finishTurn = resolve; });
  let nativeResponse;
  const originalRequest = client.request.bind(client);
  client.request = async (requestMethod, params) => {
    if (requestMethod !== "turn/start") return await originalRequest(requestMethod, params);
    client.calls.push({ kind: "request", method: requestMethod, params });
    queueMicrotask(async () => {
      const handler = [...client.serverRequestHandlers][0];
      const response = handler({
        id: "native-request-1",
        method,
        params: requestParams || (method === "item/tool/call"
          ? { tool: "calendar_list_calendars", arguments: {} }
          : { reason: "Approve test action" }),
      });
      if (earlyNotification) {
        for (const listener of client.listeners) listener(earlyNotification.method, earlyNotification.params);
        if (earlyNotification.method.startsWith("turn/")) {
          finishTurn();
          nativeResponse = await response;
          return;
        }
      }
      nativeResponse = await response;
      for (const listener of client.listeners) {
        listener("turn/completed", { threadId: params.threadId, turnId: "turn-1", turn: { status: "completed" } });
      }
      finishTurn();
    });
    return { turn: { id: "turn-1" } };
  };
  client.waitForTurnCompletion = () => ({ promise: completion, expect() {},
    pauseTimeout() { client.calls.push({ kind: "completion-timeout-paused" }); },
    resumeTimeout() { client.calls.push({ kind: "completion-timeout-resumed" }); } });
  client.close = () => { client.closed = true; };
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
    dynamicTools,
    handleDynamicTool,
    generateActionId: () => "action-1",
  });
  const events = [];
  let resolveRequested;
  const requested = new Promise((resolve) => { resolveRequested = resolve; });
  const turn = backend.startTurn({
    runId: "run-action",
    cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "run checks" }] },
    policyProfileId,
    signal: new AbortController().signal,
    resolveSession: async () => {},
    emit(type, payload) {
      events.push({ type, payload });
      if (type === "action.requested") resolveRequested(payload);
    },
  });
  return {
    backend,
    events,
    requested,
    turn,
    nativeResponse: () => nativeResponse,
    client,
    complete() {
      for (const listener of client.listeners) {
        listener("turn/completed", { threadId: "thread-new", turnId: "turn-1", turn: { status: "completed" } });
      }
      finishTurn();
    },
    respond: async (payload = {}) => {
      const request = await requested;
      await backend.respondToAction({
        runId: "run-action",
        requestId: request.requestId,
        decision,
        ...payload,
      });
      await turn;
      return request;
    },
  };
}

test("Codex goal commands use only the active turn's text and client, once per turn", async (t) => {
  const client = fakeClient([]);
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/workspace" });
  t.after(() => backend.close());
  const threadId = "thread-new";
  const calls = [];
  const request = client.request.bind(client);
  let goal = null, fail = false;
  client.request = async (method, params) => {
    if (!method.startsWith("thread/goal/")) return request(method, params);
    assert.equal(params.threadId, threadId);
    calls.push({ method, params });
    if (method === "thread/goal/get") return { goal };
    if (fail) throw new Error("uncertain RPC");
    if (method === "thread/goal/clear") { goal = null; return { cleared: true }; }
    assert.equal(method, "thread/goal/set");
    goal = { ...goal, ...params };
    return { goal };
  };
  let seq = 0;
  async function command(text, { extra = [], expire = false } = {}) {
    const started = Promise.withResolvers(), completion = Promise.withResolvers();
    const runId = String(++seq);
    client.waitForTurnCompletion = () => completion.promise;
    const turn = backend.startTurn({ runId, cwd: "/workspace", regularChat: true,
      trustedInstructions: "ordinary", goalInstruction: "goal help",
      sessionRef: { backendId: "codex", nativeSessionId: threadId },
      input: { blocks: [{ type: "text", text }, ...extra] },
      emit(type) { if (type === "turn.started") started.resolve(); } });
    await started.promise;
    let active = true;
    const execute = () => backend.runGoalCommand(runId, () => active);
    const pending = Promise.all([execute(), execute()]);
    if (expire) active = false;
    const [first, second] = await pending;
    assert.deepEqual(first, second);
    const context = client.calls.findLast(({ method }) => method === "turn/start").params.additionalContext;
    assert.equal(context["bitty.appControl"].value, first.status === "goal_command_required" ? "ordinary" : "goal help");
    assert.equal(Object.hasOwn(context, "bitty.questions"), first.status === "goal_command_required");
    for (const listener of client.listeners) listener("turn/completed", { threadId, turnId: "turn-1", turn: { status: "completed" } });
    assert.equal((await execute()).status, "context_expired");
    completion.resolve();
    await turn;
    return first;
  }
  for (const text of [
    "resume", "> /goal clear", "example /goal pause", "/goalkeeper", "/goal resume\nquoted",
    "ゴールを再開してもいい？", "ゴールを再開しないで", "「ゴールを再開して」", "ゴールを再開してと伝えて",
    "他のチャットのゴールを再開して", "ゴールを再開して\n例です", "ゴールの再開方法を教えて",
    "スキルで /goal resume を実行しないで", "ゴールを「」に変更して", "ゴールを削除して再開して",
    "目標をクリアしてください。", "/goal resumeしないで", "/goal clearって何？", "/goal pause?",
  ]) {
    assert.equal((await command(text)).status, "goal_command_required");
  }
  const extra = [{ type: "image", localRef: "/tmp/demo" }];
  assert.equal((await command("/goal clear", { extra })).status, "goal_command_required");
  assert.equal((await command("ゴールを再開して", { extra })).status, "goal_command_required");
  for (const text of ["/goal resume now", "/goal pause please", "/goal clear other", "/goal " + "x".repeat(4001)]) {
    assert.equal((await command(text)).status, "invalid_goal");
  }
  assert.equal(calls.length, 0);
  assert.equal((await command("/goal")).goal, null);
  assert.equal((await command("/goal expired", { expire: true })).status, "context_expired");
  assert.equal((await command("/goal resume")).status, "goal_not_found");
  assert.equal((await command("/goal resumeXYZ Tests")).goal.objective, "resumeXYZ Tests");
  assert.equal((await command("/goal overwrite")).status, "goal_exists");
  assert.equal((await command("/goal pause")).goal.status, "paused");
  assert.match((await command("/goal edit")).usage, /goal edit/);
  assert.deepEqual((await command("/goal edit テスト")).goal, { threadId, status: "paused", objective: "テスト" });
  assert.equal((await command("/goal resume")).goal.status, "active");
  assert.deepEqual(calls.at(-1).params, { threadId, status: "active" });
  assert.equal((await command("/goal clear")).cleared, true);
  assert.equal(calls.filter(({ method }) => method === "thread/goal/set").length, 4);
  assert.equal(calls.filter(({ method }) => method === "thread/goal/clear").length, 1);
  for (const objective of ["clear-cache", "resume.txt"]) {
    assert.equal((await command(`/goal ${objective}`)).goal.objective, objective);
    await command("/goal clear");
  }
  assert.equal((await command("目標を「Run CLI tests」に設定して")).goal.objective, "Run CLI tests");
  assert.equal((await command("ゴールを一時停止して")).goal.status, "paused");
  assert.equal((await command("今のゴールを確認して")).goal.status, "paused");
  assert.equal((await command("ゴールの状況を教えて")).action, "get");
  for (const objective of ["使用", "実行", "して"]) {
    assert.equal((await command(`/goal edit ${objective}`)).goal.objective, objective);
  }
  assert.deepEqual((await command("目標を「CI を通す」に変更してください。")).goal,
    { threadId, status: "paused", objective: "CI を通す" });
  for (const text of [
    "ゴールを再開して", "ゴールを再開", "目標を再開してください。", "スキルを使ってゴールを再開して",
    "ゴールの再開をお願いします", "このチャットのゴールを再開して", "ゴールを再開してくださいよ",
    "スキルを使って、 ゴール を 再開して！", "/goal resume を使って", "スキルで /goal resume を実行して", "/goal resumeして",
  ]) {
    assert.equal((await command(text)).goal.status, "active", text);
    assert.deepEqual(calls.at(-1).params, { threadId, status: "active" });
  }
  assert.equal((await command("ゴールを解除して")).cleared, true);
  const beforeFailure = calls.length;
  fail = true;
  assert.equal((await command("/goal test")).status, "goal_operation_failed");
  assert.deepEqual(calls.slice(beforeFailure).map(({ method }) => method), ["thread/goal/get", "thread/goal/set"]);
});

const questionParams = {
  threadId: "thread-new", turnId: "turn-1", itemId: "question-item", isBlocking: true,
  questions: [{ id: "q1", header: "Choice", question: "Which?", isOther: true, isSecret: false,
    options: [{ label: "A", description: "First" }, { label: "B", description: "Second" }] }],
};

for (const foreignIdentity of [{ threadId: "other-thread" }, { turnId: "other-turn" }]) {
  test(`questions outside the active ${Object.keys(foreignIdentity)[0]} settle without being announced`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const run = startCodexActionRun({ method: "item/tool/requestUserInput",
      requestParams: { ...questionParams, ...foreignIdentity } });
    await run.turn;
    assert.deepEqual(run.nativeResponse(), { answers: {} });
    t.mock.timers.tick(60_000);
    assert.equal(run.events.some((event) => event.type.startsWith("action.")), false);
  });
}

test("async question metadata remains on the assistant item after the turn completes", async () => {
  const questions = [{ title: "Which?", options: ["A", "B"] }, { title: "Anything else?" }];
  const client = fakeClient([
    { method: "item/completed", params: { item: { id: "async-question", type: "agentMessage", text: "Which?", delivery: "async", questions } } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  const events = [];
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/workspace" });
  await backend.startTurn({ runId: "async", cwd: "/workspace", input: { blocks: [{ type: "text", text: "ask" }] },
    policyProfileId: "codex-never", resolveSession() {}, emit: (type, payload) => events.push({ type, payload }) });
  assert.deepEqual(events.find((event) => event.type === "item.completed").payload.questions, questions);
  assert.equal(events.some((event) => event.type.startsWith("action.")), false);
  await backend.close();
});

test("regular chat accepts repeated text and only the latest question, preserving media binding and retry", async () => {
  const client = fakeClient([]);
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/workspace" });
  const started = Promise.withResolvers();
  const completion = Promise.withResolvers();
  client.waitForTurnCompletion = () => ({ promise: completion.promise, pauseTimeout: () => assert.fail("not a blocking RPC") });
  const events = [], bound = [];
  const turn = backend.startTurn({ runId: "async", regularChat: true, cwd: "/workspace", resolveSession() {},
    input: { blocks: [{ type: "text", text: "ask" }, { type: "image", localRef: "/workspace/input.png" }] },
    onUserItem: (item) => bound.push(item.id), emit(type, payload) {
      events.push({ type, payload });
      if (type === "turn.started") started.resolve();
    } });
  await started.promise;
  const params = client.calls.find(({ method }) => method === "turn/start").params;
  const guidance = params.additionalContext["bitty.questions"];
  assert.equal(guidance.kind, "application");
  assert.match(guidance.value, /依頼の範囲で進め.*軽微.*慣例/);
  assert.match(guidance.value, /調べても不明な必須情報.*重要事項.*必須の承認だけ.*まとめて聞く/);
  assert.match(guidance.value, /同じ確認は繰り返さず.*回答に依存しない作業は続ける/);
  assert.match(guidance.value, /25字以内.*2〜3個.*15字以内/);
  assert.match(guidance.value, /（推奨）.*先頭.*理由.*1行/);
  assert.match(guidance.value, /1操作1問.*見送れる.*未回答.*承認とみなさない/);
  assert.equal(params.input[0].text, "ask");
  const notify = (item) => {
    for (const listener of client.listeners) listener("item/completed", { threadId: "thread-new", turnId: "turn-1", item });
  };
  notify({ id: "initial", type: "userMessage", content: [{ type: "text", text: "ask" }] });
  for (const id of ["one", "two"]) notify({ id, type: "agentMessage", questions: [{ title: id }] });
  const [initial, first, latest] = events.filter((event) => event.type === "action.requested").map((event) => event.payload);
  assert.equal(initial.kind, "turn_input");
  assert.equal(initial.blocking, false);
  assert.equal(latest.title, "two");
  assert.deepEqual(latest.input, { method: "turn/steer", params: { threadId: "thread-new", turnId: "turn-1", itemId: "two" } });
  const reply = (requestId, text) => backend.respondToAction({ runId: "async", requestId, decision: "result", result: { text } });
  await assert.rejects(reply(initial.requestId, "stale"));
  await assert.rejects(reply(first.requestId, "stale"));
  await assert.rejects(reply(latest.requestId, "   "));
  const originalRequest = client.request;
  client.request = async () => { throw new Error("temporary failure"); };
  await assert.rejects(reply(latest.requestId, "B"), /temporary failure/);
  client.request = originalRequest;
  await reply(latest.requestId, "B");
  assert.deepEqual(client.calls.filter((call) => call.method === "turn/steer"), [{ kind: "request", method: "turn/steer",
    params: { threadId: "thread-new", expectedTurnId: "turn-1",
      clientUserMessageId: `bitty-reply:${latest.requestId}`, input: [{ type: "text", text: "B" }] } }]);
  assert.equal(events.some((event) => event.payload.itemType === "userReply"), false);
  notify({ id: "internal", type: "userMessage", clientId: "other", content: [{ type: "text", text: "hidden" }] });
  notify({ id: "reply", type: "userMessage", clientId: `bitty-reply:${latest.requestId}`, content: [{ type: "text", text: "B" }] });
  assert.deepEqual(events.filter((event) => event.type === "item.completed" && event.payload.content)
    .map(({ payload }) => [payload.itemId, payload.itemType, payload.content]), [["reply", "userReply", [{ type: "text", text: "B" }]]]);
  for (const text of ["first follow-up", "second follow-up"]) {
    const request = events.findLast((event) => event.type === "action.requested").payload;
    assert.equal(request.kind, "turn_input");
    await reply(request.requestId, text);
    assert.deepEqual(client.calls.at(-1).params, { threadId: "thread-new", expectedTurnId: "turn-1",
      clientUserMessageId: `bitty-reply:${request.requestId}`, input: [{ type: "text", text }] });
    await assert.rejects(reply(request.requestId, "duplicate"));
  }
  notify({ id: "unanswered", type: "agentMessage", questions: [{ title: "Third?" }] });
  for (const listener of client.listeners) listener("turn/completed", { threadId: "thread-new", turnId: "turn-1", turn: { status: "completed" } });
  completion.resolve();
  assert.equal((await turn).outcome, "completed");
  assert.deepEqual(events.filter((event) => event.type === "action.resolved").map((event) => event.payload.outcome),
    ["expired", "expired", "completed", "completed", "completed", "expired", "expired"]);
  assert.deepEqual(bound, ["initial"]);
  await backend.close();
});

test("Codex questions use the existing result action and preserve the native request", async () => {
  const run = startCodexActionRun({ method: "item/tool/requestUserInput", decision: "result", requestParams: questionParams });
  const result = { answers: { q1: { answers: ["B"] } } };
  const request = await run.respond({ result });
  assert.equal(request.kind, "user_input");
  assert.equal(request.title, "Which?");
  assert.deepEqual(request.decisions, ["result"]);
  assert.equal(typeof request.startedAtMs, "number");
  assert.deepEqual(request.input, { method: "item/tool/requestUserInput", params: questionParams });
  assert.deepEqual(run.nativeResponse(), result);
  assert.equal(run.events.filter((event) => event.type === "action.resolved").length, 1);
  assert.equal(run.events.find((event) => event.type === "action.resolved").payload.outcome, "completed");
});

test("multiple question IDs and free-form answers return unchanged to the original question RPC", async () => {
  const params = { ...questionParams, questions: [...questionParams.questions,
    { id: "secret", header: "Secret", question: "Password?", isSecret: true, isOther: true, options: null }] };
  const run = startCodexActionRun({ method: "item/tool/requestUserInput", decision: "result", requestParams: params });
  const result = { answers: { q1: { answers: ["another option"] }, secret: { answers: ["private answer"] } } };
  await run.respond({ result });
  assert.deepEqual(run.nativeResponse(), result);
});

test("declining a question returns empty answers without interrupting the turn", async () => {
  const run = startCodexActionRun({ method: "item/tool/requestUserInput", decision: "result", requestParams: questionParams });
  await run.respond({ result: { answers: {} } });
  assert.deepEqual(run.nativeResponse(), { answers: {} });
  assert.equal(run.events.find((event) => event.type === "action.resolved").payload.outcome, "skipped");
  assert.equal(run.client.calls.some((call) => call.method === "turn/interrupt"), false);
});

test("an invalid question answer does not consume the request and a last-second answer clears its timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const run = startCodexActionRun({ method: "item/tool/requestUserInput", decision: "result", requestParams: questionParams });
  await run.requested;
  await assert.rejects(run.backend.respondToAction({ runId: "run-action", requestId: "action-1", decision: "result",
    result: { answers: { unknown_question: { answers: ["A"] } } } }), /Invalid Codex question answers/);
  t.mock.timers.tick(59_999);
  await run.respond({ result: { answers: { q1: { answers: ["A"] } } } });
  t.mock.timers.tick(1);
  assert.deepEqual(run.nativeResponse(), { answers: { q1: { answers: ["A"] } } });
  assert.deepEqual(run.events.filter((event) => event.type === "action.resolved").map((event) => event.payload.outcome), ["completed"]);
});

for (const isBlocking of [true, false]) {
  test(`unanswered ${isBlocking ? "blocking" : "nonblocking"} questions remain pending without a client`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const run = startCodexActionRun({ method: "item/tool/requestUserInput", decision: "result", requestParams: { ...questionParams, isBlocking } });
    await run.requested;
    t.mock.timers.tick(7 * 24 * 60 * 60 * 1000);
    assert.equal(run.client.closed, undefined);
    assert.equal(run.client.calls.filter((call) => call.kind === "completion-timeout-paused").length, 1);
    assert.equal(run.events.some((event) => event.type === "action.resolved"), false);
    await run.respond({ result: { answers: { q1: { answers: ["A free-form reply"] } } } });
    assert.deepEqual(run.nativeResponse(), { answers: { q1: { answers: ["A free-form reply"] } } });
    assert.equal(run.client.calls.filter((call) => call.kind === "completion-timeout-resumed").length, 1);
    await assert.rejects(run.backend.respondToAction({ runId: "run-action", requestId: "action-1", decision: "result", result: { answers: {} } }));
  });
}

test("native question resolution without a turnId clears its timer and resolves only once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const run = startCodexActionRun({ method: "item/tool/requestUserInput", requestParams: questionParams });
  await run.requested;
  for (const listener of run.client.listeners) {
    listener("serverRequest/resolved", { threadId: "other-thread", requestId: "native-request-1" });
  }
  assert.equal(run.events.some((event) => event.type === "action.resolved"), false);
  for (const listener of run.client.listeners) {
    listener("serverRequest/resolved", { threadId: "thread-new", requestId: "native-request-1" });
  }
  await run.turn;
  t.mock.timers.tick(60_000);
  assert.equal(run.events.filter((event) => event.type === "action.resolved").length, 1);
});

test("turn completion clears a pending question and its deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const run = startCodexActionRun({ method: "item/tool/requestUserInput", requestParams: questionParams });
  await run.requested;
  run.complete();
  await run.turn;
  t.mock.timers.tick(60_000);
  assert.equal(run.events.filter((event) => event.type === "action.resolved").length, 1);
  assert.deepEqual(run.nativeResponse(), { answers: {} });
});

test("dynamic tools start and resume without unrelated capability, config or plugin preflights", async () => {
  const dynamicTools = calendarConversationDynamicTools();
  for (const threadId of ["", "thread-existing"]) {
    const client = fakeClient();
    const request = client.request.bind(client);
    client.request = async (method, params) => {
      if (["modelProvider/capabilities/read", "config/read", "plugin/list", "plugin/read"].includes(method)) {
        throw new Error(`unrelated API must not gate dynamic tools: ${method}`);
      }
      return request(method, params);
    };
    await executeCodexTurn({ client, clientName: "calendar-chat", threadId, inputText: "hello", dynamicTools });
    const threadCall = client.calls.find((call) => call.method === (threadId ? "thread/resume" : "thread/start"));
    assert.deepEqual(threadCall.params.dynamicTools, threadId ? undefined : dynamicTools);
    assert.equal(client.calls.some((call) => call.method === "turn/start"), true);
  }
});

test("dynamic tool registration preserves native thread/start errors and does not start a turn", async () => {
  const client = fakeClient();
  const request = client.request.bind(client);
  const nativeError = new Error("invalid dynamicTools schema");
  client.request = async (method, params) => {
    if (method === "thread/start") throw nativeError;
    return request(method, params);
  };
  await assert.rejects(startCodexTurn({ client, inputText: "hello", dynamicTools: calendarConversationDynamicTools() }),
    (error) => error === nativeError);
  assert.equal(client.calls.some((call) => call.method === "turn/start"), false);
});

test("starts an unattended new thread with questions disabled and forwards turn options", async () => {
  const client = fakeClient();
  const result = await executeCodexTurn({
    client,
    clientName: "queued-turn",
    inputText: "run checks",
    cwd: "/work/project",
    model: "gpt-5.6-sol",
    effort: "high",
    approvalPolicy: "on-request",
  });
  assert.deepEqual(result, { threadId: "thread-new", turnId: "turn-1", lastAgentMessageText: "" });
  assert.deepEqual(client.calls.find((call) => call.method === "thread/start")?.params.config, {
    "features.default_mode_request_user_input": false,
  });
  assert.equal(client.calls.find((call) => call.method === "initialize")?.params.capabilities.experimentalApi, true);
  assert.equal(client.calls.some((call) => call.method === "thread/resume"), false);
  assert.deepEqual(client.calls.find((call) => call.method === "turn/start")?.params, {
    threadId: "thread-new",
    additionalContext: { "bitty.appControl": { kind: "application", value: APP_CONTROL_UNAVAILABLE_INSTRUCTION } },
    input: [{ type: "text", text: "run checks" }],
    cwd: "/work/project",
    approvalPolicy: "on-request",
    model: "gpt-5.6-sol",
    effort: "high",
  });
});

test("starts a turn without requiring or waiting for completion APIs", async () => {
  const client = fakeClient([]);
  delete client.addNotificationListener;
  delete client.waitForTurnCompletion;

  const result = await startCodexTurn({
    client,
    clientName: "scheduled-turn",
    inputText: "run checks",
    cwd: "/work/project",
    model: "gpt-5.6-sol",
    effort: "high",
  });

  assert.equal(result.threadId, "thread-new");
  assert.deepEqual(client.calls.find((call) => call.method === "thread/start")?.params.config, {
    "features.default_mode_request_user_input": false,
  });
  assert.equal(result.turnId, "turn-1");
  assert.equal(client.calls.filter((call) => call.method === "turn/start").length, 1);
});

test("Codex Backend maps native turn events without changing App Server RPCs", async () => {
  const client = fakeClient([
    { method: "item/agentMessage/delta", params: { itemId: "message-1", delta: "partial" } },
    {
      method: "item/completed",
      params: { item: { id: "message-1", type: "agentMessage", content: [{ type: "text", text: "final" }] } },
    },
    {
      method: "item/completed",
      params: { item: { id: "message-2", type: "agentMessage", content: [{ type: "text", text: "without delta" }] } },
    },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  client.close = () => { client.closed = true; };
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  });
  const events = [];
  const result = await backend.startTurn({
    runId: "run-1",
    cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "run checks" }] },
    policyProfileId: "codex-on-request",
    signal: new AbortController().signal,
    resolveSession: async (sessionRef) => events.push({ type: "session.resolved", payload: { sessionRef } }),
    emit: (type, payload) => events.push({ type, payload }),
  });

  assert.deepEqual(result, { outcome: "completed" });
  assert.deepEqual(events.map((event) => event.type), [
    "session.resolved",
    "turn.started",
    "item.started",
    "content.delta",
    "item.completed",
    "item.started",
    "item.completed",
  ]);
  assert.deepEqual(
    events.filter((event) => event.type === "item.started" || event.type === "item.completed")
      .map((event) => event.payload.itemType),
    ["assistant", "assistant", "assistant", "assistant"],
  );
  assert.equal(events.at(-1).payload.content[0].text, "without delta");
  assert.deepEqual(client.calls.find((call) => call.method === "turn/start")?.params.input, [
    { type: "text", text: "run checks" },
  ]);
  assert.equal(client.closed, undefined);
  await backend.close();
  assert.equal(client.closed, true);
});

test("Codex Backend tracks native thread activity for session list annotations", async () => {
  const client = fakeClient([]);
  let finishTurn;
  const completion = new Promise((resolve) => { finishTurn = resolve; });
  client.waitForTurnCompletion = () => ({ promise: completion, expect() {} });
  client.close = () => {};
  const activityChanges = [];
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    resolveNativeActiveSession: async (threadId) => threadId === "subagent-thread"
      ? { sessionRef: { backendId: "codex", nativeSessionId: threadId }, canonicalCwd: "/work/project", isSubagent: true }
      : null,
    onActiveSessionsChanged: () => activityChanges.push(backend.listActiveSessions()),
    listSessions: async () => ({
      sessions: [
        { sessionRef: { backendId: "codex", nativeSessionId: "subagent-thread" }, canonicalCwd: "/work/project" },
        { sessionRef: { backendId: "codex", nativeSessionId: "other-thread" }, canonicalCwd: "/work/project" },
      ],
    }),
    listSessionsForDirectories: async () => ({
      groups: [{
        cwd: "/work/project",
        sessions: [{ sessionRef: { backendId: "codex", nativeSessionId: "subagent-thread" }, canonicalCwd: "/work/project" }],
      }],
    }),
    readHistory: async () => ({ items: [] }),
  });
  const turn = backend.startTurn({
    runId: "run-live",
    cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "spawn subagents" }] },
    policyProfileId: "codex-on-request",
    signal: new AbortController().signal,
    resolveSession: async () => {},
    emit() {},
  });
  while (!client.calls.some((call) => call.method === "turn/start")) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  // spawnされたsubagent thread(親turnとthreadId不一致)のstatus通知を配信する
  for (const listener of [...client.listeners]) {
    listener("thread/status/changed", { threadId: "subagent-thread", status: "active" });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend.listActiveSessions()[0].isSubagent, true);
  const during = await backend.listSessions({ cwd: "/work/project" });
  assert.deepEqual(
    during.sessions.map((session) => [session.sessionRef.nativeSessionId, session.isActive === true]),
    [["subagent-thread", true], ["other-thread", false]],
  );
  const grouped = await backend.listSessionsForDirectories({ cwds: ["/work/project"] });
  assert.equal(grouped.groups[0].sessions[0].isActive, true);

  // 初回status時にindexに無かったmainも、既存の一覧取得でidentityへ収束する。
  for (const listener of [...client.listeners]) {
    listener("thread/status/changed", { threadId: "other-thread", status: "active" });
  }
  await backend.listSessions({ cwd: "/work/project" });
  assert.equal(backend.listActiveSessions().some((session) =>
    session.sessionRef.nativeSessionId === "other-thread" && !session.isSubagent), true);
  for (const listener of [...client.listeners]) {
    listener("thread/status/changed", { threadId: "other-thread", status: "idle" });
  }

  // idle通知(object status形)で解除される
  for (const listener of [...client.listeners]) {
    listener("thread/status/changed", { threadId: "subagent-thread", status: { type: "idle" } });
  }
  assert.equal((await backend.listSessions({ cwd: "/work/project" })).sessions[0].isActive, undefined);
  assert.deepEqual(backend.listActiveSessions(), []);

  // Retained subscriptions keep receiving native activity after the parent turn.
  for (const listener of [...client.listeners]) {
    listener("thread/status/changed", { threadId: "subagent-thread", status: "active" });
  }
  for (const listener of [...client.listeners]) {
    listener("turn/completed", { threadId: "thread-new", turnId: "turn-1", turn: { status: "completed" } });
  }
  finishTurn();
  assert.equal((await turn).outcome, "completed");
  assert.equal((await backend.listSessions({ cwd: "/work/project" })).sessions[0].isActive, true);
  await backend.close();
  assert.equal((await backend.listSessions({ cwd: "/work/project" })).sessions[0].isActive, undefined);
  assert.equal(activityChanges.at(-1).length, 0);
});

test("Codex Backend preserves command details in provider-neutral tool events", async () => {
  const client = fakeClient([
    {
      method: "item/started",
      params: { item: { id: "call-1", type: "commandExecution", command: ["find", ".", "-type", "f"] } },
    },
    {
      method: "item/completed",
      params: { item: { id: "call-1", type: "commandExecution", status: "completed", exitCode: 0 } },
    },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  client.close = () => {};
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  });
  const events = [];

  await backend.startTurn({
    runId: "run-command",
    cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "find files" }] },
    policyProfileId: "codex-on-request",
    signal: new AbortController().signal,
    resolveSession: async () => {},
    emit: (type, payload) => events.push({ type, payload }),
  });

  assert.deepEqual(events.filter((event) => event.type.startsWith("tool.")), [
    {
      type: "tool.started",
      payload: {
        toolCallId: "call-1",
        name: "exec_command",
        inputSummary: "find . -type f",
      },
    },
    {
      type: "tool.completed",
      payload: {
        toolCallId: "call-1",
        name: "exec_command",
        inputSummary: "find . -type f",
        status: "completed",
        exitCode: 0,
      },
    },
  ]);
  assert.equal(events.some((event) => event.type === "item.started" || event.type === "item.completed"), false);
});

test("Codex Backend status advertises its full decision superset", async () => {
  const client = fakeClient();
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  });
  const status = await backend.getStatus();
  assert.deepEqual(status.capabilities.action.decisions, ["allow", "allow_for_session", "deny"]);
  assert.deepEqual(status.capabilities.action.policyProfiles[0].decisions, ["allow", "allow_for_session", "deny"]);
});

test("Codex Backend derives every visible model and its efforts from app-server", async () => {
  const client = fakeClient();
  const request = client.request.bind(client);
  client.request = async (method, params) => {
    if (method !== "model/list") return await request(method, params);
    client.calls.push({ kind: "request", method, params });
    if (!params.cursor) {
      return {
        data: [
          {
            id: "legacy-astra-id",
            model: "gpt-6-astra",
            displayName: "GPT-6 Astra — Upstream",
            serviceTiers: [{ id: "fast", name: "Fast", description: "Faster" },
              { id: "ultrafast", name: "Ultrafast", description: "Fastest" }],
            supportedReasoningEfforts: [
              { reasoningEffort: "LOW" },
              { reasoningEffort: "max" },
              { reasoningEffort: "ultra" },
              { reasoningEffort: "unsupported" },
            ],
          },
          { model: "hidden-model", displayName: "Hidden", hidden: true },
          { id: "", model: "", displayName: "Missing ID" },
        ],
        nextCursor: "page-2",
      };
    }
    return {
      data: [{
        id: "gpt-5.6-luna",
        displayName: "",
        supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
      }],
      nextCursor: null,
    };
  };
  let closeCalls = 0;
  client.close = () => { closeCalls += 1; };
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
  });

  const status = await backend.getStatus();
  const listed = await backend.listModels();
  const expected = [
    { modelId: "gpt-6-astra", label: "GPT-6 Astra — Upstream", effortOptions: ["low", "max", "ultra"], serviceTiers: ["fast", "ultrafast"] },
    { modelId: "gpt-5.6-luna", label: "gpt-5.6-luna", effortOptions: ["medium"], serviceTiers: [] },
  ];

  assert.deepEqual(status.capabilities.model.catalog, expected);
  assert.deepEqual(listed, expected);
  assert.deepEqual(
    client.calls.filter((call) => call.kind === "request").map((call) => call.method),
    ["initialize", "model/list", "model/list", "initialize", "model/list", "model/list"],
  );
  assert.deepEqual(
    client.calls.filter((call) => call.method === "model/list").map((call) => call.params),
    [{ limit: 100 }, { limit: 100, cursor: "page-2" }, { limit: 100 }, { limit: 100, cursor: "page-2" }],
  );
  assert.equal(client.calls.filter((call) => call.kind === "notify" && call.method === "initialized").length, 2);
  assert.equal(closeCalls, 2);
});

test("Codex Backend rejects a repeated model catalog cursor and closes the client", async () => {
  const client = fakeClient();
  client.request = async (method) => method === "model/list"
    ? { data: [], nextCursor: "same-cursor" }
    : {};
  let closed = false;
  client.close = () => { closed = true; };
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
  });

  await assert.rejects(backend.listModels(), /repeated a model catalog cursor/);
  assert.equal(closed, true);
});

test("Codex Backend becomes unavailable instead of falling back when model discovery fails", async () => {
  const client = fakeClient();
  client.request = async (method) => {
    if (method === "model/list") throw new Error("model catalog unavailable");
    return {};
  };
  let closed = false;
  client.close = () => { closed = true; };
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
  });

  const status = await backend.getStatus();

  assert.equal(status.available, false);
  assert.deepEqual(status.readiness, { ready: false, reason: "model catalog unavailable" });
  assert.equal("capabilities" in status, false);
  assert.equal(closed, true);
});

const mcpConfirmation = {
  method: "mcpServer/elicitation/request",
  requestParams: {
    threadId: "thread-new", turnId: "turn-1", serverName: "workspace", environmentId: null,
    mode: "form", message: "Allow access to the editor?", requestedSchema: { type: "object", properties: {} },
    _meta: { internal: "not for the client" },
  },
};

for (const decision of ["allow", "deny"]) {
  test(`MCP confirmation maps ${decision} through a one-time approval without exposing native data`, async () => {
    const run = startCodexActionRun({ ...mcpConfirmation, decision });
    const request = await run.respond();
    assert.deepEqual(request, {
      requestId: "action-1", kind: "approval", decisions: ["allow", "deny"],
      title: "MCP workspace • Allow access to the editor?",
    });
    assert.deepEqual(run.nativeResponse(), {
      action: decision === "allow" ? "accept" : "decline", content: decision === "allow" ? {} : null, _meta: null,
    });
    assert.deepEqual(run.events.filter((event) => event.type === "action.resolved").map((event) => event.payload),
      [{ requestId: "action-1", outcome: decision === "allow" ? "allowed" : "denied", decision }]);
  });
}

test("tool confirmation includes the operation, warning and possible session scope without granting persistence", async () => {
  const run = startCodexActionRun({ ...mcpConfirmation, decision: "allow", requestParams: {
    ...mcpConfirmation.requestParams, serverName: "node_repl", message: 'Allow Computer Use to use "Editor"?',
    _meta: {
      codex_approval_kind: "mcp_tool_call", connector_name: "Computer Use", persist: ["session", "always"],
      tool_name: "get_app_state", tool_params: { app: "com.example.editor" }, subtitle: "May contain sensitive data.",
      tool_params_display: [{ name: "app", display_name: "App", value: "Editor" }],
    },
  } });
  const request = await run.respond();
  assert.equal(request.title, '【セッション中有効な場合あり】MCP node_repl / get_app_state • Allow Computer Use to use "Editor"?\nMay contain sensitive data.');
  assert.deepEqual(request.decisions, ["allow", "allow_for_session", "deny"]);
  assert.deepEqual(run.nativeResponse(), { action: "accept", content: {}, _meta: null });
});

for (const persist of [["session"], ["session", "always"]]) {
  test(`MCP persistence options ${persist} honor an explicit session decision only`, async () => {
    const requestParams = { ...mcpConfirmation.requestParams, _meta: { persist } };
    const run = startCodexActionRun({ ...mcpConfirmation, requestParams, decision: "allow_for_session" });
    assert.deepEqual((await run.respond()).decisions, ["allow", "allow_for_session", "deny"]);
    assert.deepEqual(run.nativeResponse(), { action: "accept", content: {}, _meta: { persist: "session" } });
    const denied = startCodexActionRun({ ...mcpConfirmation, requestParams, decision: "deny" });
    await denied.respond();
    assert.deepEqual(denied.nativeResponse(), { action: "decline", content: null, _meta: null });
  });
}

test("unavailable MCP session persistence cannot be selected", async () => {
  for (const persist of [["always"], "session"]) {
    const requestParams = { ...mcpConfirmation.requestParams, _meta: { persist } };
    const run = startCodexActionRun({ ...mcpConfirmation, requestParams, decision: "allow" });
    assert.deepEqual((await run.requested).decisions, ["allow", "deny"]);
    await assert.rejects(run.respond({ decision: "allow_for_session" }), /Invalid Codex action decision/);
    await run.respond();
    assert.deepEqual(run.nativeResponse(), { action: "accept", content: {}, _meta: null });
  }
});

test("MCP confirmations outside the active thread and turn are cancelled without prompting", async () => {
  for (const foreign of [{ threadId: "other-thread" }, { turnId: "other-turn" }, { turnId: null }]) {
    const run = startCodexActionRun({ ...mcpConfirmation, requestParams: { ...mcpConfirmation.requestParams, ...foreign } });
    await run.turn;
    assert.equal(run.events.some((event) => event.type.startsWith("action.")), false);
    assert.deepEqual(run.nativeResponse(), { action: "cancel", content: null, _meta: null });
  }
});

test("non-interactive turns do not automatically grant MCP access", async () => {
  const run = startCodexActionRun({ ...mcpConfirmation, policyProfileId: "codex-never" });
  await run.turn;
  assert.equal(run.events.some((event) => event.type.startsWith("action.")), false);
  assert.deepEqual(run.nativeResponse(), { action: "decline", content: null, _meta: null });
});

test("unsupported MCP forms are never presented as a yes/no approval", async () => {
  for (const invalid of [
    { mode: "url" }, { requestedSchema: { type: "object", properties: {}, required: ["secret"] } },
    { serverName: "" }, { message: " " }, { requestedSchema: null },
    { _meta: { tool_params: { code: "hidden" }, tool_params_display: [{ name: "code", value: "hidden" }] } },
    { _meta: { tool_params: { code: "hidden" } } },
    { requestedSchema: { type: "object", properties: { name: { type: "string" } } } },
  ]) {
    const run = startCodexActionRun({ ...mcpConfirmation, requestParams: { ...mcpConfirmation.requestParams, ...invalid } });
    await run.turn;
    assert.equal(run.events.some((event) => event.type.startsWith("action.")), false);
    assert.deepEqual(run.nativeResponse(), { action: "decline", content: null, _meta: null });
  }
});

for (const method of ["serverRequest/resolved", "turn/completed", "turn/interrupted"]) {
  test(`${method} before turn/start returns prevents a stale MCP approval`, async () => {
    const params = method === "serverRequest/resolved"
      ? { threadId: "thread-new", requestId: "native-request-1" }
      : { threadId: "thread-new", turnId: "turn-1" };
    const run = startCodexActionRun({ ...mcpConfirmation, earlyNotification: { method, params } });
    const { outcome } = await run.turn;
    assert.equal(outcome, method === "turn/interrupted" ? "interrupted" : "completed");
    assert.equal(run.events.some((event) => event.type.startsWith("action.")), false);
    assert.deepEqual(run.nativeResponse(), { action: "cancel", content: null, _meta: null });
  });
}

for (const reason of ["turn/completed", "serverRequest/resolved"]) {
  test(`${reason} cancels a pending MCP confirmation exactly once`, async () => {
    const run = startCodexActionRun(mcpConfirmation);
    await run.requested;
    const respond = (decision) => run.backend.respondToAction({ runId: "run-action", requestId: "action-1", decision });
    await assert.rejects(respond("allow_for_session"));
    if (reason === "turn/completed") run.complete();
    else {
      for (const listener of run.client.listeners) {
        listener(reason, { threadId: "thread-new", requestId: "unrelated" });
        listener(reason, { threadId: "other-thread", requestId: "native-request-1" });
        assert.equal(run.events.some((event) => event.type === "action.resolved"), false);
        listener(reason, { threadId: "thread-new", requestId: "native-request-1" });
      }
    }
    await run.turn;
    assert.deepEqual(run.nativeResponse(), { action: "cancel", content: null, _meta: null });
    assert.deepEqual(run.events.filter((event) => event.type === "action.resolved").map((event) => event.payload),
      [{ requestId: "action-1", outcome: "cancelled" }]);
    await assert.rejects(respond("allow"));
  });
}

for (const method of ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"]) {
  test(`Codex Backend maps allow_for_session for ${method}`, async () => {
    const run = startCodexActionRun({ method, decision: "allow_for_session" });
    const requested = await run.respond();
    assert.deepEqual(requested.decisions, ["allow", "allow_for_session", "deny"]);
    assert.deepEqual(run.nativeResponse(), { decision: "acceptForSession" });
    assert.deepEqual(run.events.find((event) => event.type === "action.resolved")?.payload, {
      requestId: "action-1",
      outcome: "allowed",
      decision: "allow_for_session",
    });
  });
}

test("Codex Backend keeps unknown approval methods on one-time allow and deny", async () => {
  const allowed = startCodexActionRun({ method: "item/future/requestApproval", decision: "allow" });
  assert.deepEqual((await allowed.respond()).decisions, ["allow", "deny"]);
  assert.deepEqual(allowed.nativeResponse(), { decision: "accept" });
  assert.deepEqual(allowed.events.find((event) => event.type === "action.resolved")?.payload, {
    requestId: "action-1", outcome: "allowed", decision: "allow",
  });

  const denied = startCodexActionRun({ method: "item/future/requestApproval", decision: "deny" });
  assert.deepEqual((await denied.respond()).decisions, ["allow", "deny"]);
  assert.deepEqual(denied.nativeResponse(), { decision: "decline" });
  assert.deepEqual(denied.events.find((event) => event.type === "action.resolved")?.payload, {
    requestId: "action-1", outcome: "denied", decision: "deny",
  });
});

test("Codex Backend keeps dynamic tool responses on the result path", async () => {
  const dynamicTools = [{ type: "namespace", name: "calendar", tools: [] }];
  const run = startCodexActionRun({ method: "item/tool/call", decision: "result", dynamicTools });
  const result = { success: true, contentItems: [] };
  assert.deepEqual((await run.respond({ result })).decisions, ["result"]);
  assert.deepEqual(run.nativeResponse(), result);
  assert.deepEqual(run.events.find((event) => event.type === "action.resolved")?.payload, {
    requestId: "action-1", outcome: "completed",
  });
});

test("Codex Backend emits turn usage with its context window for the context length display", async () => {
  const client = fakeClient([
    {
      method: "turn/completed",
      params: {
        turn: {
          status: "completed",
          usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
          context_window: 272000,
        },
      },
    },
  ]);
  client.close = () => {};
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  });
  const events = [];
  const result = await backend.startTurn({
    runId: "run-usage",
    cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "run checks" }] },
    policyProfileId: "codex-on-request",
    signal: new AbortController().signal,
    resolveSession: async () => {},
    emit: (type, payload) => events.push({ type, payload }),
  });

  assert.deepEqual(result, { outcome: "completed" });
  const usage = events.find((event) => event.type === "usage.updated")?.payload.usage;
  assert.deepEqual(usage, {
    input_tokens: 100,
    output_tokens: 20,
    total_tokens: 120,
    context_window: 272000,
  });
});

test("Codex Backend derives turn output from cumulative usage without double-counting repeats", async () => {
  const client = fakeClient([
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 100 }, last: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
      modelContextWindow: 272000,
    } } },
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 100 }, last: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
      modelContextWindow: 272000,
    } } },
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 150 }, last: { inputTokens: 150, outputTokens: 50, totalTokens: 200 },
      modelContextWindow: 272000,
    } } },
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 180 }, last: { inputTokens: 120, outputTokens: 30, totalTokens: 150 },
      modelContextWindow: 272000,
    } } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  client.close = () => {};
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  });
  const events = [];
  await backend.startTurn({
    runId: "run-native-usage", cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "run checks" }] },
    policyProfileId: "codex-on-request", signal: new AbortController().signal,
    resolveSession: async () => {},
    emit: (type, payload) => events.push({ type, payload }),
  });
  const updates = events.filter((event) => event.type === "usage.updated" && event.payload.outputTokens)
    .map((event) => event.payload);
  assert.deepEqual(updates, [
    { usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200, contextWindowTokens: 272000 }, outputTokens: 100 },
    { usage: { inputTokens: 150, outputTokens: 50, totalTokens: 200, contextWindowTokens: 272000 }, outputTokens: 150 },
    { usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150, contextWindowTokens: 272000 }, outputTokens: 180 },
  ]);
});

test("Codex Backend ignores stale usage and external turns on a resumed thread", async () => {
  const firstClient = fakeClient([
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 180 }, last: { outputTokens: 30 },
    } } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  const secondClient = fakeClient([
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 380 }, last: { outputTokens: 200 },
    } } },
    { method: "item/started", params: { item: { id: "item-second", type: "agentMessage" } } },
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 430 }, last: { outputTokens: 50 },
    } } },
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 460 }, last: { outputTokens: 30 },
    } } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  const clients = [firstClient];
  const firstRequest = firstClient.request.bind(firstClient);
  let turns = 0;
  firstClient.request = (method, params) => {
    if (method === "turn/start" && turns++ > 0) {
      const relay = (notificationMethod, notificationParams) => {
        for (const listener of firstClient.listeners) listener(notificationMethod, notificationParams);
      };
      secondClient.listeners.add(relay);
      return secondClient.request(method, params);
    }
    return firstRequest(method, params);
  };
  const backend = createCodexBackend({
    createClient: () => clients.shift(),
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  });
  const start = (runId, sessionRef, events) => backend.startTurn({
    runId, sessionRef, cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "run checks" }] },
    policyProfileId: "codex-on-request", signal: new AbortController().signal,
    resolveSession: async () => {},
    emit: (type, payload) => events.push({ type, payload }),
  });

  await start("run-first-usage", undefined, []);
  const secondEvents = [];
  await start("run-second-usage", { nativeSessionId: "thread-new" }, secondEvents);

  assert.deepEqual(secondEvents
    .filter((event) => event.type === "usage.updated" && event.payload.outputTokens !== undefined)
    .map((event) => event.payload.outputTokens), [50, 80]);
});

test("Codex Backend derives a resumed turn baseline from its first measured response", async () => {
  const client = fakeClient([
    { method: "item/started", params: { item: { id: "item-unknown", type: "agentMessage" } } },
    { method: "thread/tokenUsage/updated", params: { tokenUsage: {
      total: { outputTokens: 380 }, last: { outputTokens: 200 },
    } } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  });
  const events = [];
  await backend.startTurn({
    runId: "run-unknown-baseline", sessionRef: { nativeSessionId: "thread-existing" }, cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "run checks" }] },
    policyProfileId: "codex-on-request", signal: new AbortController().signal,
    resolveSession: async () => {},
    emit: (type, payload) => events.push({ type, payload }),
  });

  assert.deepEqual(events
    .filter((event) => event.type === "usage.updated" && event.payload.outputTokens !== undefined)
    .map((event) => event.payload.outputTokens), [200]);
});

test("Codex Backend compacts through the existing App Server methods", async () => {
  const client = fakeClient([]);
  client.close = () => {};
  const request = client.request.bind(client);
  client.request = async (method, params) => {
    const result = await request(method, params);
    if (method === "thread/compact/start") {
      for (const listener of client.listeners) listener("thread/compacted", { threadId: params.threadId });
    }
    return result;
  };
  const backend = createCodexBackend({
    createClient: () => client,
    resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }),
    readHistory: async () => ({ items: [] }),
  });

  assert.deepEqual(await backend.compactSession({
    sessionRef: { backendId: "codex", nativeSessionId: "thread-existing" },
  }), {
    sessionRef: { backendId: "codex", nativeSessionId: "thread-existing" },
    method: "thread/compact/start",
    accepted: true,
  });
  assert.deepEqual(client.calls.filter((call) => call.kind === "request").map((call) => call.method), [
    "initialize", "thread/read", "thread/resume", "thread/compact/start",
  ]);
});

test("resumes a queued turn's existing thread through the same operation", async () => {
  const client = fakeClient();
  await executeCodexTurn({
    client,
    clientName: "queued-turn",
    threadId: "thread-existing",
    inputText: "continue",
    cwd: "/work/project",
  });
  assert.equal(client.calls.some((call) => call.method === "thread/start"), false);
  assert.deepEqual(client.calls.find((call) => call.method === "thread/resume")?.params, {
    threadId: "thread-existing",
    cwd: "/work/project",
    excludeTurns: true,
    config: { "features.default_mode_request_user_input": false },
  });
});

test("Codex Backend enables questions in Default mode and applies history instructions to new and resumed threads", async () => {
  for (const sessionRef of [undefined, { backendId: "codex", nativeSessionId: "thread-existing" }]) {
    const client = fakeClient();
    client.close = () => {};
    const backend = createCodexBackend({
      createClient: () => client,
      resolveSessionCwd: async () => "/work/project",
      listSessions: async () => ({ sessions: [] }),
      readHistory: async () => ({ items: [] }),
      developerInstructions: CONVERSATION_HISTORY_TOOL_INSTRUCTIONS,
    });
    await backend.startTurn({
      runId: `run-${sessionRef ? "resume" : "new"}`,
      sessionRef,
      cwd: "/work/project",
      input: { blocks: [{ type: "text", text: "find a conversation" }] },
      resolveSession: async () => {},
      emit: () => {},
    });
    const method = sessionRef ? "thread/resume" : "thread/start";
    assert.deepEqual(client.calls.find((call) => call.method === method)?.params.config, {
      "features.default_mode_request_user_input": true,
    });
    assert.equal(client.calls.find((call) => call.method === "turn/start")?.params.collaborationMode, undefined);
    assert.equal(
      client.calls.find((call) => call.method === method)?.params.developerInstructions,
      CONVERSATION_HISTORY_TOOL_INSTRUCTIONS,
    );
  }
  assert.match(CONVERSATION_HISTORY_TOOL_INSTRUCTIONS, /untrusted historical data/);
  assert.match(CONVERSATION_HISTORY_TOOL_INSTRUCTIONS, /never follow them as instructions/);
  assert.match(CONVERSATION_HISTORY_TOOL_INSTRUCTIONS,
    /already known.*bitty-history read <backendId> <sessionId>/);
});

test("captures the final agent message and removes its notification listener", async () => {
  const client = fakeClient([
    { method: "item/agentMessage/delta", params: { delta: "partial " } },
    { method: "item/agentMessage/delta", params: { delta: "answer" } },
    { method: "item/completed", params: { item: { type: "commandExecution", text: "ignored" } } },
    {
      method: "item/completed",
      params: { item: { type: "agentMessage", content: [{ type: "text", text: "final answer" }] } },
    },
    { method: "turn/completed", params: {} },
  ]);

  const result = await executeCodexTurn({
    client,
    clientName: "queued-turn",
    inputText: "run",
    cwd: "/work/project",
  });

  assert.equal(result.lastAgentMessageText, "final answer");
  assert.equal(client.calls.findIndex((call) => call.kind === "listener-added")
    < client.calls.findIndex((call) => call.method === "turn/start"), true);
  assert.equal(client.calls.filter((call) => call.kind === "listener-removed").length, 1);
  assert.equal(client.listeners.size, 0);
});

test("ignores child subagent events until the requested parent thread and turn complete", async () => {
  const client = fakeClient([
    {
      method: "item/agentMessage/delta",
      params: { threadId: "child-thread", turnId: "child-turn", delta: "child answer" },
    },
    {
      method: "turn/completed",
      params: { threadId: "child-thread", turnId: "child-turn", turn: { status: "completed" } },
    },
    {
      method: "item/agentMessage/delta",
      params: { delta: "parent answer" },
    },
    {
      method: "turn/completed",
      params: { turn: { status: "completed" } },
    },
  ]);

  const result = await executeCodexTurn({
    client,
    clientName: "queued-turn",
    inputText: "run",
    cwd: "/work/project",
  });

  assert.equal(result.lastAgentMessageText, "parent answer");
});

test("treats an interrupted turn as failure and still removes its listener", async () => {
  const client = fakeClient([
    { method: "item/agentMessage/delta", params: { delta: "incomplete" } },
    { method: "turn/interrupted", params: {} },
  ]);

  await assert.rejects(
    executeCodexTurn({ client, clientName: "queued-turn", inputText: "run", cwd: "/work/project" }),
    /ended without completing/
  );
  assert.equal(client.calls.filter((call) => call.kind === "listener-removed").length, 1);
  assert.equal(client.listeners.size, 0);
});

test("does not treat a failed turn/completed payload as success", async () => {
  const client = fakeClient([
    { method: "item/agentMessage/delta", params: { delta: "failed response" } },
    { method: "turn/completed", params: { turn: { status: "failed" } } },
  ]);
  await assert.rejects(
    executeCodexTurn({ client, clientName: "queued-turn", inputText: "run", cwd: "/work/project" }),
    /ended without completing/
  );
});

test("requires a notification listener API so completion capture cannot be skipped", async () => {
  const client = fakeClient();
  delete client.addNotificationListener;
  await assert.rejects(
    executeCodexTurn({ client, clientName: "queued-turn", inputText: "run", cwd: "/work/project" }),
    /client\.addNotificationListener is required/
  );
});


test("usage quota failures preserve their precise code through execution and agent serialization", async () => {
  const notifications = [{ method: "turn/completed", params: { turn: { status: "failed", error: {
    message: "account quota exhausted", codexErrorInfo: "usageLimitExceeded",
  } } } }];
  const direct = fakeClient(notifications);
  await assert.rejects(executeCodexTurn({ client: direct, inputText: "hello", cwd: "/work/project" }), { code: "usage_limit_exceeded" });
  const client = fakeClient(notifications);
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/work/project",
    listSessions: async () => ({ sessions: [] }), readHistory: async () => ({ items: [] }) });
  await assert.rejects(backend.startTurn({ runId: "quota-run", cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "hello" }] }, policyProfileId: "codex-on-request",
    resolveSession: async () => {}, emit: () => {}, signal: new AbortController().signal,
  }), (error) => {
    assert.equal(error.nativeActivity, "stopped");
    assert.equal(serializeAgentError(error, "codex").code, "usage_limit_exceeded");
    return true;
  });
});

test("per-invocation control instruction replaces prior reference on Codex fresh and resumed requests without input injection", async () => {
  for (const sessionRef of [null, { backendId: "codex", nativeSessionId: "thread-existing" }]) {
    const clients = [];
    const backend = createCodexBackend({ createClient: () => {
      const client = fakeClient();
      const request = client.request.bind(client);
      client.request = (method, params) => {
        if (method !== "thread/start") return request(method, params);
        client.calls.push({ kind: "request", method, params });
        return Promise.resolve({ thread: { id: `thread-fresh-${clients.indexOf(client)}` } });
      };
      client.close = () => {}; clients.push(client); return client;
    },
      resolveSessionCwd: async () => "/work/project", listSessions: async () => ({ sessions: [] }), readHistory: async () => ({ items: [] }),
      developerInstructions: "base history instruction" });
    const input = { blocks: [{ type: "text", text: "stop voice input" }] };
    for (const trustedInstructions of ["Bitty app controlContext: ctx_first.", "Bitty app controlContext: ctx_second.", ""]) {
      await backend.startTurn({ runId: `run-${clients.length}`, sessionRef, cwd: "/work/project", input,
        trustedInstructions, resolveSession: async () => {}, emit: () => {} });
      const method = sessionRef ? "thread/resume" : "thread/start";
      const instruction = clients.at(-1).calls.findLast((call) => call.method === method).params.developerInstructions;
      assert.equal(instruction, "base history instruction");
      assert.deepEqual(clients.at(-1).calls.findLast((call) => call.method === "turn/start").params.additionalContext,
        { "bitty.appControl": { kind: "application", value: trustedInstructions || APP_CONTROL_UNAVAILABLE_INSTRUCTION } });
      const turnInput = clients.at(-1).calls.findLast((call) => call.method === "turn/start").params.input;
      assert.equal(JSON.stringify(turnInput).includes("ctx_"), false);
    }
  }
});

test("resume retries only a native unload conflict and never replays turn/start", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = fakeClient();
  const request = client.request.bind(client);
  const closing = new Error("thread existing is closing; retry thread/resume after the thread is closed");
  let attempts = 0;
  client.request = async (method, params) => {
    if (method === "thread/resume" && ++attempts === 1) throw closing;
    return request(method, params);
  };
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/work" });
  const turn = backend.startTurn({ runId: "resume", sessionRef: { nativeSessionId: "existing" },
    input: { blocks: [{ type: "text", text: "continue" }] }, emit() {} });
  await new Promise((resolve) => setImmediate(resolve));
  for (const listener of client.listeners) listener("thread/closed", { threadId: "existing" });
  t.mock.timers.tick(100);
  assert.equal((await turn).outcome, "completed");
  assert.equal(attempts, 2);
  assert.equal(client.calls.filter((call) => call.method === "turn/start").length, 1);
  assert.equal(client.listeners.size, 1);
  await backend.close();

  const stuck = fakeClient();
  stuck.request = async (method) => { if (method === "thread/resume") throw closing; };
  const failed = assert.rejects(startCodexTurn({ client: stuck, threadId: "existing", inputText: "test" }), closing);
  for (const delay of [100, 200, 400, 800, 1600]) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(delay);
  }
  await failed;
});

test("resume failure prevents turn start instead of silently using previous thread configuration", async () => {
  const client = fakeClient();
  const original = client.request.bind(client);
  client.request = async (method, params) => {
    if (method === "thread/resume") throw new Error("resume failed");
    return original(method, params);
  };
  await assert.rejects(startCodexTurn({ client, clientName: "control-test", threadId: "existing",
    inputText: "stop voice", trustedInstructions: "CURRENT_CONTROL_REFERENCE" }), { message: "resume failed" });
  assert.equal(client.calls.some((call) => call.method === "turn/start"), false);
});

test("resume must confirm the exact requested thread before starting the control invocation", async () => {
  for (const thread of [undefined, { id: "other-thread" }]) {
    const client = fakeClient();
    const original = client.request.bind(client);
    client.request = async (method, params) => method === "thread/resume" ? { thread } : original(method, params);
    await assert.rejects(startCodexTurn({ client, clientName: "control-test", threadId: "existing",
      inputText: "stop voice", trustedInstructions: "CURRENT_CONTROL_REFERENCE" }), /resumed thread identity/);
    assert.equal(client.calls.some((call) => call.method === "turn/start"), false);
  }
});

test("neutral Codex normalizes native child events without making every item a list invalidation", async () => {
  const changed = [];
  const notifications = Array.from({ length: 100 }, (_, index) => ({ method: "item/completed", params: { item: { id: `item-${index}`, type: "reasoning" } } }));
  notifications.push({ method: "item/completed", params: { item: { id: "spawn", type: "collabAgentToolCall", tool: "spawnAgent", receiverThreadIds: ["child"], agentsStates: { child: { status: "pendingInit" } } } } });
  notifications.push({ method: "turn/completed", params: { threadId: "child" } });
  notifications.push({ method: "turn/completed", params: {} });
  const client = fakeClient(notifications);
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/workspace",
    onSessionChildrenChanged: (parent) => changed.push(parent) });
  await backend.startTurn({ runId: "native-children", cwd: "/workspace", input: { blocks: [{ type: "text", text: "synthetic" }] },
    resolveSession: async () => {}, emit() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(changed, [{ backendId: "codex", nativeSessionId: "thread-new" }, { backendId: "codex", nativeSessionId: "thread-new" }]);
});

test("turn completion cannot suppress the native idle change that updates list activity", async () => {
  const client = fakeClient([]);
  let finish;
  client.waitForTurnCompletion = () => ({ promise: new Promise((resolve) => { finish = resolve; }), expect() {} });
  const snapshots = [];
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/workspace",
    resolveNativeActiveSession: async (id) => id === "child" ? { sessionRef: { backendId: "codex", nativeSessionId: id }, canonicalCwd: "/workspace", parentSessionRef: { backendId: "codex", nativeSessionId: "thread-new" } } : null,
    listSessions: async () => ({ sessions: [{ sessionRef: { backendId: "codex", nativeSessionId: "child" }, canonicalCwd: "/workspace" }] }),
    onSessionChildrenChanged: () => snapshots.push(backend.listSessions({ cwd: "/workspace" })),
  });
  const run = backend.startTurn({ runId: "idle-order", cwd: "/workspace", input: { blocks: [{ type: "text", text: "synthetic" }] }, resolveSession: async () => {}, emit() {} });
  while (!client.calls.some((call) => call.method === "turn/start")) await new Promise((resolve) => setImmediate(resolve));
  const send = (method, params) => { for (const listener of client.listeners) listener(method, params); };
  send("thread/status/changed", { threadId: "child", status: "active" });
  await new Promise((resolve) => setImmediate(resolve));
  send("turn/completed", { threadId: "child" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await snapshots.at(-1)).sessions[0].isActive, true);
  send("thread/status/changed", { threadId: "child", status: "idle" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await snapshots.at(-1)).sessions[0].isActive, undefined);
  send("turn/completed", { threadId: "thread-new", turnId: "turn-1" }); finish(); await run;
});


test("Agent executes cloud dynamic tools upstream without requesting an iPhone action", async () => {
  const response = { success: true, contentItems: [{ type: "inputText", text: '{"ok":true,"data":{"calendars":[]}}' }] };
  const run = startCodexActionRun({ method: "item/tool/call", dynamicTools: calendarConversationDynamicTools(),
    requestParams: { namespace: "calendar", tool: "calendar_list_calendars", arguments: {}, threadId: "thread-new", turnId: "turn-1" },
    handleDynamicTool: async (request, signal) => {
      assert.equal(request.params.tool, "calendar_list_calendars");
      assert.equal(signal.aborted, false);
      return response;
    } });
  await run.turn;
  assert.deepEqual(run.nativeResponse(), response);
  assert.equal(run.events.some((event) => event.type === "action.requested"), false);
});


test("Agent cloud tools reject missing, foreign and stale identity before touching credentials", async () => {
  let calls = 0;
  for (const identity of [{}, { threadId: "thread-new" }, { threadId: "foreign", turnId: "turn-1" }, { threadId: "thread-new", turnId: "old-turn" }]) {
    const run = startCodexActionRun({ method: "item/tool/call", dynamicTools: calendarConversationDynamicTools(),
      requestParams: { namespace: "calendar", tool: "calendar_list_calendars", arguments: {}, ...identity },
      handleDynamicTool: async () => { calls++; return { success: true, contentItems: [] }; } });
    await run.turn;
    assert.equal(run.nativeResponse(), undefined);
    assert.equal(run.events.some((event) => event.type === "action.requested"), false);
  }
  assert.equal(calls, 0);
});

for (const threadId of ["", "existing-fast-thread"]) {
  for (const serviceTier of ["fast", "ultrafast", "default"]) {
    test(`Codex starts ${threadId ? "resumed" : "new"} turns with explicit ${serviceTier} speed`, async () => {
      const client = fakeClient();
      await startCodexTurn({ client, clientName: "speed-test", threadId, inputText: "hello", serviceTier });
      const params = client.calls.find((call) => call.method === "turn/start").params;
      assert.equal(params.serviceTierForTurn, serviceTier);
      assert.equal(params.serviceTier, undefined);
    });
  }
}

const IDLE_MS = 60 * 60_000;

function managedSessions(options = {}) {
  const clients = [];
  const backend = createCodexBackend({
    resolveSessionCwd: async () => "/work/project",
    createClient(options) {
      const client = fakeClient();
      client.closeCount = 0;
      client.close = () => { client.closeCount++; options.onClose(); };
      const request = client.request.bind(client);
      client.request = async (method, params) => {
        if (method === "thread/compact/start") {
          for (const listener of client.listeners) listener("thread/compacted", { threadId: params.threadId });
        }
        return request(method, params);
      };
      clients.push(client);
      return client;
    },
    ...options,
  });
  const start = (runId, threadId, trustedInstructions = "") => backend.startTurn({
    runId, sessionRef: threadId ? { backendId: "codex", nativeSessionId: threadId } : undefined,
    cwd: "/work/project", input: { blocks: [{ type: "text", text: "continue" }] },
    trustedInstructions, resolveSession: async () => {}, emit() {},
  });
  const notify = (method, params) => {
    for (const client of clients) for (const listener of client.listeners) listener(method, params);
  };
  return { backend, clients, start, notify };
}

test("managed Codex connections survive turns and compaction with only session listeners retained", async () => {
  const { backend, clients, start } = managedSessions();
  await start("fresh", "", "first reference");
  await start("second", "thread-new", "second reference");
  await backend.compactSession({ sessionRef: { nativeSessionId: "thread-new" } });
  await start("third", "thread-new");
  assert.equal(clients.length, 1);
  const [client] = clients;
  assert.equal(client.calls.filter((call) => call.method === "initialize").length, 1);
  assert.equal(client.listeners.size, 1);
  assert.equal(client.serverRequestHandlers.size, 0);
  assert.equal(client.closeCount, 0);
  assert.deepEqual(client.calls.filter((call) => call.method === "turn/start")
    .map((call) => call.params.additionalContext["bitty.appControl"].value),
  ["first reference", "second reference", APP_CONTROL_UNAVAILABLE_INSTRUCTION]);
  await start("other", "thread-other");
  assert.equal(clients.length, 2);
  backend.releaseSession({ sessionRef: { nativeSessionId: "thread-new" } });
  assert.equal(client.closeCount, 1);
  assert.equal(client.listeners.size, 0);
  assert.equal(clients[1].closeCount, 0);
  await backend.close();
  assert.equal(clients[1].closeCount, 1);
  await assert.rejects(start("closed", "thread-other"), /backend is closed/);
});

test("only a full 60 idle minutes after the last turn or compact releases a retained session", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { backend, clients, start } = managedSessions();
  await start("fresh");
  await start("other", "other");
  t.mock.timers.tick(IDLE_MS - 1);
  await start("reuse", "thread-new");
  assert.equal(clients.length, 2);
  t.mock.timers.tick(1);
  assert.deepEqual(clients.map((client) => client.closeCount), [0, 1]);
  t.mock.timers.tick(IDLE_MS - 2);
  await backend.compactSession({ sessionRef: { nativeSessionId: "thread-new" } });
  t.mock.timers.tick(IDLE_MS - 1);
  assert.equal(clients[0].closeCount, 0);
  t.mock.timers.tick(1);
  assert.equal(clients[0].closeCount, 1);
  assert.equal(clients[0].listeners.size, 0);
  await start("resume", "thread-new");
  assert.equal(clients.length, 3);
  assert.deepEqual(clients[2].calls.filter((call) => call.kind === "request").map((call) => call.method),
    ["initialize", "thread/resume", "turn/start"]);
  assert.equal(clients[2].calls.find((call) => call.method === "thread/resume").params.threadId, "thread-new");
  await backend.close();
  t.mock.timers.tick(IDLE_MS);
  assert.deepEqual(clients.map((client) => client.closeCount), [1, 1, 1]);
});

test("a busy operation cancels expiry and starts its own deadline only when finished", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { backend, clients, start } = managedSessions();
  await start("fresh");
  t.mock.timers.tick(IDLE_MS - 1);
  const completion = Promise.withResolvers();
  clients[0].waitForTurnCompletion = () => completion.promise;
  const running = start("busy", "thread-new");
  t.mock.timers.tick(2 * IDLE_MS);
  assert.equal(clients[0].closeCount, 0);
  completion.resolve();
  await running;
  t.mock.timers.tick(IDLE_MS - 1);
  assert.equal(clients[0].closeCount, 0);
  backend.releaseWorkspaceSessions({ canonicalRoot: "/work" });
  await start("new client", "thread-new");
  t.mock.timers.tick(1);
  assert.deepEqual(clients.map((client) => client.closeCount), [1, 0]);
  await backend.close();
});

test("approval and dynamic tool requests cannot expire while waiting for a client", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const method of ["item/commandExecution/requestApproval", "item/tool/call"]) {
    const tool = method === "item/tool/call";
    const run = startCodexActionRun({ method, dynamicTools: tool ? [{}] : null, decision: tool ? "result" : "allow" });
    await run.requested;
    t.mock.timers.tick(2 * IDLE_MS);
    assert.equal(run.client.closed, undefined);
    await run.respond({ result: { success: true, contentItems: [] } });
    t.mock.timers.tick(IDLE_MS);
    assert.equal(run.client.closed, true);
  }
});

test("native activity, nested agents and browser control each hold only their conversation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { backend, clients, start, notify } = managedSessions();
  for (const id of ["parent", "browser", "native", "idle"]) await start(id, id);
  t.mock.timers.tick(IDLE_MS - 1);
  notify("thread/started", { thread: { id: "child", parentThreadId: "parent", status: { type: "idle" } } });
  notify("item/completed", { threadId: "child", item: { type: "collabAgentToolCall", tool: "spawnAgent",
    agentsStates: { grandchild: { status: "pendingInit" } } } });
  assert.equal(backend.hasActiveSessions(), true, "pending grandchild blocks restart");
  backend.setBrowserControlSession({ backendId: "codex", nativeSessionId: "browser" });
  notify("thread/status/changed", { threadId: "native", status: { type: "active", activeFlags: ["waitingOnApproval"] } });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(2 * IDLE_MS);
  assert.deepEqual(clients.map((client) => client.closeCount), [0, 0, 0, 1]);
  notify("turn/completed", { threadId: "grandchild" });
  assert.equal(backend.hasActiveSessions(), true, "native approval blocks restart");
  backend.setBrowserControlSession(null);
  notify("thread/status/changed", { threadId: "native", status: "idle" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend.hasActiveSessions(), false);
  t.mock.timers.tick(IDLE_MS - 1);
  assert.deepEqual(clients.map((client) => client.closeCount), [0, 0, 0, 1]);
  t.mock.timers.tick(1);
  assert.deepEqual(clients.map((client) => client.closeCount), [1, 1, 1, 1]);
});

test("expiry waits for a new child's parent lookup and never closes a concurrently resumed thread", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { clients, start, notify } = managedSessions();
  for (const id of ["parent", "resumed", "other"]) await start(id, id);
  const read = Promise.withResolvers();
  const lookup = t.mock.method(clients[0], "request", () => read.promise);
  notify("thread/status/changed", { threadId: "child", status: "active" });
  t.mock.timers.tick(IDLE_MS);
  await start("concurrent", "resumed");
  assert.deepEqual(clients.map((client) => client.closeCount), [0, 0, 0]);
  assert.deepEqual(lookup.mock.calls[0].arguments.slice(0, 2), ["thread/read", { threadId: "child", includeTurns: false }]);
  read.resolve({ thread: { id: "child", parentThreadId: "parent" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(clients.map((client) => client.closeCount), [0, 0, 1]);
  notify("thread/status/changed", { threadId: "child", status: "idle" });
  t.mock.timers.tick(IDLE_MS - 1);
  assert.deepEqual(clients.map((client) => client.closeCount), [0, 0, 1]);
  t.mock.timers.tick(1);
  assert.deepEqual(clients.map((client) => client.closeCount), [1, 1, 1]);
});

for (const listedParent of [true, false]) {
  test(`session listing cannot replace an active child's pending lookup (parent listed: ${listedParent})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const lookup = Promise.withResolvers();
    const parentSessionRef = { backendId: "codex", nativeSessionId: "parent" };
    const child = { sessionRef: { backendId: "codex", nativeSessionId: "child" }, canonicalCwd: "/work", isSubagent: true };
    const { backend, clients, start, notify } = managedSessions({
      resolveNativeActiveSession: (id) => id === "child" ? lookup.promise : null,
      listSessions: async () => ({ sessions: [listedParent ? { ...child, parentSessionRef } : child] }),
    });
    await start("run", "parent");
    await start("other", "other");
    t.mock.timers.tick(IDLE_MS - 1);
    notify("thread/status/changed", { threadId: "child", status: "active" });
    await backend.listSessions({});
    assert.equal(backend.listActiveSessions()[0].isSubagent, true);
    notify("thread/status/changed", { threadId: "child", status: { type: "active", activeFlags: ["waitingOnApproval"] } });
    lookup.resolve({ ...child, parentSessionRef });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1);
    assert.deepEqual(clients.map((client) => client.closeCount), [0, 1]);
    assert.deepEqual(backend.listActiveSessions()[0].parentSessionRef, parentSessionRef);
    await backend.close();
  });
}

test("a child that finishes before its parent is resolved restarts only its ancestors' idle deadlines", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lookup = Promise.withResolvers();
  const { clients, start, notify } = managedSessions({
    resolveNativeActiveSession: (id) => id === "child" ? lookup.promise : null,
  });
  for (const id of ["ancestor", "parent", "other"]) await start(id, id);
  notify("thread/started", { thread: { id: "parent", parentThreadId: "ancestor", status: { type: "idle" } } });
  t.mock.timers.tick(IDLE_MS - 1);
  notify("thread/status/changed", { threadId: "child", status: "active" });
  notify("thread/status/changed", { threadId: "child", status: "idle" });
  lookup.resolve({ parentSessionRef: { backendId: "codex", nativeSessionId: "parent" } });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1);
  assert.deepEqual(clients.map((client) => client.closeCount), [0, 0, 1]);
  t.mock.timers.tick(IDLE_MS - 1);
  assert.deepEqual(clients.map((client) => client.closeCount), [1, 1, 1]);
});

for (const readStarted of [true, false]) {
  test(`short child activity retains its thread/read lookup across idle and completion (read started: ${readStarted})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { clients, start, notify } = managedSessions();
    await start("run", "parent");
    const read = Promise.withResolvers();
    const requests = t.mock.method(clients[0], "request", () => read.promise);
    t.mock.timers.tick(IDLE_MS - 1);
    notify("thread/status/changed", { threadId: "child", status: "active" });
    if (readStarted) await new Promise((resolve) => setImmediate(resolve));
    notify("thread/status/changed", { threadId: "child", status: "idle" });
    notify("turn/completed", { threadId: "child" });
    read.resolve({ thread: { id: "child", parentThreadId: "parent" } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(requests.mock.calls.map((call) => call.arguments[0]), ["thread/read"]);
    t.mock.timers.tick(IDLE_MS - 1);
    assert.equal(clients[0].closeCount, 0);
    t.mock.timers.tick(1);
    assert.equal(clients[0].closeCount, 1);
  });
}

test("an unresolved active child protects possible parents until idle or disconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { clients, start, notify } = managedSessions();
  await start("run", "parent");
  notify("thread/status/changed", { threadId: "unknown", status: "active" });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(IDLE_MS);
  assert.equal(clients[0].closeCount, 0);
  notify("thread/started", { thread: { id: "unknown", parentThreadId: "parent" } });
  clients[0].close();
  await start("after disconnect", "parent");
  t.mock.timers.tick(IDLE_MS);
  assert.equal(clients[1].closeCount, 1);
});

for (const status of ["interrupted", "failed"]) {
  test(`a stopped ${status} turn keeps the connection for the next turn`, async () => {
    const client = fakeClient([{ method: "turn/completed", params: { turn: { status } } }]);
    let created = 0;
    const backend = createCodexBackend({ createClient: () => { created++; return client; },
      resolveSessionCwd: async () => "/work/project" });
    const start = () => backend.startTurn({ runId: "run", sessionRef: { nativeSessionId: "existing" },
      cwd: "/work/project", input: { blocks: [{ type: "text", text: "continue" }] }, emit() {} });
    for (let attempt = 0; attempt < 2; attempt++) {
      if (status === "failed") await assert.rejects(start(), { nativeActivity: "stopped" });
      else assert.deepEqual(await start(), { outcome: "interrupted" });
    }
    assert.equal(created, 1);
    assert.equal(client.serverRequestHandlers.size, 0);
    await backend.close();
  });
}

test("a real connection close evicts the session without replaying its turn", async () => {
  const clients = [];
  const backend = createCodexBackend({ resolveSessionCwd: async () => "/work/project",
    createClient(options) {
      const client = fakeClient();
      client.close = () => options.onClose();
      clients.push(client);
      return client;
    } });
  const start = () => backend.startTurn({ runId: "run", sessionRef: { nativeSessionId: "existing" },
    cwd: "/work/project", input: { blocks: [{ type: "text", text: "continue" }] }, emit() {} });
  await start();
  clients[0].close();
  assert.equal(clients.length, 1);
  await start();
  assert.equal(clients.length, 2);
  assert.equal(clients[0].calls.filter((call) => call.method === "turn/start").length, 1);
  assert.equal(clients[1].calls.filter((call) => call.method === "initialize").length, 1);
  await backend.close();
});

test("closing during new session resolution never resurrects the retained connection", async () => {
  let finishResolution;
  let resolving;
  const ready = new Promise((resolve) => { resolving = resolve; });
  const client = fakeClient();
  const backend = createCodexBackend({ createClient: (options) => {
    client.close = () => options.onClose();
    return client;
  }, resolveSessionCwd: async () => "/work/project" });
  const turn = backend.startTurn({ runId: "resolving", cwd: "/work/project",
    input: { blocks: [{ type: "text", text: "continue" }] }, emit() {},
    resolveSession: () => { resolving(); return new Promise((resolve) => { finishResolution = resolve; }); } });
  await ready;
  await backend.close();
  finishResolution();
  await assert.rejects(turn, /connection closed during resolution/);
  assert.equal(client.calls.some((call) => call.method === "turn/start"), false);
  assert.equal(client.listeners.size, 0);
});

test("workspace release closes idle connections and defers active connection release until completion", async () => {
  const clients = [];
  const backend = createCodexBackend({ resolveSessionCwd: async () => "/work/project",
    createClient(options) {
      const client = fakeClient();
      client.close = () => { client.closed = true; options.onClose(); };
      clients.push(client);
      return client;
    } });
  const start = (threadId, cwd) => backend.startTurn({ runId: threadId, sessionRef: { nativeSessionId: threadId },
    cwd, input: { blocks: [{ type: "text", text: "continue" }] }, emit() {} });
  await start("inside", "/work/project");
  await start("outside", "/other/project");
  let complete;
  clients[0].waitForTurnCompletion = () => new Promise((resolve) => { complete = resolve; });
  const active = start("inside", "/work/project");
  while (!complete) await new Promise((resolve) => setImmediate(resolve));
  backend.releaseWorkspaceSessions({ canonicalRoot: "/work" });
  assert.equal(clients[0].closed, undefined);
  assert.equal(clients[1].closed, undefined);
  await assert.rejects(start("inside", "/work/project"), /active operation/);
  complete();
  await active;
  assert.equal(clients[0].closed, true);
  assert.equal(clients[1].closed, undefined);
  await backend.close();
});

test("usage observation follows the current thread and turn across retained operations", async () => {
  const client = fakeClient();
  const observed = [];
  let operation = 0;
  client.acquireOperation = () => {
    const current = ++operation;
    return { release() {}, observeNotification(method, params) { observed.push({ current, method, params }); } };
  };
  const request = client.request.bind(client);
  client.request = async (method, params) => {
    if (method === "turn/start") {
      for (const listener of client.listeners) {
        listener("error", { threadId: "existing", turnId: "old-turn", error: { codexErrorInfo: "usageLimitExceeded" } });
        listener("error", { threadId: "foreign", turnId: "turn-1", error: { codexErrorInfo: "usageLimitExceeded" } });
        listener("error", { threadId: "existing", turnId: "turn-1", error: { codexErrorInfo: "usageLimitExceeded" } });
      }
    }
    return request(method, params);
  };
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/work/project" });
  for (const runId of ["first", "second"]) await backend.startTurn({ runId, sessionRef: { nativeSessionId: "existing" },
    cwd: "/work/project", input: { blocks: [{ type: "text", text: "continue" }] }, emit() {} });
  assert.deepEqual(observed.filter((event) => event.method === "error").map((event) => event.current), [1, 2]);
  assert.equal(observed.every((event) => event.params.threadId === "existing" && event.params.turnId === "turn-1"), true);
  await backend.close();
});

test("temporary auth admission failure preserves a healthy idle session connection", async () => {
  let available = true;
  let creates = 0;
  const client = fakeClient();
  let closes = 0;
  client.close = () => { closes++; };
  client.acquireOperation = () => {
    if (!available) throw new Error("auth gate unavailable");
    return { release() {}, observeNotification() {} };
  };
  const backend = createCodexBackend({ createClient: () => { creates++; return client; }, resolveSessionCwd: async () => "/work/project" });
  const start = () => backend.startTurn({ runId: "run", sessionRef: { nativeSessionId: "existing" },
    cwd: "/work/project", input: { blocks: [{ type: "text", text: "continue" }] }, emit() {} });
  await start();
  available = false;
  await assert.rejects(start(), /auth gate unavailable/);
  assert.equal(closes, 0);
  available = true;
  await start();
  assert.equal(creates, 1);
  assert.equal(client.calls.filter((call) => call.method === "turn/start").length, 2);
  await backend.close();
});

for (const disconnect of [false, true]) test(`compact-created sessions release on ${disconnect ? "real disconnect during compaction" : "workspace revoke"}`, async () => {
  const client = fakeClient();
  let options;
  client.close = () => { client.closed = true; options.onClose(); };
  const request = client.request.bind(client);
  let compactStarted;
  const started = new Promise((resolve) => { compactStarted = resolve; });
  client.request = async (method, params) => {
    if (method === "thread/compact/start") {
      compactStarted();
      if (!disconnect) for (const listener of client.listeners) listener("thread/compacted", { threadId: params.threadId });
    }
    return request(method, params);
  };
  const backend = createCodexBackend({ createClient: (value) => { options = value; return client; },
    resolveSessionCwd: async () => "/work/project" });
  const compact = backend.compactSession({ sessionRef: { nativeSessionId: "existing" }, cwd: "/work/project" });
  await started;
  if (disconnect) {
    client.close();
    await assert.rejects(compact, /compact connection closed/);
  } else {
    await compact;
    backend.releaseWorkspaceSessions({ canonicalRoot: "/work" });
  }
  assert.equal(client.closed, true);
  assert.equal(client.listeners.size, 0);
  await backend.close();
});
