import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createAppControlService, createAppControlHttpHandler } from "../src/app-control-service.mjs";
import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
import { createAgentService } from "../src/agent/agent-service.mjs";
import { createAgentWsConnection } from "../src/agent/agent-transport.mjs";
import { operationStore, sessionStore, status } from "./agent-service-fixtures.mjs";

const target = { kind: "session", sessionRef: { backendId: "codex", nativeSessionId: "session-A" }, cwd: "/approved" };

test("only a local goal request can reach the active regular Codex run that issued its context", async (t) => {
  const ws = {}, sent = [], runs = [];
  const control = createAppControlService({ sendEnvelope: (_ws, message) => sent.push(message) });
  t.after(() => control.close());
  control.handleMessage(ws, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "phone" } });
  const { connectionGeneration } = sent.at(-1).payload;
  control.handleMessage(ws, { channel: "control", op: "app.control.update", payload: {
    connectionGeneration, foreground: true, surfaces: [{ surfaceId: "source", generation: 8, target, desired: "stopped", observed: "stopped" }],
  } });
  const origin = { clientInstanceId: "phone", connectionGeneration, surfaceId: "source", ownerGeneration: 8, target };
  const started = Promise.withResolvers(), finished = Promise.withResolvers();
  t.after(() => finished.resolve());
  const backend = { backendId: "codex", getStatus: async () => status(), resolveSessionCwd: async () => target.cwd,
    async startTurn(request) {
      request.emit("turn.started", {});
      assert.match(request.goalInstruction, /bitty-session-orchestrator\/references\/goal.md/);
      assert.ok(request.goalInstruction.length <= request.trustedInstructions.length);
      started.resolve(request.trustedInstructions.match(/ctx_[a-f0-9-]+/)[0]);
      await finished.promise;
      return { outcome: "completed" };
    },
    runGoalCommand(runId) { runs.push(runId); return { status: "applied" }; },
  };
  const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd, workspaceAdmission: { assertAllowed: async (_subject, cwd) => cwd } });
  const run = await service.startTurn({ backendId: "codex", sessionRef: target.sessionRef, cwd: target.cwd,
    clientOperationId: "resume", input: { blocks: [{ type: "text", text: "/goal resume" }] } },
  { subjectId: "owner", regularChat: true, acceptAppControl: (options) => control.acceptTurn(ws, origin, options) });
  const context = await started.promise;
  const handler = createAppControlHttpHandler({ service: control, goalForActiveTurn: service.goalForActiveTurn,
    subjectId: "owner", json: (res, code, value) => Object.assign(res, { code, value }),
    readJsonBody: async (req, limit) => { assert.equal(limit, 1024); return req.body; } });
  const post = async (body, auth = { local: true }) => {
    const res = {};
    await handler({ method: "POST", body, [RUNNER_AUTHENTICATION]: auth }, res, null, "/app-control/goal");
    return res.code;
  };
  assert.equal(await post({ context }, null), 401);
  assert.equal(await post({ context }, { local: false }), 403);
  assert.equal(await post({ context: "ctx_unknown" }), 410);
  assert.equal(service.goalForActiveTurn(context, "other").status, "context_expired");
  for (const extra of [{ action: "clear" }, { threadId: "other" }, { objective: "override" }]) {
    assert.equal(await post({ context, ...extra }), 400);
  }
  assert.equal(await post({ context }), 200);
  finished.resolve();
  await run.completion;
  assert.equal(await post({ context }), 410);
  assert.deepEqual(runs, [run.runId]);
});

test("actual agent WS admission injects only caller invocation; CLI-like stop survives completed source turn", async (t) => {
  const sent = []; const ws = {}; let nativeRequest; let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const sendEnvelope = (socket, message) => sent.push({ socket, ...message });
  const control = createAppControlService({ sendEnvelope, validateTarget: async () => {} }); t.after(() => control.close());
  control.handleMessage(ws, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "phone" } });
  const { epoch, connectionGeneration } = sent.at(-1).payload;
  const snapshot = { connectionGeneration, foreground: true, surfaces: [{ surfaceId: "source", generation: 8, target, desired: "listening", observed: "waiting" }] };
  control.handleMessage(ws, { channel: "control", op: "app.control.update", payload: snapshot });
  const backend = { backendId: "codex", getStatus: async () => status({ backendId: "codex" }), resolveSessionCwd: async () => "/approved",
    async startTurn(request) { nativeRequest = request; request.emit("turn.started", {}); await gate; return { outcome: "completed" }; } };
  const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd, workspaceAdmission: { assertAllowed: async (_subject, cwd) => cwd } });
  const connection = createAgentWsConnection({ service, ws, sendEnvelope, subjectId: "owner", appControl: control });
  t.after(() => connection.detach());
  const input = { blocks: [{ type: "text", text: "音声入力を止めて" }] };
  const start = { channel: "agent", op: "turn.start", operationId: "caller-turn", payload: { backendId: "codex", sessionRef: target.sessionRef,
    cwd: target.cwd, input, appControlOrigin: { clientInstanceId: "phone", connectionGeneration, surfaceId: "source", ownerGeneration: 8, target } } };
  assert.equal(connection.handleMessage(start), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(nativeRequest.trustedInstructions.includes("bitty-session-orchestrator"));
  assert.ok(nativeRequest.trustedInstructions.includes("bitty-browser-control"));
  const context = nativeRequest.trustedInstructions.match(/ctx_[0-9a-f-]+/)[0];
  assert.deepEqual(nativeRequest.input, input);
  assert.equal(JSON.stringify(nativeRequest.input).includes(context), false);
  const operation = { operationId: `${epoch}.${randomUUID()}`, context, action: "stop", expectedGeneration: 8 };
  assert.equal((await control.submit("owner", operation)).status, "pending");
  release(); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(control.getContext("owner", context).status, "context_expired");
  control.handleMessage(ws, { channel: "control", op: "app.control.result", operationId: operation.operationId,
    payload: { connectionGeneration, status: "applied", desired: "stopped", observed: "stopped", generation: 9, target } });
  assert.equal(control.getResult("owner", operation.operationId).status, "applied");
  assert.equal((await control.submit("owner", operation)).status, "applied");
  assert.equal(sent.filter((message) => message.op === "app.control.execute").length, 1);
  assert.equal(JSON.stringify(sent.filter((message) => message.channel === "agent")).includes(context), false);
  // Identical original operation replays without re-injecting or changing request identity.
  connection.handleMessage({ ...start, payload: { ...start.payload, appControlOrigin: undefined } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.at(-1).op, "turn.result");
  const background = await service.startTurn({ backendId: "codex", sessionRef: target.sessionRef, cwd: target.cwd,
    input, clientOperationId: "scheduled" }, { subjectId: "owner" });
  await background.completion;
  assert.equal(nativeRequest.trustedInstructions, "");
});

test("handoff target authorization uses existing session identity and approved canonical workspace", async () => {
  let allowed = true;
  const backend = { backendId: "codex", getStatus: async () => status({ backendId: "codex" }),
    resolveSessionCwd: async (ref) => { if (ref.nativeSessionId !== "session-A") throw Object.assign(new Error("missing"), { code: "session_not_found" }); return "/approved"; },
    startTurn: async () => {}, listActiveSessions: () => [] };
  const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(),
    resolveCanonicalCwd: async (cwd) => cwd, workspaceAdmission: { assertAllowed: async (_subject, cwd) => {
      if (!allowed) throw Object.assign(new Error("not approved"), { code: "turn_rejected" }); return cwd;
    } } });
  assert.deepEqual(await service.validateAppControlTarget(target, { subjectId: "owner" }), target);
  await assert.rejects(service.validateAppControlTarget({ ...target, cwd: "/other" }, { subjectId: "owner" }), { code: "session_cwd_mismatch" });
  await assert.rejects(service.validateAppControlTarget({ ...target, sessionRef: { backendId: "codex", nativeSessionId: "invented" } }, { subjectId: "owner" }), { code: "session_not_found" });
  allowed = false;
  await assert.rejects(service.validateAppControlTarget(target, { subjectId: "owner" }), { code: "turn_rejected" });
});

for (const state of ["foreground", "background", "offline"]) {
  test(`queued turns reserve caller context and activate in FIFO order (${state})`, { timeout: 5000 }, async (t) => {
    const sent = [], ws = {}, observed = [], accepted = [];
    const control = createAppControlService({ sendEnvelope: (_ws, message) => sent.push(message) });
    t.after(() => control.close());
    const auth = { local: false, ownerSubjectId: "owner", sessionId: "phone-auth" };
    control.handleMessage(ws, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "phone" } }, auth);
    const { connectionGeneration } = sent.at(-1).payload;
    const snapshot = (foreground = true) => control.handleMessage(ws, { channel: "control", op: "app.control.update", payload: {
      connectionGeneration, foreground,
      surfaces: [{ surfaceId: "source", generation: 8, target, desired: "stopped", observed: "stopped" }],
      chats: [{ chatId: "chat", generation: 1, target }],
    } });
    snapshot();
    const origin = { clientInstanceId: "phone", connectionGeneration, surfaceId: "source", ownerGeneration: 8, target, chatId: "chat", chatGeneration: 1 };
    const contextId = (value) => value.instruction.match(/ctx_[a-f0-9-]+/)[0];
    const prior = control.acceptTurn(ws, origin, { subjectId: "owner", callerOperationId: "prior", target });
    let releaseCompact, releaseFirst, releaseSecond;
    const compactGate = new Promise((resolve) => { releaseCompact = resolve; });
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
    t.after(() => { releaseCompact(); releaseFirst(); releaseSecond(); });
    const store = sessionStore(); await store.bind(target.sessionRef, target.cwd, "neutral");
    const backend = { backendId: "codex", getStatus: async () => ({ ...status(), capabilities: { operations: { compact: true } } }),
      resolveSessionCwd: async () => target.cwd,
      compactSession: async () => { await compactGate; return { sessionRef: target.sessionRef, accepted: true }; },
      async startTurn(request) {
        const id = request.trustedInstructions.match(/ctx_[a-f0-9-]+/)?.[0];
        observed.push({ operation: request.clientOperationId, context: id });
        request.emit("turn.started", {});
        await (request.clientOperationId === "first" ? firstGate : secondGate);
        return { outcome: "completed" };
      }, interrupt: async () => {},
    };
    const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: store,
      resolveCanonicalCwd: async (cwd) => cwd, workspaceAdmission: { assertAllowed: async (_subject, cwd) => cwd }, compactLeasePollMs: 1 });
    const context = { subjectId: "owner", acceptAppControl: (options) => {
      const value = control.acceptTurn(ws, origin, options); accepted.push(value); return value;
    } };
    const request = (clientOperationId) => ({ backendId: "codex", sessionRef: target.sessionRef, cwd: target.cwd,
      clientOperationId, input: { blocks: [{ type: "text", text: "show panel" }] } });
    const compact = service.compactSession({ sessionRef: target.sessionRef });
    while (!(await store.getMode(target.sessionRef)).lease) await new Promise((resolve) => setImmediate(resolve));
    const first = await service.startTurn(request("first"), context);
    const second = await service.startTurn(request("second"), context);
    const cancelled = await service.startTurn(request("cancelled"), context);
    const replay = await service.startTurn(request("first"), context);
    assert.equal(replay.runId, first.runId); assert.equal(accepted.length, 3);
    snapshot(); // Ordinary app snapshots must not invalidate reserved contexts.
    assert.equal(control.getContext("owner", contextId(prior)).status, "ready");
    for (const value of accepted) {
      assert.throws(() => control.resolveBrowserContext("owner", contextId(value)), { code: "context_expired" });
      assert.equal(service.sessionForActiveTurn(value.id, "owner"), null);
    }
    if (state === "background") snapshot(false);
    if (state === "offline") control.disconnect(ws);
    await service.interrupt(cancelled.runId, { subjectId: "owner" });
    assert.equal((await cancelled.completion).outcome, "interrupted");
    releaseCompact(); await compact;
    while (observed.length < 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(observed[0].context, contextId(accepted[0]));
    assert.deepEqual(service.sessionForActiveTurn(observed[0].context, "owner"), target.sessionRef);
    assert.equal(service.sessionForActiveTurn(observed[0].context, "other"), null);
    assert.equal(service.sessionForActiveTurn(undefined, "owner"), null);
    assert.deepEqual(control.resolveBrowserContext("owner", observed[0].context).origin.target, target);
    assert.throws(() => control.resolveBrowserContext("other", observed[0].context), { code: "context_expired" });
    assert.throws(() => control.resolveBrowserContext("owner", contextId(prior)), { code: "context_expired" });
    assert.throws(() => control.resolveBrowserContext("owner", contextId(accepted[1])), { code: "context_expired" });
    releaseFirst(); await first.completion;
    assert.equal(service.sessionForActiveTurn(observed[0].context, "owner"), null);
    while (observed.length < 2) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(observed[1].context, contextId(accepted[1]));
    assert.equal(control.resolveBrowserContext("owner", observed[1].context).deviceSessionId, "phone-auth");
    accepted[2].activate(); // Even offline cancellation cannot be reactivated.
    assert.throws(() => control.resolveBrowserContext("owner", contextId(accepted[2])), { code: "context_expired" });
    releaseSecond(); await second.completion;
    assert.deepEqual(observed.map((entry) => entry.operation), ["first", "second"]);
  });
}
