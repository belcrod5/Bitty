import { requireRunnerAuthentication, RUNNER_AUTHENTICATION } from "./runner-login-http.mjs";
import { randomUUID } from "node:crypto";

const TTL = 15 * 60_000;
const TURN_HANDOFF_MS = 30_000;
const LIMIT = 2048;
const MAX_SURFACES = 32;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const text = (value, max = 256) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value);
const generation = (value) => Number.isSafeInteger(value) && value >= 0;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const failure = (code, httpStatus = 400) => Object.assign(new Error(code), { code, httpStatus });
const keys = (value, allowed) => record(value) && Object.keys(value).every((key) => allowed.includes(key));
const observedStates = new Set(["stopped", "waiting", "starting", "recording", "unknown"]);
const resultStatuses = new Set(["applied", "already_applied", "pending", "target_not_found", "target_busy", "draft_conflict", "stale_origin", "owner_changed", "client_background", "permission_required", "capability_unsupported", "failed"]);

export function normalizeAppControlTarget(value, { allowUnresolved = false } = {}) {
  if (keys(value, ["kind", "orchestratorId"]) && value.kind === "orchestrator" && text(value.orchestratorId)) {
    return { kind: "orchestrator", orchestratorId: value.orchestratorId };
  }
  if (keys(value, ["kind", "sessionRef", "cwd"]) && value.kind === "session"
    && keys(value.sessionRef, ["backendId", "nativeSessionId"])
    && ["codex", "claude"].includes(value.sessionRef.backendId)
    && (text(value.sessionRef.nativeSessionId) || (allowUnresolved && value.sessionRef.nativeSessionId === null))
    && text(value.cwd, 4096) && value.cwd.startsWith("/")) {
    return { kind: "session", sessionRef: { backendId: value.sessionRef.backendId,
      nativeSessionId: value.sessionRef.nativeSessionId }, cwd: value.cwd };
  }
  throw failure("invalid_target");
}

// Only the active agent run knows this ID. No device, voice or browser control is registered.
export function createBoardAttentionContext() {
  const id = `ctx_${randomUUID()}`;
  return {
    id,
    instruction: `Bitty app controlContext: ${id}. This context is only for board-attention via bitty-session-orchestrator when requested or urgent. Never reuse references from earlier turns.`,
  };
}

export function createAppControlService({ sendEnvelope, validateTarget, isSessionActive, now = Date.now, epoch = randomUUID() } = {}) {
  const connections = new Map();
  const contexts = new Map();
  const operations = new Map();
  // Keep monitoring the original connection after the ordinary control grant
  // expires. An unlocked desktop has its own deadline and grants no other access.
  function monitoringExpired(ctx) {
    return now() >= ctx.expiresMs && (!ctx.desktopSession || ctx.desktopSession.aborted);
  }
  function controlContext(subjectId, id) {
    const ctx = contexts.get(id);
    if (!ctx || ctx.subjectId !== subjectId || now() >= ctx.expiresMs) throw failure("context_expired", 410);
    return ctx;
  }
  function prune() {
    for (const [id, op] of operations) {
      if (op.finishedAt && now() - op.finishedAt >= TTL) operations.delete(id);
    }
    for (const [id, ctx] of contexts) {
      if (monitoringExpired(ctx) || (ctx.invalid && now() - ctx.invalidAt >= TTL)) contexts.delete(id);
    }
  }
  function invalidate(ctx, reason) {
    if (!ctx.invalid) { ctx.invalid = reason; ctx.invalidAt = now(); ctx.development?.abort(reason); }
  }
  function connectionStatus(ctx) {
    if (monitoringExpired(ctx)) return "context_expired";
    if (ctx.invalid) return ctx.invalid;
    const conn = connections.get(ctx.ws);
    if (!conn || conn.connectionGeneration !== ctx.origin.connectionGeneration) return "client_offline";
    if (!conn.foreground) return "client_background";
    return "ready";
  }
  function contextStatus(ctx) {
    if (now() >= ctx.expiresMs) return "context_expired";
    const status = connectionStatus(ctx);
    if (status !== "ready") return status;
    if (ctx.voiceInvalid) return ctx.voiceInvalid;
    const conn = connections.get(ctx.ws);
    const surface = conn.surfaces.get(ctx.origin.surfaceId);
    if (!surface || surface.generation !== ctx.origin.ownerGeneration) return "owner_changed";
    if (!same(surface.target, ctx.origin.target)) {
      if (ctx.resolvingTarget && surface.target.kind === "session" && surface.target.sessionRef.nativeSessionId === null
        && surface.target.sessionRef.backendId === ctx.origin.target.sessionRef.backendId && surface.target.cwd === ctx.origin.target.cwd) {
        return "pending_session_resolution";
      }
      return "stale_origin";
    }
    ctx.resolvingTarget = false;
    return "ready";
  }
  function chatStatus(ctx, chat = connections.get(ctx.ws)?.chats.get(ctx.origin.chatId)) {
    const status = connectionStatus(ctx);
    if (status !== "ready") return status;
    if (!ctx.origin.chatId) return "capability_unsupported";
    if (!chat || chat.generation !== ctx.origin.chatGeneration) return "owner_changed";
    if (!same(chat.target, ctx.origin.target)) {
      return "stale_origin";
    }
    return "ready";
  }
  function publicResult(op) { return { operationId: op.id, expiresAt: new Date(op.expiresMs).toISOString(), ...op.result }; }
  function finish(op, result) {
    clearTimeout(op.timer);
    op.result = result;
    op.finishedAt = now();
    op.resolveFinished?.();
  }
  function cancel(op, reason) {
    if (op.finishedAt) return;
    const conn = connections.get(op.ws);
    try {
      if (conn && conn.connectionGeneration === op.connectionGeneration) {
        sendEnvelope(op.ws, { channel: "control", op: "app.control.cancel", operationId: op.id,
          payload: { connectionGeneration: op.connectionGeneration, reason: "deadline_exceeded" } });
      }
    } catch { /* A closed socket cannot receive cancellation; retain an unknown observation. */ }
    finish(op, { status: reason, observed: "unknown" });
  }
  function disconnect(ws) {
    connections.delete(ws);
    for (const ctx of contexts.values()) if (ctx.ws === ws) invalidate(ctx, "client_offline");
    for (const op of operations.values()) if (op.ws === ws && !op.finishedAt) finish(op, { status: "client_offline", observed: "unknown" });
  }
  function handleMessage(ws, message, authentication) {
    if (message.channel !== "control" || !message.op.startsWith("app.control.")) return false;
    const payload = message.payload;
    try {
      if (message.op === "app.control.register") {
        if (!keys(payload, ["version", "clientInstanceId"]) || payload.version !== 1 || !text(payload.clientInstanceId)) throw failure("capability_unsupported");
        if (!connections.has(ws) && connections.size >= LIMIT) throw failure("capacity_exceeded");
        disconnect(ws);
        const conn = { clientInstanceId: payload.clientInstanceId, connectionGeneration: randomUUID(), foreground: false, backgroundCount: 0, surfaces: new Map(), chats: new Map(),
          authentication: authentication?.local === false ? authentication : null };
        connections.set(ws, conn);
        sendEnvelope(ws, { channel: "control", op: "app.control.register.result", requestId: message.requestId || "",
          payload: { version: 1, connectionGeneration: conn.connectionGeneration, epoch } });
        return true;
      }
      const conn = connections.get(ws);
      if (!conn || payload?.connectionGeneration !== conn.connectionGeneration) throw failure("stale_origin");
      if (message.op === "app.control.update") {
        if (!keys(payload, ["connectionGeneration", "foreground", "surfaces", "chats", "computerVisible"]) || typeof payload.foreground !== "boolean"
          || (payload.computerVisible !== undefined && typeof payload.computerVisible !== "boolean")
          || !Array.isArray(payload.surfaces) || payload.surfaces.length > MAX_SURFACES
          || (payload.chats !== undefined && (!Array.isArray(payload.chats) || payload.chats.length > MAX_SURFACES))) throw failure("invalid_snapshot");
        const surfaces = new Map();
        for (const surface of payload.surfaces) {
          if (!keys(surface, ["surfaceId", "generation", "target", "desired", "observed"]) || !text(surface.surfaceId)
            || !generation(surface.generation) || !["stopped", "listening"].includes(surface.desired)
            || !observedStates.has(surface.observed) || surfaces.has(surface.surfaceId)) throw failure("invalid_snapshot");
          surfaces.set(surface.surfaceId, { ...surface, target: normalizeAppControlTarget(surface.target, { allowUnresolved: true }) });
        }
        const chats = new Map();
        for (const chat of payload.chats || []) {
          if (!keys(chat, ["chatId", "generation", "target"]) || !text(chat.chatId) || !generation(chat.generation)
            || chats.has(chat.chatId)) throw failure("invalid_snapshot");
          chats.set(chat.chatId, { ...chat, target: normalizeAppControlTarget(chat.target, { allowUnresolved: true }) });
        }
        // The client can close the popup while awaiting session.handoff before turn.start.
        // Preserve only the latest removed chats, never a general control grant.
        if (!conn.foreground || !payload.foreground) delete conn.closedChats;
        else {
          const removed = [...conn.chats.values()].filter((chat) => !chats.has(chat.chatId));
          if (removed.length) conn.closedChats = { removed, expiresMs: now() + TURN_HANDOFF_MS };
        }
        conn.foreground = payload.foreground;
        conn.computerVisible = payload.computerVisible === true;
        conn.surfaces = surfaces;
        conn.chats = chats;
        if (!conn.foreground) {
          conn.backgroundCount++;
          for (const op of operations.values()) if (op.ws === ws && !op.finishedAt) cancel(op, "client_background");
        }
        for (const ctx of contexts.values()) {
          if (ctx.ws !== ws || ctx.invalid) continue;
          const common = connectionStatus(ctx);
          if (common !== "ready") { invalidate(ctx, common); continue; }
          if (ctx.development && !ctx.desktopSubscriptionId && chatStatus(ctx) !== "ready") ctx.development.abort();
          const voice = contextStatus(ctx);
          if (voice !== "ready" && voice !== "pending_session_resolution") ctx.voiceInvalid = voice;
        }
      } else if (message.op === "app.control.result") {
        const op = operations.get(message.operationId);
        if (!op || op.ws !== ws || op.connectionGeneration !== conn.connectionGeneration || (op.finishedAt && op.result.status !== "operation_status_unknown")) return true;
        if (!keys(payload, ["connectionGeneration", "status", "generation", "desired", "observed", "target", "reason"])
          || !resultStatuses.has(payload.status) || (payload.generation !== undefined && !generation(payload.generation))
          || (payload.desired !== undefined && !["stopped", "listening"].includes(payload.desired))
          || (payload.observed !== undefined && !observedStates.has(payload.observed))
          || (payload.reason !== undefined && !text(payload.reason))) throw failure("invalid_result");
        const { connectionGeneration, ...result } = payload;
        if (result.target) result.target = normalizeAppControlTarget(result.target);
        if (["applied", "already_applied"].includes(result.status)) {
          if (!generation(result.generation) || result.generation < op.expectedGeneration) throw failure("invalid_result");
          if (op.action === "stop" && (result.desired !== "stopped" || result.observed !== "stopped" || !same(result.target, op.originTarget))) throw failure("invalid_result");
          if (op.action === "handoff" && (result.desired !== "listening" || result.observed !== "recording" || !same(result.target, op.target))) throw failure("invalid_result");
        }
        if (result.status === "pending" && !op.finishedAt) op.result = result;
        else if (result.status === "pending") return true;
        else finish(op, result);
      } else throw failure("unsupported_operation");
    } catch (error) {
      sendEnvelope(ws, { channel: "control", op: "app.control.error", requestId: message.requestId || "", operationId: message.operationId || "",
        payload: { status: error.code || "failed" } });
    }
    return true;
  }
  // Admission awaits the backend. Keep the attested chat from receipt of turn.start,
  // but never carry it across backgrounding or a new connection generation.
  function captureTurn(ws, rawOrigin, subscriptionId) {
    if (!rawOrigin?.chatId || !text(subscriptionId)) return (options) => acceptTurn(ws, rawOrigin, options);
    const conn = connections.get(ws);
    if (!conn?.foreground) return null;
    const current = conn.chats.get(rawOrigin.chatId);
    const chat = current || (conn.closedChats && now() < conn.closedChats.expiresMs
      && conn.closedChats.removed.find((entry) => entry.chatId === rawOrigin.chatId));
    const desktop = { chat, closed: !current, subscriptionId, backgroundCount: conn.backgroundCount };
    return (options) => acceptTurn(ws, rawOrigin, options, desktop);
  }
  function acceptTurn(ws, rawOrigin, { target, callerOperationId, subjectId, deferActivation = false }, desktop) {
    if (!rawOrigin) return null;
    prune();
    if (contexts.size >= LIMIT) return null;
    const conn = connections.get(ws);
    if (!conn || !keys(rawOrigin, ["clientInstanceId", "connectionGeneration", "surfaceId", "ownerGeneration", "target", "chatId", "chatGeneration"])
      || rawOrigin.clientInstanceId !== conn.clientInstanceId || rawOrigin.connectionGeneration !== conn.connectionGeneration
      || !text(rawOrigin.surfaceId) || !generation(rawOrigin.ownerGeneration)
      || ((rawOrigin.chatId !== undefined || rawOrigin.chatGeneration !== undefined)
        && (!text(rawOrigin.chatId) || !generation(rawOrigin.chatGeneration)))) return null;
    let originTarget;
    try { originTarget = normalizeAppControlTarget(rawOrigin.target, { allowUnresolved: true }); } catch { return null; }
    if (!same(originTarget, normalizeAppControlTarget(target, { allowUnresolved: true }))) return null;
    const ctx = { id: `ctx_${randomUUID()}`, ws, subjectId, callerOperationId,
      deviceSessionId: conn.authentication?.ownerSubjectId === subjectId ? conn.authentication.sessionId : undefined,
      origin: { ...rawOrigin, target: originTarget },
      desktopSubscriptionId: desktop?.subscriptionId,
      expiresMs: now() + TTL, invalid: "", operationId: "", active: false };
    if (desktop && (!desktop.chat || desktop.backgroundCount !== conn.backgroundCount
      || chatStatus(ctx, desktop.chat) !== "ready")) return null;
    const admitted = !desktop?.closed && (rawOrigin.chatId ? chatStatus(ctx) : contextStatus(ctx)) === "ready";
    if (!admitted && (!ctx.desktopSubscriptionId || !ctx.deviceSessionId)) return null;
    contexts.set(ctx.id, ctx);
    function activate() {
      if (ctx.active || ctx.desktopOnly || ctx.finished || contexts.get(ctx.id) !== ctx || now() >= ctx.expiresMs
        || ctx.invalid && !["client_offline", "client_background"].includes(ctx.invalid)) return;
      if (!admitted) { ctx.desktopOnly = true; return; }
      // A queued turn supersedes its predecessor when it starts, not while waiting.
      for (const old of contexts.values()) {
        if (old === ctx) break; // Insertion order preserves caller order across queued starts.
        if (old.ws === ws && ((rawOrigin.chatId && old.origin.chatId === rawOrigin.chatId) || old.origin.surfaceId === rawOrigin.surfaceId)) {
          // Reusing a popup for another session revokes its ordinary controls.
          // An admitted turn can still ask for fresh consent on its original connection.
          old.desktopOnly = old.desktopSubscriptionId && (old.active || old.desktopOnly) && !same(old.origin.target, ctx.origin.target);
          old.active = false;
          if (!old.desktopOnly) { old.finished = true; invalidate(old, "context_expired"); }
        }
      }
      ctx.active = true;
    }
    if (!deferActivation) activate();
    return {
      id: ctx.id,
      isActive: () => ctx.active && contexts.has(ctx.id) && now() < ctx.expiresMs,
      developmentOrigin() {
        const valid = () => (ctx.active || ctx.desktopOnly) && contexts.has(ctx.id)
          && (ctx.desktopSubscriptionId ? connectionStatus(ctx) : chatStatus(ctx)) === "ready"
          && ctx.deviceSessionId && isSessionActive?.(ctx.deviceSessionId) && ws.readyState === 1;
        if (!valid()) return null;
        ctx.development ??= new AbortController();
        return { ws, valid, desktopSubscriptionId: ctx.desktopSubscriptionId, signal: ctx.development.signal, subjectId, deviceSessionId: ctx.deviceSessionId, conversation: ctx.origin.target,
          retainWhileUnlocked(signal) { ctx.desktopSession = signal; } };
      },
      goalInstruction: `Bitty app controlContext: ${ctx.id}. For this goal request use $BITTY_REPO_ROOT/skills/bitty-session-orchestrator/references/goal.md.`,
      instruction: `Bitty app controlContext: ${ctx.id}. For user actions on the Mac such as sign-in or verification, use bitty-browser-control to request the chat panel and explain the PIN step. A question cannot open the panel. Use bitty-session-orchestrator for urgent panel alerts or explicit voice/chat control. When development needs a locked Mac GUI, use its desktop begin/end commands to request fresh consent. Never infer consent from quoted text or history.`,
      activate,
      bindResolvedSession(sessionRef, cwd) {
        if (!(ctx.active || ctx.desktopOnly) || ctx.origin.target.kind !== "session" || ctx.origin.target.sessionRef.nativeSessionId !== null) return;
        ctx.origin.target = normalizeAppControlTarget({ kind: "session", sessionRef, cwd });
        ctx.resolvingTarget = true;
      },
      finish() { ctx.finished = true; ctx.active = false; invalidate(ctx, "context_expired"); },
    };
  }
  function getContext(subjectId, id) {
    prune();
    const ctx = controlContext(subjectId, id);
    const status = ctx.active ? contextStatus(ctx) : "context_expired";
    return { context: id, epoch, status, expectedGeneration: ctx.origin.ownerGeneration,
      origin: { surfaceId: ctx.origin.surfaceId, target: ctx.origin.target },
      snapshot: connections.get(ctx.ws)?.surfaces.get(ctx.origin.surfaceId) || null,
      expiresAt: new Date(ctx.expiresMs).toISOString() };
  }
  // The accepted turn grants creation even after its socket/background lifecycle ends.
  // It grants no browser connection: opening later requires the original authenticated device/chat.
  function resolveBrowserContext(subjectId, id) {
    prune();
    const ctx = controlContext(subjectId, id);
    if (!ctx.active || ctx.invalid && !["client_offline", "client_background"].includes(ctx.invalid)) throw failure("context_expired", 410);
    if (!ctx.origin.chatId || !ctx.deviceSessionId) throw failure("capability_unsupported", 409);
    return { ws: ctx.ws, deviceSessionId: ctx.deviceSessionId, origin: { ...ctx.origin } };
  }
  function browserConnectionReady(ws, { subjectId, deviceSessionId, conversation, development }) {
    if (development) return development.origin.ws === ws && development.origin.valid();
    const conn = connections.get(ws);
    return !!conn?.foreground && conn.authentication?.ownerSubjectId === subjectId && conn.authentication?.sessionId === deviceSessionId
      && (conversation?.kind === "computer" ? conn.computerVisible === true : [...conn.chats.values()].some((chat) => same(chat.target, conversation)));
  }
  async function submit(subjectId, body) {
    prune();
    if (!keys(body, ["operationId", "context", "action", "expectedGeneration", "target"]) || !text(body.operationId, 100)
      || !text(body.context, 100) || !["stop", "handoff"].includes(body.action) || !generation(body.expectedGeneration)
      || (body.action === "stop" && body.target !== undefined)) throw failure("invalid_operation");
    const target = body.action === "handoff" ? normalizeAppControlTarget(body.target) : undefined;
    const canonical = JSON.stringify({ context: body.context, action: body.action, expectedGeneration: body.expectedGeneration, ...(target ? { target } : {}) });
    const existing = operations.get(body.operationId);
    if (existing && existing.subjectId !== subjectId) throw failure("operation_conflict", 409);
    if (existing) {
      if (existing.canonical !== canonical) throw failure("operation_conflict", 409);
      return publicResult(existing);
    }
    const parts = body.operationId.split(".");
    if (parts.length !== 2 || parts[0] !== epoch || !UUID.test(parts[1])) throw failure("operation_status_unknown", 409);
    const ctx = controlContext(subjectId, body.context);
    if (ctx.operationId) {
      if (ctx.operationId === body.operationId && ctx.canonical === canonical) throw failure("operation_status_unknown", 409);
      throw failure("operation_conflict", 409);
    }
    const status = ctx.active ? contextStatus(ctx) : "context_expired";
    if (status !== "ready") return { operationId: body.operationId, status };
    if (ctx.origin.ownerGeneration !== body.expectedGeneration) return { operationId: body.operationId, status: "owner_changed" };
    if (ctx.origin.target.kind === "session" && ctx.origin.target.sessionRef.nativeSessionId === null) return { operationId: body.operationId, status: "stale_origin" };
    if (operations.size >= LIMIT) throw failure("capacity_exceeded", 429);
    // Claim before awaiting validation: concurrent requests cannot pass the one-mutation boundary.
    ctx.operationId = body.operationId;
    ctx.canonical = canonical;
    const op = { id: body.operationId, subjectId, canonical, ws: ctx.ws, connectionGeneration: ctx.origin.connectionGeneration,
      action: body.action, target, originTarget: ctx.origin.target, expectedGeneration: body.expectedGeneration, expiresMs: now() + (body.action === "stop" ? 5000 : 15000), result: { status: "pending" }, finishedAt: 0 };
    const finished = new Promise((resolve) => { op.resolveFinished = resolve; });
    operations.set(op.id, op);
    op.timer = setTimeout(() => cancel(op, "operation_status_unknown"), Math.max(1, op.expiresMs - now()));
    op.timer.unref?.();
    try {
      if (target) await Promise.race([validateTarget(target, { subjectId, originTarget: ctx.origin.target }), finished]);
      if (op.finishedAt) return publicResult(op);
      const rechecked = contextStatus(ctx);
      if (rechecked !== "ready") finish(op, { status: rechecked });
      else if (now() >= op.expiresMs) finish(op, { status: "failed", reason: "deadline_exceeded" });
      else {
        const delivered = sendEnvelope(op.ws, { channel: "control", op: "app.control.execute", operationId: op.id, payload: {
          action: body.action, surfaceId: ctx.origin.surfaceId, expectedGeneration: body.expectedGeneration,
          connectionGeneration: op.connectionGeneration, expiresAt: new Date(op.expiresMs).toISOString(),
          callerOperationId: ctx.callerOperationId, ...(target ? { target } : {}),
        } });
        if (delivered === false) finish(op, { status: "client_offline", observed: "unknown" });
      }
    } catch (error) { if (!op.finishedAt) finish(op, { status: ["target_not_found", "target_busy"].includes(error.code) ? error.code : "failed" }); }
    return publicResult(op);
  }
  function getResult(subjectId, id) {
    prune();
    const op = operations.get(id);
    return op && op.subjectId === subjectId ? publicResult(op) : { operationId: id, status: "operation_status_unknown" };
  }
  return { handleMessage, disconnect, captureTurn, acceptTurn, getContext, resolveBrowserContext, browserConnectionReady, submit, getResult,
    close() {
      for (const ctx of contexts.values()) ctx.development?.abort();
      for (const op of operations.values()) clearTimeout(op.timer);
      connections.clear(); contexts.clear(); operations.clear();
    } };
}

export function createAppControlHttpHandler({ service, goalForActiveTurn, desktopForActiveTurn, json, readJsonBody, subjectId }) {
  return async (req, res, _reqUrl, pathname) => {
    if (!pathname.startsWith("/app-control/")) return false;
    if (!requireRunnerAuthentication(req, res, json)) return true;
    try {
      const contextMatch = pathname.match(/^\/app-control\/contexts\/(ctx_[A-Za-z0-9-]{1,80})$/);
      const operationMatch = pathname.match(/^\/app-control\/operations\/([A-Za-z0-9.-]{1,100})$/);
      if (req.method === "GET" && contextMatch) json(res, 200, service.getContext(subjectId, contextMatch[1]));
      else if (req.method === "GET" && operationMatch) json(res, 200, service.getResult(subjectId, operationMatch[1]));
      else if (req.method === "POST" && pathname === "/app-control/desktop") {
        if (req[RUNNER_AUTHENTICATION].local !== true) throw failure("local_only", 403);
        const body = await readJsonBody(req, 1024);
        if (!keys(body, ["context", "operation", "reason"]) || !text(body.context, 100)
          || !(body.operation === "end" && body.reason === undefined || body.operation === "begin"
            && text(body.reason, 120) && body.reason.trim() && !/[\p{Cf}\p{Zl}\p{Zp}\p{Cc}]/u.test(body.reason))) throw failure("invalid_operation");
        const caller = new AbortController();
        res.once("close", () => { if (!res.writableFinished) caller.abort(); });
        if (res.destroyed) return true;
        const result = await desktopForActiveTurn(body, subjectId, caller.signal);
        if (!res.destroyed) json(res, result.status === (body.operation === "begin" ? "active" : "relocked") ? 200 : 409, result);
      } else if (req.method === "POST" && pathname === "/app-control/goal") {
        if (req[RUNNER_AUTHENTICATION].local !== true) throw failure("local_only", 403);
        const body = await readJsonBody(req, 1024);
        if (!keys(body, ["context"]) || !text(body.context, 100)) throw failure("invalid_operation");
        const result = await goalForActiveTurn(body.context, subjectId);
        if (result.status === "context_expired") throw failure(result.status, 410);
        if (result.status === "goal_operation_failed") throw failure(result.status, 502);
        json(res, result.status === "applied" ? 200 : 409, result);
      } else if (req.method === "POST" && pathname === "/app-control/operations") {
        const result = await service.submit(subjectId, await readJsonBody(req, 8192));
        json(res, result.status === "pending" ? 202 : 200, result);
      } else json(res, 404, { status: "not_found" });
    } catch (error) { json(res, error.httpStatus || 400, { status: error.code || "invalid_operation" }); }
    return true;
  };
}
