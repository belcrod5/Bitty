import { randomUUID } from "node:crypto";
import { prepareDesktopControl } from "../desktop-control.mjs";
import { createDesktopDevelopment } from "./desktop-development.mjs";
import { resolveSessionActivity } from "../llm-session-metadata.mjs";

import {
  AGENT_PROTOCOL_VERSION,
  AGENT_TERMINAL_EVENT_TYPES,
  ALL_BACKENDS_SCOPE,
  SESSION_LIST_BATCH_MAX_DIRECTORIES,
  SESSION_LIST_BATCH_MAX_BYTES,
  SESSION_CHILD_COUNTS_MAX_PARENTS,
  agentError,
  createAgentEvent,
  hashAgentOperationRequest,
  normalizeAgentStartRequest,
  normalizeAgentSessionRef,
  serializeAgentError,
} from "./agent-protocol.mjs";
import {
  CONVERSATION_HISTORY_PAGE_ITEMS,
  CONVERSATION_READ_MAX_CHARS,
  CONVERSATION_READ_SCAN_ITEMS,
  CONVERSATION_READ_SCAN_PAGES,
  CONVERSATION_SEARCH_SCAN_ITEMS,
  CONVERSATION_SEARCH_SCAN_PAGES,
  CONVERSATION_SEARCH_SCAN_SESSIONS,
  conversationCursorSignature,
  conversationItems,
  conversationPageFingerprint,
  conversationMatch,
  decodeConversationCursor,
  encodeConversationCursor,
  focusedConversationItem,
  normalizeConversationReadOptions,
  normalizeConversationSearchOptions,
} from "./conversation-history.mjs";

const DEFAULT_REPLAY_LIMIT = 512;
const COMPOSITE_SESSION_LIST_CURSOR_VERSION = 1;

// all-backendsスコープの複合cursor。Backend固有cursorを共通層で解釈せず、
// backendIdごとのopaque cursorをまとめて往復させる。
function encodeCompositeSessionListCursor(cursorsByBackendId) {
  return Buffer.from(JSON.stringify({
    v: COMPOSITE_SESSION_LIST_CURSOR_VERSION,
    backends: cursorsByBackendId,
  })).toString("base64url");
}

function decodeCompositeSessionListCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(String(value || ""), "base64url").toString("utf8"));
    if (parsed?.v !== COMPOSITE_SESSION_LIST_CURSOR_VERSION) return null;
    const backends = parsed.backends;
    if (!backends || typeof backends !== "object" || Array.isArray(backends)) return null;
    const cursors = {};
    for (const [backendId, cursor] of Object.entries(backends)) {
      if (typeof cursor !== "string") return null;
      cursors[backendId] = cursor;
    }
    return cursors;
  } catch {
    return null;
  }
}

function sessionKey(sessionRef) {
  return `${sessionRef.backendId}\u0000${sessionRef.nativeSessionId}`;
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error || "unknown error");
}

function createEventStream(service, runId, subjectId, actionConsumerId) {
  return {
    [Symbol.asyncIterator]() {
      const buffered = [];
      let wake = null;
      let done = false;
      const subscription = service.subscribe(runId, {
        afterSequence: 0,
        actionConsumerId,
        actionScope: "all",
        onEvent(event) {
          buffered.push(event);
          if (AGENT_TERMINAL_EVENT_TYPES.has(event.type)) done = true;
          wake?.();
          wake = null;
        },
      }, { subjectId });
      for (const action of subscription.activeActions) {
        buffered.push({ type: "action.requested", runId, payload: action });
      }
      return {
        async next() {
          while (buffered.length === 0 && !done) {
            await new Promise((resolve) => { wake = resolve; });
          }
          if (buffered.length > 0) return { value: buffered.shift(), done: false };
          subscription.unsubscribe();
          return { value: undefined, done: true };
        },
        async return() {
          done = true;
          subscription.unsubscribe();
          wake?.();
          return { value: undefined, done: true };
        },
      };
    },
  };
}

export function createAgentService({
  backends,
  operationStore,
  sessionStore,
  mediaService,
  getSessionTitles = async () => [],
  workspaceAdmission,
  resolveCanonicalCwd,
  replayLimit = DEFAULT_REPLAY_LIMIT,
  runRetentionMs = 24 * 60 * 60 * 1000,
  // Backend側のcompactタイムアウト(既定10分)より長くし、compactが時間切れ間際
  // まで走っても待機turnが先にtimeoutしないマージンを持たせる
  compactWaitTimeoutMs = 11 * 60 * 1000,
  compactLeasePollMs = 500,
  now = () => new Date().toISOString(),
  generateRunId = () => `agent_run_${randomUUID()}`,
  onRunEvent,
  prepareDevelopment = prepareDesktopControl,
  onNewRegularSession,
  onActiveSessionsChanged,
  beginSessionOperation,
  isSubagentSession = () => false,
  listRawActiveSessions = () => [],
  getRegisteredDirectoryPaths = async () => [],
  getAdditionalActiveSessionCount = () => 0,
  log = console,
} = {}) {
  const registry = new Map();
  for (const backend of backends || []) {
    const backendId = String(backend?.backendId || "").trim();
    if (!backendId || registry.has(backendId)) throw new TypeError("Agent Backend IDs must be unique and non-empty");
    registry.set(backendId, backend);
  }
  if (registry.size === 0) throw new TypeError("At least one Agent Backend is required");
  if (typeof operationStore?.claim !== "function" || typeof operationStore?.complete !== "function") {
    throw new TypeError("A durable operationStore is required");
  }
  if (
    typeof sessionStore?.bind !== "function" ||
    typeof sessionStore?.getBinding !== "function" ||
    typeof sessionStore?.getMode !== "function" ||
    typeof sessionStore?.acquire !== "function" ||
    typeof sessionStore?.settle !== "function" ||
    typeof sessionStore?.updateIdentity !== "function" ||
    typeof sessionStore?.handoff !== "function" ||
    typeof sessionStore?.setSettings !== "function" ||
    typeof sessionStore?.recordActivity !== "function" ||
    typeof sessionStore?.getReadState !== "function"
  ) throw new TypeError("A durable sessionStore is required");
  if (typeof workspaceAdmission?.assertAllowed !== "function") {
    throw new TypeError("workspaceAdmission.assertAllowed is required");
  }
  if (typeof resolveCanonicalCwd !== "function") throw new TypeError("resolveCanonicalCwd is required");

  const runs = new Map();
  const activeRunBySession = new Map();
  const compactQueueBySession = new Map();
  const compactOperations = new Map();
  const recoveryBySession = new Map();
  let admissionQueue = Promise.resolve();
  const notifyActiveSessionsChanged = () => {
    try { onActiveSessionsChanged?.(); } catch (error) {
      log.warn(`[agent] active session observer failed: ${errorText(error)}`);
    }
  };

  async function admitStart(run) {
    const end = beginSessionOperation?.();
    const previous = admissionQueue;
    let release;
    admissionQueue = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await run();
    } finally {
      release();
      end?.();
    }
  }

  function getRun(runIdRaw) {
    const runId = String(runIdRaw || "").trim();
    const run = runs.get(runId);
    if (!run) throw agentError("turn_rejected", "run was not found");
    return run;
  }

  function getOwnedRun(runIdRaw, context = {}) {
    const run = getRun(runIdRaw);
    const subjectId = String(context.subjectId || "").trim();
    if (!subjectId || run.subjectId !== subjectId) {
      throw agentError("turn_rejected", "run was not found");
    }
    return run;
  }

  function acceptsAction(subscriber, action) {
    if (action.development) return subscriber.actionScope === "user_input" && action.development.accepts(subscriber.actionConsumerId);
    const kind = String(action.payload.kind || "");
    // Free-form input is only for the composer. It never represents a pending question or approval.
    if (kind === "turn_input") return Boolean(subscriber.actionConsumerId && subscriber.actionScope === "user_input");
    return Boolean(
      subscriber.actionConsumerId &&
      (subscriber.actionScope === "all" || (
        subscriber.actionScope === "approval" && (kind === "approval" || kind === "permission" || kind === "user_input")
      ) || (
        subscriber.actionScope === "dynamic_tool" && kind === "dynamic_tool"
      ) || (
        subscriber.actionScope === "user_input" && kind === "user_input"
      ))
    );
  }

  function claimPendingActions(run, notify = true) {
    for (const action of run.activeActions.values()) {
      if (action.shared || action.consumerId) continue;
      const subscriber = Array.from(run.subscribers).find((candidate) => acceptsAction(candidate, action));
      if (!subscriber) continue;
      action.consumerId = subscriber.actionConsumerId;
      if (notify && action.event) publish(run, "action.requested", action.payload);
    }
  }

  function removeFromCompactQueue(run) {
    if (!run.sessionKey || !run.queuedForCompact) return;
    const queue = compactQueueBySession.get(run.sessionKey);
    if (!queue) return;
    const index = queue.indexOf(run.runId);
    if (index >= 0) queue.splice(index, 1);
    if (queue.length === 0) compactQueueBySession.delete(run.sessionKey);
  }

  function activeRunForContext(contextId, subjectId) {
    if (!contextId) return null;
    for (const run of runs.values()) {
      if (run.subjectId === subjectId && run.appControl?.id === contextId
        && run.state === "running" && run.sessionResolved) return run;
    }
    return null;
  }

  function getActiveRun(sessionRefRaw, context = {}) {
    const sessionRef = normalizeAgentSessionRef(sessionRefRaw);
    const key = sessionKey(sessionRef);
    const runId = activeRunBySession.get(key) || compactQueueBySession.get(key)?.[0];
    const run = runs.get(runId);
    const subjectId = String(context.subjectId || "").trim();
    if (!subjectId || !run || run.terminal || run.subjectId !== subjectId) return null;
    return {
      runId: run.runId,
      sessionRef,
      state: run.state,
      startedAt: run.startedAt,
      updatedAt: run.updatedAt,
      waitingForAction: Array.from(run.activeActions.values()).some((action) => action.payload.blocking !== false),
    };
  }

  async function resolveNativeSessionCwd(sessionRef, backend, { reconcileIdle = false } = {}) {
    const nativeCanonicalCwd = await resolveCanonicalCwd(await backend.resolveSessionCwd(sessionRef));
    const binding = await sessionStore.getBinding(sessionRef);
    if (!binding?.canonicalCwd) return nativeCanonicalCwd;
    if (binding.canonicalCwd === nativeCanonicalCwd) return binding.canonicalCwd;
    // native cwdはBackendが持つ真実。idle(lease無し)のbindingが食い違う場合は
    // mode据え置きでnativeへ収束させる。requested cwdとの照合はfail-closedのまま。
    if (reconcileIdle) {
      const mode = await sessionStore.getMode(sessionRef);
      if (mode?.mode && !mode.lease) {
        const reconciled = await sessionStore.bind(
          sessionRef,
          nativeCanonicalCwd,
          mode.mode,
          { reconcileCwd: true },
        );
        if (reconciled?.status === "bound") return nativeCanonicalCwd;
      }
    }
    throw agentError("session_cwd_mismatch", "session cwd does not match", { backendId: sessionRef.backendId });
  }

  async function readyHistoryBackend(sessionRef) {
    const backend = registry.get(sessionRef.backendId);
    if (!backend) throw agentError("backend_unavailable", "Agent Backend is unavailable");
    const status = await backend.getStatus();
    if (!status?.readiness?.ready) {
      throw agentError("backend_unavailable", status?.readiness?.reason || "Agent Backend is not ready", { backendId: backend.backendId });
    }
    if (status?.capabilities?.session?.history?.read !== true) {
      throw agentError("capability_unsupported", "session history is not supported", { backendId: backend.backendId });
    }
    return backend;
  }

  async function resolveExecutionCwd({ sessionRef: rawSessionRef, cwd }) {
    if (!rawSessionRef) return await resolveCanonicalCwd(cwd);
    const sessionRef = normalizeAgentSessionRef(rawSessionRef);
    const backend = registry.get(sessionRef.backendId);
    if (!backend) throw agentError("backend_unavailable", "Agent Backend is unavailable", { backendId: sessionRef.backendId });
    const canonicalCwd = await resolveNativeSessionCwd(sessionRef, backend);
    if (cwd) {
      const requestedCwd = await resolveCanonicalCwd(cwd);
      if (requestedCwd !== canonicalCwd) {
        throw agentError("session_cwd_mismatch",
          `cwd does not match the session working directory. Set cwd to ${canonicalCwd}.`,
          { backendId: sessionRef.backendId });
      }
    }
    return canonicalCwd;
  }

  function publish(run, type, payload = {}) {
    if (run.terminal) return null;
    const event = createAgentEvent({
      type,
      runId: run.runId,
      sessionRef: run.sessionRef,
      sequence: ++run.sequence,
      at: now(),
      payload,
    });
    run.events.push(event);
    if (!run.startedAt) run.startedAt = event.at;
    run.updatedAt = event.at;
    if (run.events.length > replayLimit) run.events.shift();
    if (typeof onRunEvent === "function") {
      // 観測側(push通知等)の失敗はrun本体へ波及させないが、無音では
      // 「通知が来ない」系の診断ができないためwarnで残す。
      const warnRunEventFailure = (error) => {
        log.warn(`[agent] run event observer failed type=${type} run=${run.runId}: ${errorText(error)}`);
      };
      try {
        Promise.resolve(onRunEvent(event)).catch(warnRunEventFailure);
      } catch (error) {
        warnRunEventFailure(error);
      }
    }
    const requestedAction = type === "action.requested"
      ? run.activeActions.get(String(payload?.requestId || ""))
      : null;
    if (requestedAction) {
      requestedAction.event = event;
      if (!requestedAction.shared && !requestedAction.consumerId) {
        const subscriber = Array.from(run.subscribers).find((candidate) => acceptsAction(candidate, requestedAction));
        if (subscriber) requestedAction.consumerId = subscriber.actionConsumerId;
      }
    }
    for (const subscriber of run.subscribers) {
      if (subscriber.actionScope === "user_input" && !type.startsWith("action.") && !AGENT_TERMINAL_EVENT_TYPES.has(type)) continue;
      if (!requestedAction || (
        requestedAction.shared
          ? acceptsAction(subscriber, requestedAction)
          : requestedAction.consumerId && requestedAction.consumerId === subscriber.actionConsumerId
      )) {
        subscriber.onEvent(event);
      }
    }
    return event;
  }

  async function persistRunSettings(run, sessionRef) {
    try {
      const settings = await sessionStore.setSettings(sessionRef, {
        modelId: run.model,
        reasoningEffort: run.effort,
        serviceTier: run.serviceTier,
      });
      if (settings?.status === "missing") {
        throw agentError("session_busy", "session settings could not be stored", { backendId: run.backendId });
      }
      run.settingsPersisted = true;
    } catch (error) {
      if (error && typeof error === "object" && !error.nativeActivity) error.nativeActivity = "not_started";
      throw error;
    }
  }

  async function bindResolvedSession(run, sessionRefRaw) {
    const resolved = normalizeAgentSessionRef(sessionRefRaw);
    if (!resolved || resolved.backendId !== run.backendId) {
      throw agentError("protocol_error", "Backend resolved an invalid session", { backendId: run.backendId });
    }
    if (run.sessionRef && sessionKey(run.sessionRef) !== sessionKey(resolved)) {
      throw agentError("protocol_error", "Backend changed the requested session", { backendId: run.backendId });
    }
    const key = sessionKey(resolved);
    const activeRunId = activeRunBySession.get(key);
    if (activeRunId && activeRunId !== run.runId) {
      throw agentError("session_busy", "session already has an active turn", { backendId: run.backendId });
    }
    if (run.sessionResolved) throw agentError("protocol_error", "Backend resolved the session more than once", { backendId: run.backendId });
    const binding = await sessionStore.bind(resolved, run.cwd, "neutral", {
      settings: { modelId: run.model, reasoningEffort: run.effort, serviceTier: run.serviceTier },
    });
    if (binding?.status === "cwd_conflict") {
      throw agentError("session_cwd_mismatch", "session cwd does not match", { backendId: run.backendId });
    }
    if (binding?.status === "mode_conflict") {
      throw agentError("session_busy", "session is owned by the compatibility transport", { backendId: run.backendId });
    }
    run.settingsPersisted = true;
    if (!run.lease) {
      const acquired = await sessionStore.acquire({
        sessionRef: resolved,
        mode: "neutral",
        owner: "agent-service",
        runId: run.runId,
      });
      if (acquired?.status !== "acquired" && acquired?.status !== "existing") {
        throw agentError("session_busy", "session already has an active or recovering turn", { backendId: run.backendId });
      }
      run.lease = acquired.lease;
    }
    run.sessionRef = resolved;
    run.sessionKey = key;
    run.sessionResolved = true;
    if (run.mediaInput) {
      await mediaService.bindInput({ owner: run.subjectId, operationId: run.clientOperationId,
        sessionId: resolved.nativeSessionId, runId: run.runId, accepted: false });
    }
    run.appControl?.bindResolvedSession?.(resolved, run.cwd);
    activeRunBySession.set(key, run.runId);
    publish(run, "session.resolved", { sessionRef: resolved });
    notifyActiveSessionsChanged();
    if (run.titleInput && typeof onNewRegularSession === "function") {
      const input = run.titleInput;
      run.titleInput = "";
      queueMicrotask(() => {
        Promise.resolve().then(() => onNewRegularSession({ sessionRef: resolved, input }))
          .catch((error) => log.warn(`[agent] automatic title failed: ${errorText(error)}`));
      });
    }
  }

  async function recoverSessionLease(sessionRef, backend) {
    const key = sessionKey(sessionRef);
    const existingRecovery = recoveryBySession.get(key);
    if (existingRecovery) return await existingRecovery;
    const recovery = recoverSessionLeaseOnce(sessionRef, backend);
    recoveryBySession.set(key, recovery);
    try {
      return await recovery;
    } finally {
      if (recoveryBySession.get(key) === recovery) recoveryBySession.delete(key);
    }
  }

  async function recoverSessionLeaseOnce(sessionRef, backend) {
    const mode = await sessionStore.getMode(sessionRef);
    if (mode?.lease?.state !== "recovering") return mode;
    if (typeof backend.recoverSession !== "function") {
      throw agentError("session_busy", "session recovery is not supported", { backendId: sessionRef.backendId });
    }
    const recovered = await backend.recoverSession({
      sessionRef,
      lease: mode.lease,
      binding: await sessionStore.getBinding(sessionRef),
    });
    if (recovered?.nativeActivity !== "stopped") {
      throw agentError("session_busy", "native session activity could not be stopped safely", { backendId: sessionRef.backendId });
    }
    const settled = await sessionStore.settle(sessionRef, mode.lease.generation, "released");
    if (settled?.status !== "released") {
      throw agentError("session_busy", "session recovery changed concurrently", { backendId: sessionRef.backendId });
    }
    return await sessionStore.getMode(sessionRef);
  }

  async function withStoredSessionState(session, cwd, context = {}) {
    const [binding, readState] = await Promise.all([
      sessionStore.getBinding(session?.sessionRef),
      sessionStore.getReadState(session?.sessionRef, cwd),
    ]);
    const { updatedAt, lastReadAt } = resolveSessionActivity(session, binding, readState);
    // isActiveはhistory.readのactiveRunと同じ発生源(service管理のrun)を一覧へ流す。
    // Backendがnative観測でisActive: trueを付けた項目(spawnされたsubagent等)は
    // spreadで保持され、どちらかが実行中ならactiveになる。
    const activeRun = String(context?.subjectId || "").trim() && session?.sessionRef?.nativeSessionId
      ? getActiveRun(session.sessionRef, context)
      : null;
    const modelId = String(binding?.modelId || session?.modelId || "").trim();
    const reasoningEffort = String(binding?.reasoningEffort || session?.reasoningEffort || "").trim();
    return {
      ...session,
      ...(session?.summary && typeof session.summary === "object" && !Array.isArray(session.summary)
        ? { summary: { ...session.summary, modelRef: modelId, reasoningEffort, lastReadAt } }
        : {}),
      // Neutral selection is authoritative until an explicit raw handoff clears it.
      // Native metadata remains the legacy/raw fallback when no stored selection exists.
      modelId,
      reasoningEffort,
      ...(binding?.serviceTier || session?.serviceTier
        ? { serviceTier: String(binding?.serviceTier || session?.serviceTier).trim() } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(lastReadAt ? { lastReadAt } : {}),
      ...(activeRun ? { isActive: true } : {}),
    };
  }

  async function withClientTitles(sessions) {
    if (sessions.length === 0) return sessions;
    const titles = await getSessionTitles(sessions.map((session) => session.sessionRef));
    return sessions.map((session, index) => {
      if (!titles[index] && session.title === undefined) return session;
      const title = Array.from(String(titles[index] || session.title || "").replace(/\s+/gu, " ").trim());
      return { ...session, title: title.length > 200 ? `${title.slice(0, 199).join("")}…` : title.join("") };
    });
  }

  async function finish(run, outcome, error = null) {
    if (run.terminal) return run.result;
    run.state = "finalizing";
    const desktop = run.development && await run.development.end();
    run.appControl?.finish?.();
    for (const request of run.activeActions.values()) {
      publish(run, "action.resolved", {
        requestId: request.payload.requestId,
        outcome: outcome === "completed" ? "expired" : "cancelled",
      });
    }
    run.activeActions.clear();
    const nativeActivity = String(error?.nativeActivity || "");
    const nativeNotStarted = !run.nativeStartAttempted || nativeActivity === "not_started";
    const nativeKnownStopped = nativeNotStarted || outcome === "completed" || outcome === "interrupted" || nativeActivity === "stopped";
    let finalOutcome = run.cancelRequested && nativeKnownStopped ? "interrupted" : outcome;
    if (desktop?.status === "relock_unconfirmed") {
      finalOutcome = "failed";
      error = agentError("operation_status_unknown", "Macの再ロックを確認できません。画面の状態を確認してください。");
    }
    if (run.mediaInput && (!run.mediaInput.existing || run.nativeStartAttempted)) {
      const mediaOutcome = nativeNotStarted ? "not_started" : nativeKnownStopped ? finalOutcome : "unknown";
      await mediaService.finishInput({ owner: run.subjectId, operationId: run.clientOperationId,
        outcome: mediaOutcome }).catch((error) => log.warn(`[agent] media protection retained: ${errorText(error)}`));
    }
    const result = {
      runId: run.runId,
      ...(run.sessionRef ? { sessionRef: run.sessionRef } : {}),
      outcome: finalOutcome,
      ...(error && finalOutcome === "failed" ? { error: serializeAgentError(error, run.backendId) } : {}),
    };
    const terminalType = finalOutcome === "completed"
      ? "turn.completed"
      : finalOutcome === "interrupted" ? "turn.interrupted" : "turn.failed";
    if (run.lease && run.sessionRef) {
      await sessionStore.settle(run.sessionRef, run.lease.generation, nativeKnownStopped ? "released" : "recovering").catch(() => {});
    }
    if (finalOutcome === "completed" && run.sessionRef) {
      await sessionStore.recordActivity(run.sessionRef, run.cwd, now()).catch(() => {});
    }
    publish(run, terminalType, result);
    run.terminal = true;
    run.state = finalOutcome;
    run.result = result;
    if (run.sessionKey && activeRunBySession.get(run.sessionKey) === run.runId) {
      activeRunBySession.delete(run.sessionKey);
    }
    removeFromCompactQueue(run);
    notifyActiveSessionsChanged();
    run.resolveCompletion(result);
    await operationStore.complete(run.subjectId, run.clientOperationId, result).catch(() => {});
    const retentionTimer = setTimeout(() => {
      if (runs.get(run.runId) === run && run.terminal) runs.delete(run.runId);
    }, Math.max(60_000, Number(runRetentionMs) || 24 * 60 * 60 * 1000));
    retentionTimer.unref?.();
    return result;
  }

  function emitFromBackend(run, type, payload = {}) {
    if (AGENT_TERMINAL_EVENT_TYPES.has(type) || type === "turn.accepted") {
      throw agentError("protocol_error", `Backend cannot emit ${type}`, { backendId: run.backendId });
    }
    if (type === "session.resolved") throw agentError("protocol_error", "Backend must resolve sessions through resolveSession", { backendId: run.backendId });
    if (type === "provider.event") {
      const keys = Object.keys(payload || {});
      let serialized = "";
      try { serialized = JSON.stringify(payload); } catch {}
      if (
        payload?.backendId !== run.backendId || typeof payload?.nativeType !== "string" ||
        keys.some((key) => !["backendId", "nativeType", "data"].includes(key)) ||
        !serialized || serialized.length > 16 * 1024
      ) throw agentError("protocol_error", "Backend emitted an invalid provider diagnostic", { backendId: run.backendId });
    }
    if (type === "turn.started") {
      if (!run.sessionResolved || run.nativeStarted) {
        throw agentError("protocol_error", "Backend emitted turn.started out of order", { backendId: run.backendId });
      }
      run.nativeStarted = true;
    } else if (!run.nativeStarted && type !== "provider.event") {
      throw agentError("protocol_error", `Backend emitted ${type} before turn.started`, { backendId: run.backendId });
    }
    if (type === "item.started") {
      const itemId = String(payload?.itemId || "").trim();
      if (!itemId || run.startedItems.has(itemId)) throw agentError("protocol_error", "Backend started an invalid item", { backendId: run.backendId });
      run.startedItems.add(itemId);
    } else if (type === "content.delta") {
      const itemId = String(payload?.itemId || "").trim();
      if (!run.startedItems.has(itemId) || run.completedItems.has(itemId)) throw agentError("protocol_error", "Backend emitted a delta outside an active item", { backendId: run.backendId });
    } else if (type === "item.completed") {
      const itemId = String(payload?.itemId || "").trim();
      if (!run.startedItems.has(itemId) || run.completedItems.has(itemId)) throw agentError("protocol_error", "Backend completed an invalid item", { backendId: run.backendId });
      run.completedItems.add(itemId);
    } else if (type === "tool.started") {
      const toolCallId = String(payload?.toolCallId || "").trim();
      if (!toolCallId || run.startedTools.has(toolCallId)) throw agentError("protocol_error", "Backend started an invalid tool", { backendId: run.backendId });
      run.startedTools.add(toolCallId);
    } else if (type === "tool.completed") {
      const toolCallId = String(payload?.toolCallId || "").trim();
      if (!run.startedTools.has(toolCallId) || run.completedTools.has(toolCallId)) throw agentError("protocol_error", "Backend completed an invalid tool", { backendId: run.backendId });
      run.completedTools.add(toolCallId);
    }
    if (type === "action.requested") {
      const requestId = String(payload?.requestId || "").trim();
      if (!requestId || run.activeActions.has(requestId)) {
        throw agentError("protocol_error", "Backend emitted an invalid action request", { backendId: run.backendId });
      }
      run.activeActions.set(requestId, {
        payload: { ...payload, requestId },
        development: run.development?.question === payload ? run.development : null,
        shared: payload.kind === "user_input" || payload.kind === "turn_input",
        consumerId: null,
        claimState: null,
        event: null,
      });
      if (payload.kind === "user_input") notifyActiveSessionsChanged();
    } else if (type === "action.resolved") {
      const requestId = String(payload?.requestId || "").trim();
      const action = run.activeActions.get(requestId);
      if (!action) throw agentError("protocol_error", "Backend resolved an inactive action", { backendId: run.backendId });
      run.activeActions.delete(requestId);
      if (action.payload.kind === "user_input") notifyActiveSessionsChanged();
    }
    publish(run, type, payload);
  }

  // compact操作のleaseはrunId接頭辞で識別する(compactSessionのrunId生成と共有)
  const COMPACT_RUN_PREFIX = "agent_compact_";

  function compactLeaseHolder(lease) {
    return String(lease?.owner || "") === "agent-service"
      && String(lease?.runId || "").startsWith(COMPACT_RUN_PREFIX);
  }

  // compact実行中に受理したrunのlease取得待ち。圧縮完了(lease解放)後に自分の
  // leaseを取って返す。中断は"interrupted"、compact以外の保持者やタイムアウトはthrow。
  // 保持者判定はacquireがbusy/recovering結果に同梱するleaseで行う。解放直後に
  // storeを再読すると保持者不在を「compact以外」と誤判定してsession_busyになるため。
  async function waitForCompactLeaseRelease(run, backend) {
    let deadlineMs = 0;
    while (true) {
      if (run.cancelRequested) return "interrupted";
      if (compactQueueBySession.get(run.sessionKey)?.[0] !== run.runId) {
        await new Promise((resolve) => setTimeout(resolve, compactLeasePollMs));
        continue;
      }
      if (!deadlineMs) deadlineMs = Date.now() + compactWaitTimeoutMs;
      const acquired = await sessionStore.acquire({
        sessionRef: run.sessionRef,
        mode: "neutral",
        owner: "agent-service",
        runId: run.runId,
      });
      if (acquired?.status === "acquired" || acquired?.status === "existing") {
        activeRunBySession.set(run.sessionKey, run.runId);
        run.state = "running";
        return acquired.lease;
      }
      if (!compactLeaseHolder(acquired?.lease)) {
        const error = agentError("session_busy", "session already has an active or recovering turn", { backendId: run.backendId });
        error.nativeActivity = "not_started";
        throw error;
      }
      if (Date.now() >= deadlineMs) {
        const error = agentError("timeout", "session compaction did not finish before the queued turn", { backendId: run.backendId });
        error.nativeActivity = "not_started";
        throw error;
      }
      if (String(acquired.lease?.state || "") === "recovering") {
        // compactが異常終了しrecoveringへ落ちた場合は回収してから再取得する
        await recoverSessionLease(run.sessionRef, backend);
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, compactLeasePollMs));
    }
  }

  async function execute(run, backend, request) {
    try {
      if (run.sessionRef && !run.settingsPersisted) {
        await persistRunSettings(run, run.sessionRef);
      }
      if (run.sessionRef && !run.lease) {
        const awaited = await waitForCompactLeaseRelease(run, backend);
        if (awaited === "interrupted") {
          await finish(run, "interrupted");
          return;
        }
        run.lease = awaited;
        // Several turns may queue behind one compact. Re-assert the head turn's
        // selection immediately before native start so a later queued turn does not win early.
        await persistRunSettings(run, run.sessionRef);
      }
      if (run.mediaInput && !run.cancelRequested) {
        await mediaService.beginInput({ owner: run.subjectId, operationId: run.clientOperationId, runId: run.runId });
      }
      if (run.cancelRequested) {
        await finish(run, "interrupted");
        return;
      }
      run.appControl?.activate?.();
      run.nativeStartAttempted = true;
      const input = run.mediaInput ? {
        blocks: request.input.blocks.map((block) => block.type === "image" && block.mediaId
          ? { type: "image", localRef: run.mediaInput.paths[block.mediaId] } : block),
      } : request.input;
      const backendResult = await backend.startTurn({
        ...request,
        input,
        runId: run.runId,
        signal: run.abortController.signal,
        regularChat: run.regularChat,
        trustedInstructions: run.appControl?.instruction || "",
        goalInstruction: run.appControl?.goalInstruction,
        resolveSession: (sessionRef) => bindResolvedSession(run, sessionRef),
        setNativeProcessIdentity: async (identity) => {
          if (!run.sessionRef || !run.lease) {
            throw agentError("protocol_error", "Backend reported process identity before session resolution", { backendId: run.backendId });
          }
          const updated = await sessionStore.updateIdentity(run.sessionRef, run.lease.generation, identity);
          if (updated?.status !== "updated") {
            throw agentError("session_busy", "session lease changed while starting native process", { backendId: run.backendId });
          }
        },
        emit: (type, payload) => emitFromBackend(run, type, payload),
        ...(run.mediaInput ? { onUserItem: async (item) => {
          if (!item?.id || !run.sessionRef) return;
          await mediaService.bindInput({ owner: run.subjectId, operationId: run.clientOperationId,
            sessionId: run.sessionRef.nativeSessionId, itemId: item.id, runId: run.runId, accepted: true });
        }, onNativeTurnStarted: async ({ threadId, turnId }) => {
          await mediaService.bindInput({ owner: run.subjectId, operationId: run.clientOperationId,
            sessionId: threadId, runId: run.runId, nativeTurnId: turnId, accepted: true });
        } } : {}),
      });
      if (!run.sessionResolved && backendResult?.sessionRef) await bindResolvedSession(run, backendResult.sessionRef);
      if (!run.nativeStarted) throw agentError("protocol_error", "Backend completed before turn.started", { backendId: run.backendId });
      await finish(run, backendResult?.outcome === "interrupted" ? "interrupted" : "completed");
    } catch (error) {
      await finish(run, "failed", error);
    }
  }

  async function validateExecutionOptions(options) {
    const backend = registry.get(options.backendId);
    if (!backend) throw agentError("backend_unavailable", "Agent Backend is unavailable", { backendId: options.backendId });
    const status = await backend.getStatus();
    if (!status?.available || !status?.readiness?.ready) {
      throw agentError("backend_unavailable", status?.readiness?.reason || "Agent Backend is not ready", {
        backendId: options.backendId,
      });
    }
    if ((options.draft || (options.input?.blocks || []).some((block) => block.type === "image" && block.mediaId))
      && (!mediaService || status.capabilities?.mediaReferences?.version !== 1
        || status.capabilities?.mediaReferences?.input !== true)) {
      throw agentError("capability_unsupported", "This backend does not support managed image input", { backendId: options.backendId });
    }
    if (options.policyProfileId) {
      const profiles = status?.capabilities?.action?.policyProfiles || [];
      if (!profiles.some((profile) => profile?.id === options.policyProfileId)) {
        throw agentError("capability_unsupported", "policy profile is not supported", { backendId: options.backendId });
      }
    }
    if (options.model && status?.capabilities?.model?.select !== true) {
      throw agentError("capability_unsupported", "model selection is not supported", { backendId: options.backendId });
    }
    if (options.effort && status?.capabilities?.model?.effort !== true) {
      throw agentError("capability_unsupported", "effort selection is not supported", { backendId: options.backendId });
    }
    if (options.serviceTier && status?.capabilities?.model?.serviceTier !== true) {
      throw agentError("capability_unsupported", "service tier selection is not supported", { backendId: options.backendId });
    }
    const modelCapability = status?.capabilities?.model;
    const modelCatalog = modelCapability?.catalog;
    const selectedModel = options.model && Array.isArray(modelCatalog)
      ? modelCatalog.find((model) => model?.modelId === options.model)
      : undefined;
    if (options.model && Array.isArray(modelCatalog) && !selectedModel) {
      throw agentError("capability_unsupported", "model value is not supported", { backendId: options.backendId });
    }
    if (options.serviceTier && options.serviceTier !== "default" &&
      !selectedModel?.serviceTiers?.includes(options.serviceTier)) {
      throw agentError("capability_unsupported", "service tier value is not supported", { backendId: options.backendId });
    }
    const modelEffortOptions = selectedModel?.effortOptions;
    const hasModelEffortOptions = Array.isArray(modelEffortOptions);
    const effortOptions = hasModelEffortOptions ? modelEffortOptions : modelCapability?.effortOptions;
    if (options.effort && Array.isArray(effortOptions) &&
      (hasModelEffortOptions || effortOptions.length > 0) && !effortOptions.includes(options.effort)) {
      throw agentError("capability_unsupported", "effort value is not supported", { backendId: options.backendId });
    }
    return { backend, status };
  }

  async function startTurn(rawRequest, context = {}) {
    const subjectId = String(context.subjectId || "").trim();
    if (!subjectId) throw agentError("turn_rejected", "authenticated subject is required");
    const request = normalizeAgentStartRequest(rawRequest);
    const { backend, status } = await validateExecutionOptions(request);
    const canonicalCwd = await resolveExecutionCwd(request);
    if (status?.capabilities?.workspace?.admission === true) {
      if (typeof workspaceAdmission?.assertAllowed !== "function") {
        throw agentError("backend_unavailable", "workspace admission is unavailable", { backendId: request.backendId });
      }
      await workspaceAdmission.assertAllowed(subjectId, canonicalCwd);
    }
    if (request.sessionRef) await recoverSessionLease(request.sessionRef, backend);
    const isSubagent = request.sessionRef
      ? await isSubagentSession(request.sessionRef, canonicalCwd)
      : false;
    return await admitStart(async () => {
      const acceptedRequest = { ...request, cwd: canonicalCwd };
      const requestHash = hashAgentOperationRequest(acceptedRequest);
      const replayOperation = (operation) => {
        const existing = runs.get(String(operation.runId || ""));
        if (!existing && operation.result) {
          return {
            runId: String(operation.runId || operation.result.runId || ""),
            requestHash,
            replayed: true,
            result: operation.result,
            events: { async *[Symbol.asyncIterator]() {} },
            completion: Promise.resolve(operation.result),
          };
        }
        if (!existing) throw agentError("operation_status_unknown", "previous operation is no longer replayable");
        if (existing.terminal) return {
          runId: existing.runId, requestHash: existing.requestHash, replayed: true,
          result: existing.result, completion: existing.completion,
          events: { async *[Symbol.asyncIterator]() {} },
        };
        const actionConsumerId = {};
        return {
          runId: existing.runId,
          requestHash: existing.requestHash,
          replayed: true,
          queued: existing.queuedForCompact === true,
          events: createEventStream(service, existing.runId, subjectId, actionConsumerId),
          actionConsumerId,
          completion: existing.completion,
        };
      };
      const inspected = await operationStore.inspect(subjectId, request.clientOperationId, requestHash);
      if (inspected?.status === "conflict") throw agentError("operation_conflict", "clientOperationId has different input");
      if (inspected?.status === "unknown") throw agentError("operation_status_unknown", "previous operation status is unknown");
      if (inspected?.status === "existing") return replayOperation(inspected);
      if (request.sessionRef && activeRunBySession.has(sessionKey(request.sessionRef))) {
        throw agentError("session_busy", "session already has an active turn", { backendId: request.backendId });
      }

      const proposedRunId = generateRunId();
      let preAcquiredLease = null;
      let queuedForCompact = false;
      if (request.sessionRef) {
        const mode = await sessionStore.getMode(request.sessionRef);
        const binding = await sessionStore.getBinding(request.sessionRef);
        if (!mode || !binding) {
          const bound = await sessionStore.bind(
            request.sessionRef,
            canonicalCwd,
            backend.defaultDiscoveredSessionMode === "raw" ? "raw" : "neutral",
          );
          if (bound?.status !== "bound") {
            throw agentError("session_busy", "session mode could not be established", { backendId: request.backendId });
          }
        }
        const resolvedMode = await sessionStore.getMode(request.sessionRef);
        if (resolvedMode?.mode !== "neutral") {
          throw agentError("session_busy", "session requires an explicit neutral handoff", { backendId: request.backendId });
        }
        if ((compactQueueBySession.get(sessionKey(request.sessionRef))?.length || 0) > 0) {
          queuedForCompact = true;
        } else {
          const acquired = await sessionStore.acquire({
            sessionRef: request.sessionRef,
            mode: "neutral",
            owner: "agent-service",
            runId: proposedRunId,
          });
          if (acquired?.status === "acquired" || acquired?.status === "existing") {
            preAcquiredLease = acquired.lease;
          } else if (compactLeaseHolder(acquired?.lease)) {
            queuedForCompact = true;
          } else {
            throw agentError("session_busy", "session already has an active or recovering turn", { backendId: request.backendId });
          }
        }
      }
      let claim;
      let mediaInput;
      try {
        const mediaIds = request.input.blocks.filter((block) => block.type === "image" && block.mediaId).map((block) => block.mediaId);
        if (mediaIds.length || request.draft) {
          mediaInput = await mediaService.pinInput({ owner: subjectId, operationId: request.clientOperationId,
            backendId: request.backendId, sessionId: request.sessionRef?.nativeSessionId,
            text: request.input.blocks.filter((block) => block.type === "text").map((block) => block.text).join("\n"),
            mediaIds, draft: request.draft });
        }
        claim = await operationStore.claim(subjectId, request.clientOperationId, requestHash, proposedRunId);
      } catch (error) {
        if (mediaInput && !mediaInput.existing) {
          await mediaService.finishInput({ owner: subjectId, operationId: request.clientOperationId,
            outcome: "not_started" }).catch((failure) => log.warn(`[agent] media protection retained: ${errorText(failure)}`));
        }
        if (preAcquiredLease && request.sessionRef) {
          await sessionStore.settle(request.sessionRef, preAcquiredLease.generation, "released").catch(() => {});
        }
        throw error;
      }
      if (claim?.status !== "claimed" && preAcquiredLease && request.sessionRef) {
        await sessionStore.settle(request.sessionRef, preAcquiredLease.generation, "released").catch(() => {});
        preAcquiredLease = null;
      }
      if (claim?.status === "conflict") throw agentError("operation_conflict", "clientOperationId has different input");
      if (claim?.status === "unknown") throw agentError("operation_status_unknown", "previous operation status is unknown");
      if (claim?.status === "existing") return replayOperation(claim);

      let resolveCompletion;
      const completion = new Promise((resolve) => { resolveCompletion = resolve; });
      const run = {
        runId: proposedRunId,
        backendId: request.backendId,
        subjectId,
        clientOperationId: request.clientOperationId,
        requestHash,
        mediaInput,
        sessionRef: request.sessionRef,
        sessionResolved: Boolean(request.sessionRef),
        sessionKey: request.sessionRef ? sessionKey(request.sessionRef) : "",
        cwd: canonicalCwd,
        isSubagent,
        regularChat: context.regularChat === true,
        titleInput: context.regularChat === true && !request.sessionRef && !isSubagent
          ? request.input.blocks.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim()
          : "",
        model: request.model,
        effort: request.effort,
        serviceTier: request.serviceTier,
        settingsPersisted: false,
        lease: preAcquiredLease,
        queuedForCompact,
        sequence: 0,
        startedAt: "",
        updatedAt: "",
        events: [],
        subscribers: new Set(),
        activeActions: new Map(),
        startedItems: new Set(),
        completedItems: new Set(),
        startedTools: new Set(),
        completedTools: new Set(),
        abortController: new AbortController(),
        state: queuedForCompact ? "queued" : "running",
        nativeStarted: false,
        cancelRequested: false,
        terminal: false,
        result: null,
        completion,
        resolveCompletion,
      };
      run.appControl = !isSubagent && typeof context.acceptAppControl === "function"
        ? context.acceptAppControl({ target: { kind: "session", sessionRef: request.sessionRef
          || { backendId: request.backendId, nativeSessionId: null }, cwd: canonicalCwd }, callerOperationId: request.clientOperationId, subjectId, deferActivation: queuedForCompact })
        : null;
      runs.set(run.runId, run);
      if (run.sessionKey) {
        if (queuedForCompact) {
          const queue = compactQueueBySession.get(run.sessionKey) || [];
          queue.push(run.runId);
          compactQueueBySession.set(run.sessionKey, queue);
        } else {
          activeRunBySession.set(run.sessionKey, run.runId);
        }
      }
      publish(run, "turn.accepted", { backendId: run.backendId, queued: queuedForCompact });
      notifyActiveSessionsChanged();
      if (run.sessionResolved) publish(run, "session.resolved", { sessionRef: run.sessionRef });
      queueMicrotask(() => void execute(run, backend, acceptedRequest));
      const actionConsumerId = {};
      return {
        runId: run.runId,
        requestHash: run.requestHash,
        queued: queuedForCompact,
        events: createEventStream(service, run.runId, subjectId, actionConsumerId),
        actionConsumerId,
        completion,
      };
    });
  }

  async function interrupt(runId, context = {}) {
    const run = getOwnedRun(runId, context);
    if (run.terminal) return { status: "already_terminal", result: run.result };
    if (!run.cancelRequested) {
      run.cancelRequested = true;
      void run.development?.end();
      run.appControl?.finish?.();
      run.state = "cancelling";
      run.abortController.abort();
      await registry.get(run.backendId).interrupt?.({ runId: run.runId });
    }
    return { status: "cancelling", runId: run.runId };
  }

  async function claimAction({ runId, requestId }, context = {}) {
    const run = getOwnedRun(runId, context);
    const normalizedRequestId = String(requestId || "").trim();
    const action = run.activeActions.get(normalizedRequestId);
    if (
      run.terminal ||
      String(action?.payload?.kind || "") !== "dynamic_tool" ||
      !context.actionConsumerId ||
      action.consumerId !== context.actionConsumerId ||
      action.claimState
    ) {
      throw agentError("action_expired", "action request cannot be claimed", { backendId: run.backendId });
    }
    action.claimState = "executing";
    return { status: "claimed", runId: run.runId, requestId: normalizedRequestId };
  }

  async function respondToAction({ runId, requestId, decision, result }, context = {}) {
    const run = getOwnedRun(runId, context);
    const normalizedRequestId = String(requestId || "").trim();
    if (run.terminal || !run.activeActions.has(normalizedRequestId)) {
      throw agentError("action_expired", "action request is no longer active", { backendId: run.backendId });
    }
    const action = run.activeActions.get(normalizedRequestId);
    const ownsAction = Boolean(context.actionConsumerId)
      && action.consumerId === context.actionConsumerId;
    const approvalResponder = context.approvalResponder === true
      && ["approval", "permission"].includes(String(action.payload.kind || ""));
    const inputResponder = action.shared && Array.from(run.subscribers).some((subscriber) =>
      subscriber.actionConsumerId === context.actionConsumerId && acceptsAction(subscriber, action));
    if ((!ownsAction && !approvalResponder && !inputResponder) || action.claimState === "responding") {
      throw agentError("action_expired", "action request is owned by another consumer", { backendId: run.backendId });
    }
    const normalizedDecision = String(decision || "").trim();
    if (String(action.payload.kind || "") === "dynamic_tool" && action.claimState !== "executing") {
      throw agentError("action_expired", "dynamic action was not claimed before execution", { backendId: run.backendId });
    }
    if (!Array.isArray(action.payload.decisions) || !action.payload.decisions.includes(normalizedDecision)) {
      throw agentError("turn_rejected", "action decision is not supported", { backendId: run.backendId });
    }
    if (normalizedDecision === "result") {
      let serialized;
      try {
        serialized = JSON.stringify(result);
      } catch {
        throw agentError("turn_rejected", "action result must be JSON serializable", { backendId: run.backendId });
      }
      if (!serialized || serialized.length > 1024 * 1024) {
        throw agentError("turn_rejected", "action result is invalid or too large", { backendId: run.backendId });
      }
    }
    const priorClaimState = action.claimState;
    action.claimState = "responding";
    if (action.development) return action.development.answer(result);
    try {
      await registry.get(run.backendId).respondToAction({
        runId: run.runId,
        requestId: normalizedRequestId,
        decision: normalizedDecision,
        ...(normalizedDecision === "result" ? { result } : {}),
      });
    } catch (error) {
      if (run.activeActions.get(normalizedRequestId) === action) {
        action.claimState = priorClaimState;
        if (
          !action.claimState &&
          !Array.from(run.subscribers).some((subscriber) => subscriber.actionConsumerId === action.consumerId)
        ) {
          action.consumerId = null;
          claimPendingActions(run);
        }
      }
      throw error;
    }
  }

  function subscribe(runId, {
    afterSequence = 0,
    onEvent,
    actionConsumerId = null,
    actionScope = null,
  } = {}, context = {}) {
    const run = getOwnedRun(runId, context);
    if (typeof onEvent !== "function") throw new TypeError("onEvent is required");
    if (!Number.isInteger(afterSequence) || afterSequence < 0) {
      throw agentError("turn_rejected", "afterSequence must be a non-negative integer");
    }
    const oldestSequence = run.events[0]?.sequence || 0;
    const replayTruncated = oldestSequence > afterSequence + 1;
    const subscriber = { onEvent, actionConsumerId, actionScope };
    if (!run.terminal) run.subscribers.add(subscriber);
    claimPendingActions(run, false);
    for (const event of run.events) {
      if (event.sequence > afterSequence && event.type !== "action.requested"
        && (actionScope !== "user_input" || event.type === "action.resolved" || AGENT_TERMINAL_EVENT_TYPES.has(event.type))) onEvent(event);
    }
    return {
      replayTruncated,
      replayFromSequence: oldestSequence,
      latestSequence: run.sequence,
      activeActions: Array.from(run.activeActions.values())
        .filter((action) => action.shared ? acceptsAction(subscriber, action) : action.consumerId === actionConsumerId)
        .map((action) => action.payload),
      unsubscribe: () => {
        if (!run.subscribers.delete(subscriber) || !actionConsumerId) return;
        if (Array.from(run.subscribers).some((candidate) => candidate.actionConsumerId === actionConsumerId)) return;
        for (const action of run.activeActions.values()) {
          if (action.consumerId === actionConsumerId && !action.claimState) {
            action.consumerId = null;
          }
        }
        claimPendingActions(run);
      },
    };
  }

  async function getStatuses() {
    return await Promise.all(Array.from(registry.values(), (backend) => backend.getStatus()));
  }

  async function handoffSession({ sessionRef: rawSessionRef, targetMode = "neutral", cwd = "" }) {
    const sessionRef = normalizeAgentSessionRef(rawSessionRef);
    const backend = registry.get(sessionRef.backendId);
    if (!backend) throw agentError("backend_unavailable", "Agent Backend is unavailable");
    if (targetMode !== "neutral" && targetMode !== "raw") throw agentError("turn_rejected", "targetMode is invalid");
    if (targetMode === "raw" && backend.defaultDiscoveredSessionMode !== "raw") {
      throw agentError("capability_unsupported", "raw compatibility mode is not supported", { backendId: sessionRef.backendId });
    }
    if (targetMode === "neutral") {
      const status = await backend.getStatus();
      if (!status?.readiness?.ready) {
        throw agentError("backend_unavailable", status?.readiness?.reason || "Agent Backend is not ready", {
          backendId: sessionRef.backendId,
        });
      }
    }
    await recoverSessionLease(sessionRef, backend);
    const canonicalCwd = await resolveNativeSessionCwd(sessionRef, backend, { reconcileIdle: true });
    const existingBinding = await sessionStore.getBinding(sessionRef);
    if (cwd) {
      const requested = await resolveCanonicalCwd(cwd);
      if (requested !== canonicalCwd) throw agentError("session_cwd_mismatch", "session cwd does not match");
    }
    if (!existingBinding) {
      const bound = await sessionStore.bind(
        sessionRef,
        canonicalCwd,
        backend.defaultDiscoveredSessionMode === "raw" ? "raw" : "neutral",
      );
      if (bound?.status !== "bound") throw agentError("session_busy", "session could not be bound");
    }
    const handedOff = await sessionStore.handoff(sessionRef, targetMode, {
      clearSettings: targetMode === "raw",
    });
    if (handedOff?.status === "busy") throw agentError("session_busy", "session has an active or recovering turn");
    if (targetMode === "raw") await backend.releaseSession?.({ sessionRef });
    return { sessionRef, canonicalCwd, mode: handedOff.mode };
  }

  async function cancelRunsInWorkspace({ subjectId, canonicalRoot }) {
    const root = String(canonicalRoot || "");
    const candidates = Array.from(runs.values()).filter((run) => (
      !run.terminal && run.subjectId === subjectId &&
      (run.cwd === root || run.cwd.startsWith(`${root}/`))
    ));
    await Promise.all(candidates.map((run) => interrupt(run.runId, { subjectId }).catch(() => {})));
    await Promise.all(Array.from(registry.values(), (backend) => backend.releaseWorkspaceSessions?.({ canonicalRoot: root })));
  }

  async function executeCompactSession(sessionRef, runId) {
    const backend = registry.get(sessionRef.backendId);
    if (!backend) throw agentError("backend_unavailable", "Agent Backend is unavailable");
    const status = await backend.getStatus();
    if (status?.capabilities?.operations?.compact !== true || typeof backend.compactSession !== "function") {
      throw agentError("capability_unsupported", "session compaction is not supported", { backendId: sessionRef.backendId });
    }
    await recoverSessionLease(sessionRef, backend);
    // admitStart(排他)は受理判定+lease取得だけに使う。圧縮本体まで排他内で
    // 実行すると、圧縮中は全セッションのturn受理までブロックされてしまう。
    const admitted = await admitStart(async () => {
      if ((await sessionStore.getMode(sessionRef))?.mode !== "neutral") {
        throw agentError("session_busy", "session requires an explicit neutral handoff", { backendId: sessionRef.backendId });
      }
      const acquired = await sessionStore.acquire({ sessionRef, mode: "neutral", owner: "agent-service", runId });
      if (acquired?.status !== "acquired") {
        throw agentError("session_busy", "session already has an active or recovering operation", { backendId: sessionRef.backendId });
      }
      return { runId, lease: acquired.lease };
    });
    const end = beginSessionOperation?.();
    try {
      const cwd = (await sessionStore.getBinding(sessionRef))?.canonicalCwd || "";
      const result = await backend.compactSession({ sessionRef, runId: admitted.runId, cwd });
      await sessionStore.settle(sessionRef, admitted.lease.generation, "released");
      return result;
    } catch (error) {
      const stopped = error?.nativeActivity === "stopped" || error?.nativeActivity === "not_started";
      await sessionStore.settle(sessionRef, admitted.lease.generation, stopped ? "released" : "recovering").catch(() => {});
      throw error;
    } finally {
      end?.();
    }
  }

  async function compactSession({ sessionRef: rawSessionRef, clientOperationId: rawClientOperationId }, context = {}) {
    const sessionRef = normalizeAgentSessionRef(rawSessionRef);
    const clientOperationId = String(rawClientOperationId || "").trim();
    if (!clientOperationId) {
      return executeCompactSession(sessionRef, `${COMPACT_RUN_PREFIX}${randomUUID()}`);
    }
    const subjectId = String(context.subjectId || "").trim();
    if (!subjectId || clientOperationId.length > 512) {
      throw agentError("turn_rejected", "invalid compact operation identity");
    }
    const requestHash = hashAgentOperationRequest({ kind: "session.compact", sessionRef });
    const { completion } = await admitStart(async () => {
      const replay = (operation) => {
        if (operation.result?.outcome === "completed") return { completion: Promise.resolve(operation.result.value) };
        if (operation.result?.outcome === "failed") {
          const storedError = operation.result.error;
          const error = agentError(storedError.code, storedError.message, {
            backendId: storedError.backendId,
            retryable: storedError.retryable,
          });
          return { completion: Promise.reject(error) };
        }
        const running = compactOperations.get(operation.runId);
        if (!running) throw agentError("operation_status_unknown", "previous compact status is unknown");
        return { completion: running };
      };
      const inspected = await operationStore.inspect(subjectId, clientOperationId, requestHash);
      if (inspected?.status === "conflict") throw agentError("operation_conflict", "clientOperationId has different input");
      if (inspected?.status === "unknown") throw agentError("operation_status_unknown", "previous compact status is unknown");
      if (inspected?.status === "existing") return replay(inspected);

      const runId = `${COMPACT_RUN_PREFIX}${randomUUID()}`;
      const claimed = await operationStore.claim(subjectId, clientOperationId, requestHash, runId);
      if (claimed?.status === "conflict") throw agentError("operation_conflict", "clientOperationId has different input");
      if (claimed?.status === "unknown") throw agentError("operation_status_unknown", "previous compact status is unknown");
      if (claimed?.status === "existing") return replay(claimed);
      const completion = executeCompactSession(sessionRef, runId).then(async (value) => {
        await operationStore.complete(subjectId, clientOperationId, { outcome: "completed", value }).catch(() => {});
        return value;
      }, async (error) => {
        await operationStore.complete(subjectId, clientOperationId, {
          outcome: "failed", error: serializeAgentError(error, sessionRef.backendId),
        }).catch(() => {});
        throw error;
      }).finally(() => compactOperations.delete(runId));
      compactOperations.set(runId, completion);
      return { completion };
    });
    return completion;
  }

  const service = {
    protocolVersion: AGENT_PROTOCOL_VERSION,
    startTurn,
    validateExecutionOptions,
    resolveExecutionCwd,
    interrupt,
    claimAction,
    respondToAction,
    subscribe,
    getActiveRun,
    // A panel alert belongs to the originating run even after the app changes screens
    // or the short-lived microphone control grant expires.
    sessionForActiveTurn(contextId, subjectId) {
      return activeRunForContext(contextId, subjectId)?.sessionRef ?? null;
    },
    async desktopForActiveTurn({ context, operation, reason }, subjectId, caller) {
      const run = activeRunForContext(context, subjectId);
      if (!run?.regularChat || !run.nativeStarted || run.backendId !== "codex") return { status: "context_expired" };
      if (operation === "end") return run.development?.end() ?? { status: "unavailable" };
      if (operation !== "begin" || run.development) return { status: "request_unavailable" };
      const origin = run.appControl.developmentOrigin?.();
      if (!origin || origin.signal.aborted || caller.aborted) return { status: "context_expired" };
      run.development = createDesktopDevelopment({
        origin, threadId: run.sessionRef.nativeSessionId, caller, reason, prepare: prepareDevelopment,
        emit: (type, payload) => emitFromBackend(run, type, payload),
        interrupt: () => { void interrupt(run.runId, { subjectId }).catch(() => log.warn("[agent] desktop interruption failed")); },
      });
      return run.development.begin();
    },
    goalForActiveTurn(contextId, subjectId) {
      const run = activeRunForContext(contextId, subjectId);
      if (!run?.regularChat || run.backendId !== "codex" || !run.appControl.isActive?.()) {
        return { status: "context_expired" };
      }
      return registry.get(run.backendId).runGoalCommand(run.runId, run.appControl.isActive);
    },
    async inspectRun({ runId, clientOperationId, requestHash }, context = {}) {
      const subjectId = String(context.subjectId || "").trim();
      const run = runs.get(String(runId || ""));
      if (run && run.subjectId === subjectId && run.clientOperationId === clientOperationId
        && run.requestHash === requestHash) {
        return { runId: run.runId, sessionRef: run.sessionRef, state: run.state,
          actions: Array.from(run.activeActions.values()).filter((action) => !action.development).map((action) => action.payload), result: run.result };
      }
      const operation = await operationStore.inspect(subjectId, clientOperationId, requestHash);
      if (operation?.status === "existing" && operation.runId === runId && operation.result) {
        return { runId, sessionRef: operation.result.sessionRef, state: operation.result.outcome,
          actions: [], result: operation.result };
      }
      return { runId, state: "unknown", actions: [] };
    },
    getStatuses,
    handoffSession,
    compactSession,
    cancelRunsInWorkspace,
    async searchConversationHistory(rawOptions, context = {}) {
      const options = normalizeConversationSearchOptions(rawOptions);
      const subjectId = String(context.subjectId || "").trim();
      const canonicalCwds = [];
      for (const requestedCwd of options.cwds) {
        const cwd = await workspaceAdmission.assertAllowed(subjectId, requestedCwd);
        if (!canonicalCwds.includes(cwd)) canonicalCwds.push(cwd);
      }
      const signature = conversationCursorSignature({
        query: options.query,
        cwds: canonicalCwds,
        backendId: options.backendId,
        order: options.order,
        since: options.since,
      });
      const position = decodeConversationCursor(options.cursor, "search", signature) || {
        sessionKey: "",
        historyCursor: "",
        boundary: null,
      };
      if (typeof position.sessionKey !== "string" || typeof position.historyCursor !== "string"
        || (position.boundary !== null && (!position.boundary || typeof position.boundary !== "object"
          || typeof position.boundary.itemId !== "string"
          || typeof position.boundary.fingerprint !== "string"))) {
        throw agentError("history_cursor_invalid", "conversation history cursor is invalid");
      }
      const snapshot = await service.listSessionSnapshot({
        backendId: options.backendId,
        cwds: canonicalCwds,
        includeSubagents: false,
      });
      const sessions = snapshot.groups
        .flatMap((group) => group.sessions.map((session) => {
          const createdAtMs = Date.parse(String(session?.createdAt || ""));
          return {
            ...session,
            canonicalCwd: group.cwd,
            createdAt: Number.isFinite(createdAtMs) ? new Date(createdAtMs).toISOString() : "",
          };
        }))
        .filter((session) => !options.since
          || Date.parse(String(session?.createdAt || "")) >= Date.parse(options.since))
        .sort((left, right) => {
          const leftKey = sessionKey(left.sessionRef);
          const rightKey = sessionKey(right.sessionRef);
          if (!options.order) return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
          const leftCreatedAt = String(left?.createdAt || "");
          const rightCreatedAt = String(right?.createdAt || "");
          if (leftCreatedAt && !rightCreatedAt) return -1;
          if (!leftCreatedAt && rightCreatedAt) return 1;
          if (leftCreatedAt !== rightCreatedAt) {
            return options.order === "newest"
              ? (leftCreatedAt < rightCreatedAt ? 1 : -1)
              : (leftCreatedAt < rightCreatedAt ? -1 : 1);
          }
          return options.order === "newest"
            ? (leftKey < rightKey ? 1 : leftKey > rightKey ? -1 : 0)
            : (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0);
        });

      let sessionIndex = position.sessionKey
        ? sessions.findIndex((session) => sessionKey(session.sessionRef) === position.sessionKey)
        : 0;
      if (sessionIndex < 0 || sessionIndex > sessions.length) {
        throw agentError("history_cursor_invalid", "conversation history changed while searching");
      }
      let historyCursor = position.historyCursor;
      let boundary = position.boundary;
      let scannedItems = 0;
      let scannedSessions = 0;
      let scannedPages = 0;
      let lastScannedSessionIndex = -1;
      while (sessionIndex < sessions.length
        && CONVERSATION_SEARCH_SCAN_ITEMS - scannedItems >= CONVERSATION_HISTORY_PAGE_ITEMS
        && scannedPages < CONVERSATION_SEARCH_SCAN_PAGES) {
        const session = sessions[sessionIndex];
        if (lastScannedSessionIndex !== sessionIndex) {
          if (scannedSessions >= CONVERSATION_SEARCH_SCAN_SESSIONS) break;
          scannedSessions += 1;
          lastScannedSessionIndex = sessionIndex;
        }
        const backend = await readyHistoryBackend(session.sessionRef);
        const pageLimit = CONVERSATION_HISTORY_PAGE_ITEMS;
        const page = await backend.readHistory({
          sessionRef: session.sessionRef,
          cursor: historyCursor,
          limit: pageLimit,
        });
        const rawItems = Array.isArray(page?.items) ? page.items : [];
        if (rawItems.length > pageLimit) {
          throw agentError("protocol_error", "history page exceeded its requested limit", { backendId: backend.backendId });
        }
        scannedItems += rawItems.length;
        scannedPages += 1;
        const visible = conversationItems(rawItems);
        let remaining = visible;
        if (boundary) {
          const boundaryIndex = visible.findIndex((item) => item.id === boundary.itemId);
          if (boundaryIndex < 0) {
            const olderCursor = String(page?.olderCursor || "");
            if (!olderCursor) {
              throw agentError("history_cursor_invalid", "conversation history changed while searching");
            }
            if (olderCursor === historyCursor) {
              throw agentError("protocol_error", "history cursor did not advance", { backendId: backend.backendId });
            }
            historyCursor = olderCursor;
            continue;
          }
          if (conversationPageFingerprint([visible[boundaryIndex]]) !== boundary.fingerprint) {
            throw agentError("history_cursor_invalid", "conversation history changed while searching");
          }
          remaining = visible.slice(0, boundaryIndex + 1);
          boundary = null;
        }
        const results = [];
        let consumed = 0;
        for (let index = remaining.length - 1; index >= 0; index -= 1) {
          const item = remaining[index];
          consumed += 1;
          const match = conversationMatch(item.text, options.query);
          if (!match) continue;
          results.push({
            sessionRef: session.sessionRef,
            canonicalCwd: session.canonicalCwd,
            ...(session.createdAt ? { sessionCreatedAt: session.createdAt } : {}),
            messageId: item.id,
            role: item.role,
            ...(item.createdAt ? { createdAt: item.createdAt } : {}),
            snippet: match.snippet,
            conversationCursor: encodeConversationCursor({
              kind: "read",
              signature: conversationCursorSignature(session.sessionRef),
              historyCursor,
              boundary: null,
              focus: {
                itemId: item.id,
                fingerprint: conversationPageFingerprint([item]),
                start: match.start,
                end: match.end,
              },
            }),
          });
          if (results.length >= options.limit) break;
        }
        const olderCursor = String(page?.olderCursor || "");
        const pageHasMore = consumed < remaining.length;
        const nextSessionIndex = pageHasMore || olderCursor ? sessionIndex : sessionIndex + 1;
        const nextHistoryCursor = pageHasMore ? historyCursor : olderCursor;
        const nextItem = pageHasMore ? remaining[remaining.length - consumed - 1] : null;
        const nextBoundary = nextItem ? {
          itemId: nextItem.id,
          fingerprint: conversationPageFingerprint([nextItem]),
        } : null;
        if (results.length > 0) {
          return {
            results,
            ...(nextSessionIndex < sessions.length ? { cursor: encodeConversationCursor({
              kind: "search",
              signature,
              sessionKey: sessionKey(sessions[nextSessionIndex].sessionRef),
              historyCursor: nextHistoryCursor,
              boundary: nextBoundary,
            }) } : {}),
            scanned: { sessions: scannedSessions, items: scannedItems, pages: scannedPages },
            ...(snapshot.partial ? { partial: true, failedBackendIds: snapshot.failedBackendIds } : {}),
          };
        }
        if (olderCursor && olderCursor === historyCursor) {
          throw agentError("protocol_error", "history cursor did not advance", { backendId: backend.backendId });
        }
        sessionIndex = nextSessionIndex;
        historyCursor = nextHistoryCursor;
        boundary = nextBoundary;
      }
      return {
        results: [],
        ...(sessionIndex < sessions.length ? { cursor: encodeConversationCursor({
          kind: "search",
          signature,
          sessionKey: sessionKey(sessions[sessionIndex].sessionRef),
          historyCursor,
          boundary,
        }) } : {}),
        scanned: { sessions: scannedSessions, items: scannedItems, pages: scannedPages },
        ...(snapshot.partial ? { partial: true, failedBackendIds: snapshot.failedBackendIds } : {}),
      };
    },
    async readConversationHistory(rawOptions, context = {}) {
      const options = normalizeConversationReadOptions(rawOptions);
      const backend = await readyHistoryBackend(options.sessionRef);
      const canonicalCwd = await resolveNativeSessionCwd(options.sessionRef, backend, { reconcileIdle: true });
      await workspaceAdmission.assertAllowed(String(context.subjectId || "").trim(), canonicalCwd);
      const signature = conversationCursorSignature(options.sessionRef);
      const position = decodeConversationCursor(options.cursor, "read", signature) || {
        historyCursor: "",
        boundary: null,
      };
      if (typeof position.historyCursor !== "string"
        || (position.boundary !== null && (!position.boundary || typeof position.boundary !== "object"
          || typeof position.boundary.itemId !== "string"
          || typeof position.boundary.fingerprint !== "string"))
        || (position.focus !== undefined && (!position.focus || typeof position.focus !== "object"
          || typeof position.focus.itemId !== "string" || typeof position.focus.fingerprint !== "string"))) {
        throw agentError("history_cursor_invalid", "conversation history cursor is invalid");
      }
      let historyCursor = position.historyCursor;
      let boundary = position.boundary;
      let scannedItems = 0;
      let scannedPages = 0;
      while (CONVERSATION_READ_SCAN_ITEMS - scannedItems >= CONVERSATION_HISTORY_PAGE_ITEMS
        && scannedPages < CONVERSATION_READ_SCAN_PAGES) {
        const pageLimit = CONVERSATION_HISTORY_PAGE_ITEMS;
        const page = await backend.readHistory({
          sessionRef: options.sessionRef,
          cursor: historyCursor,
          limit: pageLimit,
        });
        const rawItems = Array.isArray(page?.items) ? page.items : [];
        if (rawItems.length > pageLimit) {
          throw agentError("protocol_error", "history page exceeded its requested limit", { backendId: backend.backendId });
        }
        scannedItems += rawItems.length;
        scannedPages += 1;
        const visible = conversationItems(rawItems);
        if (position.focus) {
          const focused = visible.find((item) => item.id === position.focus.itemId);
          if (!focused) {
            const olderCursor = String(page?.olderCursor || "");
            if (!olderCursor) throw agentError("history_cursor_invalid", "conversation history focus is invalid");
            if (olderCursor === historyCursor) {
              throw agentError("protocol_error", "history cursor did not advance", { backendId: backend.backendId });
            }
            historyCursor = olderCursor;
            continue;
          }
          if (conversationPageFingerprint([focused]) !== position.focus.fingerprint) {
            throw agentError("history_cursor_invalid", "conversation history changed while reading");
          }
          const item = focusedConversationItem(focused, position.focus);
          return {
            sessionRef: options.sessionRef,
            canonicalCwd,
            items: [item],
            totalChars: item.text.length,
            focused: true,
            scanned: { items: scannedItems, pages: scannedPages },
          };
        }
        let remaining = visible;
        if (boundary) {
          const boundaryIndex = visible.findIndex((item) => item.id === boundary.itemId);
          if (boundaryIndex < 0) {
            const olderCursor = String(page?.olderCursor || "");
            if (!olderCursor) throw agentError("history_cursor_invalid", "conversation history changed while reading");
            if (olderCursor === historyCursor) {
              throw agentError("protocol_error", "history cursor did not advance", { backendId: backend.backendId });
            }
            historyCursor = olderCursor;
            continue;
          }
          if (conversationPageFingerprint([visible[boundaryIndex]]) !== boundary.fingerprint) {
            throw agentError("history_cursor_invalid", "conversation history changed while reading");
          }
          remaining = visible.slice(0, boundaryIndex + 1);
          boundary = null;
        }
        const selectedNewestFirst = [];
        let totalChars = 0;
        for (let index = remaining.length - 1; index >= 0 && selectedNewestFirst.length < options.limit; index -= 1) {
          const item = remaining[index];
          const available = CONVERSATION_READ_MAX_CHARS - totalChars;
          if (available <= 0) break;
          const text = item.text.slice(0, available);
          selectedNewestFirst.push({ ...item, text, ...(text.length < item.text.length ? { truncated: true } : {}) });
          totalChars += text.length;
        }
        if (selectedNewestFirst.length > 0) {
          const consumed = selectedNewestFirst.length;
          const pageHasMore = consumed < remaining.length;
          const olderCursor = String(page?.olderCursor || "");
          const nextItem = pageHasMore ? remaining[remaining.length - consumed - 1] : null;
          const nextCursor = pageHasMore
            ? encodeConversationCursor({
              kind: "read", signature, historyCursor,
              boundary: {
                itemId: nextItem.id,
                fingerprint: conversationPageFingerprint([nextItem]),
              },
            })
            : olderCursor ? encodeConversationCursor({
              kind: "read", signature, historyCursor: olderCursor,
              boundary: null,
            }) : "";
          return {
            sessionRef: options.sessionRef,
            canonicalCwd,
            items: selectedNewestFirst.reverse(),
            ...(nextCursor ? { cursor: nextCursor } : {}),
            totalChars,
            scanned: { items: scannedItems, pages: scannedPages },
          };
        }
        const olderCursor = String(page?.olderCursor || "");
        if (!olderCursor) break;
        if (olderCursor === historyCursor) {
          throw agentError("protocol_error", "history cursor did not advance", { backendId: backend.backendId });
        }
        historyCursor = olderCursor;
        boundary = null;
      }
      return {
        sessionRef: options.sessionRef,
        canonicalCwd,
        items: [],
        ...(historyCursor ? { cursor: encodeConversationCursor({
          kind: "read", signature, historyCursor, boundary,
        }) } : {}),
        totalChars: 0,
        scanned: { items: scannedItems, pages: scannedPages },
      };
    },
    async listSessions(options, context = {}) {
      const requestedCwd = String(options?.cwd || "").trim();
      if (!requestedCwd) throw agentError("turn_rejected", "cwd is required");
      const cwd = await resolveCanonicalCwd(requestedCwd);
      const requestedBackendId = String(options?.backendId || "").trim();
      const requestedParents = Array.isArray(options?.parentSessionRefs) && options.parentSessionRefs.length > 0
        ? options.parentSessionRefs.filter((ref) => String(ref?.backendId || "").trim()
          && String(ref?.nativeSessionId || "").trim())
        : null;
      if (requestedBackendId && requestedBackendId !== ALL_BACKENDS_SCOPE) {
        const backend = registry.get(requestedBackendId);
        if (!backend) throw agentError("backend_unavailable", "Agent Backend is unavailable");
        const status = await backend.getStatus();
        if (!status?.readiness?.ready) {
          throw agentError("backend_unavailable", status?.readiness?.reason || "Agent Backend is not ready", { backendId: backend.backendId });
        }
        if (status?.capabilities?.session?.list !== true) {
          throw agentError("capability_unsupported", "session listing is not supported", { backendId: backend.backendId });
        }
        const parentSessionRefs = requestedParents?.filter((ref) => ref?.backendId === backend.backendId) || null;
        const singlePage = parentSessionRefs && parentSessionRefs.length === 0
          ? { sessions: [] }
          : await backend.listSessions({ ...options, cwd, ...(parentSessionRefs ? { parentSessionRefs } : {}) });
        const sessions = await Promise.all(
          (Array.isArray(singlePage?.sessions) ? singlePage.sessions : [])
            .map((session) => withStoredSessionState(session, session.canonicalCwd || cwd, context)),
        );
        // 項目別cursorは合成層のカット専用の内部値。all-scopeと同様wireへは出さない。
        return {
          ...singlePage,
          sessions: await withClientTitles(sessions.map((session) => {
            const { cursor: _itemCursor, ...rest } = session;
            return rest;
          })),
        };
      }
      // all-backends scope: session.list対応の全Backendを集約する。
      // 一部Backendの失敗は他Backendの成功分を消さず、診断可能なerrorsとして返す。
      const rawCursor = String(options?.cursor || "").trim();
      const compositeCursor = rawCursor ? decodeCompositeSessionListCursor(rawCursor) : null;
      if (rawCursor && !compositeCursor) {
        throw agentError("turn_rejected", "session list cursor is invalid");
      }
      const results = await Promise.all(Array.from(registry.values(), async (backend) => {
        try {
          // 続きページでは、複合cursorに載っている(=まだ残りがある)Backendだけ照会する。
          // 出し切ったBackendを再照会すると先頭ページを永遠に再列挙してしまう。
          // 値は空文字も有効(前ページで1件も採用されなかったBackendは先頭位置のまま)。
          if (compositeCursor && !(backend.backendId in compositeCursor)) return null;
          const parentSessionRefs = requestedParents?.filter((ref) => ref?.backendId === backend.backendId) || null;
          if (parentSessionRefs && parentSessionRefs.length === 0) return null;
          const status = await backend.getStatus();
          if (status?.capabilities?.session?.list !== true) return null;
          if (!status?.readiness?.ready) {
            return { backendId: backend.backendId, error: agentError("backend_unavailable", status?.readiness?.reason || "Agent Backend is not ready", { backendId: backend.backendId }) };
          }
          const page = await backend.listSessions({
            ...options,
            cwd,
            backendId: backend.backendId,
            cursor: compositeCursor?.[backend.backendId] || "",
            ...(parentSessionRefs ? { parentSessionRefs } : {}),
          });
          const sessions = await Promise.all(
            (Array.isArray(page?.sessions) ? page.sessions : [])
              .map((session) => withStoredSessionState(session, session.canonicalCwd || cwd, context)),
          );
          return { backendId: backend.backendId, page: { ...page, sessions } };
        } catch (error) {
          return { backendId: backend.backendId, error };
        }
      }));
      const listed = results.filter(Boolean);
      const failed = listed.filter((entry) => entry.error);
      if (listed.length > 0 && failed.length === listed.length) throw failed[0].error;
      const succeeded = listed.filter((entry) => !entry.error);
      const merged = succeeded
        .flatMap((entry) => (Array.isArray(entry.page?.sessions) ? entry.page.sessions : [])
          .map((session) => ({ backendId: entry.backendId, session })))
        // updatedAtは各Backendが正規化済みのISO 8601(UTC・固定長)なので、ordinal比較で
        // 辞書順=時系列になる。localeCompareはロケール依存の照合を通すため使わない。
        .sort((a, b) => {
          const left = String(a.session?.updatedAt || "");
          const right = String(b.session?.updatedAt || "");
          return left < right ? 1 : left > right ? -1 : 0;
        });
      // 1ページ目から「全体の新しい順トップlimit」だけを返す。Backendごとのページは
      // 時間範囲が揃わないため、単純合成だと古い項目が新しい未返却項目より先に出る。
      // カットは全項目が位置cursor(session.cursor)を持つ時だけ行い、切った分は
      // Backendごとのcursorを「実際に返した位置」までしか進めないことで次ページに回す。
      const limit = Number(options?.limit);
      const canCut = Number.isFinite(limit) && limit > 0 && merged.length > limit
        && merged.every((item) => typeof item.session?.cursor === "string" && item.session.cursor);
      const emitted = canCut ? merged.slice(0, limit) : merged;
      const nextCursors = {};
      for (const entry of succeeded) {
        const pageCursor = String(entry.page?.cursor || "").trim();
        if (!canCut) {
          if (pageCursor) nextCursors[entry.backendId] = pageCursor;
          continue;
        }
        const emittedOfBackend = emitted.filter((item) => item.backendId === entry.backendId);
        const totalOfBackend = Array.isArray(entry.page?.sessions) ? entry.page.sessions.length : 0;
        if (totalOfBackend > emittedOfBackend.length) {
          // 未返却分が残っている: 最後に返した項目の位置(1件も返していなければ現位置のまま)
          nextCursors[entry.backendId] = emittedOfBackend.length > 0
            ? String(emittedOfBackend[emittedOfBackend.length - 1].session.cursor)
            : String(compositeCursor?.[entry.backendId] || "");
        } else if (pageCursor) {
          nextCursors[entry.backendId] = pageCursor;
        }
      }
      // 一時失敗したBackendは現位置のまま複合cursorへ引き継ぎ、次ページで再試行する。
      // 引き継がないとスキップ判定(キー存在)により以降の全ページから恒久脱落する。
      for (const entry of failed) {
        nextCursors[entry.backendId] = String(compositeCursor?.[entry.backendId] || "");
      }
      const sessions = emitted.map(({ session }) => {
        const { cursor: _itemCursor, ...rest } = session;
        return rest;
      });
      return {
        sessions: await withClientTitles(sessions),
        ...(Object.keys(nextCursors).length > 0
          ? { cursor: encodeCompositeSessionListCursor(nextCursors) }
          : {}),
        ...(failed.length > 0
          ? { errors: failed.map((entry) => serializeAgentError(entry.error, entry.backendId)) }
          : {}),
      };
    },
    async listSessionsBatch(options, context = {}) {
      if (!options || typeof options !== "object" || Array.isArray(options)
        || Object.keys(options).some((key) => key !== "cwds" && key !== "limit")
        || !Array.isArray(options.cwds) || options.cwds.length === 0
        || options.cwds.length > SESSION_LIST_BATCH_MAX_DIRECTORIES
        || options.cwds.some((cwd) => typeof cwd !== "string" || !cwd.trim() || cwd.length > 4096)
        || !Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100
        || Buffer.byteLength(JSON.stringify(options), "utf8") > SESSION_LIST_BATCH_MAX_BYTES) {
        throw agentError("turn_rejected", "invalid session list batch");
      }
      const groups = Array(options.cwds.length);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(2, groups.length) }, async () => {
        while (next < groups.length) {
          const index = next++;
          const cwd = options.cwds[index].trim();
          let timeout;
          try {
            const deadline = new Promise((_, reject) => {
              timeout = setTimeout(() => reject(agentError("timeout", "session list timed out")), 30_000);
            });
            groups[index] = { cwd, payload: await Promise.race([service.listSessions({
              backendId: ALL_BACKENDS_SCOPE, cwd, limit: options.limit, includeSubagents: false,
            }, context), deadline]) };
          } catch (error) {
            groups[index] = { cwd, error: serializeAgentError(error) };
          } finally {
            clearTimeout(timeout);
          }
        }
      }));
      return { groups };
    },
    async listSessionSnapshot(options, context = {}) {
      const requestedBackendId = String(options?.backendId || ALL_BACKENDS_SCOPE).trim()
        || ALL_BACKENDS_SCOPE;
      const selectedBackends = requestedBackendId === ALL_BACKENDS_SCOPE
        ? Array.from(registry.values())
        : [registry.get(requestedBackendId)];
      if (!selectedBackends[0]) {
        throw agentError("backend_unavailable", "Agent Backend is unavailable", {
          backendId: requestedBackendId,
        });
      }
      const requestedCwds = Array.isArray(options?.cwds) ? options.cwds : [];
      const resolvedCwds = await Promise.all(requestedCwds.map((requestedCwd) => (
        resolveCanonicalCwd(String(requestedCwd || "").trim())
      )));
      const canonicalCwds = [];
      const seenCwds = new Set();
      for (const cwd of resolvedCwds) {
        if (seenCwds.has(cwd)) continue;
        seenCwds.add(cwd);
        canonicalCwds.push(cwd);
      }
      const canonicalCwdSet = new Set(canonicalCwds);
      const listed = await Promise.all(selectedBackends.map(async (backend) => {
        try {
          const status = await backend.getStatus();
          if (status?.capabilities?.session?.list !== true) {
            if (requestedBackendId === ALL_BACKENDS_SCOPE) return null;
            throw agentError("capability_unsupported", "session listing is not supported", {
              backendId: backend.backendId,
            });
          }
          if (!status?.readiness?.ready) {
            throw agentError(
              "backend_unavailable",
              status?.readiness?.reason || "Agent Backend is not ready",
              { backendId: backend.backendId },
            );
          }
          let result;
          if (typeof backend.listSessionsForDirectories === "function") {
            result = await backend.listSessionsForDirectories({
              cwds: canonicalCwds,
              includeSubagents: options?.includeSubagents,
            });
          } else {
            const groups = await Promise.all(canonicalCwds.map(async (cwd) => {
              const sessions = [];
              let cursor = "";
              const seenCursors = new Set();
              do {
                const page = await backend.listSessions({
                  cwd,
                  limit: 200,
                  includeSubagents: options?.includeSubagents,
                  ...(cursor ? { cursor } : {}),
                });
                sessions.push(...(Array.isArray(page?.sessions) ? page.sessions : []));
                const nextCursor = String(page?.cursor || "").trim();
                if (!nextCursor) break;
                if (seenCursors.has(nextCursor)) {
                  throw agentError("protocol_error", "session list cursor did not advance", {
                    backendId: backend.backendId,
                  });
                }
                seenCursors.add(nextCursor);
                cursor = nextCursor;
              } while (cursor);
              return { cwd, sessions };
            }));
            result = { groups };
          }
          const groups = Array.isArray(result?.groups) ? result.groups : [];
          const returnedCwds = new Set();
          for (const group of groups) {
            const cwd = String(group?.cwd || "").trim();
            if (!canonicalCwdSet.has(cwd) || returnedCwds.has(cwd)
              || !Array.isArray(group?.sessions)) {
              throw agentError("protocol_error", "session snapshot returned an invalid cwd group", {
                backendId: backend.backendId,
              });
            }
            returnedCwds.add(cwd);
            for (const session of group.sessions) {
              if (session?.sessionRef?.backendId !== backend.backendId
                || !String(session?.sessionRef?.nativeSessionId || "").trim()
                || session?.canonicalCwd !== cwd) {
                throw agentError("protocol_error", "session snapshot returned an invalid session", {
                  backendId: backend.backendId,
                });
              }
            }
          }
          if (returnedCwds.size !== canonicalCwds.length) {
            throw agentError("protocol_error", "session snapshot omitted a cwd group", {
              backendId: backend.backendId,
            });
          }
          return { groups };
        } catch (error) {
          return { backendId: backend.backendId, error };
        }
      }));
      // 一部Backendの失敗で全体をthrowすると、他Backendのセッション表示や
      // 未読判定(=完了push通知)まで巻き込まれる。成功分があれば失敗分は
      // warnで残して続行し、全滅時のみ従来どおりthrowする。
      const failures = listed.filter((entry) => entry?.error);
      const succeededCount = listed.filter((entry) => entry && !entry.error).length;
      if (failures.length > 0 && succeededCount === 0) throw failures[0].error;
      for (const entry of failures) {
        log.warn(`[agent] session snapshot skipped backend=${entry.backendId}: ${errorText(entry.error)}`);
      }
      const sessionsByCwd = new Map(canonicalCwds.map((cwd) => [cwd, []]));
      for (const result of listed.filter(Boolean)) {
        for (const group of Array.isArray(result?.groups) ? result.groups : []) {
          const cwd = String(group?.cwd || "").trim();
          const sessions = sessionsByCwd.get(cwd);
          if (!sessions) continue;
          sessions.push(...await Promise.all(
            (Array.isArray(group?.sessions) ? group.sessions : [])
              .map((session) => withStoredSessionState(session, session.canonicalCwd || cwd, context)),
          ));
        }
      }
      return {
        groups: canonicalCwds.map((cwd) => ({
          cwd,
          sessions: sessionsByCwd.get(cwd).sort((a, b) => {
            const left = String(a?.updatedAt || "");
            const right = String(b?.updatedAt || "");
            return left < right ? 1 : left > right ? -1 : 0;
          }),
        })),
        // 部分失敗の印。ウォーターマーク前進を伴う消費側(Skiaボードingest)が
        // 不完全なスナップショットで失敗Backendのセッションを恒久スキップ
        // しないよう、続行しつつ「欠けている」ことを明示する。
        ...(failures.length > 0
          ? { partial: true, failedBackendIds: failures.map((entry) => entry.backendId) }
          : {}),
      };
    },
    async countSessionChildren(options, context = {}) {
      const subjectId = String(context.subjectId || "").trim();
      if (!subjectId) throw agentError("turn_rejected", "authenticated subject is required");
      if (!Array.isArray(options?.parentSessionRefs) || options.parentSessionRefs.length === 0
        || options.parentSessionRefs.length > SESSION_CHILD_COUNTS_MAX_PARENTS) {
        throw agentError("turn_rejected", "parentSessionRefs must be a bounded non-empty array");
      }
      const parents = new Map();
      for (const raw of options.parentSessionRefs) {
        const ref = normalizeAgentSessionRef(raw);
        if (!ref) throw agentError("turn_rejected", "parent session reference is required");
        parents.set(sessionKey(ref), ref);
      }
      const counts = [], errors = [];
      await Promise.all([...new Set([...parents.values()].map((ref) => ref.backendId))].map(async (backendId) => {
        try {
          const backend = registry.get(backendId);
          if (typeof backend?.listSessionChildren !== "function") {
            throw agentError("capability_unsupported", "child relationship listing is unavailable", { backendId });
          }
          const status = await backend.getStatus();
          if (!status?.readiness?.ready) throw agentError("backend_unavailable", "Agent Backend is not ready", { backendId });
          const parentSessionRefs = [...parents.values()].filter((ref) => ref.backendId === backendId);
          const children = await backend.listSessionChildren({ parentSessionRefs });
          const activeById = new Map();
          for (const run of runs.values()) {
            if (!run.terminal && run.subjectId === subjectId && run.sessionRef) activeById.set(sessionKey(run.sessionRef), run);
          }
          for (const backend of registry.values()) {
            for (const active of backend.listActiveSessions?.() || []) {
              if (active.sessionRef) activeById.set(sessionKey(active.sessionRef), active);
            }
          }
          for (const active of listRawActiveSessions()) {
            if (active.sessionRef) activeById.set(sessionKey(active.sessionRef), active);
          }
          const childrenById = new Map();
          for (const child of children) {
            if (child?.sessionRef?.backendId !== backendId || child?.parentSessionRef?.backendId !== backendId
              || !String(child.sessionRef.nativeSessionId || "").trim()) {
              throw agentError("protocol_error", "invalid child relationship", { backendId });
            }
            if (parents.has(sessionKey(child.parentSessionRef))) childrenById.set(sessionKey(child.sessionRef), child);
          }
          for (const sessionRef of parentSessionRefs) {
            const children = [...childrenById.values()].filter((child) => sessionKey(child.parentSessionRef) === sessionKey(sessionRef));
            counts.push({ sessionRef, totalCount: children.length,
              runningCount: children.filter((child) => child.isActive === true || activeById.has(sessionKey(child.sessionRef))).length });
          }
        } catch (error) { errors.push(serializeAgentError(error, backendId)); }
      }));
      return { counts, ...(errors.length ? { errors } : {}) };
    },
    // A restart must protect every run, even before it has a session ID,
    // and even when it is a child or outside the board's directory filter.
    hasActiveSessions() {
      for (const run of runs.values()) if (!run.terminal) return true;
      for (const backend of registry.values()) if (backend.hasActiveSessions?.()) return true;
      return false;
    },
    async countActiveSessions(_options, context = {}) {
      const subjectId = String(context.subjectId || "").trim();
      if (!subjectId) throw agentError("turn_rejected", "authenticated subject is required");
      const cwds = [];
      const registeredPaths = await getRegisteredDirectoryPaths();
      for (const requestedCwd of registeredPaths) {
        try {
          const cwd = await resolveCanonicalCwd(requestedCwd);
          if (!cwds.includes(cwd)) cwds.push(cwd);
        } catch {
          // A broken legacy path must not hide activity in other registered directories.
        }
      }
      if (registeredPaths.length > 0 && cwds.length === 0) {
        throw agentError("turn_rejected", "registered directories could not be resolved");
      }
      const allowedCwds = new Set(cwds);
      const activeSessions = new Set();
      const pendingUserInputSessions = [];
      for (const run of runs.values()) {
        if (run.terminal || run.subjectId !== subjectId) continue;
        // Board cards may outlive a directory registration or represent a child session.
        if (run.sessionRef && run.activeActions.size) {
          const questions = Array.from(run.activeActions.values()).filter((action) => action.payload.kind === "user_input");
          if (questions.length) {
            pendingUserInputSessions.push({ ...run.sessionRef, blocking: questions.some((action) => action.payload.blocking !== false) });
          }
        }
        if (run.isSubagent || !allowedCwds.has(run.cwd)) continue;
        activeSessions.add(run.sessionRef ? sessionKey(run.sessionRef) : `run:${run.runId}`);
      }
      for (const backend of registry.values()) {
        for (const session of backend.listActiveSessions?.() || []) {
          if (session.isSubagent || session.parentSessionRef || !allowedCwds.has(session.canonicalCwd)) continue;
          activeSessions.add(sessionKey(session.sessionRef));
        }
      }
      for (const session of listRawActiveSessions()) {
        if (session.isSubagent || session.parentSessionRef || !allowedCwds.has(session.canonicalCwd)) continue;
        activeSessions.add(sessionKey(session.sessionRef));
      }
      return {
        count: activeSessions.size + getAdditionalActiveSessionCount({ subjectId }),
        ...(pendingUserInputSessions.length ? { pendingUserInputSessions } : {}),
      };
    },
    async validateAppControlTarget(target, context = {}) {
      const sessionRef = normalizeAgentSessionRef(target.sessionRef);
      const backend = registry.get(sessionRef.backendId);
      if (!backend) throw agentError("backend_unavailable", "Target backend is unavailable");
      const canonicalCwd = await resolveNativeSessionCwd(sessionRef, backend);
      await workspaceAdmission.assertAllowed(context.subjectId, canonicalCwd);
      if (target.cwd !== canonicalCwd) throw agentError("session_cwd_mismatch", "Target workspace does not match");
      const sameOrigin = context.originTarget?.sessionRef
        && sessionKey(context.originTarget.sessionRef) === sessionKey(sessionRef);
      if (!sameOrigin) {
        const mode = await sessionStore.getMode(sessionRef);
        const nativeActive = [...(backend.listActiveSessions?.() || []), ...listRawActiveSessions()]
          .some((entry) => entry.sessionRef && sessionKey(entry.sessionRef) === sessionKey(sessionRef));
        if (getActiveRun(sessionRef, context) || mode?.lease || nativeActive) {
          throw agentError("session_busy", "Target has an active turn");
        }
      }
      return target;
    },
    async readHistory(options, context = {}) {
      const sessionRef = normalizeAgentSessionRef(options?.sessionRef);
      const backend = await readyHistoryBackend(sessionRef);
      const canonicalCwd = await resolveNativeSessionCwd(sessionRef, backend, { reconcileIdle: true });
      await workspaceAdmission.assertAllowed(String(context.subjectId || "").trim(), canonicalCwd);
      const page = await backend.readHistory({ ...options, sessionRef, importImages: true });
      const binding = await sessionStore.getBinding(sessionRef);
      return {
        ...page,
        // Stored neutral selection follows the same authority rule as session lists.
        modelId: String(binding?.modelId || page?.modelId || "").trim(),
        reasoningEffort: String(binding?.reasoningEffort || page?.reasoningEffort || "").trim(),
        ...(binding?.serviceTier || page?.serviceTier
          ? { serviceTier: String(binding?.serviceTier || page?.serviceTier).trim() } : {}),
        sessionRef,
        canonicalCwd,
        activeRun: getActiveRun(sessionRef, context),
      };
    },
  };
  return service;
}
