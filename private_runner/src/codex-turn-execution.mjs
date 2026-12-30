import { randomUUID } from "node:crypto";
import { executeCodexGoalCommand, parseCodexGoalCommand } from "./codex-goal.mjs";
import { CODEX_REPLY_PREFIX, codexQuestionReplyText, isValidUserInputResponse } from "./codex-user-input.mjs";
import { createCodexSessionChildrenObserver } from "./codex-session-children.mjs";
import { codexMediaItemId, codexMediaItems } from "./codex-media.mjs";

export const APP_CONTROL_UNAVAILABLE_INSTRUCTION = "No app control context is available for this turn. Never reuse references from earlier turns.";

const CHAT_QUESTION_INSTRUCTION = `ユーザーの判断が必要な点だけを一度に質問し、本文や後続のターンで同じ確認を繰り返さない。
選択式の質問は、操作の結果が分かる短い1文にする。日本語なら原則25文字以内、選択肢は違いが分かる2〜3個、各15文字以内を目安にする。
補足が必要な場合や推奨案がある場合は、判断理由を質問の次の行に1行だけ添える。承認に必要な対象・影響・実行時期は省略しない。
別々に承認が必要な操作は同じ質問リスト内で1操作1問に分け、各操作を見送れるようにする。未回答や推奨を承認とみなさない。`;

const SESSION_IDLE_MS = 60 * 60_000;
const MCP_ELICITATION = "mcpServer/elicitation/request";
export const CODEX_EFFORT_OPTIONS = ["low", "medium", "high", "xhigh", "max", "ultra"];
const VALID_EFFORTS = new Set(CODEX_EFFORT_OPTIONS);
const SUCCESSFUL_TURN_STATUSES = new Set(["", "completed", "complete", "succeeded", "success"]);
const INTERRUPTED_TURN_STATUSES = new Set(["interrupted", "cancelled", "canceled"]);
const ACTIVE_TURN_STATUSES = new Set(["inprogress", "in_progress", "running", "active", "waiting", "waitingapproval", "waiting_approval"]);
const STOPPED_TURN_STATUSES = new Set(["completed", "complete", "succeeded", "success", "interrupted", "cancelled", "canceled", "failed"]);

export function isCodexModelId(model) {
  return typeof model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,99}$/.test(model);
}

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const normalized = value.trim();
    if (normalized) return normalized;
  }
  return "";
}

// The approval UI can answer a fieldless form, but cannot collect data or follow a URL.
function mcpConfirmation(params) {
  const schema = params?.requestedSchema;
  if (params?.mode !== "form" || schema?.type !== "object" ||
    !schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties) ||
    Object.keys(schema.properties).length || (schema.required !== undefined &&
      (!Array.isArray(schema.required) || schema.required.length))) return null;

  const server = firstNonEmptyString(params.serverName);
  const message = firstNonEmptyString(params.message);
  if (!server || !message) return null;
  const meta = params._meta;
  // Never forward raw tool inputs or approve a generic prompt that omits the arguments.
  const display = meta?.tool_params_display;
  for (const key of Object.keys(meta?.tool_params ?? {})) {
    const field = Array.isArray(display) && display.find((item) => item?.name === key);
    const value = firstNonEmptyString(field?.value);
    if (!value || !message.includes(value)) return null;
  }
  const allowsSession = Array.isArray(meta?.persist) && meta.persist.includes("session");
  const scope = allowsSession ? "【セッション中有効な場合あり】" : "";
  const tool = firstNonEmptyString(meta?.tool_name);
  const source = tool ? `${server} / ${tool}` : server;
  const title = [`${scope}MCP ${source} • ${message}`, firstNonEmptyString(meta?.subtitle)].filter(Boolean).join("\n");
  return { title, allowsSession };
}

async function initializeCodexClient(client, clientName) {
  await client.openPromise;
  await client.request("initialize", {
    clientInfo: { name: clientName, title: clientName, version: "0.1.0" },
    capabilities: { experimentalApi: true, optOutNotificationMethods: [] },
  }, 30000);
  client.notify("initialized", {});
}

export async function listCodexModelsFromAppServer(createClient, clientName) {
  const client = await createClient({});
  const catalog = [];
  const seenCursors = new Set();
  let cursor = "";
  try {
    await initializeCodexClient(client, `${clientName}-models`);
    do {
      const page = await client.request("model/list", {
        limit: 100,
        ...(cursor ? { cursor } : {}),
      }, 30000);
      if (!Array.isArray(page?.data)) throw new Error("Codex app-server returned an invalid model catalog");
      for (const item of page.data) {
        const modelId = firstNonEmptyString(item?.model, item?.id);
        if (!modelId || item?.hidden === true) continue;
        const effortOptions = (Array.isArray(item?.supportedReasoningEfforts)
          ? item.supportedReasoningEfforts
          : [])
          .map((option) => String(option?.reasoningEffort || "").trim().toLowerCase())
          .filter((effort) => VALID_EFFORTS.has(effort));
        catalog.push({
          modelId,
          label: firstNonEmptyString(item?.displayName, modelId),
          effortOptions,
          serviceTiers: (Array.isArray(item?.serviceTiers) ? item.serviceTiers : [])
            .map((tier) => String(tier?.id || "").trim()).filter(Boolean),
        });
      }
      cursor = String(page?.nextCursor || "").trim();
      if (cursor && seenCursors.has(cursor)) throw new Error("Codex app-server repeated a model catalog cursor");
      if (cursor) seenCursors.add(cursor);
    } while (cursor);
    return catalog;
  } finally {
    client.close();
  }
}

export function getCodexTurnEventIdentity(paramsRaw) {
  const params = paramsRaw && typeof paramsRaw === "object" ? paramsRaw : {};
  return {
    threadId: firstNonEmptyString(
      params.threadId,
      params.thread_id,
      params.sessionId,
      params.session_id,
      params.thread?.id,
      params.turn?.threadId,
      params.turn?.thread_id,
      params.turn?.thread?.id,
    ),
    turnId: firstNonEmptyString(
      params.turnId,
      params.turn_id,
      params.turn?.id,
      params.turn?.turnId,
    ),
  };
}

export function codexTurnEventMatches(params, expected) {
  const actual = getCodexTurnEventIdentity(params);
  const threadId = String(expected?.threadId || "").trim();
  const turnId = String(expected?.turnId || "").trim();
  return Boolean(
    threadId && turnId &&
    actual.threadId === threadId &&
    actual.turnId === turnId
  );
}

export function extractCodexAgentMessageText(itemRaw) {
  if (!itemRaw || typeof itemRaw !== "object" || Array.isArray(itemRaw)) return "";
  const item = itemRaw;
  const directText = firstNonEmptyString(item.text, item.message?.text);
  if (directText) return directText;
  const chunks = [];
  for (const part of Array.isArray(item.content) ? item.content : []) {
    if (!part || typeof part !== "object" || Array.isArray(part)) continue;
    if (String(part.type || "").trim() === "localImage") {
      const localPath = firstNonEmptyString(part.path);
      if (localPath) chunks.push(`[localImage] ${localPath}`);
      continue;
    }
    const text = firstNonEmptyString(part.text, part.value);
    if (text) chunks.push(text);
  }
  return chunks.join("").trim();
}

// A new subscriber can arrive while App Server is unloading the old thread.
// Only this explicit refusal is retryable. Never replay turn/start.
async function resumeCodexThread(client, params) {
  const closing = `thread ${params.threadId} is closing; retry thread/resume after the thread is closed`;
  for (let delay = 100; ; delay *= 2) {
    try {
      return await client.request("thread/resume", params, 30000);
    } catch (error) {
      if (error?.message !== closing || delay > 1600) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export async function startCodexTurn({
  client,
  clientName,
  initialize = true,
  threadId = "",
  inputText,
  input,
  cwd,
  model = "",
  effort = "",
  serviceTier = "",
  approvalPolicy = "on-request",
  onThreadResolved,
  onBeforeTurnStart,
  onTurnStarted,
  dynamicTools,
  enableUserInput = false,
  regularChat = false,
  developerInstructions = "",
  trustedInstructions = "",
}) {
  const normalizedInput = Array.isArray(input?.blocks)
    ? input.blocks.map((block) => block?.type === "image"
      ? { type: "localImage", path: String(block.localRef || "").trim() }
      : { type: "text", text: String(block?.text || "").trim() })
      .filter((block) => block.type === "localImage" ? block.path : block.text)
    : [{ type: "text", text: String(inputText || "").trim() }].filter((block) => block.text);
  const directory = String(cwd || "").trim();
  const normalizedDeveloperInstructions = String(developerInstructions || "").trim();
  let activeThreadId = String(threadId || "").trim();
  const threadConfig = { "features.default_mode_request_user_input": enableUserInput };
  if (normalizedInput.length === 0) throw new Error("input is required");

  // Experimental API support is enabled once per connection.
  if (initialize) await initializeCodexClient(client, clientName);

  if (activeThreadId) {
    const resumed = await resumeCodexThread(client, {
      threadId: activeThreadId,
      cwd: directory || undefined,
      excludeTurns: true,
      config: threadConfig,
      ...(normalizedDeveloperInstructions ? { developerInstructions: normalizedDeveloperInstructions } : {}),
    });
    if (resumed?.thread?.id !== activeThreadId) throw new Error("Codex resumed thread identity did not match the request");
  } else {
    const started = await client.request("thread/start", {
      cwd: directory || undefined,
      serviceName: clientName,
      approvalPolicy,
      experimentalRawEvents: false,
      persistExtendedHistory: false,
      config: threadConfig,
      ...(dynamicTools ? { dynamicTools } : {}),
      ...(normalizedDeveloperInstructions ? { developerInstructions: normalizedDeveloperInstructions } : {}),
    }, 30000);
    activeThreadId = String(started?.thread?.id || "").trim();
  }
  if (!activeThreadId) throw new Error("thread id was not returned from app-server");
  await onThreadResolved?.({ threadId: activeThreadId });

  const params = {
    threadId: activeThreadId,
    input: normalizedInput,
    cwd: directory || undefined,
    approvalPolicy,
    additionalContext: {
      "bitty.appControl": { kind: "application", value: trustedInstructions || APP_CONTROL_UNAVAILABLE_INSTRUCTION },
      ...(regularChat ? { "bitty.questions": { kind: "application", value: CHAT_QUESTION_INSTRUCTION } } : {}),
    },
  };
  const normalizedModel = String(model || "").trim();
  if (normalizedModel) params.model = normalizedModel;
  const normalizedEffort = String(effort || "").trim().toLowerCase();
  if (VALID_EFFORTS.has(normalizedEffort)) params.effort = normalizedEffort;
  if (serviceTier) params.serviceTierForTurn = serviceTier;
  onBeforeTurnStart?.({ threadId: activeThreadId });
  const started = await client.request("turn/start", params, 30000);
  const turnId = String(started?.turn?.id || "").trim();
  if (!turnId) throw new Error("turn id was not returned from app-server");
  onTurnStarted?.({ threadId: activeThreadId, turnId });
  return { threadId: activeThreadId, turnId };
}

function codexTurnStatus(params) {
  return String(params?.turn?.status || params?.status || "").trim().toLowerCase();
}

// turn/completedのparamsからcontext usageを取り出す。usage本体にcontext windowが
// 無い場合はparams/turnレベルのwindowを補って返す(クライアントの%計算に必要)。
function codexTurnCompletedUsage(paramsRaw) {
  const params = paramsRaw && typeof paramsRaw === "object" ? paramsRaw : {};
  const turn = params.turn && typeof params.turn === "object" ? params.turn : {};
  const usage = [
    params.contextUsage, params.context_usage, params.usage, params.tokenUsage, params.token_usage,
    turn.contextUsage, turn.context_usage, turn.usage, turn.lastUsage, turn.last_usage,
    turn.tokenUsage, turn.token_usage,
  ].find((candidate) => candidate && typeof candidate === "object");
  if (!usage) return null;
  const windowOf = (source) => {
    const value = Number(source?.contextWindowTokens ?? source?.context_window_tokens ?? source?.context_window);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  };
  const contextWindow = windowOf(usage) || windowOf(turn) || windowOf(params);
  if (!windowOf(usage) && contextWindow > 0) return { ...usage, context_window: contextWindow };
  return usage;
}

function codexItemId(params, fallback) {
  return firstNonEmptyString(codexMediaItemId(params?.item), params?.itemId, params?.item_id, fallback);
}

function codexCommandText(itemRaw) {
  const command = itemRaw?.command;
  if (Array.isArray(command)) {
    return command.map((part) => String(part || "").trim()).filter(Boolean).join(" ");
  }
  return String(command || "").trim();
}

function codexCommandOutcome(itemRaw) {
  const rawStatus = String(itemRaw?.status || "").trim().toLowerCase();
  const rawExitCode = itemRaw?.exitCode ?? itemRaw?.exit_code;
  const exitCode = rawExitCode === null || rawExitCode === undefined ? null : Number(rawExitCode);
  return {
    status: ["failed", "declined", "cancelled", "canceled"].includes(rawStatus) ||
      (Number.isFinite(exitCode) && exitCode !== 0)
      ? "failed"
      : "completed",
    exitCode: Number.isFinite(exitCode) ? exitCode : null,
  };
}

function codexRecoveryTurn(threadResult) {
  const thread = threadResult?.thread || threadResult;
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  const turn = turns.at(-1) || thread?.activeTurn || thread?.turn || null;
  const status = String(turn?.status || thread?.status || "").trim().toLowerCase().replace(/[-\s]/g, "");
  return { turnId: String(turn?.id || "").trim(), status };
}

function isCompactItem(item) {
  const type = String(item?.type || "").trim().toLowerCase().replace(/[_-]/g, "");
  return ["compact", "compaction", "threadcompaction", "contextcompaction", "compacted"].includes(type);
}

function codexThreadLiveStatus(params) {
  const raw = firstNonEmptyString(
    params?.status?.type, params?.status?.state,
    params?.status, params?.state, params?.phase,
    params?.thread?.status, params?.thread?.state,
  ).toLowerCase().replace(/[-\s]/g, "");
  if (["idle", "ready", "completed", "complete", "done", "succeeded", "success"].includes(raw)) return "idle";
  if (ACTIVE_TURN_STATUSES.has(raw) || ["busy", "processing", "working", "compacting", "starting", "queued", "waitingonapproval", "waitingonuserinput"].includes(raw)) return "active";
  return "";
}

export function isActiveCodexChild(child) {
  return !child.status || child.status === "pendingInit" || codexThreadLiveStatus(child) === "active";
}

export function createCodexBackend({
  createClient,
  resolveSessionCwd,
  listSessions,
  listSessionsForDirectories,
  listSessionChildren,
  readHistory,
  getStatus,
  listModels,
  dynamicTools = null,
  handleDynamicTool,
  developerInstructions = "",
  generateActionId = () => `codex_action_${randomUUID()}`,
  clientName = "private-runner-agent",
  compactTimeoutMs = 10 * 60 * 1000,
  resolveNativeActiveSession = () => null,
  onActiveSessionsChanged,
  onSessionChildrenChanged,
  media,
} = {}) {
  if (typeof createClient !== "function") throw new TypeError("createClient is required");
  if (typeof resolveSessionCwd !== "function") throw new TypeError("resolveSessionCwd is required");
  const loadModels = typeof listModels === "function"
    ? listModels
    : () => listCodexModelsFromAppServer(createClient, clientName);
  const activeRuns = new Map();
  // Remember the last observed cumulative total to ignore stale usage snapshots
  // when a later turn starts on the same thread.
  const knownThreadOutputTokens = new Map();
  // app-serverがturn実行中のclient接続へbroadcastするthread/status/changedから、
  // 「native activeなthread」を追跡する。runner自身が起動したturn以外(spawnされた
  // subagent thread等)のactive/idleはここでしか観測できず、session一覧の
  // isActive(サブエージェント実行中数の表示源)に使う。
  const nativeActiveThreads = new Map();
  const children = new Map();
  const pendingLookups = new Map();
  const observeChildren = createCodexSessionChildrenObserver({
    children, pending: pendingLookups,
    resolveSession(threadId) {
      const active = nativeActiveThreads.get(threadId);
      // An idle or turn/completed event can arrive before thread/read returns.
      return active?.lookup || active?.identity || pendingLookups.get(threadId) || resolveNativeActiveSession(threadId);
    },
    onChanged(parent) {
      // A short child run may already be idle by the time its parent is known.
      for (const id of includeAncestors(new Set([parent.nativeSessionId]))) {
        const entry = sessionClients.get(id);
        if (entry) cancelIdleRelease(entry);
      }
      refreshIdleTimers();
      onSessionChildrenChanged?.(parent);
    },
  });
  // Codex unloads idle threads after their last subscriber disconnects, taking
  // stateful MCP servers with them. Keep the subscription between nearby operations.
  const sessionClients = new Map();
  let closed = false;
  let browserThreadId = "";

  function cancelIdleRelease(entry) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }

  function includeAncestors(ids) {
    // Set iteration visits newly added parents once, including nested ancestors.
    for (const id of ids) {
      const parent = children.get(id)?.parentId || nativeActiveThreads.get(id)?.identity?.parentSessionRef?.nativeSessionId;
      if (parent) ids.add(parent);
    }
    return ids;
  }

  function refreshIdleTimers() {
    // Child activity can outlive the managed turn, even through an idle intermediary.
    const active = new Set(nativeActiveThreads.keys());
    for (const [id, child] of children) {
      if (isActiveCodexChild(child)) active.add(id);
    }
    if (browserThreadId) active.add(browserThreadId);
    includeAncestors(active);
    // A failed parent lookup leaves every retained subscription a possible owner.
    const unknownParent = [...nativeActiveThreads].some(([id, { identity }]) =>
      identity?.unknownParent && !identity.parentSessionRef && !children.has(id));
    for (const entry of sessionClients.values()) {
      if (closed || entry.busy || unknownParent || active.has(entry.key)) {
        cancelIdleRelease(entry);
        continue;
      }
      if (entry.idleTimer) continue;
      const timer = setTimeout(async () => {
        // A child may have become active just as this deadline elapsed.
        while (pendingLookups.size && entry.idleTimer === timer) await Promise.allSettled(pendingLookups.values());
        if (entry.idleTimer !== timer || sessionClients.get(entry.key) !== entry || entry.busy) return;
        entry.client.close(1000, "session idle");
        forgetSessionClient(entry);
      }, SESSION_IDLE_MS);
      timer.unref?.();
      entry.idleTimer = timer;
    }
  }

  async function resolveActiveThread(threadId, client) {
    let identity;
    try { identity = await resolveNativeActiveSession(threadId); } catch {}
    if (sessionClients.has(threadId) || children.has(threadId) || identity?.parentSessionRef ||
      identity?.isSubagent === false || !sessionClients.size) return identity;
    // A freshly spawned child may be absent from the session index. thread/read
    // recovers its parent without subscribing or resuming the thread.
    try {
      const { thread } = await client.request("thread/read", { threadId, includeTurns: false }, 5000);
      if (thread?.id === threadId) {
        if (!thread.parentThreadId) return identity;
        return { ...identity, parentSessionRef: { backendId: "codex", nativeSessionId: thread.parentThreadId } };
      }
    } catch {}
    return { ...identity, unknownParent: true };
  }

  const observeNativeThreadStatus = (method, params, client) => {
    const ended = method === "thread/closed" || method === "thread/archived";
    if (!ended && method !== "thread/status/changed") return;
    const threadId = getCodexTurnEventIdentity(params).threadId;
    if (!threadId) return;
    const status = ended ? "idle" : codexThreadLiveStatus(params);
    if (status === "active") {
      if (nativeActiveThreads.has(threadId)) return;
      // Lists may supply a display identity while native ancestry is still resolving.
      const activity = { lookup: resolveActiveThread(threadId, client) };
      nativeActiveThreads.set(threadId, activity);
      onActiveSessionsChanged?.();
      refreshIdleTimers();
      void activity.lookup.then((identity) => {
        if (nativeActiveThreads.get(threadId) !== activity) return;
        activity.lookup = null;
        if (identity) activity.identity = { ...activity.identity, ...identity };
        if (identity?.unknownParent) refreshIdleTimers();
        onActiveSessionsChanged?.();
      }).catch(() => {});
    } else if (status === "idle" && nativeActiveThreads.delete(threadId)) {
      refreshIdleTimers();
      onActiveSessionsChanged?.();
    }
  };
  function acquireSessionClient(threadId = "", cwd = "") {
    if (closed) throw new Error("Codex backend is closed");
    let entry = sessionClients.get(threadId);
    const existing = Boolean(entry);
    if (entry?.busy) throw new Error("Codex session already has an active operation");
    if (!entry) {
      entry = { key: threadId || Symbol(), cwd, busy: false, releaseWhenIdle: false };
      entry.client = createClient({ sessionScoped: true, onClose: () => {
        entry.disconnected = true;
        entry.onClose?.();
        forgetSessionClient(entry);
      } });
      entry.removeStatusListener = entry.client.addNotificationListener((method, params) => {
        observeNativeThreadStatus(method, params, entry.client);
        void observeChildren(method, params).catch(() => {});
        // Before the first resume succeeds, thread/closed belongs to the old subscription.
        if ((method === "thread/archived" || (method === "thread/closed" && entry.initialized)) &&
          getCodexTurnEventIdentity(params).threadId === entry.key) {
          entry.client.close();
          forgetSessionClient(entry);
        }
      });
      sessionClients.set(entry.key, entry);
    }
    if (cwd) entry.cwd = cwd;
    try {
      entry.operation = entry.client.acquireOperation?.();
      cancelIdleRelease(entry);
      entry.busy = true;
      return entry;
    } catch (error) {
      if (!existing) {
        entry.client.close();
        forgetSessionClient(entry);
      }
      throw error;
    }
  }

  function forgetSessionClient(entry) {
    if (sessionClients.get(entry.key) !== entry) return;
    cancelIdleRelease(entry);
    sessionClients.delete(entry.key);
    entry.removeStatusListener?.();
    if (sessionClients.size === 0) {
      pendingLookups.clear();
      if (nativeActiveThreads.size || children.size) {
        children.clear();
        nativeActiveThreads.clear();
        onActiveSessionsChanged?.();
      }
    }
  }

  function releaseOperation(entry, discard = false) {
    entry.operation?.release();
    entry.operation = null;
    entry.busy = false;
    if (discard || entry.releaseWhenIdle || typeof entry.key !== "string") {
      entry.client.close();
      forgetSessionClient(entry);
    } else refreshIdleTimers();
  }

  const withNativeThreadActivity = (sessions) => (Array.isArray(sessions) ? sessions : []).map((session) => {
    const threadId = String(session?.sessionRef?.nativeSessionId || "");
    const activity = nativeActiveThreads.get(threadId);
    if (!activity) return session;
    const identity = activity.identity;
    if ((!identity?.canonicalCwd && session.canonicalCwd) || (!identity?.parentSessionRef && session.parentSessionRef)) {
      const parentSessionRef = identity?.parentSessionRef || session.parentSessionRef;
      activity.identity = { ...identity, sessionRef: session.sessionRef,
        canonicalCwd: identity?.canonicalCwd || session.canonicalCwd,
        isSubagent: identity?.isSubagent || session.isSubagent === true || Boolean(parentSessionRef),
        ...(parentSessionRef ? { parentSessionRef } : {}) };
      if (parentSessionRef) refreshIdleTimers();
      onActiveSessionsChanged?.();
    }
    return { ...session, isActive: true };
  });

  async function startTurn({ runId, sessionRef, cwd, input, model, effort, serviceTier, policyProfileId, signal, resolveSession, emit, regularChat, onUserItem, onNativeTurnStarted, trustedInstructions = "", goalInstruction }) {
    if (signal?.aborted) {
      const error = new Error("Codex turn was interrupted before start");
      error.nativeActivity = "not_started";
      throw error;
    }
    const entry = acquireSessionClient(String(sessionRef?.nativeSessionId || "").trim(), cwd);
    const { client } = entry;
    const state = {
      client,
      goalCommand: regularChat && goalInstruction ? parseCodexGoalCommand(input) : null,
      emit,
      signal,
      threadId: String(sessionRef?.nativeSessionId || "").trim(),
      turnId: "",
      actionById: new Map(),
      replyRequestId: "",
      offerReply(itemId = "", title = "") {
        if (!regularChat || signal?.aborted || state.terminalNotification) return;
        state.finishReply("expired");
        state.replyRequestId = generateActionId();
        emit("action.requested", {
          requestId: state.replyRequestId, kind: itemId ? "user_input" : "turn_input",
          decisions: ["result"], blocking: false, title,
          input: { method: "turn/steer", params: { threadId: state.threadId, turnId: state.turnId, itemId } },
        });
      },
      finishReply(outcome) {
        const requestId = state.replyRequestId;
        if (!requestId) return;
        state.replyRequestId = "";
        emit("action.resolved", { requestId, outcome });
      },
      itemIds: new Set(),
      commandByToolCallId: new Map(),
      bufferedNotifications: [],
      turnStartRequested: false,
      outputTokens: 0,
      outputTokenBaseline: undefined,
      hasMeasuredOutputTokens: false,
      hasCurrentTurnItem: false,
      pendingMedia: [],
      completingMedia: new Set(),
    };
    let identityReadyResolve;
    const identityReady = new Promise((resolve) => { identityReadyResolve = resolve; });
    const resumesExistingThread = Boolean(state.threadId);
    const priorThreadOutputTokens = state.threadId
      ? knownThreadOutputTokens.get(state.threadId)
      : undefined;
    activeRuns.set(runId, state);
    const emitItemStarted = (itemId, itemType = "assistant") => {
      if (!itemId || state.itemIds.has(itemId)) return;
      state.itemIds.add(itemId);
      emit("item.started", { itemId, itemType });
    };
    const emitToolStarted = (toolCallId, commandRaw) => {
      if (!toolCallId || state.commandByToolCallId.has(toolCallId)) return;
      const command = String(commandRaw || "").trim();
      state.commandByToolCallId.set(toolCallId, command);
      emit("tool.started", {
        toolCallId,
        name: "exec_command",
        inputSummary: command,
      });
    };
    const applyNotification = (method, params) => {
      // Requests can resolve before turn/start returns. Do not surface a stale approval.
      if (method === "serverRequest/resolved") {
        if (params?.threadId !== state.threadId) return;
        for (const action of state.actionById.values()) {
          if (action.request.id === params.requestId) action.cancel();
        }
        return;
      }
      if (!state.turnId) {
        state.bufferedNotifications.push({ method, params });
        return;
      }
      if (!codexTurnEventMatches(params, { threadId: state.threadId, turnId: state.turnId })) return;
      entry.operation?.observeNotification(method, params);
      if (method.startsWith("item/")) state.hasCurrentTurnItem = true;
      if (method === "thread/tokenUsage/updated") {
        const tokenUsage = params?.tokenUsage;
        const totalOutput = tokenUsage?.total?.outputTokens;
        let measuredOutput;
        if (Number.isSafeInteger(totalOutput) && totalOutput >= 0) {
          if (state.outputTokenBaseline === undefined && state.hasCurrentTurnItem &&
            (priorThreadOutputTokens === undefined || totalOutput > priorThreadOutputTokens)) {
            const lastOutput = tokenUsage?.last?.outputTokens;
            if (Number.isSafeInteger(lastOutput) && lastOutput >= 0 && totalOutput >= lastOutput) {
              state.outputTokenBaseline = totalOutput - lastOutput;
            }
          }
          if (totalOutput > (knownThreadOutputTokens.get(state.threadId) ?? -1)) {
            knownThreadOutputTokens.set(state.threadId, totalOutput);
          }
          if (state.outputTokenBaseline !== undefined && totalOutput >= state.outputTokenBaseline) {
            const nextOutputTokens = totalOutput - state.outputTokenBaseline;
            if (!state.hasMeasuredOutputTokens || nextOutputTokens !== state.outputTokens) {
              state.outputTokens = nextOutputTokens;
              state.hasMeasuredOutputTokens = true;
              measuredOutput = nextOutputTokens;
            }
          } else {
            state.outputTokenBaseline = undefined;
            state.hasMeasuredOutputTokens = false;
          }
        }
        emit("usage.updated", {
          ...(tokenUsage?.last && typeof tokenUsage.last === "object" ? {
            usage: { ...tokenUsage.last, contextWindowTokens: tokenUsage.modelContextWindow },
          } : {}),
          ...(measuredOutput !== undefined ? { outputTokens: measuredOutput } : {}),
        });
        return;
      }
      if (method === "turn/completed" || method === "turn/interrupted") {
        for (const item of params?.turn?.items || []) {
          if (media && codexMediaItems({ params: { item } }).length && !state.completingMedia.has(codexMediaItemId(item))) {
            applyNotification("item/completed", { threadId: state.threadId, turnId: state.turnId, item });
          }
        }
        state.terminalNotification = { method, params };
        return;
      }
      if (method === "turn/started") return;
      if (method === "item/agentMessage/delta") {
        const itemId = codexItemId(params, `${state.turnId}:assistant`);
        emitItemStarted(itemId);
        emit("content.delta", {
          itemId,
          contentIndex: Number.isInteger(params?.contentIndex) ? params.contentIndex : 0,
          delta: String(params?.delta || ""),
        });
        return;
      }
      if (method !== "item/started" && method !== "item/completed") return;
      const nativeItemType = String(params?.item?.type || "");
      const replyText = nativeItemType === "userMessage" ? codexQuestionReplyText(params.item) : "";
      const itemType = replyText ? "userReply" : nativeItemType === "agentMessage" ? "assistant" : (nativeItemType || "item");
      if (method === "item/started") {
        const itemId = codexItemId(params, "");
        if (nativeItemType === "commandExecution") {
          emitToolStarted(itemId, codexCommandText(params.item));
          return;
        }
        if (itemId) emitItemStarted(itemId, itemType);
        return;
      }
      if (method === "item/completed") {
        const itemId = codexItemId(params, `${state.turnId}:${nativeItemType || "item"}`);
        if (itemType === "userMessage" && onUserItem) {
          // Only the initial user message owns the draft and attachments. Steers are separate items.
          const bindInitialInput = onUserItem;
          onUserItem = undefined;
          state.pendingMedia.push(Promise.resolve().then(() => bindInitialInput(params.item))
            .catch((error) => { state.mediaError = error; }));
        }
        if (nativeItemType === "commandExecution") {
          const command = codexCommandText(params.item) || String(state.commandByToolCallId.get(itemId) || "");
          emitToolStarted(itemId, command);
          emit("tool.completed", {
            toolCallId: itemId,
            name: "exec_command",
            inputSummary: command,
            ...codexCommandOutcome(params.item),
          });
          return;
        }
        emitItemStarted(itemId, itemType);
        if (media && codexMediaItems({ params }).length) {
          if (state.completingMedia.has(itemId)) return;
          state.completingMedia.add(itemId);
          const saved = media.importItem(params.item, { sessionId: state.threadId, turnId: state.turnId, cwd })
            .then(({ images, ...snapshot }) => emit("item.completed", {
              itemId, itemType, snapshotRevision: 1, content: images, ...snapshot,
            }))
            .catch(() => emit("item.completed", {
              itemId, itemType, snapshotRevision: 1,
              content: [{ type: "text", text: "画像を保存できませんでした。" }],
            }));
          state.pendingMedia.push(saved);
          return;
        }
        const questions = nativeItemType === "agentMessage" ? params.item.questions : undefined;
        const text = nativeItemType === "agentMessage"
          ? extractCodexAgentMessageText(params.item)
          : replyText;
        emit("item.completed", {
          itemId,
          itemType,
          snapshotRevision: 1,
          ...(text ? { content: [{ type: "text", text }] } : {}),
          ...(questions?.length ? { questions } : {}),
        });
        if (questions?.length) state.offerReply(itemId, firstNonEmptyString(questions[0]?.title));
      }
    };
    const announceAction = (requestId, action) => {
      if (action.announced || !state.turnId) return;
      const { kind, request } = action;
      const turnScoped = kind === "user_input" || request.method === MCP_ELICITATION;
      if (signal?.aborted || state.terminalNotification || (turnScoped && !codexTurnEventMatches(request.params, state))) {
        action.cancel();
        return;
      }
      action.announced = true;
      emit("action.requested", {
        requestId, kind, title: action.title, decisions: action.decisions,
        ...(kind === "user_input" ? { startedAtMs: action.startedAtMs } : {}),
        ...(kind === "approval" ? {} : { input: { method: request.method, params: request.params } }),
      });
    };
    const removeNotificationListener = client.addNotificationListener(applyNotification);
    let completion;
    const requestAction = (request, kind, title, decisions) => {
      const requestId = generateActionId();
      return new Promise((resolve) => {
        const action = {
          request, kind, title, decisions, announced: false, startedAtMs: Date.now(),
          finish(result, outcome, decision) {
            if (state.actionById.get(requestId) !== action) return;
            state.actionById.delete(requestId);
            if (kind === "user_input" && ![...state.actionById.values()].some((pending) => pending.kind === "user_input")) {
              completion?.resumeTimeout?.();
            }
            resolve(result);
            if (action.announced) emit("action.resolved", { requestId, outcome, ...(decision ? { decision } : {}) });
          },
          cancel() {
            if (kind === "user_input") return action.finish({ answers: {} }, "cancelled");
            if (request.method === MCP_ELICITATION) return action.finish({ action: "cancel", content: null, _meta: null }, "cancelled");
            if (kind === "dynamic_tool") {
              const error = { code: "request_cancelled", message: "The tool request was cancelled.", retryable: false };
              const text = JSON.stringify({ ok: false, error });
              return action.finish({ success: true, contentItems: [{ type: "inputText", text }] }, "cancelled");
            }
            action.finish({ decision: "decline" }, "cancelled");
          },
        };
        state.actionById.set(requestId, action);
        if (kind === "user_input") completion?.pauseTimeout?.();
        announceAction(requestId, action);
      });
    };
    const removeServerRequestHandler = client.addServerRequestHandler((request) => {
      const method = String(request?.method || "");
      if (method === "item/tool/requestUserInput") {
        return requestAction(request, "user_input", firstNonEmptyString(request.params?.questions?.[0]?.question), ["result"]);
      }
      if (method === "item/tool/call" && dynamicTools) {
        const forwardToClient = () => signal?.aborted ? undefined
          : requestAction(request, "dynamic_tool", String(request.params?.tool || "Tool call"), ["result"]);
        if (!handleDynamicTool) return forwardToClient();
        const actual = getCodexTurnEventIdentity(request.params);
        if (!actual.threadId || !actual.turnId) return undefined;
        return identityReady.then(async () => {
          if (signal?.aborted || !codexTurnEventMatches(request.params, state)) return undefined;
          const handled = await handleDynamicTool(request, signal);
          return handled ?? forwardToClient();
        });
      }
      const mcp = method === MCP_ELICITATION ? mcpConfirmation(request.params) : null;
      if (method === MCP_ELICITATION && (!mcp || policyProfileId === "codex-never")) {
        return { action: "decline", content: null, _meta: null };
      }
      if (!mcp && !method.endsWith("requestApproval")) return { decision: "decline" };
      const title = mcp?.title || String(request.params?.reason || request.params?.item?.type || "Approval required");
      const allowsSession = mcp?.allowsSession || method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval";
      return requestAction(request, "approval", title, allowsSession ? ["allow", "allow_for_session", "deny"] : ["allow", "deny"]);
    });
    let discardClient = false;
    try {
      completion = client.waitForTurnCompletion();
      const started = await startCodexTurn({
        client,
        clientName,
        initialize: !entry.initialized,
        threadId: state.threadId,
        input,
        cwd,
        model,
        effort,
        serviceTier,
        approvalPolicy: policyProfileId === "codex-never" ? "never" : "on-request",
        dynamicTools,
        enableUserInput: true,
        regularChat: regularChat && !state.goalCommand,
        developerInstructions,
        trustedInstructions: state.goalCommand ? goalInstruction : trustedInstructions,
        onBeforeTurnStart: () => { state.turnStartRequested = true; },
        onThreadResolved: async ({ threadId }) => {
          state.threadId = threadId;
          entry.initialized = true;
          if (!sessionRef) {
            await resolveSession({ backendId: "codex", nativeSessionId: threadId });
            if (closed || entry.disconnected || sessionClients.get(entry.key) !== entry) {
              throw new Error("Codex session connection closed during resolution");
            }
            if (sessionClients.has(threadId) && sessionClients.get(threadId) !== entry) {
              throw new Error("Codex session already has a connection");
            }
            sessionClients.delete(entry.key);
            entry.key = threadId;
            sessionClients.set(threadId, entry);
          }
        },
      });
      state.threadId = started.threadId;
      if (!resumesExistingThread) state.outputTokenBaseline = 0;
      await onNativeTurnStarted?.(started);
      state.turnId = started.turnId;
      identityReadyResolve();
      completion?.expect?.({ threadId: state.threadId, turnId: state.turnId });
      emit("turn.started", { nativeTurnId: state.turnId });
      // turnId確定後はliveの通知が直接applyされるため、bufferedのflushはawaitを
      // 挟む前に行う。interrupt要求のawait中にliveが先に適用されると順序が崩れる。
      for (const notification of state.bufferedNotifications.splice(0)) {
        applyNotification(notification.method, notification.params);
      }
      if (!state.replyRequestId) state.offerReply();
      for (const [requestId, action] of state.actionById) announceAction(requestId, action);
      if (signal?.aborted) {
        await client.request("turn/interrupt", {
          threadId: state.threadId,
          turnId: state.turnId,
        }, 5000).catch(() => {});
      }
      await (completion?.promise || completion);
      await Promise.all(state.pendingMedia);
      const terminal = state.terminalNotification;
      if (state.mediaError) {
        if (terminal) state.mediaError.nativeActivity = "stopped";
        throw state.mediaError;
      }
      const status = codexTurnStatus(terminal?.params);
      // context length表示の更新源。raw経路のturn/completed usage抽出と同じ情報を
      // neutralイベントとしても届ける。
      const turnUsage = codexTurnCompletedUsage(terminal?.params);
      if (turnUsage) {
        emit("usage.updated", { usage: turnUsage });
      }
      if (terminal?.method === "turn/interrupted" || INTERRUPTED_TURN_STATUSES.has(status)) {
        return { outcome: "interrupted" };
      }
      if (terminal?.method !== "turn/completed" || !SUCCESSFUL_TURN_STATUSES.has(status)) {
        const error = new Error(String(terminal?.params?.turn?.error?.message || "Codex turn ended without completing"));
        if (terminal?.params?.turn?.error?.codexErrorInfo === "usageLimitExceeded") error.code = "usage_limit_exceeded";
        if (terminal?.method === "turn/completed") error.nativeActivity = "stopped";
        throw error;
      }
      return { outcome: "completed" };
    } catch (error) {
      discardClient = error?.nativeActivity !== "stopped";
      if (!state.turnStartRequested && error && typeof error === "object" && !error.nativeActivity) {
        error.nativeActivity = "not_started";
      }
      throw error;
    } finally {
      identityReadyResolve();
      state.finishReply("expired");
      await Promise.allSettled(state.pendingMedia);
      for (const action of state.actionById.values()) action.cancel();
      removeNotificationListener();
      removeServerRequestHandler();
      releaseOperation(entry, discardClient);
      activeRuns.delete(runId);
    }
  }

  async function compactSession({ sessionRef, cwd = "" }) {
    const threadId = String(sessionRef?.nativeSessionId || "").trim();
    const entry = acquireSessionClient(threadId, cwd);
    const { client } = entry;
    let failed = false;
    let method = "thread/compact/start";
    let sawActivity = false;
    let compactTurnId = "";
    let resolveCompletion;
    const completion = new Promise((resolve) => { resolveCompletion = resolve; });
    entry.onClose = resolveCompletion;
    let timer = null;
    const removeListener = client.addNotificationListener((notificationMethod, params) => {
      const eventThreadId = getCodexTurnEventIdentity(params).threadId;
      if (eventThreadId && eventThreadId !== threadId) return;
      if (notificationMethod === "item/started" && isCompactItem(params?.item)) {
        compactTurnId = getCodexTurnEventIdentity(params).turnId;
      }
      if (compactTurnId && codexTurnEventMatches(params, { threadId, turnId: compactTurnId })) {
        entry.operation?.observeNotification(notificationMethod, params);
      }
      if (notificationMethod === "thread/compacted") return resolveCompletion();
      if (notificationMethod === "thread/status/changed") {
        const status = codexThreadLiveStatus(params);
        if (status === "active") sawActivity = true;
        else if (status === "idle" && sawActivity) resolveCompletion();
      } else if (notificationMethod === "item/started" && isCompactItem(params?.item)) {
        sawActivity = true;
      } else if (notificationMethod === "item/completed" && isCompactItem(params?.item)) {
        resolveCompletion();
      } else if (notificationMethod === "turn/completed" && sawActivity) {
        resolveCompletion();
      }
    });
    let compactStarted = false;
    try {
      if (!entry.initialized) await initializeCodexClient(client, `${clientName}-compact`);
      await client.request("thread/read", { threadId, includeTurns: false }, 30000).catch(() => {});
      await resumeCodexThread(client, { threadId });
      entry.initialized = true;
      try {
        compactStarted = true;
        await client.request(method, { threadId }, 30000);
      } catch (error) {
        if (!/method[^\n]*(not found|unsupported)|unknown method/i.test(String(error?.message || ""))) throw error;
        method = "thread/compact";
        compactStarted = false;
        await client.request(method, { threadId }, compactTimeoutMs);
        return { sessionRef, method, accepted: true };
      }
      const timedOut = await Promise.race([
        completion.then(() => false),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(true), compactTimeoutMs);
          timer.unref?.();
        }),
      ]);
      if (timedOut) throw new Error("Codex compact completion timed out");
      if (entry.disconnected) throw new Error("Codex compact connection closed");
      return { sessionRef, method, accepted: true };
    } catch (error) {
      failed = true;
      if (error && typeof error === "object") error.nativeActivity = compactStarted ? "unknown" : "not_started";
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      entry.onClose = null;
      removeListener();
      releaseOperation(entry, failed);
    }
  }

  return {
    backendId: "codex",
    hasActiveSessions: () => nativeActiveThreads.size > 0 || [...children.values()].some(isActiveCodexChild),
    listActiveSessions: () => [...nativeActiveThreads.values()].map(({ identity }) => identity).filter((value) => value?.sessionRef),
    defaultDiscoveredSessionMode: "raw",
    getStatus: getStatus || (async () => {
      let catalog;
      try {
        catalog = await loadModels();
      } catch (error) {
        return {
          backendId: "codex",
          available: false,
          auth: { state: "unknown" },
          readiness: {
            ready: false,
            reason: error instanceof Error ? error.message : String(error || "Codex model catalog is unavailable"),
          },
        };
      }
      return {
        backendId: "codex",
        available: true,
        auth: { state: "unknown" },
        readiness: { ready: true },
        capabilities: {
          session: { resume: true, list: true, history: { read: true, delta: true } },
          turn: { interrupt: true },
          action: {
            kinds: dynamicTools ? ["approval", "dynamic_tool"] : ["approval"],
            decisions: dynamicTools
              ? ["allow", "allow_for_session", "deny", "result"]
              : ["allow", "allow_for_session", "deny"],
            policyProfiles: [
              { id: "codex-on-request", label: "On request", interactive: true, decisions: ["allow", "allow_for_session", "deny"] },
              { id: "codex-never", label: "Never", interactive: false, decisions: [] },
            ],
          },
          permission: { interactive: true },
          model: { select: true, effort: true, serviceTier: true, effortOptions: CODEX_EFFORT_OPTIONS, catalog },
          workspace: { projectCustomizations: true, admission: false },
          operations: { compact: true, schedule: true },
          event: { nativePayload: false },
          tool: { dynamic: Boolean(dynamicTools) },
          ...(media ? { mediaReferences: { version: 1, input: true, output: true } } : {}),
        },
      };
    }),
    startTurn,
    resolveSessionCwd,
    listSessions: typeof listSessions === "function"
      ? async (options) => {
        const page = await listSessions(options);
        return { ...page, sessions: withNativeThreadActivity(page?.sessions) };
      }
      : listSessions,
    listSessionsForDirectories: typeof listSessionsForDirectories === "function"
      ? async (options) => {
        const result = await listSessionsForDirectories(options);
        return {
          ...result,
          groups: (Array.isArray(result?.groups) ? result.groups : []).map((group) => ({
            ...group,
            sessions: withNativeThreadActivity(group?.sessions),
          })),
        };
      }
      : listSessionsForDirectories,
    listSessionChildren: typeof listSessionChildren === "function"
      ? async (options) => withNativeThreadActivity(await listSessionChildren(options))
      : listSessionChildren,
    readHistory,
    listModels: loadModels,
    compactSession,
    runGoalCommand(runId, isActive) {
      const state = activeRuns.get(runId);
      const current = () => activeRuns.get(runId) === state && !state.signal?.aborted && !state.terminalNotification && isActive();
      if (!state?.turnId || !current()) return { status: "context_expired" };
      // The original input is immutable. Concurrent or uncertain retries share one operation.
      return state.goalResult ??= executeCodexGoalCommand(state, current);
    },
    async interrupt({ runId }) {
      const state = activeRuns.get(runId);
      if (!state) return;
      if (state.threadId && state.turnId) {
        await state.client.request("turn/interrupt", {
          threadId: state.threadId,
          turnId: state.turnId,
        }, 5000).catch(() => {});
      } else if (!state.turnStartRequested) {
        state.client.close(1000, "interrupted_before_turn_start");
      }
    },
    async respondToAction({ runId, requestId, decision, result }) {
      const state = activeRuns.get(runId);
      if (state?.replyRequestId && state.replyRequestId === requestId && !state.terminalNotification && !state.signal?.aborted) {
        if ([...state.actionById.values()].some((action) => action.kind === "user_input")) {
          throw new Error("質問に回答してから送信してください");
        }
        const text = firstNonEmptyString(result?.text);
        if (decision !== "result" || !text) throw new Error("Invalid Codex turn input");
        await state.client.request("turn/steer", {
          threadId: state.threadId, expectedTurnId: state.turnId,
          clientUserMessageId: CODEX_REPLY_PREFIX + requestId, input: [{ type: "text", text }],
        });
        // A new question may have replaced this request while the RPC was in flight.
        if (state.replyRequestId === requestId) {
          state.finishReply("completed");
          state.offerReply();
        }
        return;
      }
      const action = state?.actionById.get(requestId);
      if (!action?.announced || state.signal?.aborted || state.terminalNotification) throw new Error("Codex approval expired");
      if (!action.decisions.includes(decision)) throw new Error("Invalid Codex action decision");
      if (action.kind === "user_input") {
        if (!isValidUserInputResponse(action.request.params, result)) throw new Error("Invalid Codex question answers");
        const answers = result.answers;
        action.finish({ answers }, Object.keys(answers).length ? "completed" : "skipped");
        return;
      }
      if (action.kind === "dynamic_tool") {
        action.finish(result, "completed");
        return;
      }
      const forSession = decision === "allow_for_session";
      const allowed = decision === "allow" || forSession;
      const response = action.request.method === MCP_ELICITATION
        ? { action: allowed ? "accept" : "decline", content: allowed ? {} : null, _meta: forSession ? { persist: "session" } : null }
        : { decision: forSession ? "acceptForSession" : allowed ? "accept" : "decline" };
      action.finish(response, allowed ? "allowed" : "denied", decision);
    },
    async recoverSession({ sessionRef }) {
      const client = createClient({});
      try {
        await initializeCodexClient(client, `${clientName}-recovery`);
        const threadId = String(sessionRef?.nativeSessionId || "").trim();
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const read = await client.request("thread/read", { threadId, includeTurns: true }, 30000);
          const turn = codexRecoveryTurn(read);
          if (!turn.status || STOPPED_TURN_STATUSES.has(turn.status)) return { nativeActivity: "stopped" };
          if (!ACTIVE_TURN_STATUSES.has(turn.status) || !turn.turnId) return { nativeActivity: "unknown" };
          if (attempt === 0) {
            await client.request("turn/interrupt", { threadId, turnId: turn.turnId }, 5000).catch(() => {});
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        return { nativeActivity: "unknown" };
      } catch {
        return { nativeActivity: "unknown" };
      } finally {
        client.close();
      }
    },
    setBrowserControlSession(sessionRef) {
      browserThreadId = sessionRef?.backendId === "codex" ? sessionRef.nativeSessionId : "";
      refreshIdleTimers();
    },
    releaseSession({ sessionRef }) {
      const entry = sessionClients.get(sessionRef?.nativeSessionId);
      if (!entry) return;
      entry.client.close(1000, "session released");
      forgetSessionClient(entry);
    },
    releaseWorkspaceSessions({ canonicalRoot }) {
      for (const entry of sessionClients.values()) {
        if (entry.cwd !== canonicalRoot && !entry.cwd?.startsWith(`${canonicalRoot}/`)) continue;
        if (entry.busy) entry.releaseWhenIdle = true;
        else {
          entry.client.close(1000, "workspace released");
          forgetSessionClient(entry);
        }
      }
    },
    async close() {
      closed = true;
      for (const entry of sessionClients.values()) {
        entry.client.close(1001, "backend closed");
        forgetSessionClient(entry);
      }
      activeRuns.clear();
    },
  };
}

export async function executeCodexTurn(options) {
  const { client } = options;
  if (typeof client?.addNotificationListener !== "function") {
    throw new Error("client.addNotificationListener is required");
  }

  let lastAgentMessageText = "";
  let turnCompleted = false;
  let turnError;
  let expectedThreadId = "";
  let expectedTurnId = "";
  const notificationsBeforeTurnStarted = [];
  const applyOwnedNotification = (method, params) => {
    if (!codexTurnEventMatches(params, { threadId: expectedThreadId, turnId: expectedTurnId })) return;
    if (method === "turn/completed") {
      const status = String(params?.turn?.status || params?.status || "").trim().toLowerCase();
      turnCompleted = SUCCESSFUL_TURN_STATUSES.has(status);
      turnError = params?.turn?.error;
      return;
    }
    if (method === "item/agentMessage/delta") {
      lastAgentMessageText += String(params?.delta || "");
      return;
    }
    if (method !== "item/completed" || String(params?.item?.type || "").trim() !== "agentMessage") return;
    const completedText = extractCodexAgentMessageText(params.item);
    if (completedText) lastAgentMessageText = completedText;
  };
  const removeNotificationListener = client.addNotificationListener((method, params) => {
    if (!expectedTurnId) {
      notificationsBeforeTurnStarted.push({ method, params });
      return;
    }
    applyOwnedNotification(method, params);
  });
  try {
    const completion = client.waitForTurnCompletion();
    const started = await startCodexTurn(options);
    expectedThreadId = started.threadId;
    expectedTurnId = started.turnId;
    completion?.expect?.({ threadId: expectedThreadId, turnId: expectedTurnId });
    for (const notification of notificationsBeforeTurnStarted.splice(0)) {
      applyOwnedNotification(notification.method, notification.params);
    }
    await (completion?.promise || completion);
    if (!turnCompleted) {
      const error = new Error(String(turnError?.message || "Codex turn ended without completing"));
      if (turnError?.codexErrorInfo === "usageLimitExceeded") error.code = "usage_limit_exceeded";
      throw error;
    }
    return { threadId: expectedThreadId, turnId: expectedTurnId, lastAgentMessageText };
  } finally {
    removeNotificationListener();
  }
}
