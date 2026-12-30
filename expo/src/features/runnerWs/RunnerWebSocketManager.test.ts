import { getNetworkUsageSnapshot, resetNetworkUsage, utf8ByteLength } from "../ws/networkUsageMetrics";
import { createWebSocketWithOptionalAuth } from "../ws/webSocketAuth";
import { tokenFingerprint } from "../ws/tokenFingerprint";
import { RunnerWebSocketManager } from "./RunnerWebSocketManager";
import { VoiceControl, type VoiceSurface } from "../appControl/voiceControl";
import type { RunnerWsMessage } from "./types";
import { getVoiceOrchestrators, mutateVoiceOrchestrators, subscribeVoiceOrchestrators } from "../app/utils/voiceOrchestratorClient";

jest.mock("../ws/webSocketAuth", () => ({
  createWebSocketWithOptionalAuth: jest.fn(),
  isWebSocketForCloudflareRunner: jest.requireActual("../ws/webSocketAuth")
    .isWebSocketForCloudflareRunner,
}));

const mockCreateWebSocketWithOptionalAuth = jest.mocked(createWebSocketWithOptionalAuth);
const originalWebSocket = global.WebSocket;

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  bufferedAmount = 0;
  sent: string[] = [];
  closeCalls = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closeCalls += 1;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ reason: "client_close" } as CloseEvent);
  }

  closeWithReason(reason: string, code?: number) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ reason, code } as CloseEvent);
  }

  error(message: string) {
    this.onerror?.({ type: "error", message } as unknown as Event);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({} as Event);
  }

  message(message: RunnerWsMessage) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }
}

function nextSocket() {
  const socket = new FakeWebSocket();
  mockCreateWebSocketWithOptionalAuth.mockReturnValueOnce(socket as unknown as WebSocket);
  return socket;
}

function createManager() {
  return new RunnerWebSocketManager({
    url: " ws://127.0.0.1:8788/runner-ws ",
    token: " runner-token ",
    appState: "active",
    clientInstanceId: "client-1",
  });
}

function createManagerWithWrongPath() {
  return new RunnerWebSocketManager({
    url: " ws://127.0.0.1:8788/wrong-path ",
    token: " runner-token ",
    appState: "active",
    clientInstanceId: "client-1",
  });
}

async function connectReady(manager: RunnerWebSocketManager, socket: FakeWebSocket) {
  const connected = manager.connect();
  socket.open();
  socket.message({
    channel: "control",
    op: "ready",
    payload: {
      connectionId: "conn-1",
      runnerWsConnectionCount: 1,
    },
  });
  await connected;
}

beforeEach(() => {
  global.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  mockCreateWebSocketWithOptionalAuth.mockReset();
});

afterEach(() => {
  global.WebSocket = originalWebSocket;
  jest.useRealTimers();
});

test("snapshot reference is stable between manager updates", () => {
  const manager = createManager();

  const firstSnapshot = manager.getSnapshot();
  expect(manager.getSnapshot()).toBe(firstSnapshot);

  manager.setAppState("inactive");

  const updatedSnapshot = manager.getSnapshot();
  expect(updatedSnapshot).not.toBe(firstSnapshot);
  expect(manager.getSnapshot()).toBe(updatedSnapshot);
});

test("connect is single-flight and waits for control ready", async () => {
  const socket = nextSocket();
  const manager = createManager();

  const firstConnect = manager.connect();
  const secondConnect = manager.connect();
  expect(secondConnect).toBe(firstConnect);
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(1);

  socket.open();
  expect(manager.getSnapshot().connectionState).toBe("handshaking");

  let resolved = false;
  firstConnect.then(() => {
    resolved = true;
  });
  await Promise.resolve();
  expect(resolved).toBe(false);

  socket.message({
    channel: "control",
    op: "ready",
    payload: {
      connectionId: "conn-1",
      runnerWsConnectionCount: 1,
    },
  });

  await firstConnect;
  expect(resolved).toBe(true);
  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "ready",
    connectionId: "conn-1",
    runnerWsConnectionCount: 1,
    pendingRequestCount: 0,
  });
});

test("pins the configured endpoint to runner-ws", () => {
  nextSocket();
  const manager = createManagerWithWrongPath();

  void manager.connect().catch(() => undefined);

  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledWith(
    "ws://127.0.0.1:8788/runner-ws",
    "runner-token",
    {
      runnerUrl: "",
      clientId: "",
      clientSecret: "",
    }
  );
  expect(manager.getSnapshot().url).toBe("ws://127.0.0.1:8788/runner-ws");
});

test("send throws until control ready", async () => {
  const socket = nextSocket();
  const manager = createManager();

  expect(() => {
    manager.send({ channel: "control", op: "ping" });
  }).toThrow("runner_ws_not_ready");

  const connecting = manager.connect();
  socket.open();
  expect(() => {
    manager.send({ channel: "control", op: "ping" });
  }).toThrow("runner_ws_not_ready");

  socket.message({ channel: "control", op: "ready" });
  await connecting;

  manager.send({ channel: "control", op: "ping" });
  expect(JSON.parse(socket.sent[0])).toMatchObject({ channel: "control", op: "ping" });
});

test("a transport send throw closes the current socket and schedules one reconnect", async () => {
  const socket = nextSocket();
  const replacement = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);
  socket.send = () => {
    expect(manager.getSnapshot().connectionState).toBe("ready");
    throw new Error("native send failed");
  };

  expect(() => manager.send({ channel: "tts", op: "start" })).toThrow("native send failed");
  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "reconnecting", reconnectCount: 1, closeCount: 1, sendErrorCount: 1,
  });
  expect(socket.closeCalls).toBe(1);

  socket.closeWithReason("late_close");
  expect(manager.getSnapshot()).toMatchObject({ reconnectCount: 1, closeCount: 1 });

  manager.retryConnect();
  const connected = manager.connect();
  replacement.open();
  replacement.message({ channel: "control", op: "ready" });
  await connected;
  expect(manager.getSnapshot()).toMatchObject({ connectionState: "ready", generation: 2 });
});

test("payload admission errors do not reconnect a healthy socket", async () => {
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);
  socket.bufferedAmount = 32 * 1024 * 1024 + 1;

  expect(() => manager.send({ channel: "tts", op: "start" }))
    .toThrow("runner_ws_buffered_amount_exceeded");
  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "ready", reconnectCount: 0, closeCount: 0, sendErrorCount: 1,
  });
  expect(socket.closeCalls).toBe(0);
});

test("subscribers receive only messages matching explicit filter fields", async () => {
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);
  const handler = jest.fn();

  const unsubscribe = manager.subscribe(
    { channel: "llm", op: "rpc", operationId: "op-1", threadId: "thread-1" },
    handler
  );

  socket.message({ channel: "llm", op: "rpc", operationId: "op-2", threadId: "thread-1" });
  socket.message({ channel: "tts", op: "rpc", operationId: "op-1", threadId: "thread-1" });
  socket.message({ channel: "llm", op: "rpc", operationId: "op-1", threadId: "thread-1" });

  expect(handler).toHaveBeenCalledTimes(1);
  expect(handler).toHaveBeenCalledWith(
    expect.objectContaining({ channel: "llm", op: "rpc", operationId: "op-1" })
  );

  unsubscribe();
  socket.message({ channel: "llm", op: "rpc", operationId: "op-1", threadId: "thread-1" });
  expect(handler).toHaveBeenCalledTimes(1);
  expect(manager.getSnapshot().subscriptionCount).toBe(0);
});

test("high-volume feature messages update counters without notifying snapshot subscribers", async () => {
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);
  const snapshotHandler = jest.fn();
  const messageHandler = jest.fn();
  const unsubscribeSnapshot = manager.subscribeSnapshot(snapshotHandler);
  const unsubscribeMessage = manager.subscribe({ channel: "llm", op: "rpc" }, messageHandler);
  snapshotHandler.mockClear();

  manager.send({ channel: "llm", op: "rpc", operationId: "op-1" });
  socket.message({ channel: "llm", op: "rpc", operationId: "op-1" });
  socket.message({ channel: "llm", op: "rpc", operationId: "op-2" });

  expect(messageHandler).toHaveBeenCalledTimes(2);
  expect(snapshotHandler).not.toHaveBeenCalled();
  expect(manager.getSnapshot()).toMatchObject({
    sentCount: 1,
    receivedCount: 3,
  });

  unsubscribeMessage();
  unsubscribeSnapshot();
});

test("subscribers drop llm rpc messages missing explicit operation or session metadata", async () => {
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);
  const handler = jest.fn();

  manager.subscribe(
    { channel: "llm", op: "rpc", operationId: "op-1", sessionId: "session-1" },
    handler
  );

  socket.message({
    channel: "llm",
    op: "rpc",
    sessionId: "session-1",
    payload: { method: "item/agentMessage/delta", params: { delta: "ignored" } },
  });
  socket.message({
    channel: "llm",
    op: "rpc",
    operationId: "op-1",
    payload: { method: "turn/completed", params: { threadId: "thread-1" } },
  });
  socket.message({
    channel: "llm",
    op: "rpc",
    operationId: "op-1",
    sessionId: "session-1",
    payload: { method: "turn/completed", params: { threadId: "thread-1" } },
  });

  expect(handler).toHaveBeenCalledTimes(1);
  expect(handler).toHaveBeenCalledWith(
    expect.objectContaining({
      operationId: "op-1",
      sessionId: "session-1",
      payload: expect.objectContaining({ method: "turn/completed" }),
    })
  );
});

test("control pong updates heartbeat and server status snapshot", async () => {
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);

  socket.message({
    channel: "control",
    op: "pong",
    sessionId: "conn-from-session",
    payload: {
      status: {
        runnerWsConnectionCount: 2,
        turnState: "running",
      },
    },
  });

  expect(manager.getSnapshot()).toMatchObject({
    connectionId: "conn-from-session",
    runnerWsConnectionCount: 2,
    serverStatus: {
      runnerWsConnectionCount: 2,
      turnState: "running",
    },
  });
  expect(manager.getSnapshot().lastPongAt).toEqual(expect.any(Number));
});

test("ready connection sends periodic control ping with client identity", async () => {
  jest.useFakeTimers();
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);

  expect(socket.sent).toHaveLength(0);

  await jest.advanceTimersByTimeAsync(15_000);
  expect(JSON.parse(socket.sent[0])).toMatchObject({
    channel: "control",
    op: "ping",
    payload: {
      clientInstanceId: "client-1",
      connectionId: "conn-1",
      generation: 1,
    },
  });

  await jest.advanceTimersByTimeAsync(5);
  socket.message({
    channel: "control",
    op: "pong",
    payload: {
      clientInstanceId: "client-1",
      connectionId: "conn-1",
      status: {
        runnerWsConnectionCount: 1,
      },
    },
  });

  expect(manager.getSnapshot()).toMatchObject({
    lastPingRttMs: 5,
    consecutiveMissedPingCount: 0,
    runnerWsConnectionCount: 1,
  });
});

test("heartbeat records missed pongs without closing the socket", async () => {
  jest.useFakeTimers();
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);

  await jest.advanceTimersByTimeAsync(15_000);
  await jest.advanceTimersByTimeAsync(15_000);

  expect(socket.closeCalls).toBe(0);
  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "ready",
    missedPingCount: 1,
    consecutiveMissedPingCount: 1,
  });
});

test("heartbeat forces a reconnect after two consecutive missed pongs", async () => {
  jest.useFakeTimers();
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);

  const pending = manager.request({ channel: "control", op: "ping" }, { timeoutMs: 60_000 });
  const pendingRejection = expect(pending).rejects.toThrow("runner_ws_disconnected");

  await jest.advanceTimersByTimeAsync(15_000); // ping #1, nothing missed yet
  await jest.advanceTimersByTimeAsync(15_000); // ping #2 due, miss #1 recorded first (no pong seen)
  await jest.advanceTimersByTimeAsync(15_000); // miss #2 recorded -> forced reconnect

  expect(socket.closeCalls).toBe(1);
  expect(manager.getSnapshot().connectionState).toBe("reconnecting");
  await pendingRejection;
});

test("emits one diagnostics line per close with the close reason and generation", async () => {
  jest.useFakeTimers();
  const socket = nextSocket();
  const onDiagEvent = jest.fn();
  const manager = new RunnerWebSocketManager({
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
    appState: "active",
    clientInstanceId: "client-1",
    onDiagEvent,
  });
  await connectReady(manager, socket);
  // 接続試行1回=1行(connect_attempt)。close前はそれ以外を出さない。
  expect(onDiagEvent).toHaveBeenCalledTimes(1);
  expect(onDiagEvent).toHaveBeenCalledWith("runner_ws_connect_attempt", expect.objectContaining({
    generation: 1,
  }));

  await jest.advanceTimersByTimeAsync(15_000); // ping #1
  await jest.advanceTimersByTimeAsync(15_000); // miss #1
  await jest.advanceTimersByTimeAsync(15_000); // miss #2 -> forced reconnect

  // 切断1回=1行。フラップ切り分け用にclose理由とgenerationを含む。
  expect(onDiagEvent).toHaveBeenCalledTimes(2);
  expect(onDiagEvent).toHaveBeenLastCalledWith("runner_ws_closed", expect.objectContaining({
    reason: "heartbeat_timeout",
    lastError: "runner_ws_heartbeat_timeout",
    generation: 1,
  }));
});

test("heartbeat does not count a miss when other traffic arrives between pings", async () => {
  jest.useFakeTimers();
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);

  await jest.advanceTimersByTimeAsync(15_000);
  await jest.advanceTimersByTimeAsync(10_000);
  socket.message({ channel: "llm", op: "rpc", payload: { method: "noop" } });
  await jest.advanceTimersByTimeAsync(5_000);

  expect(manager.getSnapshot()).toMatchObject({
    missedPingCount: 0,
    consecutiveMissedPingCount: 0,
  });
  expect(socket.closeCalls).toBe(0);
});

test("heartbeat state resets after reconnect so a stale ping timestamp can't cause a false miss", async () => {
  jest.useFakeTimers();
  const firstSocket = nextSocket();
  const manager = createManager();
  await connectReady(manager, firstSocket);

  await jest.advanceTimersByTimeAsync(15_000); // ping #1 sent on the first connection, never ponged

  const secondSocket = nextSocket();
  firstSocket.closeWithReason("network_drop");
  await jest.advanceTimersByTimeAsync(11_000); // covers reconnect backoff + jitter
  secondSocket.open();
  secondSocket.message({ channel: "control", op: "ready" });
  await Promise.resolve();

  await jest.advanceTimersByTimeAsync(15_000); // first heartbeat tick on the new connection

  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "ready",
    missedPingCount: 0,
    consecutiveMissedPingCount: 0,
  });
  expect(secondSocket.closeCalls).toBe(0);
});

test("request provides a requestId, times out, and cleans up", async () => {
  jest.useFakeTimers();
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);

  const response = manager.request({ channel: "control", op: "ping" }, { timeoutMs: 25 });
  const sent = JSON.parse(socket.sent[0]);
  expect(sent.requestId).toMatch(/^client-1-/);
  expect(manager.getSnapshot().pendingRequestCount).toBe(1);

  const timedOut = expect(response).rejects.toThrow("runner_ws_request_timeout");
  await jest.advanceTimersByTimeAsync(25);

  await timedOut;
  expect(manager.getSnapshot().pendingRequestCount).toBe(0);
});

test("response byte observer counts only its matching UTF-8 envelope once", async () => {
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);
  const firstBytes = jest.fn(() => { throw new Error("diagnostic failure"); });
  const secondBytes = jest.fn();
  const first = manager.request({ channel: "agent", op: "sessions.list" }, { onResponseBytes: firstBytes });
  const second = manager.request({ channel: "agent", op: "sessions.list" }, { onResponseBytes: secondBytes });
  const [firstRequest, secondRequest] = socket.sent.map((raw) => JSON.parse(raw));
  socket.message({ channel: "agent", op: "event", requestId: "unrelated", payload: { title: "別件" } });
  const secondResponse = { channel: "agent", op: "sessions.list.result", requestId: secondRequest.requestId, payload: { title: "日本語😀" } };
  const secondRaw = JSON.stringify(secondResponse);
  socket.onmessage?.({ data: secondRaw } as MessageEvent);
  socket.onmessage?.({ data: secondRaw } as MessageEvent);
  const firstResponse = { channel: "agent", op: "sessions.list.result", requestId: firstRequest.requestId, payload: { title: "子" } };
  socket.onmessage?.({ data: JSON.stringify(firstResponse) } as MessageEvent);
  await expect(first).resolves.toEqual(firstResponse);
  await expect(second).resolves.toEqual(secondResponse);
  expect(firstBytes).toHaveBeenCalledTimes(1);
  expect(firstBytes).toHaveBeenCalledWith(new TextEncoder().encode(JSON.stringify(firstResponse)).length);
  expect(secondBytes).toHaveBeenCalledTimes(1);
  expect(secondBytes).toHaveBeenCalledWith(new TextEncoder().encode(secondRaw).length);
});

test("background closes intentionally and active reconnects once", async () => {
  const firstSocket = nextSocket();
  const manager = createManager();
  await connectReady(manager, firstSocket);

  manager.setAppState("inactive");
  expect(firstSocket.closeCalls).toBe(0);
  expect(manager.getSnapshot().appState).toBe("inactive");

  manager.setAppState("background");
  expect(firstSocket.closeCalls).toBe(1);
  expect(manager.getSnapshot().connectionState).toBe("background");

  const secondSocket = nextSocket();
  manager.setAppState("active");
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(2);
  secondSocket.open();
  secondSocket.message({ channel: "control", op: "ready" });
  await Promise.resolve();

  expect(manager.getSnapshot()).toMatchObject({
    appState: "active",
    connectionState: "ready",
    generation: 2,
  });
});

test("waits for one complete bootstrap configuration before creating a socket", async () => {
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "active",
    clientInstanceId: "client-1",
  });

  const firstConnect = manager.connect();
  const secondConnect = manager.connect();
  expect(secondConnect).toBe(firstConnect);
  expect(mockCreateWebSocketWithOptionalAuth).not.toHaveBeenCalled();

  const socket = nextSocket();
  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "wss://runner.example.com/runner-ws",
    token: "runner-token",
    cloudflareRunnerUrl: "https://runner.example.com",
    cloudflareAccessClientId: "access-id",
    cloudflareAccessClientSecret: "access-secret",
  });

  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(1);
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledWith(
    "wss://runner.example.com/runner-ws",
    "runner-token",
    {
      runnerUrl: "https://runner.example.com",
      clientId: "access-id",
      clientSecret: "access-secret",
    }
  );
  socket.open();
  socket.message({ channel: "control", op: "ready" });
  await expect(Promise.all([firstConnect, secondConnect])).resolves.toEqual([undefined, undefined]);
  expect(manager.getSnapshot().connectionState).toBe("ready");
  expect(JSON.stringify(manager.getSnapshot())).not.toContain("runner-token");
  expect(JSON.stringify(manager.getSnapshot())).not.toContain("access-secret");
});

test("keeps the bootstrap waiter pending when options change before bootstrap completes", async () => {
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "active",
    clientInstanceId: "client-1",
  });
  const connecting = manager.connect();
  let settled: "resolved" | "rejected" | null = null;
  connecting.then(
    () => { settled = "resolved"; },
    () => { settled = "rejected"; }
  );

  // Cold start: credentials land in a commit where bootstrap is still pending.
  // The waiter must survive this options change instead of rejecting as "manual".
  manager.setConnectionOptions({
    bootstrapReady: false,
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(settled).toBeNull();
  expect(mockCreateWebSocketWithOptionalAuth).not.toHaveBeenCalled();

  const socket = nextSocket();
  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
  });
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(1);
  socket.open();
  socket.message({ channel: "control", op: "ready" });
  await expect(connecting).resolves.toBeUndefined();
  expect(settled).toBe("resolved");
});

test("keeps bootstrap connection waiting through background until active", async () => {
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "background",
    clientInstanceId: "client-1",
  });
  const connecting = manager.connect();

  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
  });
  expect(mockCreateWebSocketWithOptionalAuth).not.toHaveBeenCalled();

  const socket = nextSocket();
  manager.setAppState("active");
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(1);
  socket.open();
  socket.message({ channel: "control", op: "ready" });

  await expect(connecting).resolves.toBeUndefined();
});

test("keeps the same bootstrap connection when background interrupts a socket before ready", async () => {
  const firstSocket = nextSocket();
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "active",
    clientInstanceId: "client-1",
  });
  const connecting = manager.connect();

  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
  });
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(1);

  manager.setAppState("background");
  expect(firstSocket.closeCalls).toBe(1);
  expect(manager.connect()).toBe(connecting);

  const secondSocket = nextSocket();
  manager.setAppState("active");
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(2);
  secondSocket.open();
  secondSocket.message({ channel: "control", op: "ready" });

  await expect(connecting).resolves.toBeUndefined();
});

test("keeps bootstrap callers on the current credential generation", async () => {
  const firstSocket = nextSocket();
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "active",
    clientInstanceId: "client-1",
  });
  const connecting = manager.connect();

  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "wss://runner.example.com/runner-ws",
    token: "old-token",
    cloudflareRunnerUrl: "https://runner.example.com",
    cloudflareAccessClientId: "access-id",
    cloudflareAccessClientSecret: "old-secret",
  });
  const secondSocket = nextSocket();
  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "wss://runner.example.com/runner-ws",
    token: "new-token",
    cloudflareRunnerUrl: "https://runner.example.com",
    cloudflareAccessClientId: "access-id",
    cloudflareAccessClientSecret: "new-secret",
  });

  expect(firstSocket.closeCalls).toBe(1);
  await Promise.resolve();
  expect(manager.connect()).toBe(connecting);
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(2);
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenNthCalledWith(
    1,
    "wss://runner.example.com/runner-ws",
    "old-token",
    expect.objectContaining({ clientSecret: "old-secret" })
  );
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenNthCalledWith(
    2,
    "wss://runner.example.com/runner-ws",
    "new-token",
    expect.objectContaining({ clientSecret: "new-secret" })
  );
  secondSocket.open();
  secondSocket.message({ channel: "control", op: "ready" });

  await expect(connecting).resolves.toBeUndefined();
});

test("bootstrap waits across network backoff while a normal connect rejects its failed attempt", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "active",
    clientInstanceId: "client-1",
  });
  const connecting = manager.connect();
  const settled = jest.fn();
  connecting.then(settled, settled);
  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
  });

  firstSocket.closeWithReason("network_lost");
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();

  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(1_000);
  secondSocket.open();
  secondSocket.message({ channel: "control", op: "ready" });
  await expect(connecting).resolves.toBeUndefined();

  const directSocket = nextSocket();
  const directManager = createManager();
  const directConnecting = directManager.connect();
  directSocket.closeWithReason("network_lost");
  await expect(directConnecting).rejects.toThrow("runner_ws_closed_before_ready");
});

test("manual disconnect clears a pending bootstrap connection", async () => {
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "active",
    clientInstanceId: "client-1",
  });
  const connecting = manager.connect();

  manager.disconnect("manual");

  await expect(connecting).rejects.toThrow("runner_ws_disconnected_manual");
  expect(mockCreateWebSocketWithOptionalAuth).not.toHaveBeenCalled();
});

test("repeated authentication failures reject a pending bootstrap connection", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "active",
    clientInstanceId: "client-1",
  });
  const connecting = manager.connect();
  const settled = jest.fn();
  connecting.then(settled, settled);
  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
  });

  firstSocket.closeWithReason("Received bad response code from server: 401.");
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();

  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(1_000);
  secondSocket.closeWithReason("Received bad response code from server: 401.");
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();

  const thirdSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(2_000);
  thirdSocket.closeWithReason("Received bad response code from server: 401.");

  await expect(connecting).rejects.toThrow("runner_ws_auth_failed");
  expect(manager.getSnapshot().connectionState).toBe("stopped");
  expect(() => manager.send({ channel: "control", op: "ping" })).toThrow("runner_ws_auth_failed");
  await expect(manager.request({ channel: "control", op: "ping" })).rejects.toThrow("runner_ws_auth_failed");
});

test("recognizes an explicit token_mismatch close as an authentication failure", async () => {
  jest.useFakeTimers();
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);

  socket.closeWithReason("token_mismatch");

  expect(manager.getSnapshot().lastError).toBe("runner_ws_auth_failed: token_mismatch");
  // 1回目の認証失敗はまだ再接続で回復し得るため、sendはretriableな
  // not_readyを返す。非リトライのauth_failedはブロック発動(3連続)後のみ
  // (「repeated authentication failures…」テストで検証)。
  expect(() => manager.send({ channel: "control", op: "ping" }))
    .toThrow("runner_ws_not_ready: reconnecting");
});

test.each([
  [{ url: "", token: "runner-token" }, "runner_ws_url_required"],
  [{ url: "ws://127.0.0.1:8788/runner-ws", token: "" }, "runner_token_required"],
  [{
    url: "wss://runner.example.com/runner-ws",
    token: "runner-token",
    cloudflareRunnerUrl: "https://runner.example.com",
    cloudflareAccessClientId: "access-id",
    cloudflareAccessClientSecret: "",
  }, "cloudflare_access_credentials_required"],
])("reports concrete configuration errors after bootstrap", async (options, expectedError) => {
  const manager = new RunnerWebSocketManager({
    bootstrapReady: false,
    url: "",
    token: "",
    appState: "active",
    clientInstanceId: "client-1",
  });
  const connecting = manager.connect();

  manager.setConnectionOptions({ bootstrapReady: true, ...options });

  await expect(connecting).rejects.toThrow(expectedError);
  expect(mockCreateWebSocketWithOptionalAuth).not.toHaveBeenCalled();
});

test("initial unknown to active transition starts a ready connection", () => {
  nextSocket();
  const manager = new RunnerWebSocketManager({
    bootstrapReady: true,
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
    appState: "unknown",
    clientInstanceId: "client-1",
  });

  manager.setAppState("active");

  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(1);
  expect(manager.getSnapshot().connectionState).toBe("connecting");
  manager.disconnect("manual");
});

test("requires a complete Access pair only for the configured Cloudflare origin", async () => {
  const manager = new RunnerWebSocketManager({
    bootstrapReady: true,
    url: "wss://runner.example.com/runner-ws",
    token: "runner-token",
    cloudflareRunnerUrl: "https://runner.example.com",
    cloudflareAccessClientId: "access-id",
    cloudflareAccessClientSecret: "",
    appState: "active",
    clientInstanceId: "client-1",
  });

  await expect(manager.connect()).rejects.toThrow("cloudflare_access_credentials_required");
  expect(mockCreateWebSocketWithOptionalAuth).not.toHaveBeenCalled();

  nextSocket();
  manager.setConnectionOptions({
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
  });
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(1);
  manager.disconnect("manual");
});

test("changing Access credentials reconnects the managed socket", async () => {
  const firstSocket = nextSocket();
  const manager = new RunnerWebSocketManager({
    bootstrapReady: true,
    url: "wss://runner.example.com/runner-ws",
    token: "runner-token",
    cloudflareRunnerUrl: "https://runner.example.com",
    cloudflareAccessClientId: "access-id",
    cloudflareAccessClientSecret: "old-secret",
    appState: "active",
    clientInstanceId: "client-1",
  });
  await connectReady(manager, firstSocket);

  nextSocket();
  manager.setConnectionOptions({
    bootstrapReady: true,
    url: "wss://runner.example.com/runner-ws",
    token: "runner-token",
    cloudflareRunnerUrl: "https://runner.example.com",
    cloudflareAccessClientId: "access-id",
    cloudflareAccessClientSecret: "new-secret",
  });

  expect(firstSocket.closeCalls).toBe(1);
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(2);
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenLastCalledWith(
    "wss://runner.example.com/runner-ws",
    "runner-token",
    expect.objectContaining({ clientSecret: "new-secret" })
  );
  manager.disconnect("manual");
});

test("inactive app state blocks new start-style messages without closing existing socket", async () => {
  const socket = nextSocket();
  const manager = createManager();
  await connectReady(manager, socket);

  manager.setAppState("inactive");

  expect(() => {
    manager.send({
      channel: "llm",
      op: "rpc",
      operationId: "op-start",
      payload: { jsonrpc: "2.0", id: 1, method: "turn/start" },
    });
  }).toThrow("runner_ws_inactive_start_blocked");
  expect(() => {
    manager.send({
      channel: "tts",
      op: "start",
      operationId: "op-tts",
      payload: { mode: "text", text: "hello" },
    });
  }).toThrow("runner_ws_inactive_start_blocked");

  manager.send({
    channel: "llm",
    op: "rpc",
    operationId: "op-existing",
    payload: { jsonrpc: "2.0", id: 2, method: "turn/interrupt" },
  });

  expect(socket.closeCalls).toBe(0);
  expect(JSON.parse(socket.sent[0])).toMatchObject({
    channel: "llm",
    op: "rpc",
    operationId: "op-existing",
  });
});

test("transient authentication failure close retries with backoff and recovers", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = createManager();

  const connecting = manager.connect();
  firstSocket.closeWithReason("Received bad response code from server: 401.");

  await expect(connecting).rejects.toThrow("runner_ws_closed_before_ready");
  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "reconnecting",
    lastError: "runner_ws_auth_failed: Received bad response code from server: 401.",
  });

  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(1_000);
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(2);
  secondSocket.open();
  secondSocket.message({ channel: "control", op: "ready" });
  await Promise.resolve();

  expect(manager.getSnapshot().connectionState).toBe("ready");
});

test("a non-auth close resets the consecutive auth failure count", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = createManager();

  void manager.connect().catch(() => undefined);
  firstSocket.closeWithReason("Received bad response code from server: 401.");

  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(10_000);
  secondSocket.closeWithReason("network_lost");

  // Two more auth closes only reach a consecutive count of 2, so no block yet.
  const thirdSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(10_000);
  thirdSocket.closeWithReason("Received bad response code from server: 401.");
  const fourthSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(10_000);
  fourthSocket.closeWithReason("Received bad response code from server: 401.");

  expect(manager.getSnapshot().connectionState).toBe("reconnecting");
  manager.disconnect("manual");
});

test("persistent authentication failures stop reconnecting until the app returns to foreground", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = createManager();

  void manager.connect().catch(() => undefined);
  firstSocket.closeWithReason("Received bad response code from server: 401.");

  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(1_000);
  secondSocket.closeWithReason("Received bad response code from server: 401.");

  const thirdSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(2_000);
  thirdSocket.closeWithReason("Received bad response code from server: 401.");

  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "stopped",
    lastError: "runner_ws_auth_failed: Received bad response code from server: 401.",
  });

  await jest.advanceTimersByTimeAsync(60_000);
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(3);

  // Returning to the foreground clears the stale auth block for one retry cycle.
  const recoverySocket = nextSocket();
  manager.setAppState("background");
  manager.setAppState("active");
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(4);
  recoverySocket.open();
  recoverySocket.message({ channel: "control", op: "ready" });
  await Promise.resolve();
  expect(manager.getSnapshot().connectionState).toBe("ready");

  manager.disconnect("manual");
});

test("native constructor errors cannot expose authentication values in the snapshot", async () => {
  jest.useFakeTimers();
  const actualAuth = jest.requireActual<typeof import("../ws/webSocketAuth")>("../ws/webSocketAuth");
  mockCreateWebSocketWithOptionalAuth.mockImplementation(actualAuth.createWebSocketWithOptionalAuth);
  global.WebSocket = jest.fn(() => {
    throw new Error("native headers include Bearer runner-token and access-secret");
  }) as unknown as typeof WebSocket;
  const manager = new RunnerWebSocketManager({
    bootstrapReady: true,
    url: "wss://runner.example.com/runner-ws",
    token: "runner-token",
    cloudflareRunnerUrl: "https://runner.example.com",
    cloudflareAccessClientId: "access-id",
    cloudflareAccessClientSecret: "access-secret",
    appState: "active",
    clientInstanceId: "client-1",
  });

  const failure = await manager.connect().catch((error: unknown) => error);

  expect(failure).toEqual(new Error("authenticated_websocket_create_failed"));
  expect(manager.getSnapshot().lastError).toBe("authenticated_websocket_create_failed");
  expect(JSON.stringify(manager.getSnapshot())).not.toContain("runner-token");
  expect(JSON.stringify(manager.getSnapshot())).not.toContain("access-secret");
  manager.disconnect("manual");
});

test("setConnectionOptions while active reconnects without a transient stopped snapshot", async () => {
  const firstSocket = nextSocket();
  const manager = createManager();
  await connectReady(manager, firstSocket);

  const observedStates: string[] = [];
  manager.subscribeSnapshot(() => {
    observedStates.push(manager.getSnapshot().connectionState);
  });

  const secondSocket = nextSocket();
  manager.setConnectionOptions({ url: "ws://127.0.0.1:9999/runner-ws", token: "runner-token-2" });

  // A config change with an immediate reconnect must never look terminal: turn
  // admission fails hard on an active+stopped snapshot.
  expect(observedStates).not.toContain("stopped");
  expect(firstSocket.closeCalls).toBe(1);
  expect(manager.getSnapshot().connectionState).toBe("connecting");

  secondSocket.open();
  secondSocket.message({ channel: "control", op: "ready", payload: { connectionId: "conn-2" } });
  await Promise.resolve();
  expect(manager.getSnapshot().connectionState).toBe("ready");

  // Explicit disconnects keep their terminal semantics.
  manager.disconnect("manual");
  expect(manager.getSnapshot().connectionState).toBe("stopped");
});

test("a 401 reported only via onerror with an empty close reason is classified as an auth failure", async () => {
  // RN macOSはhandshake拒否のHTTP statusをonerror.messageにしか載せず、
  // onclose.reasonが空になり得る。その組み合わせでも認証失敗として扱い、
  // 無限のreconnectingに落ちないこと。
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = createManager();

  void manager.connect().catch(() => undefined);
  firstSocket.error("Received bad response code from server: 401.");
  firstSocket.closeWithReason("", 1006);

  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(1_000);
  secondSocket.error("Received bad response code from server: 401.");
  secondSocket.closeWithReason("", 1006);

  const thirdSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(2_000);
  thirdSocket.error("Received bad response code from server: 401.");
  thirdSocket.closeWithReason("", 1006);

  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "stopped",
    lastError: "runner_ws_auth_failed: Received bad response code from server: 401.",
  });
});

test("a start-blocked connection surfaces its reason instead of a silent idle", async () => {
  // 実例: Runner URL欄へtokenが貼られるとWS URLが空になり、従来は無言の
  // "runner_ws_not_ready: idle"だけが出て原因が読めなかった。
  const onDiagEvent = jest.fn();
  const manager = new RunnerWebSocketManager({
    url: "",
    token: "runner-token",
    appState: "active",
    clientInstanceId: "client-1",
    onDiagEvent,
  });

  await expect(manager.connect()).rejects.toThrow("runner_ws_url_required");

  expect(manager.getSnapshot().lastError).toBe("runner_ws_url_required");
  expect(onDiagEvent).toHaveBeenCalledWith("runner_ws_start_blocked", expect.objectContaining({
    reason: "runner_ws_url_required",
    hasUrl: false,
  }));
  expect(() => manager.send({ channel: "control", op: "ping" }))
    .toThrow("runner_ws_not_ready: idle (runner_ws_url_required)");
});

test("retryConnect clears an auth block and attempts a fresh connection", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = createManager();

  void manager.connect().catch(() => undefined);
  firstSocket.closeWithReason("Received bad response code from server: 401.");
  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(1_000);
  secondSocket.closeWithReason("Received bad response code from server: 401.");
  const thirdSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(2_000);
  thirdSocket.closeWithReason("Received bad response code from server: 401.");
  expect(manager.getSnapshot().connectionState).toBe("stopped");

  // 同一tokenの「保存して接続」はoptions変更なしのため、この明示的な再試行だけが
  // 認証失敗停止からの復帰経路になる。
  const retrySocket = nextSocket();
  manager.retryConnect();
  expect(mockCreateWebSocketWithOptionalAuth).toHaveBeenCalledTimes(4);
  retrySocket.open();
  retrySocket.message({ channel: "control", op: "ready" });
  await Promise.resolve();
  expect(manager.getSnapshot().connectionState).toBe("ready");
});

test("a socket error from a previous socket does not classify the next empty-reason close", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = createManager();

  void manager.connect().catch(() => undefined);
  firstSocket.error("Received bad response code from server: 401.");
  firstSocket.closeWithReason("", 1006);

  // 次のsocketではlastSocketErrorMessageがリセットされるため、エラーなしの
  // 空reason closeは認証失敗と数えず、連続カウントも0へ戻る。
  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(10_000);
  secondSocket.closeWithReason("", 1006);

  const thirdSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(10_000);
  thirdSocket.error("Received bad response code from server: 401.");
  thirdSocket.closeWithReason("", 1006);
  const fourthSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(10_000);
  fourthSocket.error("Received bad response code from server: 401.");
  fourthSocket.closeWithReason("", 1006);

  expect(manager.getSnapshot().connectionState).toBe("reconnecting");
  manager.disconnect("manual");
});

test("a port number containing 401 is not classified as an auth failure", async () => {
  // エラー文言にはポート番号やアドレスが混入する。"…:8401"の"401"を認証失敗と
  // 誤分類すると、ネットワーク障害で再接続が永久停止してしまう。
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = createManager();

  void manager.connect().catch(() => undefined);
  firstSocket.error("Failed to connect to /192.168.0.10:8401");
  firstSocket.closeWithReason("", 1006);

  const secondSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(1_000);
  secondSocket.error("Failed to connect to /192.168.0.10:8401");
  secondSocket.closeWithReason("", 1006);

  const thirdSocket = nextSocket();
  await jest.advanceTimersByTimeAsync(2_000);
  thirdSocket.error("Failed to connect to /192.168.0.10:8401");
  thirdSocket.closeWithReason("", 1006);

  expect(manager.getSnapshot().connectionState).toBe("reconnecting");
  expect(manager.getSnapshot().lastError).not.toContain("runner_ws_auth_failed");
  manager.disconnect("manual");
});

test("a pre-open auth-looking socket error does not classify a close after a successful open", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const socket = nextSocket();
  const manager = createManager();

  const connecting = manager.connect();
  // openの前に一度authらしきerrorが出ても、handshake成立でリセットされること。
  socket.error("Received bad response code from server: 401.");
  socket.open();
  socket.message({ channel: "control", op: "ready" });
  await connecting;

  socket.closeWithReason("", 1006);

  expect(manager.getSnapshot().connectionState).toBe("reconnecting");
  expect(manager.getSnapshot().lastError).not.toContain("runner_ws_auth_failed");
  manager.disconnect("manual");
});

test("send during a transient auth-failure backoff stays retriable", async () => {
  // 認証ブロック(3連続)発動前のreconnecting中は、上位がリトライできる
  // runner_ws_not_readyを返すこと。auth_failedを返すとturn側が即時打ち切る。
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const firstSocket = nextSocket();
  const manager = createManager();

  void manager.connect().catch(() => undefined);
  firstSocket.closeWithReason("Received bad response code from server: 401.");

  expect(manager.getSnapshot().connectionState).toBe("reconnecting");
  expect(() => manager.send({ channel: "control", op: "ping" }))
    .toThrow("runner_ws_not_ready: reconnecting");
  manager.disconnect("manual");
});

test("a non-auth socket error with an empty close reason keeps the generic reconnect path", async () => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  const socket = nextSocket();
  const manager = createManager();

  void manager.connect().catch(() => undefined);
  socket.error("Connection reset by peer");
  socket.closeWithReason("", 1006);

  expect(manager.getSnapshot().connectionState).toBe("reconnecting");
  expect(manager.getSnapshot().lastError).not.toContain("runner_ws_auth_failed");
  manager.disconnect("manual");
});

test("connection diagnostics carry token fingerprints but never the raw token", async () => {
  const onDiagEvent = jest.fn();
  const socket = nextSocket();
  const manager = new RunnerWebSocketManager({
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
    appState: "active",
    clientInstanceId: "client-1",
    onDiagEvent,
  });

  const connecting = manager.connect().catch(() => undefined);
  expect(onDiagEvent).toHaveBeenCalledWith("runner_ws_connect_attempt", expect.objectContaining({
    generation: 1,
    connectionOptionsGeneration: 0,
    tokenFp: tokenFingerprint("runner-token"),
    tokenLength: "runner-token".length,
    urlOrigin: "ws://127.0.0.1:8788",
    urlPath: "/runner-ws",
    hasCloudflareAccess: false,
  }));

  socket.error("Received bad response code from server: 401.");
  socket.closeWithReason("", 1006);
  await connecting;

  expect(onDiagEvent).toHaveBeenCalledWith("runner_ws_socket_error", expect.objectContaining({
    message: "Received bad response code from server: 401.",
    generation: 1,
  }));
  expect(onDiagEvent).toHaveBeenCalledWith("runner_ws_closed", expect.objectContaining({
    reasonLength: 0,
    closeCode: 1006,
    authClassifiedBy: "socket_error",
    lastSocketError: "Received bad response code from server: 401.",
    tokenFp: tokenFingerprint("runner-token"),
    urlOrigin: "ws://127.0.0.1:8788",
    urlPath: "/runner-ws",
  }));
  expect(JSON.stringify(onDiagEvent.mock.calls)).not.toContain("runner-token");
  manager.disconnect("manual");
});

test("a token option change emits a fingerprinted options_changed diagnostic", () => {
  const onDiagEvent = jest.fn();
  const manager = new RunnerWebSocketManager({
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
    appState: "background",
    clientInstanceId: "client-1",
    onDiagEvent,
  });

  manager.setConnectionOptions({ url: "ws://127.0.0.1:8788/runner-ws", token: "next-token" });

  expect(onDiagEvent).toHaveBeenCalledWith("runner_ws_options_changed", expect.objectContaining({
    tokenChanged: true,
    urlChanged: false,
    connectionOptionsGeneration: 1,
    tokenFp: tokenFingerprint("next-token"),
    tokenLength: "next-token".length,
  }));
  expect(JSON.stringify(onDiagEvent.mock.calls)).not.toContain("next-token");
});

test("active connection close notifies the owner before reconnecting", async () => {
  jest.useFakeTimers();
  const socket = nextSocket();
  const onConnectionProblem = jest.fn();
  const manager = new RunnerWebSocketManager({
    url: "ws://127.0.0.1:8788/runner-ws",
    token: "runner-token",
    appState: "active",
    clientInstanceId: "client-1",
    onConnectionProblem,
  });
  await connectReady(manager, socket);

  socket.closeWithReason("network_lost");

  expect(onConnectionProblem).toHaveBeenCalledTimes(1);
  expect(manager.getSnapshot()).toMatchObject({
    connectionState: "reconnecting",
    reconnectCount: 1,
  });
});


test("app control registers over the real manager handshake before issuing a trusted origin", async () => {
  const manager = createManager();
  const socket = nextSocket();
  const control = new VoiceControl(manager);
  let nativeControlVersion = 1;
  const target = { kind: "session" as const, sessionRef: { backendId: "codex", nativeSessionId: "native-session" }, cwd: "/workspace" };
  const surface: VoiceSurface = {
    id: "surface", panelId: "drawer_session_popup", target: () => target,
    snapshot: () => ({ desired: "stopped", observed: "stopped" }), draft: () => "", busy: () => false, canStart: () => true,
    controlVersion: () => nativeControlVersion, hasPermission: async () => true,
    disarm: async () => {}, start: async () => {}, announce: async () => {}, notice: () => {},
  };
  const unregister = control.register(surface);
  const stop = control.start();
  try {
    expect(control.origin("drawer_session_popup", target)).toBeUndefined();
    await connectReady(manager, socket);
    const register = socket.sent.map((raw) => JSON.parse(raw)).find((message) => message.op === "app.control.register");
    expect(register).toMatchObject({ channel: "control", payload: { version: 1, clientInstanceId: "client-1" } });
    expect(control.origin("drawer_session_popup", target)).toBeUndefined();
    socket.message({ channel: "control", op: "app.control.register.result", requestId: register.requestId,
      payload: { version: 1, connectionGeneration: "registered-generation", epoch: "runner-epoch" } });
    await Promise.resolve();
    expect(socket.sent.map((raw) => JSON.parse(raw)).some((message) => message.op === "app.control.update")).toBe(true);
    expect(control.origin("drawer_session_popup", target)).toMatchObject({ connectionGeneration: "registered-generation", surfaceId: "surface", target });
    nativeControlVersion = 0;
    expect(control.origin("drawer_session_popup", target)).toBeUndefined();
  } finally { unregister(); stop(); manager.disconnect(); }
});

test("logs only safe session-list operation counts after successful socket sends", async () => {
  const onDiagEvent = jest.fn();
  const manager = new RunnerWebSocketManager({ url: "ws://127.0.0.1:8788/runner-ws", token: "private-token", appState: "active", onDiagEvent });
  const socket = nextSocket();
  await connectReady(manager, socket);
  onDiagEvent.mockClear();
  for (const [op, payload] of [
    ["agent.hello", {}], ["sessions.list.batch", { cwds: ["/private-one", "/private-two"] }],
    ["sessions.list", { cwd: "/private-three" }], ["history.read", { nativeSessionId: "private-session" }],
  ] as const) manager.send({ channel: "agent", op, payload });
  expect(onDiagEvent.mock.calls.filter(([event]) => event === "runner_ws_session_list_sent")).toEqual([
    ["runner_ws_session_list_sent", { operation: "agent.hello", targetCount: 0 }],
    ["runner_ws_session_list_sent", { operation: "sessions.list.batch", targetCount: 2 }],
    ["runner_ws_session_list_sent", { operation: "sessions.list", targetCount: 1 }],
  ]);
  expect(JSON.stringify(onDiagEvent.mock.calls)).not.toMatch(/private-/);
  socket.send = () => { throw new Error("send failure"); };
  expect(() => manager.send({ channel: "agent", op: "sessions.list" })).toThrow("send failure");
  expect(onDiagEvent.mock.calls.filter(([event]) => event === "runner_ws_session_list_sent")).toHaveLength(3);
  manager.disconnect("manual");
});

test("control event support follows each connection's ready advertisement", async () => {
  const manager = createManager();
  const first = nextSocket();
  const connect = manager.connect(); first.open();
  const restartFailure = { id: "id", at: "2026-01-01T00:00:00.000Z", stage: "handoff" };
  first.message({ channel: "control", op: "ready", payload: { supportedControlEvents: ["session_children_changed"], restartFailure } });
  await connect;
  first.message({ channel: "control", op: "pong" });
  expect(manager.getSnapshot().restartFailure).toEqual(restartFailure);
  expect(manager.getSnapshot().supportedControlEvents).toEqual(["session_children_changed"]);
  manager.disconnect();
  const second = nextSocket();
  const reconnect = manager.connect(); second.open();
  second.message({ channel: "control", op: "ready" });
  await reconnect;
  expect(manager.getSnapshot().supportedControlEvents).toEqual([]);
  expect(manager.getSnapshot().restartFailure).toBeUndefined();
  manager.disconnect();
});


test("operation byte counters match the decoded socket frames once, including malformed input", async () => {
  resetNetworkUsage();
  const socket = nextSocket(); const manager = createManager();
  await connectReady(manager, socket);
  const request = { channel: "agent" as const, op: "voice.history", payload: { orchestratorId: "main" } };
  manager.send(request);
  const received = { channel: "agent" as const, op: "voice.history.result", payload: { text: "日本語" } };
  socket.message(received);
  socket.onmessage?.({ data: "invalid json" } as MessageEvent);
  const snapshot = getNetworkUsageSnapshot();
  expect(snapshot.runnerWsByOperation["agent/voice.history"].sentBytes).toBe(utf8ByteLength(JSON.stringify(request)));
  expect(snapshot.runnerWsByOperation["agent/voice.history.result"].receivedBytes).toBe(utf8ByteLength(JSON.stringify(received)));
  expect(snapshot.runnerWsByOperation.other.receivedBytes).toBe(12);
  expect(Object.values(snapshot.runnerWsByOperation).reduce((n, value) => n + value.receivedBytes, 0)).toBe(snapshot.runnerWs.receivedBytes);
  manager.disconnect();
});
test("private browser frames cross JSON parsing and subscription before their rendered acknowledgement", async () => {
  const socket = nextSocket(), manager = createManager(); await connectReady(manager, socket);
  const received = jest.fn(); manager.subscribe({ channel: "control", op: "browser.control.frame" }, received);
  const payload = { requestId: "private-card", frameId: 1, data: "aW1hZ2U=", width: 540, height: 760 };
  socket.message({ channel: "control", op: "browser.control.frame", payload });
  expect(received).toHaveBeenCalledWith({ channel: "control", op: "browser.control.frame", payload });
  manager.send({ channel: "control", op: "browser.control.command", payload: { requestId: payload.requestId, action: "ack", frameId: payload.frameId } });
  expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({ op: "browser.control.command", payload: { requestId: "private-card", action: "ack", frameId: 1 } });
  expect(JSON.stringify(manager.getSnapshot())).not.toContain("aW1hZ2U="); manager.disconnect();
});

test("response consumers run once before await and callback errors reject only their request", async () => {
  const socket = nextSocket(), manager = createManager();
  await connectReady(manager, socket);
  const delivered = jest.fn(); manager.subscribe({ channel: "agent" }, delivered);
  const consume = jest.fn(() => { throw new Error("invalid application response"); });
  const pending = manager.request({ channel: "agent", op: "sessions.list" }, { onResponse: consume });
  const rejection = expect(pending).rejects.toThrow("invalid application response");
  const outbound = JSON.parse(socket.sent.at(-1)!);
  const response: RunnerWsMessage = { channel: "agent", op: "sessions.list.result", requestId: outbound.requestId, payload: {} };
  socket.message(response); socket.message(response);
  expect(consume).toHaveBeenCalledTimes(1);
  expect(delivered).toHaveBeenCalledTimes(2);
  expect(manager.getSnapshot().pendingRequestCount).toBe(0);
  await rejection;
  manager.disconnect();
});

test("aborted and timed-out requests never invoke response consumers for late replies", async () => {
  jest.useFakeTimers();
  const socket = nextSocket(), manager = createManager();
  await connectReady(manager, socket);
  const consume = jest.fn(), controller = new AbortController();
  const aborted = manager.request({ channel: "agent", op: "sessions.list" }, { signal: controller.signal, onResponse: consume });
  const abortedCheck = expect(aborted).rejects.toThrow("runner_ws_request_aborted");
  const first = JSON.parse(socket.sent.at(-1)!);
  controller.abort();
  socket.message({ channel: "agent", op: "sessions.list.result", requestId: first.requestId });
  await abortedCheck;
  const timed = manager.request({ channel: "agent", op: "sessions.list" }, { timeoutMs: 10, onResponse: consume });
  const timedCheck = expect(timed).rejects.toThrow("runner_ws_request_timeout");
  const second = JSON.parse(socket.sent.at(-1)!);
  jest.advanceTimersByTime(11);
  socket.message({ channel: "agent", op: "sessions.list.result", requestId: second.requestId });
  await timedCheck;
  expect(consume).not.toHaveBeenCalled();
  expect(manager.getSnapshot().pendingRequestCount).toBe(0);
  manager.disconnect();
});

test("a notification preceding the mutation response does not discard the valid mutation", async () => {
  const socket = nextSocket(), manager = createManager();
  await connectReady(manager, socket);
  const observed = jest.fn(); subscribeVoiceOrchestrators(manager, observed);
  socket.message({ channel: "agent", op: "voice.unread.changed", payload: { etag: "old", selectedId: "main",
    orchestrators: [{ id: "main", name: "Main", icon: "old", unreadCount: 1, learningUnreadCount: 0 }] } });
  const mutation = mutateVoiceOrchestrators(manager, "update", { orchestratorId: "main" });
  const outbound = JSON.parse(socket.sent.at(-1)!);
  socket.message({ channel: "agent", op: "voice.unread.changed", payload: { etag: "old", notModified: true,
    unreadCounts: [{ id: "main", unreadCount: 9, learningUnreadCount: 0 }] } });
  socket.message({ channel: "agent", op: "voice.orchestrators.update.result", requestId: outbound.requestId,
    payload: { etag: "edited", selectedId: "main", orchestrators: [{ id: "main", name: "Edited", icon: "edited", unreadCount: 9, learningUnreadCount: 0 }] } });
  await mutation;
  expect(observed.mock.calls.at(-1)).toEqual([expect.objectContaining({ orchestrators: [expect.objectContaining({ icon: "edited", unreadCount: 9 })] }), true]);
  manager.disconnect();
});

test.each(["metadata", "counts"])("mutation response then %s notification cannot roll shared state back in an await continuation", async (kind) => {
  const socket = nextSocket(), manager = createManager();
  await connectReady(manager, socket);
  const list = (etag: string, icon: string, unreadCount: number) => ({ etag, selectedId: "other", orchestrators: [
    { id: "other", name: "Other", icon, unreadCount, learningUnreadCount: 0 },
  ] });
  const observed: Array<[string, number, boolean]> = [];
  subscribeVoiceOrchestrators(manager, (value, fromMutation) => observed.push([
    value.orchestrators[0].icon, value.orchestrators[0].unreadCount || 0, fromMutation,
  ]));
  const changing = mutateVoiceOrchestrators(manager, "select", { orchestratorId: "other" });
  const outbound = JSON.parse(socket.sent.at(-1)!);
  socket.message({ channel: "agent", op: "voice.orchestrators.select.result", requestId: outbound.requestId, payload: list("A", "mutation-icon", 1) });
  expect(observed).toEqual([["mutation-icon", 1, true]]);
  socket.message({ channel: "agent", op: "voice.unread.changed", payload: kind === "metadata"
    ? list("B", "newer-icon", 2)
    : { etag: "A", notModified: true, unreadCounts: [{ id: "other", unreadCount: 2, learningUnreadCount: 0 }] } });
  await changing;
  expect(observed).toEqual([["mutation-icon", 1, true], [kind === "metadata" ? "newer-icon" : "mutation-icon", 2, false]]);
  const mounted = jest.fn(); subscribeVoiceOrchestrators(manager, mounted);
  expect(mounted.mock.calls[0][0].orchestrators[0]).toMatchObject({ icon: kind === "metadata" ? "newer-icon" : "mutation-icon", unreadCount: 2 });
  manager.disconnect();
});

test.each(["url", "credentials"])("a source %s change between response delivery and await never applies the old mutation to the new source", async (kind) => {
  const first = nextSocket(), manager = createManager();
  await connectReady(manager, first);
  const mutation = mutateVoiceOrchestrators(manager, "update", { orchestratorId: "main", name: "Edited" });
  const retiredMutation = expect(mutation).rejects.toThrow();
  const outbound = JSON.parse(first.sent.at(-1)!);
  const second = nextSocket();
  let freshRead!: ReturnType<typeof getVoiceOrchestrators>;
  let switched!: () => void;
  const afterSwitch = new Promise<void>((resolve) => { switched = resolve; });
  queueMicrotask(() => {
    manager.setConnectionOptions({ url: kind === "url" ? "ws://different/runner-ws" : manager.getSnapshot().url, token: "different-token" });
    second.open(); second.message({ channel: "control", op: "ready" });
    freshRead = getVoiceOrchestrators(manager);
    switched();
  });
  first.message({ channel: "agent", op: "voice.orchestrators.update.result", requestId: outbound.requestId,
    payload: { etag: "old", selectedId: "main", orchestrators: [{ id: "main", name: "Edited", icon: "old-mutation" }] } });
  await afterSwitch;
  for (let i = 0; i < 100 && second.sent.length === 0; i++) await Promise.resolve();
  const freshRequest = JSON.parse(second.sent.at(-1)!);
  second.message({ channel: "agent", op: "voice.orchestrators.list.result", requestId: freshRequest.requestId,
    payload: { etag: "new", selectedId: "main", orchestrators: [{ id: "main", name: "Fresh", icon: "fresh-source" }] } });
  await retiredMutation;
  expect((await freshRead).orchestrators[0].icon).toBe("fresh-source");
  const mounted = jest.fn(); subscribeVoiceOrchestrators(manager, mounted);
  expect(mounted.mock.calls[0][0].orchestrators[0].icon).toBe("fresh-source");
  manager.disconnect();
});


test("configured Runner route switches change transport generation without changing authenticated scope", () => {
  const options = { url: "ws://local:8788/runner-ws", token: "secret", localRunnerUrl: "http://local:8788", cloudflareRunnerUrl: "https://remote.example", bootstrapReady: false };
  const manager = new RunnerWebSocketManager({ ...options, appState: "background" });
  const scope = manager.getSnapshot().connectionScopeGeneration;
  manager.setConnectionOptions({ ...options, url: "wss://remote.example/runner-ws" });
  expect(manager.getSnapshot().connectionOptionsGeneration).toBe(1);
  expect(manager.getSnapshot().connectionScopeGeneration).toBe(scope);
  manager.setConnectionOptions(options);
  expect(manager.getSnapshot().connectionOptionsGeneration).toBe(2);
  expect(manager.getSnapshot().connectionScopeGeneration).toBe(scope);
  expect(JSON.stringify(manager.getSnapshot())).not.toContain("secret");
  manager.disconnect();
});

test.each([
  { token: "new-token" }, { url: "wss://other.example/runner-ws" }, { localRunnerUrl: "http://different-local:8788" },
  { cloudflareRunnerUrl: "https://different-cloud.example" }, { cloudflareAccessClientId: "new-id" },
  { cloudflareAccessClientSecret: "new-secret" }, { bootstrapReady: true },
])("a real Runner/auth/configuration change invalidates scope: %j", (changed) => {
  const options = { url: "ws://local:8788/runner-ws", token: "secret", localRunnerUrl: "http://local:8788", cloudflareRunnerUrl: "https://remote.example", bootstrapReady: false };
  const manager = new RunnerWebSocketManager({ ...options, appState: "background" });
  const scope = manager.getSnapshot().connectionScopeGeneration!;
  manager.setConnectionOptions({ ...options, ...changed });
  expect(manager.getSnapshot().connectionScopeGeneration).toBe(scope + 1);
  manager.disconnect();
});
