import { parseReplyQuestions, type ReplyQuestion } from "../../agent/questions";
import { parseMediaImages } from "../../agent/media";
import type { MediaSend } from "../../agent/media";
import { getVoiceControl } from "../../appControl/voiceControl";
import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { Alert } from "react-native";
import {
  deriveCodexSessionStateFromSnapshot,
  isCodexAppServerTurnInterruptedError,
  startCodexAppServerTurn,
  type CodexAppServerTurnResult,
  type CodexAppServerTurnSession,
} from "../../codex/codexAppServerClient";
import type { ApprovalAction, ApprovalRequest } from "../../codex/approvalFlow";
import type { CodexCommandExecutionInfo } from "../../codex/client/types";
import type { CalendarToolResult } from "../../calendar/calendarToolSpecs";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import { normalizeModelRef, type CodexApprovalPolicy, type ReasoningEffort } from "../utils/settingsParsers";
import { serviceTierForModel } from "../modelOptions";
import { codexItemMessageId } from "../utils/codexItemMessageId";
import { resolveCodexItemRuntimeStatus } from "../utils/statusIcons";
import {
  appendQuestionReply,
  settleRunningCommandExecution,
  upsertCommandExecutionMessage,
} from "../utils/sessionRuntimeStatus";
import type { LlmUiStatus } from "./useLlmRequestStatus";
import type {
  ComposerInputDisposition,
  LlmMessageCompletion,
  TtsPlaybackTarget,
} from "../types/appTypes";
import type {
  ConversationRuntimeRequestLifecycle,
  ConversationRuntimeRequestSnapshotInput,
} from "./useConversationRuntimeStoreController";

type ConversationMessageLike = {
  id: string;
  role: "user" | "assistant";
  content: string;
};

type PanelConversationWriteOptions = {
  contextUsedPct?: number | null;
  isResponding?: boolean;
  selectedThreadStatusType?: string;
  sessionId?: string;
  sessionMaterialized?: boolean;
  adoptFromSessionId?: string;
  clearRespondingRequestStartedAtMs?: number | null;
};

type SttMessageMetaLike = {
  source: "recording_uri" | "native_direct";
};

type SessionDiagLogOptions = {
  detailed?: boolean;
  throttleMs?: number;
  throttleKey?: string;
};

type UseCodexReplyRequestOptions<
  TMessage extends ConversationMessageLike,
  TSttMeta extends SttMessageMetaLike,
  THistoryEntry,
> = {
  transcript: string;
  codexWsUrl: string;
  runnerToken: string;
  runnerWebSocketManager?: RunnerWebSocketManager;
  llmBackend: string;
  modelOptions?: readonly {
    modelId: string;
    backendId: string;
    supportsReasoningEffort?: boolean;
    effortOptions?: readonly ReasoningEffort[];
    serviceTiers?: readonly string[];
    selectable?: boolean;
  }[];
  modelRef: string;
  reasoningEffort: ReasoningEffort;
  codexApprovalPolicy: CodexApprovalPolicy;
  onCalendarToolCall?: (message: unknown) => Promise<CalendarToolResult<unknown>>;
  onCalendarRequestCancel?: (requestId: string) => void;
  autoSpeakAfterReply: boolean;
  isChatOpenForAutoSpeech?: (target: TtsPlaybackTarget) => boolean;
  conversationMessagesRef: MutableRefObject<TMessage[]>;
  replyLoadingRef: MutableRefObject<boolean>;
  streamSocketRef: MutableRefObject<WebSocket | null>;
  streamAudioWaveformBarsRef: MutableRefObject<number[][]>;
  streamTtsSuppressedRef: MutableRefObject<boolean>;
  llmRequestStartedAtRef: MutableRefObject<number>;
  setTranscript: (value: string) => void;
  onMessageAccepted: (message: string, sessionId: string | undefined, backendId: string) => void;
  setReply: (value: string) => void;
  setReplyLoadingWithRef: (loading: boolean) => void;
  setError: (value: string) => void;
  setReplyDebug: (value: string | ((prev: string) => string)) => void;
  setStreamMode: (value: string) => void;
  setStreamLlmNativeDeltaCount: (value: number) => void;
  setStreamLlmPseudoDeltaCount: (value: number | ((prev: number) => number)) => void;
  setStreamFirstNativeDeltaOffsetMs: (value: number | null) => void;
  resetStreamLlmDeltas: () => void;
  resetStreamLlmProgress: () => void;
  resetStreamSegments: () => void;
  setStreamWaveformPreview: (value: number[]) => void;
  setTtsPlaybackMessageIdWithRef: (value: string) => void;
  setStreamReplyYouTubeVideoIdsWithRef: (ids: string[]) => void;
  clearStreamAudioQueue: () => void;
  runSlashCommand: (
    text: string,
    options: {
      clearInput: boolean;
      inputDisposition?: ComposerInputDisposition;
      onAccepted?: () => void;
      sttMeta?: TSttMeta;
      panelId?: string;
      sessionSnapshot?: ReplyRequestSessionSnapshot;
    }
  ) => Promise<boolean>;
  prepareChatForOutgoingMessageWindow: () => void;
  setConversationMessagesWithLimit: (messages: TMessage[]) => TMessage[];
  buildConversationMessage: (
    role: "user" | "assistant",
    content: string,
    extra?: Record<string, unknown>
  ) => TMessage;
  setHistory: (updater: (prev: THistoryEntry[]) => THistoryEntry[]) => void;
  createHistoryEntry: (params: { transcript: string; reply: string }) => THistoryEntry;
  getPanelConversationMessages?: (panelId: string) => TMessage[];
  getSessionConversationMessages?: (sessionId: string) => TMessage[];
  setPanelConversationMessages?: (
    panelId: string,
    messages: TMessage[],
    options?: PanelConversationWriteOptions
  ) => void;
  normalizedLlmDirectoryForRequest: () => string;
  syncLlmConversationSessionId: (
    value: unknown,
    options?: { expectedCurrentSessionId?: unknown; syncSelected?: boolean }
  ) => boolean;
  rememberKnownCodexThreadId?: (value: unknown) => void;
  handleApprovalRequest: (request: ApprovalRequest) => Promise<ApprovalAction> | ApprovalAction;
  onApprovalRequestResolved?: (request: ApprovalRequest) => void;
  setSelectedThreadStatusType: (statusType: string) => void;
  appendLlmDelta: (source: "native", delta: string) => void;
  applyAssistantReply: (raw: string) => string;
  updateLlmStatus: (status: LlmUiStatus, detail?: string) => void;
  startLlmRequest: (status: LlmUiStatus, detail?: string) => void;
  finishLlmRequest: (status: LlmUiStatus, detail?: string) => void;
  parseContextUsageUsedPct: (raw: unknown) => number | null;
  fetchRunnerSessionContextUsedPct: (
    sessionId: string,
    directory: string,
    options?: { backendId?: string }
  ) => Promise<number | null>;
  extractYouTubeVideoIds: (text: string) => string[];
  stripYouTubeTags: (text: string) => string;
  fetchYouTubeVideoMetadata: (videoIds: string[]) => Promise<void>;
  synthesizeSpeechStream: (textOverride?: string, options?: TtsPlaybackTarget) => Promise<void>;
  playUiSfx: (key: "send" | "reply") => void;
  logAuto: (event: string, payload?: Record<string, unknown>) => void;
  logSessionDiag: (
    event: string,
    payload?: Record<string, unknown>,
    options?: SessionDiagLogOptions
  ) => void;
  uploadCodexWsPreflightLog: (params: {
    phase: string;
    targetWsUrl: string;
    targetWsToken: string;
    extra?: Record<string, unknown>;
  }) => Promise<string>;
  trimForInline: (value: string, maxChars: number) => string;
  reportError: (raw: unknown, scope?: string) => void;
  updateConversationRuntimeRequest?: (input: ConversationRuntimeRequestSnapshotInput) => void;
  onLlmMessageCompleted?: (completion: LlmMessageCompletion) => void | Promise<void>;
  startCodexRelayObserverForSession?: (
    threadIdRaw: unknown,
    options?: {
      directory?: string;
      startedAtMs?: number | null;
      resumeFromSeq?: number;
      ignoreWatermark?: boolean;
      reason?: string;
      panelId?: string;
      agentBackendId?: string;
    }
  ) => boolean;
  // queue経路のobserver起動でwatermark無視(承認待ち中のpending approval replay)を
  // 判定するためのruntime status参照。
  getSessionRuntimeStatus?: (sessionIdRaw: unknown) => { waitingApproval?: boolean } | undefined;
};

type ReplyRequestSessionSnapshot = {
  backendId?: string;
  sessionId?: string;
  threadId?: string;
  directory?: string;
  directoryDisplayName?: string;
  sessionTitle?: string;
  modelRef?: string;
  reasoningEffort?: ReasoningEffort | string;
  serviceTier?: string;
  source?: string;
};

type ReplyRequestOptions<TSttMeta> = {
  inputDisposition?: ComposerInputDisposition;
  sttMeta?: TSttMeta;
  panelId?: string;
  sessionSnapshot?: ReplyRequestSessionSnapshot;
  onAccepted?: () => void;
  media?: MediaSend;
  onNativeAccepted?: () => void;
};

export type SendReplyRequestRejectReason =
  | "empty_transcript"
  | "active_request"
  | "missing_codex_ws_url"
  | "model_unavailable"
  | "model_backend_mismatch";

// Contract: sendReplyRequest resolves void when the request was accepted
// (slash-handled, queued, or dispatched as a turn) — the composer is cleared
// synchronously at the acceptance point. A `{ rejected }` result means nothing
// was sent and the composer content was intentionally kept; callers must
// surface the rejection to the user instead of failing silently.
export type SendReplyRequestResult = { rejected: SendReplyRequestRejectReason } | void;

type InFlightCodexTurnRequest = {
  requestId: string;
  requestSeq: number;
  panelId: string;
  session: CodexAppServerTurnSession;
  threadId: string;
  startedAt: number;
};

type InFlightThreadState = {
  requestId: string;
  requestSeq: number;
  panelId: string;
  startedAt: number;
  status: LlmUiStatus;
  statusDetail: string;
  replyBuffer: string;
  lastProgressAtMs: number;
};

type PanelRequestState = {
  ownedRequestSeqs: Set<number>;
  cancelledRequestSeqs: Set<number>;
  activeRequestSeq: number;
  activeRequestThreadId: string;
  activeRequestSeqByThreadId: Record<string, number>;
  inFlightTurnRequestBySeq: Record<number, InFlightCodexTurnRequest>;
};

const LEGACY_MAIN_PANEL_ID = "main";

// A thread whose in-flight turn has produced no Codex event for this long is treated as
// lost (e.g. its relay notifications were misrouted) when the user sends the next
// message: the stale turn is interrupted and its send gate released instead of
// silently dropping the new message forever. Long enough that a quiet-but-alive tool
// run is unlikely to be cut; turns waiting on an approval are never expired. A command
// execution that stays silent past the window can still be expired — accepted tradeoff:
// expiry only fires when the user actively sends again on this thread, and the
// interrupt is delivered to the runner either way.
const STALE_ACTIVE_TURN_TIMEOUT_MS = 5 * 60_000;

function normalizePanelId(panelIdRaw: unknown): string {
  const panelId = String(panelIdRaw || "").trim();
  if (!panelId || panelId === LEGACY_MAIN_PANEL_ID) return "";
  return panelId;
}

function createInitialPanelRequestState(): PanelRequestState {
  return {
    ownedRequestSeqs: new Set(),
    cancelledRequestSeqs: new Set(),
    activeRequestSeq: 0,
    activeRequestThreadId: "",
    activeRequestSeqByThreadId: {},
    inFlightTurnRequestBySeq: {},
  };
}

function isThreadResumeRpcTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || "");
  return (
    message.includes("Codex app-server RPC timeout") &&
    message.includes("thread/resume")
  );
}

function createReplyTraceId(requestSeq: number): string {
  const nowPart = Date.now().toString(36);
  const seqPart = Math.max(0, Math.floor(Number(requestSeq) || 0)).toString(36);
  const randPart = Math.floor(Math.random() * 0xffffff).toString(36).padStart(4, "0");
  return `reply-${nowPart}-${seqPart}-${randPart}`;
}

function normalizeReasoningEffort(raw: unknown, fallback: ReasoningEffort): ReasoningEffort {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max" || value === "ultra") {
    return value;
  }
  return fallback;
}

export function useCodexReplyRequest<
  TMessage extends ConversationMessageLike,
  TSttMeta extends SttMessageMetaLike,
  THistoryEntry,
>(options: UseCodexReplyRequestOptions<TMessage, TSttMeta, THistoryEntry>) {
  const optionsRef = useRef(options);
  const nextRequestSeqRef = useRef(0);
  const panelRequestStateByIdRef = useRef<Record<string, PanelRequestState>>({});
  const inFlightByThreadRef = useRef<Record<string, InFlightThreadState>>({});

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const getPanelRequestState = useCallback((panelIdRaw: unknown, create = false) => {
    const panelId = normalizePanelId(panelIdRaw);
    const existing = panelRequestStateByIdRef.current[panelId];
    if (existing) return existing;
    if (!create) return null;
    const next = createInitialPanelRequestState();
    panelRequestStateByIdRef.current[panelId] = next;
    return next;
  }, []);

  const resolveRequestControlTarget = useCallback((panelIdRaw: unknown, threadIdRaw?: unknown) => {
    const targetPanelId = normalizePanelId(panelIdRaw);
    const targetThreadId = String(threadIdRaw || "").trim();
    const panelState = getPanelRequestState(targetPanelId);
    const inFlight = Object.values(panelState?.inFlightTurnRequestBySeq || {})
      .filter((request) => !targetThreadId || request.threadId === targetThreadId)
      .sort((left, right) => right.requestSeq - left.requestSeq)[0] || null;
    const panelActiveRequestSeq = (
      targetThreadId
        ? (panelState?.activeRequestSeqByThreadId[targetThreadId] || 0)
        : (panelState?.activeRequestSeq || 0)
    );
    const requestSeq = inFlight?.requestSeq || panelActiveRequestSeq;
    const globalInFlightOwnerPanelId = Object.values(inFlightByThreadRef.current)
      .find((state) => Number(state?.requestSeq) === requestSeq)?.panelId;
    const ownerPanelId = String(
      inFlight?.panelId ||
      globalInFlightOwnerPanelId ||
      (panelActiveRequestSeq > 0 ? targetPanelId : "")
    ).trim();
    return {
      panelState,
      inFlight,
      requestSeq,
      ownerPanelId: normalizePanelId(ownerPanelId),
      sessionId: String(inFlight?.threadId || targetThreadId || "").trim(),
    };
  }, [getPanelRequestState]);

  const clearPanelRequestTracking = useCallback((panelIdRaw: unknown, requestSeqRaw: unknown, threadIdRaw?: unknown) => {
    const requestSeq = Number(requestSeqRaw);
    const threadId = String(threadIdRaw || "").trim();
    const panelState = getPanelRequestState(panelIdRaw);
    const result = {
      clearedRequestOwnership: false,
      clearedPanelActive: false,
      clearedThreadActive: false,
      clearedPanelInFlight: false,
      clearedThreadInFlight: false,
    };
    if (!panelState || !Number.isFinite(requestSeq) || requestSeq <= 0) return result;
    result.clearedRequestOwnership = panelState.ownedRequestSeqs.delete(requestSeq);
    const threadIdsToClear = new Set<string>();
    if (threadId) threadIdsToClear.add(threadId);
    if (panelState.activeRequestSeq === requestSeq) {
      const activeThreadId = String(panelState.activeRequestThreadId || "").trim();
      if (activeThreadId) threadIdsToClear.add(activeThreadId);
    }
    for (const [candidateThreadId, activeRequestSeq] of Object.entries(panelState.activeRequestSeqByThreadId)) {
      if (activeRequestSeq === requestSeq) threadIdsToClear.add(candidateThreadId);
    }
    const inFlightRequest = panelState.inFlightTurnRequestBySeq[requestSeq];
    if (inFlightRequest) {
      if (inFlightRequest.threadId) threadIdsToClear.add(inFlightRequest.threadId);
      delete panelState.inFlightTurnRequestBySeq[requestSeq];
      result.clearedPanelInFlight = true;
      result.clearedThreadInFlight = true;
    }
    if (panelState.activeRequestSeq === requestSeq) {
      panelState.activeRequestSeq = 0;
      panelState.activeRequestThreadId = "";
      result.clearedPanelActive = true;
    }
    for (const candidateThreadId of threadIdsToClear) {
      if (panelState.activeRequestSeqByThreadId[candidateThreadId] === requestSeq) {
        delete panelState.activeRequestSeqByThreadId[candidateThreadId];
        result.clearedThreadActive = true;
      }
    }
    panelState.cancelledRequestSeqs.delete(requestSeq);
    return result;
  }, [getPanelRequestState]);

  const sendReplyRequest = useCallback(async (
    transcriptOverride?: string,
    requestOptions?: ReplyRequestOptions<TSttMeta>
  ): Promise<SendReplyRequestResult> => {
    const current = optionsRef.current;
    const requestPanelId = normalizePanelId(requestOptions?.panelId);
    const panelRequestState = getPanelRequestState(requestPanelId, true)!;
    const effectiveTranscript = (transcriptOverride ?? current.transcript).trim();
    const targetCodexWsUrl = current.codexWsUrl.trim();
    const clearInput = typeof transcriptOverride === "undefined";
    const requestSnapshot = requestOptions?.sessionSnapshot;
    const requestBackendId = String(requestSnapshot?.backendId || current.llmBackend || "codex").trim() || "codex";
    const requestUiSessionId = String(requestSnapshot?.sessionId || "").trim();
    const requestThreadId = String(
      requestSnapshot?.threadId || ""
    ).trim();
    const requestDirectory = String(
      requestSnapshot?.directory || current.normalizedLlmDirectoryForRequest() || ""
    ).trim();
    const appControlOrigin = current.runnerWebSocketManager
      ? getVoiceControl(current.runnerWebSocketManager).origin(requestPanelId, {
        kind: "session", sessionRef: { backendId: requestBackendId, nativeSessionId: requestThreadId || null }, cwd: requestDirectory,
      }) : undefined;
    const requestSnapshotSource = String(requestSnapshot?.source || "").trim();
    let requestThreadKey = requestThreadId || requestUiSessionId;
    const requestSessionAdoptionSourceId = requestThreadKey || requestUiSessionId;
    const requestModelRef = normalizeModelRef(requestSnapshot?.modelRef || current.modelRef);
    const hasModelCatalog = Array.isArray(current.modelOptions);
    const sameBackendModelOption = current.modelOptions?.find(
      (option) => option.modelId === requestModelRef && option.backendId === requestBackendId
    );
    const requestModelOption = sameBackendModelOption?.selectable === false ? undefined : sameBackendModelOption;
    const modelBackendId = String(
      sameBackendModelOption?.backendId || current.modelOptions?.find((option) => option.modelId === requestModelRef)?.backendId || requestBackendId
    ).trim() || requestBackendId;
    const normalizedReasoningEffort = requestModelOption?.supportsReasoningEffort === false || (hasModelCatalog && !requestModelOption)
      ? ""
      : normalizeReasoningEffort(requestSnapshot?.reasoningEffort, current.reasoningEffort);
    // Backendがadvertiseしたeffort catalog外の値は送らず、Backend既定に任せる
    // (例: Codexで保存したultraをClaude modelへ持ち込んだ場合)。
    const requestModelEffortOptions = requestModelOption?.effortOptions;
    const requestReasoningEffort = requestModelEffortOptions !== undefined && normalizedReasoningEffort &&
      !requestModelEffortOptions.includes(normalizedReasoningEffort)
      ? ""
      : normalizedReasoningEffort;
    const requestTurnModelRef = hasModelCatalog && !requestModelOption ? "" : requestModelRef;
    if (!requestOptions?.media && await current.runSlashCommand(effectiveTranscript, {
      clearInput,
      inputDisposition: requestOptions?.inputDisposition,
      onAccepted: requestOptions?.onAccepted,
      sttMeta: requestOptions?.sttMeta,
      panelId: requestPanelId,
      sessionSnapshot: requestOptions?.sessionSnapshot,
    })) {
      current.logSessionDiag("reply_http_send_skipped", {
        reason: "slash_command",
        panelId: requestPanelId,
        sessionId: String(requestOptions?.sessionSnapshot?.sessionId || "").trim() || undefined,
        directory: String(requestOptions?.sessionSnapshot?.directory || "").trim() || undefined,
        transcriptChars: effectiveTranscript.length,
      }, { throttleMs: 0 });
      return;
    }
    if (modelBackendId !== requestBackendId) {
      current.logSessionDiag("reply_http_send_skipped", {
        reason: "model_backend_mismatch",
        requestBackendId,
        modelBackendId,
        requestModelRef,
      }, { throttleMs: 0 });
      return { rejected: "model_backend_mismatch" };
    }
    if (hasModelCatalog && !requestThreadId && !requestModelOption) {
      current.logSessionDiag("reply_http_send_skipped", {
        reason: "model_unavailable",
        requestBackendId,
        requestModelRef,
      }, { throttleMs: 0 });
      return { rejected: "model_unavailable" };
    }
    // Send-gate liveness: an in-flight turn that stopped producing events (and is not
    // waiting on an approval) must not block this thread's sends forever. Interrupt it,
    // surface the failure through the runtime request store, and release the gate.
    const releaseStaleActiveTurnGate = () => {
      if (!requestThreadKey) return false;
      const staleSeq = panelRequestState.activeRequestSeqByThreadId[requestThreadKey] || 0;
      if (staleSeq <= 0) return false;
      const inFlightState = inFlightByThreadRef.current[requestThreadKey];
      const staleTurnRequest = panelRequestState.inFlightTurnRequestBySeq[staleSeq];
      if (inFlightState && inFlightState.requestSeq !== staleSeq) return false;
      if (staleTurnRequest && staleTurnRequest.requestSeq !== staleSeq) return false;
      if (inFlightState?.status === "tool_waiting_approval") return false;
      const lastProgressAtMs = Math.max(
        Number(inFlightState?.lastProgressAtMs || 0),
        Number(inFlightState?.startedAt || 0),
        Number(staleTurnRequest?.startedAt || 0)
      );
      // No tracked session and no timestamps means the gate leaked; release immediately.
      if (lastProgressAtMs > 0 && Date.now() - lastProgressAtMs < STALE_ACTIVE_TURN_TIMEOUT_MS) {
        return false;
      }
      if (lastProgressAtMs <= 0 && (inFlightState || staleTurnRequest)) return false;
      current.logSessionDiag("reply_http_active_request_expired", {
        panelId: requestPanelId,
        requestThreadKey,
        staleRequestSeq: staleSeq,
        staleRequestId: String(inFlightState?.requestId || staleTurnRequest?.requestId || ""),
        lastProgressAgoMs: lastProgressAtMs > 0 ? Date.now() - lastProgressAtMs : null,
        hadInFlightSession: !!staleTurnRequest,
      }, { throttleMs: 0 });
      if (typeof current.updateConversationRuntimeRequest === "function") {
        current.updateConversationRuntimeRequest({
          requestId: String(inFlightState?.requestId || staleTurnRequest?.requestId || `reply-stale-${staleSeq}`),
          requestSeq: staleSeq,
          sessionId: requestThreadKey,
          sourcePanelId: requestPanelId,
          threadId: requestThreadKey,
          lifecycle: "error",
          status: "error",
          statusDetail: "応答が届かなくなったため中断しました",
          startedAtMs: Number(staleTurnRequest?.startedAt || inFlightState?.startedAt || Date.now()),
          updatedAtMs: Date.now(),
          completedAtMs: Date.now(),
        });
      }
      if (staleTurnRequest) {
        void Promise.resolve()
          .then(() => staleTurnRequest.session.interrupt())
          .catch(() => undefined);
      }
      delete inFlightByThreadRef.current[requestThreadKey];
      clearPanelRequestTracking(requestPanelId, staleSeq, requestThreadKey);
      return true;
    };
    let activeRequestSeqForThread = requestThreadKey
      ? (panelRequestState.activeRequestSeqByThreadId[requestThreadKey] || 0)
      : 0;
    let shouldBlockForActiveRequest = requestThreadKey
      ? activeRequestSeqForThread > 0
      : panelRequestState.activeRequestSeq > 0;
    if (shouldBlockForActiveRequest && requestThreadKey && releaseStaleActiveTurnGate()) {
      activeRequestSeqForThread = panelRequestState.activeRequestSeqByThreadId[requestThreadKey] || 0;
      shouldBlockForActiveRequest = activeRequestSeqForThread > 0;
    }
    const hasInput = Boolean(effectiveTranscript || requestOptions?.media?.images.length);
    if (!hasInput || shouldBlockForActiveRequest) {
      current.logSessionDiag("reply_http_send_skipped", {
        reason: !hasInput
          ? "empty_transcript"
          : (requestThreadKey ? "thread_reply_loading" : "panel_reply_loading"),
        panelId: requestPanelId,
        requestThreadId: requestThreadId || undefined,
        requestUiSessionId: requestUiSessionId || undefined,
        requestThreadKey: requestThreadKey || undefined,
        transcriptChars: effectiveTranscript.length,
        panelActiveRequestSeq: panelRequestState.activeRequestSeq,
        threadActiveRequestSeq: activeRequestSeqForThread,
      }, { throttleMs: 0 });
      return { rejected: !hasInput ? "empty_transcript" : "active_request" };
    }
    if (!targetCodexWsUrl) {
      current.logSessionDiag("reply_http_send_skipped", {
        reason: "missing_codex_ws_url",
        transcriptChars: effectiveTranscript.length,
      }, { throttleMs: 0 });
      return { rejected: "missing_codex_ws_url" };
    }
    const requestSeq = nextRequestSeqRef.current + 1;
    nextRequestSeqRef.current = requestSeq;
    panelRequestState.ownedRequestSeqs.add(requestSeq);
    panelRequestState.activeRequestSeq = requestSeq;
    panelRequestState.activeRequestThreadId = requestThreadKey;
    if (requestThreadKey) {
      panelRequestState.activeRequestSeqByThreadId[requestThreadKey] = requestSeq;
    }
    panelRequestState.cancelledRequestSeqs.delete(requestSeq);
    const requestTraceId = createReplyTraceId(requestSeq);
    current.logSessionDiag("reply_http_panel_request_state_begin", {
      requestTraceId,
      requestSeq,
      requestPanelId,
      requestUiSessionId: requestUiSessionId || undefined,
      requestThreadId: requestThreadId || undefined,
      requestThreadKey: requestThreadKey || undefined,
      activeRequestSeq: panelRequestState.activeRequestSeq,
      activeRequestThreadId: panelRequestState.activeRequestThreadId || undefined,
      activeThreadKeys: Object.keys(panelRequestState.activeRequestSeqByThreadId),
      cancelledRequestSeqs: Array.from(panelRequestState.cancelledRequestSeqs),
      inFlightRequestSeqs: Object.keys(panelRequestState.inFlightTurnRequestBySeq),
    }, { throttleMs: 0 });
    // Acceptance choke point: the request is committed to a turn, so clear the
    // composer synchronously before network I/O. A rejected send never reaches here.
    let composerAccepted = false;
    const acceptComposer = () => {
      if (composerAccepted) return;
      composerAccepted = true;
      current.onMessageAccepted(effectiveTranscript, requestUiSessionId || requestThreadId, requestBackendId);
      requestOptions?.onAccepted?.();
      if (clearInput && (!requestOptions?.media || optionsRef.current.transcript === effectiveTranscript)) current.setTranscript("");
    };
    // Managed originals stay in the durable draft until the Runner acknowledges
    // its protected operation. A dropped response must not clear the draft.
    if (!requestOptions?.media) acceptComposer();
    const replyRequestStartedAt = Date.now();
    // Runner acceptance is the queue boundary for every backend. If compaction
    // owns the session lease, agent-service starts this accepted run after release.
    let trackedThreadId = requestThreadId || requestUiSessionId;
    const getConversationMessagesForRequest = (sessionIdRaw?: string): TMessage[] => {
      const sessionId = String(
        sessionIdRaw || trackedThreadId || requestThreadId || requestUiSessionId || ""
      ).trim();
      if (sessionId && typeof current.getSessionConversationMessages === "function") {
        return current.getSessionConversationMessages(sessionId);
      }
      if (typeof current.getPanelConversationMessages === "function") {
        const panelMessages = current.getPanelConversationMessages(requestPanelId);
        if (Array.isArray(panelMessages) && panelMessages.length > 0) return panelMessages;
      }
      return [];
    };
    const setConversationMessagesForPanel = (
      panelId: string,
      messages: TMessage[],
      options?: PanelConversationWriteOptions
    ) => {
      const normalizedPanelId = normalizePanelId(panelId);
      if (typeof current.setPanelConversationMessages === "function") {
        current.setPanelConversationMessages(normalizedPanelId, messages, options);
        return;
      }
    };
    const activeRequestSeqForCurrentThread = () => {
      const state = getPanelRequestState(requestPanelId);
      if (!state) return 0;
      return requestThreadKey
        ? (state.activeRequestSeqByThreadId[requestThreadKey] || 0)
        : state.activeRequestSeq;
    };
    const isActiveRequest = () => {
      const state = getPanelRequestState(requestPanelId);
      return state?.ownedRequestSeqs.has(requestSeq) === true;
    };
    const isCancelledRequest = () => {
      const state = getPanelRequestState(requestPanelId);
      return state?.cancelledRequestSeqs.has(requestSeq) === true;
    };
    let finalUiSettled = false;
    const panelStreamingAssistantMessageId = `assistant-stream-${requestTraceId}`;
    let nativeDeltaCount = 0;
    let firstDeltaAtMs = 0;
    let lastDeltaAtMs = 0;
    let codexEventCount = 0;
    let lastCodexEvent = "";
    let latestContextUsedPct: number | null = null;
    const logTurnDiag = (event: string, payload: Record<string, unknown> = {}) => {
      current.logSessionDiag(event, {
        requestTraceId,
        requestSeq,
        requestPanelId,
        requestUiSessionId,
        requestThreadId,
        trackedThreadId,
        directory: requestDirectory,
        modelRef: requestModelRef,
        reasoningEffort: requestReasoningEffort,
        requestSnapshotSource,
        panelActiveRequestSeq: getPanelRequestState(requestPanelId)?.activeRequestSeq || 0,
        requestCancelled: getPanelRequestState(requestPanelId)?.cancelledRequestSeqs.has(requestSeq) === true,
        requestThreadKey: requestThreadKey || undefined,
        threadActiveRequestSeq: activeRequestSeqForCurrentThread(),
        ...payload,
      }, {
        throttleMs: 0,
        throttleKey: `${event}:${requestSeq}:${Date.now()}`,
      });
    };
    const updateRuntimeRequest = (
      lifecycle: ConversationRuntimeRequestLifecycle,
      status: string,
      statusDetail: string,
      overrides: {
        sessionId?: string;
        threadId?: string;
        updatedAtMs?: number;
        completedAtMs?: number | null;
      } = {}
    ) => {
      if (typeof current.updateConversationRuntimeRequest !== "function") return;
      const sessionId = String(
        overrides.sessionId ||
        trackedThreadId ||
        requestThreadId ||
        requestUiSessionId ||
        ""
      ).trim();
      if (!sessionId) return;
      current.updateConversationRuntimeRequest({
        requestId: requestTraceId,
        requestSeq,
        sessionId,
        sourcePanelId: requestPanelId,
        threadId: String(overrides.threadId || trackedThreadId || requestThreadId || sessionId).trim(),
        lifecycle,
        status,
        statusDetail,
        startedAtMs: replyRequestStartedAt,
        updatedAtMs: overrides.updatedAtMs,
        completedAtMs: overrides.completedAtMs,
      });
    };
    const purgeInFlightStatesForRequest = (targetRequestSeq: number) => {
      if (!Number.isFinite(targetRequestSeq) || targetRequestSeq <= 0) return;
      for (const [threadId, state] of Object.entries(inFlightByThreadRef.current)) {
        if (Number(state?.requestSeq) !== targetRequestSeq) continue;
        delete inFlightByThreadRef.current[threadId];
      }
    };
    const upsertInFlightState = (
      threadIdRaw: unknown,
      updater: (prev: InFlightThreadState | null) => Omit<InFlightThreadState, "lastProgressAtMs">
    ) => {
      const threadId = String(threadIdRaw || "").trim();
      if (!threadId) return;
      const prev = inFlightByThreadRef.current[threadId];
      const next = updater(prev || null);
      inFlightByThreadRef.current[threadId] = { ...next, lastProgressAtMs: Date.now() };
    };
    const moveInFlightStateKey = (fromRaw: unknown, toRaw: unknown) => {
      const from = String(fromRaw || "").trim();
      const to = String(toRaw || "").trim();
      if (!from || !to || from === to) return;
      const state = inFlightByThreadRef.current[from];
      if (!state) return;
      inFlightByThreadRef.current[to] = state;
      delete inFlightByThreadRef.current[from];
    };
    const movePanelRequestThreadKey = (fromRaw: unknown, toRaw: unknown) => {
      const from = String(fromRaw || "").trim();
      const to = String(toRaw || "").trim();
      if (!to || from === to) return;
      const state = getPanelRequestState(requestPanelId);
      if (!state) return;
      if (from && state.activeRequestSeqByThreadId[from] === requestSeq) {
        state.activeRequestSeqByThreadId[to] = requestSeq;
        delete state.activeRequestSeqByThreadId[from];
      } else if (!from) {
        state.activeRequestSeqByThreadId[to] = requestSeq;
      }
      const inFlight = state.inFlightTurnRequestBySeq[requestSeq];
      if (inFlight) {
        state.inFlightTurnRequestBySeq[requestSeq] = {
          ...inFlight,
          threadId: to,
        };
      }
      if (state.activeRequestSeq === requestSeq) {
        state.activeRequestThreadId = to;
      }
      requestThreadKey = to;
    };
    const buildPanelConversationWriteOptions = (
      options?: PanelConversationWriteOptions
    ): PanelConversationWriteOptions => ({
      sessionId: String(
        options?.sessionId ||
        trackedThreadId ||
        requestThreadId ||
        requestUiSessionId ||
        ""
      ).trim(),
      contextUsedPct: options?.contextUsedPct,
      isResponding: options?.isResponding ?? true,
      selectedThreadStatusType: options?.selectedThreadStatusType,
      sessionMaterialized: options?.sessionMaterialized,
      adoptFromSessionId: options?.adoptFromSessionId,
      clearRespondingRequestStartedAtMs: options?.clearRespondingRequestStartedAtMs,
    });
    const adoptResolvedThreadId = (resolvedThreadId: string) => {
      const previousThreadKey = requestThreadKey;
      if (requestThreadKey === resolvedThreadId && trackedThreadId === resolvedThreadId) {
        return previousThreadKey;
      }
      const messagesBeforeSessionAdoption = getConversationMessagesForRequest(
        previousThreadKey || requestSessionAdoptionSourceId
      );
      if (requestThreadKey !== resolvedThreadId) {
        movePanelRequestThreadKey(requestThreadKey, resolvedThreadId);
      }
      if (trackedThreadId && trackedThreadId !== resolvedThreadId) {
        moveInFlightStateKey(trackedThreadId, resolvedThreadId);
      }
      trackedThreadId = resolvedThreadId;
      setConversationMessagesForPanel(
        requestPanelId,
        messagesBeforeSessionAdoption,
        buildPanelConversationWriteOptions({
          sessionId: resolvedThreadId,
          sessionMaterialized: true,
          adoptFromSessionId: requestSessionAdoptionSourceId,
        })
      );
      return previousThreadKey;
    };
    const hasRenderableAssistantMessage = (contentRaw: string, extra: Record<string, unknown>) => {
      if (String(contentRaw || "").trim()) return true;
      if (Array.isArray(extra.youtubeVideoIds) && extra.youtubeVideoIds.length > 0) return true;
      if (extra.commandExecution || Array.isArray(extra.images) && extra.images.length) return true;
      return String(extra.llmStatus || "") === "error";
    };
    const updatePanelLiveAssistantMessage = (
      contentRaw: string,
      extra: Record<string, unknown> = {},
      options?: PanelConversationWriteOptions,
      messageIdRaw?: string
    ) => {
      const messageId = String(messageIdRaw || panelStreamingAssistantMessageId).trim() || panelStreamingAssistantMessageId;
      if (!hasRenderableAssistantMessage(contentRaw, extra)) {
        if (options?.isResponding === false) {
          setConversationMessagesForPanel(
            requestPanelId,
            getConversationMessagesForRequest(),
            buildPanelConversationWriteOptions(options)
          );
        }
        return;
      }
      const latestConversation = getConversationMessagesForRequest();
      const previousMessage = latestConversation.find((message) => message.id === messageId) as TMessage & { images?: unknown; mediaIdentity?: unknown; mediaSnapshotRevision?: number; itemId?: string; questions?: ReplyQuestion[] } | undefined;
      const content = String(contentRaw || (Array.isArray(extra.images) ? previousMessage?.content : "") || "");
      const nextMessage = current.buildConversationMessage("assistant", content, {
        id: messageId,
        ...(previousMessage?.images ? { images: previousMessage.images, mediaIdentity: previousMessage.mediaIdentity,
          mediaSnapshotRevision: previousMessage.mediaSnapshotRevision, itemId: previousMessage.itemId } : {}),
        ...(previousMessage?.questions ? { questions: previousMessage.questions } : {}),
        ...extra,
      });
      let replaced = false;
      const nextConversationForPanel = latestConversation.map((message) => {
        if (String(message.id || "") !== messageId) return message;
        replaced = true;
        return nextMessage;
      });
      if (!replaced) {
        nextConversationForPanel.push(nextMessage);
      }
      setConversationMessagesForPanel(
        requestPanelId,
        nextConversationForPanel,
        buildPanelConversationWriteOptions(options)
      );
    };
    if (trackedThreadId) {
      upsertInFlightState(trackedThreadId, (prev) => ({
        requestId: requestTraceId,
        requestSeq,
        panelId: prev?.panelId || requestPanelId,
        startedAt: prev?.startedAt || replyRequestStartedAt,
        status: "connecting",
        statusDetail: "Codex app-server WebSocket connecting",
        replyBuffer: prev?.replyBuffer || "",
      }));
    }
    updateRuntimeRequest("active", "connecting", "Codex app-server WebSocket connecting");
    current.logAuto("reply_http_start", {
      transcriptChars: effectiveTranscript.length,
    });
    logTurnDiag("reply_http_request_start", {
      transcriptChars: effectiveTranscript.length,
      replyLoading: current.replyLoadingRef.current,
      hasThreadId: !!requestThreadId,
    });
    const nextConversation = [
      ...getConversationMessagesForRequest(),
      current.buildConversationMessage("user", effectiveTranscript, {
        ...(requestOptions?.sttMeta ? { sttMeta: requestOptions.sttMeta } : {}),
        ...(requestOptions?.media ? { images: requestOptions.media.images, mediaIdentity: requestOptions.media.identity,
          itemId: `media-operation:${requestOptions.media.clientOperationId}` } : {}),
      }),
    ];
    setConversationMessagesForPanel(requestPanelId, nextConversation, {
      isResponding: true,
      sessionId: String(requestThreadId || requestUiSessionId || "").trim(),
    });
    updatePanelLiveAssistantMessage("", {
      llmStatus: "connecting",
      llmStatusDetail: "Codex app-server WebSocket connecting",
    }, {
      isResponding: true,
      selectedThreadStatusType: "active",
      sessionId: String(requestThreadId || requestUiSessionId || "").trim(),
    });

    let codexReplyBuffer = "";
    let currentAgentMessageItemId = "";
    const agentMessageOrder: string[] = [];
    const agentMessageContentById = new Map<string, string>();
    const agentMessageUiIdByItemId = new Map<string, string>();
    const extractAgentMessageItemId = (paramsRaw: unknown) => {
      const params = paramsRaw && typeof paramsRaw === "object" ? paramsRaw as any : {};
      return String(params?.item?.id || params?.itemId || "").trim();
    };
    const rememberAgentMessageItemId = (itemIdRaw: string) => {
      const itemId = String(itemIdRaw || "").trim();
      if (!itemId) return "";
      if (!agentMessageContentById.has(itemId)) {
        agentMessageContentById.set(itemId, "");
        agentMessageOrder.push(itemId);
      }
      if (!agentMessageUiIdByItemId.has(itemId)) {
        // サーバ発行のitemId(raw "msg_…")から決定的IDを作り、ライブ経路間で
        // 同一itemが同一IDにupsertされるようにする(codexItemMessageId参照)。
        agentMessageUiIdByItemId.set(
          itemId,
          itemId !== "__agent_message__" && trackedThreadId
            ? codexItemMessageId(trackedThreadId, itemId)
            : `assistant-stream-${requestTraceId}-${itemId}`
        );
      }
      currentAgentMessageItemId = itemId;
      return itemId;
    };
    const resolveAgentMessageItemId = (paramsRaw: unknown) => {
      const fromParams = extractAgentMessageItemId(paramsRaw);
      if (fromParams) return rememberAgentMessageItemId(fromParams);
      if (currentAgentMessageItemId) return rememberAgentMessageItemId(currentAgentMessageItemId);
      return rememberAgentMessageItemId("__agent_message__");
    };
    const rebuildCodexReplyBufferFromAgentMessages = () => {
      codexReplyBuffer = agentMessageOrder
        .map((itemId) => String(agentMessageContentById.get(itemId) || "").trim())
        .filter(Boolean)
        .join("\n\n");
      return codexReplyBuffer;
    };
    const hasLiveAgentMessages = () => agentMessageOrder.some((itemId) => (
      String(agentMessageContentById.get(itemId) || "").trim()
    ));
    const getLastLiveAgentMessage = () => {
      for (let index = agentMessageOrder.length - 1; index >= 0; index -= 1) {
        const itemId = agentMessageOrder[index];
        const content = String(agentMessageContentById.get(itemId) || "").trim();
        if (!content) continue;
        const messageId = agentMessageUiIdByItemId.get(itemId);
        if (messageId) return { content, messageId };
      }
      return null;
    };
    const updatePanelLiveAgentMessage = (
      itemIdRaw: string,
      contentRaw: string,
      extra: Record<string, unknown> = {},
      options?: PanelConversationWriteOptions
    ) => {
      const itemId = rememberAgentMessageItemId(itemIdRaw);
      const messageId = itemId ? agentMessageUiIdByItemId.get(itemId) : panelStreamingAssistantMessageId;
      updatePanelLiveAssistantMessage(contentRaw, extra, options, messageId);
    };
    const commandMessageIdByItemId = new Map<string, string>();
    const upsertPanelCommandMessage = (itemRaw: unknown, phase: "started" | "completed") => {
      const item = itemRaw && typeof itemRaw === "object" ? itemRaw as Record<string, unknown> : {};
      const itemId = String(item.id || "").trim();
      if (!itemId) return;
      if (!commandMessageIdByItemId.has(itemId)) {
        commandMessageIdByItemId.set(
          itemId,
          trackedThreadId
            ? codexItemMessageId(trackedThreadId, itemId)
            : `command-${requestTraceId}-${itemId}`
        );
      }
      const latestConversation = getConversationMessagesForRequest();
      const nextConversation = upsertCommandExecutionMessage(
        latestConversation,
        item,
        phase,
        String(commandMessageIdByItemId.get(itemId) || ""),
        (commandExecution) => current.buildConversationMessage("assistant", "", { commandExecution })
      );
      setConversationMessagesForPanel(
        requestPanelId,
        nextConversation,
        buildPanelConversationWriteOptions()
      );
    };
    const settlePanelLiveAgentMessages = (
      extra: Record<string, unknown>,
      options?: PanelConversationWriteOptions
    ) => {
      const liveMessageIds = new Set(Array.from(agentMessageUiIdByItemId.values()));
      const commandMessageIds = new Set(Array.from(commandMessageIdByItemId.values()));
      const latestConversation = getConversationMessagesForRequest();
      const hasRunningCommand = latestConversation.some((message) => {
        const commandMessage = message as TMessage & { commandExecution?: CodexCommandExecutionInfo };
        return commandMessageIds.has(String(message.id || "")) && commandMessage.commandExecution?.status === "running";
      });
      if (liveMessageIds.size <= 0 && !hasRunningCommand) return false;
      const lastLiveMessageId = Array.from(liveMessageIds).pop() || "";
      const settledStatus = String(extra.llmStatus || "completed") as LlmUiStatus;
      const settledStatusDetail = settledStatus === "completed"
        ? ""
        : String(extra.llmStatusDetail || "");
      const nextConversationForPanel = latestConversation.map((message) => {
        const messageId = String(message.id || "");
        const commandMessage = message as TMessage & { commandExecution?: CodexCommandExecutionInfo };
        if (commandMessageIds.has(messageId) && commandMessage.commandExecution?.status === "running") {
          return {
            ...message,
            commandExecution: settleRunningCommandExecution(commandMessage.commandExecution, settledStatus),
          };
        }
        if (!liveMessageIds.has(messageId)) return message;
        const liveMessage = message as TMessage & {
          llmStatus?: string;
          llmElapsedMs?: number;
          youtubeVideoIds?: string[];
          outputTokens?: number;
        };
        // Messages already settled as "completed" (per-item settle while the
        // turn keeps running) must not be downgraded when the turn later errors.
        if (settledStatus === "error" && String(liveMessage.llmStatus || "") === "completed") {
          return message;
        }
        return {
          ...message,
          llmStatus: settledStatus,
          llmStatusDetail: settledStatusDetail,
          outputTokens: messageId === lastLiveMessageId && typeof extra.outputTokens === "number"
            ? extra.outputTokens : liveMessage.outputTokens,
          llmElapsedMs: messageId === lastLiveMessageId && Number.isFinite(Number(extra.llmElapsedMs))
            ? Number(extra.llmElapsedMs)
            : liveMessage.llmElapsedMs,
          youtubeVideoIds: messageId === lastLiveMessageId &&
            Array.isArray(extra.youtubeVideoIds) &&
            !(liveMessage.youtubeVideoIds && liveMessage.youtubeVideoIds.length > 0)
            ? (extra.youtubeVideoIds as string[])
            : liveMessage.youtubeVideoIds,
        };
      });
      setConversationMessagesForPanel(
        requestPanelId,
        nextConversationForPanel,
        buildPanelConversationWriteOptions(options)
      );
      return true;
    };
    try {
      void current.uploadCodexWsPreflightLog({
        phase: "send_before_ws_connect",
        targetWsUrl: targetCodexWsUrl,
        targetWsToken: current.runnerToken.trim(),
        extra: {
          transcriptChars: effectiveTranscript.length,
        },
      }).catch(() => {
        // preflight is best-effort diagnostics
      });
      if (!isActiveRequest() || isCancelledRequest()) return;

      logTurnDiag("reply_http_codex_ws_connect_start", {
        wsUrl: targetCodexWsUrl,
        strictThreadResume: !!requestThreadId,
        hasRequestSnapshot: !!requestSnapshot,
      });
      const projectApprovalRequest = (request: ApprovalRequest): ApprovalRequest => ({
        ...request,
        sessionInfo: {
          panelId: requestPanelId,
          sessionId: String(
            request.threadId || trackedThreadId || requestThreadId || requestUiSessionId || ""
          ).trim(),
          directoryPath: requestDirectory,
          directoryDisplayName: String(requestSnapshot?.directoryDisplayName || "").trim(),
          sessionTitle: String(requestSnapshot?.sessionTitle || "").trim(),
        },
      });
      const createTurnSession = (attempt: number) => startCodexAppServerTurn({
        wsUrl: targetCodexWsUrl,
        wsToken: current.runnerToken.trim(),
        runnerWebSocketManager: current.runnerWebSocketManager,
        preferNeutralAgent: true,
        appControlOrigin,
        backendId: requestBackendId,
        rawFallbackBackendId: "codex",
        confirmWorkspaceAdmission: ({ canonicalRoot, warning }) => new Promise((resolve) => {
          Alert.alert(
            "Workspace access",
            `${canonicalRoot}\n\n${warning}`,
            [
              { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
              { text: "Allow", onPress: () => resolve(true) },
            ],
            { cancelable: false },
          );
        }),
        traceId: requestTraceId,
        inputText: effectiveTranscript,
        ...(requestOptions?.media ? { input: requestOptions.media.input, draft: requestOptions.media.draft, clientOperationId: requestOptions.media.clientOperationId } : {}),
        cwd: requestDirectory || undefined,
        threadId: requestThreadId || undefined,
        strictThreadResume: !!requestThreadId,
        serviceName: "expo-ios-client",
        model: requestTurnModelRef || undefined,
        // Backendがeffort対応ならresumeでもturn単位で送る。
        effort: requestReasoningEffort || undefined,
        serviceTier: serviceTierForModel(requestSnapshot?.serviceTier, requestModelOption),
        approvalPolicy: current.codexApprovalPolicy,
        onCalendarToolCall: current.onCalendarToolCall,
        onCalendarRequestCancel: current.onCalendarRequestCancel,
        onApprovalRequest: (request) => current.handleApprovalRequest(projectApprovalRequest(request)),
        onApprovalRequestResolved: (request) => {
          current.onApprovalRequestResolved?.(projectApprovalRequest(request));
        },
        onTurnAccepted: ({ runId, queued }) => {
          acceptComposer();
          if (!queued || !isActiveRequest() || isCancelledRequest()) return;
          const state = getPanelRequestState(requestPanelId);
          if (state?.activeRequestSeq === requestSeq) {
            state.activeRequestSeq = 0;
            state.activeRequestThreadId = "";
          }
          for (const [threadId, activeRequestSeq] of Object.entries(state?.activeRequestSeqByThreadId || {})) {
            if (activeRequestSeq === requestSeq && state) delete state.activeRequestSeqByThreadId[threadId];
          }
          setConversationMessagesForPanel(
            requestPanelId,
            getConversationMessagesForRequest(),
            {
              isResponding: false,
              selectedThreadStatusType: "active",
              sessionId: requestThreadKey,
            },
          );
          updateRuntimeRequest("active", "model_processing", "queued after compact");
          logTurnDiag("reply_http_turn_queued_after_compact", { runId });
        },
        onThreadIdResolved: (threadId) => {
          if (!isActiveRequest() || isCancelledRequest()) return;
          const resolvedThreadId = String(threadId || "").trim();
          if (!resolvedThreadId) return;
          current.rememberKnownCodexThreadId?.(resolvedThreadId);
          const previousThreadKey = adoptResolvedThreadId(resolvedThreadId);
          logTurnDiag("reply_http_thread_resolved", {
            resolvedThreadId,
            previousTrackedThreadId: previousThreadKey,
          });
          const activePanelState = getPanelRequestState(requestPanelId);
          const inFlightRequest = activePanelState?.inFlightTurnRequestBySeq[requestSeq];
          if (inFlightRequest && activePanelState) {
            activePanelState.inFlightTurnRequestBySeq[requestSeq] = {
              ...inFlightRequest,
              panelId: requestPanelId,
              threadId: resolvedThreadId,
            };
          }
          upsertInFlightState(resolvedThreadId, (prev) => ({
            requestId: requestTraceId,
            requestSeq,
            panelId: prev?.panelId || requestPanelId,
            startedAt: prev?.startedAt || replyRequestStartedAt,
            status: prev?.status || "connecting",
            statusDetail: prev?.statusDetail || "Codex app-server WebSocket connecting",
            replyBuffer: prev?.replyBuffer || codexReplyBuffer,
          }));
          updateRuntimeRequest("active", "model_processing", "thread resolved", {
            sessionId: resolvedThreadId,
            threadId: resolvedThreadId,
          });
        },
        onLog: (entry) => {
          logTurnDiag("reply_http_codex_ws_log", {
            attempt,
            stage: entry.stage,
            method: entry.method || "",
            id: Number.isFinite(Number(entry.id)) ? Number(entry.id) : null,
            readyState: Number.isFinite(Number(entry.readyState)) ? Number(entry.readyState) : null,
            message: entry.message || "",
          });
        },
        onEvent: (method, params) => {
          if (method) {
            codexEventCount += 1;
            lastCodexEvent = String(method || "");
          }
          if (!method) return;
          if (!isActiveRequest() || isCancelledRequest()) return;
          if (trackedThreadId) {
            const inFlightState = inFlightByThreadRef.current[trackedThreadId];
            if (inFlightState && inFlightState.requestSeq === requestSeq) {
              inFlightState.lastProgressAtMs = Date.now();
            }
          }
          const payload = params && typeof params === "object" ? params as Record<string, unknown> : {};
          if (method === "turn/started" && requestOptions?.media) requestOptions.onNativeAccepted?.();
          if (method === "item/started" && String((payload as any)?.item?.type || "") === "agentMessage") {
            rememberAgentMessageItemId(extractAgentMessageItemId(payload));
          }
          if (
            (method === "item/started" || method === "item/completed") &&
            String((payload as any)?.item?.type || "") === "commandExecution"
          ) {
            upsertPanelCommandMessage((payload as any).item, method === "item/started" ? "started" : "completed");
          }
          if (method === "item/completed") {
            const item = (payload as any)?.item;
            if (item?.type === "userReply") {
              const messages = appendQuestionReply(getConversationMessagesForRequest(), trackedThreadId, item, current.buildConversationMessage);
              setConversationMessagesForPanel(requestPanelId, messages, buildPanelConversationWriteOptions());
              return;
            }
            const images = parseMediaImages(item?.content);
            if (images.length && item?.id) updatePanelLiveAgentMessage(String(item.id), "", { images, itemId: String(item.id),
              ...(typeof item.storeId === "string" && typeof item.subjectId === "string" ? {
                mediaIdentity: { storeId: item.storeId, subjectId: item.subjectId }, mediaSnapshotRevision: item.mediaSnapshotRevision,
              } : {}) });
          }
          const threadStatus = method === "thread/status/changed"
            ? deriveCodexSessionStateFromSnapshot({
              status: payload.status ?? (payload as any)?.thread?.status,
            })
            : null;
          const itemRuntimeStatus = method === "item/started" || method === "item/completed"
            ? resolveCodexItemRuntimeStatus(
              (payload as any)?.item,
              method === "item/started" ? "started" : "completed"
            )
            : null;
          const nextPanelStatus = (() => {
            if (itemRuntimeStatus) {
              return { ...itemRuntimeStatus, threadStatusType: "active" };
            }
            if (method === "thread/status/changed") {
              if (threadStatus?.sessionState === "waiting_on_approval") {
                return {
                  status: "tool_waiting_approval" as LlmUiStatus,
                  detail: "thread active: waiting_on_approval",
                  threadStatusType: "waiting_approval",
                };
              }
              if (threadStatus?.sessionState === "running") {
                return {
                  status: "model_processing" as LlmUiStatus,
                  detail: "thread active",
                  threadStatusType: threadStatus.threadStatusType,
                };
              }
            }
            if (method === "turn/started") {
              return {
                status: "model_processing" as LlmUiStatus,
                detail: "turn started",
                threadStatusType: "active",
              };
            }
            if (method === "turn/completed") {
              return {
                status: "completed" as LlmUiStatus,
                detail: "turn completed",
                threadStatusType: "idle",
              };
            }
            return null;
          })();
          if (nextPanelStatus) {
            const nextPanelReply = current.applyAssistantReply(codexReplyBuffer);
            const writeOptions = {
              isResponding: true,
              selectedThreadStatusType: String(nextPanelStatus.threadStatusType || "").trim() || undefined,
              sessionId: String(trackedThreadId || requestThreadId || requestUiSessionId || "").trim(),
            };
            if (hasLiveAgentMessages()) {
              setConversationMessagesForPanel(
                requestPanelId,
                getConversationMessagesForRequest(),
                buildPanelConversationWriteOptions(writeOptions)
              );
            } else if (!nextPanelReply) {
              setConversationMessagesForPanel(
                requestPanelId,
                getConversationMessagesForRequest(),
                buildPanelConversationWriteOptions(writeOptions)
              );
            } else {
              updatePanelLiveAssistantMessage(nextPanelReply, {
                llmStatus: nextPanelStatus.status,
                llmStatusDetail: nextPanelStatus.detail,
              }, writeOptions);
            }
            if (trackedThreadId) {
              upsertInFlightState(trackedThreadId, (prev) => {
                if (prev && prev.requestSeq !== requestSeq) return prev;
                return {
                  requestId: requestTraceId,
                  requestSeq,
                  panelId: prev?.panelId || requestPanelId,
                  startedAt: prev?.startedAt || replyRequestStartedAt,
                  status: nextPanelStatus.status,
                  statusDetail: nextPanelStatus.detail,
                  replyBuffer: codexReplyBuffer || prev?.replyBuffer || "",
                };
              });
            }
            updateRuntimeRequest("active", nextPanelStatus.status, nextPanelStatus.detail);
          }
        },
        onDelta: (delta: string, params?: unknown) => {
          if (!isActiveRequest() || isCancelledRequest()) return;
          const normalizedDelta = String(delta || "");
          if (!normalizedDelta) return;
          const itemId = resolveAgentMessageItemId(params);
          const nextItemContent = `${String(agentMessageContentById.get(itemId) || "")}${normalizedDelta}`;
          agentMessageContentById.set(itemId, nextItemContent);
          rebuildCodexReplyBufferFromAgentMessages();
          nativeDeltaCount += 1;
          const deltaAtMs = Date.now();
          if (firstDeltaAtMs <= 0) {
            firstDeltaAtMs = deltaAtMs;
            logTurnDiag("reply_http_first_delta", {
              deltaChars: normalizedDelta.length,
              replyBufferChars: codexReplyBuffer.length,
              firstDeltaAfterMs: Math.max(0, deltaAtMs - replyRequestStartedAt),
            });
          }
          lastDeltaAtMs = deltaAtMs;
          if (trackedThreadId) {
            upsertInFlightState(trackedThreadId, (prev) => {
              if (prev && prev.requestSeq !== requestSeq) return prev;
              return {
                requestId: requestTraceId,
                requestSeq,
                panelId: prev?.panelId || requestPanelId,
                startedAt: prev?.startedAt || replyRequestStartedAt,
                status: "model_generating",
                statusDetail: "delta:native",
                replyBuffer: codexReplyBuffer,
              };
            });
          }
          updatePanelLiveAgentMessage(itemId, current.applyAssistantReply(nextItemContent), {
            llmStatus: "model_generating",
            llmStatusDetail: "delta:native",
          });
          updateRuntimeRequest("active", "model_generating", "delta:native");
        },
        onAgentMessageCompleted: (text, params) => {
          if (!isActiveRequest() || isCancelledRequest()) return;
          const finalText = String(text || "");
          if (!finalText.trim()) return;
          const itemId = resolveAgentMessageItemId(params);
          agentMessageContentById.set(itemId, finalText);
          rebuildCodexReplyBufferFromAgentMessages();
          const youtubeIds = current.extractYouTubeVideoIds(finalText);
          void current.fetchYouTubeVideoMetadata(youtubeIds);
          updatePanelLiveAgentMessage(itemId, current.applyAssistantReply(finalText), {
            llmStatus: "completed",
            llmStatusDetail: "",
            youtubeVideoIds: youtubeIds,
            questions: parseReplyQuestions((params as any)?.item?.questions),
            llmElapsedMs: Math.max(0, Date.now() - replyRequestStartedAt),
          }, {
            isResponding: true,
            selectedThreadStatusType: "active",
            sessionId: String(trackedThreadId || requestThreadId || requestUiSessionId || "").trim(),
          });
          updateRuntimeRequest("active", "model_processing", "agent message completed");
        },
      });
      let turnAttempt = 1;
      let turnSession = createTurnSession(turnAttempt);
      const initialInFlightTurnRequest = {
        requestId: requestTraceId,
        requestSeq,
        panelId: requestPanelId,
        session: turnSession,
        threadId: trackedThreadId,
        startedAt: replyRequestStartedAt,
      };
      panelRequestState.inFlightTurnRequestBySeq[requestSeq] = initialInFlightTurnRequest;
      let result: CodexAppServerTurnResult;
      try {
        result = await turnSession.promise;
      } catch (error) {
        if (
          requestOptions?.media || turnAttempt >= 2 ||
          !isThreadResumeRpcTimeout(error) ||
          !isActiveRequest() ||
          isCancelledRequest() ||
          nativeDeltaCount > 0
        ) {
          throw error;
        }
        logTurnDiag("reply_http_retry", {
          reason: "thread_resume_rpc_timeout",
          attempt: turnAttempt,
          nextAttempt: turnAttempt + 1,
          message: error instanceof Error ? error.message : String(error),
        });
        turnAttempt += 1;
        codexReplyBuffer = "";
        turnSession = createTurnSession(turnAttempt);
        const retryInFlightTurnRequest = {
          requestId: requestTraceId,
          requestSeq,
          panelId: requestPanelId,
          session: turnSession,
          threadId: trackedThreadId,
          startedAt: replyRequestStartedAt,
        };
        panelRequestState.inFlightTurnRequestBySeq[requestSeq] = retryInFlightTurnRequest;
        result = await turnSession.promise;
      }
      if (!isActiveRequest() || isCancelledRequest()) return;
      if (requestOptions?.media) requestOptions.onNativeAccepted?.();
      const resolvedThreadId = String(result.threadId || "").trim();
      if (resolvedThreadId) {
        current.rememberKnownCodexThreadId?.(resolvedThreadId);
        adoptResolvedThreadId(resolvedThreadId);
      }
      let contextUsedPct = current.parseContextUsageUsedPct(result.contextUsage);
      if (contextUsedPct === null) {
        contextUsedPct = await current.fetchRunnerSessionContextUsedPct(
          result.threadId,
          requestDirectory,
          { backendId: requestBackendId }
        ).catch(() => null);
      }
      latestContextUsedPct = contextUsedPct;
      current.logAuto("reply_http_done", {
        elapsedMs: Math.max(0, Date.now() - replyRequestStartedAt),
        status: 200,
        toolCalls: null,
      });
      const nextReplyRaw = String(result.reply || codexReplyBuffer || "");
      logTurnDiag("reply_http_result", {
        elapsedMs: Math.max(0, Date.now() - replyRequestStartedAt),
        resultThreadId: result.threadId || "",
        turnId: result.turnId || "",
        resultReplyChars: String(result.reply || "").length,
        bufferedReplyChars: codexReplyBuffer.length,
        replyChars: nextReplyRaw.length,
        nativeDeltaCount,
        codexEventCount,
        lastCodexEvent,
        firstDeltaAfterMs: firstDeltaAtMs > 0 ? Math.max(0, firstDeltaAtMs - replyRequestStartedAt) : null,
        lastDeltaAfterMs: lastDeltaAtMs > 0 ? Math.max(0, lastDeltaAtMs - replyRequestStartedAt) : null,
      });
      if (!nextReplyRaw.trim()) {
        logTurnDiag("reply_http_empty_reply_result", {
          elapsedMs: Math.max(0, Date.now() - replyRequestStartedAt),
          resultThreadId: result.threadId || "",
          turnId: result.turnId || "",
          nativeDeltaCount,
          codexEventCount,
          lastCodexEvent,
        });
      }
      const youtubeIds = current.extractYouTubeVideoIds(nextReplyRaw);
      void current.fetchYouTubeVideoMetadata(youtubeIds);
      const nextReply = current.stripYouTubeTags(nextReplyRaw);
      const finalReplySessionId = String(result.threadId || trackedThreadId || requestThreadId || requestUiSessionId || "").trim();
      updateRuntimeRequest("completed", "completed", "reply received", {
        sessionId: finalReplySessionId,
        threadId: String(result.threadId || finalReplySessionId).trim(),
        completedAtMs: Date.now(),
      });
      void current.uploadCodexWsPreflightLog({
        phase: "send_after_reply_ok",
        targetWsUrl: targetCodexWsUrl,
        targetWsToken: current.runnerToken.trim(),
        extra: {
          threadId: result.threadId || "",
          turnId: result.turnId || "",
          replyChars: nextReplyRaw.length,
        },
      });
      const elapsedMs = Math.max(0, Date.now() - replyRequestStartedAt);
      const outputTokens = result.outputTokens;
      const measuredOutput = typeof outputTokens === "number" && Number.isSafeInteger(outputTokens) && outputTokens >= 0
        ? { outputTokens } : {};
      const settledLiveMessages = settlePanelLiveAgentMessages({
        youtubeVideoIds: youtubeIds,
        llmStatus: "completed",
        llmStatusDetail: "reply received",
        llmElapsedMs: elapsedMs,
        ...measuredOutput,
      }, {
        contextUsedPct,
        isResponding: false,
        selectedThreadStatusType: "idle",
        sessionId: finalReplySessionId,
        adoptFromSessionId: requestSessionAdoptionSourceId,
      });
      if (!settledLiveMessages) {
        updatePanelLiveAssistantMessage(nextReply, {
          youtubeVideoIds: youtubeIds,
          llmStatus: "completed",
          llmStatusDetail: "reply received",
          llmElapsedMs: elapsedMs,
          ...measuredOutput,
        }, {
          contextUsedPct,
          isResponding: false,
          selectedThreadStatusType: "idle",
          sessionId: finalReplySessionId,
          adoptFromSessionId: requestSessionAdoptionSourceId,
        });
      }
      finalUiSettled = true;
      const lastLiveAgentMessage = getLastLiveAgentMessage();
      const finalReplyForSpeech = current.stripYouTubeTags(lastLiveAgentMessage?.content || "");
      void current.onLlmMessageCompleted?.({
        backendId: requestBackendId,
        sessionId: finalReplySessionId,
        directory: requestDirectory,
      });
      const autoSpeechTarget = {
        panelId: requestPanelId,
        sessionId: finalReplySessionId,
        messageId: lastLiveAgentMessage?.messageId || panelStreamingAssistantMessageId,
      };
      const chatOpenForAutoSpeech = current.isChatOpenForAutoSpeech
        ? current.isChatOpenForAutoSpeech(autoSpeechTarget)
        : true;
      if (
        current.autoSpeakAfterReply &&
        finalReplyForSpeech &&
        chatOpenForAutoSpeech
      ) {
        await current.synthesizeSpeechStream(finalReplyForSpeech, autoSpeechTarget);
      } else if (current.autoSpeakAfterReply && finalReplyForSpeech && !chatOpenForAutoSpeech) {
        logTurnDiag("reply_http_auto_speech_skipped", {
          reason: "chat_not_open",
          panelId: requestPanelId || undefined,
          sessionId: finalReplySessionId || undefined,
          messageId: autoSpeechTarget.messageId,
        });
      }
    } catch (error) {
      if ((error as { code?: string })?.code === "agent_observation_lost" && trackedThreadId
        && isActiveRequest() && !isCancelledRequest()
        && current.startCodexRelayObserverForSession?.(trackedThreadId, {
          agentBackendId: requestBackendId, directory: requestDirectory, startedAtMs: replyRequestStartedAt,
          reason: "session_restored_running_turn",
        })) {
        updateRuntimeRequest("suspended", "connecting", "再接続後の応答を取得しています");
        finalUiSettled = true;
        return;
      }
      if (isCodexAppServerTurnInterruptedError(error) || isCancelledRequest()) {
        const interruptedAtMs = Date.now();
        updateRuntimeRequest(
          isCancelledRequest() ? "cancelled" : "interrupted",
          "idle",
          isCancelledRequest() ? "cancelled" : "interrupted",
          { completedAtMs: interruptedAtMs }
        );
        if (isActiveRequest()) {
          logTurnDiag("reply_http_interrupted", {
            interrupted: true,
            finalUiSettled,
          });
          // finalUiSettled は立てない: このパスには isResponding:false を書く settle 処理がなく、
          // finally の setConversationMessagesForPanel が isResponding を確定させる唯一の書き込み。
        }
        return;
      }
      if (!isActiveRequest()) return;
      console.error("[reply] error", error);
      current.logAuto("reply_http_error", {
        elapsedMs: Math.max(0, Date.now() - replyRequestStartedAt),
        message: error instanceof Error ? error.message : String(error),
      });
      logTurnDiag("reply_http_error", {
        elapsedMs: Math.max(0, Date.now() - replyRequestStartedAt),
        message: error instanceof Error ? error.message : String(error),
        nativeDeltaCount,
        codexEventCount,
        lastCodexEvent,
      });
      void current.uploadCodexWsPreflightLog({
        phase: "send_after_reply_error",
        targetWsUrl: targetCodexWsUrl,
        targetWsToken: current.runnerToken.trim(),
        extra: {
          message: error instanceof Error ? error.message : String(error),
          model: requestModelRef,
          effort: requestReasoningEffort,
          threadId: requestThreadId,
        },
      });
      const errorMessage = error instanceof Error ? error.message : String(error);
      updateRuntimeRequest("error", "error", current.trimForInline(errorMessage, 220), {
        completedAtMs: Date.now(),
      });
      const errorWriteOptions = {
        isResponding: false,
        selectedThreadStatusType: "idle",
        sessionId: String(trackedThreadId || requestThreadId || requestUiSessionId || "").trim(),
        adoptFromSessionId: requestSessionAdoptionSourceId,
      };
      if (hasLiveAgentMessages()) {
        settlePanelLiveAgentMessages({
          llmStatus: "error",
          llmStatusDetail: current.trimForInline(errorMessage, 220),
        }, errorWriteOptions);
      } else {
        updatePanelLiveAssistantMessage(current.applyAssistantReply(codexReplyBuffer), {
          llmStatus: "error",
          llmStatusDetail: current.trimForInline(errorMessage, 220),
        }, errorWriteOptions);
      }
      finalUiSettled = true;
    } finally {
      // Sole owner of in-flight cleanup for this request: seq-guarded, so a delayed
      // settle of an already-superseded turn can never wipe a newer turn's state
      // (e.g. a stale-expired turn's interrupt landing while the replacement turn
      // is waiting on an approval).
      purgeInFlightStatesForRequest(requestSeq);
      const clearedRequestTracking = clearPanelRequestTracking(requestPanelId, requestSeq, requestThreadKey);
      const clearedRequestOwnership = clearedRequestTracking.clearedRequestOwnership;
      const isFinalPanelActive = clearedRequestTracking.clearedPanelActive;
      const isFinalThreadActive = clearedRequestTracking.clearedThreadActive;
      if (clearedRequestOwnership || isFinalPanelActive || isFinalThreadActive) {
        logTurnDiag("reply_http_finally", {
          finalUiSettled,
          finalPanelActive: isFinalPanelActive,
          finalThreadActive: isFinalThreadActive,
          finalPanelInFlight: clearedRequestTracking.clearedPanelInFlight,
          finalThreadInFlight: clearedRequestTracking.clearedThreadInFlight,
          nativeDeltaCount,
          codexEventCount,
          lastCodexEvent,
          firstDeltaAfterMs: firstDeltaAtMs > 0 ? Math.max(0, firstDeltaAtMs - replyRequestStartedAt) : null,
          lastDeltaAfterMs: lastDeltaAtMs > 0 ? Math.max(0, lastDeltaAtMs - replyRequestStartedAt) : null,
        });
        if (!finalUiSettled) {
          setConversationMessagesForPanel(
            requestPanelId,
            getConversationMessagesForRequest(),
            {
              isResponding: false,
              selectedThreadStatusType: "idle",
              clearRespondingRequestStartedAtMs: replyRequestStartedAt,
              ...(latestContextUsedPct !== null ? { contextUsedPct: latestContextUsedPct } : {}),
              sessionId: String(trackedThreadId || requestThreadId || requestUiSessionId || "").trim(),
              adoptFromSessionId: requestSessionAdoptionSourceId,
            }
          );
        }
      }
    }
  }, [clearPanelRequestTracking, getPanelRequestState]);

  const cancelReplyRequest = useCallback(async (options?: { panelId?: string; threadId?: string }) => {
    const current = optionsRef.current;
    const targetPanelId = normalizePanelId(options?.panelId);
    const targetThreadId = String(options?.threadId || "").trim();
    const targetPanelState = getPanelRequestState(targetPanelId);
    const inFlightRequests = Object.values(targetPanelState?.inFlightTurnRequestBySeq || {})
      .filter((request) => !targetThreadId || request.threadId === targetThreadId)
      .sort((left, right) => left.requestSeq - right.requestSeq);
    const fallbackRequestSeq = targetThreadId
      ? (targetPanelState?.activeRequestSeqByThreadId[targetThreadId] || 0)
      : (targetPanelState?.activeRequestSeq || 0);
    if (inFlightRequests.length === 0 && fallbackRequestSeq <= 0) return false;
    for (const request of inFlightRequests) {
      targetPanelState?.cancelledRequestSeqs.add(request.requestSeq);
    }
    current.logAuto("reply_http_cancel_requested", {
      requestSeqs: inFlightRequests.map((request) => request.requestSeq),
      panelId: targetPanelId,
      threadId: targetThreadId || undefined,
    });
    const cancelledAtMs = Date.now();
    if (typeof current.updateConversationRuntimeRequest === "function") {
      for (const request of inFlightRequests) {
        const sessionId = String(request.threadId || "").trim();
        if (!sessionId) continue;
        current.updateConversationRuntimeRequest({
          requestId: String(request.requestId || `reply-cancelled-${request.requestSeq}`).trim(),
          requestSeq: request.requestSeq,
          sessionId,
          sourcePanelId: targetPanelId,
          threadId: sessionId,
          lifecycle: "cancelled",
          status: "idle",
          statusDetail: "cancelled",
          startedAtMs: Number(request.startedAt || cancelledAtMs),
          updatedAtMs: cancelledAtMs,
          completedAtMs: cancelledAtMs,
        });
      }
    }
    if (typeof current.setPanelConversationMessages === "function") {
      const messages = typeof current.getPanelConversationMessages === "function"
        ? current.getPanelConversationMessages(targetPanelId)
        : [];
      current.setPanelConversationMessages(targetPanelId, messages, {
        isResponding: false,
        selectedThreadStatusType: "idle",
        sessionId: String(inFlightRequests.at(-1)?.threadId || "").trim(),
      });
    }
    if (inFlightRequests.length === 0) {
      clearPanelRequestTracking(targetPanelId, fallbackRequestSeq, targetThreadId);
      return false;
    }
    await Promise.all(inFlightRequests.map(async (request) => {
      try {
        await request.session.interrupt();
      } catch (error) {
        current.logAuto("reply_http_cancel_interrupt_error", {
          requestSeq: request.requestSeq,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }));
    return true;
  }, [clearPanelRequestTracking, getPanelRequestState]);

  const suspendReplyRequest = useCallback((reason = "session_switch", options?: { panelId?: string }) => {
    const current = optionsRef.current;
    const targetPanelId = normalizePanelId(options?.panelId);
    const targetThreadId = "";
    const {
      inFlight,
      requestSeq: targetRequestSeq,
      ownerPanelId,
      sessionId: suspendedSessionId,
    } = resolveRequestControlTarget(targetPanelId, targetThreadId);
    if (targetRequestSeq <= 0) return false;
    if (!inFlight) {
      current.logAuto("reply_http_suspend_skipped_missing_inflight", {
        requestSeq: targetRequestSeq,
        targetPanelId,
        reason: String(reason || "").trim() || "session_switch",
      });
      return false;
    }
    if (ownerPanelId !== targetPanelId) {
      current.logAuto("reply_http_suspend_skipped_panel_mismatch", {
        requestSeq: targetRequestSeq,
        ownerPanelId,
        targetPanelId,
        reason: String(reason || "").trim() || "session_switch",
      });
      return false;
    }
    current.logAuto("reply_http_suspended", {
      requestSeq: targetRequestSeq,
      panelId: targetPanelId,
      threadId: targetThreadId,
      reason: String(reason || "").trim() || "session_switch",
    });
    if (suspendedSessionId && typeof current.updateConversationRuntimeRequest === "function") {
      current.updateConversationRuntimeRequest({
        requestId: String(inFlight?.requestId || `reply-suspended-${targetRequestSeq}`).trim(),
        requestSeq: targetRequestSeq,
        sessionId: suspendedSessionId,
        sourcePanelId: targetPanelId,
        threadId: suspendedSessionId,
        lifecycle: "suspended",
        status: inFlightByThreadRef.current[suspendedSessionId]?.status || "model_processing",
        statusDetail: String(reason || "").trim() || "session_switch",
        startedAtMs: Number(inFlight?.startedAt || Date.now()),
        updatedAtMs: Date.now(),
        completedAtMs: null,
      });
    }
    return true;
  }, [resolveRequestControlTarget]);

  const hasInFlightReplyRequestForThread = useCallback((threadIdRaw: unknown) => {
    const threadId = String(threadIdRaw || "").trim();
    return !!threadId && Object.values(panelRequestStateByIdRef.current).some((panel) => (
      Object.values(panel.inFlightTurnRequestBySeq).some((request) => (
        request.threadId === threadId && panel.ownedRequestSeqs.has(request.requestSeq)
      ))
    ));
  }, []);

  const restoreReplyRequestForThread = useCallback((threadIdRaw: unknown, options?: { panelId?: string }) => {
    const current = optionsRef.current;
    const threadId = String(threadIdRaw || "").trim();
    const targetPanelId = normalizePanelId(options?.panelId);
    if (!threadId) return false;
    const state = inFlightByThreadRef.current[threadId];
    if (!state) return false;
    if (normalizePanelId(state.panelId) !== targetPanelId) {
      current.logAuto("reply_http_restore_skipped_panel_mismatch", {
        threadId,
        requestSeq: state.requestSeq,
        ownerPanelId: normalizePanelId(state.panelId),
        targetPanelId,
      });
      return false;
    }
    const panelState = getPanelRequestState(targetPanelId, true)!;
    const activeRequestSeq = panelState.activeRequestSeqByThreadId[threadId] || 0;
    if (!Number.isFinite(state.requestSeq) || state.requestSeq <= 0 || state.requestSeq !== activeRequestSeq) {
      delete inFlightByThreadRef.current[threadId];
      delete panelState.inFlightTurnRequestBySeq[state.requestSeq];
      current.logAuto("reply_http_restore_skipped_stale", {
        threadId,
        requestSeq: state.requestSeq,
        activeRequestSeq,
      });
      return false;
    }
    panelState.activeRequestSeq = state.requestSeq;
    panelState.activeRequestThreadId = threadId;
    panelState.cancelledRequestSeqs.delete(state.requestSeq);
    if (typeof current.updateConversationRuntimeRequest === "function") {
      current.updateConversationRuntimeRequest({
        requestId: state.requestId,
        requestSeq: state.requestSeq,
        sessionId: threadId,
        sourcePanelId: targetPanelId,
        threadId,
        lifecycle: "active",
        status: state.status,
        statusDetail: state.statusDetail,
        startedAtMs: state.startedAt,
        updatedAtMs: Date.now(),
        completedAtMs: null,
      });
    }
    current.llmRequestStartedAtRef.current = state.startedAt;
    current.logAuto("reply_http_restored", {
      threadId,
      requestSeq: state.requestSeq,
      panelId: targetPanelId,
      replyChars: state.replyBuffer.length,
    });
    return true;
  }, [getPanelRequestState]);

  return {
    sendReplyRequest,
    cancelReplyRequest,
    suspendReplyRequest,
    restoreReplyRequestForThread,
    hasInFlightReplyRequestForThread,
  };
}
