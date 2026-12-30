import { startAgentSessionObserverWithRawFallback, startAgentTurnWithRawFallback } from "../../agent/client";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { useChatUserInput } from "./useChatUserInput";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";

let mockQuestionSequence = 0;
jest.mock("expo-crypto", () => ({ randomUUID: () => `question-${++mockQuestionSequence}` }));

const action = (id = "q1", threadId = "session-1") => ({ requestId: id, kind: "user_input", startedAtMs: Date.now() - 120_000,
  input: { params: { threadId, questions: [{ id: "choice", header: "Choice", question: "Which?", isOther: false, isSecret: false,
    options: [{ label: "A", description: "First" }, { label: "B", description: "Second" }] }] } } });
function harness() {
  let generation = 1, connected = true, sequence = 100;
  const listeners = new Set<(message: any) => void>(), snapshots = new Set<() => void>();
  const pending = new Map<string, any[]>([["session-1", [action()]], ["session-2", [action("q2", "session-2")]]]);
  const operationBySession = new Map<string, string>();
  const request = jest.fn(async (message: any): Promise<any> => {
    if (message.op === "events.resume") {
      const id = message.payload.sessionRef.nativeSessionId;
      operationBySession.set(id, message.operationId);
      return { streamId: `run-${id}`, payload: { latestSequence: sequence, activeActions: pending.get(id) || [] } };
    }
    return { op: "action.response.accepted" };
  });
  const manager = { request, getSnapshot: () => ({ connectionState: connected ? "ready" : "disconnected", generation }),
    subscribe: (_filter: unknown, handler: (message: any) => void) => { listeners.add(handler); return () => listeners.delete(handler); },
    subscribeSnapshot: (handler: () => void) => { snapshots.add(handler); return () => snapshots.delete(handler); },
  } as unknown as RunnerWebSocketManager;
  return { manager, request, pending, operationBySession,
    emit(type: string, payload: any, sessionId = "session-1", overrides: any = {}, external: boolean | string = false) {
      for (const handler of listeners) handler({ operationId: typeof external === "string" ? external : external ? "ordinary-chat" : operationBySession.get(sessionId), payload: {
        type, payload, runId: `run-${sessionId}`, sequence: ++sequence,
        sessionRef: { backendId: "codex", nativeSessionId: sessionId }, ...overrides } });
    },
    connection(ready: boolean) { connected = ready; if (ready) generation++; for (const notify of snapshots) notify(); },
  };
}

const replyAction = { kind: "user_input", requestId: "reply", input: { method: "turn/steer",
  params: { threadId: "session-1", turnId: "turn", itemId: "question" } } };

test("plain turn input accepts a fresh request before acknowledgement without reviving stale questions", async () => {
  const h = harness();
  const input = { kind: "turn_input", requestId: "first", input: { method: "turn/steer",
    params: { threadId: "session-1", turnId: "turn", itemId: "" } } };
  h.pending.set("session-1", [input]);
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  const first = view.result.current.replyRequest!;
  expect(first.itemId).toBe("");
  expect(view.result.current.requests).toEqual([]);
  h.request.mockImplementationOnce(async () => {
    h.emit("action.resolved", { requestId: "first" });
    h.emit("action.requested", { ...input, requestId: "next" });
    return { op: "action.response.accepted" };
  });
  await act(async () => { await view.result.current.respond(first, { text: "also test this" }); });
  expect(view.result.current.replyRequest?.requestId).toBe("next");
  await act(async () => { h.emit("turn.interrupted", {}); });
  expect(view.result.current.replyRequest).toBeUndefined();
});

test("an async question uses the active run through reconnect and sends plain text separately from blocking answers", async () => {
  const h = harness();
  h.pending.set("session-1", [replyAction]);
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  expect(view.result.current.requests).toEqual([]);
  const first = view.result.current.replyRequest!;
  expect(first.itemId).toBe("question");
  await act(async () => { h.connection(false); });
  await act(async () => { h.connection(true); });
  const restored = view.result.current.replyRequest!;
  expect(restored.subscriptionId).not.toBe(first.subscriptionId);
  await expect(view.result.current.respond(first, { text: "stale" })).rejects.toThrow();
  await act(async () => { await view.result.current.respond(restored, { text: "Which?: B" }); });
  expect(h.request).toHaveBeenCalledWith(expect.objectContaining({ op: "action.respond", streamId: "run-session-1",
    payload: { runId: "run-session-1", subscriptionId: restored.subscriptionId, requestId: "reply", decision: "result", result: { text: "Which?: B" } } }));
  expect(view.result.current.replyRequest).toBeUndefined();
});

test("expired or completed async questions never acknowledge the draft as sent", async () => {
  const h = harness();
  h.pending.set("session-1", []);
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  await act(async () => { h.emit("action.requested", replyAction); });
  h.request.mockResolvedValueOnce({ op: "error", payload: { code: "action_expired" } });
  await act(async () => { await expect(view.result.current.respond(view.result.current.replyRequest!, { text: "B" })).rejects.toThrow("受付が終了"); });
  expect(view.result.current.replyRequest).toBeUndefined();
  await act(async () => { h.emit("action.requested", replyAction); h.emit("turn.completed", {}); });
  expect(view.result.current.replyRequest).toBeUndefined();
});

test("old pending questions can be answered after switching chats and acquiring a new subscriber", async () => {
  const h = harness();
  const view = await renderHook<ReturnType<typeof useChatUserInput>, { id: string }>(({ id }) => useChatUserInput(h.manager, "codex", id), { initialProps: { id: "session-1" } });
  expect(view.result.current.requests[0].startedAtMs).toBeLessThan(Date.now() - 60_000);
  const old = view.result.current.requests[0];
  await view.rerender({ id: "session-2" });
  expect(view.result.current.requests.map((entry) => entry.requestId)).toEqual(["q2"]);
  await expect(view.result.current.respond(old, { answers: {} })).rejects.toThrow();
  await view.rerender({ id: "session-1" });
  const restored = view.result.current.requests[0];
  expect(restored.subscriptionId).not.toBe(old.subscriptionId);
  await act(async () => { await view.result.current.respond(restored, { answers: { choice: { answers: ["free answer"] } } }); });
  expect(h.request).toHaveBeenCalledWith(expect.objectContaining({ op: "action.respond", streamId: "run-session-1",
    payload: expect.objectContaining({ requestId: "q1", decision: "result", result: { answers: { choice: { answers: ["free answer"] } } } }) }));
  expect(view.result.current.requests).toEqual([]);
});

test("disconnect and app remount reacquire the existing request; failed sends retain it for retry", async () => {
  const h = harness();
  let view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  const firstSubscription = view.result.current.requests[0].subscriptionId;
  await act(async () => { h.connection(false); });
  expect(view.result.current.connected).toBe(false);
  expect(view.result.current.requests).toHaveLength(1);
  await view.unmount();
  await act(async () => { h.connection(true); });
  view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  const restored = view.result.current.requests[0];
  expect(restored.subscriptionId).not.toBe(firstSubscription);
  h.request.mockRejectedValueOnce(new Error("offline"));
  await expect(view.result.current.respond(restored, { answers: {} })).rejects.toThrow("offline");
  expect(view.result.current.requests).toHaveLength(1);
  await act(async () => { await view.result.current.respond(restored, { answers: {} }); });
  expect(view.result.current.requests).toHaveLength(0);
});

test("native resolution, interruption and a server rejection never revive an old request", async () => {
  const h = harness();
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  await act(async () => { h.emit("action.resolved", { requestId: "q1" }); });
  expect(view.result.current.requests).toEqual([]);
  await act(async () => { h.emit("action.requested", action("q-new")); });
  const question = view.result.current.requests[0];
  h.request.mockResolvedValueOnce({ op: "error", payload: { code: "action_expired" } });
  await act(async () => { await view.result.current.respond(question, { answers: {} }); });
  await act(async () => { h.emit("action.resolved", { requestId: "unrelated" }); });
  expect(view.result.current.requests).toEqual([]);
  await act(async () => { h.emit("action.requested", action("q-next")); h.emit("turn.interrupted", {}); });
  expect(view.result.current.requests).toEqual([]);
});

test("a new run announced by the ordinary chat transport attaches the dedicated question scope", async () => {
  const h = harness(); h.pending.set("session-1", []);
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  await act(async () => { h.emit("action.requested", action()); });
  expect(view.result.current.requests).toHaveLength(1);
  expect(h.request.mock.calls.find(([message]) => message.op === "events.resume")?.[0].payload.actionConsumer).toBe("user_input");
});


test("a failed pending snapshot can be retried without waiting for another model event", async () => {
  const h = harness(); h.request.mockRejectedValueOnce(new Error("snapshot offline"));
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  expect(view.result.current.error).toBe("snapshot offline");
  expect(view.result.current.requests).toEqual([]);
  await act(async () => { view.result.current.retry(); });
  expect(view.result.current.error).toBeUndefined();
  expect(view.result.current.requests[0].requestId).toBe("q1");
});

test("late events from an old run query the current session and cannot replace its pending questions", async () => {
  const h = harness();
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  const normal = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (message) => message.op === "events.resume"
    ? { streamId: "run-new", payload: { latestSequence: 200, activeActions: [action("new-question")] } } : normal(message));
  await act(async () => { h.emit("turn.started", {}, "session-1", { runId: "run-new" }, true); });
  expect(view.result.current.requests[0].requestId).toBe("new-question");
  await act(async () => { h.emit("turn.completed", {}, "session-1", { runId: "run-old" }, true); });
  expect(view.result.current.requests[0].requestId).toBe("new-question");
  expect(h.request.mock.calls.filter(([message]) => message.op === "events.resume").every(([message]) => !message.streamId)).toBe(true);
});


test("a resolution received before the resume response cannot revive its snapshot question", async () => {
  const h = harness(); let release!: (response: any) => void;
  h.request.mockImplementationOnce(async () => new Promise((resolve) => { release = resolve; }));
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  h.operationBySession.set("session-1", h.request.mock.calls[0][0].operationId);
  await act(async () => { h.emit("action.resolved", { requestId: "q1" }); });
  await act(async () => { release({ streamId: "run-session-1", payload: { latestSequence: 100, activeActions: [action()] } }); });
  expect(view.result.current.requests).toEqual([]);
});

test("an old chat answer acknowledgement cannot erase the newly selected chat's pending request", async () => {
  const h = harness(); let release!: (response: any) => void;
  const view = await renderHook<ReturnType<typeof useChatUserInput>, { id: string }>(({ id }) => useChatUserInput(h.manager, "codex", id), { initialProps: { id: "session-1" } });
  const question = view.result.current.requests[0];
  h.request.mockImplementationOnce(async () => new Promise((resolve) => { release = resolve; }));
  let answer!: Promise<void>;
  await act(async () => { answer = view.result.current.respond(question, { answers: {} }); });
  await view.rerender({ id: "session-2" });
  await act(async () => { release({ op: "action.response.accepted" }); await answer; });
  expect(view.result.current.requests.map((entry) => entry.requestId)).toEqual(["q2"]);
});


test("pending inline input remains answerable when the original turn observer loses its reconnect request", async () => {
  const h = harness();
  const normal = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (message) => {
    if (message.op === "agent.hello") return { channel: "agent", op: "agent.ready", payload: { protocolVersion: 2,
      backends: [{ backendId: "codex", readiness: { ready: true }, capabilities: {} }] } };
    if (message.op === "turn.start") return { channel: "agent", op: "turn.accepted", streamId: "run-session-1", payload: { activeActions: [action()] } };
    if (message.op === "events.resume" && message.payload.actionConsumer === "all") throw new Error("runner_ws_request_timeout");
    if (message.op === "events.resume" && message.payload.actionConsumer === "approval") return {
      op: "events.resumed", streamId: "run-session-1", payload: { activeActions: [action()] },
    };
    return normal(message);
  });
  const turn = startAgentTurnWithRawFallback({ backendId: "codex", preferNeutralAgent: true, runnerWebSocketManager: h.manager,
    wsUrl: "ws://test", cwd: "/work", inputText: "ask", onApprovalRequest: async () => "decline" as const }, jest.fn());
  await waitFor(() => expect(h.request.mock.calls.some(([message]) => message.op === "turn.start")).toBe(true));
  const view = await renderHook(() => useChatUserInput(h.manager, "codex", "session-1"));
  const failed = expect(turn.promise).rejects.toThrow("runner_ws_request_timeout");
  await act(async () => { h.connection(true); });
  await failed;
  expect(h.request.mock.calls.some(([message]) => message.op === "turn.interrupt")).toBe(false);
  expect(view.result.current.requests[0].requestId).toBe("q1");
  const onDelta = jest.fn(), onTurnCompleted = jest.fn();
  const observer = startAgentSessionObserverWithRawFallback({ backendId: "codex", preferNeutralAgent: true,
    runnerWebSocketManager: h.manager, wsUrl: "ws://test", threadId: "session-1", onApprovalRequest: async () => "decline" as const,
    onDelta, onTurnCompleted }, jest.fn());
  await waitFor(() => expect(h.request.mock.calls.some(([message]) => message.op === "events.resume" && message.payload.actionConsumer === "approval")).toBe(true));
  const observerSubscription = h.request.mock.calls.find(([message]) => message.op === "events.resume" && message.payload.actionConsumer === "approval")![0].operationId;
  await act(async () => { await view.result.current.respond(view.result.current.requests[0], { answers: { choice: { answers: ["B"] } } }); });
  expect(view.result.current.requests).toEqual([]);
  await act(async () => {
    h.emit("content.delta", { itemId: "continued", delta: "Continued after your answer" }, "session-1", { protocolVersion: 2 }, observerSubscription);
    h.emit("turn.completed", {}, "session-1", { protocolVersion: 2 }, observerSubscription);
  });
  expect(onDelta).toHaveBeenCalledWith("Continued after your answer", expect.anything());
  expect(onTurnCompleted).toHaveBeenCalled();
  observer.close();
});
