import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { createCodexAppServerClient } from "../src/codex-app-server-client.mjs";

class FakeWebSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;

  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open");
  }

  send(raw) {
    this.sent.push(JSON.parse(String(raw)));
  }

  close(code, reason) {
    this.readyState = 3;
    this.closedWith = { code, reason };
    this.emit("close", code, Buffer.from(reason));
  }

  receive(message) {
    this.emit("message", Buffer.from(JSON.stringify(message)));
  }
}

test("preserves Codex App Server request, notification, and completion semantics", async () => {
  const client = createCodexAppServerClient({
    upstreamUrl: "ws://codex.test",
    upstreamToken: "secret",
    WebSocketImpl: FakeWebSocket,
  });
  client.ws.open();
  await client.openPromise;
  assert.equal(client.ws.options.headers.authorization, "Bearer secret");

  const response = client.request("thread/read", { threadId: "thread-1" }, 1000);
  assert.deepEqual(client.ws.sent[0], { id: 1, method: "thread/read", params: { threadId: "thread-1" } });
  client.ws.receive({ id: 1, result: { thread: { id: "thread-1" } } });
  assert.deepEqual(await response, { thread: { id: "thread-1" } });

  const notifications = [];
  client.addNotificationListener((method, params) => notifications.push({ method, params }));
  const completion = client.waitForTurnCompletion();
  client.ws.receive({ method: "turn/completed", params: { threadId: "thread-1", turnId: "turn-1" } });
  completion.expect({ threadId: "thread-1", turnId: "turn-1" });
  await completion.promise;
  assert.deepEqual(notifications, [{
    method: "turn/completed",
    params: { threadId: "thread-1", turnId: "turn-1" },
  }]);
});

test("routes native approval requests through the registered handler", async () => {
  const client = createCodexAppServerClient({
    upstreamUrl: "ws://codex.test",
    WebSocketImpl: FakeWebSocket,
  });
  client.ws.open();
  await client.openPromise;
  client.addServerRequestHandler(async (request) => ({
    decision: request.params.allow ? "accept" : "decline",
  }));

  client.ws.receive({ id: 42, method: "item/commandExecution/requestApproval", params: { allow: true } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(client.ws.sent[0], { id: 42, result: { decision: "accept" } });
});

test("routes auth refresh to its dedicated handler exactly once", async () => {
  const client = createCodexAppServerClient({
    upstreamUrl: "ws://codex.test",
    authRefreshHandler: async () => ({ accessToken: "fresh", accountId: "account" }),
    WebSocketImpl: FakeWebSocket,
  });
  client.ws.open();
  await client.openPromise;
  let ordinaryCalls = 0;
  client.addServerRequestHandler(async () => {
    ordinaryCalls += 1;
    return { unexpected: true };
  });

  client.ws.receive({ id: 43, method: "account/chatgptAuthTokens/refresh", params: { threadId: "unrelated" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ordinaryCalls, 0);
  assert.deepEqual(client.ws.sent[0], {
    id: 43,
    result: { accessToken: "fresh", accountId: "account" },
  });
});

test("sends one JSON-RPC error for unhandled and throwing server requests", async () => {
  const client = createCodexAppServerClient({ upstreamUrl: "ws://codex.test", WebSocketImpl: FakeWebSocket });
  client.ws.open();
  await client.openPromise;
  client.addServerRequestHandler(async (request) => {
    if (request.method === "throw") throw new Error("secret token must not leak");
    return undefined;
  });

  client.ws.receive({ id: 44, method: "unknown", params: {} });
  client.ws.receive({ id: 45, method: "throw", params: {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(client.ws.sent.length, 2);
  assert.deepEqual(client.ws.sent[0], {
    id: 44,
    error: { code: -32601, message: "Codex server request method not handled" },
  });
  assert.deepEqual(client.ws.sent[1], {
    id: 45,
    error: { code: -32603, message: "Codex server request failed" },
  });
});

test("abort closes the App Server socket and rejects pending RPCs", async () => {
  const controller = new AbortController();
  const client = createCodexAppServerClient({
    upstreamUrl: "ws://codex.test",
    signal: controller.signal,
    WebSocketImpl: FakeWebSocket,
  });
  client.ws.open();
  await client.openPromise;
  const pending = client.request("turn/start", {}, 1000);
  controller.abort();

  await assert.rejects(pending, /cancelled/);
  assert.deepEqual(client.ws.closedWith, { code: 1000, reason: "aborted" });
});

test("calls onClose once for explicit close and repeated socket close events", async () => {
  let calls = 0;
  const client = createCodexAppServerClient({
    upstreamUrl: "ws://codex.test",
    onClose: () => { calls += 1; },
    WebSocketImpl: FakeWebSocket,
  });
  client.ws.open();
  await client.openPromise;
  client.close();
  client.close();
  client.ws.emit("close", 1000, Buffer.from("late"));
  assert.equal(calls, 1);
});

test("calls onClose once when the remote socket closes", async () => {
  let calls = 0;
  const client = createCodexAppServerClient({
    upstreamUrl: "ws://codex.test",
    onClose: () => { calls += 1; },
    WebSocketImpl: FakeWebSocket,
  });
  client.ws.open();
  await client.openPromise;
  client.ws.emit("close", 1006, Buffer.from("remote"));
  client.ws.emit("close", 1006, Buffer.from("duplicate"));
  assert.equal(calls, 1);
});

test("shared transport answers only owned roots and verified native descendants", async () => {
  const parents = new Map([["child", "root"], ["grandchild", "child"], ["other-child", "other-root"],
    ["other-root", null], ["cycle-a", "cycle-b"], ["cycle-b", "cycle-a"]]);
  class RoutingSocket extends FakeWebSocket {
    send(raw) {
      super.send(raw);
      const message = JSON.parse(raw);
      if (message.method === "thread/start") queueMicrotask(() => this.receive({ id: message.id, result: { thread: { id: "root" } } }));
      if (message.method === "thread/read") queueMicrotask(() => this.receive(parents.has(message.params.threadId)
        ? { id: message.id, result: { thread: { id: message.params.threadId, parentThreadId: parents.get(message.params.threadId) } } }
        : { id: message.id, error: { message: "unavailable" } }));
    }
  }
  const client = createCodexAppServerClient({ upstreamUrl: "ws://shared.test", WebSocketImpl: RoutingSocket });
  client.ws.open(); await client.openPromise;
  await client.request("thread/start", {});
  // An observer read must not become ownership of another chat.
  await client.request("thread/read", { threadId: "other-root", includeTurns: false });
  const received = [];
  client.addServerRequestHandler((request) => { received.push(request.params.threadId); return { decision: "accept" }; });
  for (const [index, threadId] of ["root", "grandchild", "other-root", "other-child", "cycle-a", "missing"].entries()) {
    client.ws.receive({ id: 100 + index, method: "item/commandExecution/requestApproval", params: { threadId } });
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(received, ["root", "grandchild"]);
  const answers = client.ws.sent.filter((message) => message.id >= 100);
  assert.deepEqual(answers.map((message) => message.id), [100, 101], "unrelated or unverified requests receive neither denial nor RPC error");
  client.close();
});

test("a resume completed during ancestry lookup still owns its approval request", async () => {
  const client = createCodexAppServerClient({ upstreamUrl: "ws://shared.test", WebSocketImpl: FakeWebSocket });
  client.ws.open(); await client.openPromise;
  const resume = client.request("thread/resume", { threadId: "resumed" });
  const received = [];
  client.addServerRequestHandler((request) => { received.push(request.id); return { decision: "accept" }; });
  client.ws.receive({ id: 100, method: "item/commandExecution/requestApproval", params: { threadId: "resumed" } });
  assert.equal(client.ws.sent.at(-1).method, "thread/read");
  client.ws.receive({ id: 1, result: { thread: { id: "resumed" } } });
  client.ws.receive({ id: 2, result: { thread: { id: "resumed", parentThreadId: null } } });
  await resume; await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(received, [100]);
  assert.deepEqual(client.ws.sent.at(-1), { id: 100, result: { decision: "accept" } });
  client.close();
});

test("resumed observers and idle session clients do not answer another owner's broadcasts", async () => {
  const client = createCodexAppServerClient({ upstreamUrl: "ws://shared.test", WebSocketImpl: FakeWebSocket });
  client.ws.open(); await client.openPromise;
  const resumed = client.request("thread/resume", { threadId: "shared" });
  client.ws.receive({ id: 1, result: { thread: { id: "shared" } } });
  await resumed;
  const methods = ["item/tool/requestUserInput", "item/commandExecution/requestApproval", "item/tool/call"];
  for (const idle of [false, true]) {
    if (idle) {
      const remove = client.addServerRequestHandler(() => assert.fail("detached handler must not run"));
      remove();
    }
    for (const [index, method] of methods.entries()) {
      client.ws.receive({ id: 100 + Number(idle) * 10 + index, method, params: { threadId: "shared" } });
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(client.ws.sent.length, 1, "a subscription without a consumer sends neither a result nor an error");
  }
  client.close();
});

test("registered owners retain unsupported and failed request responses for a resumed thread", async () => {
  const client = createCodexAppServerClient({ upstreamUrl: "ws://shared.test", WebSocketImpl: FakeWebSocket });
  client.ws.open(); await client.openPromise;
  const resumed = client.request("thread/resume", { threadId: "shared" });
  client.ws.receive({ id: 1, result: { thread: { id: "shared" } } });
  await resumed;
  client.addServerRequestHandler((request) => {
    if (request.method === "item/tool/call") throw new Error("private failure");
  });
  client.ws.receive({ id: 100, method: "unknown", params: { threadId: "shared" } });
  client.ws.receive({ id: 101, method: "item/tool/call", params: { threadId: "shared" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(client.ws.sent.slice(1), [
    { id: 100, error: { code: -32601, message: "Codex server request method not handled" } },
    { id: 101, error: { code: -32603, message: "Codex server request failed" } },
  ]);
  client.close();
});

test("a consumer detached during ancestry lookup does not reject the pending broadcast", async () => {
  const client = createCodexAppServerClient({ upstreamUrl: "ws://shared.test", WebSocketImpl: FakeWebSocket });
  client.ws.open(); await client.openPromise;
  const resumed = client.request("thread/resume", { threadId: "root" });
  client.ws.receive({ id: 1, result: { thread: { id: "root" } } });
  await resumed;
  const remove = client.addServerRequestHandler(() => assert.fail("detached handler must not run"));
  client.ws.receive({ id: 100, method: "item/tool/requestUserInput", params: { threadId: "child" } });
  assert.deepEqual(client.ws.sent.at(-1), {
    id: 2, method: "thread/read", params: { threadId: "child", includeTurns: false },
  });
  remove();
  client.ws.receive({ id: 2, result: { thread: { id: "child", parentThreadId: "root" } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(client.ws.sent.some((message) => message.id === 100), false);
  client.close();
});


test("turn completion watchdog pauses for human input and resumes a full normal wait after answering", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = createCodexAppServerClient({ upstreamUrl: "ws://test", WebSocketImpl: FakeWebSocket, turnCompletionTimeoutMs: 1000 });
  client.ws.open(); await client.openPromise;
  const waiting = client.waitForTurnCompletion();
  let completed = false; void waiting.promise.then(() => { completed = true; });
  t.mock.timers.tick(999);
  waiting.pauseTimeout();
  t.mock.timers.tick(7 * 24 * 60 * 60 * 1000);
  await Promise.resolve(); assert.equal(completed, false);
  waiting.resumeTimeout();
  t.mock.timers.tick(999); await Promise.resolve(); assert.equal(completed, false);
  t.mock.timers.tick(1); await waiting.promise; assert.equal(completed, true);
  client.close();
});
