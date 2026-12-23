import {
  CALENDAR_DYNAMIC_TOOLS_NAMESPACE,
  calendarToolRequestId,
  isAlarmTool,
} from "./calendar-tool-service.mjs";

export function createCalendarRelayService({
  WebSocket,
  sendRelayControl,
  sendRunnerWsEnvelope,
  isEnvelopeClient,
  sendRpcToClient,
  dispatchTool,
}) {
  const rpcIdKey = (id) => typeof id === "number" && Number.isFinite(id)
    ? `n:${id}`
    : (typeof id === "string" ? `s:${id}` : "");
  const isWrite = tool => tool === "alarm_change" || /_(create|update|delete)_event$/.test(tool);
  const toolName = (payload) => {
    if (String(payload?.method || "") !== "item/tool/call") return "";
    const tool = String(payload?.params?.tool || "").trim();
    if (isAlarmTool(payload.params)) return tool;
    return /^calendar_(list_calendars|search_events|get_event|create_event|update_event|delete_event)$/.test(tool) ? tool : "";
  };
  const dynamicItem = (payload) => {
    const item = payload?.params?.item;
    if (!item || typeof item !== "object") return false;
    const tool = String(item.toolName || item.tool?.name || item.tool || item.name || item.function?.name || "").trim();
    return String(item.type || "").toLowerCase() === "dynamictoolcall" && (tool.startsWith("calendar_") || tool.startsWith("alarm_"));
  };
  const error = (code) => ({
    ok: false,
    error: {
      code,
      message: {
        invalid_arguments: "入力内容が正しくありません。",
        device_unavailable: "端末に接続できません。",
        foreground_required: "変更はアプリを開いているときだけ実行できます。",
        result_unknown: "変更結果を確認できません。自動再試行は行いません。",
        request_cancelled: "端末への要求はキャンセルされました。",
      }[code] || "カレンダーの操作に失敗しました。",
      retryable: false,
    },
  });
  const runnerInitiatedResponse = (request, signal) => {
    const tool = toolName(request);
    if (!tool) return { success: false, contentItems: [] };
    const fallback = { success: true, contentItems: [{ type: "inputText", text: JSON.stringify(error(isWrite(tool) ? "foreground_required" : "device_unavailable")) }] };
    return dispatchTool ? Promise.resolve(dispatchTool(request, signal)).then((value) => value ?? fallback) : fallback;
  };
  const rememberClosed = (relay, id) => {
    const key = rpcIdKey(id);
    if (!key) return;
    if (!(relay.calendarClosedRpcIds instanceof Set)) relay.calendarClosedRpcIds = new Set();
    relay.calendarClosedRpcIds.add(key);
    if (relay.calendarClosedRpcIds.size > 512) relay.calendarClosedRpcIds.delete(relay.calendarClosedRpcIds.values().next().value);
  };
  const sendResponse = (relay, request, result) => {
    if (!relay?.upstreamOpen || relay.upstreamWs?.readyState !== WebSocket.OPEN) return;
    relay.upstreamWs.send(JSON.stringify({ id: request.id, result: { success: true, contentItems: [{ type: "inputText", text: JSON.stringify(result) }] } }));
  };
  const sendCancel = (request, reason) => {
    const owner = request.owner;
    if (request.cloud || !owner?.ws) return;
    const payload = {
      appServerRequestId: typeof request.id === "number" ? { type: "number", value: request.id } : { type: "string", value: request.id },
      turnId: request.turnId, requestId: request.requestId, reason,
    };
    if (!isEnvelopeClient(owner.ws)) {
      sendRelayControl(owner.ws, { type: "runner_relay_calendar_request_cancel", payload });
      return;
    }
    sendRunnerWsEnvelope(owner.ws, { channel: "relay", op: "calendar_request_cancel", operationId: owner.operationId, sessionId: owner.sessionId, threadId: owner.threadId, payload });
  };
  const terminate = (relay, request, reason) => {
    if (!request || request.done) return;
    request.done = true;
    request.controller?.abort();
    clearTimeout(request.timer);
    relay.calendarRequests.delete(rpcIdKey(request.id));
    rememberClosed(relay, request.id);
    if (reason === "timeout" || reason === "interrupt") sendCancel(request, reason);
    const write = isWrite(request.tool);
    sendResponse(relay, request, error(request.cloud ? (write ? "result_unknown" : "request_cancelled") : reason === "no_owner" ? (write ? "foreground_required" : "device_unavailable") : reason === "owner_disconnect" ? (write ? "result_unknown" : "device_unavailable") : (reason === "interrupt" ? "request_cancelled" : (write ? "result_unknown" : "device_unavailable"))));
  };
  const setTurnOwner = (relay, owner) => { relay.calendarOwner = owner || null; };
  const terminateOwnerRequests = (relay, ws, reason = "owner_disconnect") => {
    if (relay.calendarOwner?.ws !== ws) return false;
    for (const request of Array.from(relay.calendarRequests?.values?.() || [])) {
      if (!request.cloud) terminate(relay, request, reason);
    }
    relay.calendarOwner = null;
    return true;
  };
  const cleanupRelayState = (relay) => {
    for (const request of relay.calendarRequests?.values?.() || []) {
      request.done = true; request.controller?.abort(); clearTimeout(request.timer);
    }
    relay.calendarRequests?.clear?.();
    relay.calendarClosedRpcIds?.clear?.();
  };
  const handleUpstreamToolCall = (relay, payload, rawData) => {
    const tool = toolName(payload);
    if (!tool) return false;
    const owner = relay.calendarOwner;
    const requestKey = rpcIdKey(payload?.id);
    if (!requestKey || (!isAlarmTool(payload?.params) && payload?.params?.namespace !== CALENDAR_DYNAMIC_TOOLS_NAMESPACE)) {
      sendResponse(relay, { id: payload?.id }, error("invalid_arguments"));
      return true;
    }
    const threadId = String(payload?.params?.threadId || "");
    const turnId = String(payload?.params?.turnId || "");
    const expectedThread = String(relay.threadId || owner?.threadId || "");
    const expectedTurn = String(owner?.turnId || relay.currentTurnId || "");
    if (!threadId || !turnId || !expectedThread || threadId !== expectedThread
      || (expectedTurn ? turnId !== expectedTurn : !relay.turnStarted || relay.turnCompleted)) {
      sendResponse(relay, { id: payload.id }, error("invalid_arguments"));
      return true;
    }
    if (relay.calendarRequests.has(requestKey)) {
      sendResponse(relay, { id: payload?.id }, error("invalid_arguments"));
      return true;
    }
    relay.calendarClosedRpcIds?.delete?.(requestKey);
    const request = {
      id: payload.id,
      requestId: calendarToolRequestId([
        String(payload?.params?.threadId || owner?.threadId || ""),
        turnId,
        String(payload?.params?.callId || ""),
        tool,
      ]),
      tool,
      owner: owner ? { ...owner, turnId } : null,
      cloud: Boolean(dispatchTool),
      controller: new AbortController(),
      turnId,
      done: false,
      timer: null,
    };
    request.timer = setTimeout(() => terminate(relay, request, "timeout"), 30_000);
    relay.calendarRequests.set(requestKey, request);
    const device = () => {
      request.cloud = false;
      if (!owner?.ws || !relay.clients.has(owner.ws)) { terminate(relay, request, "no_owner"); return; }
      clearTimeout(request.timer);
      request.timer = setTimeout(() => terminate(relay, request, "timeout"),
        isWrite(tool) ? 125_000 : 30_000);
      sendRpcToClient(relay, owner.ws, String(rawData), undefined, {
        operationId: owner.operationId, sessionId: owner.sessionId,
      });
    };
    if (!dispatchTool) device();
    else void Promise.resolve().then(() => dispatchTool(payload, request.controller.signal)).then((result) => {
      if (request.done) return;
      if (result == null) { device(); return; }
      request.done = true; clearTimeout(request.timer);
      relay.calendarRequests.delete(requestKey); rememberClosed(relay, request.id);
      if (relay.upstreamOpen && relay.upstreamWs?.readyState === WebSocket.OPEN) {
        relay.upstreamWs.send(JSON.stringify({ id: request.id, result }));
      }
    }).catch(() => { if (!request.done) terminate(relay, request, "interrupt"); });
    return true;
  };
  const handleClientResponse = (relay, payload, rawData, isBinary, client) => {
    const request = relay.calendarRequests?.get?.(rpcIdKey(payload?.id));
    if (request) {
      if (request.cloud) return true;
      const owner = request.owner;
      const ownerMatches = owner?.ws === client.ws
        && owner.operationId === client.operationId
        && owner.sessionId === client.sessionId
        && owner.threadId === (client.threadId || owner.threadId)
        && (!client.turnId || owner.turnId === client.turnId);
      if (!ownerMatches || typeof payload?.method === "string") return true;
      request.done = true;
      clearTimeout(request.timer);
      relay.calendarRequests.delete(rpcIdKey(request.id));
      rememberClosed(relay, request.id);
      if (relay.upstreamOpen && relay.upstreamWs?.readyState === WebSocket.OPEN) {
        relay.upstreamWs.send(rawData, { binary: isBinary });
      }
      return true;
    }
    return !payload?.method && relay.calendarClosedRpcIds?.has?.(rpcIdKey(payload?.id));
  };
  const handleClientTurnLifecycle = (relay, meta, client) => {
    if (meta?.method === "turn/start") {
      relay.turnStarted = true;
      relay.turnCompleted = false;
      setTurnOwner(relay, client?.ws ? {
        ws: client.ws,
        operationId: client.operationId,
        sessionId: client.sessionId,
        threadId: meta.threadId || client.threadId || relay.threadId || "",
        turnId: "",
      } : null);
    }
    if (meta?.method === "turn/interrupt") {
      for (const request of Array.from(relay.calendarRequests?.values?.() || [])) {
        terminate(relay, request, "interrupt");
      }
    }
  };
  return {
    rpcIdKey,
    dynamicItem,
    runnerInitiatedResponse,
    terminate,
    terminateOwnerRequests,
    cleanupRelayState,
    handleUpstreamToolCall,
    handleClientResponse,
    handleClientTurnLifecycle,
  };
}
