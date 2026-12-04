import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createHash, webcrypto, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { createBrowserControlExtension } from "../src/browser-control-extension.mjs";
import { prepareBrowserControl } from "../src/browser-control-cdp.mjs";

const origin = "https://example.com", tick = () => new Promise((r) => setTimeout(r, 10));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const auth = { local: true, ownerSubjectId: "owner" };
function broker(t) {
  const sent = [];
  const extension = createBrowserControlExtension({ timeoutMs: 40, sendMessage: (ws, message) => { sent.push({ ws, ...message }); return true; } });
  t.after(extension.close);
  const ws = {}, receive = (payload, socket = ws, context = auth) => extension.handleMessage(socket, payload, context);
  receive({ type: "hello", version: 1 });
  const answer = (request, patch = {}) => receive({ type: "reply", id: request.id, ok: true, ...patch });
  return { extension, sent, ws, receive, answer };
}
test("only local extension metadata can select a bridge; ambiguous profiles and stale identities fail closed", async (t) => {
  const f = broker(t), promise = f.extension.discover("owner", origin);
  f.answer(f.sent.at(-1), { targets: [{ targetId: "PAGE", tabId: 3, origin, title: "PRIVATE", url: origin + "/private" }] });
  const discovery = await promise;
  assert.deepEqual(discovery.targets, [{ targetId: "PAGE", tabId: 3, origin }]);
  const other = {};
  f.receive({ type: "hello", version: 1 }, other, { ...auth, local: false });
  assert.equal(f.sent.filter((m) => m.type === "ready").length, 1);
  f.receive({ type: "hello", version: 1 }, other);
  await assert.rejects(f.extension.discover("owner", origin), { code: "browser_extension_ambiguous" });
  f.extension.disconnect(other);
  f.extension.disconnect(f.ws); f.receive({ type: "hello", version: 1 });
  assert.throws(() => f.extension.open("owner", { browserId: discovery.browserId, targetId: "PAGE", origin }), { code: "browser_extension_connection_changed" });
});
test("extension channel reuses page CDP, fences private packets by control, and closes on lost bridge", async (t) => {
  const f = broker(t), discoveryPromise = f.extension.discover("owner", origin);
  f.answer(f.sent.at(-1), { targets: [{ targetId: "PAGE", tabId: 1, origin }] });
  const { browserId } = await discoveryPromise;
  const target = { browserId, targetId: "PAGE", origin, label: "Operate" }, frames = [], reasons = [];
  const preparing = prepareBrowserControl(target, { connectExtension: (target) => f.extension.open("owner", target), onFrame: (frame) => frames.push(frame), onInvalidated: (reason) => reasons.push(reason) });
  await tick(); const attach = f.sent.find((m) => m.type === "attach"); f.answer(attach);
  const response = (request, result = {}) => f.receive({ type: "cdp", controlId: request.controlId, message: { id: request.message.id, result } });
  await tick(); response(f.sent.at(-1)); await tick(); response(f.sent.at(-1), { frameTree: { frame: { id: "FRAME", url: origin } } });
  const page = await preparing; t.after(page.close);
  const starting = page.start();
  for (let n = 0; n < 4; n++) { await tick(); response(f.sent.at(-1), n === 0 ? { frameTree: { frame: { id: "FRAME", url: origin } } } : {}); }
  await starting;
  const packet = { method: "Page.screencastFrame", params: { sessionId: 1, data: "aW1hZ2U=" } };
  f.receive({ type: "cdp", controlId: randomUUID(), message: packet });
  f.receive({ type: "cdp", controlId: attach.controlId, message: packet });
  await tick(); response(f.sent.at(-1), { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } }); await tick();
  assert.equal(frames.length, 1);
  f.extension.disconnect(f.ws); assert.deepEqual(reasons, ["connection_closed"]);
});
test("attach timeout detaches the exact run; a late reply cannot open its socket", async (t) => {
  const f = broker(t), discoveryPromise = f.extension.discover("owner", origin);
  f.answer(f.sent.at(-1), { targets: [] }); const { browserId } = await discoveryPromise;
  const socket = f.extension.open("owner", { browserId, targetId: "PAGE", origin }); let opens = 0;
  socket.on("open", () => opens++); await new Promise((r) => socket.once("close", r));
  const attach = f.sent.find((m) => m.type === "attach"); f.answer(attach); await tick();
  assert.equal(opens, 0); assert.ok(f.sent.some((m) => m.type === "detach" && m.controlId === attach.controlId));
});
test("dedicated extension sockets reject remote roles, malformed/binary packets and handle socket errors", (t) => {
  const f = broker(t), socket = new EventEmitter(), closes = []; socket.close = (...args) => closes.push(args);
  f.extension.connect(socket, { ...auth, local: false }); assert.equal(closes.length, 1);
  f.extension.connect(socket, auth); socket.emit("message", "{", false); assert.equal(closes.length, 2);
  socket.emit("message", Buffer.from("{}"), true); assert.equal(closes.length, 3);
  assert.doesNotThrow(() => socket.emit("error", new Error("PRIVATE")));
});

async function background(t, overrides = {}) {
  const messages = [], calls = [], listeners = {}, timers = new Set(), storage = overrides.storage || {};
  let nativeAttempts = 0;
  const signal = (key) => ({ addListener: (fn) => { listeners[key] = fn; } });
  const chrome = { storage: { local: { get: async () => { if (overrides.storageError === "get") throw new Error(); return { ...storage }; }, set: async (value) => { if (overrides.storageError === "set") throw new Error(); Object.assign(storage, value); } } }, runtime: { connectNative: () => { if (overrides.nativeFailure && ++nativeAttempts === 1) throw new Error(); return { postMessage: (message) => messages.push(message), disconnect: () => {}, onMessage: signal("message"), onDisconnect: signal("disconnect") }; }, onStartup: signal("startup"), onInstalled: signal("installed"), onMessage: signal("identity"), id: "bitty", getURL: (name) => `chrome-extension://bitty/${name}` },
    debugger: { getTargets: async () => overrides.targets || [{ id: "PAGE", tabId: 1, type: "page", url: origin + "/private?SECRET", title: "PRIVATE" }],
      attach: async (...args) => { calls.push(["attach", ...args]); return overrides.attach?.(...args); },
      detach: async (...args) => { calls.push(["detach", ...args]); return overrides.detach?.(...args); },
      sendCommand: async (source, method, params) => { calls.push([method, source, params]); return await overrides.command?.(source, method, params) || {}; }, onEvent: signal("event"), onDetach: signal("detached") } };
  vm.runInNewContext(await readFile(new URL("../browser-extension/background.js", import.meta.url), "utf8"), { chrome, URL, crypto: webcrypto, TextEncoder,
    setTimeout: (fn, ms) => { const timer = setTimeout(fn, Math.min(ms, 20)); timers.add(timer); return timer; }, clearTimeout });
  t.after(() => { for (const timer of timers) clearTimeout(timer); });
  await tick();
  const receive = async (message) => { listeners.message(message); await tick(); };
  const attach = async (controlId = randomUUID()) => { await receive({ type: "attach", controlId, id: randomUUID(), targetId: "PAGE", origin }); return controlId; };
  const cdp = async (controlId, method, params = {}, sessionId) => receive({ type: "cdp", controlId, message: { id: calls.length + 1, method, params, ...(sessionId ? { sessionId } : {}) } });
  return { calls, messages, listeners, receive, attach, cdp, storage };
}
test("pending attachment cancellation waits for late attach/detach before handing the same tab to its replacement", async (t) => {
  const attached = deferred(), detached = deferred(); let attaches = 0;
  const f = await background(t, { attach: () => ++attaches === 1 ? attached.promise : undefined, detach: () => detached.promise, command: () => new Promise(() => {}) });
  const first = await f.attach(); await f.receive({ type: "detach", controlId: first });
  const next = await f.attach(); assert.equal(attaches, 1);
  attached.resolve(); await tick(); assert.equal(f.calls.filter(([method]) => method === "detach").length, 1);
  assert.equal(attaches, 1); detached.resolve(); await tick(); await tick();
  assert.equal(attaches, 2); assert.ok(f.messages.some((m) => m.type === "reply" && m.ok));
  assert.equal(f.calls.filter(([method]) => method === "Page.stopScreencast").length, 0, "cancelled pending attaches have no renderer cleanup to wait for");
  await f.receive({ type: "detach", controlId: next });
});
test("a hung mouse command is released and detached within a bound; late completion cannot detach the replacement", async (t) => {
  const pressed = deferred(), detached = deferred(); let detaches = 0;
  const f = await background(t, { command: (source, method, params) => method === "Input.dispatchMouseEvent" && params.type === "mousePressed" ? pressed.promise : undefined,
    detach: () => ++detaches === 1 ? detached.promise : undefined });
  const first = await f.attach(); await f.cdp(first, "Input.dispatchMouseEvent", { type: "mousePressed", x: 20, y: 30 });
  await f.receive({ type: "detach", controlId: first }); const second = await f.attach();
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(f.calls.some(([method, , params]) => method === "Input.dispatchMouseEvent" && params.type === "mouseReleased"));
  assert.equal(detaches, 1); assert.equal(f.calls.filter(([method]) => method === "attach").length, 1);
  pressed.resolve(); await tick(); assert.equal(f.calls.filter(([method]) => method === "attach").length, 1);
  detached.resolve(); await tick(); await tick(); assert.equal(f.calls.filter(([method]) => method === "attach").length, 2);
  assert.equal(f.messages.some((m) => m.type === "cdp" && m.controlId === first), false);
  await f.receive({ type: "detach", controlId: second });
});
test("native port loss during attachment cancels the late owner without starting a page command", async (t) => {
  const attached = deferred();
  const f = await background(t, { attach: () => attached.promise, command: () => new Promise(() => {}) });
  await f.attach(); f.listeners.disconnect(); attached.resolve(); await tick(); await tick();
  assert.equal(f.calls.filter(([method]) => method === "detach").length, 1);
  assert.equal(f.calls.some(([method]) => method.startsWith("Page.")), false);
});
test("metadata is filtered and cleanup never evaluates destroyed contexts or foreign iframe sessions", async (t) => {
  const f = await background(t);
  await f.receive({ type: "discover", id: randomUUID(), origin });
  assert.deepEqual(JSON.parse(JSON.stringify(f.messages.at(-1).targets)), [{ targetId: "PAGE", tabId: 1, origin }]);
  const run = await f.attach(), worldName = `bitty-browser-${randomUUID()}`;
  await f.cdp(run, "Page.addScriptToEvaluateOnNewDocument", { worldName });
  f.listeners.event({ tabId: 1 }, "Runtime.executionContextCreated", { context: { name: worldName, id: 7 } });
  f.listeners.event({ tabId: 1 }, "Runtime.executionContextDestroyed", { executionContextId: 7 });
  f.listeners.event({ tabId: 1 }, "Runtime.executionContextCreated", { context: { name: worldName, id: 8 } });
  f.listeners.event({ tabId: 1 }, "Runtime.executionContextsCleared", {});
  await f.cdp(run, "Runtime.evaluate", { expression: "SHOULD_NOT_RUN" }, "foreign-session");
  await f.cdp(run, "Network.enable");
  await f.receive({ type: "detach", controlId: run });
  assert.equal(f.calls.some(([method]) => method === "Network.enable"), false);
  assert.equal(f.calls.some(([method, , params]) => method === "Runtime.evaluate" && (params.contextId === 7 || params.contextId === 8 || params.expression === "SHOULD_NOT_RUN")), false);
});

test("a stalled iframe command never blocks page metrics, render ACKs or input", async (t) => {
  const stalled = deferred();
  const f = await background(t, { command: (source, method) => source.sessionId === "child" && method === "Page.getFrameTree" ? stalled.promise : undefined });
  const run = await f.attach();
  f.listeners.event({ tabId: 1 }, "Target.attachedToTarget", { sessionId: "child", targetInfo: { type: "iframe" } });
  await f.cdp(run, "Page.getFrameTree", {}, "child");
  await f.cdp(run, "Page.getLayoutMetrics"); await f.cdp(run, "Page.screencastFrameAck", { sessionId: 1 });
  await f.cdp(run, "Input.dispatchMouseEvent", { type: "mouseMoved", x: 20, y: 30 });
  for (const method of ["Page.getLayoutMetrics", "Page.screencastFrameAck", "Input.dispatchMouseEvent"]) assert.ok(f.calls.some(([called]) => called === method));
  stalled.resolve(); await f.receive({ type: "detach", controlId: run });
});

test("URL fingerprint discovery selects only the exact observed URL, preserves duplicates and never returns page metadata", async (t) => {
  const targets = [
    { id: "ORIGINAL", tabId: 1, type: "page", url: origin + "/account?PRIVATE=1" },
    { id: "OTHER", tabId: 2, type: "page", url: origin + "/account?PRIVATE=2" },
    { id: "ELSEWHERE", tabId: 3, type: "page", url: "https://other.example/account?PRIVATE=1" },
  ];
  const f = await background(t, { targets });
  const urlHash = createHash("sha256").update(targets[0].url).digest("hex");
  const discover = async (hash = urlHash) => {
    const id = randomUUID();
    await f.receive({ type: "discover", id, origin, urlHash: hash });
    const deadline = Date.now() + 1000;
    while (!f.messages.some((message) => message.id === id)) {
      assert.ok(Date.now() < deadline, "URL discovery reply timed out");
      await tick();
    }
    return JSON.parse(JSON.stringify(f.messages.find((message) => message.id === id)));
  };
  let reply = await discover();
  assert.equal(reply.urlHash, urlHash);
  assert.deepEqual(reply.targets, [{ targetId: "ORIGINAL", tabId: 1, origin }]);
  targets.push({ ...targets[0], id: "DUPLICATE", tabId: 4 });
  reply = await discover();
  assert.deepEqual(reply.targets.map((entry) => entry.targetId), ["ORIGINAL", "DUPLICATE"]);
  assert.deepEqual((await discover("0".repeat(64))).targets, []);
  assert.equal(JSON.stringify(f.messages).includes("PRIVATE"), false);
  assert.deepEqual(f.calls, [], "discovery never attaches or reads page contents");
});

test("broker requires proof that the extension applied the exact URL filter", async (t) => {
  const f = broker(t), urlHash = "a".repeat(64);
  const pending = f.extension.discover("owner", origin, urlHash);
  assert.equal(f.sent.at(-1).urlHash, urlHash);
  f.answer(f.sent.at(-1), { targets: [{ targetId: "PAGE", tabId: 1, origin, url: "PRIVATE" }], urlHash });
  assert.deepEqual(await pending, { browserId: (await pending).browserId, targets: [{ targetId: "PAGE", tabId: 1, origin }], urlHash });
  for (const echo of [undefined, "b".repeat(64)]) {
    const stale = f.extension.discover("owner", origin, urlHash);
    f.answer(f.sent.at(-1), { targets: [{ targetId: "PAGE", tabId: 1, origin }], urlHash: echo });
    await assert.rejects(stale, { code: "browser_extension_update_required" });
  }
  await assert.rejects(f.extension.discover("owner", origin, "invalid"));
});

test("explicit browser selection fences identical target/tab IDs, owner scopes, foreign replies and reconnections", async (t) => {
  const f = broker(t), other = {}, stranger = {};
  f.receive({ type: "hello", version: 1 }, other);
  f.receive({ type: "hello", version: 1 }, stranger, { ...auth, ownerSubjectId: "stranger" });
  const [first, second] = f.extension.browsers("owner").browsers;
  assert.notEqual(first.browserId, second.browserId);
  assert.deepEqual(f.extension.browsers("unknown"), { browsers: [] });
  assert.equal(f.extension.browsers("stranger").browsers.length, 1);
  assert.deepEqual(f.sent.filter((m) => m.type === "ready" && m.ws !== stranger).map((m) => m.browserId), [first.browserId, second.browserId]);
  const discovery = f.extension.discover("owner", origin, null, second.browserId), request = f.sent.at(-1);
  assert.equal(request.ws, other);
  f.answer(request, { targets: [{ targetId: "WRONG", tabId: 1, origin }] });
  f.receive({ type: "reply", id: request.id, ok: true, targets: [{ targetId: "SAME", tabId: 1, origin }] }, other);
  assert.deepEqual(await discovery, { browserId: second.browserId, targets: [{ targetId: "SAME", tabId: 1, origin }] });
  const socket = f.extension.open("owner", { browserId: second.browserId, targetId: "SAME", origin });
  await tick(); const attach = f.sent.at(-1); assert.equal(attach.ws, other);
  f.receive({ type: "reply", id: attach.id, ok: true }, other); await tick(); assert.equal(socket.readyState, 1);
  f.extension.disconnect(other); assert.equal(socket.readyState, 3);
  f.receive({ type: "hello", version: 1 }, other);
  const count = f.sent.length;
  await assert.rejects(f.extension.discover("owner", origin, null, second.browserId), { code: "browser_extension_connection_changed" });
  assert.throws(() => f.extension.open("owner", { browserId: second.browserId, targetId: "SAME", origin }), { code: "browser_extension_connection_changed" });
  await assert.rejects(f.extension.discover("stranger", origin, null, first.browserId), { code: "browser_extension_connection_changed" });
  for (const invalid of ["", "wrong", 42]) await assert.rejects(f.extension.discover("owner", origin, null, invalid));
  assert.throws(() => f.extension.open("owner", { targetId: "SAME", origin }));
  assert.equal(f.sent.length, count, "unavailable/invalid explicit IDs never send to a fallback profile");
});

test("extension popup reports only its connection identity and clears it on reset/native loss", async (t) => {
  const f = await background(t), browserId = randomUUID();
  const identity = (sender = { id: "bitty", url: "chrome-extension://bitty/popup.html" }) => {
    let result;
    f.listeners.identity({ type: "browserIdentity" }, sender, (value) => { result = value; });
    return result;
  };
  assert.equal(identity().browserId, null);
  await f.receive({ type: "ready", browserId }); assert.equal(identity().browserId, browserId);
  assert.equal(identity({ id: "foreign", url: "chrome-extension://bitty/popup.html" }), undefined);
  assert.equal(identity({ id: "bitty", url: "https://example.com" }), undefined);
  await f.receive({ type: "reset" }); assert.equal(identity().browserId, null);
  await f.receive({ type: "ready", browserId: randomUUID() });
  const oldMessage = f.listeners.message;
  f.listeners.disconnect(); assert.equal(identity().browserId, null);
  await tick(); await tick(); await tick();
  oldMessage({ type: "ready", browserId }); assert.equal(identity().browserId, null, "an obsolete native port cannot restore its identity");
});

test("fixed profile selection survives reconnect, rejects unknown/colliding identities, and never rebinds a live connection", async (t) => {
  const f = broker(t), profileId = randomUUID(), otherProfileId = randomUUID(), other = {};
  f.extension.disconnect(f.ws);
  f.receive({ type: "hello", version: 1, profileId });
  f.receive({ type: "hello", version: 1, profileId: otherProfileId }, other);
  const lookup = () => f.extension.browsers("owner").browsers.find((entry) => entry.profileId === profileId);
  const first = lookup(); assert.ok(first);
  const discover = () => f.extension.discover("owner", origin, null, null, profileId);
  let pending = discover(); assert.equal(f.sent.at(-1).ws, f.ws);
  f.answer(f.sent.at(-1), { targets: [{ targetId: "SAME", tabId: 1, origin }] });
  assert.equal((await pending).profileId, profileId);
  f.extension.disconnect(f.ws); f.receive({ type: "hello", version: 1, profileId });
  assert.notEqual(lookup().browserId, first.browserId);
  pending = discover(); f.answer(f.sent.at(-1), { targets: [{ targetId: "SAME", tabId: 1, origin }] });
  assert.equal((await pending).browserId, lookup().browserId);
  assert.throws(() => f.extension.open("owner", { browserId: first.browserId, targetId: "SAME", origin }), { code: "browser_extension_connection_changed" });
  const count = f.sent.length;
  await assert.rejects(f.extension.discover("owner", origin, null, null, randomUUID()), { code: "browser_extension_not_connected" });
  await assert.rejects(f.extension.discover("owner", origin, null, lookup().browserId, profileId));
  assert.equal(f.sent.length, count);
  const duplicate = {};
  pending = discover(); const request = f.sent.at(-1);
  f.receive({ type: "hello", version: 1, profileId }, duplicate);
  f.answer(request, { targets: [] });
  await assert.rejects(pending, { code: "browser_extension_ambiguous" });
  await assert.rejects(discover(), { code: "browser_extension_ambiguous" });
  f.extension.disconnect(duplicate);
  f.receive({ type: "hello", version: 1, profileId: otherProfileId });
  assert.equal(lookup(), undefined, "a live identity change disconnects rather than reassigning the connection");
});

test("profile ID is stored once locally, reused after worker reload, and storage errors never create anonymous connections", async (t) => {
  const storage = {}, first = await background(t, { storage });
  const profileId = storage.profileId; assert.match(profileId, /^[a-f0-9-]{36}$/);
  assert.equal(first.messages.find((message) => message.type === "hello").profileId, profileId);
  const second = await background(t, { storage });
  assert.equal(second.messages.find((message) => message.type === "hello").profileId, profileId);
  for (const overrides of [{ storageError: "get" }, { storageError: "set" }, { storage: { profileId: "invalid" } }]) {
    const f = await background(t, overrides); assert.deepEqual(f.messages, []);
    let result; f.listeners.identity({ type: "browserIdentity" }, { id: "bitty", url: "chrome-extension://bitty/popup.html" }, (reply) => { result = reply; });
    assert.equal(result.identityError, true); assert.equal(result.profileId, null); assert.equal(result.browserId, null);
  }
});


test("transient native connection failure retries without replacing the fixed stored profile ID", async (t) => {
  const f = await background(t, { nativeFailure: true }), profileId = f.storage.profileId;
  await tick(); await tick(); await tick();
  assert.equal(f.messages.find((message) => message.type === "hello").profileId, profileId);
  let result; f.listeners.identity({ type: "browserIdentity" }, { id: "bitty", url: "chrome-extension://bitty/popup.html" }, (reply) => { result = reply; });
  assert.equal(result.profileId, profileId); assert.equal(result.identityError, false);
});
