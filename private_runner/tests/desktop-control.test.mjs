import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { prepareDesktopControl, readDesktopControlEndpoint, validateDesktopControlTarget } from "../src/desktop-control.mjs";

const target = { kind: "desktop", label: "Macのメイン画面を操作" };
const tick = () => new Promise((resolve) => setImmediate(resolve));
function connection(respond = () => ({})) {
  const socket = new EventEmitter(), messages = [];
  socket.destroyed = false;
  socket.write = (raw, done) => {
    const request = JSON.parse(raw); messages.push(request);
    queueMicrotask(() => {
      if (socket.destroyed) return;
      const result = respond(request);
      if (result !== false) socket.emit("data", Buffer.from(JSON.stringify({ id: request.id, result: request.method === "authenticate" ? { protocolVersion: 3 } : request.method === "stop" ? { stopped: true } : {}, ...(request.sessionId ? { sessionId: request.sessionId } : {}), ...result }) + "\n"));
      done?.();
    });
  };
  socket.end = (raw) => { if (raw) messages.push(JSON.parse(raw)); socket.destroyed = true; socket.emit("close"); };
  socket.destroy = () => { socket.destroyed = true; socket.emit("close"); };
  const emit = (message) => socket.emit("data", Buffer.from(JSON.stringify({ sessionId: messages.find((entry) => entry.method === "start")?.sessionId, ...message }) + "\n"));
  return { socket, messages, emit, connect: async () => ({ socket, token: "LOCAL-ONLY-CREDENTIAL" }) };
}

test("desktop scope is explicit and never accepts browser targets or caller connection details", () => {
  assert.deepEqual(validateDesktopControlTarget(target), target);
  for (const value of [{ ...target, cdpUrl: "ws://127.0.0.1" }, { ...target, socket: "/tmp/other" }, { ...target, label: "" }, { ...target, kind: "page" }, { ...target, label: "line\nbreak" }]) assert.throws(() => validateDesktopControlTarget(value));
});

test("private native connection authenticates before start and requires a rendered frame for input", async (t) => {
  const f = connection(), frames = [], focuses = [];
  const desktop = await prepareDesktopControl(target, { connect: f.connect, onFrame: (frame) => frames.push(frame), onFocus: (focus) => focuses.push(focus) }); t.after(desktop.close);
  assert.deepEqual(f.messages.map((m) => m.method), ["authenticate"]);
  await desktop.start();
  f.emit({ type: "frame", frameId: 1, width: 1280, height: 720, data: "aW1hZ2U=" });
  f.emit({ type: "focus", focus: { editable: true, kind: "password", focusRevision: "revision-1" } });
  assert.deepEqual(frames, [{ frameId: 1, width: 1280, height: 720, data: "aW1hZ2U=" }]);
  await assert.rejects(desktop.input({ type: "down", x: 0.5, y: 0.5 }, 1), { code: "stale_frame" });
  await desktop.ack(1);
  await desktop.input({ type: "contextmenu", x: 0.2, y: 0.3 }, 1);
  assert.deepEqual(f.messages.at(-1).input, { type: "contextmenu", x: 0.2, y: 0.3 });
  await desktop.input({ type: "text", text: "日本語", focusRevision: focuses[0].focusRevision }, 1);
  assert.equal(f.messages.at(-1).input.text, "日本語");
  assert.equal(focuses[0].kind, "password");
  assert.ok(f.messages.filter((m) => m.method !== "authenticate").every((m) => m.sessionId === f.messages[1].sessionId));
  await desktop.close();
  assert.equal(f.messages.at(-1).method, "stop");
  await assert.rejects(desktop.input({ type: "text", text: "must not replay" }, 1));
});

test("immediate input waits for its render ACK and a stale ACK cannot revive an invalidated frame", async (t) => {
  const f = connection((m) => m.method === "ack" ? false : {});
  const desktop = await prepareDesktopControl(target, { connect: f.connect }); t.after(desktop.close);
  await desktop.start();
  for (const frameId of [1, 2]) {
    f.emit({ type: "frame", frameId, width: 800, height: 600, data: "aW1hZ2U=" });
    const ack = desktop.ack(frameId);
    const input = desktop.input({ type: "move", x: 0.1, y: 0.2 }, frameId);
    await tick();
    assert.equal(f.messages.at(-1).method, "ack");
    if (frameId === 2) f.emit({ type: "invalidated" });
    f.emit({ id: f.messages.at(-1).id, result: {} });
    await ack;
    if (frameId === 1) await input;
    else await assert.rejects(input, { code: "stale_frame" });
  }
  assert.deepEqual(f.messages.filter((m) => m.method === "input").map((m) => m.frameId), [1]);
});

test("display invalidation discards old input and old native-session events are ignored", async (t) => {
  const f = connection(), frames = []; let invalidated = 0;
  const desktop = await prepareDesktopControl(target, { connect: f.connect, onFrame: (frame) => frames.push(frame), onViewInvalidated: () => invalidated++ }); t.after(desktop.close);
  await desktop.start(); f.emit({ type: "frame", frameId: 1, width: 800, height: 600, data: "aW1hZ2U=" }); await desktop.ack(1);
  f.emit({ type: "invalidated", sessionId: "old-session" }); assert.equal(invalidated, 0);
  f.emit({ type: "invalidated" }); assert.equal(invalidated, 1);
  await assert.rejects(desktop.input({ type: "text", text: "old focus" }, 1), { code: "stale_frame" });
  assert.equal(f.messages.filter((m) => m.method === "input").length, 0);
  f.emit({ type: "frame", frameId: 2, width: 600, height: 800, data: "aW1hZ2U=" }); await desktop.ack(2);
  await desktop.input({ type: "move", x: 0.1, y: 0.2 }, 2);
  assert.equal(frames.length, 2);
});

test("native stale-focus is unapplied while arbitrary native errors stay fixed metadata", async (t) => {
  const f = connection((m) => m.method === "input" ? { error: { code: "stale_focus" } } : {});
  const desktop = await prepareDesktopControl(target, { connect: f.connect }); t.after(desktop.close);
  await desktop.start(); f.emit({ type: "frame", frameId: 1, width: 10, height: 10, data: "aW1hZ2U=" }); await desktop.ack(1);
  await assert.rejects(desktop.input({ type: "key", key: "Enter" }, 1), { code: "stale_focus" });
  const g = connection(() => ({ error: { code: "PRIVATE_NATIVE_ERROR" } }));
  await assert.rejects(prepareDesktopControl(target, { connect: g.connect }), { code: "desktop_control_unavailable", message: "desktop_control_unavailable" });
});

test("cancellation while start is pending stops native control and cannot reopen capture", async () => {
  const f = connection((m) => m.method === "start" ? false : {}), controller = new AbortController();
  const desktop = await prepareDesktopControl(target, { connect: f.connect, signal: controller.signal });
  const opening = desktop.start(); controller.abort();
  await assert.rejects(opening);
  assert.equal(f.messages.at(-1).method, "stop"); assert.equal(f.socket.destroyed, true);
});

test("timeout, malformed native frames and disconnection stop once without replay", async (t) => {
  const f = connection((m) => m.method === "start" ? false : {}); let losses = 0;
  const desktop = await prepareDesktopControl(target, { connect: f.connect, timeoutMs: 5, onInvalidated: () => losses++ }); t.after(desktop.close);
  await assert.rejects(desktop.start()); assert.equal(losses, 1); assert.equal(f.messages.at(-1).method, "stop");
  const g = connection(); const other = await prepareDesktopControl(target, { connect: g.connect, onInvalidated: () => losses++ });
  await other.start(); g.emit({ type: "frame", frameId: 1, width: -1, height: 10, data: "aW1hZ2U=" }); await tick();
  assert.equal(g.socket.destroyed, true); assert.equal(losses, 2);
});

test("endpoint credentials require owner-only directory, socket and regular token file", async (t) => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(process.platform === "darwin" ? "/tmp" : os.tmpdir(), "bitty-desktop-test-"))), socketPath = path.join(directory, "control.sock"), tokenPath = path.join(directory, "session-token"), token = randomBytes(32).toString("base64url");
  const server = createServer(); await new Promise((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }); });
  await fs.chmod(directory, 0o700); await fs.chmod(socketPath, 0o600); await fs.writeFile(tokenPath, token, { mode: 0o600 });
  assert.deepEqual(await readDesktopControlEndpoint(directory), { socketPath, token });
  await fs.chmod(tokenPath, 0o644); await assert.rejects(readDesktopControlEndpoint(directory)); await fs.chmod(tokenPath, 0o600);
  await fs.chmod(socketPath, 0o666); await assert.rejects(readDesktopControlEndpoint(directory)); await fs.chmod(socketPath, 0o600);
  await fs.chmod(directory, 0o777); await assert.rejects(readDesktopControlEndpoint(directory)); await fs.chmod(directory, 0o700);
  const actual = path.join(directory, "actual-token"); await fs.rename(tokenPath, actual); await fs.symlink(actual, tokenPath); await assert.rejects(readDesktopControlEndpoint(directory));
});


test("legacy and incompatible native protocols are rejected before capture or input and close safely", async () => {
  for (const result of [undefined, null, {}, { protocolVersion: 1 }, { protocolVersion: 2 }, { protocolVersion: 4 }, { protocolVersion: "3" }]) {
    const f = connection((request) => request.method === "authenticate" ? { result } : {}), frames = []; let losses = 0;
    await assert.rejects(prepareDesktopControl(target, { connect: f.connect, onFrame: (frame) => frames.push(frame), onInvalidated: () => losses++ }),
      { code: "desktop_app_update_required", message: "desktop_app_update_required" });
    assert.deepEqual(f.messages.map((message) => message.method), ["authenticate", "stop"]);
    assert.equal(f.socket.destroyed, true); assert.equal(frames.length, 0); assert.equal(losses, 0);
  }
});

test("a native display-unavailable start keeps its actionable error without starting input or reconnecting", async () => {
  const f = connection((message) => message.method === "start" ? { error: { code: "desktop_display_unavailable" } } : {});
  let frames = 0, reconnects = 0;
  const desktop = await prepareDesktopControl(target, { connect: f.connect, onFrame: () => frames++, onInvalidated: () => reconnects++ });
  await assert.rejects(desktop.start(), { code: "desktop_display_unavailable" });
  assert.deepEqual(f.messages.map((message) => message.method), ["authenticate", "start", "stop"]);
  assert.equal(f.socket.destroyed, true); assert.equal(frames, 0); assert.equal(reconnects, 0);
});

test("close waits for the native ownership-release ACK, suppresses late frames and never replays input", async () => {
  const f = connection((m) => m.method === "stop" ? false : {}), frames = [];
  const desktop = await prepareDesktopControl(target, { connect: f.connect, onFrame: (frame) => frames.push(frame) }); await desktop.start();
  let finished = false; const closing = desktop.close().then(() => { finished = true; });
  await tick(); assert.equal(finished, false); assert.equal(f.socket.destroyed, false);
  f.emit({ type: "frame", frameId: 1, width: 10, height: 10, data: "aW1hZ2U=" });
  assert.equal(frames.length, 0); await assert.rejects(desktop.input({ type: "key", key: "Tab" }, 1));
  const stop = f.messages.at(-1); f.emit({ id: stop.id, sessionId: stop.sessionId, result: { stopped: true } });
  await closing; assert.equal(f.socket.destroyed, true); assert.equal(f.messages.filter((m) => m.method === "stop").length, 1);
});

test("missing, wrong-session and unconfirmed stop ACK fail closed instead of claiming handoff succeeded", async () => {
  for (const response of [false, { result: {} }, { sessionId: "old-session", result: { stopped: true } }]) {
    const f = connection((m) => m.method === "stop" ? response : {});
    const desktop = await prepareDesktopControl(target, { connect: f.connect, timeoutMs: 5 });
    await assert.rejects(desktop.close(), { stopUnconfirmed: true }); assert.equal(f.socket.destroyed, true);
  }
});

test("cancellation during authenticate waits for cleanup and never starts the late authenticated lease", async () => {
  const controller = new AbortController(), f = connection((m) => m.method === "authenticate" ? false : {});
  const opening = prepareDesktopControl(target, { connect: f.connect, signal: controller.signal }); await tick(); controller.abort();
  await assert.rejects(opening); assert.deepEqual(f.messages.map((m) => m.method), ["authenticate", "stop"]); assert.equal(f.socket.destroyed, true);
});

function developmentConnection(reply) {
  return connection((request) => reply?.(request) ?? {
    result: request.method === "authenticate" ? { protocolVersion: 3, development: true, developmentCurtain: true }
      : request.method === "beginDevelopment" ? { unlocked: true } : { stopped: true, relocked: true },
  });
}

test("development is a distinct single native operation with a confirmed relock, never a manual viewer", async () => {
  const f = developmentConnection();
  const lease = await prepareDesktopControl(target, { connect: f.connect, development: true });
  assert.deepEqual(Object.keys(lease), ["close"]);
  await Promise.all([lease.close(), lease.close()]);
  assert.deepEqual(f.messages.map((m) => m.method), ["authenticate", "beginDevelopment", "stop"]);
  assert.equal(f.messages[1].sessionId, f.messages[2].sessionId);
});

test("development requires capability and accepts only a positive unlock for the issued session", async () => {
  const old = connection();
  await assert.rejects(prepareDesktopControl(target, { connect: old.connect, development: true }), { code: "desktop_app_update_required" });
  assert.deepEqual(old.messages.map((m) => m.method), ["authenticate", "stop"]);
  for (const reply of [{ result: {} }, { sessionId: null, result: { unlocked: true } }]) {
    const f = developmentConnection((m) => m.method === "beginDevelopment" ? reply : undefined);
    await assert.rejects(prepareDesktopControl(target, { connect: f.connect, development: true }));
    assert.equal(f.messages.at(-1).method, "stop");
  }
});

test("an ordinary stop ACK does not confirm a development relock, including when cancelled during wake", async () => {
  for (const pending of [false, true]) {
    const ready = Promise.withResolvers(), controller = new AbortController();
    const f = developmentConnection((m) => {
      if (m.method === "stop") return { result: { stopped: true } };
      if (pending && m.method === "beginDevelopment") { ready.resolve(); return false; }
    });
    const opened = prepareDesktopControl(target, { connect: f.connect, development: true, signal: controller.signal });
    if (pending) {
      await ready.promise;
      controller.abort();
      await assert.rejects(opened, { stopUnconfirmed: true });
    } else await assert.rejects((await opened).close(), { stopUnconfirmed: true });
    assert.equal(f.messages.filter((m) => m.method === "stop").length, 1);
  }
});

test("development rejects unsolicited local input errors and never forwards a native frame", async () => {
  for (const type of ["error", "frame"]) {
    const f = developmentConnection();
    let interrupted = 0;
    const lease = await prepareDesktopControl(target, { connect: f.connect, development: true,
      onInvalidated: () => interrupted++, onFrame: () => assert.fail() });
    f.emit({ sessionId: f.messages[1].sessionId, type });
    await lease.close();
    assert.equal(interrupted, 1);
    assert.equal(f.messages.at(-1).method, "stop");
  }
});

test("only an explicit pre-wake refusal from this session exempts relock evidence", async () => {
  for (const [reply, unconfirmed] of [
    [{ error: { code: "desktop_control_busy", attempted: false } }, false],
    [{ error: { code: "desktop_control_busy" } }, true],
    [{ error: { attempted: false }, sessionId: "foreign" }, true],
    [{ error: { attempted: false }, result: { unlocked: true } }, true],
  ]) {
    const f = developmentConnection((m) => m.method === "beginDevelopment" ? { result: undefined, ...reply } : m.method === "stop" ? { result: { stopped: true } } : undefined);
    await assert.rejects(prepareDesktopControl(target, { connect: f.connect, development: true }),
      (error) => Boolean(error.stopUnconfirmed) === unconfirmed);
    assert.equal(f.messages.at(-1).method, "stop");
  }
});

test("older helpers still support manual viewing but cannot wake for development without a curtain", async () => {
  const old = () => connection((m) => m.method === "authenticate"
    ? { result: { protocolVersion: 3, development: true, developmentPIN: true } } : {});
  for (const options of [{ development: true }, { onDevelopmentReady: () => assert.fail() }]) {
    const f = old();
    await assert.rejects(prepareDesktopControl(target, { connect: f.connect, ...options }), { code: "desktop_app_update_required" });
    assert.deepEqual(f.messages.map((m) => m.method), ["authenticate", "stop"]);
  }
  const f = old();
  const viewer = await prepareDesktopControl(target, { connect: f.connect });
  await viewer.start();
  await viewer.close();
  assert.deepEqual(f.messages.map((m) => m.method), ["authenticate", "start", "stop"]);
});

test("PIN entry requires native support and never falls back to manual control", async () => {
  const f = developmentConnection();
  await assert.rejects(prepareDesktopControl(target, { connect: f.connect, onDevelopmentReady: () => assert.fail() }),
    { code: "desktop_app_update_required" });
  assert.deepEqual(f.messages.map((m) => m.method), ["authenticate", "stop"]);
});

test("PIN handoff requires one sealed submission and relock evidence without a remote viewer", async () => {
  const pinKey = "B".repeat(87) + "=", sealed = "A".repeat(120);
  for (const mode of ["ok", "missing relock", "premature", "frame"]) {
    const f = connection((m) => m.method === "authenticate" ? { result: { protocolVersion: 3, developmentPIN: true, developmentCurtain: true } }
      : m.method === "startDevelopmentPIN" ? { result: { pinKey } }
      : m.method === "submitDevelopmentPIN" ? { result: { submitted: true } }
      : { result: { stopped: true, relocked: mode !== "missing relock" } });
    let ready = 0, interrupted = 0;
    const owner = await prepareDesktopControl(target, { connect: f.connect, onDevelopmentReady: () => ready++,
      onInvalidated: () => interrupted++, onFrame: () => assert.fail("no frames during PIN entry") });
    assert.equal(await owner.start(), pinKey);
    const { sessionId } = f.messages[1];
    await owner.ack(1);
    await assert.rejects(owner.input({ type: "key", key: "Enter" }, 1));
    await assert.rejects(owner.submitPIN("123456"));
    if (mode === "premature" || mode === "frame") {
      f.emit({ type: mode === "premature" ? "developmentReady" : "frame", sessionId });
      assert.equal(interrupted, 1);
      assert.equal(ready, 0);
      await owner.close();
      continue;
    }
    await owner.submitPIN(sealed);
    await assert.rejects(owner.submitPIN(sealed));
    f.emit({ type: "developmentReady", sessionId: "foreign" });
    assert.equal(ready, 0);
    f.emit({ type: "developmentReady", sessionId });
    assert.equal(ready, 1);
    assert.equal(f.socket.destroyed, false);
    if (mode === "ok") await owner.close();
    else await assert.rejects(owner.close(), { stopUnconfirmed: true });
    assert.deepEqual(f.messages.map((m) => m.method), ["authenticate", "startDevelopmentPIN", "submitDevelopmentPIN", "stop"]);
    assert.ok(f.messages.slice(1).every((message) => message.sessionId === sessionId));
  }
});

test("remote viewing starts directly or after a single PIN and never releases an early frame before confirmation", async () => {
  const pinKey = "B".repeat(87) + "=", sealed = "A".repeat(120);
  for (const locked of [false, true]) {
    const frames = [];
    const f = connection((m) => {
      if (m.method === "authenticate") return { result: { protocolVersion: 3, remotePIN: true } };
      if (m.method === "startRemote" && locked) return { result: { pinKey } };
      if (m.method === "stop") return { result: { stopped: true, ...(locked ? { relocked: true } : {}) } };
      if (m.method === (locked ? "submitRemotePIN" : "startRemote")) {
        for (const frameId of [1, 2]) f.emit({ sessionId: m.sessionId, type: "frame", frameId, width: 640, height: 480, data: "aW1hZ2U=" });
        assert.equal(frames.length, 0);
        return { result: { started: true } };
      }
    });
    const viewer = await prepareDesktopControl(target, { connect: f.connect, remotePIN: true, onFrame: (frame) => frames.push(frame) });
    assert.equal(await viewer.start(), locked ? pinKey : undefined);
    if (locked) {
      assert.equal(frames.length, 0);
      await assert.rejects(viewer.input({ type: "key", key: "Enter" }, 1));
      await assert.rejects(viewer.submitPIN("123456"));
      await viewer.submitPIN(sealed);
    }
    await assert.rejects(viewer.submitPIN(sealed));
    assert.deepEqual(frames.map((frame) => frame.frameId), [2]);
    await viewer.ack(2);
    await viewer.input({ type: "key", key: "Enter" }, 2);
    await viewer.close();
    assert.deepEqual(f.messages.map((m) => m.method), ["authenticate", "startRemote", ...(locked ? ["submitRemotePIN"] : []), "ack", "input", "stop"]);
  }
});

test("remote PIN refuses older helpers, premature media, missing start evidence and unconfirmed relock", async () => {
  const old = connection();
  await assert.rejects(prepareDesktopControl(target, { connect: old.connect, remotePIN: true }), { code: "desktop_app_update_required" });
  assert.deepEqual(old.messages.map((m) => m.method), ["authenticate", "stop"]);
  for (const mode of ["cancel", "frame", "missingStart", "missingRelock"]) {
    const f = connection((m) => m.method === "authenticate" ? { result: { protocolVersion: 3, remotePIN: true } }
      : m.method === "startRemote" ? { result: { pinKey: "B".repeat(87) + "=" } }
      : m.method === "submitRemotePIN" ? { result: { started: mode !== "missingStart" } }
      : { result: { stopped: true } });
    const viewer = await prepareDesktopControl(target, { remotePIN: true, connect: f.connect, onFrame: () => assert.fail() });
    await viewer.start();
    if (mode === "frame") {
      f.emit({ type: "frame", sessionId: f.messages[1].sessionId, frameId: 1, width: 10, height: 10, data: "aW1hZ2U=" });
      await assert.rejects(viewer.submitPIN("A".repeat(120)));
    }
    if (mode === "frame" || mode === "cancel") await viewer.close();
    else {
      const submit = viewer.submitPIN("A".repeat(120));
      if (mode === "missingStart") await assert.rejects(submit); else await submit;
      await assert.rejects(viewer.close(), { stopUnconfirmed: true });
    }
  }
});
