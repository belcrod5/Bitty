import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createAppControlService } from "../src/app-control-service.mjs";
import { createBrowserControlService, createBrowserControlHttp } from "../src/browser-control.mjs";
import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
const target = { kind: "desktop", label: "Mac control" };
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
  const service = createBrowserControlService({ appControl, sendEnvelope, prepareDesktop: prepare, ...serviceOptions });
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

test("session control holds the original chat through pending, active and pause until finish or expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const changes = [];
  const f = fixture(t, { backendId: "codex", onSessionControl: (session) => changes.push(session) });
  const day = 24 * 60 * 60_000;
  await f.service.request("owner", f.body);
  await f.command("start");
  t.mock.timers.tick(day);
  assert.deepEqual(changes, [f.session.sessionRef]);
  await f.command("finish");
  assert.deepEqual(changes, [f.session.sessionRef, null]);

  const next = { ...f.body, requestId: randomUUID(), context: newContext(f) };
  await f.service.request("owner", next);
  await f.command("start", { requestId: next.requestId });
  t.mock.timers.tick(day - 1);
  await f.command("pause", { requestId: next.requestId });
  assert.deepEqual(changes, [f.session.sessionRef, null, f.session.sessionRef]);
  t.mock.timers.tick(1);
  assert.deepEqual(changes, [f.session.sessionRef, null, f.session.sessionRef, null]);
  assert.equal(f.service.getResult("owner", next.requestId).status, "expired");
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

test("Mac reservation prevents competing cards, while status/replay expose only fixed metadata", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body);
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID() }), { code: "desktop_control_busy" });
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
    await assert.rejects(f.service.request(auth.ownerSubjectId, { ...f.body, requestId: randomUUID(), context, replace: true }), { code: "desktop_control_busy" });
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
  let current = f.body;
  for (let n = 0; n < 127; n++) {
    current = { ...f.body, requestId: randomUUID(), replace: true };
    await f.service.request("owner", current);
  }
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID(), replace: true }), { code: "capacity_exceeded" });
  assert.equal(f.service.getResult("owner", current.requestId).status, "pending");
});

test("replacement preserves uncertainty and never replays queued input or late callbacks", async (t) => {
  let release; const inputs = []; let callbacks, closed = 0;
  const f = fixture(t, { prepareDesktop: async (_target, cb) => { callbacks = cb; return { start: async () => {}, input: async (input) => {
    inputs.push(input); await new Promise((resolve) => { release = resolve; });
  }, close: () => { closed++; } }; } });
  await f.service.request("owner", f.body); await f.command("start");
  const first = f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE_FIRST" } }); await tick();
  const queued = f.command("input", { sequence: 2, frameId: 1, input: { type: "text", text: "PRIVATE_QUEUED" } }); await tick();
  const body = { ...f.body, requestId: randomUUID(), replace: true };
  assert.deepEqual(await f.service.request("owner", body), { requestId: body.requestId, status: "pending", inputStatusUnknown: true });
  assert.equal(f.sent.find((m) => m.op === "browser.control.request" && m.payload.requestId === body.requestId).payload.origin, "Mac全体");
  assert.equal(closed, 1); release(); await first; await queued;
  assert.deepEqual(inputs, [{ type: "text", text: "PRIVATE_FIRST" }]);
  const before = f.sent.length;
  callbacks.onFrame({ frameId: 9, data: "PRIVATE_LATE", width: 10, height: 10 }); callbacks.onInvalidated();
  assert.equal(f.sent.length, before);
  assert.equal(f.service.getResult("owner", body.requestId).status, "pending");
  assert.equal((await f.command("start")).status, "request_unavailable");
  assert.equal(JSON.stringify(f.sent).includes("PRIVATE"), false);
});

test("replacement during prepare cannot revive the old run, and expired contexts cannot cancel", async (t) => {
  let prepared; const calls = [];
  const f = fixture(t, { prepareDesktop: () => new Promise((resolve) => { prepared = resolve; }) });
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
  f.callbacks().onViewInvalidated();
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
  const f = fixture(t, { prepareDesktop: async () => ({ start: async () => {}, input: async () => { throw new Error("PRIVATE_ERROR"); }, close() {} }) });
  await f.service.request("owner", f.body); await f.command("start");
  for (const input of [{ type: "text", text: "" }, { type: "key", key: "F12" }, { type: "down", x: 2, y: 0 }, { type: "text", text: "x", extra: true }]) {
    assert.equal((await f.command("input", { sequence: 1, frameId: 1, input })).status, "invalid_command");
  }
  assert.equal((await f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE" } })).status, "control_status_unknown");
  assert.equal(JSON.stringify(f.sent).includes("PRIVATE"), false);
});

test("a provably stale command is not applied and does not terminate manual control", async (t) => {
  const f = fixture(t, { prepareDesktop: async () => ({ start: async () => {}, input: async () => { throw Object.assign(new Error("fixed"), { code: "stale_frame" }); }, close() {} }) });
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
  assert.equal(h.service.getResult("owner", h.body.requestId).status, "control_status_unknown");
});

test("cancel/pause interrupt a queued input and late start cannot revive control", async (t) => {
  let resolveStart, callback; const calls = [];
  const f = fixture(t, { prepareDesktop: async (_target, cb) => { callback = cb; return { start: () => new Promise((r) => { resolveStart = r; }), pause: async () => { calls.push("pause"); }, input: async () => calls.push("input"), close: () => calls.push("close") }; } });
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
test("diagnostics contain fixed lifecycle stages without images, values or raw errors", async (t) => {
  const logs = []; const f = fixture(t, { log: (event) => logs.push(event) });
  await f.service.request("owner", f.body); await f.command("start");
  f.callbacks().onFrame({ frameId: 1, data: "PRIVATE_FRAME", width: 800, height: 600 });
  await f.command("ack", { frameId: 1 });
  await f.command("input", { sequence: 1, frameId: 1, input: { type: "text", text: "PRIVATE_TEXT" } });
  f.callbacks().onInvalidated("PRIVATE_RAW_ERROR");
  assert.deepEqual(logs.map((event) => event.phase), ["prepared", "start", "frame_sent", "render_ack_received", "interrupted", "control_status_unknown"]);
  assert.equal(JSON.stringify(logs).includes("PRIVATE"), false);
  assert.deepEqual(Object.keys(logs.at(-1)).sort(), ["elapsedMs", "framesSent", "phase", "renderAckCommands", "requestId"]);
  assert.equal(logs.at(-1).framesSent, 1); assert.equal(logs.at(-1).renderAckCommands, 1);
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
  oldCallbacks.onInvalidated("connection_closed"); assert.equal(f.sent.length, before);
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
  const f = fixture(t, { prepareDesktop: async () => ({ start: async () => {}, close() {}, input: async (input) => { inputs.push(input); await new Promise((resolve) => { release = resolve; }); } }) });
  await f.service.request("owner", f.body); await f.command("start");
  const first = f.command("input", { frameId: 1, sequence: 1, input: { type: "text", text: "first" } }); await tick();
  const second = f.command("input", { frameId: 1, sequence: 2, input: { type: "text", text: "unsent" } }); await tick();
  f.service.disconnect(f.ws); release(); await first; await second;
  assert.deepEqual(inputs, [{ type: "text", text: "first" }]);
  assert.deepEqual(f.service.getResult("owner", f.body.requestId), { requestId: f.body.requestId, status: "pending", inputStatusUnknown: true });
  const restored = {}; reconnect(f, restored); assert.equal(sync(f, restored)[0].status, "pending"); assert.deepEqual(inputs, [{ type: "text", text: "first" }]);
});
test("expired and revoked cards cannot reserve the Mac or open even without an intervening sync", async (t) => {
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
test("native render ACK timeout ends the card without replaying uncertain input", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); await f.command("start");
  await f.command("input", { frameId: 1, sequence: 1, input: { type: "key", key: "Enter" } });
  f.callbacks().onInvalidated("render_ack_timeout");
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "control_status_unknown");
  assert.equal((await f.command("start", { controlId: randomUUID() })).status, "request_unavailable");
  assert.deepEqual(f.inputs, [{ type: "key", key: "Enter" }]);
});test("Open waits for the original chat snapshot and cancellation during prepare cannot revive it", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body); const socket = {};
  f.appControl.handleMessage(socket, { channel: "control", op: "app.control.register", payload: { version: 1, clientInstanceId: "phone-new" } }, f.auth);
  const connectionGeneration = f.sent.at(-1).payload.connectionGeneration;
  const opening = f.command("start", { controlId: randomUUID() }, socket); await tick(); assert.equal(f.prepared(), 0);
  f.appControl.handleMessage(socket, { channel: "control", op: "app.control.update", payload: { connectionGeneration, foreground: true, surfaces: [], chats: [{ chatId: "new", generation: 1, target: f.session }] } }, f.auth);
  await new Promise((resolve) => setTimeout(resolve, 30)); assert.equal(f.service.getResult("owner", f.body.requestId).status, "active"); await opening;
  let prepared; const calls = [];
  const g = fixture(t, { prepareDesktop: () => new Promise((resolve) => { prepared = resolve; }) }); await g.service.request("owner", g.body);
  const pending = g.command("start"); await tick(); await g.command("cancel");
  prepared({ start: async () => calls.push("start"), close: () => calls.push("close") }); await pending;
  assert.deepEqual(calls, ["close"]); assert.equal(g.service.getResult("owner", g.body.requestId).status, "cancelled");
});



test("an authenticated user can complete a paused recovery without opening or replaying its browser", async (t) => {
  const f = fixture(t); await f.service.request("owner", f.body);
  const message = { channel: "control", op: "browser.control.command", requestId: randomUUID(), payload: { requestId: f.body.requestId, action: "finish" } };
  f.service.handleMessage(f.ws, message, { ...f.auth, sessionId: "foreign" }); await tick();
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
  f.service.handleMessage(f.ws, { ...message, requestId: randomUUID() }, f.auth); await tick();
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "completed"); assert.equal(f.prepared(), 0); assert.deepEqual(f.inputs, []);
});




test("desktop cards explicitly identify their broader scope and reserve the Mac before Open", async (t) => {
  const f = fixture(t); f.body.target = { kind: "desktop", label: "Macを操作" };
  await f.service.request("owner", f.body);
  const card = f.sent.find((m) => m.op === "browser.control.request").payload;
  assert.equal(card.developmentUnlock, undefined);
  assert.equal(card.scope, "desktop"); assert.equal(card.origin, "Mac全体"); assert.equal(f.prepared(), 0);
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID(), target }), { code: "desktop_control_busy" });
  await assert.rejects(f.service.request("owner", { ...f.body, requestId: randomUUID() }), { code: "desktop_control_busy" });
  assert.equal((await f.command("start")).status, "active");
  assert.equal((await f.command("start", {}, {}, { ...f.auth, sessionId: "other-phone" })).status, "request_unavailable");
  assert.equal((await f.command("pause")).status, "pending"); assert.equal(f.counts().closed, 1);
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


test("context-menu input is bounded and legacy page targets never expand into Mac access", async (t) => {
  const f = fixture(t);
  for (const legacy of [ { cdpUrl: "ws://127.0.0.1:9222/devtools/page/TAB", origin: "https://example.com", label: "Old page" },
    { browserId: randomUUID(), targetId: "TAB", origin: "https://example.com", label: "Old extension" } ]) {
    await assert.rejects(f.service.request("owner", { ...f.body, target: legacy }));
    assert.equal(f.prepared(), 0);
  }
  await f.service.request("owner", f.body); await f.command("start");
  assert.equal((await f.command("input", { sequence: 1, frameId: 1, input: { type: "contextmenu", x: 2, y: 0.5 } })).status, "invalid_command");
  assert.equal((await f.command("input", { sequence: 1, frameId: 1, input: { type: "contextmenu", x: 0.5, y: 0.5 } })).status, "active");
  assert.deepEqual(f.inputs, [{ type: "contextmenu", x: 0.5, y: 0.5 }]);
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

test("only the original explicit Computer open can request a PIN and finish waits for re-lock", async (t) => {
  const pinKey = "B".repeat(87) + "=", sealed = "A".repeat(120);
  const f = fixture(t, { prepareDesktop: async (_, options) => {
    assert.equal(options.remotePIN, true);
    return { async start() { return pinKey; }, async submitPIN(value) { assert.equal(value, sealed); },
      async close() { throw new Error("unconfirmed"); } };
  } });
  f.snapshot({ computerVisible: true });
  const { requestId } = await computerRequest(f);
  assert.equal((await f.command("startRemote", { requestId }, {})).status, "request_unavailable");
  assert.deepEqual(await f.command("startRemote", { requestId }), { requestId, status: "active", pinKey });
  assert.equal(sync(f, f.ws)[0].pinKey, undefined);
  assert.equal((await f.command("submitPIN", { requestId, sealed })).status, "active");
  assert.equal((await f.command("submitPIN", { requestId, sealed })).status, "invalid_command");
  assert.deepEqual(await f.command("finish", { requestId }), { requestId, status: "failed", failureCode: "desktop_relock_unconfirmed" });
  assert.equal((await f.command("startRemote", { requestId, controlId: randomUUID() })).status, "request_unavailable");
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
  const f = fixture(t, { prepareDesktop: async () => { calls++; return calls === 1 ? preparing.promise : { start: async () => {}, close() {} }; } });
  await f.service.request("owner", f.body); await f.command("start");
  f.snapshot({ computerVisible: true }); const card = await computerRequest(f); await f.command("start", { requestId: card.requestId });
  assert.equal(calls, 1); preparing.resolve({ start: async () => { oldStarts++; }, close: () => stop.promise });
  await tick(); assert.equal(calls, 1); stop.resolve(); for (let n = 0; n < 10; n++) await tick();
  assert.equal(calls, 2); assert.equal(oldStarts, 0); assert.equal(f.service.getResult("owner", card.requestId).status, "active");
});

test("failed stop and route loss during handoff cannot start a new capture", async (t) => {
  for (const fail of [true, false]) {
    const stop = deferred(); let starts = 0, prepares = 0;
    const f = fixture(t, { prepareDesktop: async () => ++prepares === 1 ? { start: async () => {}, close: () => stop.promise } : { start: async () => { starts++; }, close() {} } });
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
    const f = fixture(t, { isSessionActive: () => active, prepareDesktop: async () => ({ start: async () => {}, close() {}, input: async (value) => { applied.push(value); if (applied.length === 1) await input.promise; } }) });
    await f.service.request("owner", f.body); await f.command("start");
    await f.command("input", { sequence: 1, frameId: 1, input: { type: "key", key: "Enter" } });
    await f.command("input", { sequence: 2, frameId: 1, input: { type: "key", key: "Tab" } });
    if (revoke) active = false; else f.snapshot({ foreground: false });
    input.resolve(); for (let n = 0; n < 10; n++) await tick();
    assert.equal(applied.length, 1); assert.equal(f.service.getResult("owner", f.body.requestId).status, revoke ? "expired" : "pending");
  }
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
    const f = fixture(t, { prepareDesktop: async () => ({ start: async () => {}, close() {}, input: async (value) => { applied.push(value); if (inflight) await pending.promise; } }) });
    await f.service.request("owner", f.body); await f.command("start");
    await f.command("input", { sequence: 1, frameId: 1, input: { type: "key", key: "Enter" } });
    if (inflight) await f.command("input", { sequence: 2, frameId: 1, input: { type: "key", key: "Tab" } });
    f.snapshot({ computerVisible: true }); const card = await computerRequest(f); const result = await f.command("start", { requestId: card.requestId });
    assert.equal(result.inputStatusUnknown === true, inflight);
    pending.resolve(); for (let n = 0; n < 10; n++) await tick(); assert.equal(applied.length, 1);
  }
});

test("an unconfirmed stop rejects handoff, then fresh native authentication can recover", async (t) => {
  let prepares = 0;
  const f = fixture(t, { prepareDesktop: async () => { prepares++; return { start: async () => {}, close: async () => { if (prepares === 1) throw new Error("unconfirmed"); } }; } });
  await f.service.request("owner", f.body); await f.command("start");
  f.snapshot({ computerVisible: true }); const first = await computerRequest(f);
  assert.equal((await f.command("start", { requestId: first.requestId, controlId: randomUUID() })).status, "failed");
  assert.equal(prepares, 1);
  const recovery = await computerRequest(f);
  assert.equal((await f.command("start", { requestId: recovery.requestId, controlId: randomUUID() })).status, "active");
  assert.equal(prepares, 2);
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

test("Computer pause can recover its viewer, but automatic recovery never takes over a newer chat control", async (t) => {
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
  const preparing = deferred(); let starts = 0, closes = 0, prepares = 0;
  const f = fixture(t, { prepareDesktop: async () => ++prepares === 1 ? preparing.promise : { start: async () => {}, close() {} } }); f.snapshot({ computerVisible: true });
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


test("removed browser discovery endpoints cannot return connection metadata", async () => {
  const replies = [];
  const handler = createBrowserControlHttp({ service: {}, json: (_res, status, payload) => replies.push({ status, payload }) });
  for (const pathname of ["/browser-control/browsers", "/browser-control/targets"]) {
    await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { local: true, ownerSubjectId: "owner" } }, {}, pathname);
    assert.deepEqual(replies.at(-1), { status: 404, payload: { status: "not_found" } });
  }
});

test("chat remote control uses a private single-use PIN on the original socket, then accepts manual input", async (t) => {
  const pinKey = "B".repeat(87) + "=", sealed = "A".repeat(120), submissions = [], inputs = [];
  const f = fixture(t, { prepareDesktop: async (_, options) => {
    assert.equal(options.remotePIN, true);
    assert.equal(options.onDevelopmentReady, undefined);
    return { async start() { return pinKey; }, async submitPIN(value) { submissions.push(value); }, async input(value) { inputs.push(value); }, close() {} };
  } });
  await f.service.request("owner", f.body);
  f.control.finish();
  assert.deepEqual(await f.command("startRemote"), { requestId: f.body.requestId, status: "active", pinKey });
  assert.equal(sync(f, f.ws)[0].pinKey, undefined);
  assert.equal(f.service.getResult("owner", f.body.requestId).pinKey, undefined);
  const key = { frameId: 1, sequence: 1, input: { type: "key", key: "Enter" } };
  assert.equal((await f.command("input", key)).status, "invalid_command");
  assert.equal((await f.command("submitPIN", { sealed: "123456" })).status, "invalid_command");
  assert.equal((await f.command("submitPIN", { sealed }, {})).status, "request_unavailable");
  assert.equal((await f.command("submitPIN", { sealed })).status, "active");
  assert.equal((await f.command("submitPIN", { sealed })).status, "invalid_command");
  assert.equal((await f.command("input", key)).status, "active");
  assert.deepEqual(inputs, [key.input]);
  assert.deepEqual(submissions, [sealed]);
  assert.ok(!JSON.stringify(f.sent).includes(sealed));
  assert.equal((await f.command("finish")).status, "completed");
});

test("leaving during a manual PIN discards it and permits a new explicit Open only", async (t) => {
  let closed = 0;
  const f = fixture(t, { prepareDesktop: async () => ({
    async start() { return "B".repeat(87) + "="; }, async submitPIN() { assert.fail(); }, close() { closed++; },
  }) });
  await f.service.request("owner", f.body);
  await f.command("startRemote");
  assert.equal((await f.command("pause")).status, "pending");
  const controlId = randomUUID();
  assert.ok((await f.command("startRemote", { controlId })).pinKey);
  assert.equal((await f.command("submitPIN", { sealed: "A".repeat(120) })).status, "request_unavailable");
  f.service.disconnect(f.ws);
  assert.equal((await f.command("submitPIN", { controlId, sealed: "A".repeat(120) })).status, "request_unavailable");
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
  assert.equal(closed, 2);
});

test("a completed card reopens only in its own foreground chat on a new control after the old turn and status TTL", async (t) => {
  let clock = Date.now();
  const f = fixture(t, { now: () => clock });
  await f.service.request("owner", f.body);
  f.control.finish();
  await f.command("startRemote");
  assert.equal((await f.command("finish")).status, "completed");
  assert.equal(f.sent.findLast((m) => m.op === "browser.control.resolved").payload.controlId, f.controlId);
  clock += 25 * 60 * 60_000;
  const next = { controlId: randomUUID(), target: f.session };
  assert.equal((await f.command("startRemote", { target: f.session })).status, "request_unavailable");
  assert.equal((await f.command("startRemote", { ...next, target: { ...f.session, cwd: "/foreign" } })).status, "request_unavailable");
  assert.equal((await f.command("startRemote", next, f.ws, { ...f.auth, sessionId: "other" })).status, "request_unavailable");
  f.snapshot({ foreground: false });
  assert.equal((await f.command("startRemote", next)).status, "request_unavailable");
  f.snapshot();
  assert.equal((await f.command("startRemote", next)).status, "active");
  assert.equal((await f.command("cancel")).status, "request_unavailable");
  assert.equal((await f.command("finish")).status, "request_unavailable");
  assert.equal((await f.command("finish", { controlId: next.controlId })).status, "completed");
  assert.equal((await f.command("startRemote", { ...next, controlId: randomUUID() })).status, "active");
  assert.equal(f.prepared(), 3);
});

test("reopening never takes over another reservation or revives a cancelled request", async (t) => {
  const f = fixture(t);
  await f.service.request("owner", f.body);
  await f.command("startRemote");
  await f.command("finish");
  const other = randomUUID(), next = { target: f.session, controlId: randomUUID() };
  await f.service.request("owner", { ...f.body, requestId: other });
  assert.equal((await f.command("startRemote", next)).failureCode, "desktop_control_busy");
  assert.equal(f.service.getResult("owner", other).status, "pending");
  await f.command("cancel", { requestId: other });
  assert.equal((await f.command("startRemote", { ...next, requestId: other })).status, "request_unavailable");
  assert.equal((await f.command("startRemote", next)).status, "active");
});

test("completed chat cards are bounded and leave room for a new reservation", async (t) => {
  const f = fixture(t);
  for (let n = 0; n < 130; n++) {
    const requestId = randomUUID();
    await f.service.request("owner", { ...f.body, requestId });
    await f.command("startRemote", { requestId });
    await f.command("finish", { requestId });
  }
  await f.service.request("owner", f.body);
  assert.equal(sync(f, f.ws).length, 128);
  assert.equal(f.service.getResult("owner", f.body.requestId).status, "pending");
});

test("manual PIN completion and pause wait for relock and warn the owner on failure", async (t) => {
  for (const action of ["finish", "pause", "disconnect"]) {
    const stopping = Promise.withResolvers();
    const f = fixture(t, { prepareDesktop: async () => ({
      async start() { return "B".repeat(87) + "="; }, async submitPIN() {}, close() { return stopping.promise; },
    }) });
    await f.service.request("owner", f.body);
    await f.command("startRemote");
    await f.command("submitPIN", { sealed: "A".repeat(120) });
    const reply = action === "disconnect" ? f.service.disconnect(f.ws) : f.command(action);
    await tick();
    assert.equal(f.service.getResult("owner", f.body.requestId).status, "active");
    assert.equal(f.sent.find((m) => m.op === "browser.control.resolved"), undefined);
    stopping.reject(new Error("unconfirmed"));
    await reply;
    await tick();
    const warning = { requestId: f.body.requestId, status: "failed", failureCode: "desktop_relock_unconfirmed" };
    assert.deepEqual(f.service.getResult("owner", f.body.requestId), warning);
    assert.deepEqual(f.sent.findLast((m) => m.op === "browser.control.resolved").payload, { ...warning, controlId: f.controlId });
  }
});

test("a failed chat renderer cancels only its own control and leaves the card available", async (t) => {
  const f = fixture(t);
  await f.service.request("owner", f.body);
  await f.command("startRemote");
  assert.equal((await f.command("cancel", { controlId: f.controlId })).status, "failed");
  const next = { target: f.session, controlId: randomUUID() };
  assert.equal((await f.command("startRemote", next)).status, "active");
  assert.equal((await f.command("cancel", { controlId: f.controlId })).status, "request_unavailable");
  assert.equal((await f.command("cancel", { controlId: next.controlId })).status, "failed");
});
