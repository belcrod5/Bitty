import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createAgentService } from "../src/agent/agent-service.mjs";
import { createAgentWsConnection } from "../src/agent/agent-transport.mjs";
import { createAppControlHttpHandler, createAppControlService } from "../src/app-control-service.mjs";
import { createBrowserControlService } from "../src/browser-control.mjs";
import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
import { operationStore, sessionStore, status, startRequest } from "./agent-service-fixtures.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const sealed = "A".repeat(120);
const accept = { answers: { desktop: { answers: ["今回だけ許可"] } } };

async function chat(t, { local = false, regularChat = true, appWide = false, hideAt, prepare, close } = {}) {
  const target = { kind: "session", sessionRef: { backendId: "codex", nativeSessionId: "session-A" }, cwd: "/workspace" };
  const sent = [], native = [], closed = [], interrupts = [];
  const sendEnvelope = (ws, envelope) => sent.push({ ws, ...envelope });
  const control = createAppControlService({ sendEnvelope, isSessionActive: (id) => id === "device" });
  const ws = Object.assign(new EventEmitter(), { readyState: 1, ping(nonce) { this.emit("pong", nonce); } });
  const auth = { local, ownerSubjectId: "owner", sessionId: "device" };
  control.handleMessage(ws, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "app" } }, auth);
  const { connectionGeneration } = sent.at(-1).payload;
  const snapshot = { connectionGeneration, foreground: true, surfaces: [], chats: [{ chatId: "chat", generation: 1, target }] };
  function update(fields) {
    control.handleMessage(ws, { channel: "control", op: "app.control.update", payload: { ...snapshot, ...fields } });
    browser.refreshConnection(ws);
  }
  const origin = { connectionGeneration, clientInstanceId: "app", surfaceId: "s", ownerGeneration: 1, chatId: "chat", chatGeneration: 1, target };
  const started = Promise.withResolvers(), finished = Promise.withResolvers();
  const backend = { backendId: "codex", getStatus: async () => status(), resolveSessionCwd: async () => target.cwd,
    async startTurn(request) {
      request.emit("turn.started", {});
      started.resolve(request.trustedInstructions.match(/ctx_[a-f0-9-]+/)[0]);
      await finished.promise;
      return { outcome: "completed" };
    },
    async respondToAction() { assert.fail("must not reach provider"); },
    async interrupt() { interrupts.push(true); finished.resolve(); },
  };
  const inputs = [], diagnostics = [];
  const browser = createBrowserControlService({ appControl: control, sendEnvelope, log: (event) => diagnostics.push(event),
    async prepareDesktop(_target, options) {
      native.push(options);
      await prepare?.(options);
      return { async start() { return "B".repeat(87) + "="; }, async submitPIN(value) { inputs.push(value); },
        async close() { closed.push(true); await close?.(); } };
    } });
  const service = createAgentService({ backends: [backend], sessionStore: sessionStore(), operationStore: operationStore(),
    workspaceAdmission: { assertAllowed: async (_subject, cwd) => cwd }, resolveCanonicalCwd: async (cwd) => cwd,
    prepareDevelopment: browser.prepareDevelopment });
  update({});
  const start = startRequest({ backendId: "codex", sessionRef: target.sessionRef });
  let run, transport;
  if (appWide) {
    transport = createAgentWsConnection({ ws, subjectId: "owner", appControl: control, sendEnvelope,
      service: { ...service, startTurn: (...args) => (run = service.startTurn(...args)) } });
    t.after(() => transport.detach());
    if (hideAt === "during handoff") update({ chats: [] });
    transport.handleMessage({ channel: "agent", op: "turn.start", payload: {
      ...start, appControlOrigin: origin, desktopUnlock: true, actionConsumer: "all", subscriptionId: "turn" } });
    if (hideAt === "during admission") update({ chats: [] });
    run = await run;
  } else run = await service.startTurn(start, { subjectId: "owner", regularChat, acceptAppControl: (options) => control.acceptTurn(ws, origin, options) });
  const context = await started.promise;
  t.after(async () => { finished.resolve(); await run.completion; browser.close(); control.close(); });
  function attach(socket, operationId = "chat_ui", actionConsumer = "user_input") {
    const connection = socket === ws && transport || createAgentWsConnection({ ws: socket, service, sendEnvelope, subjectId: "owner", appControl: control });
    if (connection !== transport) t.after(() => connection.detach());
    if (connection !== transport || operationId !== "turn") connection.handleMessage({ channel: "agent", op: "events.resume", operationId,
      payload: { sessionRef: target.sessionRef, actionConsumer } });
    return async (requestId, result) => {
      connection.handleMessage({ channel: "agent", op: "action.respond", operationId, streamId: run.runId,
        payload: { requestId, decision: "result", result } });
      await tick();
    };
  }
  const answer = appWide ? attach(ws, "turn", "all") : attach(ws);
  const handler = createAppControlHttpHandler({ service: control, desktopForActiveTurn: service.desktopForActiveTurn,
    subjectId: "owner", json: (res, code, body) => Object.assign(res, { code, ...body }), readJsonBody: async (req) => req.body });
  async function post(body, identity = { local: true }, res = new EventEmitter()) {
    await handler({ method: "POST", body: { context, ...body }, [RUNNER_AUTHENTICATION]: identity }, res, null, "/app-control/desktop");
    return res;
  }
  const begin = (res) => post({ operation: "begin", reason: "表示確認" }, undefined, res);
  const end = () => post({ operation: "end" });
  const question = () => sent.find((e) => e.payload?.type === "action.requested")?.payload.payload;
  const card = () => sent.find((e) => e.op === "browser.control.request")?.payload;
  const controlId = randomUUID();
  async function command(action, extra = {}, socket = ws) {
    const requestId = randomUUID();
    browser.handleMessage(socket, { channel: "control", op: "browser.control.command", requestId,
      payload: { requestId: card().requestId, action, ...(action === "cancel" ? {} : { controlId }), ...extra } }, auth);
    await tick();
    return sent.find((e) => e.requestId === requestId)?.payload.status;
  }
  async function submit() {
    assert.equal(await command("start"), "active");
    assert.equal(await command("ack", { frameId: 1 }), "invalid_command");
    assert.equal(await command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE_INPUT" } }), "invalid_command");
    assert.equal(await command("submitPIN", { sealed: "123456" }), "invalid_command");
    assert.equal(await command("submitPIN", { sealed }, {}), "request_unavailable");
    assert.equal(await command("submitPIN", { sealed }), "active");
    assert.equal(await command("submitPIN", { sealed }), "invalid_command");
    assert.deepEqual(inputs, [sealed]);
  }
  return { post, begin, end, question, attach, origin, answer, ws, sent, native, closed, interrupts, update, run, control, context,
    submit, command, card, inputs, diagnostics, sync: (socket) => browser.handleMessage(socket, { channel: "control", op: "browser.control.sync" }, auth),
    interrupt: () => service.interrupt(run.runId, { subjectId: "owner" }), disconnect: () => control.disconnect(ws), finish: () => finished.resolve() };
}

for (const hideAt of ["during handoff", "during admission", "before begin"]) {
  test("app-wide consent survives closing the chat " + hideAt, async (t) => {
    const f = await chat(t, { appWide: true, hideAt });
    f.update({ chats: [] });
    if (hideAt !== "before begin") assert.throws(() => f.control.resolveBrowserContext("owner", f.context), { code: "context_expired" });
    const issued = f.begin();
    await tick();
    const q = f.question();
    assert.equal(q.desktopSubscriptionId, "turn");
    assert.match(q.input.params.questions[0].question, /チャットを閉じても/);
    for (const other of [f.attach(f.ws), f.attach(f.ws, "different", "all"), f.attach({}, "turn", "all")]) {
      await other(q.requestId, accept);
      assert.equal(f.sent.at(-1).payload.code, "action_expired");
      assert.equal(f.card(), undefined);
    }
    await f.answer(q.requestId, accept);
    assert.equal(f.card().developmentUnlock, "pin");
    assert.equal(await f.command("start"), "active");
    const target = { ...f.origin.target, sessionRef: { backendId: "codex", nativeSessionId: "session-B" } };
    f.update({ chats: [{ chatId: "chat", generation: 2, target }] });
    assert.ok(f.control.acceptTurn(f.ws, { ...f.origin, chatGeneration: 2, target }, { subjectId: "owner", target }));
    assert.throws(() => f.control.resolveBrowserContext("owner", f.context), { code: "context_expired" });
    assert.equal(await f.command("submitPIN", { sealed }), "active");
    f.update({ chats: [] });
    f.native[0].onDevelopmentReady();
    assert.equal((await issued).status, "active");
    f.update({ chats: [] });
    await tick();
    assert.equal(f.closed.length, 0);
    assert.equal(f.interrupts.length, 0);
    assert.equal((await f.end()).status, "relocked");
    f.finish();
    assert.equal((await f.run.completion).outcome, "completed");
    assert.equal(f.closed.length, 1);
  });
}

test("only the last closed chat can request desktop consent during foreground handoff", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await chat(t);
  const options = { target: f.origin.target, subjectId: "owner" };
  const capture = (origin = f.origin) => f.control.captureTurn(f.ws, origin, "turn")(options);
  f.update({ chats: [] });
  t.mock.timers.tick(29_999);
  f.update({ chats: [{ chatId: "other", generation: 2, target: f.origin.target }] });
  assert.equal(f.control.acceptTurn(f.ws, f.origin, options), null);
  assert.equal(capture({ ...f.origin, chatGeneration: 2 }), null);
  assert.equal(capture({ ...f.origin, chatId: "missing" }), null);
  const pending = f.control.captureTurn(f.ws, f.origin, "turn");
  t.mock.timers.tick(1);
  assert.equal(capture(), null);
  f.update({});
  const grant = pending(options);
  assert.ok(grant.developmentOrigin().valid());
  assert.equal(grant.isActive(), false);
  assert.throws(() => f.control.resolveBrowserContext("owner", grant.id), { code: "context_expired" });
  f.update({ chats: [] });
  f.update({ chats: [{ chatId: "chat", generation: 2, target: f.origin.target }] });
  assert.equal(capture(), null);
  f.update({});
  f.update({ chats: [] });
  f.update({ chats: [], foreground: false });
  f.update({ chats: [] });
  assert.equal(capture(), null);
});

test("captured chat cannot cross a background transition or a different target during admission", async (t) => {
  const f = await chat(t);
  const acceptTurn = f.control.captureTurn(f.ws, f.origin, "turn");
  const stale = f.control.captureTurn(f.ws, { ...f.origin, chatGeneration: 5 }, "turn");
  const options = { target: f.origin.target, subjectId: "owner" };
  f.update({ chats: [] });
  assert.equal(stale(options), null);
  assert.equal(acceptTurn({ ...options, target: { ...f.origin.target, cwd: "/other" } }), null);
  f.update({ foreground: false }); f.update({});
  assert.equal(acceptTurn(options), null);
});

for (const cause of ["background", "disconnect", "same chat turn"]) {
  test("app-wide development still interrupts and relocks on " + cause, async (t) => {
    const f = await chat(t, { appWide: true });
    const issued = f.begin();
    await tick();
    f.update({ chats: [] });
    await f.answer(f.question().requestId, accept);
    await f.submit();
    f.native[0].onDevelopmentReady();
    assert.equal((await issued).status, "active");
    if (cause === "disconnect") f.disconnect();
    if (cause === "background") f.update({ foreground: false });
    if (cause === "same chat turn") {
      f.update({});
      f.control.acceptTurn(f.ws, f.origin, { target: f.origin.target, subjectId: "owner" });
    }
    assert.equal((await f.run.completion).outcome, "interrupted");
    assert.equal(f.closed.length, 1);
    assert.equal(f.interrupts.length, 1);
    assert.equal(f.diagnostics.at(-1).reason, { background: "client_background", disconnect: "client_offline", "same chat turn": "context_expired" }[cause]);
  });
}

test("local CLI requires an active regular chat with a nonlocal authenticated origin and a bounded plain reason", async (t) => {
  const f = await chat(t);
  const body = { operation: "begin", reason: "表示確認" };
  assert.equal((await f.post(body, null)).code, 401);
  assert.equal((await f.post(body, { local: false })).code, 403);
  assert.equal((await f.post({ ...body, context: "wrong" })).code, 409);
  for (const extra of [{ approval: true }, { reason: "" }, { reason: "test\n許可" }, { reason: "x".repeat(121) }, { operation: "end" }]) {
    assert.equal((await f.post({ ...body, ...extra })).code, 400);
  }
  assert.equal(f.question(), undefined);
  assert.equal((await (await chat(t, { local: true })).begin()).code, 409);
  assert.equal((await (await chat(t, { regularChat: false })).begin()).code, 409);
});

test("an expired control grant cannot start a desktop request", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await chat(t);
  t.mock.timers.tick(15 * 60_000);
  assert.equal((await f.begin()).status, "context_expired");
  assert.equal(f.question(), undefined);
});

test("only the original authenticated chat consumer can permit one wake and one stop", async (t) => {
  const f = await chat(t);
  const issued = f.begin();
  await tick();
  const q = f.question();
  const field = q.input.params.questions[0];
  assert.equal(q.kind, "user_input");
  assert.match(field.question, /最大30分.*現地.*黒いパネル.*見えることがあります.*\n.*表示確認/);
  assert.equal(field.options[0].label, "見送る");
  const foreign = f.attach({});
  assert.deepEqual(f.sent.at(-1).payload.activeActions, []);
  await foreign(q.requestId, accept);
  assert.equal(f.sent.at(-1).payload.code, "action_expired");
  assert.equal(f.native.length, 0);
  assert.equal((await f.begin()).status, "request_unavailable");
  await f.answer(q.requestId, accept);
  assert.equal(f.card().developmentUnlock, "pin");
  assert.match(f.card().label, /PINをiPhoneで入力/);
  assert.match(field.question, /90秒.*承認して送信/);
  assert.deepEqual(f.sent.filter((e) => e.op === "browser.control.request").map((e) => e.ws), [f.ws]);
  assert.equal(f.native.length, 0);
  const other = {};
  f.sync(other);
  assert.deepEqual(f.sent.at(-1).payload.requests, []);
  assert.equal(await f.command("start", {}, other), "request_unavailable");
  let began = false;
  issued.then(() => { began = true; });
  await f.submit();
  assert.equal(began, false);
  assert.deepEqual(f.inputs, [sealed]);
  assert.equal(JSON.stringify([f.diagnostics, f.sent]).includes(sealed), false);
  assert.doesNotMatch(JSON.stringify([f.diagnostics, f.sent.filter((e) => e.op !== "browser.control.frame")]), /PRIVATE_/);
  f.native[0].onDevelopmentReady();
  assert.equal((await issued).status, "active");
  assert.equal(f.sent.at(-1).op, "browser.control.resolved");
  assert.equal(f.sent.at(-1).payload.status, "completed");
  assert.equal(f.closed.length, 0);
  assert.equal(await f.command("start"), "request_unavailable");
  assert.equal(await f.command("input", { sequence: 2, frameId: 1, input: { type: "key", key: "Enter" } }), "request_unavailable");
  assert.equal(f.inputs.length, 1);
  await f.answer(q.requestId, accept);
  assert.equal(f.sent.at(-1).payload.code, "action_expired");
  assert.equal((await f.end()).status, "relocked");
  assert.equal((await f.end()).status, "relocked");
  assert.equal((await f.begin()).status, "request_unavailable");
  f.finish();
  assert.equal((await f.run.completion).outcome, "completed");
  assert.equal(f.native.length, 1);
  assert.equal(f.closed.length, 1);
  assert.equal(f.interrupts.length, 0);
});

for (const result of [{ answers: {} }, { answers: { desktop: { answers: ["見送る"] } } },
  { answers: { desktop: { answers: ["今回だけ許可", "見送る"] } } }, { text: "今回だけ許可" }]) {
  test("only an exact single answer counts, ignoring " + JSON.stringify(result), async (t) => {
    const f = await chat(t);
    const issued = f.begin();
    await tick();
    await f.answer(f.question().requestId, result);
    assert.equal((await issued).status, "cancelled");
    assert.equal(f.native.length, 0);
  });
}

for (const cause of ["disconnect", "chat change", "caller lost", "end", "turn complete", "timeout"]) {
  test("waiting for consent invalidates on " + cause, async (t) => {
    if (cause === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = await chat(t);
    const caller = new EventEmitter();
    const issued = f.begin(caller);
    await tick();
    if (cause === "disconnect") f.disconnect();
    if (cause === "chat change") f.update({ chats: [] });
    if (cause === "caller lost") caller.emit("close");
    if (cause === "end") await f.end();
    if (cause === "turn complete") f.finish();
    if (cause === "timeout") t.mock.timers.tick(90_000);
    assert.equal((await issued).status, "cancelled");
    await f.answer(f.question().requestId, accept);
    assert.equal(f.native.length, 0);
  });
}

for (const [cause, reason] of Object.entries({
  "local input": "desktop_interrupted", disconnect: "client_offline", "chat change": "origin_invalid", end: "agent_end",
  timeout: "work_timeout", "silent connection": "heartbeat_timeout", "turn complete": "turn_finished",
  "turn interrupt": "turn_interrupted", "missing relock": "turn_finished",
})) {
  test("active development stops once on " + cause, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.now() });
    const f = await chat(t, { close() { if (cause === "missing relock") throw new Error("lost ACK"); } });
    const issued = f.begin();
    await tick();
    await f.answer(f.question().requestId, accept);
    await f.submit();
    t.mock.timers.tick(10_000);
    f.native[0].onDevelopmentReady();
    assert.equal((await issued).status, "active");
    t.mock.timers.tick(cause === "timeout" ? 30 * 60_000 - 1 : 16 * 60_000);
    assert.throws(() => f.control.getContext("owner", f.context), { code: "context_expired" });
    assert.throws(() => f.control.resolveBrowserContext("owner", f.context), { code: "context_expired" });
    f.update({});
    await tick();
    assert.equal(f.closed.length, 0);
    assert.equal(f.interrupts.length, 0);
    if (cause === "local input") f.native[0].onInvalidated("PRIVATE_RAW_ERROR");
    if (cause === "turn interrupt") await f.interrupt();
    if (cause === "disconnect") f.disconnect();
    if (cause === "chat change") f.update({ chats: [] });
    if (cause === "end") assert.equal((await f.end()).status, "relocked");
    if (cause === "timeout") t.mock.timers.tick(1);
    if (cause === "silent connection") { f.ws.ping = () => {}; t.mock.timers.tick(4000); }
    const completed = ["end", "turn complete", "missing relock"].includes(cause);
    if (completed) f.finish();
    const result = await f.run.completion;
    assert.equal(result.outcome, cause === "missing relock" ? "failed" : completed ? "completed" : "interrupted");
    if (cause === "missing relock") assert.match(result.error.message, /再ロック/);
    assert.equal(f.closed.length, 1);
    assert.equal(f.interrupts.length, completed ? 0 : 1);
    assert.equal(f.native.length, 1);
    const phases = ["relock_requested", cause === "missing relock" ? "relock_unconfirmed" : "relocked"];
    assert.deepEqual(f.diagnostics.filter((event) => event.phase.startsWith("relock")),
      phases.map((phase) => ({ requestId: f.card().requestId, at: Date.now(), elapsedMs: Date.now() - f.diagnostics[0].at, phase, reason })));
    assert.doesNotMatch(JSON.stringify(f.diagnostics), /PRIVATE|lost ACK|表示確認/);
  });
}

for (const cause of ["cancel", "pause", "finish", "start", "disconnect", "local input", "timeout", "no owner input", "missing relock"]) {
  test("waiting for the owner fails closed on " + cause, async (t) => {
    if (cause === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = await chat(t, { close() { if (cause === "missing relock") throw new Error("lost ACK"); } });
    const issued = f.begin();
    await tick();
    await f.answer(f.question().requestId, accept);
    if (cause === "no owner input") await f.command("start");
    else await f.submit();
    if (cause === "disconnect") f.disconnect();
    else if (cause === "timeout") t.mock.timers.tick(90_000);
    else if (cause === "local input") f.native[0].onInvalidated("connection_closed");
    else if (cause !== "no owner input") await f.command(cause === "missing relock" ? "cancel" : cause);
    f.native[0].onDevelopmentReady();
    assert.equal((await issued).status, cause === "missing relock" ? "relock_unconfirmed" : "unavailable");
    await f.answer(f.question().requestId, accept);
    assert.equal(await f.command("start"), "request_unavailable");
    assert.equal(f.closed.length, 1);
    assert.equal(f.native.length, 1);
    assert.equal(f.native[0].signal.aborted, true);
  });
}
