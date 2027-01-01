import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { randomUUID } from "expo-crypto";
import type { UserInputRequest, UserInputResponse } from "../../codex/userInput";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import type { ConversationMessage } from "../types/appTypes";
import { selectableQuestionMessage } from "../utils/sessionRuntimeStatus";

export type ChatUserInputRequest = UserInputRequest & { runId: string; subscriptionId: string };
type PendingInput = ChatUserInputRequest | (Omit<ChatUserInputRequest, "questions"> & { itemId: string });
const object = (value: unknown): Record<string, any> => value && typeof value === "object" ? value as Record<string, any> : {};

// Only the latest question can be pinned. Share its dismissal across chat views for this app launch.
const skippedByChat = new Map<string, { id: string; itemId?: string }>();
const listeners = new Set<() => void>();
function subscribeSkipped(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useOptionalQuestion(
  chatIdentity: string,
  messages: readonly ConversationMessage[],
  pending?: { threadId: string; itemId: string },
) {
  const last = useSyncExternalStore(subscribeSkipped, () => skippedByChat.get(chatIdentity));
  const message = selectableQuestionMessage(messages, pending);
  const itemId = message?.itemId || pending?.itemId;
  const skipped = !!last && (last.id === message?.id || (!!itemId && last.itemId === itemId));
  return {
    questionMessage: skipped ? undefined : message,
    answeringQuestion: !!pending?.itemId && !skipped,
    skipQuestion() {
      if (!message) return;
      skippedByChat.set(chatIdentity, { id: message.id, itemId });
      for (const notify of listeners) notify();
    },
  };
}

// The Runner owns pending requests. This subscription only projects the selected chat's snapshot and live changes.
export function useChatUserInput(manager: RunnerWebSocketManager, backendId: string, sessionId: string) {
  const scope = JSON.stringify([backendId, sessionId]);
  const selected = useRef(scope); selected.current = scope;
  const [retryVersion, setRetryVersion] = useState(0);
  const generation = useSyncExternalStore(manager.subscribeSnapshot, () => {
    const snapshot = manager.getSnapshot();
    return snapshot.connectionState === "ready" ? snapshot.generation : null;
  });
  const [state, setState] = useState<{ scope: string; requests: PendingInput[]; error?: string }>({ scope, requests: [] });
  const current = useRef<{ scope: string; subscriptionId: string; runId: string; forget: (requestId: string) => void } | null>(null);

  useEffect(() => {
    if (generation === null || backendId !== "codex" || !sessionId) return;
    const subscriptionId = `chat_questions_${randomUUID()}`;
    let closed = false, runId = "", targetRunId = "", loading = false, refreshNeeded = false;
    let requests: PendingInput[] = [];
    let buffered: Record<string, any>[] = [];
    const publish = () => { if (!closed) setState({ scope, requests: [...requests] }); };
    const parse = (payload: Record<string, any>): PendingInput | null => {
      const input = object(payload.input);
      const params = object(input.params);
      if (!payload.requestId || params.threadId && params.threadId !== sessionId) return null;
      const request = { requestId: String(payload.requestId), threadId: sessionId, runId, subscriptionId,
        startedAtMs: Number(payload.startedAtMs) || Date.now() };
      if (input.method === "turn/steer") {
        if (params.threadId !== sessionId || !params.turnId) return null;
        if (payload.kind === "turn_input") return { ...request, itemId: "" };
        return payload.kind === "user_input" && params.itemId ? { ...request, itemId: params.itemId } : null;
      }
      return payload.kind === "user_input" && Array.isArray(params.questions) ? { ...request, questions: params.questions } : null;
    };
    const apply = (event: Record<string, any>) => {
      if (event.runId !== runId) return;
      const payload = object(event.payload);
      if (event.type === "action.requested") {
        const request = parse(payload);
        if (request) requests = [...requests.filter((entry) => entry.requestId !== request.requestId), request];
      } else if (event.type === "action.resolved") {
        requests = requests.filter((entry) => entry.requestId !== payload.requestId);
      } else if (["turn.completed", "turn.interrupted", "turn.failed"].includes(event.type)) requests = [];
      else return;
      publish();
    };
    const resume = async () => {
      if (closed || loading) return;
      loading = true;
      buffered = [];
      try {
        const response = await manager.request({ channel: "agent", op: "events.resume", operationId: subscriptionId,
          payload: { subscriptionId, actionConsumer: "user_input", sessionRef: { backendId, nativeSessionId: sessionId } } });
        if (closed) return;
        if (response.op === "error") throw new Error(String(object(response.payload).message || "質問を取得できませんでした"));
        const payload = object(response.payload);
        runId = String(response.streamId || payload.runId || "");
        targetRunId = runId;
        current.current = { scope, subscriptionId, runId, forget: (requestId) => {
          requests = requests.filter((entry) => entry.requestId !== requestId); publish();
        } };
        requests = (Array.isArray(payload.activeActions) ? payload.activeActions : []).map(parse)
          .filter((entry): entry is PendingInput => !!entry);
        loading = false;
        publish();
        for (const event of buffered) if (Number(event.sequence) > Number(payload.latestSequence || 0)) apply(event);
        buffered = [];
        if (refreshNeeded) { refreshNeeded = false; void resume(); }
      } catch (failure) {
        if (!closed) {
          loading = false; targetRunId = "";
          setState((previous) => ({ scope, requests: previous.scope === scope ? previous.requests : [],
            error: failure instanceof Error ? failure.message : "質問を取得できませんでした" }));
        }
      }
    };
    const unsubscribe = manager.subscribe({ channel: "agent", op: "event" }, (message) => {
      const event = object(message.payload), sessionRef = object(event.sessionRef);
      if (message.operationId !== subscriptionId) {
        if (sessionRef.backendId === backendId && sessionRef.nativeSessionId === sessionId && event.runId && event.runId !== targetRunId) {
          if (loading) refreshNeeded = true;
          else void resume();
        }
        return;
      }
      if (loading) buffered.push(event);
      else apply(event);
    });
    void resume();
    return () => {
      closed = true;
      if (current.current?.subscriptionId === subscriptionId) current.current = null;
      unsubscribe();
      void manager.request({ channel: "agent", op: "events.detach", operationId: subscriptionId,
        payload: { subscriptionId, ...(runId ? { runId } : {}) } }).catch(() => {});
    };
  }, [manager, backendId, sessionId, generation, scope, retryVersion]);

  const respond = async (request: PendingInput, result: UserInputResponse | { text: string }) => {
    const active = current.current;
    if (generation === null || selected.current !== scope || request.threadId !== sessionId || !active
      || active.scope !== scope || request.runId !== active.runId || request.subscriptionId !== active.subscriptionId) {
      throw new Error("接続を確認してからもう一度送信してください");
    }
    const response = await manager.request({ channel: "agent", op: "action.respond", operationId: active.subscriptionId,
      streamId: request.runId, payload: { runId: request.runId, subscriptionId: active.subscriptionId,
        requestId: request.requestId, decision: "result", result } });
    const payload = object(response.payload);
    const expired = response.op === "error" && payload.code === "action_expired";
    if (!expired && response.op !== "action.response.accepted") throw new Error(String(payload.message || "送信できませんでした"));
    const latest = current.current;
    if (latest?.scope === scope && latest.runId === request.runId) latest.forget(request.requestId);
    if (expired && "itemId" in request) throw new Error("受付が終了しました。内容を確認して再度送信してください。");
  };
  const pending = state.scope === scope ? state.requests : [];
  return { requests: pending.filter((entry) => "questions" in entry),
    replyRequest: pending.find((entry) => "itemId" in entry),
    connected: generation !== null && current.current?.scope === scope,
    error: state.scope === scope ? state.error : undefined, retry: () => setRetryVersion((value) => value + 1), respond };
}
