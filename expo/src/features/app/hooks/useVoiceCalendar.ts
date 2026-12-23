import { useEffect, useSyncExternalStore } from "react";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import { parseCalendarToolCall, type createCalendarToolHandler } from "../../calendar/calendarToolHandler";
import { calendarError, CALENDAR_DYNAMIC_TOOLS_NAMESPACE, CALENDAR_READ_TOOL_NAMES } from "../../calendar/calendarToolSpecs";

export function useVoiceCalendar(
  manager: RunnerWebSocketManager,
  handler: ReturnType<typeof createCalendarToolHandler>,
) {
  const connected = useSyncExternalStore(manager.subscribeSnapshot,
    () => manager.getSnapshot().connected, () => manager.getSnapshot().connected);

  useEffect(() => {
    if (!connected) return;
    const pending = new Map<string, { operationId: string; controller: AbortController }>();
    const unsubscribeRequest = manager.subscribe({ channel: "agent", op: "voice.calendar.request" }, (message) => {
      const payload = message.payload as Record<string, unknown> | undefined;
      const params = payload?.params as Record<string, unknown> | undefined;
      const requestId = String(payload?.requestId || "");
      const operationId = String(message.operationId || "");
      const startedAtMs = payload?.startedAtMs;
      const deadline = typeof startedAtMs === "number" ? startedAtMs + (params?.tool === "alarm_change" ? 125_000 : 30_000) : 0;
      if (!requestId || !operationId || pending.has(requestId)
        || typeof startedAtMs !== "number" || !Number.isFinite(startedAtMs)
        || Date.now() >= deadline) return;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), deadline - Date.now());
      pending.set(requestId, { operationId, controller });
      void (async () => {
        let result;
        try {
          const call = await parseCalendarToolCall({ id: requestId, method: payload?.method, params });
          if (pending.get(requestId)?.controller !== controller) return;
          if (call?.namespace === "alarms" && (call.tool === "alarm_list" || call.tool === "alarm_change")) {
            result = await handler.handle(call, controller.signal);
          } else {
            result = call?.namespace === CALENDAR_DYNAMIC_TOOLS_NAMESPACE && CALENDAR_READ_TOOL_NAMES.some((name) => name === call.tool)
              ? await handler.handle(call) : calendarError("invalid_arguments");
          }
        } catch {
          result = calendarError(params?.namespace === "alarms" ? "alarm_failed" : "calendar_api_failed");
        }
        if (pending.get(requestId)?.controller !== controller || Date.now() >= deadline) return;
        await manager.request({ channel: "agent", op: "voice.calendar.respond", operationId,
          payload: { requestId, result } }, { timeoutMs: 30_000 });
      })().catch(() => undefined).finally(() => {
        clearTimeout(timer);
        if (pending.get(requestId)?.controller === controller) pending.delete(requestId);
      });
    });
    const unsubscribeResolved = manager.subscribe({ channel: "agent", op: "voice.calendar.resolved" }, (message) => {
      const requestId = String((message.payload as { requestId?: string })?.requestId || "");
      const entry = pending.get(requestId);
      if (entry && entry.operationId === message.operationId) {
        entry.controller.abort();
        pending.delete(requestId);
      }
    });
    return () => {
      unsubscribeRequest();
      unsubscribeResolved();
      for (const entry of pending.values()) entry.controller.abort();
      pending.clear();
    };
  }, [manager, handler, connected]);
}
