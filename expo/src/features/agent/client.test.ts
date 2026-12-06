import { getAgentBackendStatuses, readAgentHistory, getAgentSessionChildCounts, subscribeSessionChildrenChanges, listAgentSessions, listAgentSessionsBatch, startAgentSessionObserverWithRawFallback, startAgentTurnWithRawFallback } from "./client";
import type { RunnerWebSocketManager } from "../runnerWs/RunnerWebSocketManager";

test("child listing sends backend-qualified parents without changing an ordinary listing", async () => {
  const request = jest.fn(async (message: { op: string; payload?: Record<string, unknown> }) => message.op === "agent.hello"
    ? { channel: "agent", op: "agent.ready", payload: {
      protocolVersion: 2,
      backends: [
        { backendId: "codex", readiness: { ready: true } },
        { backendId: "claude", readiness: { ready: true } },
      ],
    } }
    : { channel: "agent", op: "sessions.list.result", payload: { sessions: [] } });
  const manager = { request } as unknown as RunnerWebSocketManager;

  await listAgentSessions(manager, { backendId: "all", cwd: "/workspace", parentSessionIds: ["parent"] });
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
    op: "sessions.list",
    payload: expect.objectContaining({ parentSessionRefs: [
      { backendId: "codex", nativeSessionId: "parent" },
      { backendId: "claude", nativeSessionId: "parent" },
    ] }),
  }), expect.anything());
  expect(request.mock.calls[1][0].payload).not.toHaveProperty("parentSessionIds");

  await listAgentSessions(manager, { backendId: "all", cwd: "/workspace" });
  expect(request.mock.calls[3][0].payload).not.toHaveProperty("parentSessionRefs");
});

test("list byte observer receives only a successful sessions.list response", async () => {
  let fail = true;
  const request = jest.fn(async (message: { op: string }, options?: { onResponseBytes?: (bytes: number) => void }) => {
    if (message.op === "agent.hello") return { channel: "agent", op: "agent.ready", payload: {
      protocolVersion: 2, backends: [{ backendId: "codex", readiness: { ready: true } }],
    } };
    options?.onResponseBytes?.(321);
    return fail ? { op: "error", payload: { message: "list failed" } }
      : { op: "sessions.list.result", payload: { sessions: [] } };
  });
  const manager = { request } as unknown as RunnerWebSocketManager;
  const onResponseBytes = jest.fn();
  await expect(listAgentSessions(manager, { backendId: "all", cwd: "/workspace" }, onResponseBytes)).rejects.toThrow("list failed");
  expect(onResponseBytes).not.toHaveBeenCalled();
  fail = false;
  await listAgentSessions(manager, { backendId: "all", cwd: "/workspace" }, onResponseBytes);
  expect(onResponseBytes).toHaveBeenCalledTimes(1);
  expect(onResponseBytes).toHaveBeenCalledWith(321);
  onResponseBytes.mockImplementationOnce(() => { throw new Error("diagnostic failed"); });
  await expect(listAgentSessions(manager, { backendId: "all", cwd: "/workspace" }, onResponseBytes)).resolves.toEqual({ sessions: [] });
});

test("a protocol-v1 Runner falls back to the raw Codex transport", async () => {
  const request = jest.fn(async () => ({
    channel: "agent",
    op: "agent.ready",
    payload: {
      protocolVersion: 1,
      backends: [{ backendId: "codex", readiness: { ready: true } }],
    },
  }));
  const manager = { request } as unknown as RunnerWebSocketManager;
  const rawResult = { threadId: "raw-thread", turnId: "raw-turn", reply: "raw", contextUsage: null };
  const rawStart = jest.fn(() => ({ promise: Promise.resolve(rawResult), interrupt: async () => {} }));

  const session = startAgentTurnWithRawFallback({
    backendId: "codex",
    preferNeutralAgent: true,
    rawFallbackBackendId: "codex",
    runnerWebSocketManager: manager,
    wsUrl: "ws://runner.test",
    traceId: "trace-old-runner",
    inputText: "hello",
    cwd: "/workspace",
    onApprovalRequest: async () => "decline" as const,
  }, rawStart);

  await expect(session.promise).resolves.toEqual(rawResult);
  expect(rawStart).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
});

test.each(["input", "draft", "text"] as const)("an unavailable media-capable backend permits raw fallback only for plain text (%s)", async (kind) => {
  const request = jest.fn(async () => ({ channel: "agent", op: "agent.ready", payload: {
    protocolVersion: 2, backends: [{ backendId: "codex", readiness: { ready: false, reason: "backend restarting" },
      capabilities: { mediaReferences: { version: 1, input: true } } }],
  } }));
  const manager = { request } as unknown as RunnerWebSocketManager;
  const rawResult = { threadId: "raw-thread", turnId: "raw-turn", reply: "raw", contextUsage: null };
  const rawStart = jest.fn(() => ({ promise: Promise.resolve(rawResult), interrupt: async () => {} }));
  const session = startAgentTurnWithRawFallback({ backendId: "codex", preferNeutralAgent: true,
    rawFallbackBackendId: "codex", runnerWebSocketManager: manager, wsUrl: "ws://runner.test",
    traceId: "unavailable-media-backend", inputText: "caption", cwd: "/workspace",
    onApprovalRequest: async () => "decline" as const,
    ...(kind === "input" ? { input: { blocks: [{ type: "image" as const, mediaId: "image1" }] } } : {}),
    ...(kind === "draft" ? { draft: { scopeId: "session", draftId: "draft", revision: 1 } } : {}),
  }, rawStart);
  if (kind === "text") {
    await expect(session.promise).resolves.toEqual(rawResult);
    expect(rawStart).toHaveBeenCalledTimes(1);
  } else {
    await expect(session.promise).rejects.toThrow("backend restarting");
    expect(rawStart).not.toHaveBeenCalled();
  }
  expect(request).toHaveBeenCalledTimes(1);
});

test("a durable completed operation result settles without waiting for replay events", async () => {
  const request = jest.fn()
    .mockResolvedValueOnce({
      channel: "agent",
      op: "agent.ready",
      payload: {
        protocolVersion: 2,
        backends: [{
          backendId: "codex",
          readiness: { ready: true },
          capabilities: { action: { policyProfiles: [] }, model: {}, workspace: { admission: false } },
        }],
      },
    })
    .mockResolvedValueOnce({
      channel: "agent",
      op: "turn.result",
      streamId: "run-1",
      payload: {
        runId: "run-1",
        outcome: "completed",
        sessionRef: { backendId: "codex", nativeSessionId: "session-1" },
      },
    })
    .mockResolvedValueOnce({
      channel: "agent", op: "agent.ready",
      payload: {
        protocolVersion: 2,
        backends: [{ backendId: "codex", readiness: { ready: true } }],
      },
    })
    .mockResolvedValueOnce({
      channel: "agent", op: "history.read.result",
      payload: {
        items: [{ role: "assistant", content: [{ type: "text", text: "recovered" }] }],
      },
    });
  const manager = {
    request,
    subscribe: () => () => {},
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const rawStart = jest.fn();

  const session = startAgentTurnWithRawFallback({
    backendId: "codex",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    wsUrl: "ws://runner.test",
    traceId: "trace-1",
    inputText: "hello",
    cwd: "/workspace",
    onApprovalRequest: async () => "decline" as const,
  }, rawStart);

  await expect(session.promise).resolves.toEqual({
    threadId: "session-1",
    turnId: "",
    reply: "recovered",
    contextUsage: null,
  });
  expect(rawStart).not.toHaveBeenCalled();
});

test("an out-of-order client event interrupts the server run best-effort", async () => {
  let eventHandler: ((message: unknown) => void) | null = null;
  const onTurnAccepted = jest.fn();
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "turn.start") {
      return { channel: "agent", op: "turn.accepted", streamId: "run-1", payload: { runId: "run-1", queued: true } };
    }
    if (message.op === "turn.interrupt") {
      return { channel: "agent", op: "turn.interrupted", payload: {} };
    }
    return {
      channel: "agent",
      op: "agent.ready",
      payload: {
        protocolVersion: 2,
        backends: [{
          backendId: "codex",
          readiness: { ready: true },
          capabilities: { action: { policyProfiles: [] }, model: {}, workspace: { admission: false } },
        }],
      },
    };
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: unknown) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;

  const session = startAgentTurnWithRawFallback({
    backendId: "codex",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    wsUrl: "ws://runner.test",
    traceId: "trace-1",
    inputText: "hello",
    cwd: "/workspace",
    onApprovalRequest: async () => "decline" as const,
    onTurnAccepted,
  }, jest.fn());

  for (let i = 0; i < 20 && request.mock.calls.length < 2; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(onTurnAccepted).toHaveBeenCalledWith({ runId: "run-1", queued: true });
  eventHandler!({
    payload: {
      runId: "run-1", protocolVersion: 2, type: "content.delta", sequence: 2,
      payload: { itemId: "assistant-1", delta: "newer" },
    },
  });
  eventHandler!({ payload: { runId: "run-1", protocolVersion: 2, type: "turn.completed", sequence: 1, payload: {} } });
  await expect(session.promise).rejects.toThrow(/not increasing/);
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ op: "turn.interrupt", streamId: "run-1" }));
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function createLiveTurn(options: {
  appControlOrigin?: import("../appControl/voiceControl").AppControlOrigin;
  onApprovalRequest: (request: any) => Promise<any>;
  onApprovalRequestResolved?: (request: any) => void;
  onUserInputRequest?: import("../codex/client/types").CodexAppServerTurnOptions["onUserInputRequest"];
  onUserInputRequestResolved?: import("../codex/client/types").CodexAppServerTurnOptions["onUserInputRequestResolved"];
  onEvent?: (method: string, params: unknown) => void;
  onAgentMessageCompleted?: (text: string, params?: unknown) => void;
  onThreadIdResolved?: (threadId: string) => void;
  actionResponse?: { channel: string; op: string; payload?: Record<string, unknown> } | Promise<{
    channel: string; op: string; payload?: Record<string, unknown>;
  }>;
  resumeActions?: Record<string, unknown>[];
  resumeReplayTruncated?: boolean;
}) {
  let eventHandler: ((message: any) => void) | null = null;
  let snapshotHandler: (() => void) | null = null;
  let generation = 1;
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "turn.start") {
      return { channel: "agent", op: "turn.accepted", streamId: "run-1", payload: { runId: "run-1" } };
    }
    if (message.op === "action.respond") {
      return options.actionResponse || { channel: "agent", op: "action.respond.result", payload: {} };
    }
    if (message.op === "events.resume") {
      return {
        channel: "agent", op: "events.resumed", streamId: "run-1",
        payload: {
          runId: "run-1",
          activeActions: options.resumeActions || [],
          ...(options.resumeReplayTruncated
            ? { replayTruncated: true, replayFromSequence: 7 }
            : {}),
        },
      };
    }
    if (message.op === "turn.interrupt") {
      return { channel: "agent", op: "turn.interrupted", payload: {} };
    }
    if (message.op === "events.detach") {
      return { channel: "agent", op: "events.detached", payload: { detached: true } };
    }
    return {
      channel: "agent",
      op: "agent.ready",
      payload: {
        protocolVersion: 2,
        backends: [{
          backendId: "codex",
          readiness: { ready: true },
          capabilities: { action: { policyProfiles: [] }, model: {}, workspace: { admission: false } },
        }],
      },
    };
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: any) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: (handler: () => void) => {
      snapshotHandler = handler;
      return () => {};
    },
    getSnapshot: () => ({ generation, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const session = startAgentTurnWithRawFallback({
    backendId: "codex",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    wsUrl: "ws://runner.test",
    traceId: "trace-live",
    appControlOrigin: options.appControlOrigin,
    inputText: "hello",
    cwd: "/workspace",
    onApprovalRequest: options.onApprovalRequest,
    onApprovalRequestResolved: options.onApprovalRequestResolved,
    onUserInputRequest: options.onUserInputRequest,
    onUserInputRequestResolved: options.onUserInputRequestResolved,
    onEvent: options.onEvent,
    onAgentMessageCompleted: options.onAgentMessageCompleted,
    onThreadIdResolved: options.onThreadIdResolved,
  }, jest.fn());
  for (let index = 0; index < 20 && request.mock.calls.every(([message]) => message.op !== "turn.start"); index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  let sequence = 0;
  return {
    request,
    session,
    emit(type: string, payload: Record<string, unknown> = {}, eventOptions?: {
      sequence?: number;
      sessionRef?: { backendId: string; nativeSessionId: string };
    }) {
      sequence = eventOptions?.sequence ?? sequence + 1;
      eventHandler!({
        payload: {
          runId: "run-1",
          protocolVersion: 2,
          type,
          sequence,
          ...(eventOptions?.sessionRef ? { sessionRef: eventOptions.sessionRef } : {}),
          payload,
        },
      });
    },
    reconnect() {
      generation += 1;
      snapshotHandler!();
    },
  };
}

test("async questions retain structured choices in both events and completed message callbacks", async () => {
  const onEvent = jest.fn(), completed = jest.fn(), ask = jest.fn();
  const questions = [{ title: "Which?", options: ["A", "B"] }];
  const turn = await createLiveTurn({ onApprovalRequest: jest.fn(), onEvent,
    onAgentMessageCompleted: completed, onUserInputRequest: ask });
  turn.emit("item.started", { itemId: "async-question", itemType: "assistant" });
  turn.emit("item.completed", { itemId: "async-question", itemType: "assistant", questions,
    content: [{ type: "text", text: "Which?" }] });
  turn.emit("turn.completed");
  await turn.session.promise;
  expect(onEvent).toHaveBeenCalledWith("item/completed", expect.objectContaining({ item: expect.objectContaining({ questions }) }));
  expect(completed).toHaveBeenCalledWith("Which?", expect.objectContaining({ item: expect.objectContaining({ id: "async-question", questions }) }));
  expect(ask).not.toHaveBeenCalled();
  expect(turn.request.mock.calls.some(([message]) => message.op === "action.respond")).toBe(false);
});

test("question answers use action.respond without entering approval or tool claims", async () => {
  const onApprovalRequest = jest.fn(async () => "decline");
  const result = { answers: { q1: { answers: ["B"] } } };
  const ask = jest.fn(async () => result);
  const resolved = jest.fn();
  const turn = await createLiveTurn({ onApprovalRequest, onUserInputRequest: ask, onUserInputRequestResolved: resolved });
  const startedAtMs = Date.now() - 10_000;
  turn.emit("action.requested", { requestId: "question-1", kind: "user_input", startedAtMs,
    input: { params: { threadId: "thread-1", questions: [{ id: "q1", question: "Which?" }] } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ startedAtMs, threadId: "thread-1" }));
  expect(onApprovalRequest).not.toHaveBeenCalled();
  expect(turn.request).toHaveBeenCalledWith(expect.objectContaining({ op: "action.respond",
    payload: expect.objectContaining({ requestId: "question-1", decision: "result", result }) }));
  expect(turn.request.mock.calls.some(([message]) => message.op === "action.claim")).toBe(false);
  expect(resolved).toHaveBeenCalledTimes(1);
  turn.emit("action.resolved", { requestId: "question-1" });
  turn.emit("turn.completed");
  await turn.session.promise;
  expect(resolved).toHaveBeenCalledTimes(1);
});

test("server expiry closes a question while the event pump continues and ignores a late answer", async () => {
  const answer = deferred<import("../codex/userInput").UserInputResponse | null>();
  const resolved = jest.fn();
  const turn = await createLiveTurn({ onApprovalRequest: jest.fn(), onUserInputRequest: () => answer.promise,
    onUserInputRequestResolved: resolved });
  turn.emit("action.requested", { requestId: "question-1", kind: "user_input", startedAtMs: Date.now(),
    input: { params: { questions: [{ id: "q1" }] } } });
  turn.emit("content.delta", { delta: "continues" });
  turn.emit("action.resolved", { requestId: "question-1", outcome: "expired" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(resolved).toHaveBeenCalledTimes(1);
  answer.resolve({ answers: { q1: { answers: ["A"] } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(turn.request.mock.calls.some(([message]) => message.op === "action.respond")).toBe(false);
  turn.emit("turn.completed");
  await expect(turn.session.promise).resolves.toMatchObject({ reply: "continues" });
});

test("ignored questions send no response and expired resumed questions do not reopen", async () => {
  const ask = jest.fn(async () => null);
  const turn = await createLiveTurn({ onApprovalRequest: jest.fn(), onUserInputRequest: ask,
    resumeActions: [{ requestId: "expired-question", kind: "user_input", startedAtMs: Date.now() - 61_000,
      input: { params: { questions: [] } } }] });
  turn.emit("action.requested", { requestId: "question-other-chat", kind: "user_input", startedAtMs: Date.now(),
    input: { params: { threadId: "other-thread", questions: [] } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  turn.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ask).toHaveBeenCalledTimes(1);
  expect(turn.request.mock.calls.some(([message]) => message.op === "action.respond")).toBe(false);
  turn.emit("turn.completed");
  await turn.session.promise;
});

test("resume keeps the question's original timestamp", async () => {
  const startedAtMs = Date.now() - 30_000;
  const ask = jest.fn(async () => null);
  const turn = await createLiveTurn({ onApprovalRequest: jest.fn(), onUserInputRequest: ask,
    resumeActions: [{ requestId: "resumed-question", kind: "user_input", startedAtMs,
      input: { params: { threadId: "thread-1", questions: [] } } }] });
  turn.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ startedAtMs }));
  turn.emit("turn.completed");
  await turn.session.promise;
});

test("reconnect closes a question that was resolved while disconnected", async () => {
  const answer = deferred<import("../codex/userInput").UserInputResponse | null>();
  const resolved = jest.fn();
  const turn = await createLiveTurn({ onApprovalRequest: jest.fn(), onUserInputRequest: () => answer.promise,
    onUserInputRequestResolved: resolved, resumeActions: [] });
  turn.emit("action.requested", { requestId: "question-1", kind: "user_input", startedAtMs: Date.now(),
    input: { params: { questions: [] } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  turn.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(resolved).toHaveBeenCalledTimes(1);
  answer.resolve({ answers: {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(turn.request.mock.calls.some(([message]) => message.op === "action.respond")).toBe(false);
  turn.emit("turn.completed");
  await turn.session.promise;
});

test("a direct neutral turn maps tool lifecycle to one raw-compatible command item", async () => {
  const onEvent = jest.fn();
  const turn = await createLiveTurn({
    onApprovalRequest: async () => "decline",
    onEvent,
  });

  turn.emit("tool.started", {
    toolCallId: "call-1",
    name: "exec_command",
    inputSummary: "find . -type f",
  });
  turn.emit("tool.completed", {
    toolCallId: "call-1",
    inputSummary: "find . -type f",
    status: "completed",
    exitCode: 0,
  });
  turn.emit("turn.completed");
  await turn.session.promise;

  expect(onEvent).toHaveBeenNthCalledWith(1, "item/started", {
    item: {
      id: "call-1",
      type: "commandExecution",
      command: "find . -type f",
      status: "inProgress",
    },
  });
  expect(onEvent).toHaveBeenNthCalledWith(2, "item/completed", {
    item: {
      id: "call-1",
      type: "commandExecution",
      command: "find . -type f",
      status: "completed",
      exitCode: 0,
    },
  });
  expect(onEvent).toHaveBeenNthCalledWith(3, "turn/completed", {});
});

test("neutral turn keeps cumulative output separate from latest context usage", async () => {
  const turn = await createLiveTurn({ onApprovalRequest: async () => "decline" });
  turn.emit("usage.updated", {
    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, contextWindowTokens: 272000 },
    outputTokens: 10,
  });
  turn.emit("usage.updated", {
    usage: { inputTokens: 150, outputTokens: 14, totalTokens: 164, contextWindowTokens: 272000 },
    outputTokens: 24,
  });
  turn.emit("turn.completed");
  await expect(turn.session.promise).resolves.toMatchObject({
    outputTokens: 24,
    contextUsage: expect.objectContaining({ totalTokens: 164, contextWindowTokens: 272000 }),
  });
});

test("neutral turn preserves a measured zero output", async () => {
  const turn = await createLiveTurn({ onApprovalRequest: async () => "decline" });
  turn.emit("usage.updated", { outputTokens: 0 });
  turn.emit("turn.completed");
  await expect(turn.session.promise).resolves.toMatchObject({ outputTokens: 0 });
});

test.each([
  { action: "approve_for_session" as const, decisions: ["allow", "allow_for_session", "deny"], expected: "allow_for_session" },
  { action: "approve_for_session" as const, decisions: ["allow", "deny"], expected: "allow" },
  { action: "approve_once" as const, decisions: ["allow", "allow_for_session", "deny"], expected: "allow" },
  { action: "decline" as const, decisions: ["allow", "allow_for_session", "deny"], expected: "deny" },
])("neutral approval maps $action to $expected for advertised decisions", async ({ action, decisions, expected }) => {
  const turn = await createLiveTurn({ onApprovalRequest: async () => action });
  turn.emit("action.requested", { requestId: "approval-1", kind: "approval", decisions });
  for (let index = 0; index < 20 && turn.request.mock.calls.every(([message]) => message.op !== "action.respond"); index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(turn.request.mock.calls.find(([message]) => message.op === "action.respond")?.[0])
    .toEqual(expect.objectContaining({ payload: expect.objectContaining({ decision: expected }) }));
  turn.emit("turn.completed");
  await turn.session.promise;
});

test("server action resolution closes a pending approval without blocking terminal events", async () => {
  const approval = deferred<"decline">();
  const resolved = jest.fn();
  const turn = await createLiveTurn({
    onApprovalRequest: () => approval.promise,
    onApprovalRequestResolved: resolved,
  });
  turn.emit("action.requested", { requestId: "approval-1", kind: "approval", decisions: ["allow", "deny"] });
  turn.emit("action.resolved", { requestId: "approval-1", outcome: "answered", decision: "allow" });
  turn.emit("turn.completed");
  await turn.session.promise;
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(turn.request.mock.calls.some(([message]) => message.op === "action.respond")).toBe(false);
  approval.resolve("decline");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(turn.request.mock.calls.some(([message]) => message.op === "action.respond")).toBe(false);
});

test("a local approval response and its server resolution close the UI once", async () => {
  const resolved = jest.fn();
  const turn = await createLiveTurn({
    onApprovalRequest: async () => "approve_once",
    onApprovalRequestResolved: resolved,
  });
  turn.emit("action.requested", { requestId: "approval-local", kind: "approval", decisions: ["allow", "deny"] });
  for (let index = 0; index < 20 && resolved.mock.calls.length === 0; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(resolved).toHaveBeenCalledTimes(1);
  turn.emit("action.resolved", { requestId: "approval-local", outcome: "answered", decision: "allow" });
  turn.emit("turn.completed");
  await turn.session.promise;
  expect(resolved).toHaveBeenCalledTimes(1);
});

test("action_expired closes the approval without interrupting the turn", async () => {
  const resolved = jest.fn();
  const turn = await createLiveTurn({
    onApprovalRequest: async () => "decline",
    onApprovalRequestResolved: resolved,
    actionResponse: { channel: "agent", op: "error", payload: { code: "action_expired", message: "expired" } },
  });
  turn.emit("action.requested", { requestId: "approval-expired", kind: "approval", decisions: ["allow", "deny"] });
  for (let index = 0; index < 20 && resolved.mock.calls.length === 0; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(turn.request.mock.calls.some(([message]) => message.op === "turn.interrupt")).toBe(false);
  turn.emit("turn.completed");
  await turn.session.promise;
});

test("server resolution racing an in-flight UI response does not interrupt the turn", async () => {
  const response = deferred<{ channel: string; op: string; payload: Record<string, unknown> }>();
  const resolved = jest.fn();
  const turn = await createLiveTurn({
    onApprovalRequest: async () => "approve_once",
    onApprovalRequestResolved: resolved,
    actionResponse: response.promise,
  });
  turn.emit("action.requested", { requestId: "approval-race", kind: "approval", decisions: ["allow", "deny"] });
  await new Promise((resolve) => setTimeout(resolve, 0));
  turn.emit("action.resolved", { requestId: "approval-race", outcome: "answered", decision: "deny" });
  response.resolve({ channel: "agent", op: "error", payload: { code: "action_expired" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(turn.request.mock.calls.some(([message]) => message.op === "turn.interrupt")).toBe(false);
  turn.emit("turn.completed");
  await turn.session.promise;
});

test("terminal events close resumed active approvals", async () => {
  const approval = deferred<"decline">();
  const resolved = jest.fn();
  const turn = await createLiveTurn({
    onApprovalRequest: () => approval.promise,
    onApprovalRequestResolved: resolved,
    resumeActions: [{ requestId: "approval-resumed", kind: "approval", decisions: ["allow", "deny"] }],
  });
  turn.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  turn.emit("turn.completed");
  await turn.session.promise;
  expect(resolved).toHaveBeenCalledTimes(1);
  approval.resolve("decline");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(turn.request.mock.calls.some(([message]) => message.op === "action.respond")).toBe(false);
});

test("an initial replay gap continues from retained events without interrupting the run", async () => {
  let eventHandler: ((message: any) => void) | null = null;
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "turn.start") {
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "content.delta",
          runId: "run-1",
          sequence: 10,
          payload: { itemId: "item-1", delta: "partial" },
        },
      });
      return {
        channel: "agent",
        op: "turn.accepted",
        streamId: "run-1",
        payload: { runId: "run-1", replayTruncated: true, replayFromSequence: 10, activeActions: [] },
      };
    }
    if (message.op === "events.detach") {
      return { channel: "agent", op: "events.detached", payload: { detached: true } };
    }
    if (message.op === "turn.interrupt") {
      return { channel: "agent", op: "turn.interrupt.accepted", payload: { status: "cancelling" } };
    }
    return {
      channel: "agent",
      op: "agent.ready",
      payload: {
        protocolVersion: 2,
        backends: [{
          backendId: "codex",
          readiness: { ready: true },
          capabilities: { action: { policyProfiles: [] }, model: {}, workspace: { admission: false } },
        }],
      },
    };
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: any) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const onDelta = jest.fn();

  const session = startAgentTurnWithRawFallback({
    backendId: "codex",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    wsUrl: "ws://runner.test",
    traceId: "trace-gap",
    inputText: "hello",
    cwd: "/workspace",
    onApprovalRequest: async () => "decline" as const,
    onDelta,
  }, jest.fn());

  for (let i = 0; i < 20 && onDelta.mock.calls.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  (eventHandler as ((message: any) => void) | null)?.({
    channel: "agent",
    op: "event",
    payload: {
      protocolVersion: 2,
      type: "turn.completed",
      runId: "run-1",
      sequence: 11,
      payload: {},
    },
  });

  await expect(session.promise).resolves.toEqual(expect.objectContaining({ reply: "partial" }));
  expect(onDelta).toHaveBeenCalledWith("partial", { itemId: "item-1", delta: "partial" });
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ op: "events.detach", streamId: "run-1" }));
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "turn.interrupt" }));
});

test("a reconnect replay gap resolves stale approval and recovers the session from later events", async () => {
  const approval = deferred<"decline">();
  const onApprovalRequest = jest.fn(() => approval.promise);
  const onApprovalRequestResolved = jest.fn();
  const onThreadIdResolved = jest.fn();
  const onEvent = jest.fn();
  const turn = await createLiveTurn({
    onApprovalRequest,
    onApprovalRequestResolved,
    onThreadIdResolved,
    onEvent,
    resumeReplayTruncated: true,
  });

  turn.emit("action.requested", { requestId: "stale-approval", kind: "approval" });
  for (let i = 0; i < 20 && onApprovalRequest.mock.calls.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  turn.reconnect();
  const sessionRef = { backendId: "codex", nativeSessionId: "thread-recovered" };
  turn.emit("content.delta", { itemId: "assistant-1", delta: "after gap" }, { sequence: 7, sessionRef });
  turn.emit("turn.completed", {}, { sessionRef });

  await expect(turn.session.promise).resolves.toEqual(expect.objectContaining({
    threadId: "thread-recovered",
    reply: "after gap",
  }));
  expect(onEvent).toHaveBeenCalledWith("content/delta", { itemId: "assistant-1", delta: "after gap" });
  expect(onApprovalRequestResolved).toHaveBeenCalledTimes(1);
  expect(onThreadIdResolved).toHaveBeenCalledTimes(1);
  expect(onThreadIdResolved).toHaveBeenCalledWith("thread-recovered");
  expect(turn.request).toHaveBeenCalledWith(expect.objectContaining({
    op: "events.resume",
    streamId: "run-1",
    seq: 1,
  }));
  expect(turn.request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "turn.interrupt" }));
  approval.resolve("decline");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(turn.request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "action.respond" }));
});

test("a dynamic tool is claimed before its side effect executes", async () => {
  let eventHandler: ((message: any) => void) | null = null;
  const order: string[] = [];
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "agent.hello") {
      return {
        channel: "agent",
        op: "agent.ready",
        payload: {
          protocolVersion: 2,
          backends: [{
            backendId: "codex",
            readiness: { ready: true },
            capabilities: { action: { policyProfiles: [] }, model: {}, workspace: { admission: false } },
          }],
        },
      };
    }
    if (message.op === "turn.start") {
      return {
        channel: "agent",
        op: "turn.accepted",
        streamId: "run-1",
        payload: {
          runId: "run-1",
          activeActions: [{
            requestId: "tool-1",
            kind: "dynamic_tool",
            input: { method: "calendar", params: {} },
          }],
        },
      };
    }
    if (message.op === "action.claim") {
      order.push("claim");
      return { channel: "agent", op: "action.claim.accepted", payload: { status: "claimed" } };
    }
    if (message.op === "action.respond") {
      order.push("respond");
      return { channel: "agent", op: "action.response.accepted", payload: {} };
    }
    return { channel: "agent", op: "events.detached", payload: { detached: true } };
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: any) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const onCalendarToolCall = jest.fn(async () => {
    order.push("side-effect");
    return { ok: true as const, data: {} };
  });
  const session = startAgentTurnWithRawFallback({
    backendId: "codex",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    wsUrl: "ws://runner.test",
    traceId: "trace-tool-claim",
    inputText: "calendar",
    cwd: "/workspace",
    onApprovalRequest: async () => "decline" as const,
    onCalendarToolCall,
  }, jest.fn());
  for (let i = 0; i < 20 && !order.includes("respond"); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  (eventHandler as ((message: any) => void) | null)?.({
    channel: "agent",
    op: "event",
    payload: {
      protocolVersion: 2,
      type: "session.resolved",
      runId: "run-1",
      sessionRef: { backendId: "codex", nativeSessionId: "thread-1" },
      sequence: 7,
      payload: {},
    },
  });
  (eventHandler as ((message: any) => void) | null)?.({
    channel: "agent",
    op: "event",
    payload: {
      protocolVersion: 2,
      type: "turn.completed",
      runId: "run-1",
      sequence: 8,
      payload: { sessionRef: { backendId: "codex", nativeSessionId: "thread-1" } },
    },
  });

  await expect(session.promise).resolves.toEqual(expect.objectContaining({ threadId: "thread-1" }));
  expect(order).toEqual(["claim", "side-effect", "respond"]);
  expect(onCalendarToolCall).toHaveBeenCalledTimes(1);
});

test("a restored neutral observer attaches by session, replays live output, and interrupts the active run", async () => {
  let eventHandler: ((message: any) => void) | null = null;
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "agent.hello") {
      return {
        channel: "agent",
        op: "agent.ready",
        payload: { protocolVersion: 2, backends: [{ backendId: "claude", readiness: { ready: true } }] },
      };
    }
    if (message.op === "events.resume") {
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "content.delta",
          runId: "run-1",
          sessionRef: { backendId: "claude", nativeSessionId: "session-1" },
          sequence: 4,
          payload: { itemId: "item-1", delta: "live" },
        },
      });
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "action.requested",
          runId: "run-1",
          sessionRef: { backendId: "claude", nativeSessionId: "session-1" },
          sequence: 5,
          payload: { requestId: "stale-action", kind: "permission", decisions: ["allow", "deny"] },
        },
      });
      return {
        channel: "agent",
        op: "events.resumed",
        streamId: "run-1",
        payload: {
          active: true,
          runId: "run-1",
          runChanged: true,
          replayTruncated: true,
          replayFromSequence: 4,
          activeActions: [{ requestId: "tool-1", kind: "dynamic_tool", input: { method: "calendar" } }],
        },
      };
    }
    if (message.op === "turn.interrupt") {
      return { channel: "agent", op: "turn.interrupt.accepted", payload: { status: "cancelling" } };
    }
    throw new Error(`unexpected request: ${message.op}`);
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: any) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const onDelta = jest.fn();
  const onRelayReset = jest.fn();
  const onLog = jest.fn();
  const onApprovalRequest = jest.fn(async () => "decline" as const);
  const rawStart = jest.fn();

  const observer = startAgentSessionObserverWithRawFallback({
    wsUrl: "ws://runner.test",
    threadId: "session-1",
    backendId: "claude",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    resumeFromRelayId: "run-old",
    resumeFromSeq: 1,
    onApprovalRequest,
    onDelta,
    onRelayReset,
    onLog,
  }, rawStart);
  await observer.interrupt?.();
  for (let i = 0; i < 20 && onDelta.mock.calls.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  expect(rawStart).not.toHaveBeenCalled();
  expect(onDelta).toHaveBeenCalledWith("live", { itemId: "item-1" });
  expect(onLog).toHaveBeenCalledWith(expect.objectContaining({ stage: "relay_observer_replay_truncated" }));
  expect(onLog).not.toHaveBeenCalledWith(expect.objectContaining({ stage: "relay_observer_resume_miss" }));
  expect(onRelayReset).toHaveBeenNthCalledWith(1, { threadId: "session-1", relayId: "run-1", seq: 0 });
  expect(onRelayReset).toHaveBeenCalledWith({ threadId: "session-1", relayId: "run-1", seq: 3 });
  expect(onRelayReset.mock.invocationCallOrder[0]).toBeLessThan(onDelta.mock.invocationCallOrder[0]);
  expect(onApprovalRequest).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "action.claim" }));
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "action.respond" }));

  expect(request).toHaveBeenCalledWith(expect.objectContaining({ op: "turn.interrupt", streamId: "run-1" }));
  observer.close();
});

test("a restored neutral observer settles when the run ends between history and attach", async () => {
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "agent.hello") {
      return {
        channel: "agent",
        op: "agent.ready",
        payload: { protocolVersion: 2, backends: [{ backendId: "claude", readiness: { ready: true } }] },
      };
    }
    return { channel: "agent", op: "events.resumed", payload: { active: false, activeActions: [] } };
  });
  const manager = {
    request,
    subscribe: () => () => {},
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const onTurnCompleted = jest.fn();

  startAgentSessionObserverWithRawFallback({
    wsUrl: "ws://runner.test",
    threadId: "session-1",
    backendId: "claude",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    onApprovalRequest: async () => "decline" as const,
    onTurnCompleted,
  }, jest.fn());
  for (let i = 0; i < 20 && onTurnCompleted.mock.calls.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  expect(onTurnCompleted).toHaveBeenCalledWith({ noActiveRun: true });
});

test("a restored neutral observer does not replace started tool input with a generic completion label", async () => {
  let eventHandler: ((message: any) => void) | null = null;
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "agent.hello") {
      return {
        channel: "agent",
        op: "agent.ready",
        payload: { protocolVersion: 2, backends: [{ backendId: "codex", readiness: { ready: true } }] },
      };
    }
    if (message.op === "events.resume") {
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "tool.started",
          runId: "run-1",
          sequence: 1,
          payload: { toolCallId: "call-1", name: "exec_command", inputSummary: "find . -type f" },
        },
      });
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "tool.completed",
          runId: "run-1",
          sequence: 2,
          payload: {
            toolCallId: "call-1",
            status: "completed",
            exitCode: 0,
          },
        },
      });
      return {
        channel: "agent",
        op: "events.resumed",
        streamId: "run-1",
        payload: { active: true, runId: "run-1", activeActions: [] },
      };
    }
    return { channel: "agent", op: "events.detached", payload: { detached: true } };
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: any) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const onEvent = jest.fn();
  const observer = startAgentSessionObserverWithRawFallback({
    wsUrl: "ws://runner.test",
    threadId: "session-1",
    backendId: "codex",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    onApprovalRequest: async () => "decline" as const,
    onEvent,
  }, jest.fn());

  for (let i = 0; i < 20 && onEvent.mock.calls.length < 2; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  expect(onEvent).toHaveBeenNthCalledWith(1, "item/started", {
    item: {
      id: "call-1",
      type: "commandExecution",
      command: "find . -type f",
      status: "inProgress",
    },
  });
  expect(onEvent).toHaveBeenNthCalledWith(2, "item/completed", {
    item: {
      id: "call-1",
      type: "commandExecution",
      command: "",
      status: "completed",
      exitCode: 0,
    },
  });
  observer.close();
});

test("a passive observer projection error detaches without interrupting the active run", async () => {
  let eventHandler: ((message: any) => void) | null = null;
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "agent.hello") {
      return {
        channel: "agent",
        op: "agent.ready",
        payload: { protocolVersion: 2, backends: [{ backendId: "claude", readiness: { ready: true } }] },
      };
    }
    if (message.op === "events.resume") {
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "content.delta",
          runId: "run-1",
          sequence: 1,
          payload: { itemId: "item-1", delta: "live" },
        },
      });
      return {
        channel: "agent",
        op: "events.resumed",
        streamId: "run-1",
        payload: { active: true, runId: "run-1", activeActions: [] },
      };
    }
    if (message.op === "events.detach") {
      return { channel: "agent", op: "events.detached", payload: { detached: true } };
    }
    if (message.op === "turn.interrupt") {
      throw new Error("passive observer must not interrupt");
    }
    throw new Error(`unexpected request: ${message.op}`);
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: any) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const onLog = jest.fn();

  startAgentSessionObserverWithRawFallback({
    wsUrl: "ws://runner.test",
    threadId: "session-1",
    backendId: "claude",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    onApprovalRequest: async () => "decline" as const,
    onDelta: () => { throw new Error("projection failed"); },
    onLog,
  }, jest.fn());
  for (let i = 0; i < 20 && !request.mock.calls.some(([message]) => message.op === "events.detach"); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  expect(onLog).toHaveBeenCalledWith(expect.objectContaining({
    stage: "relay_observer_resume_miss",
    message: "projection failed",
  }));
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ op: "events.detach", streamId: "run-1" }));
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ op: "turn.interrupt" }));
});

test("reconnect buffers replay until the authoritative active-action snapshot filters stale requests", async () => {
  let generation = 1;
  let resumeCount = 0;
  let eventHandler: ((message: any) => void) | null = null;
  let snapshotHandler: (() => void) | null = null;
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "agent.hello") {
      return {
        channel: "agent",
        op: "agent.ready",
        payload: { protocolVersion: 2, backends: [{ backendId: "claude", readiness: { ready: true } }] },
      };
    }
    if (message.op === "events.resume") {
      resumeCount += 1;
      if (resumeCount > 1) {
        eventHandler?.({
          channel: "agent",
          op: "event",
          payload: {
            protocolVersion: 2,
            type: "content.delta",
            runId: "run-1",
            sequence: 4,
            payload: { itemId: "item-1", delta: "after reconnect" },
          },
        });
        eventHandler?.({
          channel: "agent",
          op: "event",
          payload: {
            protocolVersion: 2,
            type: "action.requested",
            runId: "run-1",
            sequence: 6,
            payload: { requestId: "already-resolved", kind: "permission" },
          },
        });
      }
      return {
        channel: "agent",
        op: "events.resumed",
        streamId: "run-1",
        payload: { active: true, runId: "run-1", activeActions: [] },
      };
    }
    return { channel: "agent", op: "events.detached", payload: { detached: true } };
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: any) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: (handler: () => void) => {
      snapshotHandler = handler;
      return () => {};
    },
    getSnapshot: () => ({ generation, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const onApprovalRequest = jest.fn(async () => "decline" as const);
  const onDelta = jest.fn();
  const observer = startAgentSessionObserverWithRawFallback({
    wsUrl: "ws://runner.test",
    threadId: "session-1",
    backendId: "claude",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    onApprovalRequest,
    onDelta,
  }, jest.fn());
  for (let i = 0; i < 20 && resumeCount < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));

  generation = 2;
  (snapshotHandler as (() => void) | null)?.();
  for (let i = 0; i < 20 && onDelta.mock.calls.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  expect(onDelta).toHaveBeenCalledWith("after reconnect", { itemId: "item-1" });
  expect(onApprovalRequest).not.toHaveBeenCalled();
  observer.close();
});

test("a restored neutral terminal preserves failed outcome", async () => {
  let eventHandler: ((message: any) => void) | null = null;
  const request = jest.fn(async (message: { op?: string }) => {
    if (message.op === "agent.hello") {
      return {
        channel: "agent",
        op: "agent.ready",
        payload: { protocolVersion: 2, backends: [{ backendId: "claude", readiness: { ready: true } }] },
      };
    }
    if (message.op === "events.resume") {
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "action.resolved",
          runId: "run-1",
          sequence: 2,
          payload: { requestId: "approval-1", outcome: "expired" },
        },
      });
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "content.delta",
          runId: "run-1",
          sequence: 4,
          payload: { itemId: "assistant-1", delta: "after action" },
        },
      });
      eventHandler?.({
        channel: "agent",
        op: "event",
        payload: {
          protocolVersion: 2,
          type: "turn.failed",
          runId: "run-1",
          sequence: 6,
          payload: { error: { message: "backend failed" } },
        },
      });
      return {
        channel: "agent",
        op: "events.resumed",
        streamId: "run-1",
        payload: { active: true, runId: "run-1", activeActions: [] },
      };
    }
    return { channel: "agent", op: "events.detached", payload: { detached: true } };
  });
  const manager = {
    request,
    subscribe: (_filter: unknown, handler: (message: any) => void) => {
      eventHandler = handler;
      return () => {};
    },
    subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const onTurnCompleted = jest.fn();
  const onDelta = jest.fn();

  startAgentSessionObserverWithRawFallback({
    wsUrl: "ws://runner.test",
    threadId: "session-1",
    backendId: "claude",
    preferNeutralAgent: true,
    runnerWebSocketManager: manager,
    onApprovalRequest: async () => "decline" as const,
    onDelta,
    onTurnCompleted,
  }, jest.fn());
  for (let i = 0; i < 20 && onTurnCompleted.mock.calls.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  expect(onDelta).toHaveBeenCalledWith("after action", { itemId: "assistant-1" });
  expect(onTurnCompleted).toHaveBeenCalledWith({
    error: { message: "backend failed" },
    outcome: "failed",
  });
});

test("neutral turn carries the trusted app origin separately from user text", async () => {
  const origin = { clientInstanceId: "device", connectionGeneration: "generation", surfaceId: "surface", ownerGeneration: 4,
    target: { kind: "session" as const, sessionRef: { backendId: "codex", nativeSessionId: null }, cwd: "/workspace" } };
  const live = await createLiveTurn({ onApprovalRequest: async () => "decline", appControlOrigin: origin });
  const start = live.request.mock.calls.find(([message]) => message.op === "turn.start")![0] as { payload: Record<string, unknown> };
  expect(start.payload.appControlOrigin).toEqual(origin);
  expect(start.payload.input).toEqual({ blocks: [{ type: "text", text: "hello" }] });
  live.emit("turn.completed", {});
  await live.session.promise;
});

function batchManager(operations: string[] = ["sessions.list.batch"], maxDirectories = 64) {
  let snapshot = { connectionState: "ready", generation: 1, connectionId: "one", url: "ws://runner" };
  const request = jest.fn(async (message: { op: string; payload?: any }) => {
    if (message.op === "agent.hello") return { channel: "agent", op: "agent.ready", payload: {
      protocolVersion: 2, backends: [{ backendId: "codex", readiness: { ready: true } }], operations,
      sessionListBatch: { maxDirectories, maxBytes: 65536 },
    } };
    if (message.op === "sessions.list.batch") return { channel: "agent", op: "sessions.list.batch.result", payload: {
      groups: message.payload.cwds.map((cwd: string) => ({ cwd, payload: { sessions: [{ title: cwd }] } })),
    } };
    return { channel: "agent", op: "sessions.list.result", payload: { sessions: [{ title: message.payload.cwd }] } };
  });
  return { manager: { request, getSnapshot: () => snapshot } as unknown as RunnerWebSocketManager, request,
    replaceConnection: () => { snapshot = { ...snapshot, generation: 2, connectionId: "two" }; } };
}

test("a list cycle performs one hello and one bounded batch; later cycles recheck capabilities", async () => {
  const { manager, request } = batchManager();
  const paths = Array.from({ length: 25 }, (_, i) => `/workspace/${i}`);
  const first = await listAgentSessionsBatch(manager, paths, 5);
  expect(first.map((group) => group.cwd)).toEqual(paths);
  expect(request.mock.calls.map(([message]) => message.op)).toEqual(["agent.hello", "sessions.list.batch"]);
  await listAgentSessionsBatch(manager, paths, 5);
  expect(request.mock.calls.filter(([message]) => message.op === "agent.hello")).toHaveLength(2);
  expect(await listAgentSessionsBatch(manager, [], 5)).toEqual([]);
  expect(request).toHaveBeenCalledTimes(4);
});

test("rejects an older Agent Runner without sending scalar lists", async () => {
  const { manager, request } = batchManager([]);
  await expect(listAgentSessionsBatch(manager, ["/one", "/two"], 5)).rejects.toThrow("does not support");
  expect(request.mock.calls.map(([message]) => message.op)).toEqual(["agent.hello"]);
});

test("a rejected batch is not replayed as scalar requests", async () => {
  const { manager, request } = batchManager();
  const send = request.getMockImplementation()!;
  request.mockImplementation(async (message) => message.op === "sessions.list.batch"
    ? { channel: "agent", op: "error", payload: { code: "capability_unsupported", message: "unsupported" } } as never
    : send(message));
  const groups = await listAgentSessionsBatch(manager, ["/one", "/two"], 5);
  expect(groups.every((group) => group.error?.message === "unsupported")).toBe(true);
  expect(request.mock.calls.map(([message]) => message.op)).toEqual(["agent.hello", "sessions.list.batch"]);
});

test("an empty backend advertisement fails instead of enabling raw listing", async () => {
  const { manager, request } = batchManager();
  request.mockResolvedValue({ channel: "agent", op: "agent.ready", payload: { protocolVersion: 2, backends: [], operations: ["sessions.list.batch"] } } as never);
  await expect(listAgentSessionsBatch(manager, ["/one"], 5)).rejects.toThrow("unavailable");
  expect(request).toHaveBeenCalledTimes(1);
});

test.each([
  { groups: [] },
  { groups: [{ cwd: "/other", payload: { sessions: [] } }] },
  { groups: [{ cwd: "/one", payload: { sessions: {} } }] },
])("rejects malformed batch responses without retrying another listing API: %j", async (payload) => {
  const { manager, request } = batchManager();
  const send = request.getMockImplementation()!;
  request.mockImplementation(async (message) => message.op === "sessions.list.batch"
    ? { channel: "agent", op: "sessions.list.batch.result", payload } as never : send(message));
  const [group] = await listAgentSessionsBatch(manager, ["/one"], 5);
  expect(group.error?.message).toMatch(/Invalid session batch/);
  expect(group.payload).toBeUndefined();
  expect(request.mock.calls.map(([message]) => message.op)).toEqual(["agent.hello", "sessions.list.batch"]);
});

test("rejects an incompatible protocol instead of starting a legacy listing", async () => {
  const { manager, request } = batchManager();
  request.mockResolvedValue({ channel: "agent", op: "agent.ready", payload: { protocolVersion: 1,
    backends: [{ backendId: "codex" }], operations: ["sessions.list.batch"] } } as never);
  await expect(listAgentSessionsBatch(manager, ["/one"], 5)).rejects.toThrow("unavailable");
  expect(request).toHaveBeenCalledTimes(1);
});

test("a failed later chunk keeps earlier results and never replays the cycle as scalar", async () => {
  const { manager, request } = batchManager(["sessions.list.batch"], 2);
  const send = request.getMockImplementation()!;
  let batches = 0;
  request.mockImplementation(async (message) => {
    if (message.op === "sessions.list.batch" && ++batches === 2) throw new Error("timeout");
    return send(message);
  });
  const groups = await listAgentSessionsBatch(manager, ["/one", "/two", "/three"], 5);
  expect(groups.slice(0, 2).every((group) => group.payload)).toBe(true);
  expect(groups[2].error?.message).toBe("timeout");
  expect(request.mock.calls.map(([message]) => message.op)).toEqual(["agent.hello", "sessions.list.batch", "sessions.list.batch"]);
});

test("a connection replacement after hello rejects the whole old cycle before listing", async () => {
  const fixture = batchManager();
  const send = fixture.request.getMockImplementation()!;
  fixture.request.mockImplementation(async (message) => {
    const result = await send(message);
    if (message.op === "agent.hello") fixture.replaceConnection();
    return result;
  });
  await expect(listAgentSessionsBatch(fixture.manager, ["/one"], 5)).rejects.toThrow("connection changed");
  expect(fixture.request).toHaveBeenCalledTimes(1);
});

test.each([true, false])("child change subscriptions preserve mixed-version behavior (supported=%s)", (supported) => {
  let receive!: (message: any) => void;
  const onChanged = jest.fn();
  const manager = {
    getSnapshot: () => ({ supportedControlEvents: supported ? ["session_children_changed"] : undefined }),
    subscribe: jest.fn((_filter, handler) => { receive = handler; return () => {}; }),
  } as unknown as RunnerWebSocketManager;
  subscribeSessionChildrenChanges(manager, onChanged);
  for (let i = 0; i < 100; i++) receive({ channel: "agent", op: "event", payload: {
    type: "item.completed", sessionRef: { backendId: "codex", nativeSessionId: "parent" }, payload: { itemType: ["commandExecution", "reasoning", "assistant"][i % 3] },
  } });
  expect(onChanged).not.toHaveBeenCalled();
  receive({ channel: "agent", op: "event", payload: { type: "item.completed", sessionRef: { backendId: "codex", nativeSessionId: "parent" }, payload: { itemType: "collabAgentToolCall" } } });
  receive({ channel: "agent", op: "event", payload: { type: "tool.started", sessionRef: { backendId: "claude", nativeSessionId: "parent" }, payload: { name: "Agent" } } });
  receive({ channel: "llm", op: "rpc", payload: { method: "item/completed", params: { threadId: "raw-parent", item: { type: "collabAgentToolCall" } } } });
  receive({ channel: "agent", op: "event", payload: { type: "turn.completed", sessionRef: { backendId: "claude", nativeSessionId: "child" }, payload: {} } });
  receive({ channel: "llm", op: "turn_completed_notification", threadId: "raw-child", payload: {} });
  if (supported) expect(onChanged).not.toHaveBeenCalled();
  else expect(onChanged.mock.calls).toEqual([
    ["parent", "parent_changed", "codex"], ["parent", "parent_changed", "claude"],
    ["raw-parent", "parent_changed", "codex"], ["child", "child_completed", "claude"], ["raw-child", "child_completed", "codex"],
  ]);
  receive({ channel: "control", op: "session_children_changed", payload: { parentSessionRef: { backendId: "codex", nativeSessionId: "current-parent" } } });
  expect(onChanged).toHaveBeenLastCalledWith("current-parent", "parent_changed", "codex");
});


test("count pagination stops before another chunk when its connection changes", async () => {
  let generation = 1;
  const request = jest.fn(async (message: { op: string }) => {
    if (message.op === "agent.hello") return { channel: "agent", op: "agent.ready", payload: {
      protocolVersion: 2, operations: ["sessions.children.count"], sessionChildCounts: { maxParents: 1 }, backends: [],
    } };
    generation += 1;
    return { channel: "agent", op: "sessions.children.count.result", payload: { counts: [] } };
  });
  const manager = { request, getSnapshot: () => ({ connectionState: "ready", generation, connectionId: String(generation), url: "ws://runner" }) } as unknown as RunnerWebSocketManager;
  await expect(getAgentSessionChildCounts(manager, [
    { backendId: "codex", nativeSessionId: "one" }, { backendId: "codex", nativeSessionId: "two" },
  ])).rejects.toThrow("connection changed");
  expect(request.mock.calls.map(([message]) => message.op)).toEqual(["agent.hello", "sessions.children.count"]);
});


function conditionalHelloFixture() {
  let snapshot = { url: "ws://runner", generation: 1, connectionOptionsGeneration: 1, connectionId: "one" };
  let etag = "metadata-one", ready = true, backendId = "codex";
  const request = jest.fn(async (message: { op: string; payload?: any }) => {
    if (message.op === "history.read") return { channel: "agent", op: "history.read.result", payload: { items: [] } };
    const dynamic = { backendId, readiness: { ready }, available: ready, auth: { state: "unknown" } };
    return { channel: "agent", op: "agent.ready", payload: message.payload?.ifNoneMatch === etag
      ? { protocolVersion: 2, notModified: true, etag, backends: [dynamic] }
      : { protocolVersion: 2, etag, operations: ["history.read"], backends: [{ ...dynamic, capabilities: { model: { catalog: [{ modelId: etag }] } } }] } };
  });
  return { manager: { request, getSnapshot: () => snapshot } as unknown as RunnerWebSocketManager, request,
    changeMetadata: () => { etag = "metadata-two"; }, setReady: (value: boolean) => { ready = value; },
    replaceBackend: () => { backendId = "claude"; etag = "metadata-claude"; },
    replaceConnection: (kind: string) => { snapshot = { ...snapshot, ...(kind === "url" ? { url: "ws://other" }
      : kind === "token" ? { connectionOptionsGeneration: 2 } : { generation: 2, connectionId: "two" }) }; } };
}

test("hello coalesces concurrent callers; later checks send validators while retaining current dynamic readiness", async () => {
  const f = conditionalHelloFixture();
  const [first, second] = await Promise.all([getAgentBackendStatuses(f.manager), getAgentBackendStatuses(f.manager)]);
  expect(first).toBe(second); expect(f.request).toHaveBeenCalledTimes(1);
  f.setReady(false);
  expect((await getAgentBackendStatuses(f.manager))[0]).toMatchObject({ readiness: { ready: false }, available: false,
    capabilities: { model: { catalog: [{ modelId: "metadata-one" }] } } });
  expect(f.request.mock.calls[1][0].payload).toEqual({ ifNoneMatch: "metadata-one" });
  f.setReady(true);
  expect((await getAgentBackendStatuses(f.manager))[0].readiness?.ready).toBe(true);
  f.changeMetadata();
  expect((await getAgentBackendStatuses(f.manager))[0].capabilities?.model?.catalog?.[0].modelId).toBe("metadata-two");
  f.replaceBackend();
  expect((await getAgentBackendStatuses(f.manager)).map((entry) => entry.backendId)).toEqual(["claude"]);
});

test("staggered history reads revalidate a lightweight hello rather than retaining readiness", async () => {
  const f = conditionalHelloFixture();
  await readAgentHistory(f.manager, { backendId: "codex", nativeSessionId: "one" });
  await readAgentHistory(f.manager, { backendId: "codex", nativeSessionId: "two" });
  expect(f.request.mock.calls.map(([message]) => message.op)).toEqual(["agent.hello", "history.read", "agent.hello", "history.read"]);
  expect(f.request.mock.calls[2][0].payload).toEqual({ ifNoneMatch: "metadata-one" });
  f.setReady(false);
  expect(await readAgentHistory(f.manager, { backendId: "codex", nativeSessionId: "three" })).toBeNull();
});

test.each(["url", "token", "reconnect"])("hello discards both cached and pending old-source data after %s", async (kind) => {
  const f = conditionalHelloFixture(); await getAgentBackendStatuses(f.manager);
  let resolve!: (value: any) => void;
  f.request.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const pending = getAgentBackendStatuses(f.manager); const rejected = expect(pending).rejects.toThrow("connection changed");
  f.replaceConnection(kind);
  expect((await getAgentBackendStatuses(f.manager))[0].readiness?.ready).toBe(true);
  expect(f.request.mock.calls.at(-1)?.[0].payload).toBeUndefined();
  resolve({ channel: "agent", op: "agent.ready", payload: { protocolVersion: 2, etag: "old", backends: [] } });
  await rejected;
});

test("failed hello retries and malformed conditional payload requests full metadata once", async () => {
  const f = conditionalHelloFixture(); await getAgentBackendStatuses(f.manager);
  f.request.mockRejectedValueOnce(new Error("offline"));
  await expect(getAgentBackendStatuses(f.manager)).rejects.toThrow("offline");
  f.request.mockResolvedValueOnce({ channel: "agent", op: "agent.ready", payload: { protocolVersion: 2, etag: "metadata-one", notModified: true, backends: [] } } as never);
  expect((await getAgentBackendStatuses(f.manager))[0].backendId).toBe("codex");
  expect(f.request.mock.calls.at(-1)?.[0].payload).toBeUndefined();
});

test.each([true, false])("service tier is forwarded only with advertised support (%s)", async (supported) => {
  const request = jest.fn(async (message: { op: string }) => {
    if (message.op === "agent.hello") return { channel: "agent", op: "agent.ready", payload: {
      protocolVersion: 2, backends: [{ backendId: "codex", readiness: { ready: true },
        capabilities: { model: { serviceTier: supported } } }],
    } };
    if (message.op === "turn.start") return { channel: "agent", op: "turn.result", streamId: "speed-run", payload: {
      runId: "speed-run", outcome: "completed", sessionRef: { backendId: "codex", nativeSessionId: "speed-session" },
    } };
    return { channel: "agent", op: "history.read.result", payload: { items: [] } };
  });
  const manager = { request, subscribe: () => () => {}, subscribeSnapshot: () => () => {},
    getSnapshot: () => ({ generation: 1, connectionState: "ready" }),
  } as unknown as RunnerWebSocketManager;
  const session = startAgentTurnWithRawFallback({ backendId: "codex", preferNeutralAgent: true,
    runnerWebSocketManager: manager, wsUrl: "ws://runner.test", traceId: "speed-test",
    inputText: "hello", cwd: "/workspace", serviceTier: "fast", onApprovalRequest: async () => "decline" as const,
  }, jest.fn());
  await session.promise;
  const sent = request.mock.calls.find(([message]) => message.op === "turn.start")?.[0] as { payload?: Record<string, unknown> };
  expect(sent.payload?.serviceTier).toBe(supported ? "fast" : undefined);
});
