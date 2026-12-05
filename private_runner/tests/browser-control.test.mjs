import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createAppControlService } from "../src/app-control-service.mjs";
import { createBrowserControlService, createBrowserControlHttp } from "../src/browser-control.mjs";
import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
const target = { cdpUrl: "ws://127.0.0.1:9222/devtools/page/TAB", origin: "https://example.com", label: "Login" };
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture(t, options = {}) {
  const { initialSessionId = "chat", backendId = "claude", ...serviceOptions } = options;
  const auth = { local: false, ownerSubjectId: "owner", sessionId: "authenticated-phone" };
  const controlId = randomUUID();
  const sent = [], inputs = []; const ws = { bufferedAmount: 0 }; let closed = 0, started = 0, paused = 0, prepared = 0, callbacks;
  const sendEnvelope = (socket, message) => { sent.push({ ws: socket, ...message }); return true; };
  const appControl = createAppControlService({ sendEnvelope });
  appControl.handleMessage(ws, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "phone" } }, auth);
  const connectionGeneration = sent.at(-1).payload.connectionGeneration;
  const session = { kind: "session", sessionRef: { backendId, nativeSessionId: initialSessionId }, cwd: "/repo" };
  const snapshot = ({ surfaceId = "panel", chatTarget = session, computerVisible, foreground = true } = {}) => appControl.handleMessage(ws, {
    channel: "control", op: "app.control.update", payload: { connectionGeneration, foreground, ...(computerVisible === undefined ? {} : { computerVisible }),
      surfaces: surfaceId ? [{ surfaceId, generation: 1, target: session, desired: "stopped", observed: "stopped" }] : [],
      chats: [{ chatId: "conversation", generation: 1, target: chatTarget }],
  } });
  snapshot();
  const origin = { clientInstanceId: "phone", connectionGeneration, surfaceId: "panel", ownerGeneration: 1, target: session, chatId: "conversation", chatGeneration: 1 };
  const control = appControl.acceptTurn(ws, origin, { subjectId: "owner", callerOperationId: "turn", target: session });
  const context = control.instruction.match(/ctx_[a-f0-9-]+/)[0];
  const prepare = async (_target, cb) => { prepared++; callbacks = cb; return { start: async () => { started++; }, pause: async () => { paused++; }, ack: async () => {}, input: async (value) => { inputs.push(value); }, close: () => { closed++; } }; };
  const service = createBrowserControlService({ appControl, sendEnvelope, prepare, prepareDesktop: prepare, ...serviceOptions });
  t.after(() => { service.close(); appControl.close(); });
  const body = { requestId: randomUUID(), context, target };
  const command = async (action, extra = {}, socket = ws, device = true) => {
    const requestId = randomUUID();
    service.handleMessage(socket, { channel: "control", op: "browser.control.command", requestId, payload: { requestId: body.requestId, action, ...(action !== "cancel" ? { controlId } : {}), ...extra } }, device === true ? auth : device);
    for (let n = 0; n < 20; n++) { await tick(); const reply = sent.find((entry) => entry.requestId === requestId); if (reply) return reply.payload; }
    return null;
  };
  return { service, appControl, body, ws, auth, controlId, sent, inputs, snapshot, origin, session, control, command, prepared: () => prepared, callbacks: () => callbacks, counts: () => ({ closed, started, paused }) };
}

test("chat/device binding survives microphone teardown, chat switches and completed AI turns", async (t) => {
  const f = fixture(t); f.snapshot({ surfaceId: "" });
  assert.equal((await f.service.request("owner", f.body)).status, "pending");
  f.control.finish(); f.snapshot({ chatTarget: { ...f.session, cwd: "/other" } });
  f.snapshot();
  assert.deepEqual(f.counts(), { closed: 0, started: 0, paused: 0 });
  assert.equal((await f.command("start")).status, "active");
  assert.equal((await f.command("pause")).status, "pending");
  assert.equal((await f.command("start")).status, "active");
  assert.equal((await f.command("finish")).status, "completed");
  assert.deepEqual(f.counts(), { closed: 2, started: 2, paused: 0 });
});

test("unresolved, finished and foreign contexts cannot create a card; accepted disconnected turns can", async (t) => {
  const f = fixture(t); f.control.finish(); await assert.rejects(f.service.request("owner", f.body), { code: "context_expired" });
  const g = fixture(t, { initialSessionId: null }); await assert.rejects(g.service.request("owner", g.body), { code: "session_unresolved" });
  await assert.rejects(g.service.request("other", g.body), { code: "context_expired" });
  const h = fixture(t); h.appControl.disconnect(h.ws);
  assert.equal((await h.service.request("owner", h.body)).status, "pending"); assert.equal(h.prepared(), 0);
});

test("an accepted turn can create card metadata after the original app backgrounds", async (t) => {
  const f = fixture(t);
  f.appControl.handleMessage(f.ws, { channel: "control", op: "app.control.update", payload: {
    connectionGeneration: f.origin.connectionGeneration, foreground: false, surfaces: [], chats: [],
  } }, f.auth);
  assert.equal(f.appControl.getContext("owner", f.body.context).status, "client_background");
  assert.deepEqual(await f.service.request("owner", f.body), { requestId: f.body.requestId, status: "pending" });
  assert.equal(f.prepared(), 0);
  assert.deepEqual(f.counts(), { closed: 0, started: 0, paused: 0 });
  assert.equal(f.sent.find((message) => message.op === "browser.control.request").payload.target.sessionRef.nativeSessionId, "chat");
});

test("a superseded accepted turn cannot create a browser card", async (t) => {
  const f = fixture(t);
  const next = f.appControl.acceptTurn(f.ws, f.origin, { subjectId: "owner", callerOperationId: "next-turn", target: f.session });
  assert.ok(next);
  await assert.rejects(f.service.request("owner", f.body), { code: "context_expired" });
  assert.equal(f.prepared(), 0);
  assert.equal(f.sent.some((message) => message.op === "browser.control.request"), false);
  const context = next.instruction.match(/ctx_[a-f0-9-]+/)[0];
  assert.equal((await f.service.request("owner", { ...f.body, context })).status, "pending");
});

test("cards for first sessions bind to their resolved original session", async (t) => {
  for (const backendId of ["codex", "claude"]) {
    const f = fixture(t, { initialSessionId: null, backendId });
    f.control.bindResolvedSession({ backendId, nativeSessionId: "resolved" }, "/repo");
    assert.equal((await f.service.request("owner", f.body)).status, "pending");
    assert.equal(f.sent.find((m) => m.op === "browser.control.request").payload.target.sessionRef.nativeSessionId, "resolved");
  }
});

test("page reservation prevents competing cards, while status/replay expose only fixed metadata", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body);
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID() }), { code: "capacity_exceeded" });
  assert.deepEqual(await f.service.request("owner", f.body), { requestId: f.body.requestId, status: "pending" });
  assert.equal(f.service.getResult("other", f.body.requestId).status, "not_found");
  assert.equal((await f.command("start", {}, {}, { ...f.auth, sessionId: "another-device" })).status, "request_unavailable");
  assert.equal((await f.command("start", {}, f.ws, false)).status, "request_unavailable");
  await f.command("cancel");
  assert.equal((await f.service.request("owner", { ...f.body, requestId: randomUUID() })).status, "pending");
});

test("explicit replacement closes a pending card, broadcasts its terminal state, and is idempotent", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body);
  const restored = {}; reconnect(f, restored); sync(f, restored);
  const body = { ...f.body, requestId: randomUUID(), replace: true };
  assert.deepEqual(await f.service.request("owner", body), { requestId: body.requestId, status: "pending" });
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "cancelled");
  for (const socket of [f.ws, restored]) assert.ok(f.sent.some((m) => m.ws === socket && m.op === "browser.control.resolved"
    && m.payload.requestId === f.body.requestId && m.payload.status === "cancelled"));
  assert.equal(f.prepared(), 0);
  const newest = { ...body, requestId: randomUUID() }; await f.service.request("owner", newest);
  assert.equal((await f.service.request("owner", body)).status, "cancelled");
  assert.equal(f.service.getResult("owner", newest.requestId).status, "pending");
  assert.equal(f.sent.filter((m) => m.op === "browser.control.request" && m.payload.requestId === body.requestId).length, 2);
});

function newContext(f, auth = f.auth, conversation = f.session) {
  const socket = {}; reconnect(f, socket, auth, conversation);
  const generation = f.sent.findLast((m) => m.ws === socket && m.op === "app.control.register.result").payload.connectionGeneration;
  const turn = f.appControl.acceptTurn(socket, { clientInstanceId: "new-app-instance", connectionGeneration: generation, surfaceId: "panel",
    ownerGeneration: 1, target: conversation, chatId: "new-mounted-chat", chatGeneration: 1 }, { target: conversation, subjectId: auth.ownerSubjectId, callerOperationId: randomUUID() });
  return turn.instruction.match(/ctx_[a-f0-9-]+/)[0];
}
test("agent cancellation and replacement require the original subject, device and canonical conversation", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body);
  for (const [auth, conversation] of [
    [{ ...f.auth, ownerSubjectId: "other-owner" }, f.session],
    [{ ...f.auth, sessionId: "other-device" }, f.session],
    [f.auth, { ...f.session, cwd: "/other" }],
    [f.auth, { kind: "orchestrator", orchestratorId: "another" }],
  ]) {
    const context = newContext(f, auth, conversation);
    assert.throws(() => f.service.cancel(auth.ownerSubjectId, { requestId: f.body.requestId, context }), { code: "request_unavailable" });
    await assert.rejects(f.service.request(auth.ownerSubjectId, { ...f.body, requestId: randomUUID(), context, replace: true }), { code: "request_unavailable" });
    assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
  }
  const context = newContext(f);
  assert.equal(f.service.cancel("owner", { requestId: f.body.requestId, context }).status, "cancelled");
  assert.equal(f.service.cancel("owner", { requestId: f.body.requestId, context }).status, "cancelled");
  assert.equal(f.prepared(), 0);
});

test("replacement validates context, metadata and capacity before closing the old card", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body);
  for (const change of [{ replace: false }, { target: { ...target, unexpected: "PRIVATE" } }, { context: `ctx_${randomUUID()}` }]) {
    await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID(), replace: true, ...change }));
    assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
  }
  for (let n = 0; n < 127; n++) {
    const body = { ...f.body, requestId: randomUUID(), target: { ...target, cdpUrl: `${target.cdpUrl}-${n}` } };
    await f.service.request("owner", body); f.service.cancel("owner", { requestId: body.requestId, context: body.context });
  }
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID(), replace: true }), { code: "capacity_exceeded" });
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
});

test("replacement at the active-card limit preserves uncertainty and never replays queued input or late callbacks", async (t) => {
  let release; const inputs = []; let callbacks, closed = 0;
  const f = fixture(t, { prepare: async (_target, cb) => { callbacks = cb; return { start: async () => {}, input: async (input) => {
    inputs.push(input); await new Promise((resolve) => { release = resolve; });
  }, close: () => { closed++; } }; } });
  await f.service.request("owner", f.body); await f.command("start");
  callbacks.onOrigin("https://approved-current.example");
  for (let n = 0; n < 7; n++) await f.service.request("owner", { ...f.body, requestId: randomUUID(), target: { ...target, cdpUrl: `${target.cdpUrl}-${n}` } });
  const first = f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE_FIRST" } }); await tick();
  const queued = f.command("input", { sequence: 2, frameId: 1, input: { type: "text", text: "PRIVATE_QUEUED" } }); await tick();
  const body = { ...f.body, requestId: randomUUID(), replace: true };
  assert.deepEqual(await f.service.request("owner", body), { requestId: body.requestId, status: "pending", inputStatusUnknown: true });
  assert.equal(f.sent.find((m) => m.op === "browser.control.request" && m.payload.requestId === body.requestId).payload.origin, "https://approved-current.example");
  assert.equal(closed, 1); release(); await first; await queued;
  assert.deepEqual(inputs, [{ type: "text", text: "PRIVATE_FIRST" }]);
  const before = f.sent.length;
  callbacks.onFrame({ frameId: 9, data: "PRIVATE_LATE", width: 10, height: 10 }); callbacks.onOrigin("https://late.example"); callbacks.onInvalidated();
  assert.equal(f.sent.length, before);
  assert.equal(f.service.getResult("owner", body.requestId).status, "pending");
  assert.equal((await f.command("start")).status, "request_unavailable");
  assert.equal(JSON.stringify(f.sent).includes("PRIVATE"), false);
});

test("replacement during prepare cannot revive the old run, and expired contexts cannot cancel", async (t) => {
  let prepared; const calls = [];
  const f = fixture(t, { prepare: () => new Promise((resolve) => { prepared = resolve; }) });
  await f.service.request("owner", f.body); const opening = f.command("start"); await tick();
  const body = { ...f.body, requestId: randomUUID(), replace: true }; await f.service.request("owner", body);
  prepared({ start: async () => calls.push("start"), close: () => calls.push("close") }); await opening;
  assert.deepEqual(calls, ["close"]);
  assert.equal(f.service.getResult("owner", body.requestId).status, "pending");
  for (const extra of [{ context: `ctx_${randomUUID()}` }, { unexpected: "PRIVATE" }]) {
    assert.throws(() => f.service.cancel("owner", { requestId: body.requestId, context: body.context, ...extra }));
    assert.equal(f.service.getResult("owner", body.requestId).status, "pending");
  }
  f.control.finish();
  assert.throws(() => f.service.cancel("owner", { requestId: body.requestId, context: body.context }), { code: "context_expired" });
  assert.equal(f.service.getResult("owner", body.requestId).status, "pending");
});

test("images/text are device-only and command/status replies cannot echo private browser content", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); await f.command("start");
  f.callbacks().onFrame({ frameId: 1, data: "PRIVATE_FRAME", width: 100, height: 200 });
  f.callbacks().onOrigin("https://login.example"); f.callbacks().onViewInvalidated();
  assert.equal((await f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE_TEXT" } })).status, "active");
  assert.deepEqual(f.inputs, [{ type: "text", text: "PRIVATE_TEXT" }]);
  const frames = f.sent.filter((m) => m.op === "browser.control.frame"); assert.equal(frames.length, 1); assert.equal(frames[0].ws, f.ws);
  const publicReplies = f.sent.filter((m) => !["browser.control.frame", "browser.control.origin"].includes(m.op));
  assert.equal(JSON.stringify(publicReplies).includes("PRIVATE"), false);
  assert.deepEqual(f.service.getResult("owner", f.body.requestId), { requestId: f.body.requestId, status: "active" });
  assert.equal((await f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "replay" } })).status, "invalid_command");
  await f.command("finish"); assert.equal((await f.command("start")).status, "request_unavailable");
});

test("invalid input is rejected before execution and backend errors become fixed terminal status", async (t) => {
  const f = fixture(t, { prepare: async () => ({ start: async () => {}, input: async () => { throw new Error("PRIVATE_ERROR"); }, close() {} }) });
  await f.service.request("owner", f.body); await f.command("start");
  for (const input of [{ type: "text", text: "" }, { type: "key", key: "F12" }, { type: "down", x: 2, y: 0 }, { type: "text", text: "x", extra: true }]) {
    assert.equal((await f.command("input", { sequence: 1, frameId: 1, input })).status, "invalid_command");
  }
  assert.equal((await f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE" } })).status, "control_status_unknown");
  assert.equal(JSON.stringify(f.sent).includes("PRIVATE"), false);
});

test("a provably stale command is not applied and does not terminate manual control", async (t) => {
  const f = fixture(t, { prepare: async () => ({ start: async () => {}, input: async () => { throw Object.assign(new Error("fixed"), { code: "stale_frame" }); }, close() {} }) });
  await f.service.request("owner", f.body); await f.command("start");
  assert.deepEqual(await f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE_STALE" } }), { requestId: f.body.requestId, status: "active", inputStatus: "not_applied" });
  assert.deepEqual(f.service.getResult("owner", f.body.requestId), { requestId: f.body.requestId, status: "active" });
  assert.equal(JSON.stringify(f.sent).includes("PRIVATE"), false);
});
test("disconnect, invalidation and backpressure close bindings and do not resume automatically", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); await f.command("start");
  f.ws.bufferedAmount = 2 * 1024 * 1024 + 1; f.callbacks().onFrame({ frameId: 1, data: "IMAGE", width: 10, height: 10 });
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
  assert.equal(f.sent.some((m) => m.op === "browser.control.frame"), false);
  const g = fixture(t); await g.service.request("owner", g.body); await g.command("start"); g.service.disconnect(g.ws);
  assert.equal(g.service.getResult("owner", g.body.requestId).status, "pending");
  const h = fixture(t); await h.service.request("owner", h.body); await h.command("start"); h.callbacks().onInvalidated();
  assert.equal(h.service.getResult("owner", h.body.requestId).status, "pending");
});

test("cancel/pause interrupt a queued input and late start cannot revive control", async (t) => {
  let resolveStart, callback; const calls = [];
  const f = fixture(t, { prepare: async (_target, cb) => { callback = cb; return { start: () => new Promise((r) => { resolveStart = r; }), pause: async () => { calls.push("pause"); }, input: async () => calls.push("input"), close: () => calls.push("close") }; } });
  await f.service.request("owner", f.body); const starting = f.command("start"); await tick();
  assert.equal((await f.command("pause")).status, "pending"); resolveStart(); await starting;
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
  assert.deepEqual(calls, ["close"]);
  assert.equal((await f.command("cancel")).status, "cancelled"); callback.onFrame({ frameId: 1, data: "late", width: 10, height: 10 });
  assert.equal(f.sent.some((m) => m.op === "browser.control.frame"), false);
});

test("HTTP accepts local request/status/cancel only, never user action or frame retrieval", async (t) => {
  const f = fixture(t), replies = []; let body = f.body;
  const handler = createBrowserControlHttp({ service: f.service, readJsonBody: async () => body, json: (_res, status, payload) => replies.push({ status, payload }) });
  const req = { method: "POST" }; await handler(req, {}, "/browser-control/requests"); assert.equal(replies.at(-1).status, 403);
  req[RUNNER_AUTHENTICATION] = { local: true, ownerSubjectId: "owner" }; await handler(req, {}, "/browser-control/requests"); assert.equal(replies.at(-1).payload.status, "pending");
  for (const suffix of ["input", "frame", "start"]) { await handler(req, {}, `/browser-control/requests/${f.body.requestId}/${suffix}`); assert.equal(replies.at(-1).status, 404); }
  body = { requestId: f.body.requestId, context: f.body.context };
  delete req[RUNNER_AUTHENTICATION]; await handler(req, {}, `/browser-control/requests/${f.body.requestId}/cancel`); assert.equal(replies.at(-1).status, 403);
  req[RUNNER_AUTHENTICATION] = { local: true, ownerSubjectId: "owner" };
  await handler(req, {}, `/browser-control/requests/${randomUUID()}/cancel`); assert.equal(replies.at(-1).status, 400);
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
  await handler(req, {}, `/browser-control/requests/${f.body.requestId}/cancel`); assert.equal(replies.at(-1).payload.status, "cancelled");
});
test("diagnostics distinguish absent frames and rendered ACKs without images, values or raw errors", async (t) => {
  const logs = []; const f = fixture(t, { log: (event) => logs.push(event) });
  await f.service.request("owner", f.body); await f.command("start");
  f.callbacks().onDiagnostic("stream_started"); f.callbacks().onDiagnostic("PRIVATE_UNEXPECTED_PHASE");
  f.callbacks().onFrame({ frameId: 1, data: "PRIVATE_FRAME", width: 800, height: 600 });
  f.callbacks().onFrame({ frameId: 2, data: "PRIVATE_FRAME", width: 800, height: 600 });
  await f.command("ack", { frameId: 1 }); await f.command("ack", { frameId: 2 });
  await f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE_TEXT" } });
  f.callbacks().onInvalidated("PRIVATE_RAW_ERROR");
  assert.deepEqual(logs.map((event) => event.phase), ["prepared", "start", "stream_started", "frame_sent", "render_ack_received", "interrupted"]);
  assert.equal(JSON.stringify(logs).includes("PRIVATE"), false);
  assert.deepEqual(Object.keys(logs.at(-1)).sort(), ["elapsedMs", "framesSent", "phase", "reason", "renderAckCommands", "requestId"]);
  assert.equal(logs.at(-1).framesSent, 2); assert.equal(logs.at(-1).renderAckCommands, 2);
  const g = fixture(t); await g.service.request("owner", g.body); await g.command("start"); g.callbacks().onInvalidated("frame_timeout");
  assert.equal(g.service.getResult("owner", g.body.requestId).status, "pending");
  const h = fixture(t); await h.service.request("owner", h.body); await h.command("start");
  await h.command("input", { sequence: 1, frameId: 1, input: { type: "key", key: "Enter" } });
  h.callbacks().onInvalidated("frame_timeout");
  assert.equal(h.service.getResult("owner", h.body.requestId).status, "pending");
});

function reconnect(f, socket, auth = f.auth, conversation = f.session, foreground = true) {
  f.appControl.handleMessage(socket, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "new-app-instance" } }, auth);
  const connectionGeneration = f.sent.at(-1).payload.connectionGeneration;
  f.appControl.handleMessage(socket, { channel: "control", op: "app.control.update", payload: { connectionGeneration, foreground, surfaces: [],
    chats: [{ chatId: "new-mounted-chat", generation: 1, target: conversation }] } }, auth);
}
function sync(f, socket, auth = f.auth) {
  f.service.handleMessage(socket, { channel: "control", op: "browser.control.sync", requestId: randomUUID(), payload: {} }, auth);
  return f.sent.at(-1).payload.requests;
}
test("offline card creation opens no browser and only its authenticated device recovers metadata", async (t) => {
  const f = fixture(t); f.appControl.disconnect(f.ws);
  await f.service.request("owner", f.body); assert.equal(f.prepared(), 0);
  const restored = {}, foreign = {};
  reconnect(f, restored); assert.equal(sync(f, restored)[0].requestId, f.body.requestId);
  assert.deepEqual(sync(f, foreign, { ...f.auth, sessionId: "other-device" }), []);
  assert.deepEqual(sync(f, foreign, { ...f.auth, ownerSubjectId: "other-owner" }), []);
  assert.deepEqual(sync(f, foreign, { local: true, ownerSubjectId: "owner" }), []);
  assert.equal((await f.command("start", { controlId: randomUUID() }, restored)).status, "active"); assert.equal(f.prepared(), 1);
});
test("a card created after reconnect is delivered to the recovered original device", async (t) => {
  const f = fixture(t), restored = {}; f.appControl.disconnect(f.ws); reconnect(f, restored); sync(f, restored);
  await f.service.request("owner", f.body);
  assert.equal(f.sent.some((message) => message.ws === restored && message.op === "browser.control.request"), true);
  assert.equal(f.prepared(), 0);
});
test("explicit Open supersedes a half-open Wi-Fi connection without transferring input or old frames", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); await f.command("start"); const oldCallbacks = f.callbacks();
  await f.command("input", { frameId: 1, sequence: 1, input: { type: "text", text: "already-applied" } });
  const restored = {}; reconnect(f, restored);
  assert.equal(sync(f, restored)[0].status, "active"); const newControlId = randomUUID();
  assert.equal((await f.command("start", { controlId: newControlId }, restored)).status, "active");
  assert.equal(f.service.getResult("owner", f.body.requestId).inputStatusUnknown, true);
  const before = f.sent.length; oldCallbacks.onFrame({ frameId: 1, data: "PRIVATE_OLD", width: 10, height: 10 });
  oldCallbacks.onOrigin("https://old.example"); oldCallbacks.onInvalidated("connection_closed"); assert.equal(f.sent.length, before);
  assert.equal((await f.command("input", { frameId: 1, sequence: 2, input: { type: "text", text: "MUST_NOT_REPLAY" } })).status, "request_unavailable");
  assert.equal((await f.command("input", { controlId: newControlId, frameId: 1, sequence: 1, input: { type: "key", key: "Enter" } }, restored)).status, "active");
  assert.deepEqual(f.inputs, [{ type: "text", text: "already-applied" }, { type: "key", key: "Enter" }]);
});
test("background and leaving the original canonical chat release active control", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); await f.command("start");
  f.snapshot({ chatTarget: { ...f.session, cwd: "/other" } }); f.service.refreshConnection(f.ws);
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending"); assert.equal(f.counts().closed, 1);
  assert.equal((await f.command("input", { frameId: 1, sequence: 1, input: { type: "key", key: "Enter" } })).status, "request_unavailable");
  f.snapshot(); await f.command("start", { controlId: randomUUID() });
  f.appControl.handleMessage(f.ws, { channel: "control", op: "app.control.update", payload: { connectionGeneration: f.origin.connectionGeneration, foreground: false, surfaces: [], chats: [] } });
  f.service.refreshConnection(f.ws); assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending"); assert.equal(f.counts().closed, 2);
});
test("disconnect discards queued input, preserves uncertainty and does not auto-start on recovery", async (t) => {
  let release; const inputs = [];
  const f = fixture(t, { prepare: async () => ({ start: async () => {}, close() {}, input: async (input) => { inputs.push(input); await new Promise((resolve) => { release = resolve; }); } }) });
  await f.service.request("owner", f.body); await f.command("start");
  const first = f.command("input", { frameId: 1, sequence: 1, input: { type: "text", text: "first" } }); await tick();
  const second = f.command("input", { frameId: 1, sequence: 2, input: { type: "text", text: "unsent" } }); await tick();
  f.service.disconnect(f.ws); release(); await first; await second;
  assert.deepEqual(inputs, [{ type: "text", text: "first" }]);
  assert.deepEqual(f.service.getResult("owner", f.body.requestId), { requestId: f.body.requestId, status: "pending", inputStatusUnknown: true });
  const restored = {}; reconnect(f, restored); assert.equal(sync(f, restored)[0].status, "pending"); assert.deepEqual(inputs, [{ type: "text", text: "first" }]);
});
test("expired and revoked cards cannot reserve pages or open even without an intervening sync", async (t) => {
  let clock = Date.now(), active = true;
  const f = fixture(t, { now: () => clock, isSessionActive: () => active }); await f.service.request("owner", f.body);
  clock += 24 * 60 * 60_000;
  assert.equal((await f.command("start")).status, "request_unavailable"); assert.equal(f.service.getResult("owner", f.body.requestId).status, "expired");
  const next = { ...f.body, requestId: randomUUID() }; await f.service.request("owner", next); active = false;
  assert.equal(f.service.getResult("owner", next.requestId).status, "expired"); assert.equal(f.prepared(), 0);
});
test("revocation blocks active images immediately and unknown device identity grants no card", async (t) => {
  let active = true; const f = fixture(t, { isSessionActive: () => active }); await f.service.request("owner", f.body); await f.command("start"); active = false;
  f.callbacks().onFrame({ frameId: 1, data: "PRIVATE_REVOKED", width: 10, height: 10 });
  assert.equal(f.sent.some((message) => message.op === "browser.control.frame"), false); assert.equal(f.service.getResult("owner", f.body.requestId).status, "expired");
});
test("render ACK timeout before Wi-Fi close keeps the same card recoverable without replay", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); await f.command("start");
  await f.command("input", { frameId: 1, sequence: 1, input: { type: "key", key: "Enter" } });
  f.callbacks().onInvalidated("render_ack_timeout");
  assert.deepEqual(f.service.getResult("owner", f.body.requestId), { requestId: f.body.requestId, status: "pending", inputStatusUnknown: true });
  assert.equal((await f.command("start", { controlId: randomUUID() })).status, "active");
  assert.deepEqual(f.inputs, [{ type: "key", key: "Enter" }]);
});
test("Open waits for the original chat snapshot and cancellation during prepare cannot revive it", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); const socket = {};
  f.appControl.handleMessage(socket, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "phone-new" } }, f.auth);
  const connectionGeneration = f.sent.at(-1).payload.connectionGeneration;
  const opening = f.command("start", { controlId: randomUUID() }, socket); await tick(); assert.equal(f.prepared(), 0);
  f.appControl.handleMessage(socket, { channel: "control", op: "app.control.update", payload: { connectionGeneration, foreground: true, surfaces: [], chats: [{ chatId: "new", generation: 1, target: f.session }] } }, f.auth);
  await new Promise((resolve) => setTimeout(resolve, 30)); assert.equal(f.service.getResult("owner", f.body.requestId).status, "active"); await opening;
  let prepared; const calls = [];
  const g = fixture(t, { prepare: () => new Promise((resolve) => { prepared = resolve; }) }); await g.service.request("owner", g.body);
  const pending = g.command("start"); await tick(); await g.command("cancel");
  prepared({ start: async () => calls.push("start"), close: () => calls.push("close") }); await pending;
  assert.deepEqual(calls, ["close"]); assert.equal(g.service.getResult("owner", g.body.requestId).status, "cancelled");
});

test("extension cards remain metadata-only until Open, bind their owner and reserve the same CDP target", async (t) => {
  const opens = [], extension = { open: (...args) => { opens.push(args); return {}; } };
  const f = fixture(t, { extension, prepare: async (target, options) => { options.connectExtension(target); return { start: async () => {}, close() {} }; } });
  f.body.target = { browserId: randomUUID(), targetId: "TAB", origin: target.origin, label: "Continue" };
  assert.equal((await f.service.request("owner", f.body)).status, "pending"); assert.deepEqual(opens, []);
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID(), target }), { code: "capacity_exceeded" });
  assert.equal((await f.command("start")).status, "active");
  assert.deepEqual(opens, [["owner", f.body.target]]);
  const replacement = { ...f.body, requestId: randomUUID(), replace: true };
  assert.equal((await f.service.request("owner", replacement)).status, "pending"); assert.equal(opens.length, 1);
});

test("extension discovery HTTP is local-only and returns fixed recovery codes instead of raw failures", async () => {
  const replies = [], calls = [];
  const handler = createBrowserControlHttp({ extension: { discover: async (...args) => { calls.push(args); throw Object.assign(new Error("PRIVATE"), { code: "browser_extension_not_connected" }); } },
    json: (_res, status, body) => replies.push({ status, body }) });
  const request = { method: "GET", url: "/browser-control/targets?origin=https%3A%2F%2Fexample.com" };
  await handler(request, {}, "/browser-control/targets"); assert.equal(calls.length, 0); assert.equal(replies.at(-1).status, 403);
  request[RUNNER_AUTHENTICATION] = { local: true, ownerSubjectId: "owner" };
  await handler(request, {}, "/browser-control/targets");
  assert.deepEqual(calls, [["owner", "https://example.com", null, null, null]]);
  assert.deepEqual(replies.at(-1), { status: 400, body: { status: "browser_extension_not_connected" } });
  request.url += "&urlHash=" + "a".repeat(64);
  await handler(request, {}, "/browser-control/targets");
  assert.deepEqual(calls.at(-1), ["owner", "https://example.com", "a".repeat(64), null, null]);
  request.url += "&browserId=ca06417e-159e-4929-a97d-17ca1c189e01";
  await handler(request, {}, "/browser-control/targets");
  assert.equal(calls.at(-1)[3], "ca06417e-159e-4929-a97d-17ca1c189e01");
  request.url = "/browser-control/targets?origin=https%3A%2F%2Fexample.com&profileId=97ed42b9-1a81-41b1-a05f-214e8d13200a";
  await handler(request, {}, "/browser-control/targets");
  assert.deepEqual(calls.at(-1), ["owner", "https://example.com", null, null, "97ed42b9-1a81-41b1-a05f-214e8d13200a"]);
});

test("an authenticated user can complete a paused recovery without opening or replaying its browser", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body);
  const message = { channel: "control", op: "browser.control.command", requestId: randomUUID(), payload: { requestId: f.body.requestId, action: "finish" } };
  f.service.handleMessage(f.ws, message, { ...f.auth, sessionId: "foreign" }); await tick();
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
  f.service.handleMessage(f.ws, { ...message, requestId: randomUUID() }, f.auth); await tick();
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "completed"); assert.equal(f.prepared(), 0); assert.deepEqual(f.inputs, []);
});


test("browser connection listing is local-only and scoped to the authenticated owner", async () => {
  const calls = [], replies = [];
  const handler = createBrowserControlHttp({ extension: { browsers: (owner) => { calls.push(owner); return { browsers: [] }; } }, json: (_res, status, body) => replies.push({ status, body }) });
  const request = { method: "GET", url: "/browser-control/browsers" };
  await handler(request, {}, request.url); assert.equal(replies.at(-1).status, 403); assert.deepEqual(calls, []);
  request[RUNNER_AUTHENTICATION] = { local: true, ownerSubjectId: "owner" };
  await handler(request, {}, request.url); assert.deepEqual(calls, ["owner"]); assert.deepEqual(replies.at(-1), { status: 200, body: { browsers: [] } });
});


test("desktop cards explicitly identify their broader scope and reserve the Mac before Open", async (t) => {
  const f = fixture(t); f.body.target = { kind: "desktop", label: "Macを操作" };
  await f.service.request("owner", f.body);
  const card = f.sent.find((m) => m.op === "browser.control.request").payload;
  assert.equal(card.scope, "desktop"); assert.equal(card.origin, "Mac全体"); assert.equal(f.prepared(), 0);
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID(), target }), { code: "desktop_control_busy" });
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID() }), { code: "desktop_control_busy" });
  assert.equal((await f.command("start")).status, "active");
  assert.equal((await f.command("start", {}, {}, { ...f.auth, sessionId: "other-phone" })).status, "request_unavailable");
  assert.equal((await f.command("pause")).status, "pending"); assert.equal(f.counts().closed, 1);
});

test("page reservations also prevent desktop takeover and desktop replacement remains conversation-bound", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body);
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID(), target: { kind: "desktop", label: "Mac" }, replace: true }), { code: "desktop_control_busy" });
  await f.command("cancel");
  const body = { ...f.body, requestId: randomUUID(), target: { kind: "desktop", label: "Mac" } }; await f.service.request("owner", body);
  const context = newContext(f, { ...f.auth, sessionId: "other-device" });
  await assert.rejects(f.service.request("owner", { ...body, context, requestId: randomUUID(), replace: true }), { code: "desktop_control_busy" });
  assert.equal(f.service.getResult("owner", body.requestId).status, "pending");
});

test("desktop setup and permission failures are fixed metadata without leaking native errors", async (t) => {
  for (const [code, expected] of [["desktop_app_not_installed", "desktop_app_not_installed"], ["desktop_app_update_required", "desktop_app_update_required"], ["desktop_display_unavailable", "desktop_display_unavailable"], ["desktop_permission_required", "desktop_permission_required"], ["PRIVATE_PATH_OR_VALUE", "desktop_control_unavailable"]]) {
    const f = fixture(t, { prepareDesktop: async () => { throw Object.assign(new Error(code), { code }); } });
    f.body.target = { kind: "desktop", label: "Mac" }; await f.service.request("owner", f.body);
    const result = await f.command("start"); assert.equal(result.status, "failed"); assert.equal(result.failureCode, expected);
    assert.equal(JSON.stringify(f.sent).includes("PRIVATE_PATH_OR_VALUE"), false);
  }
});


test("native desktop stop, exit or failure ends the card without automatic restart", async (t) => {
  const f = fixture(t); f.body.target = { kind: "desktop", label: "Mac" };
  await f.service.request("owner", f.body); await f.command("start");
  f.callbacks().onInvalidated("connection_closed");
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "control_status_unknown");
  assert.equal(f.sent.findLast((m) => m.op === "browser.control.resolved").payload.status, "control_status_unknown");
  assert.equal((await f.command("start")).status, "request_unavailable");
  assert.equal(f.prepared(), 1); assert.equal(f.counts().closed, 1);
  const next = { ...f.body, requestId: randomUUID() };
  assert.equal((await f.service.request("owner", next)).status, "pending");
});


test("context-menu input is bounded and desktop-only without consuming rejected page sequences", async (t) => {
  const page = fixture(t); await page.service.request("owner", page.body); await page.command("start");
  assert.equal((await page.command("input", { frameId: 1, sequence: 1, input: { type: "contextmenu", x: 0.5, y: 0.5 } })).status, "invalid_command");
  assert.equal(page.inputs.length, 0);
  assert.equal((await page.command("input", { frameId: 1, sequence: 1, input: { type: "move", x: 0.5, y: 0.5 } })).status, "active");
  const desktop = fixture(t); desktop.body.target = { kind: "desktop", label: "Mac" };
  await desktop.service.request("owner", desktop.body); await desktop.command("start");
  assert.equal((await desktop.command("input", { frameId: 1, sequence: 1, input: { type: "contextmenu", x: -1, y: 0.5 } })).status, "invalid_command");
  assert.equal((await desktop.command("input", { frameId: 1, sequence: 1, input: { type: "contextmenu", x: 0.5, y: 0.5 } })).status, "active");
  assert.deepEqual(desktop.inputs, [{ type: "contextmenu", x: 0.5, y: 0.5 }]);
});

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
async function computerRequest(f, requestId = randomUUID(), socket = f.ws, auth = f.auth) {
  const correlation = randomUUID();
  f.service.handleMessage(socket, { channel: "control", op: "browser.control.desktop.request", requestId: correlation, payload: { requestId } }, auth);
  for (let n = 0; n < 30; n++) { await tick(); const reply = f.sent.find((m) => m.requestId === correlation); if (reply) return reply.payload; }
  return null;
}

test("Computer requests need only an authenticated visible Computer screen, never an AI context", async (t) => {
  const f = fixture(t); f.snapshot({ computerVisible: true, surfaceId: "" }); f.control.finish();
  const card = await computerRequest(f);
  assert.deepEqual(card.target, { kind: "computer" }); assert.equal(card.scope, "desktop"); assert.equal(f.prepared(), 0);
  assert.equal((await f.command("start", { requestId: card.requestId })).status, "active");
  assert.equal((await f.command("pause", { requestId: card.requestId })).status, "pending");
  assert.equal((await f.command("cancel", { requestId: card.requestId })).status, "cancelled");
  assert.throws(() => f.service.cancel("owner", { requestId: card.requestId, context: f.body.context }));
});

test("Computer metadata never takes over a live card; explicit Open stops owned cards and rejects old control IDs", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); await f.command("start");
  f.snapshot({ computerVisible: true }); const card = await computerRequest(f);
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "active"); assert.equal(f.counts().closed, 0);
  assert.equal((await f.command("start", { requestId: card.requestId })).status, "active");
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "cancelled"); assert.equal(f.counts().closed, 1);
  assert.equal((await f.command("input", { sequence: 1, frameId: 1, input: { type: "key", key: "Tab" } })).status, "request_unavailable");
  f.snapshot({ computerVisible: false }); f.service.refreshConnection(f.ws);
  assert.equal(f.service.getResult("owner", card.requestId).status, "cancelled");
});

test("foreign device reservations reject Computer metadata without touching the live owner", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); await f.command("start");
  const foreign = {}, auth = { ...f.auth, sessionId: "other-phone" };
  f.appControl.handleMessage(foreign, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "other-phone" } }, auth);
  const generation = f.sent.at(-1).payload.connectionGeneration;
  f.appControl.handleMessage(foreign, { channel: "control", op: "app.control.update", payload: { connectionGeneration: generation, foreground: true, computerVisible: true, surfaces: [], chats: [] } }, auth);
  assert.equal((await computerRequest(f, randomUUID(), foreign, auth)).failureCode, "desktop_control_busy");
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "active"); assert.equal(f.counts().closed, 0);
});

test("Computer waits for confirmed stop; a newer Open shares the barrier and cancels the waiting intent", async (t) => {
  const stop = deferred(); let prepared = 0, closed = 0;
  const prepare = async () => { const index = ++prepared; return { start: async () => {}, close: () => { closed++; return index === 1 ? stop.promise : undefined; } }; };
  const f = fixture(t, { prepare, prepareDesktop: prepare }); await f.service.request("owner", f.body); await f.command("start");
  f.snapshot({ computerVisible: true }); const first = await computerRequest(f);
  await f.command("start", { requestId: first.requestId }); assert.equal(prepared, 1);
  const second = await computerRequest(f); await f.command("start", { requestId: second.requestId }); assert.equal(prepared, 1);
  stop.resolve(); for (let n = 0; n < 10; n++) await tick();
  assert.equal(prepared, 2); assert.equal(closed, 1);
  assert.equal(f.service.getResult("owner", first.requestId).status, "cancelled"); assert.equal(f.service.getResult("owner", second.requestId).status, "active");
});

test("Computer handoff waits for an aborted prepare's late handle and never starts that old capture", async (t) => {
  const preparing = deferred(), stop = deferred(); let calls = 0, oldStarts = 0;
  const f = fixture(t, { prepare: async () => { calls++; return preparing.promise; }, prepareDesktop: async () => { calls++; return { start: async () => {}, close() {} }; } });
  await f.service.request("owner", f.body); await f.command("start");
  f.snapshot({ computerVisible: true }); const card = await computerRequest(f); await f.command("start", { requestId: card.requestId });
  assert.equal(calls, 1); preparing.resolve({ start: async () => { oldStarts++; }, close: () => stop.promise });
  await tick(); assert.equal(calls, 1); stop.resolve(); for (let n = 0; n < 10; n++) await tick();
  assert.equal(calls, 2); assert.equal(oldStarts, 0); assert.equal(f.service.getResult("owner", card.requestId).status, "active");
});

test("failed stop and route loss during handoff cannot start a new capture", async (t) => {
  for (const fail of [true, false]) {
    const stop = deferred(); let starts = 0;
    const f = fixture(t, { prepare: async () => ({ start: async () => {}, close: () => stop.promise }), prepareDesktop: async () => { starts++; return { start: async () => {}, close() {} }; } });
    await f.service.request("owner", f.body); await f.command("start"); f.snapshot({ computerVisible: true });
    const card = await computerRequest(f); await f.command("start", { requestId: card.requestId });
    if (fail) stop.reject(new Error("private error")); else { f.snapshot({ computerVisible: false }); f.service.refreshConnection(f.ws); stop.resolve(); }
    for (let n = 0; n < 10; n++) await tick();
    assert.equal(starts, 0); assert.equal(f.service.getResult("owner", card.requestId).status, fail ? "failed" : "cancelled");
  }
});

test("revocation and foreground loss discard already queued input at execution time", async (t) => {
  for (const revoke of [true, false]) {
    let active = true; const input = deferred(), applied = [];
    const f = fixture(t, { isSessionActive: () => active, prepare: async () => ({ start: async () => {}, close() {}, input: async (value) => { applied.push(value); if (applied.length === 1) await input.promise; } }) });
    await f.service.request("owner", f.body); await f.command("start");
    await f.command("input", { sequence: 1, frameId: 1, input: { type: "key", key: "Enter" } });
    await f.command("input", { sequence: 2, frameId: 1, input: { type: "key", key: "Tab" } });
    if (revoke) active = false; else f.snapshot({ foreground: false });
    input.resolve(); for (let n = 0; n < 10; n++) await tick();
    assert.equal(applied.length, 1); assert.equal(f.service.getResult("owner", f.body.requestId).status, revoke ? "expired" : "pending");
  }
});

test("independent pages prepare concurrently and a normal page Open cannot steal Computer", async (t) => {
  const gate = deferred(); let prepared = 0;
  const f = fixture(t, { prepare: async () => { prepared++; await gate.promise; return { start: async () => {}, close() {} }; } });
  await f.service.request("owner", f.body); const second = { ...f.body, requestId: randomUUID(), target: { ...target, cdpUrl: target.cdpUrl + "2" } }; await f.service.request("owner", second);
  await f.command("start"); await f.command("start", { requestId: second.requestId }); assert.equal(prepared, 2);
  gate.resolve(); for (let n = 0; n < 10; n++) await tick();
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "active"); assert.equal(f.service.getResult("owner", second.requestId).status, "active");
  f.snapshot({ computerVisible: true }); const card = await computerRequest(f); await f.command("start", { requestId: card.requestId });
  assert.equal((await f.command("start")).status, "request_unavailable"); assert.equal(f.service.getResult("owner", card.requestId).status, "active");
});

test("unused and disconnected Computer cards do not reserve capacity; repeated metadata stays bounded", async (t) => {
  const f = fixture(t); f.snapshot({ computerVisible: true });
  for (let n = 0; n < 140; n++) assert.equal((await computerRequest(f)).status, "pending");
  assert.equal((await f.service.request("owner", f.body)).status, "pending");
  const card = await computerRequest(f); await f.command("start", { requestId: card.requestId }); f.service.disconnect(f.ws);
  assert.equal(f.service.getResult("owner", card.requestId).status, "pending");
  assert.equal((await f.service.request("owner", { ...f.body, requestId: randomUUID() })).status, "pending");
});

test("foreign reservations appearing after metadata creation reject Open without cancelling them", async (t) => {
  const f = fixture(t); f.snapshot({ computerVisible: true }); const card = await computerRequest(f);
  const foreign = newContext(f, { ...f.auth, sessionId: "other-phone" });
  const request = { ...f.body, requestId: randomUUID(), context: foreign };
  await f.service.request("owner", request);
  const result = await f.command("start", { requestId: card.requestId });
  assert.equal(result.failureCode, "desktop_control_busy"); assert.equal(f.service.getResult("owner", request.requestId).status, "pending"); assert.equal(f.prepared(), 0);
});

test("handoff preserves uncertainty, discards the old queued key and does not warn for settled input", async (t) => {
  for (const inflight of [false, true]) {
    const pending = deferred(), applied = [];
    const f = fixture(t, { prepare: async () => ({ start: async () => {}, close() {}, input: async (value) => { applied.push(value); if (inflight) await pending.promise; } }) });
    await f.service.request("owner", f.body); await f.command("start");
    await f.command("input", { sequence: 1, frameId: 1, input: { type: "key", key: "Enter" } });
    if (inflight) await f.command("input", { sequence: 2, frameId: 1, input: { type: "key", key: "Tab" } });
    f.snapshot({ computerVisible: true }); const card = await computerRequest(f); const result = await f.command("start", { requestId: card.requestId });
    assert.equal(result.inputStatusUnknown === true, inflight);
    pending.resolve(); for (let n = 0; n < 10; n++) await tick(); assert.equal(applied.length, 1);
  }
});

test("a failed stop blocks page recovery until a fresh explicit Computer authenticate succeeds", async (t) => {
  let prepares = 0;
  const f = fixture(t, { prepare: async () => { prepares++; return { start: async () => {}, close: () => Promise.reject(new Error("stop failed")) }; } });
  await f.service.request("owner", f.body); await f.command("start"); f.snapshot({ computerVisible: true });
  const first = await computerRequest(f); assert.equal((await f.command("start", { requestId: first.requestId })).status, "failed");
  const page = { ...f.body, requestId: randomUUID() }; await f.service.request("owner", page);
  assert.equal((await f.command("start", { requestId: page.requestId })).status, "failed"); assert.equal(prepares, 1);
  const second = await computerRequest(f); assert.equal((await f.command("start", { requestId: second.requestId })).status, "active");
});

test("an outdated native prepare failure does not latch the Runner after the Mac app is updated", async (t) => {
  let installed = false;
  const f = fixture(t, { prepareDesktop: async () => { if (!installed) throw Object.assign(new Error("update"), { code: "desktop_app_update_required", stopUnconfirmed: true }); return { start: async () => {}, close() {} }; } });
  f.snapshot({ computerVisible: true }); const first = await computerRequest(f);
  assert.equal((await f.command("start", { requestId: first.requestId })).failureCode, "desktop_app_update_required");
  installed = true; const second = await computerRequest(f); assert.equal((await f.command("start", { requestId: second.requestId })).status, "active");
});

test("an older Computer Open waiting for presence cannot supersede a newer Open of the same card", async (t) => {
  const ready = new Set(), appControl = { browserConnectionReady: (ws) => ready.has(ws) };
  const f = fixture(t, { appControl }); ready.add(f.ws); const card = await computerRequest(f); ready.delete(f.ws);
  await f.command("start", { requestId: card.requestId }); const newer = {}; ready.add(newer);
  assert.equal((await f.command("start", { requestId: card.requestId, controlId: randomUUID() }, newer)).status, "active");
  ready.add(f.ws); await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(f.prepared(), 1); assert.equal(f.counts().closed, 0);
});

test("a fresh Computer request preserves disconnected pending uncertainty and never replays the old queue", async (t) => {
  const input = deferred(), applied = [];
  const f = fixture(t, { prepareDesktop: async () => ({ start: async () => {}, close() {}, input: async (value) => { applied.push(value); await input.promise; } }) });
  f.snapshot({ computerVisible: true }); const first = await computerRequest(f); await f.command("start", { requestId: first.requestId });
  await f.command("input", { requestId: first.requestId, sequence: 1, frameId: 1, input: { type: "key", key: "Enter" } });
  await f.command("input", { requestId: first.requestId, sequence: 2, frameId: 1, input: { type: "key", key: "Tab" } });
  f.service.disconnect(f.ws);
  assert.equal(f.service.getResult("owner", first.requestId).inputStatusUnknown, true);
  const second = await computerRequest(f); assert.equal(second.inputStatusUnknown, true);
  assert.equal((await f.command("start", { requestId: second.requestId, controlId: randomUUID() })).inputStatusUnknown, true);
  input.resolve(); for (let n = 0; n < 10; n++) await tick(); assert.deepEqual(applied, [{ type: "key", key: "Enter" }]);
});

test("Computer pause can recover its viewer, but automatic recovery never takes over a newer page", async (t) => {
  const f = fixture(t); f.snapshot({ computerVisible: true }); const card = await computerRequest(f);
  await f.command("start", { requestId: card.requestId });
  assert.equal((await f.command("pause", { requestId: card.requestId })).status, "pending");
  assert.equal((await f.command("start", { requestId: card.requestId, controlId: randomUUID() })).status, "active");
  f.service.disconnect(f.ws);
  await f.service.request("owner", f.body); assert.equal((await f.command("start")).status, "active");
  const recovery = await f.command("start", { requestId: card.requestId, controlId: randomUUID() });
  assert.equal(recovery.failureCode, "desktop_control_busy"); assert.equal(f.service.getResult("owner", f.body.requestId).status, "active");
  const fresh = await computerRequest(f); assert.equal((await f.command("start", { requestId: fresh.requestId })).status, "active");
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "cancelled");
});

test("Computer takeover permission is consumed before its first prepare completes", async (t) => {
  const preparing = deferred(); let starts = 0, closes = 0;
  const f = fixture(t, { prepareDesktop: async () => preparing.promise }); f.snapshot({ computerVisible: true });
  const card = await computerRequest(f); await f.command("start", { requestId: card.requestId }); f.service.disconnect(f.ws);
  await f.service.request("owner", f.body); await f.command("start");
  assert.equal((await f.command("start", { requestId: card.requestId, controlId: randomUUID() })).failureCode, "desktop_control_busy");
  preparing.resolve({ start: async () => { starts++; }, close() { closes++; } }); for (let n = 0; n < 10; n++) await tick();
  assert.equal(starts, 0); assert.equal(closes, 1); assert.equal(f.service.getResult("owner", f.body.requestId).status, "active");
});


test("HTTP reports an active Computer reservation without exposing its owner or closing it", async (t) => {
  const f = fixture(t); f.snapshot({ computerVisible: true });
  const card = await computerRequest(f); await f.command("start", { requestId: card.requestId });
  const replies = [];
  const handler = createBrowserControlHttp({ service: f.service, readJsonBody: async () => ({ ...f.body, target: { kind: "desktop", label: "Mac" } }), json: (_res, status, payload) => replies.push({ status, payload }) });
  await handler({ method: "POST", [RUNNER_AUTHENTICATION]: { local: true, ownerSubjectId: "owner" } }, {}, "/browser-control/requests");
  assert.deepEqual(replies, [{ status: 400, payload: { status: "desktop_control_busy" } }]);
  assert.equal(f.service.getResult("owner", card.requestId).status, "active");
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "not_found");
  assert.equal(f.counts().closed, 0);
});

test("HTTP distinguishes expired contexts and capacity without forwarding raw failures", async () => {
  for (const [code, expected] of [["context_expired", "context_expired"], ["capacity_exceeded", "capacity_exceeded"], ["PRIVATE_ERROR", "browser_control_unavailable"]]) {
    const replies = [];
    const handler = createBrowserControlHttp({ service: { request: async () => { throw Object.assign(new Error("PRIVATE_CONTENT"), { code }); } }, readJsonBody: async () => ({}), json: (_res, status, payload) => replies.push({ status, payload }) });
    await handler({ method: "POST", [RUNNER_AUTHENTICATION]: { local: true, ownerSubjectId: "owner" } }, {}, "/browser-control/requests");
    assert.deepEqual(replies, [{ status: 400, payload: { status: expected } }]);
  }
});
