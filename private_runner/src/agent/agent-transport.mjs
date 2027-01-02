import { requireRunnerAuthentication, RUNNER_AUTHENTICATION } from "../runner-login-http.mjs";
import { createHash } from "node:crypto";
import {
  AGENT_EVENT_TYPES,
  AGENT_PROTOCOL_VERSION,
  SESSION_LIST_BATCH_MAX_DIRECTORIES,
  SESSION_LIST_BATCH_MAX_BYTES,
  SESSION_CHILD_COUNTS_MAX_PARENTS,
  AGENT_TERMINAL_EVENT_TYPES,
  serializeAgentError,
} from "./agent-protocol.mjs";

export function createAgentHttpHandler({
  service,
  json,
  normalizeSessionListLimit,
  normalizeSessionMessagesLimit,
  readJsonBody,
  workspaceAdmission,
  subjectId = "runner-token",
  activity,
}) {

  return async function handleAgentHttp(req, res, reqUrl, pathname) {
    if (activity && req[RUNNER_AUTHENTICATION] && pathname.startsWith("/agent/")
      && pathname !== "/agent/session-mode") {
      const backendId = String(reqUrl.searchParams.get("backendId") || "").trim();
      const nativeSessionId = String(reqUrl.searchParams.get("sessionId") || "").trim();
      try { activity.observeHttp(req, res, { label: pathname.includes("history") || pathname.includes("conversation")
        ? "取得中" : pathname.includes("workspaces") || pathname.includes("sessions") ? "一覧を取得中" : "処理中",
      ...(backendId && nativeSessionId ? { sessionRef: { backendId, nativeSessionId } } : {}) }); } catch {}
    }
    if (req.method === "GET" && pathname === "/agent/backends/status") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      try {
        json(res, 200, {
          protocolVersion: AGENT_PROTOCOL_VERSION,
          backends: await service.getStatuses(),
        });
      } catch (error) {
        json(res, 503, { error: serializeAgentError(error) });
      }
      return true;
    }
    if (req.method === "GET" && pathname === "/agent/sessions") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      try {
        json(res, 200, await service.listSessions({
          backendId: String(reqUrl.searchParams.get("backendId") || "").trim(),
          cwd: String(reqUrl.searchParams.get("cwd") || "").trim(),
          cursor: String(reqUrl.searchParams.get("cursor") || "").trim(),
          limit: normalizeSessionListLimit(reqUrl.searchParams.get("limit")),
          ...(reqUrl.searchParams.get("includeSubagents") === "false" ? { includeSubagents: false } : {}),
        }, { subjectId }));
      } catch (error) {
        json(res, error?.code === "backend_unavailable" ? 404 : 400, { error: serializeAgentError(error) });
      }
      return true;
    }
    if (req.method === "GET" && pathname === "/agent/session-history/search") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      try {
        json(res, 200, await service.searchConversationHistory({
          query: reqUrl.searchParams.get("query"),
          cwds: reqUrl.searchParams.getAll("cwd"),
          backendId: reqUrl.searchParams.get("backendId"),
          cursor: reqUrl.searchParams.get("cursor"),
          limit: reqUrl.searchParams.get("limit"),
          order: reqUrl.searchParams.get("order"),
          since: reqUrl.searchParams.get("since"),
        }, { subjectId }));
      } catch (error) {
        json(res, error?.code === "backend_unavailable" ? 404 : 400, { error: serializeAgentError(error) });
      }
      return true;
    }
    if (req.method === "GET" && pathname === "/agent/session-conversation") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      const backendId = String(reqUrl.searchParams.get("backendId") || "").trim();
      try {
        json(res, 200, await service.readConversationHistory({
          sessionRef: {
            backendId,
            nativeSessionId: reqUrl.searchParams.get("sessionId"),
          },
          cursor: reqUrl.searchParams.get("cursor"),
          limit: reqUrl.searchParams.get("limit"),
        }, { subjectId }));
      } catch (error) {
        json(res, error?.code === "session_not_found" ? 404 : 400, {
          error: serializeAgentError(error, backendId),
        });
      }
      return true;
    }
    if (req.method === "GET" && pathname === "/agent/session-history") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      const backendId = String(reqUrl.searchParams.get("backendId") || "").trim();
      try {
        json(res, 200, await service.readHistory({
          sessionRef: {
            backendId,
            nativeSessionId: String(reqUrl.searchParams.get("sessionId") || "").trim(),
          },
          cursor: String(reqUrl.searchParams.get("cursor") || "").trim(),
          sinceCursor: String(reqUrl.searchParams.get("sinceCursor") || "").trim(),
          limit: normalizeSessionMessagesLimit(reqUrl.searchParams.get("limit")),
        }, { subjectId }));
      } catch (error) {
        json(res, error?.code === "session_not_found" ? 404 : 400, {
          error: serializeAgentError(error, backendId),
        });
      }
      return true;
    }
    if (req.method === "GET" && pathname === "/agent/workspaces") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      try {
        json(res, 200, { workspaces: await workspaceAdmission.list(subjectId) });
      } catch (error) {
        json(res, 400, { error: serializeAgentError(error) });
      }
      return true;
    }
    if (req.method === "POST" && pathname === "/agent/workspaces/prepare") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      try {
        const body = await readJsonBody(req, 16 * 1024);
        json(res, 200, await workspaceAdmission.prepare(subjectId, body?.path));
      } catch (error) {
        json(res, 400, { error: serializeAgentError(error) });
      }
      return true;
    }
    if (req.method === "POST" && pathname === "/agent/workspaces/confirm") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      try {
        const body = await readJsonBody(req, 8 * 1024);
        json(res, 200, { workspace: await workspaceAdmission.confirm(subjectId, body?.requestId) });
      } catch (error) {
        json(res, 400, { error: serializeAgentError(error) });
      }
      return true;
    }
    if (req.method === "POST" && pathname === "/agent/workspaces/revoke") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      try {
        const body = await readJsonBody(req, 16 * 1024);
        const workspace = await workspaceAdmission.revoke(subjectId, body?.canonicalRoot);
        json(res, workspace ? 200 : 404, workspace ? { workspace } : { error: "workspace_not_found" });
      } catch (error) {
        json(res, 400, { error: serializeAgentError(error) });
      }
      return true;
    }
    if (req.method === "POST" && pathname === "/agent/session-mode") {
      if (!requireRunnerAuthentication(req, res, json)) return true;
      try {
        const body = await readJsonBody(req, 16 * 1024);
        try { activity?.observeHttp(req, res, { label: "切替中", sessionRef: body?.sessionRef }); } catch {}
        json(res, 200, await service.handoffSession(body));
      } catch (error) {
        json(res, 409, { error: serializeAgentError(error) });
      }
      return true;
    }
    return false;
  };
}

export function createAgentWsConnection({ service, ws, sendEnvelope, subjectId, workspaceAdmission, activity, displayCaller = "", appControl }) {
  const subscriptions = new Map();

  function sendError(message, error) {
    sendEnvelope(ws, {
      channel: "agent",
      op: "error",
      requestId: message.requestId || "",
      operationId: message.operationId || "",
      streamId: message.streamId || "",
      payload: serializeAgentError(error),
    });
  }

  function sendEvent(subscriptionId, event) {
    sendEnvelope(ws, {
      channel: "agent",
      op: "event",
      operationId: subscriptionId,
      streamId: event.runId,
      sessionId: event.sessionRef?.nativeSessionId || "",
      seq: event.sequence,
      payload: event,
    });
    if (AGENT_TERMINAL_EVENT_TYPES.has(event.type)) {
      queueMicrotask(() => {
        subscriptions.get(subscriptionId)?.subscription.unsubscribe();
        subscriptions.delete(subscriptionId);
      });
    }
  }

  function attach(subscriptionId, runId, afterSequence = 0, actionConsumer = "all") {
    const previous = subscriptions.get(subscriptionId);
    const actionConsumerId = previous?.actionConsumerId || { ws, subscriptionId };
    const subscription = service.subscribe(runId, {
      afterSequence,
      actionConsumerId,
      actionScope: ["approval", "user_input"].includes(actionConsumer) ? actionConsumer : "all",
      onEvent: (event) => sendEvent(subscriptionId, event),
    }, { subjectId });
    subscriptions.set(subscriptionId, { actionConsumerId, subscription });
    previous?.subscription.unsubscribe();
    return subscription;
  }

  function payloadObject(message) {
    return message.payload && typeof message.payload === "object" && !Array.isArray(message.payload)
      ? message.payload
      : {};
  }

  function runIdFrom(message, payload) {
    return String(message.streamId || payload.runId || "").trim();
  }

  function subscriptionIdFrom(message, payload, runId = "") {
    return String(payload.subscriptionId || message.operationId || runId).trim();
  }

  function handleMessage(message) {
    if (message.channel !== "agent") return false;
    if (message.op === "agent.hello") {
      void service.getStatuses().then((backends) => {
        const metadata = {
          protocolVersion: AGENT_PROTOCOL_VERSION,
          supportedProtocolVersions: [AGENT_PROTOCOL_VERSION],
          sessionChildCounts: { maxParents: SESSION_CHILD_COUNTS_MAX_PARENTS },
          sessionListBatch: { maxDirectories: SESSION_LIST_BATCH_MAX_DIRECTORIES, maxBytes: SESSION_LIST_BATCH_MAX_BYTES },
          operations: [
            "turn.start", "voice.open", "voice.status", "voice.history", "voice.turn.interrupt", "voice.session-reset.respond", "voice.task-checklist.complete.respond", "voice.settings", "voice.settings.update", "voice.learning.status", "voice.learning.read", "voice.learning.configure", "voice.learning.usage", "voice.learning.price.configure", "voice.learning.decide", "voice.learning.change", "voice.learning.correct", "voice.learning.correction.cancel", "voice.learning.forget", "voice.learning.proposal", "voice.learning.delivery", "voice.learning.retry", "voice.memory.clear", "voice.messages.clear", "voice.orchestrators.list", "voice.orchestrators.select", "voice.orchestrators.create", "voice.orchestrators.update", "voice.orchestrators.delete", "voice.approval.decision", "voice.userInput.respond", "turn.interrupt", "action.claim", "action.respond", "events.resume", "events.detach", "session.handoff",
            "session.compact", "sessions.list", "sessions.list.batch", "sessions.children.count", "sessions.active-count", "history.read", "history.search", "conversation.read",
            "workspaces.list", "workspace.prepare", "workspace.confirm", "workspace.revoke",
          ],
          events: Array.from(AGENT_EVENT_TYPES),
          backends: backends.map(({ readiness, available, auth, ...metadata }) => metadata),
        };
        const etag = createHash("sha256").update(JSON.stringify(metadata)).digest("hex");
        const dynamic = backends.map(({ backendId, readiness, available, auth }) => ({ backendId, readiness, available, auth }));
        const conditional = payloadObject(message).ifNoneMatch === etag;
        sendEnvelope(ws, { channel: "agent", op: "agent.ready", requestId: message.requestId || "",
          payload: conditional ? { protocolVersion: AGENT_PROTOCOL_VERSION, etag, notModified: true, backends: dynamic }
            : { ...metadata, etag, backends },
        });
      }).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "turn.start") {
      const payload = payloadObject(message);
      let pendingId = "";
      try { pendingId = activity?.startRunRequest(displayCaller, payload.sessionRef) || ""; } catch {}
      void service.startTurn({
        ...payload,
        clientOperationId: payload.clientOperationId || message.operationId,
      }, { subjectId, regularChat: true, acceptAppControl: appControl?.captureTurn(ws, payload.appControlOrigin,
        payload.desktopUnlock === true ? subscriptionIdFrom(message, payload) : "") }).then((run) => {
        try { activity?.observeRun({ runId: run.runId, caller: displayCaller, sessionRef: payload.sessionRef,
          service, subjectId, result: run.result, pendingId }); } catch {}
        if (run.result) {
          sendEnvelope(ws, {
            channel: "agent",
            op: "turn.result",
            requestId: message.requestId || "",
            operationId: message.operationId || "",
            streamId: run.runId,
            payload: run.result,
          });
        } else {
          const subscriptionId = subscriptionIdFrom(message, payload, run.runId);
          const subscription = attach(
            subscriptionId,
            run.runId,
            0,
            String(payload.actionConsumer || "all"),
          );
          sendEnvelope(ws, {
            channel: "agent",
            op: "turn.accepted",
            requestId: message.requestId || "",
            operationId: message.operationId || "",
            streamId: run.runId,
            payload: {
              runId: run.runId,
              queued: run.queued === true,
              replayTruncated: subscription.replayTruncated,
              replayFromSequence: subscription.replayFromSequence,
              activeActions: subscription.activeActions,
            },
          });
        }
      }).catch((error) => {
        try { if (pendingId) activity?.finishRunRequest(pendingId, "failed"); } catch {}
        sendError(message, error);
      });
      return true;
    }
    if (message.op === "events.resume") {
      const payload = payloadObject(message);
      try {
        const requestedRunId = runIdFrom(message, payload);
        const subscriptionId = subscriptionIdFrom(message, payload, requestedRunId);
        const activeRun = requestedRunId
          ? { runId: requestedRunId }
          : service.getActiveRun(payload.sessionRef, { subjectId });
        if (!activeRun) {
          subscriptions.get(subscriptionId)?.subscription.unsubscribe();
          subscriptions.delete(subscriptionId);
          sendEnvelope(ws, {
            channel: "agent",
            op: "events.resumed",
            requestId: message.requestId || "",
            operationId: message.operationId || "",
            payload: { active: false, activeActions: [] },
          });
          return true;
        }
        const runId = activeRun.runId;
        const expectedRunId = String(payload.expectedRunId || "").trim();
        const runChanged = Boolean(expectedRunId && expectedRunId !== runId);
        const afterSequence = runChanged ? 0 : Number(message.seq || payload.afterSequence || 0);
        const subscription = attach(
          subscriptionId,
          runId,
          afterSequence,
          String(payload.actionConsumer || "all"),
        );
        sendEnvelope(ws, {
          channel: "agent",
          op: "events.resumed",
          requestId: message.requestId || "",
          operationId: message.operationId || "",
          streamId: runId,
          payload: {
            active: true,
            runId,
            runChanged,
            latestSequence: subscription.latestSequence,
            replayTruncated: subscription.replayTruncated,
            replayFromSequence: subscription.replayFromSequence,
            activeActions: subscription.activeActions,
          },
        });
      } catch (error) {
        sendError(message, error);
      }
      return true;
    }
    if (message.op === "events.detach") {
      const payload = payloadObject(message);
      const subscriptionId = subscriptionIdFrom(message, payload);
      const entry = subscriptions.get(subscriptionId);
      if (entry) {
        entry.subscription.unsubscribe();
        subscriptions.delete(subscriptionId);
      }
      sendEnvelope(ws, {
        channel: "agent",
        op: "events.detached",
        requestId: message.requestId || "",
        operationId: subscriptionId,
        payload: { detached: Boolean(entry) },
      });
      return true;
    }
    if (message.op === "turn.interrupt") {
      const payload = payloadObject(message);
      const runId = runIdFrom(message, payload);
      void service.interrupt(runId, { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "turn.interrupt.accepted",
        requestId: message.requestId || "",
        streamId: runId,
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "action.respond") {
      const payload = payloadObject(message);
      const runId = runIdFrom(message, payload);
      const subscriptionId = subscriptionIdFrom(message, payload, runId);
      const actionConsumerId = subscriptions.get(subscriptionId)?.actionConsumerId;
      void service.respondToAction({
        runId,
        requestId: payload.requestId,
        decision: payload.decision,
        result: payload.result,
      }, { subjectId, actionConsumerId }).then(() => sendEnvelope(ws, {
        channel: "agent",
        op: "action.response.accepted",
        requestId: message.requestId || "",
        streamId: runId,
        payload: { requestId: String(payload.requestId || "") },
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "action.claim") {
      const payload = payloadObject(message);
      const runId = runIdFrom(message, payload);
      const subscriptionId = subscriptionIdFrom(message, payload, runId);
      const actionConsumerId = subscriptions.get(subscriptionId)?.actionConsumerId;
      void service.claimAction({
        runId,
        requestId: payload.requestId,
      }, { subjectId, actionConsumerId }).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "action.claim.accepted",
        requestId: message.requestId || "",
        streamId: runId,
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "session.handoff") {
      const payload = payloadObject(message);
      void service.handoffSession(payload).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "session.handoff.completed",
        requestId: message.requestId || "",
        sessionId: result.sessionRef.nativeSessionId,
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "session.compact") {
      const payload = payloadObject(message);
      void service.compactSession(payload, { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "session.compact.completed",
        requestId: message.requestId || "",
        sessionId: result.sessionRef.nativeSessionId,
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "sessions.list.batch") {
      void service.listSessionsBatch(payloadObject(message), { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent", op: "sessions.list.batch.result", requestId: message.requestId || "", payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "sessions.list") {
      const payload = payloadObject(message);
      void service.listSessions(payload, { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "sessions.list.result",
        requestId: message.requestId || "",
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "sessions.children.count") {
      void service.countSessionChildren(payloadObject(message), { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent", op: "sessions.children.count.result", requestId: message.requestId || "", payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "sessions.active-count") {
      void service.countActiveSessions(payloadObject(message), { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "sessions.active-count.result",
        requestId: message.requestId || "",
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "history.read") {
      const payload = payloadObject(message);
      void service.readHistory(payload, { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "history.read.result",
        requestId: message.requestId || "",
        sessionId: String(payload?.sessionRef?.nativeSessionId || ""),
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "history.search") {
      const payload = payloadObject(message);
      void service.searchConversationHistory(payload, { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "history.search.result",
        requestId: message.requestId || "",
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "conversation.read") {
      const payload = payloadObject(message);
      void service.readConversationHistory(payload, { subjectId }).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "conversation.read.result",
        requestId: message.requestId || "",
        sessionId: String(payload?.sessionRef?.nativeSessionId || ""),
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "workspaces.list") {
      void workspaceAdmission.list(subjectId).then((workspaces) => sendEnvelope(ws, {
        channel: "agent",
        op: "workspaces.list.result",
        requestId: message.requestId || "",
        payload: { workspaces },
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "workspace.prepare") {
      const payload = payloadObject(message);
      void workspaceAdmission.prepare(subjectId, payload.path).then((result) => sendEnvelope(ws, {
        channel: "agent",
        op: "workspace.prepare.result",
        requestId: message.requestId || "",
        payload: result,
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "workspace.confirm") {
      const payload = payloadObject(message);
      void workspaceAdmission.confirm(subjectId, payload.requestId).then((workspace) => sendEnvelope(ws, {
        channel: "agent",
        op: "workspace.confirm.result",
        requestId: message.requestId || "",
        payload: { workspace },
      })).catch((error) => sendError(message, error));
      return true;
    }
    if (message.op === "workspace.revoke") {
      const payload = payloadObject(message);
      void workspaceAdmission.revoke(subjectId, payload.canonicalRoot).then((workspace) => sendEnvelope(ws, {
        channel: "agent",
        op: "workspace.revoke.result",
        requestId: message.requestId || "",
        payload: { workspace },
      })).catch((error) => sendError(message, error));
      return true;
    }
    return false;
  }

  return {
    handleMessage,
    detach() {
      for (const entry of subscriptions.values()) entry.subscription.unsubscribe();
      subscriptions.clear();
    },
  };
}
