import type { MediaSend } from "../agent/media";
import { getVoiceOrchestrators } from "./utils/voiceOrchestratorClient";
import { getVoiceControl } from "../appControl/voiceControl";
import { useBrowserControl } from "./hooks/useBrowserControl";
import { BrowserControlContext } from "./contexts/BrowserControlContext";
import { RunnerLoginScreen } from "./screens/RunnerLoginScreen";
import { useRunnerSessionLifecycle } from "./hooks/useRunnerSessionLifecycle";
import { WidgetSnapshotPublisher } from "./components/WidgetSnapshotPublisher";
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import {
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import { KeyboardAvoidingView, KeyboardProvider } from "./keyboardController";
import {
  Alert,
  Animated,
  AppState,
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Linking,
  type ImageSourcePropType,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  SafeAreaView,
  Text,
  TextInput,
  View,
} from "react-native";
import { Audio } from "./audio";
import { BUILD_STAMP } from "./buildStamp";
import Constants from "expo-constants";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { WebView } from "react-native-webview";
import { useAppStyles } from "./styles";
import { AppProviders } from "./AppProviders";
import { AppModalHost } from "./components/AppModal";
import { RunnerConnectionIndicator, RunnerConnectionRecovery } from "../runnerWs/RunnerConnectionIndicator";
import { AppDrawer } from "./components/AppDrawer";
import { AppDrawerLayout } from "./components/AppDrawerLayout";
import { AppScreenContent } from "./components/AppScreenContent";
import {
  parseDirectoryMarkerColor,
  type DirectorySessionTreeState,
  type RegisteredDirectoryEntry,
} from "./types/directorySessions";
import { AppOverlays } from "./components/AppOverlays";
import { DrawerSessionPopupHost } from "./components/DrawerSessionPopupHost";
import { PopupChatOverlay } from "./components/PopupChatOverlay";
import { ThemeSplash } from "./components/ThemeSplash";
import { VisualThemeProvider, useVisualTheme } from "./theme/VisualThemeContext";
import {
  DEFAULT_VISUAL_THEME_ID,
  type VisualThemeId,
} from "./theme/visualThemes";
import { PushNotificationRegistrar } from "./components/PushNotificationRegistrar";
import type { PopupChatSourceRect, SessionPopupOrigin, SkiaBoardPopupHandle } from "./components/popupChatTypes";
import { useBufferedClientLogs } from "./hooks/useBufferedClientLogs";
import { captureNetworkUsageInteraction, endNetworkUsageIdleObservation } from "../ws/networkUsageMetrics";
import { useNetworkUsageLogging } from "./hooks/useNetworkUsageLogging";
import { useUiSfxController } from "./hooks/useUiSfxController";
import { useThemeSfxController } from "./hooks/useThemeSfxController";
import { useAssistantEventSfxController } from "./hooks/useAssistantEventSfxController";
import { useYouTubePlayerController } from "./hooks/useYouTubePlayerController";
import { useYouTubePlayerDisplay } from "./hooks/useYouTubePlayerDisplay";
import { useTtsVoiceCatalog } from "./hooks/useTtsVoiceCatalog";
import { useChatDerivedState } from "./hooks/useChatDerivedState";
import { useChatBottomToast } from "./hooks/useChatBottomToast";
import { useComposerDraftSync } from "./hooks/useComposerPersistence";
import { useRunnerClientState } from "./hooks/useRunnerClientState";
import { runnerSessionKey, runnerSessionValue } from "./utils/runnerClientState";
import { useLlmRequestStatus } from "./hooks/useLlmRequestStatus";
import { useCodexReplyRequest } from "./hooks/useCodexReplyRequest";
import { useCalendarWriteRequestController } from "./hooks/useCalendarWriteRequestController";
import { CalendarWriteApprovalModal } from "./components/CalendarWriteApprovalModal";
import { UserInputModal } from "./components/UserInputModal";
import { useUserInputRequestController } from "./hooks/useUserInputRequestController";
import { createCalendarToolHandler, parseCalendarToolCall } from "../calendar/calendarToolHandler";
import { recoverCalendarWriteLedger } from "../calendar/calendarWriteLedger";
import { useLlmTraceStateController } from "./hooks/useLlmTraceStateController";
import { useAppDrawerSessionController } from "./hooks/useAppDrawerSessionController";
import { useDrawerSessionHighlight } from "./hooks/useDrawerSessionHighlight";
import { useDirectorySessionTreeController } from "./hooks/useDirectorySessionTreeController";
import { useDirectorySessionSyncRecoveryController } from "./hooks/useDirectorySessionSyncRecoveryController";
import { useDirectoryIdentityReconciliation } from "./hooks/useDirectoryIdentityReconciliation";
import { useSessionMarkReadController } from "./hooks/useSessionMarkReadController";
import { useSessionRelayLossRecoveryController } from "./hooks/useSessionRelayLossRecoveryController";
import { useSessionRestoreTransitionController } from "./hooks/useSessionRestoreTransitionController";
import { useRunnerHttpAuthBootstrap } from "./hooks/useRunnerHttpAuthBootstrap";
import { useSessionStartupRecoveryController } from "./hooks/useSessionStartupRecoveryController";
import { useReadyDrivenResumeSyncController } from "./hooks/useReadyDrivenResumeSyncController";
import { usePendingPushSessionNavigationController } from "./hooks/usePendingPushSessionNavigationController";
import { usePendingVoiceNavigationController } from "./hooks/usePendingVoiceNavigationController";
import { clearPendingVoiceOrchestratorId, setPendingVoiceOrchestratorId } from "./utils/pendingVoiceNavigation";
import { useSessionNotificationLifecycleController } from "./hooks/useSessionNotificationLifecycleController";
import { useSessionSwitchQueuedSendController } from "./hooks/useSessionSwitchQueuedSendController";
import { useSessionSwitchQuiesceController } from "./hooks/useSessionSwitchQuiesceController";
import { useWaitingApprovalResumeController } from "./hooks/useWaitingApprovalResumeController";
import { useWaitingApprovalResumeActionController } from "./hooks/useWaitingApprovalResumeActionController";
import { useAgentModelCatalog } from "./hooks/useAgentModelCatalog";
import { useAppSettingsPersistenceController } from "./hooks/useAppSettingsPersistenceController";
import { mutatePersistedSettings } from "./utils/persistedSettingsFile";
import { shouldAllowAutoCaptureDuringTts } from "./utils/autoAudioPolicy";
import { useRunnerRouteSelection } from "./hooks/useRunnerRouteSelection";
import { useVoiceApprovals } from "./hooks/useVoiceApprovals";
import { useVoiceCalendar } from "./hooks/useVoiceCalendar";
import { useApprovalRequestController } from "./hooks/useApprovalRequestController";
import { useCodexRelayObserverLifecycleController } from "./hooks/useCodexRelayObserverLifecycleController";
import { useCodexRelayObserverStartController } from "./hooks/useCodexRelayObserverStartController";
import { useCodexStatusAuthController } from "./hooks/useCodexStatusAuthController";
import { useCodexStatusRefreshEffects } from "./hooks/useCodexStatusRefreshEffects";
import { useGitChangedFilesController } from "./hooks/useGitChangedFilesController";
import { useLlmRuntimeLimitsReader } from "./hooks/useLlmRuntimeLimitsReader";
import { useSlashCompactCommandController } from "./hooks/useSlashCompactCommandController";
import { useSlashCommandController } from "./hooks/useSlashCommandController";
import { useSlashCommandResultAppender } from "./hooks/useSlashCommandResultAppender";
import { useSlashStatusCommandController } from "./hooks/useSlashStatusCommandController";
import { useSendReplyRequestController } from "./hooks/useSendReplyRequestController";
import { useSynthesizeSpeechStreamController } from "./hooks/useSynthesizeSpeechStreamController";
import { useStopTtsPlaybackController, type TtsStopOptions } from "./hooks/useStopTtsPlaybackController";
import { useEnqueueStreamAudioController } from "./hooks/useEnqueueStreamAudioController";
import { useProcessStreamAudioQueueController } from "./hooks/useProcessStreamAudioQueueController";
import { usePrepareTtsPlaybackSessionController } from "./hooks/usePrepareTtsPlaybackSessionController";
import { usePlayPreparedStreamAudioController } from "./hooks/usePlayPreparedStreamAudioController";
import { usePlayTtsAudioController } from "./hooks/usePlayTtsAudioController";
import { useAttachTtsSoundStatusHandlerController } from "./hooks/useAttachTtsSoundStatusHandlerController";
import { useSynthesizeSpeechController } from "./hooks/useSynthesizeSpeechController";
import { useTtsPlaybackStateController } from "./hooks/useTtsPlaybackStateController";
import { useTtsPlaybackWatchdogController } from "./hooks/useTtsPlaybackWatchdogController";
import { useReplyAudioFlowController } from "./hooks/useReplyAudioFlowController";
import { useAudioSettingsInputController } from "./hooks/useAudioSettingsInputController";
import { useAppContextActions } from "./hooks/useAppContextActions";
import { useConversationMessageWindowController } from "./hooks/useConversationMessageWindowController";
import { useSessionHistoryPagingController } from "./hooks/useSessionHistoryPagingController";
import { useSessionDeepLinkNavigationController } from "./hooks/useSessionDeepLinkNavigationController";
import { useOpenSessionHistoryPopup } from "./hooks/useOpenSessionHistoryPopup";
import { useSessionMessagesCacheController } from "./hooks/useSessionMessagesCacheController";
import { useApplySessionHistoryPage } from "./hooks/useApplySessionHistoryPage";
import { useSessionLiveStateController } from "./hooks/useSessionLiveStateController";
import {
  isConversationRuntimeRequestResponding,
  useConversationRuntimeStoreController,
} from "./hooks/useConversationRuntimeStoreController";
import {
  usePanelNewSessionController,
  type PanelRuntimeEntry,
} from "./hooks/usePanelNewSessionController";
import {
  usePanelConversationWriteController,
  type PanelConversationWriteOptions,
} from "./hooks/usePanelConversationWriteController";
import { usePanelHydrationGuard } from "./hooks/usePanelHydrationGuard";
import { deriveSessionExecutionStatusType } from "./utils/sessionExecutionStatus";
import { parseVoiceDeepLink, type SessionDeepLinkJumpTarget } from "./utils/sessionDeepLink";
import { createResyncRateLimiter } from "./utils/resumeSync";
import {
  buildPanelRuntimeSnapshot,
  cloneConversationMessages,
  normalizeRuntimePanelId,
  type PanelRuntimeSnapshotPatch,
} from "./utils/panelRuntimeSnapshot";
import {
  appendAssistantEventMessageToMessages,
  useConversationMessageBuilders,
} from "./hooks/useConversationMessageBuilders";
import { useAppStateAutoRecoveryController } from "./hooks/useAppStateAutoRecoveryController";
import { useCodexWsPreflightLogger } from "./hooks/useCodexWsPreflightLogger";
import { useAppUnmountCleanupController } from "./hooks/useAppUnmountCleanupController";
import {
  useAppSettingsContextValue,
  useAppShellContextValue,
  useChatComposerContextValue,
  useChatDiagnosticsContextValue,
  useChatScreenContextValue,
  useChatVisualContextValue,
  useConversationContextValue,
  useYouTubePlayerContextValue,
} from "./hooks/useAppProviderValues";
import {
  useLlmSessionExplorer,
  type LlmSessionSource,
  type RunnerSessionMessagesResult,
} from "./hooks/useLlmSessionExplorer";
import {
  cancelRunnerCodexQueuedTurn,
} from "../codex/codexAppServerClient";
import type {
  AppScreen,
  AudioModeSwitchOptions,
  AutoClientLogEntry,
  CodexAuthProfilesSnapshot,
  CodexCliStatusSnapshot,
  ComposerInputDisposition,
  ConversationMessage,
  GitChangedFilesDirectoryState,
  HistoryEntry,
  LlmBackend,
  LlmDeltaEntry,
  LlmMessageCompletion,
  LlmProgressEntry,
  LlmSessionMessage,
  LlmRuntimeLimitsSnapshot,
  PersistedDirectoryUiState,
  SelectSpecificLlmSessionOptions,
  SessionRuntimeStatus,
  SessionSwitchQueuedSend,
  SlashCommandName,
  SttMessageMeta,
  StreamAudioQueueItem,
  StreamSegment,
  StreamTtsControlState,
  ToolAutoApprovalMap,
  ToolCallEntry,
  TtsDebugStats,
  TtsPlaybackTarget,
  TtsUiStatus,
  UiSfxKey,
  YouTubeVideoMeta,
} from "./types/appTypes";
import type {
  PanelRuntimeSnapshot,
  PanelRuntimeStoreContextValue,
} from "./contexts/PanelRuntimeStoreContext";
import type { PanelRuntimeControllerContextValue } from "./contexts/PanelRuntimeControllerContext";
import type { ApprovalRequest } from "../codex/approvalFlow";
import {
  extractYouTubeVideoIds,
  formatYouTubePublishedDate,
  formatYouTubeViewCount,
  stripYouTubeTags,
} from "./utils/youtube";
import {
  formatElapsedHhMmSs,
  buildSttMetaChips,
  formatElapsedMmSs,
  formatSessionUpdatedAt,
  parseContextUsageUsedPct,
} from "./utils/formatting";
import { isRunnerWsUrl } from "../runnerWs/llmAdapter";
import { configureCloudflareAccessFetch } from "./utils/cloudflareAccessFetch";
import { normalizeCloudflareAccessCredentials, hasCloudflareAccessCredentials } from "./utils/cloudflareAccess";
import { buildAutoClientLogSessionId } from "./utils/audioSession";
import {
  clampTtsSpeed,
  DEFAULT_SELECTED_VOICE_IDS,
  DEFAULT_TTS_PROVIDER,
  DEFAULT_TTS_SPEED,
  parseTtsSpeed,
  type SelectedVoiceIdByProvider,
  type TtsProvider,
} from "./utils/audioConfig";
import {
  isLlmActiveStatus,
  liveLlmStatusPrefix,
  llmStatusLabel,
  llmStatusVisual,
  sanitizeTextForTts,
  trimForInline,
} from "./utils/statusText";
import { liveLlmStatusDetail } from "./utils/liveLlmStatusDetail";
import {
  adoptRestoredSessionDirectory,
  buildRestoredSessionState,
  clampContextUsedPct,
  mergeLocalCompactSlashMessages,
} from "./utils/sessionRestore";
import {
  createSessionRestorePerfContext,
  logSessionRestoreError,
  logSessionRestoreDone,
  logSessionRestoreMessagesHydrated,
  logSessionRestoreStart,
  logSessionRestoreStateApplyQueued,
  logSessionRestoreThreadReadDone,
  markSessionRestoreThreadReadStarted,
} from "./utils/sessionRestorePerf";
import {
  applySessionRestoreConversationState,
  scheduleSessionRestoreUiSettle,
} from "./utils/sessionRestoreUi";
import {
  parseIsoTimestampMs,
  summarizeExecutionReasonFromStatus,
} from "./utils/sessionRuntimeStatus";
import {
  applyPanelHydrationSnapshot,
  applyPanelHydrationStart,
  preserveTtsPlaybackMessageOnRestore,
  resolvePanelConversationAfterHydration,
} from "./utils/panelHydrationFreshness";
import {
  getCachedDirectorySessions,
  resolveSessionHistoryContext as resolveSessionHistoryContextValue,
} from "./utils/sessionHistoryContext";
import {
  buildRestoredPanelConversation,
  buildRestoredSessionRuntimeSnapshot,
  deriveRestoredSessionThreadStatusType,
  projectRestoredRuntimeStatusToConversation,
} from "./utils/sessionRestoreRuntimeSnapshot";
import {
  resolvePixelStatusIconKey,
  type PixelStatusIconKey,
} from "./utils/statusIcons";
import {
  elapsedSinceMsValue,
  logAutoEvent,
  logChatScrollDiagEvent,
  logSessionDiagEvent,
} from "./utils/appDiagnostics";
import {
  createLlmSessionId,
  formatLlmSessionDisplayTitle,
  parseLlmSessionSource,
  parseOptionalSessionId,
} from "./utils/llmSession";
import {
  normalizeModelRef,
  parseLlmDirectory,
  type CodexApprovalPolicy,
  type ReasoningEffort,
} from "./utils/settingsParsers";
import { buildApprovalCommandLabel } from "./utils/tooling";
import { resolveRunnerUrl, runnerHttpsOrigin, suggestRunnerWsUrlFromRunnerUrl } from "./utils/urlResolvers";
import { isLocalRunnerReady } from "./utils/localRunnerTls";
import { RunnerWebSocketManager } from "../runnerWs/RunnerWebSocketManager";
import { RunnerWebSocketProvider } from "../runnerWs/RunnerWebSocketContext";
import {
  DEFAULT_CODEX_APPROVAL_POLICY,
  DEFAULT_LLM_BACKEND,
  DEFAULT_MODEL_REF,
  DEFAULT_REASONING_EFFORT,
  THINK_OPTIONS,
} from "./modelOptions";

const DEFAULT_RUNNER_URL = "http://127.0.0.1:8788";
const NEAR_UNLIMITED_TIMEOUT_MS = 24 * 60 * 60 * 1000; // 24h
const EXPO_EXECUTION_ENVIRONMENT = String(
  (Constants as { executionEnvironment?: unknown })?.executionEnvironment || "unknown"
);
const EXPO_APP_OWNERSHIP = String((Constants as { appOwnership?: unknown })?.appOwnership || "");
const IS_EXPO_GO = EXPO_APP_OWNERSHIP === "expo";
const DEFAULT_LLM_DIRECTORY = "llm_root";
const DEFAULT_DIRECTORY_UI_STATE: PersistedDirectoryUiState = {
  expandedDirectoryIds: [],
};
const STATUS_DOT_GIF = require("../../../assets/images/robot-indicator.gif");
const WAVEFORM_DOT_GIF = require("../../../assets/images/waveform-dots.gif");
const PIXEL_STATUS_ANIMATIONS: Record<PixelStatusIconKey, ImageSourcePropType> = {
  idle: STATUS_DOT_GIF,
  connecting: STATUS_DOT_GIF,
  model_processing: STATUS_DOT_GIF,
  tool_waiting_approval: STATUS_DOT_GIF,
  tool_running: STATUS_DOT_GIF,
  model_generating: STATUS_DOT_GIF,
  search_dir: STATUS_DOT_GIF,
  find_files: STATUS_DOT_GIF,
  search_text: STATUS_DOT_GIF,
  file_open: STATUS_DOT_GIF,
  file_write: STATUS_DOT_GIF,
  file_edit: STATUS_DOT_GIF,
  restricted_exec: STATUS_DOT_GIF,
  completed: STATUS_DOT_GIF,
  error: STATUS_DOT_GIF,
};
const UI_SFX_ASSETS: Record<UiSfxKey, number> = {
  send: require("../../../assets/sfx/retro-send.wav"),
  reply: require("../../../notifications/assets/sounds/bitty-turn-completed.wav"),
  toolStart: require("../../../assets/sfx/retro-tool-start.wav"),
  toolDone: require("../../../assets/sfx/retro-tool-done.wav"),
  youtubePlay: require("../../../assets/sfx/retro-youtube-play.wav"),
  youtubeStop: require("../../../assets/sfx/retro-youtube-stop.wav"),
  recordStart: require("../../../assets/sfx/retro-record-start.wav"),
  recordStop: require("../../../assets/sfx/retro-record-stop.wav"),
  approval: require("../../../assets/sfx/retro-approval.wav"),
  error: require("../../../assets/sfx/retro-error.wav"),
};
const UI_SFX_VOLUMES: Record<UiSfxKey, number> = {
  send: 0.3,
  reply: 0.3,
  toolStart: 0.24,
  toolDone: 0.26,
  youtubePlay: 0.34,
  youtubeStop: 0.32,
  recordStart: 0.26,
  recordStop: 0.26,
  approval: 0.22,
  error: 0.3,
};
const UI_SFX_MIN_INTERVAL_MS: Partial<Record<UiSfxKey, number>> = {
  youtubePlay: 240,
  youtubeStop: 240,
  error: 220,
};
const PIXEL_ROBOT_IMAGE = require("../../../assets/images/robot-indicator.gif");
const AUTO_BARGE_IN_TTS_GAP_GRACE_MS = 420;
const TTS_WAVEFORM_POINTS = 192;
const DRAWER_SESSION_POPUP_PANEL_ID = "drawer_session_popup";
const CHAT_AUTO_SCROLL_BOTTOM_THRESHOLD = (() => {
  const env = (globalThis as { process?: { env?: Record<string, unknown> } }).process?.env || {};
  const parsed = Number(env.EXPO_PUBLIC_CHAT_BOTTOM_THRESHOLD_PX || 160);
  if (!Number.isFinite(parsed)) return 160;
  return Math.max(8, Math.floor(parsed));
})();
const CHAT_SESSION_SWITCH_TOAST_DELAY_MS = 220;
const CHAT_SCROLL_STATE_UPDATE_THROTTLE_MS = 72;
const CHAT_SCROLL_STATE_UPDATE_MIN_DELTA_PX = 10;
const AUTO_CLIENT_LOG_BUFFER_MAX = 600;
const AUTO_CLIENT_LOG_FLUSH_BATCH_SIZE = 100;
const AUTO_CLIENT_LOG_FLUSH_DELAY_MS = 1200;
const AUTO_CLIENT_LOG_RETRY_MS = 4000;
const SESSION_DIAG_LOG_BUFFER_MAX = 240;
const SESSION_DIAG_LOG_FLUSH_BATCH_SIZE = 40;
const SESSION_DIAG_LOG_FLUSH_DELAY_MS = 700;
const SESSION_DIAG_LOG_RETRY_MS = 3000;
const SESSION_DIAG_EVENT_THROTTLE_DEFAULT_MS = 1200;
const SESSION_DIAG_DETAIL_EVENTS_ENABLED = (() => {
  const env = (globalThis as { process?: { env?: Record<string, unknown> } }).process?.env || {};
  return String(env.EXPO_PUBLIC_SESSION_DIAG_DETAIL_EVENTS || "0").trim() === "1";
})();
const CHAT_SCROLL_DIAG_ENABLED = (() => {
  const env = (globalThis as { process?: { env?: Record<string, unknown> } }).process?.env || {};
  return String(env.EXPO_PUBLIC_CHAT_SCROLL_DIAG || "1").trim() !== "0";
})();
const CHAT_SCROLL_DIAG_SCROLL_THROTTLE_MS = (() => {
  const env = (globalThis as { process?: { env?: Record<string, unknown> } }).process?.env || {};
  const parsed = Number(env.EXPO_PUBLIC_CHAT_SCROLL_DIAG_SCROLL_THROTTLE_MS || 220);
  if (!Number.isFinite(parsed)) return 220;
  return Math.max(0, Math.floor(parsed));
})();
const SLASH_COMMAND_OPTIONS: Array<{ command: SlashCommandName; description: string }> = [
  { command: "/status", description: "現在のセッション情報と実行制限を表示" },
  { command: "/compact", description: "Codex CLIのコンテキスト圧縮を実行" },
];
const ENABLE_TTS_PLAYBACK_WATCHDOG = true;
const TTS_PLAYBACK_STATUS_LOG_THROTTLE_MS = 700;
const TTS_PLAYBACK_WATCHDOG_INTERVAL_MS = 420;
const TTS_PLAYBACK_WATCHDOG_STATUS_TIMEOUT_MS = 320;
const TTS_PLAYBACK_STALL_MS = 1100;
const TTS_PLAYBACK_RECOVER_COOLDOWN_MS = 1400;
const TTS_PLAYBACK_WATCHDOG_ERROR_LOG_THROTTLE_MS = 1800;
const TTS_PLAYBACK_FINISH_EPSILON_MS = 36;
const TTS_PLAYBACK_FORCE_STOP_STALL_MS = 4000;
const AUTO_DIAGNOSTICS_ENABLED = false;
const AUTO_DIAGNOSTIC_CRITICAL_EVENTS = new Set([
  "tts_stop_requested",
  "tts_trace",
]);
const YOUTUBE_FLOATING_PLAYER_MARGIN = 12;
const YOUTUBE_PAUSE_CONFIRM_MS = 850;
const YOUTUBE_FLOATING_DRAG_ACTIVATE_PX = 10;
const YOUTUBE_CONTROL_IDLE_TO_DRAG_MS = 4200;
const FIXED_MEDIA_VOLUME = 0.75;
const CHAT_BOTTOM_TOAST_VISIBLE_MS = 2600;
const CHAT_BOTTOM_TOAST_REPLY_THROTTLE_MS = 1400;
const CONVERSATION_KEEP_AWAKE_TAG = "conversation-active";
const APP_RESUME_STREAM_RECOVERY_NON_ACTIVE_MIN_MS = 2500;
const SESSION_RESUME_AUTO_SIGNAL_MAX_AGE_MS = 10 * 60 * 1000;
const WAITING_APPROVAL_RESUME_ATTACH_TIMEOUT_MS = 8000;
const WAITING_APPROVAL_RESUME_RETRY_COOLDOWN_MS = 2500;
// relay喪失後のJSONL再同期の最短間隔。再同期→relay再開→再喪失のループを抑止する。
const RELAY_LOSS_RESYNC_MIN_INTERVAL_MS = 5000;
const REPLY_DEBUG_MAX_LINES = 120;
const REPLY_DEBUG_MAX_CHARS = 12000;
const EMPTY_TOOL_AUTO_APPROVALS: ToolAutoApprovalMap = {};
const EMPTY_DIRECTORY_SESSION_TREE_STATE: DirectorySessionTreeState = {
  loading: false,
  refreshing: false,
  loadingMore: false,
  loaded: false,
  fetchedAtMs: 0,
  error: "",
  latestSessionId: "",
  nextCursor: "",
  hasMore: false,
  entries: [],
  childrenByParentId: {},
};
const DIRECTORY_SESSION_PAGE_SIZE = 5;
const DIRECTORY_SESSION_PREFETCH_TTL_MS = 60 * 1000;
const DIRECTORY_SESSION_PREFETCH_CONCURRENCY = 2;
const YOUTUBE_EMBED_ORIGIN = "https://bitty-embed.local";
const CODEX_CLI_STATUS_AUTO_REFRESH_MS = 10 * 60 * 1000;
const CODEX_CLI_STATUS_MIN_REFRESH_GAP_MS = 15 * 1000;
const EMPTY_TTS_DEBUG_STATS: TtsDebugStats = {
  synthRequests: 0,
  synthMimeType: "",
  synthDetected: "unknown",
  synthAudioBytes: 0,
  synthWaveformBars: 0,
  synthTargetMessageId: "",
  playAttempts: 0,
  playExt: "",
  playDetected: "unknown",
  playAudioBytes: 0,
  playStatusErrors: 0,
  playLastStatusError: "",
  streamChunkCount: 0,
  streamLastSeq: -1,
  streamLastMimeType: "",
  streamLastAudioBytes: 0,
  streamLastWaveformBars: 0,
  streamMergedWaveformBars: 0,
};

function normalizeReplyDebugLog(raw: unknown) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const lines = text
    .split("|")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(-REPLY_DEBUG_MAX_LINES);
  if (lines.length <= 0) return "";
  let usedChars = 0;
  const tail: string[] = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    const extra = tail.length === 0 ? line.length : line.length + 3;
    if (usedChars + extra > REPLY_DEBUG_MAX_CHARS) break;
    usedChars += extra;
    tail.push(line);
  }
  return tail.reverse().join(" | ");
}

function deriveDirectoryDisplayName(pathRaw: unknown) {
  const path = parseLlmDirectory(pathRaw);
  const segments = path.split("/").filter(Boolean);
  return String(segments[segments.length - 1] || path).trim();
}

function createRegisteredDirectoryId(pathRaw: unknown) {
  const path = parseLlmDirectory(pathRaw);
  return `dir_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}_${path.length.toString(36)}`;
}

function parseRegisteredDirectories(raw: unknown): RegisteredDirectoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RegisteredDirectoryEntry[] = [];
  const pathSet = new Set<string>();
  for (const item of raw) {
    const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const path = parseLlmDirectory(record.path);
    if (!path || pathSet.has(path)) continue;
    const idRaw = String(record.id || "").trim();
    const id = idRaw || createRegisteredDirectoryId(path);
    const displayNameRaw = String(record.displayName || "").trim();
    out.push({
      id,
      path,
      displayName: displayNameRaw || deriveDirectoryDisplayName(path),
      markerColor: parseDirectoryMarkerColor(record.markerColor),
    });
    pathSet.add(path);
  }
  return out;
}

function deriveSessionTitleFromConversationMessages(messages: ConversationMessage[]) {
  const firstUser = messages.find((item) => item.role === "user" && String(item.content || "").trim());
  const title = formatLlmSessionDisplayTitle(firstUser?.content);
  if (title) return title;
  return "（ユーザーメッセージなし）";
}

function parseExpandedDirectoryIds(raw: unknown, directories: RegisteredDirectoryEntry[]) {
  if (!Array.isArray(raw) || directories.length <= 0) return [];
  const validIds = new Set(directories.map((item) => item.id));
  return raw
    .map((item) => String(item || "").trim())
    .filter((id) => !!id && validIds.has(id));
}

export default function App({ onReady }: { onReady?: () => void }) {
  const [visualThemeId, setVisualThemeId] = useState<VisualThemeId>(DEFAULT_VISUAL_THEME_ID);
  return (
    <VisualThemeProvider themeId={visualThemeId} onSelectTheme={setVisualThemeId}>
      <AppContent onReady={onReady} />
    </VisualThemeProvider>
  );
}

function AppContent({ onReady }: { onReady?: () => void }) {
  const { theme: visualTheme, themeId: visualThemeId, selectTheme: setVisualThemeId } = useVisualTheme();
  const styles = useAppStyles();
  const [configuredRunnerUrl, setRunnerUrl] = useState(DEFAULT_RUNNER_URL);
  const [cloudflareRunnerUrl, setCloudflareRunnerUrl] = useState("");
  const [localRunnerUrl, setLocalRunnerUrl] = useState("");
  const [localRunnerCertificate, setLocalRunnerCertificate] = useState("");
  const runnerUrl = resolveRunnerUrl({ runnerUrl: configuredRunnerUrl, cloudflareRunnerUrl, localRunnerUrl,
    localReady: isLocalRunnerReady(localRunnerUrl, localRunnerCertificate) });
  const [llmBackend, setLlmBackend] = useState<LlmBackend>(DEFAULT_LLM_BACKEND);
  const [llmDirectory, setLlmDirectory] = useState(DEFAULT_LLM_DIRECTORY);
  const codexWsUrl = suggestRunnerWsUrlFromRunnerUrl(runnerUrl);
  const [runnerToken, setRunnerToken] = useState("");
  const [runnerWebSocketManager] = useState(() => new RunnerWebSocketManager({
    bootstrapReady: false, url: codexWsUrl, token: runnerToken,
  }));
  // 毎レンダーの新規arrowを渡すとsaveRunnerToken経由でAppSettingsContextのmemoが
  // 全レンダーで無効化されるため、必ず安定したcallbackにする。
  const retryRunnerWsConnection = useCallback(() => {
    runnerWebSocketManager.retryConnect();
  }, [runnerWebSocketManager]);
  const [cloudflareAccessClientId, setCloudflareAccessClientId] = useState("");
  const [cloudflareAccessClientSecret, setCloudflareAccessClientSecret] = useState("");
  const auxServerBaseUrl = useCallback(() => runnerUrl.trim().replace(/\/$/, ""), [runnerUrl]);
  const baseUrl = useCallback(() => auxServerBaseUrl(), [auxServerBaseUrl]);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  useEffect(() => {
    if (!settingsLoaded) return;
    void mutatePersistedSettings((current) => current).catch((error) => {
      console.warn("[settings] failed to remove old location rules", error);
    });
    if (Platform.OS !== "ios") return;
    void import("expo-task-manager").then(async (TaskManager) => {
      for (const name of [
        "bitty-location-schedule-geofence",
        "bitty-location-schedule-refresh",
        "bitty-background-notification",
      ]) {
        try {
          if (await TaskManager.isTaskRegisteredAsync(name)) await TaskManager.unregisterTaskAsync(name);
        } catch (error) {
          console.warn("[settings] failed to unregister old location task", error);
        }
      }
    }).catch((error) => {
      console.warn("[settings] failed to load old task cleanup", error);
    });
  }, [settingsLoaded]);
  // Latest session-tree refresh, assigned after its dependencies are defined
  // below; the bootstrap hook fires it once on the settingsLoaded transition
  // to recover fetches that raced the settings load.
  const settingsLoadedSessionRecoveryRef = useRef<() => void>(() => undefined);
  const getRunnerHttpAuth = useRunnerHttpAuthBootstrap({
    settingsLoaded,
    baseUrl: auxServerBaseUrl(),
    token: runnerToken,
    onSettingsLoadedOnceRef: settingsLoadedSessionRecoveryRef,
  });
  const cloudflareAccessCredentials = useMemo(() => normalizeCloudflareAccessCredentials(
    cloudflareAccessClientId,
    cloudflareAccessClientSecret
  ), [cloudflareAccessClientId, cloudflareAccessClientSecret]);
  const cloudflareAccessEnabled = hasCloudflareAccessCredentials(cloudflareAccessCredentials);
  const effectiveCloudflareRunnerUrl = runnerHttpsOrigin(cloudflareRunnerUrl);
  const [activeScreen, setActiveScreen] = useState<AppScreen>("skia_board");
  const { onSessionInvalid, verifySession, verified: runnerSessionVerified } = useRunnerSessionLifecycle({
    settingsLoaded, runnerUrl, runnerToken, localRunnerUrl, cloudflareRunnerUrl, setRunnerToken,
    onLoginRequired: () => setActiveScreen("settings"),
  });
  configureCloudflareAccessFetch({
    runnerUrl,
    cloudflareRunnerUrl: effectiveCloudflareRunnerUrl,
    credentials: cloudflareAccessCredentials,
    sessionToken: runnerToken,
    onSessionInvalid,
  });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sessionDeepLinkJumpTarget, setSessionDeepLinkJumpTarget] =
    useState<SessionDeepLinkJumpTarget | null>(null);
  const drawerSessionPrefetchRequestedForOpenRef = useRef(false);
  const [modelRef, setModelRef] = useState<string>(DEFAULT_MODEL_REF);
  const [modelSelectOpen, setModelSelectOpen] = useState(false);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(DEFAULT_REASONING_EFFORT);
  const [codexApprovalPolicy, setCodexApprovalPolicy] = useState<CodexApprovalPolicy>(DEFAULT_CODEX_APPROVAL_POLICY);
  const [directorySelectOpen, setDirectorySelectOpen] = useState(false);
  const [thinkSelectOpen, setThinkSelectOpen] = useState(false);
  const [slashCommandSelectOpen, setSlashCommandSelectOpen] = useState(false);
  const [registeredDirectories, setRegisteredDirectories] = useState<RegisteredDirectoryEntry[]>([]);
  const [sessionTitleOverridesById, setSessionTitleOverridesById] = useState<Record<string, string>>({});
  const [sessionMarkerColorsById, setSessionMarkerColorsById] = useState<
    Record<string, RegisteredDirectoryEntry["markerColor"]>
  >({});
  const [expandedDirectoryIds, setExpandedDirectoryIds] = useState<string[]>(
    DEFAULT_DIRECTORY_UI_STATE.expandedDirectoryIds
  );
  const [directorySessionsById, setDirectorySessionsById] = useState<Record<string, DirectorySessionTreeState>>({});
  const [selectedLlmSessionId, setSelectedLlmSessionId] = useState("");
  const [selectedLlmSessionMaterialized, setSelectedLlmSessionMaterialized] = useState(false);
  const [llmSessionRestoreLoading, setLlmSessionRestoreLoading] = useState(false);
  const [llmSessionRestoreTargetId, setLlmSessionRestoreTargetId] = useState("");
  const [llmSessionRestoreError, setLlmSessionRestoreError] = useState("");
  const modelOptions = useAgentModelCatalog({ runnerWebSocketManager, backendId: llmBackend, modelId: modelRef,
    pickerOpen: modelSelectOpen, settingsLoaded, selectionLocked: selectedLlmSessionMaterialized || llmSessionRestoreLoading, setModelId: setModelRef });
  const [selectedThreadStatusType, setSelectedThreadStatusType] = useState("unknown");
  const [waitingApprovalResumeLoading, setWaitingApprovalResumeLoading] = useState(false);
  const [waitingApprovalResumeStatusText, setWaitingApprovalResumeStatusText] = useState("");
  const [transcript, setTranscript] = useState("");
  const { mutate: mutateRunnerClientState, sessionNotesById, saveSessionNote,
    titleModelId, titleReasoningEffort, changeTitleSettings,
    messages: composerMessageHistory, recordMessage: recordComposerMessageHistory,
    managedDraftKeys: managedComposerDraftKeys, setManagedDraft: setComposerManaged,
    drafts: composerDrafts, draftsLoaded: composerDraftsLoaded, setDraft: setComposerDraft, clearDraft: clearComposerDraft,
    scopeId: runnerClientStateScopeId, connectionInterrupted: runnerClientStateConnectionInterrupted } = useRunnerClientState({
      settingsLoaded, runnerUrl, localRunnerUrl, cloudflareRunnerUrl, runnerToken, backendId: llmBackend,
      setRegisteredDirectories, setSessionTitleOverridesById, setSessionMarkerColorsById,
    });
  useComposerDraftSync({ backendId: llmBackend, sessionId: selectedLlmSessionId, scopeId: runnerClientStateScopeId,
    enabled: !managedComposerDraftKeys.includes(JSON.stringify([llmBackend, selectedLlmSessionId])),
    text: transcript, drafts: composerDrafts, loaded: composerDraftsLoaded, setText: setTranscript, setDraft: setComposerDraft });
  const [composerInputFocused, setComposerInputFocused] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState("返答は1文で");
  const [reply, setReply] = useState("");
  const [error, setError] = useState("");
  const [replyLoading, setReplyLoading] = useState(false);
  const [ttsLoading, setTtsLoading] = useState(false);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsQueueProcessing, setTtsQueueProcessing] = useState(false);
  const [ttsUiStatus, setTtsUiStatus] = useState<TtsUiStatus>("idle");
  const [ttsPlaybackMessageId, setTtsPlaybackMessageId] = useState("");
  const [autoBargeInEnabled, setAutoBargeInEnabled] = useState(true);
  const [autoSpeakerPriorityEnabled, setAutoSpeakerPriorityEnabled] = useState(true);
  const [autoReplyAfterStt, setAutoReplyAfterStt] = useState(true);
  const [autoSpeakAfterReply, setAutoSpeakAfterReply] = useState(true);
  // Default OFF (unlike the auto* toggles above): requiring Face ID is an extra step, so it
  // should be an explicit opt-in rather than assumed.
  const [faceIdRequiredForApproval, setFaceIdRequiredForApproval] = useState(false);
  useEffect(() => {
    void recoverCalendarWriteLedger();
  }, []);
  const calendarWriteController = useCalendarWriteRequestController();
  const calendarToolHandler = useMemo(() => createCalendarToolHandler({
    isForeground: () => AppState.currentState === "active",
    confirmWrite: calendarWriteController.confirmWrite,
  }), [calendarWriteController.confirmWrite]);
  useVoiceCalendar(runnerWebSocketManager, calendarToolHandler);
  const [ttsSound, setTtsSound] = useState<Audio.Sound | null>(null);
  const [ttsUri, setTtsUri] = useState("");
  const [ttsProvider, setTtsProvider] = useState<TtsProvider>(DEFAULT_TTS_PROVIDER);
  const [ttsSpeed, setTtsSpeed] = useState(DEFAULT_TTS_SPEED);
  const [lightweightTtsOnCellular, setLightweightTtsOnCellular] = useState(false);
  const [ttsSpeedInput, setTtsSpeedInput] = useState(DEFAULT_TTS_SPEED.toFixed(1));
  const [selectedVoiceIdByProvider, setSelectedVoiceIdByProvider] =
    useState<SelectedVoiceIdByProvider>(DEFAULT_SELECTED_VOICE_IDS);
  const sessionDiagEventLastAtRef = useRef<Record<string, number>>({});
  const sessionDiagEnqueueRef = useRef<(name: string, data: Record<string, unknown>) => void>(() => {});
  const logSessionDiag = useCallback((
    event: string,
    payload: Record<string, unknown> = {},
    options?: { throttleMs?: number; throttleKey?: string; detailed?: boolean }
  ) => {
    logSessionDiagEvent({
      event,
      payload,
      options,
      sessionDiagDetailEventsEnabled: SESSION_DIAG_DETAIL_EVENTS_ENABLED,
      sessionDiagEventThrottleDefaultMs: SESSION_DIAG_EVENT_THROTTLE_DEFAULT_MS,
      sessionDiagEventLastAtByKey: sessionDiagEventLastAtRef.current,
      enqueueLog: (name, data) => {
        sessionDiagEnqueueRef.current(name, data);
      },
    });
  }, []);
  const logChatScrollDiag = useCallback((
    event: string,
    payload: Record<string, unknown> = {},
    options?: { throttleMs?: number; throttleKey?: string }
  ) => {
    logChatScrollDiagEvent({
      chatScrollDiagEnabled: CHAT_SCROLL_DIAG_ENABLED,
      event,
      payload,
      options,
      logSessionDiag,
    });
  }, [logSessionDiag]);
  const handleSessionDiagLog = useCallback((event: string, payload?: Record<string, unknown>) => {
    logSessionDiag(event, payload, { throttleMs: 0 });
  }, [logSessionDiag]);
  const browserControl = useBrowserControl(runnerWebSocketManager, handleSessionDiagLog);
  const browserControlRef = useRef(browserControl);
  browserControlRef.current = browserControl;
  // runner WSの切断理由ログ(runner_ws_closed)。フラップは分単位なので通常は全件残るが、
  // 接続不能時の再試行ストーム(1秒間隔close)ではイベント名単位で1行/秒に抑える。
  const handleRunnerWsDiagEvent = useCallback((event: string, payload: Record<string, unknown>) => {
    if (event === "runner_ws_closed" && (payload.authClassifiedBy || payload.closeCode === 4401)) void verifySession();
    logSessionDiag(event, payload, { throttleMs: event === "runner_ws_session_list_sent" ? 0 : 1000, throttleKey: event });
  }, [logSessionDiag, verifySession]);
  const {
    voicesLoading,
    voiceFilter,
    filteredVoices,
    selectedVoiceId,
    setVoiceFilter,
    loadVoices,
  } = useTtsVoiceCatalog({
    runnerUrl,
    runnerToken,
    ttsProvider,
    getBaseUrl: baseUrl,
    selectedVoiceIdByProvider,
    setSelectedVoiceIdByProvider,
    setErrorMessage: setError,
    reportError,
  });
  const {
    directoryExplorerPath,
    directoryExplorerRootPath,
    directoryExplorerParentPath,
    directoryExplorerEntries,
    directoryExplorerLoading,
    directoryExplorerError,
    fetchRunnerSessionContextUsedPct,
    fetchRunnerSessionMessages,
    fetchLatestSessionForDirectory,
    fetchSessionHistory,
    fetchSessionHistoryBatch,
    fetchSessionChildrenHistory,
    markRunnerDirectoryRead,
    markRunnerSessionRead,
    loadDirectoryExplorer,
    openDirectoryExplorer: primeDirectoryExplorer,
  } = useLlmSessionExplorer({
    codexWsUrl,
    runnerToken,
    auxServerBaseUrl,
    getRunnerHttpAuth,
    normalizedLlmDirectoryForRequest,
    defaultLlmDirectory: DEFAULT_LLM_DIRECTORY,
    nearUnlimitedTimeoutMs: NEAR_UNLIMITED_TIMEOUT_MS,
    runnerWebSocketManager,
    rawFallbackBackendId: "codex",
    onSessionDiagLog: handleSessionDiagLog,
  });
  // /session-messages のメモリ+ファイルキャッシュ。キャッシュがあれば sinceCursor 差分
  // 取得に置き換わる。olderページング(cursor指定)は素通しで従来どおりサーバーへ。
  const { fetchRunnerSessionMessagesCached } = useSessionMessagesCacheController({
    runnerUrl, runnerToken, manager: runnerWebSocketManager,
    fetchSessionMessages: fetchRunnerSessionMessages,
    onSessionDiagLog: handleSessionDiagLog,
  });
  const applyOlderSessionHistoryPageRef = useRef<(
    sessionId: string,
    page: RunnerSessionMessagesResult
  ) => void>(() => {});
  const applyOlderSessionHistoryPage = useCallback((
    sessionId: string,
    page: RunnerSessionMessagesResult
  ) => {
    applyOlderSessionHistoryPageRef.current(sessionId, page);
  }, []);
  const {
    stateBySessionId: sessionHistoryPagingById,
    registerPage: registerSessionHistoryPage,
    loadOlder: loadOlderSessionHistory,
  } = useSessionHistoryPagingController({
    fetchPage: fetchRunnerSessionMessagesCached,
    applyPage: applyOlderSessionHistoryPage,
  });
  const { playUiSfx } = useUiSfxController({
    uiSfxAssets: UI_SFX_ASSETS,
    uiSfxVolumes: UI_SFX_VOLUMES,
    uiSfxMinIntervalMs: UI_SFX_MIN_INTERVAL_MS,
  });
  const { playThemeSfx } = useThemeSfxController(visualTheme.sounds, settingsLoaded);

  const [streamAudioQueueSize, setStreamAudioQueueSize] = useState(0);
  const [streamMode, setStreamMode] = useState("");
  const [streamLlmNativeDeltaCount, setStreamLlmNativeDeltaCount] = useState(0);
  const [streamLlmPseudoDeltaCount, setStreamLlmPseudoDeltaCount] = useState(0);
  const [streamFirstNativeDeltaOffsetMs, setStreamFirstNativeDeltaOffsetMs] = useState<number | null>(null);
  const [streamLlmDeltas, setStreamLlmDeltas] = useState<LlmDeltaEntry[]>([]);
  const [streamLlmProgress, setStreamLlmProgress] = useState<LlmProgressEntry[]>([]);
  const [streamSegments, setStreamSegments] = useState<StreamSegment[]>([]);
  const [, setStreamWaveformPreview] = useState<number[]>([]);
  const [streamReplyYouTubeVideoIds, setStreamReplyYouTubeVideoIds] = useState<string[]>([]);
  const [chatScrollOffsetY, setChatScrollOffsetY] = useState(0);
  const [chatViewportHeight, setChatViewportHeight] = useState(0);
  const [chatScreenLayout, setChatScreenLayout] = useState({ width: 0, height: 0 });
  const [drawerSessionPopupPanelId, setDrawerSessionPopupPanelId] = useState("");
  const [panelRuntimeEntriesById, setPanelRuntimeEntriesById] = useState<Record<string, PanelRuntimeEntry>>({});
  const boardPopupRef = useRef<SkiaBoardPopupHandle | null>(null);
  const [drawerSessionPopupVisible, setDrawerSessionPopupVisible] = useState(false);
  const [drawerSessionPopupCycleId, setDrawerSessionPopupCycleId] = useState("");
  const [drawerSessionPopupSourceRect, setDrawerSessionPopupSourceRect] = useState<PopupChatSourceRect | null>(null);
  const [drawerSessionPopupOrigin, setDrawerSessionPopupOrigin] = useState<SessionPopupOrigin>("drawer");
  const [youtubeInlineLayout, setYoutubeInlineLayout] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [youtubeFloatingPosition, setYoutubeFloatingPosition] = useState<{ x: number; y: number } | null>(null);
  const [youtubePlayerVideoId, setYoutubePlayerVideoId] = useState("");
  const [youtubePlayerMessageId, setYoutubePlayerMessageId] = useState("");
  const [youtubePlayerSession, setYoutubePlayerSession] = useState(0);
  const [, setYoutubePlayerIsPlaying] = useState(false);
  const [youtubeFloatingInteractionMode, setYoutubeFloatingInteractionMode] = useState<"drag" | "control">("drag");
  const [youtubeVideoMetaById, setYoutubeVideoMetaById] = useState<Record<string, YouTubeVideoMeta>>({});
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [conversationMessages, setConversationMessages] = useState<ConversationMessage[]>([]);
  const [replyDebug, setReplyDebugState] = useState("");
  const setReplyDebug = useCallback((value: SetStateAction<string>) => {
    setReplyDebugState((prev) => {
      const next = typeof value === "function"
        ? (value as (current: string) => string)(prev)
        : value;
      return normalizeReplyDebugLog(next);
    });
  }, []);
  const [chatThinkingLogExpanded, setChatThinkingLogExpanded] = useState(false);
  const [acpContextUsedPct, setAcpContextUsedPct] = useState<number | null>(null);
  const [ttsDebugStats, setTtsDebugStats] = useState<TtsDebugStats>(EMPTY_TTS_DEBUG_STATS);
  const [llmActiveToolCalls, setLlmActiveToolCalls] = useState(0);
  const [llmLastToolCall, setLlmLastToolCall] = useState<ToolCallEntry | null>(null);
  const [llmRuntimeLimits, setLlmRuntimeLimits] = useState<LlmRuntimeLimitsSnapshot | null>(null);
  const [codexCliStatusSnapshot, setCodexCliStatusSnapshot] = useState<CodexCliStatusSnapshot | null>(null);
  const [codexCliStatusFetchedAtMs, setCodexCliStatusFetchedAtMs] = useState(0);
  const [codexCliStatusLoading, setCodexCliStatusLoading] = useState(false);
  const [codexAuthProfilesSnapshot, setCodexAuthProfilesSnapshot] = useState<CodexAuthProfilesSnapshot | null>(null);
  const [codexAuthProfilesLoading, setCodexAuthProfilesLoading] = useState(false);
  const [codexAuthSwitching, setCodexAuthSwitching] = useState(false);
  const [codexAuthSwitchError, setCodexAuthSwitchError] = useState("");
  const [gitChangedFilesByDirectory, setGitChangedFilesByDirectory] = useState<
    Record<string, GitChangedFilesDirectoryState>
  >({});
  const [toolAutoApprovalMap, setToolAutoApprovalMap] = useState<ToolAutoApprovalMap>(EMPTY_TOOL_AUTO_APPROVALS);
  const runnerRouteSelection = useRunnerRouteSelection({
    enabled: settingsLoaded,
    localRunnerUrl,
    localRunnerCertificate,
    cloudflareRunnerUrl,
    runnerToken,
    runnerUrl,
    setRunnerUrl,
  });
  const codexCliStatusLastFetchedAtMsRef = useRef(0);
  const codexCliStatusLastAttemptAtMsRef = useRef(0);
  const codexCliStatusRefreshInFlightRef = useRef(false);
  const codexAuthProfilesRefreshInFlightRef = useRef(false);
  const gitChangedFilesByDirectoryRef = useRef<Record<string, GitChangedFilesDirectoryState>>({});
  const gitChangedFilesRefreshInFlightRef = useRef(new Map<string, number>());
  const directoryIdentityGenerationRef = useRef(0);
  const lastTtsStoppedAtRef = useRef(0);
  const lastTtsStopRequestedAtRef = useRef(0);
  const playbackBargeGraceUntilRef = useRef(0);
  const ttsPlayingRef = useRef(false);
  const ttsSoundRef = useRef<Audio.Sound | null>(null);
  const ttsPlaybackWantedRef = useRef(false);
  const ttsPlaybackRunIdRef = useRef(0);
  const ttsProcessingAbortControllersRef = useRef(new Set<AbortController>());
  const ttsPlaybackTransitionInFlightRef = useRef(false);
  const ttsPlaybackWatchdogTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ttsPlaybackWatchdogInFlightRef = useRef(false);
  const ttsPlaybackLastPlayingAtRef = useRef(0);
  const ttsPlaybackStatusLogAtRef = useRef(0);
  const ttsPlaybackRecoverAtRef = useRef(0);
  const ttsPlaybackUnexpectedStopLogAtRef = useRef(0);
  const ttsPlaybackWatchdogErrorLogAtRef = useRef(0);
  const ttsStopInFlightRef = useRef<Promise<void> | null>(null);
  const ttsSynthesisRequestIdRef = useRef(0);
  const streamTtsSuppressedRef = useRef(false);
  const streamTtsControlRef = useRef<StreamTtsControlState | null>(null);
  const streamSocketRef = useRef<WebSocket | null>(null);
  const codexRelayObserverRef = useRef<{ threadId: string; panelId?: string; close: () => void; interrupt?: () => Promise<void> } | null>(null);
  // observer強奪時の補償ハンドラ。実体は後段のuseReadyDrivenResumeSyncControllerが
  // 提供する markSessionRespondingForResync(refで前方参照を解決する)。
  const observerPreemptedHandlerRef = useRef<((sessionId: string) => void) | null>(null);
  const codexRelayObserverReplyByThreadRef = useRef<Record<string, string>>({});
  const codexRelayObserverStartedAtMsByThreadRef = useRef<Record<string, number>>({});
  // relay watermark: threadId → 実受信済み{relayId, seq}(メモリのみ、永続化しない)。
  // observer再生成時のresumeFromSeq解決に使い、現行turn全イベントの再送を避ける(④-b)。
  const codexRelayWatermarkByThreadRef = useRef<Record<string, { relayId: string; seq: number }>>({});
  // relay作り直し(watermarkのrelayId不一致等)検出時のHTTP差分同期ハンドラ。実体は後段の
  // useReadyDrivenResumeSyncControllerのrequestSessionResync(refで前方参照を解決する)。
  const relayWatermarkGapHandlerRef = useRef<((sessionId: string) => void) | null>(null);
  const waitingApprovalResumePendingSessionIdRef = useRef("");
  const waitingApprovalResumeAttachTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitingApprovalResumeCooldownUntilMsRef = useRef(0);
  // ドロワーキャッシュからのセッションidentity解決(probe等、depsに載せたくない
  // コールサイト用)。実体はresolveSessionHistoryContext定義後にrenderで代入する。
  const resolveSessionHistoryContextRef = useRef<
    (sessionId: unknown, backendId?: unknown) => { backendId: string } | null
  >(() => null);
  const streamAudioQueueRef = useRef<StreamAudioQueueItem[]>([]);
  const clearPreloadedStreamAudioRef = useRef<() => void>(() => {});
  const streamAudioQueueGenerationRef = useRef(0);
  const streamAudioEnqueueChainRef = useRef<Promise<void>>(Promise.resolve());
  const streamAudioWaveformBarsRef = useRef<number[][]>([]);
  const streamAudioQueueProcessingRef = useRef(false);
  const streamCurrentChunkStartedAtRef = useRef(0);
  const streamCurrentChunkEstimatedDurationMsRef = useRef<number | null>(null);
  const ttsPlaybackProgressUiAtRef = useRef(0);
  const ttsPlaybackMessageIdRef = useRef("");
  const streamReplyYouTubeVideoIdsRef = useRef<string[]>([]);
  const llmConversationSessionIdRef = useRef("");
  const selectedLlmSessionIdRef = useRef("");
  const panelRuntimeEntriesByIdRef = useRef<Record<string, PanelRuntimeEntry>>({});
  const autoSpeechOpenPanelIdsRef = useRef<Record<string, true>>({});
  const ttsPlaybackProjectionTargetRef = useRef<TtsPlaybackTarget>({});
  const stopTtsPlaybackDelegateRef = useRef<(
    options?: TtsStopOptions
  ) => Promise<void>>(async () => {});
  const setPanelAutoSpeechOpen = useCallback((panelIdRaw: string, open: boolean) => {
    const panelId = normalizeRuntimePanelId(panelIdRaw);
    if (!panelId) return;
    const currentOpen = !!autoSpeechOpenPanelIdsRef.current[panelId];
    if (open === currentOpen) return;
    if (open) {
      autoSpeechOpenPanelIdsRef.current = {
        ...autoSpeechOpenPanelIdsRef.current,
        [panelId]: true,
      };
    } else {
      const next = { ...autoSpeechOpenPanelIdsRef.current };
      delete next[panelId];
      autoSpeechOpenPanelIdsRef.current = next;
      const playbackPanelId = normalizeRuntimePanelId(ttsPlaybackProjectionTargetRef.current.panelId);
      const hasActiveTts = (
        ttsPlaybackWantedRef.current ||
        ttsPlayingRef.current ||
        ttsSoundRef.current !== null ||
        streamTtsControlRef.current !== null ||
        streamSocketRef.current !== null ||
        streamAudioQueueProcessingRef.current ||
        streamAudioQueueRef.current.length > 0
      );
      if (hasActiveTts && playbackPanelId === panelId) {
        void stopTtsPlaybackDelegateRef.current({ interruptStream: true }).catch(() => {});
      }
    }
  }, []);
  const isChatOpenForAutoSpeech = useCallback((target: TtsPlaybackTarget) => {
    if (!getVoiceControl(runnerWebSocketManager).allowsSpeech(undefined, undefined, normalizeRuntimePanelId(target.panelId))) return false;
    const panelId = normalizeRuntimePanelId(target.panelId);
    const sessionId = parseOptionalSessionId(target.sessionId);
    if (panelId) {
      if (!autoSpeechOpenPanelIdsRef.current[panelId]) return false;
      if (!sessionId) return true;
      const panelSessionId = parseOptionalSessionId(
        panelRuntimeEntriesByIdRef.current[panelId]?.snapshot?.selectedSessionId
      );
      return !panelSessionId || panelSessionId === sessionId;
    }

    const visibleSessionId = parseOptionalSessionId(
      selectedLlmSessionIdRef.current || selectedLlmSessionId || llmConversationSessionIdRef.current
    );
    return !!sessionId && (!visibleSessionId || visibleSessionId === sessionId);
  }, [
    selectedLlmSessionId,
    runnerWebSocketManager,
  ]);
  const knownCodexThreadIdsRef = useRef<Set<string>>(new Set());
  const sessionRuntimeStatusByIdRef = useRef<Record<string, SessionRuntimeStatus>>({});
  const startupSessionRestoreAttemptedRef = useRef(false);
  const llmSessionDirectoryRef = useRef("");
  const llmActiveToolCallsRef = useRef(0);
  const llmToolCallArgsByIdRef = useRef<Record<string, unknown>>({});
  const replyLoadingRef = useRef(false);
  const toolAutoApprovalMapRef = useRef<ToolAutoApprovalMap>(EMPTY_TOOL_AUTO_APPROVALS);
  const voiceInputDuringTtsAllowed = shouldAllowAutoCaptureDuringTts({
    autoBargeInEnabled,
    autoSpeakerPriorityEnabled,
  });
  const voiceControl = getVoiceControl(runnerWebSocketManager);
  const isVoiceInputArmed = useCallback(() => voiceControl.isArmed(), [voiceControl]);
  // Audio preparation must also release a native session that is still connecting.
  const isVoiceInputCapturing = useCallback(() => voiceControl.isSessionOpen(), [voiceControl]);
  const abortCapturingVoiceInput = useCallback(() => voiceControl.disarmCapturing(), [voiceControl]);
  const abortVoiceInput = useCallback(() => voiceControl.disarmAll(), [voiceControl]);
  const setAudioModeForPlayback = useCallback(async (options?: AudioModeSwitchOptions) => {
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: options?.allowsRecordingIOS ?? false,
      playsInSilentModeIOS: true,
      playThroughEarpieceAndroid: false,
      shouldDuckAndroid: true,
    });
  }, []);
  const prepareYouTubePlayback = useCallback(async () => {
    await abortVoiceInput();
    await setAudioModeForPlayback({
      reason: "prepare_youtube_playback",
      allowsRecordingIOS: false,
    });
  }, [abortVoiceInput, setAudioModeForPlayback]);
  useEffect(() => {
    return () => {
      if (waitingApprovalResumeAttachTimerRef.current) {
        clearTimeout(waitingApprovalResumeAttachTimerRef.current);
      }
      waitingApprovalResumeAttachTimerRef.current = null;
      waitingApprovalResumePendingSessionIdRef.current = "";
    };
  }, [logSessionDiag]);
  const autoClientLogs = useBufferedClientLogs<AutoClientLogEntry>({
    enabled: true,
    source: "app_auto",
    runnerUrl,
    runnerToken,
    getBaseUrl: baseUrl,
    createSessionId: buildAutoClientLogSessionId,
    createEntry: (seed) => ({
      ...seed,
      screen: activeScreen,
      autoEnabled: false,
      autoState: "streaming_stt",
      autoEvent: seed.event,
      ttsPlaying: ttsPlayingRef.current,
      ttsLoading,
      replyLoading: replyLoadingRef.current,
    }),
    bufferMax: AUTO_CLIENT_LOG_BUFFER_MAX,
    flushBatchSize: AUTO_CLIENT_LOG_FLUSH_BATCH_SIZE,
    flushDelayMs: AUTO_CLIENT_LOG_FLUSH_DELAY_MS,
    retryMs: AUTO_CLIENT_LOG_RETRY_MS,
  });
  const nativeMediaLogRef = useRef(autoClientLogs.enqueue);
  nativeMediaLogRef.current = autoClientLogs.enqueue;
  useEffect(() => {
    const sourceSubscription = DeviceEventEmitter.addListener("BittyRunnerImageDiagnostic", (payload) => {
      nativeMediaLogRef.current("image_trace", { stage: "transport", buildStamp: BUILD_STAMP, ...payload });
    });
    const module = Platform.OS === "ios" ? NativeModules.BittyRunnerTLS : undefined;
    if (!module) return () => sourceSubscription.remove();
    const subscription = new NativeEventEmitter(module).addListener("BittyRunnerMediaDiagnostic", (payload) => {
      nativeMediaLogRef.current(payload.pathKind === "runner-image" ? "image_trace" : "tts_trace", { stage: "transport", buildStamp: BUILD_STAMP, ...payload });
    });
    nativeMediaLogRef.current("tts_trace", { stage: "transport-diagnostics-ready", buildStamp: BUILD_STAMP });
    return () => { sourceSubscription.remove(); subscription.remove(); };
  }, []);
  const sessionDiagClientLogs = useBufferedClientLogs<AutoClientLogEntry>({
    enabled: true,
    source: "session_diag",
    runnerUrl,
    runnerToken,
    getBaseUrl: baseUrl,
    createSessionId: buildAutoClientLogSessionId,
    createEntry: (seed) => ({
      ...seed,
      screen: activeScreen,
      autoEnabled: false,
      autoState: "streaming_stt",
      autoEvent: seed.event,
      ttsPlaying: ttsPlayingRef.current,
      ttsLoading,
      replyLoading: replyLoadingRef.current,
    }),
    bufferMax: SESSION_DIAG_LOG_BUFFER_MAX,
    flushBatchSize: SESSION_DIAG_LOG_FLUSH_BATCH_SIZE,
    flushDelayMs: SESSION_DIAG_LOG_FLUSH_DELAY_MS,
    retryMs: SESSION_DIAG_LOG_RETRY_MS,
  });
  sessionDiagEnqueueRef.current = sessionDiagClientLogs.enqueue;
  useNetworkUsageLogging(logSessionDiag, runnerWebSocketManager);

  const conversationMessagesRef = useRef<ConversationMessage[]>([]);
  const setReplyLoadingWithRefDelegateRef = useRef<(next: boolean) => void>(() => {});
  type RuntimeConversationWriteOptions = {
    isResponding?: boolean;
    selectedThreadStatusType?: string;
    sessionId?: string;
    clearRespondingRequestStartedAtMs?: number | null;
  };
  const getPanelConversationMessagesForCodexRef = useRef<(panelId: string) => ConversationMessage[]>(
    () => []
  );
  const setPanelConversationMessagesForCodexRef = useRef<(
    panelId: string,
    messages: ConversationMessage[],
    options?: PanelConversationWriteOptions
  ) => void>(() => {});
  const getSessionConversationMessagesForCodexRef = useRef<(sessionId: string) => ConversationMessage[]>(
    () => []
  );
  const setSessionConversationMessagesForCodexRef = useRef<(
    sessionId: string,
    messages: ConversationMessage[],
    options?: RuntimeConversationWriteOptions
  ) => void>(() => {});
  // hydratePanelFromSessionHistoryは定義がパネルruntime系の後段にあるため、
  // 前段のrelay喪失回復からはrefで遅延参照する(render中に実体を代入)。
  const hydratePanelFromSessionHistoryRef = useRef<(params: {
    panelId: string;
    sessionId: string;
    directory: string;
    diagnosticCycleId?: string;
  }) => Promise<"applied" | "superseded" | "failed">>(async () => "failed" as const);
  const llmSessionRestoreLoadingRef = useRef(false);
  const llmSessionRestoreInFlightRef = useRef(false);
  const llmSessionRestoreRequestSeqRef = useRef(0);
  const sessionSwitchQueuedSendRef = useRef<SessionSwitchQueuedSend | null>(null);
  const chatComposerInputRef = useRef<TextInput | null>(null);
  const {
    chatBottomToast,
    chatBottomToastAnimRef,
    showChatBottomToast,
    hideChatBottomToast,
    markConversationMessageToasted,
    shouldShowReplyPreviewToast,
  } = useChatBottomToast({
    visibleMs: CHAT_BOTTOM_TOAST_VISIBLE_MS,
    trimText: trimForInline,
    maxChars: 120,
  });
  const appStateRef = useRef(AppState.currentState);
  const appStateChangedAtRef = useRef(Date.now());
  const appStateLastNonActiveAtRef = useRef(
    AppState.currentState === "active" ? 0 : Date.now()
  );
  // 履歴全文再取得(再同期)の全セッション合算レート制御。ready遷移駆動の再同期と
  // relay喪失回復(#40経路)で共有し、経路間の二重再同期も抑止する(修正計画§4②③)。
  const [resumeSyncRateLimiter] = useState(() => createResyncRateLimiter({
    perSessionMinIntervalMs: RELAY_LOSS_RESYNC_MIN_INTERVAL_MS,
  }));
  const chatContentRef = useRef<View | null>(null);
  const chatScrollOffsetYRef = useRef(0);
  const chatNearBottomRef = useRef(true);
  const chatTouchActiveRef = useRef(false);
  const chatScrollStateLastAtRef = useRef(0);
  const chatScrollStateLastYRef = useRef(0);
  const chatContentHeightRef = useRef(0);
  const chatDistanceToBottomRef = useRef(0);
  const chatViewportHeightRef = useRef(0);
  const chatScreenLayoutRef = useRef({ width: 0, height: 0 });
  const youtubeWebViewRef = useRef<WebView | null>(null);
  const chatThinkingPanelSessionIdRef = useRef(String(selectedLlmSessionId || "").trim());

  useEffect(() => {
    const nextSelectedSessionId = String(selectedLlmSessionId || "").trim();
    const prevSelectedSessionId = String(selectedLlmSessionIdRef.current || "").trim();
    if (prevSelectedSessionId !== nextSelectedSessionId) {
      logSessionDiag("session_id_ref_synced_from_state", {
        source: "selected_session_state_effect",
        directory: normalizedLlmDirectoryForRequest(),
        prevSelectedSessionId,
        nextSelectedSessionId,
        currentSessionId: String(llmConversationSessionIdRef.current || "").trim(),
      }, {
        throttleMs: 0,
      });
    }
    selectedLlmSessionIdRef.current = nextSelectedSessionId;
  }, [selectedLlmSessionId]);
  useEffect(() => {
    const nextSessionId = String(selectedLlmSessionId || "").trim();
    const prevSessionId = String(chatThinkingPanelSessionIdRef.current || "").trim();
    if (prevSessionId && prevSessionId !== nextSessionId) {
      setChatThinkingLogExpanded(false);
    }
    chatThinkingPanelSessionIdRef.current = nextSessionId;
  }, [selectedLlmSessionId]);
  useEffect(() => {
    chatViewportHeightRef.current = Number.isFinite(chatViewportHeight) ? chatViewportHeight : 0;
  }, [chatViewportHeight]);
  useEffect(() => {
    chatScreenLayoutRef.current = {
      width: Number.isFinite(chatScreenLayout.width) ? chatScreenLayout.width : 0,
      height: Number.isFinite(chatScreenLayout.height) ? chatScreenLayout.height : 0,
    };
  }, [chatScreenLayout.height, chatScreenLayout.width]);
  const youtubePlaybackPositionSecRef = useRef(0);
  const youtubeVideoMetaByIdRef = useRef<Record<string, YouTubeVideoMeta>>({});
  const youtubePlaybackQueueRef = useRef<{ messageId: string; videoIds: string[]; index: number } | null>(null);
  const lastAutoOpenedYouTubeMessageIdRef = useRef("");
  const youtubePlayerVideoIdRef = useRef("");
  const youtubePlayerMessageIdRef = useRef("");
  const youtubePlayerSessionRef = useRef(0);
  const youtubePlayerIsPlayingRef = useRef(false);
  const youtubePauseConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const youtubeControlToDragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const youtubeFloatingInteractionModeRef = useRef<"drag" | "control">("drag");
  const resetLlmToolTracking = useCallback((clearLastToolCall: boolean) => {
    llmActiveToolCallsRef.current = 0;
    llmToolCallArgsByIdRef.current = {};
    setLlmActiveToolCalls(0);
    if (clearLastToolCall) {
      setLlmLastToolCall(null);
    }
  }, []);
  const {
    llmUiStatus,
    llmUiStatusDetail,
    llmElapsedMs,
    llmElapsedLiveMs,
    llmUiStatusRef,
    llmUiStatusDetailBaseRef,
    llmRequestStartedAtRef,
    updateLlmStatus,
    startLlmRequest,
    finishLlmRequest,
  } = useLlmRequestStatus({
    replyLoading,
    liveLlmStatusDetail,
    onStartRequest: () => resetLlmToolTracking(true),
    onFinishRequest: () => resetLlmToolTracking(false),
    setChatThinkingLogExpanded,
  });
  const stopWaveformPlaybackDelegateRef = useRef<() => Promise<void>>(async () => {});
  const synthesizeSpeechStreamDelegateRef = useRef<(
    textOverride?: string,
    streamOptions?: TtsPlaybackTarget
  ) => Promise<void>>(async () => {});
  const projectTtsPlaybackMessageIdToPanelsRef = useRef<(messageId: string) => void>(() => {});
  const projectTtsWaveformToPanelsRef = useRef<(messageId: string, waveform?: number[]) => void>(() => {});
  const setTtsPlayingWithReasonDelegateRef = useRef<(
    next: boolean,
    reason: string,
    payload?: Record<string, unknown>
  ) => void>(() => {});
  const markTtsChunkPlaybackFinishedDelegateRef = useRef<() => void>(() => {});
  const markTtsPlaybackStoppedDelegateRef = useRef<() => void>(() => {});
  const stopTtsPlayback = useCallback(async (
    options?: TtsStopOptions
  ) => {
    await stopTtsPlaybackDelegateRef.current(options);
  }, []);
  const stopWaveformPlayback = useCallback(async () => {
    await stopWaveformPlaybackDelegateRef.current();
  }, []);
  const synthesizeSpeechStream = useCallback(async (
    textOverride?: string,
    streamOptions?: TtsPlaybackTarget
  ) => {
    await synthesizeSpeechStreamDelegateRef.current(textOverride, streamOptions);
  }, []);
  const {
    handleAssistantAudioButtonPress,
  } = useReplyAudioFlowController({
    ttsPlayingRef,
    ttsPlaybackMessageId,
    ttsLoading,
    stopWaveformPlayback,
    synthesizeSpeechStream,
    logAuto,
  });
  const {
    setConversationMessagesWithLimit,
    patchConversationMessageById,
  } = useConversationMessageWindowController({
    conversationMessagesRef,
    setConversationMessages,
  });
  const {
    playAssistantEventSfx,
  } = useAssistantEventSfxController({
    playUiSfx,
  });
  function buildConversationMessage(
    role: "user" | "assistant",
    content: string,
    extra: Omit<Partial<ConversationMessage>, "id" | "role" | "content"> = {}
  ): ConversationMessage {
    return {
      id: `${role}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      role,
      content,
      at: new Date().toISOString(),
      ...extra,
    };
  }

  const {
    createHistoryEntry,
    appendAssistantEventMessage,
  } = useConversationMessageBuilders({
    conversationMessagesRef,
    buildConversationMessage,
    playAssistantEventSfx,
    setConversationMessagesWithLimit,
  });
  const appendAssistantEventMessageForApprovalRef = useRef((
    line: string,
    _request?: ApprovalRequest
  ) => {
    appendAssistantEventMessage(line);
  });

  function startNewSession(params?: { directory?: string }) {
    const directory = parseLlmDirectory(params?.directory || normalizedLlmDirectoryForRequest());
    void stopTtsPlayback({ interruptStream: true }).catch(() => {});
    const ws = streamSocketRef.current;
    if (ws) {
      ws.close();
      streamSocketRef.current = null;
    }
    const streamTtsControl = streamTtsControlRef.current;
    if (streamTtsControl) {
      streamTtsControl.cleanup();
      streamTtsControlRef.current = null;
    }
    clearStreamAudioQueue();
    streamAudioWaveformBarsRef.current = [];
    setStreamWaveformPreview([]);
    setReplyLoadingWithRef(false);
    finishLlmRequest("idle", "conversation reset");
    setConversationMessagesWithLimit([]);
    setHistory([]);
    setReply("");
    setAcpContextUsedPct(null);
    const nextSessionId = createLlmSessionId();
    applySessionIdentityChange(nextSessionId, {
      source: "reset_conversation_state",
      reason: "conversation_reset_new_session",
      updateSelected: true,
      forceStateSync: true,
      directory,
    });
    setSelectedLlmSessionMaterialized(false);
    setSessionMarkerColorForSession(nextSessionId, "gray");
    setLlmSessionRestoreError("");
    setReplyDebug("new_session");
    setTtsDebugStats(EMPTY_TTS_DEBUG_STATS);
    setStreamReplyYouTubeVideoIdsWithRef([]);
    youtubePlaybackQueueRef.current = null;
    youtubePlaybackPositionSecRef.current = 0;
    lastAutoOpenedYouTubeMessageIdRef.current = "";
    setYoutubeInlineLayout(null);
    setYoutubePlayerVideoId("");
    setYoutubePlayerMessageId("");
    clearYouTubePauseConfirmTimer();
    clearYouTubeControlToDragTimer();
    setYouTubeFloatingInteractionModeWithRef("drag");
    setYouTubePlayingState(false);
    setYoutubeVideoMetaById({});
  }

  const {
    canSend,
    hasComposerText,
    showComposerFullscreenToggle,
    selectedModelLabel,
    youtubeEmbedHtml,
    latestAssistantYouTubeMessage,
    latestAssistantYouTubeVideoIds,
    latestAssistantYouTubeVideos,
    streamReplyYouTubeVideos,
    chatWideYouTubeQueue,
    ttsSegmentProgress,
    chatContextUsedPct,
    chatContextRingProgress,
    chatContextRingTrackColor,
    chatContextRingProgressColor,
    isRobotAnimating,
    llmVisual,
    llmPixelIconKey,
    chatThinkingCurrentMessage,
    chatThinkingLogLines,
    showChatThinkingPanel,
  } = useChatDerivedState({
    visualTheme,
    codexWsUrl,
    transcript,
    replyLoading,
    llmSessionRestoreLoading,
    composerInputFocused,
    llmBackend,
    modelOptions,
    modelRef,
    reasoningEffort,
    normalizedLlmDirectoryForRequest,
    selectedLlmSessionId,
    youtubePlayerVideoId,
    youtubePlayerSession,
    conversationMessages,
    youtubeVideoMetaById,
    streamReplyYouTubeVideoIds,
    streamSegments,
    ttsPlaybackMessageId,
    acpContextUsedPct,
    ttsLoading,
    ttsPlaying,
    ttsQueueProcessing,
    llmUiStatus,
    llmUiStatusDetail,
    llmUiStatusDetailBase: llmUiStatusDetailBaseRef.current,
    streamLlmProgress,
    replyDebug,
    chatThinkingLogExpanded,
  });
  const selectedSessionExecutionFact = useMemo(() => {
    const selectedSessionId = parseOptionalSessionId(selectedLlmSessionId || llmConversationSessionIdRef.current);
    if (replyLoading) {
      const detail = String(llmUiStatusDetailBaseRef.current || llmUiStatusDetail || "").trim();
      return {
        sessionId: selectedSessionId,
        reasonLabel: liveLlmStatusPrefix(llmUiStatus),
        reasonDetail: detail,
        startedAtMs: llmRequestStartedAtRef.current > 0 ? llmRequestStartedAtRef.current : null,
        lastUpdatedAtMs: Date.now(),
      };
    }
    return null;
  }, [
    llmRequestStartedAtRef,
    llmUiStatus,
    llmUiStatusDetail,
    llmUiStatusDetailBaseRef,
    replyLoading,
    selectedLlmSessionId,
  ]);
  const thinkingPanelDiagKeyRef = useRef("");
  useEffect(() => {
    const factSessionId = parseOptionalSessionId(selectedSessionExecutionFact?.sessionId);
    const reasonLabel = String(selectedSessionExecutionFact?.reasonLabel || "");
    const reasonDetail = String(selectedSessionExecutionFact?.reasonDetail || "");
    const llmActiveStatus = isLlmActiveStatus(llmUiStatus);
    const savedFactActive = !!selectedSessionExecutionFact && !replyLoading;
    const shouldShowThinkingPanel = showChatThinkingPanel || !!selectedSessionExecutionFact;
    const thinkingPanelDisplaySource = (
      replyLoading
        ? "reply_loading"
        : llmActiveStatus
          ? "llm_active_status"
          : savedFactActive
            ? "session_execution_fact"
            : chatThinkingLogExpanded && chatThinkingLogLines.length > 0
              ? "expanded_thinking_log"
              : "hidden"
    );
    const nextKey = [
      shouldShowThinkingPanel ? "show" : "hide",
      thinkingPanelDisplaySource,
      showChatThinkingPanel ? "derived" : "no_derived",
      replyLoading ? "loading" : "idle",
      llmUiStatus,
      reasonLabel,
      reasonDetail,
      factSessionId,
      chatThinkingLogExpanded ? "expanded" : "collapsed",
    ].join("|");
    if (thinkingPanelDiagKeyRef.current === nextKey) return;
    thinkingPanelDiagKeyRef.current = nextKey;
    logSessionDiag("chat_thinking_panel_state", {
      shouldShowThinkingPanel,
      displaySource: thinkingPanelDisplaySource,
      showChatThinkingPanel,
      replyLoading,
      replyLoadingRef: replyLoadingRef.current,
      llmUiStatus,
      llmUiStatusRef: llmUiStatusRef.current,
      llmActiveStatus,
      llmUiStatusDetail: String(llmUiStatusDetail || ""),
      llmUiStatusDetailBase: String(llmUiStatusDetailBaseRef.current || ""),
      llmRequestStartedAtMs: llmRequestStartedAtRef.current || null,
      sinceLlmRequestStartedMs: elapsedSinceMs(llmRequestStartedAtRef.current),
      selectedSessionExecutionFact: !!selectedSessionExecutionFact,
      savedFactActive,
      factSessionId,
      factStartedAtMs: selectedSessionExecutionFact?.startedAtMs ?? null,
      sinceFactStartedMs: elapsedSinceMs(Number(selectedSessionExecutionFact?.startedAtMs || 0)),
      factLastUpdatedAtMs: selectedSessionExecutionFact?.lastUpdatedAtMs ?? null,
      sinceFactLastUpdatedMs: elapsedSinceMs(Number(selectedSessionExecutionFact?.lastUpdatedAtMs || 0)),
      reasonLabel,
      reasonDetail,
      chatThinkingLogExpanded,
      chatThinkingLogLines: chatThinkingLogLines.length,
      activeSessionId: parseOptionalSessionId(llmConversationSessionIdRef.current),
      selectedSessionId: parseOptionalSessionId(selectedLlmSessionIdRef.current || selectedLlmSessionId),
    }, {
      throttleMs: 0,
    });
  }, [
    chatThinkingLogExpanded,
    llmUiStatus,
    llmUiStatusDetail,
    replyLoading,
    selectedLlmSessionId,
    selectedSessionExecutionFact,
    chatThinkingLogLines.length,
    showChatThinkingPanel,
  ]);
  const selectedSessionWaitingApproval = useMemo(() => {
    const selectedSessionId = parseOptionalSessionId(selectedLlmSessionId || llmConversationSessionIdRef.current);
    if (!selectedSessionId) return false;
    const resumeStatus = sessionRuntimeStatusByIdRef.current[selectedSessionId];
    if (resumeStatus?.waitingApproval) return true;
    const reasonLabel = String(selectedSessionExecutionFact?.reasonLabel || "");
    if (reasonLabel.includes("承認待ち")) return true;
    const reasonDetail = String(selectedSessionExecutionFact?.reasonDetail || "").toLowerCase();
    return (
      reasonDetail.includes("waitingonapproval") ||
      reasonDetail.includes("waiting_approval")
    );
  }, [
    selectedLlmSessionId,
    selectedSessionExecutionFact,
  ]);
  useEffect(() => {
    if (selectedSessionWaitingApproval) return;
    clearWaitingApprovalResumeAttachTimer();
    waitingApprovalResumePendingSessionIdRef.current = "";
    if (waitingApprovalResumeLoading) {
      setWaitingApprovalResumeLoading(false);
    }
    if (waitingApprovalResumeStatusText) {
      setWaitingApprovalResumeStatusText("");
    }
  }, [
    selectedSessionWaitingApproval,
    waitingApprovalResumeLoading,
    waitingApprovalResumeStatusText,
  ]);
  const {
    clearYouTubePauseConfirmTimer,
    clearYouTubeControlToDragTimer,
    setYouTubeFloatingInteractionModeWithRef,
    scheduleYouTubeControlToDrag,
    setYouTubePlayingState,
    fetchYouTubeVideoMetadata,
    openYouTubeVideo,
    closeYouTubePlayer,
    getActiveYouTubeQueuePositionLabel,
    handleYouTubeWebViewMessage,
    setStreamReplyYouTubeVideoIdsWithRef,
  } = useYouTubePlayerController({
    runnerUrl,
    runnerToken,
    baseUrl,
    youtubeWebViewRef,
    youtubePauseConfirmTimerRef,
    youtubeControlToDragTimerRef,
    youtubeFloatingInteractionModeRef,
    youtubePlayerIsPlayingRef,
    youtubePlaybackQueueRef,
    youtubePlaybackPositionSecRef,
    youtubeVideoMetaByIdRef,
    youtubePlayerVideoIdRef,
    youtubePlayerMessageIdRef,
    youtubePlayerSessionRef,
    streamReplyYouTubeVideoIdsRef,
    setYoutubeVideoMetaById,
    setYoutubeFloatingInteractionMode,
    setYoutubePlayerIsPlaying,
    setYoutubeInlineLayout,
    setYoutubeFloatingPosition,
    setYoutubePlayerVideoId,
    setYoutubePlayerMessageId,
    setYoutubePlayerSession,
    setStreamReplyYouTubeVideoIds,
    chatWideYouTubeQueue,
    youtubePauseConfirmMs: YOUTUBE_PAUSE_CONFIRM_MS,
    youtubeControlIdleToDragMs: YOUTUBE_CONTROL_IDLE_TO_DRAG_MS,
    playUiSfx,
    stopTtsPlayback,
    prepareYouTubePlayback,
    reportError,
  });
  const isTtsPlaybackActive = (
    ttsPlaying ||
    ttsLoading ||
    ttsQueueProcessing ||
    (ttsUiStatus !== "idle" && ttsUiStatus !== "error")
  );
  const {
    conversationInlineAnchorMessageId,
    showFloatingYouTubePlayer,
    showYouTubeOverlayPlayer,
    youtubeFloatingAnimatedPosition,
    markYouTubeFloatingControlInteraction,
    youtubeFloatingPanResponder,
    setYoutubeInlineAnchor,
    updateYouTubeInlineLayoutFromAnchor,
  } = useYouTubePlayerDisplay({
    activeScreen,
    conversationMessages,
    replyLoading,
    streamReplyYouTubeVideoIds,
    youtubeEmbedHtml,
    youtubePlayerVideoId,
    youtubePlayerMessageId,
    chatScrollOffsetY,
    chatViewportHeight,
    chatScreenLayout,
    youtubeInlineLayout,
    youtubeFloatingPosition,
    setYoutubeInlineLayout,
    setYoutubeFloatingPosition,
    clearYouTubeControlToDragTimer,
    scheduleYouTubeControlToDrag,
    setYouTubeFloatingInteractionModeWithRef,
    youtubeFloatingInteractionMode,
    youtubeFloatingInteractionModeRef,
    chatContentRef,
    dragActivatePx: YOUTUBE_FLOATING_DRAG_ACTIVATE_PX,
    floatingPlayerMargin: YOUTUBE_FLOATING_PLAYER_MARGIN,
  });
  const activeYouTubeQueuePositionLabel = useMemo(
    () => getActiveYouTubeQueuePositionLabel(),
    [
      chatWideYouTubeQueue,
      replyLoading,
      streamReplyYouTubeVideoIds,
      youtubePlayerMessageId,
      youtubePlayerSession,
      youtubePlayerVideoId,
    ]
  );
  const handleChatScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextYRaw = Number(event?.nativeEvent?.contentOffset?.y || 0);
    const nextY = Number.isFinite(nextYRaw) ? nextYRaw : 0;
    const now = Date.now();
    const contentHeight = Number(event?.nativeEvent?.contentSize?.height || 0);
    const viewportHeight = Number(event?.nativeEvent?.layoutMeasurement?.height || 0);
    const distanceToBottom = Math.max(0, contentHeight - (nextY + viewportHeight));
    chatNearBottomRef.current = distanceToBottom <= CHAT_AUTO_SCROLL_BOTTOM_THRESHOLD;
    chatDistanceToBottomRef.current = distanceToBottom;
    chatContentHeightRef.current = Number.isFinite(contentHeight) ? contentHeight : 0;
    if (chatNearBottomRef.current) {
      hideChatBottomToast();
    }
    chatScrollOffsetYRef.current = nextY;
    const shouldCommitScrollState = (
      Math.abs(nextY - chatScrollStateLastYRef.current) >= CHAT_SCROLL_STATE_UPDATE_MIN_DELTA_PX ||
      (now - chatScrollStateLastAtRef.current) >= CHAT_SCROLL_STATE_UPDATE_THROTTLE_MS ||
      nextY <= 0 ||
      chatNearBottomRef.current
    );
    if (shouldCommitScrollState) {
      chatScrollStateLastAtRef.current = now;
      chatScrollStateLastYRef.current = nextY;
      setChatScrollOffsetY(nextY);
    }
    logChatScrollDiag("on_scroll", {
      offsetY: nextY,
      distanceToBottom,
      nearBottom: chatNearBottomRef.current,
      contentHeight,
      viewportHeight,
      replyLoading: replyLoadingRef.current,
      touchActive: chatTouchActiveRef.current,
      thresholdPx: CHAT_AUTO_SCROLL_BOTTOM_THRESHOLD,
    }, {
      throttleMs: CHAT_SCROLL_DIAG_SCROLL_THROTTLE_MS,
      throttleKey: "chat_scroll_on_scroll",
    });
  }, [hideChatBottomToast]);

  function getLlmConversationSessionId() {
    return String(llmConversationSessionIdRef.current || "").trim();
  }

  function applySessionIdentityChange(
    nextSessionIdRaw: unknown,
    options?: {
      source?: string;
      reason?: string;
      updateSelected?: boolean;
      forceStateSync?: boolean;
      directory?: unknown;
      extra?: Record<string, unknown>;
    }
  ) {
    const nextSessionId = String(nextSessionIdRaw || "").trim();
    const prevCurrentSessionId = String(llmConversationSessionIdRef.current || "").trim();
    const prevSelectedSessionId = String(selectedLlmSessionIdRef.current || selectedLlmSessionId || "").trim();
    const source = String(options?.source || "unknown").trim() || "unknown";
    const reason = String(options?.reason || "").trim();
    const directory = parseLlmDirectory(options?.directory || normalizedLlmDirectoryForRequest());
    const updateSelected = options?.updateSelected !== false;
    const forceStateSync = options?.forceStateSync === true;
    const currentChanged = prevCurrentSessionId !== nextSessionId;
    const selectedChanged = updateSelected && prevSelectedSessionId !== nextSessionId;
    if (!currentChanged && !selectedChanged && !forceStateSync) {
      return false;
    }
    llmConversationSessionIdRef.current = nextSessionId;
    if (updateSelected) {
      selectedLlmSessionIdRef.current = nextSessionId;
      setSelectedLlmSessionId((prev) => (forceStateSync || prev !== nextSessionId ? nextSessionId : prev));
    }
    logSessionDiag("session_id_updated", {
      source,
      reason: reason || undefined,
      directory,
      updateSelected,
      forceStateSync,
      prevCurrentSessionId,
      prevSelectedSessionId,
      nextSessionId,
      ...options?.extra,
    }, {
      throttleMs: 0,
      throttleKey: `session_id_updated:${source}:${Date.now()}`,
    });
    return true;
  }

  function rememberKnownCodexThreadId(sessionIdRaw: unknown) {
    const sessionId = String(sessionIdRaw || "").trim();
    if (!sessionId) return;
    knownCodexThreadIdsRef.current.add(sessionId);
  }

  function isKnownCodexThreadId(sessionIdRaw: unknown) {
    const sessionId = String(sessionIdRaw || "").trim();
    if (!sessionId) return false;
    return knownCodexThreadIdsRef.current.has(sessionId);
  }

  function syncLlmConversationSessionId(
    value: unknown,
    options?: { expectedCurrentSessionId?: unknown; syncSelected?: boolean }
  ) {
    const next = String(value || "").trim();
    if (!next) return false;
    const expectedCurrentSessionId = parseOptionalSessionId(options?.expectedCurrentSessionId);
    const selectedSessionId = parseOptionalSessionId(selectedLlmSessionIdRef.current || selectedLlmSessionId || "");
    if (
      expectedCurrentSessionId &&
      selectedSessionId &&
      expectedCurrentSessionId !== selectedSessionId
    ) {
      rememberKnownCodexThreadId(next);
      logSessionDiag("session_id_sync_skipped_expected_mismatch", {
        source: "sync_llm_conversation_session_id",
        expectedCurrentSessionId,
        selectedSessionId,
        nextSessionId: next,
        currentSessionId: String(llmConversationSessionIdRef.current || "").trim(),
        directory: normalizedLlmDirectoryForRequest(),
      }, {
        throttleMs: 0,
      });
      return false;
    }
    carrySessionMarkerColorToSyncedSession(expectedCurrentSessionId || selectedSessionId, next);
    applySessionIdentityChange(next, {
      source: "sync_llm_conversation_session_id",
      reason: "sync_from_codex_thread_resolution",
      updateSelected: options?.syncSelected !== false,
      directory: normalizedLlmDirectoryForRequest(),
      extra: {
        expectedCurrentSessionId: expectedCurrentSessionId || undefined,
      },
    });
    rememberKnownCodexThreadId(next);
    setSelectedLlmSessionMaterialized(true);
    return true;
  }

  function carrySessionMarkerColorToSyncedSession(
    previousSessionIdRaw: unknown,
    nextSessionIdRaw: unknown
  ) {
    const previousSessionId = parseOptionalSessionId(previousSessionIdRaw);
    const nextSessionId = parseOptionalSessionId(nextSessionIdRaw);
    if (!previousSessionId || !nextSessionId || previousSessionId === nextSessionId) return;
    const existingNextMarkerColor = parseDirectoryMarkerColor(
      runnerSessionValue(sessionMarkerColorsById, llmBackend, nextSessionId)
    );
    if (existingNextMarkerColor !== "none") return;
    const previousMarkerColor = parseDirectoryMarkerColor(
      runnerSessionValue(sessionMarkerColorsById, llmBackend, previousSessionId)
    );
    if (previousMarkerColor === "none") return;
    setSessionMarkerColorForSession(nextSessionId, previousMarkerColor, llmBackend);
  }

  function normalizedLlmDirectoryForRequest() {
    return String(llmDirectory || "").trim() || DEFAULT_LLM_DIRECTORY;
  }

  const selectedRegisteredDirectory = useMemo(() => {
    const currentPath = normalizedLlmDirectoryForRequest();
    return registeredDirectories.find((item) => item.path === currentPath) || null;
  }, [registeredDirectories, llmDirectory]);

  const hasSelectedRegisteredDirectory = useMemo(
    () => !!selectedRegisteredDirectory,
    [selectedRegisteredDirectory]
  );

  const selectedDirectoryDisplayName = useMemo(() => {
    if (!selectedRegisteredDirectory) return "";
    return String(selectedRegisteredDirectory.displayName || "").trim() || selectedRegisteredDirectory.path;
  }, [selectedRegisteredDirectory]);
  const selectedSessionMarkerColor = useMemo(() => {
    const selectedSessionId = parseOptionalSessionId(selectedLlmSessionId || llmConversationSessionIdRef.current);
    if (!selectedSessionId) return "none" as RegisteredDirectoryEntry["markerColor"];
    return parseDirectoryMarkerColor(runnerSessionValue(sessionMarkerColorsById, llmBackend, selectedSessionId));
  }, [selectedLlmSessionId, sessionMarkerColorsById, llmBackend]);
  const selectedSessionHeaderTitle = useMemo(() => {
    const selectedSessionId = parseOptionalSessionId(selectedLlmSessionId || llmConversationSessionIdRef.current);
    if (!selectedSessionId) return "（ユーザーメッセージなし）";
    const overrideTitle = formatLlmSessionDisplayTitle(runnerSessionValue(sessionTitleOverridesById, llmBackend, selectedSessionId));
    if (overrideTitle) return overrideTitle;

    const selectedDirectoryId = String(selectedRegisteredDirectory?.id || "").trim();
    const directoryEntries = selectedDirectoryId
      ? (directorySessionsById[selectedDirectoryId]?.entries || [])
      : [];
    const fromDirectoryTree = directoryEntries.find((item) => item.sessionId === selectedSessionId);
    const directoryTreeTitle = formatLlmSessionDisplayTitle(fromDirectoryTree?.firstUserMessage);
    if (directoryTreeTitle) return directoryTreeTitle;

    const allMessages = Array.isArray(conversationMessagesRef.current) ? conversationMessagesRef.current : [];
    for (const message of allMessages) {
      if (String(message?.role || "") !== "user") continue;
      const compact = formatLlmSessionDisplayTitle(message?.content);
      if (compact) return compact;
    }
    return "（ユーザーメッセージなし）";
  }, [
    sessionTitleOverridesById,
    directorySessionsById,
    selectedRegisteredDirectory,
    selectedLlmSessionId,
    llmBackend,
    conversationMessages,
  ]);
  const {
    subscribeConversationRuntime,
    getConversationRuntimeRevision,
    getConversationRuntimeSnapshot,
    getConversationRuntimePreview,
    finalizeConversationRuntimeAfterRelayLoss,
    ensureConversationRuntimeRequestForRelay,
    upsertConversationRuntimeSnapshot,
    updateConversationRuntimeRequestStatus,
  } = useConversationRuntimeStoreController();

  const rememberSessionRuntimeStatus = useCallback((
    sessionIdRaw: unknown,
    status: Omit<SessionRuntimeStatus, "updatedAtMs">
  ) => {
    const sessionId = parseOptionalSessionId(sessionIdRaw);
    if (!sessionId) return;
    sessionRuntimeStatusByIdRef.current[sessionId] = {
      ...status,
      updatedAtMs: Date.now(),
    };
  }, []);

  function selectLlmDirectory(nextDirectoryRaw: unknown) {
    const nextDirectory = parseLlmDirectory(nextDirectoryRaw);
    setLlmDirectory(nextDirectory);
  }

  function upsertRegisteredDirectory(pathRaw: unknown) {
    const path = parseLlmDirectory(pathRaw);
    const existing = registeredDirectories.find((item) => item.path === path);
    let matchedId = "";
    if (existing) {
      matchedId = existing.id;
    } else {
      const next: RegisteredDirectoryEntry = {
        id: createRegisteredDirectoryId(path),
        path,
        displayName: deriveDirectoryDisplayName(path),
        markerColor: "gray",
      };
      matchedId = next.id;
      setRegisteredDirectories((prev) => [...prev, next]);
      mutateRunnerClientState({ type: "directory.upsert", directory: next });
    }
    if (matchedId) {
      setExpandedDirectoryIds((prev) => (prev.includes(matchedId) ? prev : [...prev, matchedId]));
    }
    selectLlmDirectory(path);
    return matchedId;
  }

  function renameRegisteredDirectory(directoryId: string, nextDisplayNameRaw: unknown) {
    const nextDisplayName = String(nextDisplayNameRaw || "").trim();
    const directory = registeredDirectories.find((item) => item.id === directoryId);
    if (directory) mutateRunnerClientState({ type: "directory.upsert", directory: {
      ...directory, displayName: nextDisplayName || deriveDirectoryDisplayName(directory.path),
    } });
    setRegisteredDirectories((prev) => prev.map((item) => {
      if (item.id !== directoryId) return item;
      return {
        ...item,
        displayName: nextDisplayName || deriveDirectoryDisplayName(item.path),
      };
    }));
  }

  function setSelectedSessionTitleOverride(nextTitleRaw: unknown) {
    const sessionId = parseOptionalSessionId(selectedLlmSessionIdRef.current || selectedLlmSessionId);
    if (!sessionId) return;
    setSessionTitleOverrideForSession(sessionId, nextTitleRaw);
  }

  function setSessionTitleOverrideForSession(sessionIdRaw: unknown, nextTitleRaw: unknown, backendIdRaw: unknown = llmBackend) {
    const sessionId = parseOptionalSessionId(sessionIdRaw);
    if (!sessionId) return;
    const key = runnerSessionKey(backendIdRaw, sessionId);
    const nextTitle = String(nextTitleRaw || "").replace(/\s+/g, " ").trim();
    mutateRunnerClientState({ type: "session.set", backendId: backendIdRaw, sessionId, title: nextTitle });
    setSessionTitleOverridesById((prev) => {
      if (!nextTitle) {
        return { ...prev, [key]: "" };
      }
      if (prev[key] === nextTitle) return prev;
      return {
        ...prev,
        [key]: nextTitle,
      };
    });
  }

  function setSelectedSessionMarkerColor(nextMarkerColorRaw: unknown) {
    const sessionId = parseOptionalSessionId(selectedLlmSessionIdRef.current || selectedLlmSessionId);
    if (!sessionId) return;
    setSessionMarkerColorForSession(sessionId, nextMarkerColorRaw);
  }

  function setSessionMarkerColorForSession(sessionIdRaw: unknown, nextMarkerColorRaw: unknown, backendIdRaw: unknown = llmBackend) {
    const sessionId = parseOptionalSessionId(sessionIdRaw);
    if (!sessionId) return;
    const key = runnerSessionKey(backendIdRaw, sessionId);
    const nextMarkerColor = parseDirectoryMarkerColor(nextMarkerColorRaw);
    mutateRunnerClientState({ type: "session.set", backendId: backendIdRaw, sessionId, markerColor: nextMarkerColor });
    setSessionMarkerColorsById((prev) => {
      if (nextMarkerColor === "none") {
        return { ...prev, [key]: "none" };
      }
      if (prev[key] === nextMarkerColor) return prev;
      return {
        ...prev,
        [key]: nextMarkerColor,
      };
    });
  }

  const {
    applyDirectoryLastReadAtToDirectoryTrees, applySessionLastReadAtByIdToDirectoryTrees,
    directorySessionSync,
    ensureRegisteredDirectorySessions,
    loadMoreDirectorySessionTree,
    loadSessionChildTreesForSessions,
    watchSessionChildTreesForSessions,
    prepareDirectorySessionTargetChange, reconcileDirectorySessionTree,
    toggleDirectoryExpanded,
    refreshDirectorySessionTree,
    refreshRegisteredDirectorySessions,
  } = useDirectorySessionTreeController({
    directorySessionsById,
    setDirectorySessionsById,
    setExpandedDirectoryIds,
    fetchSessionHistory,
    fetchSessionHistoryBatch,
    runnerWebSocketManager,
    connectionScope: runnerClientStateScopeId,
    fetchSessionChildrenHistory,
    emptyDirectorySessionTreeState: EMPTY_DIRECTORY_SESSION_TREE_STATE,
    directorySessionPageSize: DIRECTORY_SESSION_PAGE_SIZE,
    directorySessionPrefetchTtlMs: DIRECTORY_SESSION_PREFETCH_TTL_MS,
    directorySessionPrefetchConcurrency: DIRECTORY_SESSION_PREFETCH_CONCURRENCY,
    registeredDirectories,
    bootstrapReady: settingsLoaded,
  });
  useDirectorySessionSyncRecoveryController({
    runnerWebSocketManager,
    directorySessionSync,
    ensureRegisteredDirectorySessions,
    logSessionDiag,
  });

  function removeRegisteredDirectory(directoryId: string) {
    const target = registeredDirectories.find((item) => item.id === directoryId);
    if (!target) return;
    const nextRegisteredDirectories = registeredDirectories.filter((item) => item.id !== directoryId);
    prepareDirectorySessionTargetChange({
      nextRegisteredDirectories,
      transitions: [{ kind: "remove", directoryId, fromPath: target.path }],
    });
    setRegisteredDirectories(nextRegisteredDirectories);
    mutateRunnerClientState({ type: "directory.remove", id: directoryId });
    setExpandedDirectoryIds((prev) => prev.filter((id) => id !== directoryId));
    if (normalizedLlmDirectoryForRequest() === target.path) {
      clearSelectedLlmSession();
      selectLlmDirectory(nextRegisteredDirectories[0]?.path || DEFAULT_LLM_DIRECTORY);
    }
  }
  const registeredDirectoryPaths = useMemo(
    () => registeredDirectories.map((directory) => directory.path),
    [registeredDirectories]
  );
  const sessionNotificationLifecycle = useSessionNotificationLifecycleController({
    getPopupSessionTarget: () => ({
      backendId: String(panelRuntimeEntriesByIdRef.current[drawerSessionPopupPanelId]?.snapshot?.backendId || "codex").trim() || "codex",
      sessionId: parseOptionalSessionId(panelRuntimeEntriesByIdRef.current[drawerSessionPopupPanelId]?.snapshot?.selectedSessionId),
      directory: String(panelRuntimeEntriesByIdRef.current[drawerSessionPopupPanelId]?.snapshot?.selectedDirectoryPath || "").trim(),
      isHydrating: panelRuntimeEntriesByIdRef.current[drawerSessionPopupPanelId]?.snapshot?.isHydrating === true,
    }),
    getRunnerHttpAuth,
    normalizedLlmDirectoryForRequest,
    registeredDirectoryPaths,
    runnerWebSocketManager,
    playUiSfx,
  });
  const {
    markSessionReadAsync,
    markSessionUnread,
    markSessionRead,
    markDirectorySessionsRead,
    directoryReadProgressByPath,
  } = useSessionMarkReadController({
    markRunnerDirectoryRead, markRunnerSessionRead,
    normalizedLlmDirectoryForRequest,
    applyDirectoryLastReadAtToDirectoryTrees, applySessionLastReadAtByIdToDirectoryTrees,
    reconcileDirectorySessionTree,
    onDirectoryReadStateCommitted: sessionNotificationLifecycle.handleDirectoryReadStateCommitted,
    onSessionReadStateCommitted: sessionNotificationLifecycle.handleSessionReadStateCommitted,
    showChatBottomToast,
    logSessionDiag,
  });
  sessionNotificationLifecycle.markSessionReadAsyncRef.current = markSessionReadAsync;
  settingsLoadedSessionRecoveryRef.current = () => {
    void refreshRegisteredDirectorySessions("auth_recovery");
  };
  const refreshDirectorySessionsAfterCompletion = useCallback((directoryRaw: unknown) => {
    const directoryPath = parseLlmDirectory(directoryRaw);
    if (!directoryPath) return;
    const target = registeredDirectories.find((directory) => (
      parseLlmDirectory(directory.path) === directoryPath
    ));
    if (!target) {
      logSessionDiag("session_completion_refresh_skipped_unregistered", {
        directory: directoryPath,
      }, { throttleMs: 0 });
      return;
    }
    logSessionDiag("session_completion_refresh_directory", {
      directoryId: target.id,
      directory: target.path,
    }, { throttleMs: 0 });
    void refreshDirectorySessionTree(target, "session_completed");
  }, [
    logSessionDiag,
    refreshDirectorySessionTree,
    registeredDirectories,
  ]);

  const {
    queueSendReplyAfterSessionRestore,
    clearQueuedSendAfterSessionRestore,
    flushQueuedSendAfterSessionRestore,
  } = useSessionSwitchQueuedSendController({
    llmSessionRestoreInFlightRef,
    llmSessionRestoreLoadingRef,
    llmSessionRestoreRequestSeqRef,
    sessionSwitchQueuedSendRef,
    transcript,
    setTranscript,
    setReplyDebug,
    showChatBottomToast,
    shouldProjectQueuedSendDebug: () => false,
    sendReplyRequest,
  });
  const {
    beginSessionRestore,
    rollbackSessionRestoreOnError,
    finalizeSessionRestore,
  } = useSessionRestoreTransitionController({
    selectedLlmSessionId,
    llmConversationSessionIdRef,
    selectedLlmSessionIdRef,
    llmSessionRestoreInFlightRef,
    llmSessionRestoreLoadingRef,
    llmSessionRestoreRequestSeqRef,
    sessionSwitchQueuedSendRef,
    setSelectedLlmSessionId,
    setLlmSessionRestoreLoadingWithRef,
    setLlmSessionRestoreTargetId,
    setLlmSessionRestoreError,
    setError,
    clearQueuedSendAfterSessionRestore,
    flushQueuedSendAfterSessionRestore,
    logSessionDiag,
  });
  const {
    clearWaitingApprovalResumeAttachTimer,
    finishWaitingApprovalResumeAttempt,
  } = useWaitingApprovalResumeController({
    waitingApprovalResumeAttachTimerRef,
    waitingApprovalResumePendingSessionIdRef,
    waitingApprovalResumeCooldownUntilMsRef,
    waitingApprovalResumeRetryCooldownMs: WAITING_APPROVAL_RESUME_RETRY_COOLDOWN_MS,
    parseOptionalSessionId,
    setWaitingApprovalResumeLoading,
    logSessionDiag,
  });

  async function selectSpecificLlmSession(nextSessionIdRaw: unknown, opts?: SelectSpecificLlmSessionOptions) {
    const nextSessionId = parseOptionalSessionId(nextSessionIdRaw);
    if (!nextSessionId) return false;
    // セッションのidentityは{backendId, sessionId}。呼び出し元がbackendIdを持たない
    // 経路(起動復元・resume sync・リロード)は、ドロワーのキャッシュ済みentryから
    // identityを解決する。グローバルllmBackendは最後のフォールバック。
    const backendId = String(
      opts?.backendId ||
      resolveSessionHistoryContext(nextSessionId)?.backendId ||
      llmBackend ||
      "codex"
    ).trim() || "codex";
    const {
      source,
      directory,
    } = {
      source: String(opts?.source || "unknown"),
      directory: parseLlmDirectory(opts?.directory || normalizedLlmDirectoryForRequest()),
    };
    logSessionDiag("session_restore_select_requested", {
      source,
      directory,
      targetSessionId: nextSessionId,
      currentSessionId: parseOptionalSessionId(llmConversationSessionIdRef.current),
      selectedSessionId: parseOptionalSessionId(selectedLlmSessionIdRef.current || selectedLlmSessionId),
      inFlight: llmSessionRestoreInFlightRef.current,
      loading: llmSessionRestoreLoadingRef.current,
      restoreRequestSeq: llmSessionRestoreRequestSeqRef.current,
    }, {
      throttleMs: 0,
    });
    const restoreBegin = beginSessionRestore(nextSessionId, {
      source,
      directory,
      // 復帰時の同一セッション再同期は表示中の会話を差し替えるだけなので、
      // 「セッションを復元中...」オーバーレイを出さない(WS再接続毎の点滅防止)。
      silent: opts?.preserveLiveObserver === true,
    });
    if (!restoreBegin) return false;
    const {
      restoreRequestSeq,
      prevSessionId,
      prevSelectedSessionId,
      prevEffectiveSessionId,
      isLatestRestoreRequest,
    } = restoreBegin;
    let restoreSucceeded = false;
    let switchedSessionId = "";
    const restoreStartedAt = Date.now();
    const perf = createSessionRestorePerfContext();
    logSessionRestoreStart({
      logSessionDiag,
      restoreRequestSeq,
      source: String(opts?.source || "unknown"),
      directory,
      fromSessionId: prevEffectiveSessionId || undefined,
      targetSessionId: nextSessionId,
      restoreStartedAt,
      perf,
    });
    setReplyDebug((prev) => (
      prev ? `${prev} | session_switch_begin seq=${restoreRequestSeq} session=${nextSessionId}` : `session_switch_begin seq=${restoreRequestSeq} session=${nextSessionId}`
    ));
    try {
      // 復帰時の同一セッション再同期(preserveLiveObserver)では、ライブrelay observerを
      // 温存する(WS ready時のseq resumeを壊さない)。切替時は従来どおり全quiesce。
      await quiesceForSessionSwitch("select_specific_session", {
        preserveRelayObserver: opts?.preserveLiveObserver === true,
      });
      if (!isLatestRestoreRequest()) return false;
      markSessionRestoreThreadReadStarted(perf);
      const restored = await fetchRunnerSessionMessagesCached(nextSessionId, directory, { backendId });
      const restoredDirectory = parseLlmDirectory(restored.cwd || directory);
      logSessionRestoreThreadReadDone({
        logSessionDiag,
        perf,
        restoreStartedAt,
        targetSessionId: nextSessionId,
      });
      if (!isLatestRestoreRequest()) return false;
      registerSessionHistoryPage(restored.threadId || nextSessionId, restored);
      const {
        nextBackendId,
        restoredMessages,
        nextConversation,
        nextHistory,
        effectiveContextUsedPct,
        nextModelRef,
        nextReasoningEffort,
        modelChanged,
        thinkChanged,
        sessionSwitchToastText,
      } = buildRestoredSessionState({
        restored: { ...restored, backendId: restored.backendId || backendId },
        buildConversationMessage,
        modelOptions,
        modelRef,
        reasoningEffort,
        prevEffectiveSessionId,
        nextSessionId,
      });
      const localConversationBeforeRestore = conversationMessagesRef.current;
      const shouldPreserveLocalCompactMessages = parseOptionalSessionId(prevEffectiveSessionId) === nextSessionId;
      const nextConversationForApply = shouldPreserveLocalCompactMessages
        ? mergeLocalCompactSlashMessages(nextConversation, localConversationBeforeRestore)
        : nextConversation;
      const nextConversationForRuntime = projectRestoredRuntimeStatusToConversation({
        conversation: nextConversationForApply,
        restored,
        fallbackMessageId: `active-${nextSessionId}-restored-live-assistant`,
        buildConversationMessage,
      });
      if (nextConversationForApply.length !== nextConversation.length) {
        logSessionDiag("session_restore_preserved_local_compact_messages", {
          source,
          targetSessionId: nextSessionId,
          restoredMessageCount: nextConversation.length,
          preservedMessageCount: nextConversationForApply.length - nextConversation.length,
        }, { throttleMs: 0 });
      }
      logSessionRestoreMessagesHydrated({
        logSessionDiag,
        perf,
        restoreStartedAt,
        targetSessionId: nextSessionId,
        restoredMessageCount: restoredMessages.length,
      });
      if (!isLatestRestoreRequest()) return false;
      if (modelChanged) {
        setModelRef(nextModelRef);
      }
      if (nextBackendId !== llmBackend) {
        setLlmBackend(nextBackendId);
      }
      if (thinkChanged) {
        setReasoningEffort(nextReasoningEffort);
      }
      applySessionRestoreConversationState({
        nextConversation: nextConversationForRuntime,
        nextHistory,
        effectiveContextUsedPct,
        setConversationMessagesWithLimit,
        setHistory,
        setAcpContextUsedPct,
        chatNearBottomRef,
      });
      logSessionRestoreStateApplyQueued({
        logSessionDiag,
        perf,
        restoreStartedAt,
        targetSessionId: nextSessionId,
      });
      scheduleSessionRestoreUiSettle({
        isLatestRestoreRequest,
        sessionSwitchToastText,
        chatSessionSwitchToastDelayMs: CHAT_SESSION_SWITCH_TOAST_DELAY_MS,
        showChatBottomToast,
      });
      const {
        resolvedSessionId,
        hasPendingAssistant,
        hasRunningTurn,
        codexRelayAttached,
        restoredInFlight,
      } = applyRestoredSessionRuntimeFromMessages({
        restored,
        restoredMessages,
        nextConversation: nextConversationForRuntime,
        nextSessionId,
        directory: restoredDirectory,
        effectiveContextUsedPct,
        restoreReplyRequestForThread,
        setReply,
        panelId: "",
        preserveOtherThreadObserver: opts?.preserveLiveObserver === true,
      });
      setSelectedThreadStatusType(deriveRestoredSessionThreadStatusType(restored));
      applyLateActiveSessionLiveState({
        restored,
        restoredMessages,
        nextSessionId,
        directory: restoredDirectory,
        effectiveContextUsedPct,
        restoreReplyRequestForThread,
        setReply,
        requestStartedAtMsAtRestoreApply: Number(
          getConversationRuntimeSnapshot(nextSessionId)?.request?.startedAtMs
        ) || null,
        executionGenerationAtRestoreApply: Number(
          getConversationRuntimeSnapshot(nextSessionId)?.executionGeneration
        ) || 0,
        isCurrent: isLatestRestoreRequest,
      });
      adoptRestoredSessionDirectory({
        directory: restoredDirectory,
        resolvedSessionId,
        nextSessionId,
        llmSessionDirectoryRef,
        setReplyDebug,
        rememberKnownCodexThreadId,
      });
      if (normalizedLlmDirectoryForRequest() !== restoredDirectory) {
        setLlmDirectory(restoredDirectory);
      }
      restoreSucceeded = true;
      setSelectedLlmSessionMaterialized(true);
      switchedSessionId = resolvedSessionId;
      logSessionRestoreDone({
        logSessionDiag,
        restoreRequestSeq,
        source: String(opts?.source || "unknown"),
        directory,
        targetSessionId: nextSessionId,
        restoreStartedAt,
        resolvedSessionId,
        restoredMessageCount: restoredMessages.length,
        hasRunningTurn,
        hasPendingAssistant,
        codexRelayAttached,
        restoredInFlight,
        perf,
      });
      return true;
    } catch (err) {
      if (!isLatestRestoreRequest()) return false;
      rollbackSessionRestoreOnError(prevSessionId, prevSelectedSessionId);
      const message = err instanceof Error ? err.message : String(err);
      setLlmSessionRestoreError(message);
      setError(message);
      logSessionRestoreError({
        logSessionDiag,
        restoreRequestSeq,
        source: String(opts?.source || "unknown"),
        directory,
        targetSessionId: nextSessionId,
        restoreStartedAt,
        message,
        perf,
      });
      return false;
    } finally {
      finalizeSessionRestore({
        isLatestRestoreRequest,
        restoreSucceeded,
        restoreRequestSeq,
        switchedSessionId,
        nextSessionId,
      });
    }
  }

  const reloadActiveSession = useCallback((source: "board" | "drawer" | "session_modal" = "board") => {
    const sessionId = parseOptionalSessionId(selectedLlmSessionIdRef.current || selectedLlmSessionId);
    if (!sessionId) return;
    const directory = normalizedLlmDirectoryForRequest();
    logSessionDiag("session_reload_requested", {
      source,
      sessionId,
      directory,
    }, {
      throttleMs: 0,
      throttleKey: `session_reload_requested:${source}:${sessionId}`,
    });
    void selectSpecificLlmSession(sessionId, {
      source: "all",
      directory,
    });
  }, [normalizedLlmDirectoryForRequest, selectedLlmSessionId, selectSpecificLlmSession]);
  const markSessionReadFromContext = useCallback((
    sessionIdRaw: string,
    source: LlmSessionSource,
    directoryRaw: string,
    backendId: string
  ) => {
    const sessionId = parseOptionalSessionId(sessionIdRaw);
    if (!sessionId) return;
    const directory = parseLlmDirectory(directoryRaw || normalizedLlmDirectoryForRequest());
    markSessionReadAsync({
      backendId,
      sessionId,
      source: source || "all",
      directory,
      perfTraceId: "mini_board_popup",
      readTrigger: source === "notification" ? "notification_open" : "drawer_open",
      restoreRequestSeq: Date.now(),
    });
  }, [
    markSessionReadAsync,
    normalizedLlmDirectoryForRequest,
  ]);
  const markSelectedSessionUnreadFromContext = useCallback(() => {
    const sessionId = parseOptionalSessionId(selectedLlmSessionIdRef.current || selectedLlmSessionId);
    if (!sessionId) {
      showChatBottomToast("assistant", "セッションIDが見つかりません。");
      return;
    }
    void markSessionUnread({
      backendId: llmBackend,
      sessionId,
      source: "all",
      directory: normalizedLlmDirectoryForRequest(),
    });
  }, [
    markSessionUnread,
    llmBackend,
    normalizedLlmDirectoryForRequest,
    selectedLlmSessionId,
    selectedLlmSessionMaterialized,
    showChatBottomToast,
  ]);

  const { refreshGitChangedFiles } = useGitChangedFilesController({
    auxServerBaseUrl,
    runnerToken,
    getRunnerHttpAuth,
    gitChangedFilesByDirectoryRef,
    gitChangedFilesRefreshInFlightRef,
    directoryIdentityGenerationRef,
    setGitChangedFilesByDirectory,
    logSessionDiag,
  });
  const {
    fetchRunnerCodexCliStatusForSlash,
    applyCodexCliStatusSnapshot,
    refreshCodexCliStatusForWidget,
    refreshCodexAuthProfiles,
    switchCodexAuthProfile,
    startCodexAuthRegistration, completeCodexAuthRegistration, getCodexAuthRegistration, cancelCodexAuthRegistration,
    reauthCodexAuthProfile, deleteCodexAuthProfile,
  } = useCodexStatusAuthController({
    runnerWebSocketManager,
    appStateRef,
    auxServerBaseUrl,
    runnerToken,
    codexCliStatusMinRefreshGapMs: CODEX_CLI_STATUS_MIN_REFRESH_GAP_MS,
    codexCliStatusLastFetchedAtMsRef,
    codexCliStatusLastAttemptAtMsRef,
    codexCliStatusRefreshInFlightRef,
    codexAuthProfilesRefreshInFlightRef,
    setCodexCliStatusSnapshot,
    setCodexCliStatusFetchedAtMs,
    setCodexCliStatusLoading,
    setCodexAuthProfilesSnapshot,
    setCodexAuthProfilesLoading,
    setCodexAuthSwitching,
    setCodexAuthSwitchError,
  });
  const { closeCodexRelayObserver, clearCodexRelayObserverForMiss, interruptCodexRelayObserver } =
    useCodexRelayObserverLifecycleController({
    codexRelayObserverRef,
    codexRelayObserverReplyByThreadRef,
    codexRelayObserverStartedAtMsByThreadRef,
    finishWaitingApprovalResumeAttempt,
    setWaitingApprovalResumeStatusText,
    logSessionDiag,
  });
  const {
    upsertStreamSegment,
    appendLlmDelta,
    applyAssistantReply,
  } = useLlmTraceStateController({
    setStreamSegments,
    setStreamLlmDeltas,
    stripYouTubeTags,
  });
  const {
    setTtsSoundWithRef,
    setTtsPlaybackMessageIdWithRef,
    clearTtsPlaybackWatchdogTimer,
    setTtsPlaybackWanted,
    syncTtsPlaybackWantedFromPipeline,
  } = useTtsPlaybackWatchdogController({
    enableTtsPlaybackWatchdog: ENABLE_TTS_PLAYBACK_WATCHDOG,
    ttsLoading,
    ttsPlaybackWatchdogStatusTimeoutMs: TTS_PLAYBACK_WATCHDOG_STATUS_TIMEOUT_MS,
    ttsPlaybackStatusLogThrottleMs: TTS_PLAYBACK_STATUS_LOG_THROTTLE_MS,
    ttsPlaybackStallMs: TTS_PLAYBACK_STALL_MS,
    ttsPlaybackRecoverCooldownMs: TTS_PLAYBACK_RECOVER_COOLDOWN_MS,
    ttsPlaybackWatchdogErrorLogThrottleMs: TTS_PLAYBACK_WATCHDOG_ERROR_LOG_THROTTLE_MS,
    ttsPlaybackFinishEpsilonMs: TTS_PLAYBACK_FINISH_EPSILON_MS,
    ttsPlaybackForceStopStallMs: TTS_PLAYBACK_FORCE_STOP_STALL_MS,
    ttsPlaybackWatchdogIntervalMs: TTS_PLAYBACK_WATCHDOG_INTERVAL_MS,
    ttsPlayingRef,
    ttsSoundRef,
    ttsPlaybackWantedRef,
    ttsPlaybackRunIdRef,
    ttsPlaybackTransitionInFlightRef,
    ttsPlaybackWatchdogTimerRef,
    ttsPlaybackWatchdogInFlightRef,
    ttsPlaybackLastPlayingAtRef,
    ttsPlaybackStatusLogAtRef,
    ttsPlaybackRecoverAtRef,
    ttsPlaybackUnexpectedStopLogAtRef,
    ttsPlaybackWatchdogErrorLogAtRef,
    ttsStopInFlightRef,
    ttsPlaybackMessageIdRef,
    streamSocketRef,
    streamTtsControlRef,
    streamAudioQueueRef,
    streamAudioQueueProcessingRef,
    streamTtsSuppressedRef,
    setTtsSound,
    setTtsPlaybackMessageId,
    setTtsUiStatus,
    onTtsPlaybackMessageIdChanged: (messageId) => {
      projectTtsPlaybackMessageIdToPanelsRef.current(messageId);
    },
    setTtsPlayingWithReasonRef: setTtsPlayingWithReasonDelegateRef,
    markTtsChunkPlaybackFinishedRef: markTtsChunkPlaybackFinishedDelegateRef,
    markTtsPlaybackStoppedRef: markTtsPlaybackStoppedDelegateRef,
    logAuto,
  });
  const {
    setTtsPlayingWithReason,
    markTtsChunkPlaybackFinished,
    markTtsPlaybackStopped,
    clearStreamAudioQueue,
    waitForPlaybackToFinish,
  } = useTtsPlaybackStateController({
    nearUnlimitedTimeoutMs: NEAR_UNLIMITED_TIMEOUT_MS,
    autoBargeInTtsGapGraceMs: AUTO_BARGE_IN_TTS_GAP_GRACE_MS,
    lastTtsStoppedAtRef,
    lastTtsStopRequestedAtRef,
    playbackBargeGraceUntilRef,
    replyLoadingRef,
    streamSocketRef,
    streamTtsControlRef,
    streamAudioQueueRef,
    streamAudioQueueProcessingRef,
    streamCurrentChunkStartedAtRef,
    streamCurrentChunkEstimatedDurationMsRef,
    streamAudioQueueGenerationRef,
    streamAudioEnqueueChainRef,
    clearPreloadedStreamAudioRef,
    ttsPlayingRef,
    ttsPlaybackWantedRef,
    ttsPlaybackRunIdRef,
    ttsPlaybackProgressUiAtRef,
    ttsSoundRef,
    setTtsPlaying,
    setTtsUiStatus,
    setStreamAudioQueueSize,
    setTtsPlaybackWanted,
    setTtsPlaybackMessageIdWithRef,
    clearTtsPlaybackWatchdogTimer,
    logAuto,
    elapsedSinceMs,
  });
  setTtsPlayingWithReasonDelegateRef.current = setTtsPlayingWithReason;
  markTtsChunkPlaybackFinishedDelegateRef.current = markTtsChunkPlaybackFinished;
  markTtsPlaybackStoppedDelegateRef.current = markTtsPlaybackStopped;
  const prepareTtsPlaybackSession = usePrepareTtsPlaybackSessionController({
    voiceInputDuringTtsAllowed,
    isVoiceInputArmed,
    isVoiceInputCapturing,
    abortCapturingVoiceInput,
    setAudioModeForPlayback,
  });
  const shouldProjectTtsDebugToActiveSession = useCallback(() => false, []);
  const attachTtsSoundStatusHandler = useAttachTtsSoundStatusHandlerController({
    ttsPlaybackStatusLogThrottleMs: TTS_PLAYBACK_STATUS_LOG_THROTTLE_MS,
    ttsPlaybackRunIdRef,
    ttsPlaybackWantedRef,
    ttsPlaybackUnexpectedStopLogAtRef,
    ttsPlaybackStatusLogAtRef,
    ttsPlaybackProgressUiAtRef,
    ttsPlaybackLastPlayingAtRef,
    streamAudioQueueRef,
    streamAudioQueueProcessingRef,
    streamSocketRef,
    streamTtsControlRef,
    streamTtsSuppressedRef,
    trimForInline,
    logAuto,
    setTtsDebugStats,
    setReplyDebug,
    shouldProjectTtsDebugToActiveSession,
    setError,
    markTtsPlaybackStopped,
    markTtsChunkPlaybackFinished,
    syncTtsPlaybackWantedFromPipeline,
    setTtsSoundWithRef,
  });
  const {
    clearPreloadedStreamAudio,
    playPreparedStreamAudioAndWait,
    preloadStreamAudio,
  } = usePlayPreparedStreamAudioController({
    fixedMediaVolume: FIXED_MEDIA_VOLUME,
    ttsEffect: visualTheme.ttsEffect,
    ttsProcessingAbortControllersRef,
    ttsStopInFlightRef,
    ttsPlaybackRunIdRef,
    ttsPlaybackProgressUiAtRef,
    ttsPlaybackTransitionInFlightRef,
    ttsPlaybackLastPlayingAtRef,
    streamAudioQueueRef,
    setTtsPlaybackWanted,
    setTtsPlayingWithReason,
    setTtsUiStatus,
    setTtsUri,
    setTtsSoundWithRef,
    attachTtsSoundStatusHandler,
    waitForPlaybackToFinish,
    markTtsPlaybackStopped,
    logAuto,
  });
  clearPreloadedStreamAudioRef.current = clearPreloadedStreamAudio;
  const playTtsAudio = usePlayTtsAudioController({
    fixedMediaVolume: FIXED_MEDIA_VOLUME,
    ttsEffect: visualTheme.ttsEffect,
    ttsProcessingAbortControllersRef,
    ttsStopInFlightRef,
    ttsPlaybackRunIdRef,
    ttsPlaybackProgressUiAtRef,
    ttsPlaybackTransitionInFlightRef,
    ttsPlaybackLastPlayingAtRef,
    ttsSoundRef,
    setTtsPlaybackWanted,
    setTtsPlayingWithReason,
    setTtsUiStatus,
    setTtsDebugStats,
    setTtsUri,
    setTtsSoundWithRef,
    prepareTtsPlaybackSession,
    attachTtsSoundStatusHandler,
    markTtsPlaybackStopped,
    logAuto,
  });
  const synthesizeSpeech = useSynthesizeSpeechController({
    reply,
    runnerUrl,
    runnerToken,
    ttsProvider,
    selectedVoiceId,
    ttsSpeed,
    lightweightTtsOnCellular,
    ttsLoading,
    ttsSynthesisRequestIdRef,
    baseUrl,
    setTtsPlaybackMessageIdWithRef,
    setTtsPlaybackProjectionTarget: (target) => {
      ttsPlaybackProjectionTargetRef.current = target;
    },
    setTtsLoading,
    setTtsUiStatus,
    setError,
    setTtsDebugStats,
    setReplyDebug,
    reportError,
    playTtsAudio,
    logAuto,
  });
  const processStreamAudioQueue = useProcessStreamAudioQueueController({
    streamAudioQueueProcessingRef,
    streamAudioQueueGenerationRef,
    streamAudioQueueRef,
    streamCurrentChunkStartedAtRef,
    streamCurrentChunkEstimatedDurationMsRef,
    streamSocketRef,
    streamTtsControlRef,
    ttsPlayingRef,
    ttsPlaybackMessageIdRef,
    setTtsQueueProcessing,
    syncTtsPlaybackWantedFromPipeline,
    prepareTtsPlaybackSession,
    setStreamAudioQueueSize,
    setTtsPlaybackMessageIdWithRef,
    upsertStreamSegment,
    setTtsUiStatus,
    playPreparedStreamAudioAndWait,
    setReplyDebug,
    shouldProjectTtsDebugToActiveSession,
    reportError,
    markTtsPlaybackStopped,
    clearStreamAudioQueue,
    logAuto,
  });
  const enqueueStreamAudio = useEnqueueStreamAudioController({
    streamAudioQueueGenerationRef,
    streamAudioEnqueueChainRef,
    streamTtsSuppressedRef,
    streamAudioQueueRef,
    streamAudioQueueProcessingRef,
    streamSocketRef,
    streamTtsControlRef,
    setTtsPlaybackWanted,
    setStreamAudioQueueSize,
    preloadStreamAudio,
    processStreamAudioQueue,
    setReplyDebug,
    shouldProjectTtsDebugToActiveSession,
    logAuto,
  });
  const synthesizeSpeechStreamFromController = useSynthesizeSpeechStreamController({
    reply,
    runnerToken,
    ttsProvider,
    selectedVoiceId,
    ttsSpeed,
    lightweightTtsOnCellular,
    ttsWaveformPoints: TTS_WAVEFORM_POINTS,
    runnerWebSocketManager,
    streamTtsControlRef,
    streamSocketRef,
    streamTtsSuppressedRef,
    streamAudioWaveformBarsRef,
    ttsPlayingRef,
    streamAudioQueueRef,
    ttsPlaybackMessageIdRef,
    baseUrl,
    ttsStreamWsUrl,
    clearStreamAudioQueue,
    stopTtsPlayback,
    upsertStreamSegment,
    enqueueStreamAudio,
    patchConversationMessageById: (messageId, patch) => {
      patchConversationMessageById(messageId, patch);
      projectTtsWaveformToPanelsRef.current(messageId, patch.ttsWaveform);
    },
    reportError,
    setError,
    setReplyDebug,
    setTtsLoading,
    setTtsUiStatus,
    setTtsPlaybackWanted,
    patchTtsDebugStats,
    setStreamWaveformPreview,
    clearStreamLlmProgress: () => setStreamLlmProgress([]),
    resetStreamSegmentsForNewStream: (keepMessageId) => setStreamSegments((prev) => (
      keepMessageId ? prev.filter((s) => s.messageId === keepMessageId) : []
    )),
    setStreamMode,
    setTtsPlaybackMessageIdWithRef,
    setTtsPlaybackProjectionTarget: (target) => {
      ttsPlaybackProjectionTargetRef.current = target;
    },
    setTtsDebugStats,
    syncTtsPlaybackWantedFromPipeline,
    logAuto,
  });
  synthesizeSpeechStreamDelegateRef.current = synthesizeSpeechStreamFromController;
  const resolveSessionHistoryContext = useCallback((sessionId: unknown, backendId?: unknown) => (
    resolveSessionHistoryContextValue({
      backendId,
      sessionId,
      registeredDirectories,
      directorySessionsById,
      sessionTitleOverridesById,
    })
  ), [
    directorySessionsById,
    registeredDirectories,
    sessionTitleOverridesById,
  ]);
  resolveSessionHistoryContextRef.current = resolveSessionHistoryContext;
  const {
    handleApprovalRequest,
    clearToolAutoApprovals,
    clearToolAutoApprovalsForSession,
    clearPendingApprovals,
    clearPendingApprovalsForSession,
    clearResolvedApproval,
    approvalDialog,
    respondToApprovalDialog,
  } = useApprovalRequestController({
    setReplyDebug,
    updateLlmStatus,
    appendAssistantEventMessage: (line, request) => {
      appendAssistantEventMessageForApprovalRef.current(line, request);
    },
    setLlmLastToolCall,
    playUiSfx,
    toolAutoApprovalMapRef,
    setToolAutoApprovalMap,
    speakApprovalReason: (reason) => synthesizeSpeech(reason),
    shouldUpdateLlmStatusForApproval: (request) => {
      if (normalizeRuntimePanelId(request.sessionInfo?.panelId)) return false;
      const requestSessionId = parseOptionalSessionId(request.sessionInfo?.sessionId || request.threadId);
      if (!requestSessionId) return true;
      const visibleSessionId = parseOptionalSessionId(
        selectedLlmSessionIdRef.current || selectedLlmSessionId || llmConversationSessionIdRef.current
      );
      if (!visibleSessionId) return true;
      return requestSessionId === visibleSessionId;
    },
  });
  useVoiceApprovals(handleApprovalRequest, clearResolvedApproval, runnerWebSocketManager);
  const getActiveConversationMessagesForCodex = useCallback(() => (
    conversationMessagesRef.current.map((message) => ({
      ...message,
      youtubeVideoIds: Array.isArray(message.youtubeVideoIds) ? [...message.youtubeVideoIds] : undefined,
      ttsWaveform: Array.isArray(message.ttsWaveform) ? [...message.ttsWaveform] : undefined,
      sttMeta: message.sttMeta ? { ...message.sttMeta } : undefined,
    }))
  ), []);
  const setActiveConversationMessagesForCodex = useCallback((
    messages: ConversationMessage[],
    options?: RuntimeConversationWriteOptions
  ) => {
    setConversationMessagesWithLimit(messages);
    if (typeof options?.isResponding === "boolean") {
      setReplyLoadingWithRef(options.isResponding);
    }
    if (options?.selectedThreadStatusType) {
      setSelectedThreadStatusType(options.selectedThreadStatusType);
    }
    const sessionId = parseOptionalSessionId(options?.sessionId || selectedLlmSessionIdRef.current || selectedLlmSessionId);
    if (sessionId) {
      upsertConversationRuntimeSnapshot({
        sessionId,
        conversationMessages: messages,
        isResponding: Boolean(options?.isResponding),
        selectedThreadStatusType: String(options?.selectedThreadStatusType || "unknown").trim() || "unknown",
        clearRespondingRequestStartedAtMs: options?.clearRespondingRequestStartedAtMs,
      });
    }
  }, [
    selectedLlmSessionId,
    setConversationMessagesWithLimit,
    setReplyLoadingWithRef,
    upsertConversationRuntimeSnapshot,
  ]);
  const getSessionConversationMessagesForCodex = useCallback((sessionId: string) => (
    getSessionConversationMessagesForCodexRef.current(sessionId)
  ), []);
  const setSessionConversationMessagesForCodex = useCallback((
    sessionId: string,
    messages: ConversationMessage[],
    options?: RuntimeConversationWriteOptions
  ) => {
    setSessionConversationMessagesForCodexRef.current(sessionId, messages, options);
  }, []);
  const handleRelayAssistantTurnCompleted = useCallback(async (params: {
    threadId: string;
    panelId?: string;
    messageId: string;
    text: string;
    directory: string;
    reason: string;
  }) => {
    const sessionId = parseOptionalSessionId(params.threadId);
    const text = stripYouTubeTags(String(params.text || ""));
    if (!sessionId || !text.trim()) return;
    const youtubeIds = extractYouTubeVideoIds(params.text);
    void fetchYouTubeVideoMetadata(youtubeIds);
    const target = {
      panelId: params.panelId,
      sessionId,
      messageId: params.messageId,
    };
    const visibleSessionId = parseOptionalSessionId(
      selectedLlmSessionIdRef.current || selectedLlmSessionId || llmConversationSessionIdRef.current
    );
    const completedActiveSession = !params.panelId && (!visibleSessionId || visibleSessionId === sessionId);
    if (completedActiveSession) {
      setReply(text);
      finishLlmRequest("completed", "turn completed");
    }
    sessionNotificationLifecycle.handleForegroundSessionCompletion({
      sessionId,
      backendId: "codex",
      directory: params.directory,
    });
    void refreshGitChangedFiles(params.directory, { force: true });
    refreshDirectorySessionsAfterCompletion(params.directory);
    const speechAllowed = autoSpeakAfterReply && !!text.trim() && isChatOpenForAutoSpeech(target);
    if (speechAllowed) {
      await synthesizeSpeechStream(text, target);
    }
    logSessionDiag("relay_assistant_turn_completed_played", {
      sessionId,
      panelId: params.panelId || "",
      reason: params.reason,
      textChars: text.length,
      autoSpeakAfterReply,
      speechAllowed,
      completedActiveSession,
    }, { throttleMs: 0 });
  }, [
    autoSpeakAfterReply,
    extractYouTubeVideoIds,
    fetchYouTubeVideoMetadata,
    finishLlmRequest,
    isChatOpenForAutoSpeech,
    logSessionDiag,
    sessionNotificationLifecycle.handleForegroundSessionCompletion,
    refreshDirectorySessionsAfterCompletion,
    refreshGitChangedFiles,
    selectedLlmSessionId,
    stripYouTubeTags,
    synthesizeSpeechStream,
  ]);
  const rememberRuntimeApprovalRequest = useCallback((request: ApprovalRequest) => {
    const sessionId = parseOptionalSessionId(request.sessionInfo?.sessionId || request.threadId);
    if (!sessionId) return;
    const approvalId = String(request.requestId || request.approvalKey || "").trim();
    if (!approvalId) return;
    const previous = getConversationRuntimeSnapshot(sessionId);
    const previousEvents = previous?.events || [];
    const existingEvent = previousEvents.find((event) => (
      event.kind === "approval_request" &&
      event.approvalId === approvalId &&
      event.state === "pending"
    ));
    const commandLabel = buildApprovalCommandLabel(request.command, request.args);
    const text = String(request.reason || request.message || commandLabel || "承認が必要です").trim();
    const nextEvents = existingEvent
      ? previousEvents
      : [
        ...previousEvents,
        {
          kind: "approval_request" as const,
          sessionId,
          seq: previousEvents.length + 1,
          text,
          approvalId,
          state: "pending" as const,
          request,
          atMs: Date.now(),
        },
      ];
    upsertConversationRuntimeSnapshot({
      sessionId,
      events: nextEvents,
      pendingApproval: request,
      isResponding: true,
      selectedThreadStatusType: "waiting_approval",
    });
    rememberSessionRuntimeStatus(sessionId, {
      hasRunningTurn: true,
      hasPendingAssistant: true,
      restoredInFlight: false,
      waitingApproval: true,
    });
    logSessionDiag("session_runtime_approval_requested", {
      sessionId,
      approvalId,
      command: String(request.command || "").trim() || undefined,
      eventCount: nextEvents.length,
      source: "runtime_player",
    }, {
      throttleMs: 0,
      throttleKey: `session_runtime_approval_requested:${sessionId}:${approvalId}`,
    });
  }, [
    getConversationRuntimeSnapshot,
    logSessionDiag,
    rememberSessionRuntimeStatus,
    upsertConversationRuntimeSnapshot,
  ]);
  const resolveRuntimeApprovalRequest = useCallback((request: ApprovalRequest, action: string) => {
    const sessionId = parseOptionalSessionId(request.sessionInfo?.sessionId || request.threadId);
    if (!sessionId) return;
    const approvalId = String(request.requestId || request.approvalKey || "").trim();
    if (!approvalId) return;
    const previous = getConversationRuntimeSnapshot(sessionId);
    if (!previous) return;
    const nextState = action === "approve_once" || action === "approve_for_session"
      ? "approved"
      : (action === "cancel" ? "cancelled" : "declined");
    const keepTerminalState = action === "cancel" &&
      previous.isResponding === false &&
      String(previous.selectedThreadStatusType || "").trim() === "idle";
    const nextEvents = previous.events.map((event) => (
      event.kind === "approval_request" && event.approvalId === approvalId
        ? { ...event, state: nextState as "approved" | "declined" | "cancelled" }
        : event
    ));
    upsertConversationRuntimeSnapshot({
      sessionId,
      events: nextEvents,
      pendingApproval: null,
      isResponding: keepTerminalState ? false : true,
      selectedThreadStatusType: keepTerminalState ? "idle" : "active",
    });
    rememberSessionRuntimeStatus(sessionId, {
      hasRunningTurn: keepTerminalState ? false : true,
      hasPendingAssistant: keepTerminalState ? false : true,
      restoredInFlight: false,
      waitingApproval: false,
    });
    logSessionDiag("session_runtime_approval_resolved", {
      sessionId,
      approvalId,
      state: nextState,
      source: "runtime_player",
    }, {
      throttleMs: 0,
      throttleKey: `session_runtime_approval_resolved:${sessionId}:${approvalId}:${nextState}`,
    });
  }, [
    getConversationRuntimeSnapshot,
    logSessionDiag,
    rememberSessionRuntimeStatus,
    upsertConversationRuntimeSnapshot,
  ]);
  const { finalizeSessionRuntimeAfterRelayLoss } = useSessionRelayLossRecoveryController({
    finalizeConversationRuntimeAfterRelayLoss,
    setSessionConversationMessagesForCodexRef,
    panelRuntimeEntriesByIdRef,
    hydratePanelFromSessionHistoryRef,
    rememberSessionRuntimeStatus,
    clearPendingApprovalsForSession,
    clearToolAutoApprovalsForSession,
    selectedLlmSessionId,
    selectedLlmSessionIdRef,
    llmConversationSessionIdRef,
    setReplyLoadingWithRef,
    setSelectedThreadStatusType,
    llmUiStatusRef,
    updateLlmStatus,
    normalizedLlmDirectoryForRequest,
    selectSpecificLlmSession,
    resyncRateLimiter: resumeSyncRateLimiter,
    logSessionDiag,
  });
  const enrichApprovalRequestWithSessionContext = useCallback((request: ApprovalRequest): ApprovalRequest => {
    const sessionId = parseOptionalSessionId(request.sessionInfo?.sessionId || request.threadId);
    const context = resolveSessionHistoryContext(sessionId);
    if (!sessionId || !context) return request;
    return {
      ...request,
      sessionInfo: {
        ...request.sessionInfo,
        sessionId,
        directoryPath: context.directory,
        directoryDisplayName: context.directoryDisplayName,
        sessionTitle: context.sessionTitle || request.sessionInfo?.sessionTitle,
      },
    };
  }, [resolveSessionHistoryContext]);
  const questionPopupSnapshot = drawerSessionPopupVisible
    ? panelRuntimeEntriesById[drawerSessionPopupPanelId]?.snapshot : null;
  const visibleQuestionSessionId = questionPopupSnapshot
    ? (questionPopupSnapshot.backendId === "codex" ? String(questionPopupSnapshot.selectedSessionId || "") : "")
    : "";
  const userInputController = useUserInputRequestController(visibleQuestionSessionId);
  const handleRuntimeApprovalRequest = useCallback(async (request: ApprovalRequest) => {
    const enrichedRequest = enrichApprovalRequestWithSessionContext(request);
    rememberRuntimeApprovalRequest(enrichedRequest);
    const action = await handleApprovalRequest(enrichedRequest);
    resolveRuntimeApprovalRequest(enrichedRequest, action);
    return action;
  }, [
    enrichApprovalRequestWithSessionContext,
    handleApprovalRequest,
    rememberRuntimeApprovalRequest,
    resolveRuntimeApprovalRequest,
  ]);
  const handleRuntimeApprovalResolved = useCallback((request: ApprovalRequest) => {
    const enrichedRequest = enrichApprovalRequestWithSessionContext(request);
    const closedVisibleDialog = clearResolvedApproval(enrichedRequest);
    resolveRuntimeApprovalRequest(enrichedRequest, "cancel");
    if (closedVisibleDialog) {
      showChatBottomToast("assistant", "承認待ちはサーバー側で解消されたため閉じました。");
    }
  }, [
    clearResolvedApproval,
    enrichApprovalRequestWithSessionContext,
    resolveRuntimeApprovalRequest,
    showChatBottomToast,
  ]);
  const shouldProjectRelayConversation = useCallback((params: {
    threadId: string;
    reason: string;
  }) => {
    if (params.reason === "codex_queue_turn") return true;
    const threadId = parseOptionalSessionId(params.threadId);
    if (!threadId) return true;
    const request = getConversationRuntimeSnapshot(threadId)?.request;
    return !isConversationRuntimeRequestResponding(request);
  }, [getConversationRuntimeSnapshot, parseOptionalSessionId]);
  const completeRuntimeRequestForRelayCompletion = useCallback((params: {
    threadId: string;
    startedAtMs: number | null;
    reason: string;
  }) => {
    const sessionId = parseOptionalSessionId(params.threadId);
    const startedAtMs = Number.isFinite(Number(params.startedAtMs))
      ? Math.floor(Number(params.startedAtMs))
      : 0;
    if (!sessionId || startedAtMs <= 0) return;
    const request = getConversationRuntimeSnapshot(sessionId)?.request;
    if (!isConversationRuntimeRequestResponding(request)) return;
    if (Math.floor(Number(request?.startedAtMs || 0)) !== startedAtMs) return;
    upsertConversationRuntimeSnapshot({
      sessionId,
      isResponding: false,
      selectedThreadStatusType: "idle",
      clearRespondingRequestStartedAtMs: startedAtMs,
    });
    logSessionDiag("session_runtime_request_completed_from_relay", {
      sessionId,
      reason: params.reason,
      startedAtMs,
      requestId: request?.requestId || "",
      requestSeq: request?.requestSeq || 0,
    }, {
      throttleMs: 0,
      throttleKey: `session_runtime_request_completed_from_relay:${sessionId}:${startedAtMs}`,
    });
  }, [
    getConversationRuntimeSnapshot,
    logSessionDiag,
    parseOptionalSessionId,
    upsertConversationRuntimeSnapshot,
  ]);
  // relay作り直し(watermark gap)検出時の補償。実体は後段で
  // relayWatermarkGapHandlerRef に代入するマーカー登録(前方参照をrefで解決)。
  const handleRelayWatermarkGap = useCallback((threadId: string) => {
    relayWatermarkGapHandlerRef.current?.(threadId);
  }, []);
  const { startCodexRelayObserverForSession } = useCodexRelayObserverStartController({
    parseOptionalSessionId,
    parseLlmDirectory,
    normalizedLlmDirectoryForRequest,
    codexRelayObserverRef,
    codexRelayObserverReplyByThreadRef,
    codexRelayObserverStartedAtMsByThreadRef,
    codexRelayWatermarkByThreadRef,
    onRelayWatermarkGap: handleRelayWatermarkGap,
    llmRequestStartedAtRef,
    reply,
    codexWsUrl,
    runnerToken,
    runnerWebSocketManager,
    logSessionDiag,
    waitingApprovalResumePendingSessionIdRef,
    setWaitingApprovalResumeStatusText,
    finishWaitingApprovalResumeAttempt,
    clearCodexRelayObserverForMiss,
    applyAssistantReply,
    buildConversationMessage,
    getPanelConversationMessagesForCodexRef,
    setPanelConversationMessagesForCodexRef,
    getActiveConversationMessagesForCodex,
    setActiveConversationMessagesForCodex,
    getSessionConversationMessagesForCodex,
    setSessionConversationMessagesForCodex,
    rememberSessionRuntimeStatus,
    finalizeSessionRuntimeAfterRelayLoss,
    closeCodexRelayObserver,
    shouldProjectRelayConversation,
    completeRuntimeRequestForRelayCompletion,
    onApprovalRequest: handleRuntimeApprovalRequest,
    onApprovalRequestResolved: handleRuntimeApprovalResolved,
    onUserInputRequest: userInputController.ask,
    onUserInputRequestResolved: userInputController.resolved,
    onAssistantTurnCompleted: handleRelayAssistantTurnCompleted,
    onRuntimeStatus: updateConversationRuntimeRequestStatus,
    ensureRuntimeRequestForRelay: ensureConversationRuntimeRequestForRelay,
    // observer強奪(別スレッドのrunning turnがobserverを奪う)時の補償:
    // clean closeされる側のセッションはresume_missを出せないため、
    // 「あとで再同期が必要」マーカーに積んで次のready遷移・G2再取得判定で拾う(M-4)。
    onObserverPreempted: (previousThreadId) => {
      observerPreemptedHandlerRef.current?.(previousThreadId);
    },
  });

  function applyRestoredSessionRuntimeFromMessages({
    restored,
    restoredMessages,
    nextConversation,
    nextSessionId,
    directory,
    effectiveContextUsedPct,
    restoreReplyRequestForThread,
    setReply,
    panelId,
    preserveOtherThreadObserver,
  }: {
    restored: RunnerSessionMessagesResult;
    restoredMessages: LlmSessionMessage[];
    nextConversation: ConversationMessage[];
    nextSessionId: string;
    directory: string;
    effectiveContextUsedPct: number | null;
    restoreReplyRequestForThread: (sessionIdRaw: unknown, options?: { panelId?: string }) => boolean;
    setReply: (value: string) => void;
    panelId?: string;
    preserveOtherThreadObserver?: boolean;
  }) {
    const runtimeSnapshot = buildRestoredSessionRuntimeSnapshot({
      restored,
      restoredMessages,
      nextConversation,
      nextSessionId,
      sessionResumeAutoSignalMaxAgeMs: SESSION_RESUME_AUTO_SIGNAL_MAX_AGE_MS,
      restoreReplyRequestForThread,
      panelId,
    });
    const {
      hasPendingAssistant,
      hasRunningTurn,
      latestAssistantText,
      restoredThreadId,
      restoredInFlight,
      runningTurnStatus,
      runningTurnSummary,
      latestToolLabelOnRestore,
      waitingApprovalOnRestore,
      hasApprovalRequiredMessage,
      hasApprovalBlockedErrorMessage,
      runningStartedAtMs,
      runningUpdatedAtMs,
      runningSignalAgeMs,
      hasFreshResumeSignal,
      effectiveHasPendingAssistant,
    } = runtimeSnapshot;
    setReply(latestAssistantText);
    const rememberRuntime = (sessionId: string) => {
      rememberSessionRuntimeStatus(sessionId, {
        hasRunningTurn,
        hasPendingAssistant: effectiveHasPendingAssistant,
        restoredInFlight: Boolean(restoredInFlight),
        waitingApproval: waitingApprovalOnRestore,
      });
    };
    rememberRuntime(restoredThreadId);
    if (restoredThreadId !== nextSessionId) rememberRuntime(nextSessionId);

    if (effectiveHasPendingAssistant || hasRunningTurn || restoredInFlight) {
      const reason = summarizeExecutionReasonFromStatus(
        hasRunningTurn,
        effectiveHasPendingAssistant,
        Boolean(restoredInFlight),
        runningTurnSummary,
        runningTurnStatus,
        latestToolLabelOnRestore
      );
      if (!restoredInFlight && !waitingApprovalOnRestore) {
        updateLlmStatus("model_processing", reason.reasonDetail || reason.reasonLabel);
      }
    } else {
      if (!replyLoadingRef.current && isLlmActiveStatus(llmUiStatusRef.current)) {
        updateLlmStatus("idle", "session_restored_completed");
      }
    }

    if (restoredInFlight) {
      setReplyDebug((prev) => (
        prev
          ? `${prev} | session_live_turn_hydrated thread=${restoredThreadId}`
          : `session_live_turn_hydrated thread=${restoredThreadId}`
      ));
    } else setReplyLoadingWithRef(hasRunningTurn);
    if (waitingApprovalOnRestore && !restoredInFlight) {
      const approvalSummary = latestToolLabelOnRestore || runningTurnSummary || "承認待ちで停止中";
      const approvalStatus = runningTurnStatus || "waiting_approval";
      updateLlmStatus("tool_waiting_approval", `approval required: ${approvalSummary}`);
      if (!hasApprovalRequiredMessage) {
        appendAssistantEventMessage(`tool_approval_required : ${approvalSummary} (${approvalStatus})`);
      }
      if (!hasApprovalBlockedErrorMessage) {
        const toolDetail = latestToolLabelOnRestore ? `実行中: ${latestToolLabelOnRestore}。` : "";
        appendAssistantEventMessage(
          `tool_error : 承認待ちで停止中。${toolDetail}承認要求の再表示を待機しています。`
        );
      }
    }

    let codexRelayAttached = false;
    if (!restoredInFlight && hasRunningTurn) {
      codexRelayAttached = startCodexRelayObserverForSession(nextSessionId, {
        directory,
        agentBackendId: restored.sourceKind === "agent" ? restored.backendId : undefined,
        startedAtMs: runningStartedAtMs ?? undefined,
        reason: "session_restored_running_turn",
        panelId,
        ignoreWatermark: waitingApprovalOnRestore,
      });
    } else {
      const activeObserver = codexRelayObserverRef.current;
      if (
        activeObserver &&
        activeObserver.threadId !== nextSessionId &&
        preserveOtherThreadObserver !== true
      ) {
        closeCodexRelayObserver("session_restored_other_thread");
      }
    }
    logSessionDiag("session_runtime_player_hydrated", {
      targetSessionId: nextSessionId,
      restoredThreadId,
      hasPendingAssistant,
      effectiveHasPendingAssistant,
      hasRunningTurn,
      restoredInFlight: Boolean(restoredInFlight),
      waitingApprovalOnRestore,
      runningSignalAgeMs,
      hasFreshResumeSignal,
      codexRelayAttached,
      contextPct: effectiveContextUsedPct ?? null,
    }, { throttleMs: 0 });
    return {
      resolvedSessionId: restored.threadId || nextSessionId,
      hasPendingAssistant,
      hasRunningTurn,
      codexRelayAttached,
      restoredInFlight,
      restoredThreadId,
    };
  }
	  const {
	    stopTtsPlayback: stopTtsPlaybackFromController,
    stopWaveformPlayback: stopWaveformPlaybackFromController,
  } = useStopTtsPlaybackController({
    ttsStopInFlightRef,
    ttsProcessingAbortControllersRef,
    ttsPlaybackTransitionInFlightRef,
    lastTtsStopRequestedAtRef,
    lastTtsStoppedAtRef,
    ttsPlaybackRunIdRef,
    ttsSynthesisRequestIdRef,
    ttsPlayingRef,
    replyLoadingRef,
    streamSocketRef,
    streamAudioQueueRef,
    streamAudioQueueProcessingRef,
    streamTtsSuppressedRef,
    streamTtsControlRef,
    streamAudioWaveformBarsRef,
    ttsPlaybackMessageIdRef,
    ttsPlaybackProjectionTargetRef,
    ttsSoundRef,
    ttsLoading,
    ttsUiStatus,
    setTtsPlaybackWanted,
    setTtsLoading,
    setTtsUiStatus,
    setTtsQueueProcessing,
    logAuto,
    elapsedSinceMs,
    clearStreamAudioQueue,
    setStreamWaveformPreview,
    markTtsPlaybackStopped,
    setAudioModeForPlayback,
    clearTtsPlaybackWatchdogTimer,
    setTtsSoundWithRef,
  });
  stopTtsPlaybackDelegateRef.current = stopTtsPlaybackFromController;
  stopWaveformPlaybackDelegateRef.current = stopWaveformPlaybackFromController;
  const { quiesceForSessionSwitch } = useSessionSwitchQuiesceController({
    suspendCodexTurnRequestForSessionSwitch,
    closeCodexRelayObserver,
    stopTtsPlayback,
    ttsPlaybackProjectionTargetRef,
    setStreamMode,
    setStreamLlmNativeDeltaCount,
    setStreamLlmPseudoDeltaCount,
    setStreamFirstNativeDeltaOffsetMs,
    setStreamLlmDeltas,
    setStreamLlmProgress,
    setStreamSegments,
    setStreamReplyYouTubeVideoIdsWithRef,
    setTtsPlaybackMessageIdWithRef,
    setReply,
    replyLoadingRef,
    setReplyLoadingWithRef,
    finishLlmRequest,
    setReplyDebug,
  });

  const { resumeWaitingApprovalForActiveSession } = useWaitingApprovalResumeActionController({
    parseOptionalSessionId,
    selectedSessionId: () => selectedLlmSessionIdRef.current || selectedLlmSessionId,
    selectedSessionBackendId: (sessionId) => resolveSessionHistoryContext(sessionId)?.backendId,
    waitingApprovalResumeLoading,
    waitingApprovalResumeCooldownUntilMsRef,
    showChatBottomToast,
    formatElapsedMmSs,
    normalizedLlmDirectoryForRequest,
    sessionRuntimeStatusByIdRef,
    selectedSessionWaitingApproval,
    reloadActiveSession,
    rememberSessionRuntimeStatus,
    setWaitingApprovalResumeLoading,
    setWaitingApprovalResumeStatusText,
    waitingApprovalResumePendingSessionIdRef,
    clearWaitingApprovalResumeAttachTimer,
    waitingApprovalResumeAttachTimerRef,
    finishWaitingApprovalResumeAttempt,
    logSessionDiag,
    waitingApprovalResumeAttachTimeoutMs: WAITING_APPROVAL_RESUME_ATTACH_TIMEOUT_MS,
    setReplyDebug,
    closeCodexRelayObserver,
    startCodexRelayObserverForSession,
    selectedSessionExecutionFactStartedAtMs: selectedSessionExecutionFact?.startedAtMs,
  });

  function clearSelectedLlmSession() {
    applySessionIdentityChange("", {
      source: "clear_selected_llm_session",
      reason: "clear_selected_session",
      updateSelected: true,
      forceStateSync: true,
      directory: normalizedLlmDirectoryForRequest(),
    });
    setLlmSessionRestoreError("");
  }

  function openDirectoryExplorer() {
    setDirectorySelectOpen(true);
    primeDirectoryExplorer();
  }

  function ttsStreamWsUrl() {
    const targetCodexWsUrl = codexWsUrl.trim();
    if (isRunnerWsUrl(targetCodexWsUrl)) {
      try {
        const url = new URL(targetCodexWsUrl);
        url.search = "";
        return url.toString();
      } catch {
        // fall back to the legacy stream-tts URL below
      }
    }
    const targetBaseUrl = auxServerBaseUrl();
    const url = new URL(targetBaseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/stream-tts";
    url.search = "";
    return url.toString();
  }

  const { setTtsSpeedWithSync } = useAudioSettingsInputController({
    setTtsSpeed,
    setTtsSpeedInput,
    clampTtsSpeed,
  });

  function setReplyLoadingWithRef(next: boolean) {
    const wasReplyLoading = replyLoadingRef.current;
    replyLoadingRef.current = next;
    setReplyLoading(next);
    if (wasReplyLoading !== next) {
      logSessionDiag("reply_loading_changed", {
        from: wasReplyLoading,
        to: next,
        activeSessionId: parseOptionalSessionId(llmConversationSessionIdRef.current),
        selectedSessionId: parseOptionalSessionId(selectedLlmSessionIdRef.current || selectedLlmSessionId),
        llmUiStatus,
        llmUiStatusDetail: String(llmUiStatusDetail || ""),
      }, {
        throttleMs: 0,
      });
    }
  }

  function setLlmSessionRestoreLoadingWithRef(next: boolean) {
    llmSessionRestoreLoadingRef.current = next;
    setLlmSessionRestoreLoading(next);
  }

  function patchTtsDebugStats(patch: Partial<TtsDebugStats>) {
    setTtsDebugStats((prev) => ({
      ...prev,
      ...patch,
    }));
  }
  const { fetchRunnerLlmRuntimeLimitsForStatus } = useLlmRuntimeLimitsReader({
    auxServerBaseUrl,
    runnerToken,
    setLlmRuntimeLimits,
  });

  function elapsedSinceMs(startedAtMs: number) {
    return elapsedSinceMsValue(startedAtMs);
  }

  function logAuto(event: string, payload: Record<string, unknown> = {}) {
    logAutoEvent({
      event,
      payload,
      autoDiagnosticsEnabled: AUTO_DIAGNOSTICS_ENABLED,
      autoDiagnosticCriticalEvents: AUTO_DIAGNOSTIC_CRITICAL_EVENTS,
      enqueueLog: (name, data) => {
        autoClientLogs.enqueue(name, data);
      },
    });
  }

  function reportError(raw: unknown, scope = "app") {
    const message = raw instanceof Error ? raw.message : String(raw);
    console.error(`[${scope}]`, raw);
    setError(message);
    playUiSfx("error");
  }

  function commitTtsSpeedInput(raw: string) {
    setTtsSpeedWithSync(parseTtsSpeed(raw));
  }

  function prepareChatForOutgoingMessageWindow() {
    chatNearBottomRef.current = true;
  }

  function handleChatTouchStart() {
    chatTouchActiveRef.current = true;
    logChatScrollDiag("touch_event", {
      phase: "start",
      offsetY: chatScrollOffsetYRef.current,
      distanceToBottom: chatDistanceToBottomRef.current,
      nearBottom: chatNearBottomRef.current,
    }, {
      throttleMs: 0,
      throttleKey: `chat_scroll_touch_start:${Date.now()}`,
    });
  }

  function handleChatTouchEnd() {
    chatTouchActiveRef.current = false;
    logChatScrollDiag("touch_event", {
      phase: "end",
      offsetY: chatScrollOffsetYRef.current,
      distanceToBottom: chatDistanceToBottomRef.current,
      nearBottom: chatNearBottomRef.current,
    }, {
      throttleMs: 0,
      throttleKey: `chat_scroll_touch_end:${Date.now()}`,
    });
  }

  useEffect(() => {
    logChatScrollDiag("diag_config", {
      chatScrollDiagEnabled: CHAT_SCROLL_DIAG_ENABLED,
      thresholdPx: CHAT_AUTO_SCROLL_BOTTOM_THRESHOLD,
      scrollThrottleMs: CHAT_SCROLL_DIAG_SCROLL_THROTTLE_MS,
    }, {
      throttleMs: 0,
      throttleKey: "chat_scroll_diag_config_once",
    });
  }, []);

  useAppStateAutoRecoveryController({
    appStateRef,
    appStateChangedAtRef,
    appStateLastNonActiveAtRef,
    streamSocketRef,
    replyLoadingRef,
    logAuto,
    logSessionDiag,
    recoverTtsStreamAfterResume,
    flushAutoClientLogs: () => {
      void autoClientLogs.flush({ maxBatches: 8 });
    },
    flushSessionDiagClientLogs: () => {
      void sessionDiagClientLogs.flush({ maxBatches: 8 });
    },
    appResumeStreamRecoveryNonActiveMinMs: APP_RESUME_STREAM_RECOVERY_NON_ACTIVE_MIN_MS,
  });

  useCodexStatusRefreshEffects({
    runnerUrl,
    runnerToken,
    appStateRef,
    codexCliStatusLastAttemptAtMsRef,
    codexCliStatusAutoRefreshMs: CODEX_CLI_STATUS_AUTO_REFRESH_MS,
    refreshCodexCliStatusForWidget,
    refreshCodexAuthProfiles,
  });

  useEffect(() => {
    chatScrollOffsetYRef.current = chatScrollOffsetY;
  }, [chatScrollOffsetY]);

  const { importSettingsJson, exportSettingsJson } = useAppSettingsPersistenceController({
    settingsLoaded,
    setSettingsLoaded,
    modelOptions,
    defaultModelRef: DEFAULT_MODEL_REF,
    defaultReasoningEffort: DEFAULT_REASONING_EFFORT,
    defaultSelectedVoiceIds: DEFAULT_SELECTED_VOICE_IDS,
    runnerUrl,
    cloudflareRunnerUrl,
    localRunnerUrl,
    localRunnerCertificate,
    llmBackend,
    setLlmBackend,
    llmDirectory,
    expandedDirectoryIds,
    selectedLlmSessionId,
    selectedLlmSessionMaterialized,
    modelRef,
    reasoningEffort,
    codexApprovalPolicy,
    ttsProvider,
    ttsSpeed,
    lightweightTtsOnCellular,
    selectedVoiceIdByProvider,
    autoBargeInEnabled,
    autoSpeakerPriorityEnabled,
    autoReplyAfterStt,
    autoSpeakAfterReply,
    faceIdRequiredForApproval,
    visualThemeId,
    setRunnerUrl,
    setRunnerToken,
    setCloudflareAccessClientId,
    setCloudflareAccessClientSecret,
    setCloudflareRunnerUrl,
    setLocalRunnerUrl,
    setLocalRunnerCertificate,
    setLlmDirectory,
    setExpandedDirectoryIds,
    setSelectedLlmSessionId,
    setSelectedLlmSessionMaterialized,
    selectedLlmSessionIdRef,
    llmConversationSessionIdRef,
    rememberKnownCodexThreadId,
    setModelRef,
    setReasoningEffort,
    setCodexApprovalPolicy,
    setSelectedVoiceIdByProvider,
    setTtsProvider,
    setLightweightTtsOnCellular,
    setTtsSpeedWithSync,
    setAutoBargeInEnabled,
    setAutoSpeakerPriorityEnabled,
    setAutoReplyAfterStt,
    setAutoSpeakAfterReply,
    setFaceIdRequiredForApproval,
    setVisualThemeId,
    parseRegisteredDirectories,
    parseExpandedDirectoryIds,
  });

  useEffect(() => {
    const normalizedDirectory = normalizedLlmDirectoryForRequest();
    if (!settingsLoaded) return;
    // 保存済み設定の初期反映では、選択済みの会話を新規会話に置き換えない。
    if (!llmSessionDirectoryRef.current) {
      llmSessionDirectoryRef.current = normalizedDirectory;
      return;
    }
    if (llmSessionDirectoryRef.current === normalizedDirectory) return;
    llmSessionDirectoryRef.current = normalizedDirectory;
    if (llmSessionRestoreInFlightRef.current || llmSessionRestoreLoadingRef.current) {
      setReplyDebug((prev) => (
        prev
          ? `${prev} | directory_change_reset_skipped reason=session_restore directory=${normalizedDirectory}`
          : `directory_change_reset_skipped reason=session_restore directory=${normalizedDirectory}`
      ));
      return;
    }
    startNewSession({ directory: normalizedDirectory });
  }, [llmDirectory, settingsLoaded]);

  useEffect(() => {
    if (!drawerOpen) {
      drawerSessionPrefetchRequestedForOpenRef.current = false;
      return;
    }
    if (drawerSessionPrefetchRequestedForOpenRef.current) return;
    drawerSessionPrefetchRequestedForOpenRef.current = true;
    void ensureRegisteredDirectorySessions("drawer_open");
  }, [drawerOpen, ensureRegisteredDirectorySessions]);

  useSessionStartupRecoveryController({
    settingsLoaded,
    runnerWebSocketManager,
    startupSessionRestoreAttemptedRef,
    conversationMessagesRef,
    codexWsUrl,
    normalizedLlmDirectoryForRequest,
    parseOptionalSessionId,
    selectedLlmSessionId,
    getLlmConversationSessionId,
    selectSpecificLlmSession,
    fetchLatestSessionForDirectory,
    setLlmSessionRestoreError,
  });

  // バックグラウンド復帰・WS再接続時の一元再同期(ready遷移駆動)。
  // 旧AppState "active"駆動のresumeLatestSessionOnActiveを置き換える。
  // このクライアントのreply request(turn.ts)がin-flightなセッションはturn.ts自身の
  // seq resumeがライブ復旧を担うため、ready駆動のパネル再hydrateから外す。
  const {
    requestSessionResync,
    wasRespondingAtBackground,
    markSessionRespondingForResync,
  } = useReadyDrivenResumeSyncController({
    settingsLoaded,
    activeScreen,
    codexWsUrl,
    drawerSessionPopupPanelId,
    runnerWebSocketManager,
    resyncRateLimiter: resumeSyncRateLimiter,
    codexRelayObserverRef,
    panelRuntimeEntriesByIdRef,
    selectedLlmSessionIdRef, selectedBackendId: llmBackend,
    llmConversationSessionIdRef,
    replyLoadingRef,
    streamSocketRef,
    streamTtsControlRef,
    llmSessionRestoreInFlightRef,
    llmSessionRestoreLoadingRef,
    startupSessionRestoreAttemptedRef,
    normalizedLlmDirectoryForRequest,
    hasActiveClientTurnForSession: (sessionId) => hasInFlightReplyRequestForThread(sessionId),
    selectSpecificLlmSession,
    hydratePanelFromSessionHistoryRef,
    fetchLatestSessionForDirectory,
    markSessionReadAsync,
    logSessionDiag,
  });
  useEffect(() => runnerWebSocketManager.subscribe(
    { channel: "llm", op: "turn_completed_notification" },
    (message) => {
      const payload = message.payload && typeof message.payload === "object" ? message.payload as Record<string, unknown> : {};
      const completedSessionId = parseOptionalSessionId(message.threadId || message.sessionId || payload.threadId || payload.sessionId);
      if (completedSessionId) {
        if (getConversationRuntimePreview(completedSessionId)?.isResponding) {
          if (AppState.currentState === "active") {
            requestSessionResync(completedSessionId, {
              backendId: String(payload.backendId || "").trim() || undefined,
              reason: "turn_completed_notification",
            });
          } else {
            markSessionRespondingForResync(completedSessionId);
          }
        }
      }
      if (AppState.currentState === "active") refreshDirectorySessionsAfterCompletion(payload.directory);
    }
  ), [getConversationRuntimePreview, markSessionRespondingForResync, refreshDirectorySessionsAfterCompletion, requestSessionResync, runnerWebSocketManager]);

  observerPreemptedHandlerRef.current = markSessionRespondingForResync;
  // relay watermark gap(relay作り直し検出)の穴埋め: observer存命中の即時resyncは
  // freshness判定(実行中turnの取得結果破棄)でno-opになりrate limiter枠だけ消費する
  // ため行わず、「あとで再同期が必要」マーカーに積んでready遷移・G2再取得判定で拾う
  // (observer強奪時の補償と同じ経路)。
  relayWatermarkGapHandlerRef.current = markSessionRespondingForResync;

  // 遅延liveメタが「実行中でない」で解決したときの完了レース窓を閉じる(G2):
  // restore適用時点でrunningと信じていた、またはバックグラウンド移行時点で応答中だった
  // セッションは、JSONLがターン途中の可能性があるため1回だけ再取得する。
  const handleLateLiveStateNotRunning = useCallback((params: {
    sessionId: string;
    panelId: string;
    hadRunningBelief: boolean;
    reason: "idle" | "unavailable";
  }) => {
    const sessionId = parseOptionalSessionId(params.sessionId);
    if (!sessionId) return;
    if (!params.hadRunningBelief && !wasRespondingAtBackground(sessionId)) return;
    requestSessionResync(sessionId, {
      panelId: params.panelId,
      reason: `late_live_${params.reason}`,
    });
  }, [requestSessionResync, wasRespondingAtBackground]);

  useEffect(() => {
    return () => {
      closeCodexRelayObserver("app_unmount");
    };
  }, []);

  useEffect(() => {
    if (activeScreen !== "skia_board") return;
    if (chatNearBottomRef.current) return;
    const last = conversationMessages[conversationMessages.length - 1];
    if (!last) return;
    if (!markConversationMessageToasted(last.id)) return;
    showChatBottomToast(last.role, last.content);
  }, [activeScreen, conversationMessages, markConversationMessageToasted, showChatBottomToast]);

  useEffect(() => {
    if (activeScreen !== "skia_board") return;
    if (!replyLoading) return;
    if (chatNearBottomRef.current) return;
    const nextReply = String(reply || "").trim();
    if (!nextReply) return;
    if (!shouldShowReplyPreviewToast(nextReply, CHAT_BOTTOM_TOAST_REPLY_THROTTLE_MS)) return;
    showChatBottomToast("assistant", nextReply);
  }, [activeScreen, reply, replyLoading, shouldShowReplyPreviewToast, showChatBottomToast]);

  useEffect(() => {
    if (activeScreen === "skia_board") return;
    hideChatBottomToast();
  }, [activeScreen, hideChatBottomToast]);

  const shouldKeepAwake = (
    Platform.OS === "ios" &&
    activeScreen === "skia_board" &&
    (
      replyLoading ||
      ttsLoading ||
      ttsPlaying
    )
  );
  useEffect(() => {
    if (!shouldKeepAwake) {
      deactivateKeepAwake(CONVERSATION_KEEP_AWAKE_TAG);
      return;
    }
    void activateKeepAwakeAsync(CONVERSATION_KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      deactivateKeepAwake(CONVERSATION_KEEP_AWAKE_TAG);
    };
  }, [shouldKeepAwake]);

  useEffect(() => {
    youtubeVideoMetaByIdRef.current = youtubeVideoMetaById;
  }, [youtubeVideoMetaById]);

  useEffect(() => {
    streamReplyYouTubeVideoIdsRef.current = streamReplyYouTubeVideoIds;
  }, [streamReplyYouTubeVideoIds]);

  useEffect(() => {
    youtubePlayerVideoIdRef.current = youtubePlayerVideoId;
  }, [youtubePlayerVideoId]);

  useEffect(() => {
    youtubePlayerMessageIdRef.current = youtubePlayerMessageId;
  }, [youtubePlayerMessageId]);

  useEffect(() => {
    youtubePlayerSessionRef.current = youtubePlayerSession;
  }, [youtubePlayerSession]);

  useEffect(() => {
    return () => {
      clearYouTubePauseConfirmTimer();
      clearYouTubeControlToDragTimer();
    };
  }, []);

  useEffect(() => {
    if (!latestAssistantYouTubeVideoIds.length) return;
    void fetchYouTubeVideoMetadata(latestAssistantYouTubeVideoIds);
  }, [latestAssistantYouTubeVideoIds, runnerToken, runnerUrl]);

  useEffect(() => {
    if (!streamReplyYouTubeVideoIds.length) return;
    void fetchYouTubeVideoMetadata(streamReplyYouTubeVideoIds);
  }, [streamReplyYouTubeVideoIds, runnerToken, runnerUrl]);

  useEffect(() => {
    if (activeScreen !== "skia_board") return;
    if (!latestAssistantYouTubeMessage) return;
    if (!latestAssistantYouTubeMessage.videoIds.length) return;
    if (lastAutoOpenedYouTubeMessageIdRef.current === latestAssistantYouTubeMessage.id) return;
    lastAutoOpenedYouTubeMessageIdRef.current = latestAssistantYouTubeMessage.id;
    openYouTubeVideo(latestAssistantYouTubeMessage.videoIds[0], latestAssistantYouTubeMessage.id, {
      queueVideoIds: latestAssistantYouTubeMessage.videoIds,
      queueIndex: 0,
    });
  }, [activeScreen, latestAssistantYouTubeMessage]);

  useEffect(() => {
    return () => {
      if (ttsSound) {
        void ttsSound.unloadAsync().catch(() => {});
      }
    };
  }, [ttsSound]);

  useAppUnmountCleanupController({
    conversationKeepAwakeTag: CONVERSATION_KEEP_AWAKE_TAG,
    clearPendingApprovals,
    hideChatBottomToast,
    autoClientLogs,
    streamSocketRef,
    streamTtsControlRef,
    clearTtsPlaybackWatchdogTimer,
    ttsPlaybackWantedRef,
    ttsPlaybackTransitionInFlightRef,
    ttsStopInFlightRef,
  });

  useEffect(() => {
    void setAudioModeForPlayback({ reason: "app_boot" }).catch(() => {});
  }, []);

  useEffect(() => {
    toolAutoApprovalMapRef.current = toolAutoApprovalMap;
  }, [toolAutoApprovalMap]);

  function recoverTtsStreamAfterResume(reason: string) {
    const ws = streamSocketRef.current;
    logAuto("tts_trace", {
      stage: "resume_stream_cleanup",
      reason,
      messageId: ttsPlaybackMessageIdRef.current,
      runId: ttsPlaybackRunIdRef.current,
      hadSocket: Boolean(ws),
      queueSize: streamAudioQueueRef.current.length,
    });
    if (ws) {
      ws.close();
      streamSocketRef.current = null;
    }
    clearStreamAudioQueue();
    streamAudioWaveformBarsRef.current = [];
    setStreamWaveformPreview([]);
    streamTtsSuppressedRef.current = false;
    setTtsLoading(false);
    setTtsUiStatus("idle");
    syncTtsPlaybackWantedFromPipeline("resume_recovered");
    logAuto("stream_tts_resume_recovered", {
      reason,
      hadSocket: Boolean(ws),
      ttsPlaying: ttsPlayingRef.current,
      queuedAudio: streamAudioQueueRef.current.length,
    });
    logSessionDiag("stream_tts_resume_recovered", {
      reason,
      hadSocket: Boolean(ws),
      ttsPlaying: ttsPlayingRef.current,
      queuedAudio: streamAudioQueueRef.current.length,
    }, {
      throttleMs: 0,
      throttleKey: `stream_tts_resume_recovered:${reason}`,
    });
  }

  const { appendSlashCommandResult, appendSlashCommandProgress } = useSlashCommandResultAppender({
    buildConversationMessage,
    getConversationMessages: (conversationId) => (
      getPanelConversationMessagesForCodexRef.current(conversationId)
    ),
    getConversationMessagesBySessionId: (sessionId) => (
      getConversationRuntimeSnapshot(sessionId)?.conversationMessages || []
    ),
    setConversationMessages: (conversationId, messages, options) => {
      setPanelConversationMessagesForCodexRef.current(conversationId, messages, options);
    },
  });
  const { runSlashStatusCommand } = useSlashStatusCommandController({
    fetchRunnerCodexCliStatusForSlash,
    applyCodexCliStatusSnapshot,
    fetchRunnerLlmRuntimeLimitsForStatus,
    llmRuntimeLimits,
    llmBackend,
    normalizedLlmDirectoryForRequest,
    modelRef,
    reasoningEffort,
    codexApprovalPolicy,
    chatContextUsedPct,
    appendSlashCommandResult,
    setReplyDebug,
  });
  const [codexCompactRunningVersion, setCodexCompactRunningVersion] = useState(0);
  const codexCompactRunningThreadIdsRef = useRef<Set<string>>(new Set());
  const setCodexCompactRunning = useCallback((threadIdRaw: string, running: boolean) => {
    const threadId = String(threadIdRaw || "").trim();
    if (!threadId) return;
    const wasRunning = codexCompactRunningThreadIdsRef.current.has(threadId);
    if (running) {
      codexCompactRunningThreadIdsRef.current.add(threadId);
    } else {
      codexCompactRunningThreadIdsRef.current.delete(threadId);
    }
    if (wasRunning !== running) {
      setCodexCompactRunningVersion((version) => version + 1);
    }
  }, []);
  const isCodexCompactRunning = useCallback((threadIdRaw: string) => {
    const threadId = String(threadIdRaw || "").trim();
    return !!threadId && codexCompactRunningThreadIdsRef.current.has(threadId);
  }, [codexCompactRunningVersion]);
  const runSlashCancelQueueCommand = useCallback(async (
    commandText: string,
    options?: Parameters<typeof appendSlashCommandResult>[2]
  ) => {
    const queuedTurnId = String(commandText || "").trim().split(/\s+/)[1] || "";
    if (!queuedTurnId) {
      appendSlashCommandResult(
        commandText,
        "キャンセルする queueId を指定してください。例: /cancel-queue codexq_xxx",
        options
      );
      return;
    }
    try {
      const result = await cancelRunnerCodexQueuedTurn({
        wsUrl: codexWsUrl.trim(),
        wsToken: runnerToken,
        queuedTurnId,
      });
      appendSlashCommandResult(
        commandText,
        [
          "queueをキャンセルしました。",
          `- queueId: ${result.queuedTurn.queuedTurnId}`,
          `- status: ${result.queuedTurn.status}`,
        ].join("\n"),
        options
      );
    } catch (error) {
      appendSlashCommandResult(
        commandText,
        `queueキャンセルに失敗しました: ${error instanceof Error ? error.message : String(error)}`,
        options
      );
    }
  }, [appendSlashCommandResult, codexWsUrl, runnerToken]);
  const cancelCodexQueuedTurnForMessage = useCallback(async (params: {
    queuedTurnId: string;
    messageId: string;
    panelId?: string;
  }) => {
    const queuedTurnId = String(params.queuedTurnId || "").trim();
    const messageId = String(params.messageId || "").trim();
    const panelId = normalizeRuntimePanelId(params.panelId);
    if (!queuedTurnId || !messageId) return;
    try {
      const result = await cancelRunnerCodexQueuedTurn({
        wsUrl: codexWsUrl.trim(),
        wsToken: runnerToken,
        queuedTurnId,
      });
      const rawStatus = String(result.queuedTurn.status || "").trim();
      const status = (
        ["queued", "waiting_compact", "running", "completed", "failed", "cancelled"].includes(rawStatus)
          ? rawStatus
          : "failed"
      ) as NonNullable<ConversationMessage["codexQueue"]>["status"];
      const patch = {
        codexQueue: {
          queuedTurnId,
          status,
          errorMessage: result.queuedTurn.errorMessage || undefined,
        },
      };
      const messages = getPanelConversationMessagesForCodexRef.current(panelId);
      setPanelConversationMessagesForCodexRef.current(
        panelId,
        messages.map((message) => (
          message.id === messageId ? { ...message, ...patch } : message
        )),
        { isResponding: false }
      );
      showChatBottomToast("assistant", "queueをキャンセルしました。");
    } catch (error) {
      logSessionDiag("codex_queue_cancel_from_message_failed", {
        queuedTurnId,
        messageId,
        panelId,
        message: error instanceof Error ? error.message : String(error),
      }, { throttleMs: 0 });
      showChatBottomToast("assistant", `queueキャンセルに失敗しました: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [
    codexWsUrl,
    logSessionDiag,
    runnerToken,
    showChatBottomToast,
  ]);
  const { runSlashCompactCommand } = useSlashCompactCommandController({
    codexWsUrl,
    runnerToken,
    nearUnlimitedTimeoutMs: NEAR_UNLIMITED_TIMEOUT_MS,
    runnerWebSocketManager,
    llmBackend,
    rawFallbackBackendId: "codex",
    normalizedLlmDirectoryForRequest,
    fetchRunnerSessionContextUsedPct,
    setReplyDebug,
    appendSlashCommandResult,
    appendSlashCommandProgress,
    speakSlashCommandResult: (text) => synthesizeSpeech(text),
    setCodexCompactRunning,
    logSessionDiag,
  });
  const recordAcceptedComposerMessage = useCallback((
    message: string,
    sessionIdRaw?: string,
    backendId?: string,
    inputDisposition: ComposerInputDisposition = "clear"
  ) => {
    recordComposerMessageHistory(message);
    if (inputDisposition === "clear") {
      clearComposerDraft(sessionIdRaw || selectedLlmSessionIdRef.current, backendId || llmBackend);
    }
  }, [clearComposerDraft, llmBackend, recordComposerMessageHistory]);
  const { runSlashCommand } = useSlashCommandController({
    setTranscript,
    onCommandAccepted: recordAcceptedComposerMessage,
    runSlashStatusCommand,
    runSlashCompactCommand,
    runSlashCancelQueueCommand,
  });
  const { uploadCodexWsPreflightLog } = useCodexWsPreflightLogger({
    nearUnlimitedTimeoutMs: NEAR_UNLIMITED_TIMEOUT_MS,
    executionEnvironment: EXPO_EXECUTION_ENVIRONMENT,
    isExpoGo: IS_EXPO_GO,
    runnerToken,
    activeScreen,
    ttsLoading,
    autoClientSessionIdRef: autoClientLogs.sessionIdRef,
    ttsPlayingRef,
    replyLoadingRef,
    baseUrl,
  });

  const handleLlmMessageCompleted = useCallback((completion: LlmMessageCompletion) => {
    void refreshGitChangedFiles(completion.directory, { force: true });
    refreshDirectorySessionsAfterCompletion(completion.directory);
    sessionNotificationLifecycle.handleForegroundSessionCompletion(completion);
  }, [
    sessionNotificationLifecycle.handleForegroundSessionCompletion,
    refreshDirectorySessionsAfterCompletion,
    refreshGitChangedFiles,
  ]);

	  const {
	    sendReplyRequest: sendReplyRequestFromCodex,
    cancelReplyRequest: cancelReplyRequestFromCodex,
    suspendReplyRequest: suspendReplyRequestFromCodex,
    restoreReplyRequestForThread,
    hasInFlightReplyRequestForThread,
  } = useCodexReplyRequest<
    ConversationMessage,
    SttMessageMeta,
    HistoryEntry
  >({
    transcript,
    codexWsUrl,
    runnerToken,
    runnerWebSocketManager,
    llmBackend,
    modelOptions,
    modelRef,
    reasoningEffort,
    codexApprovalPolicy,
    onCalendarToolCall: async (message) => {
      const call = await parseCalendarToolCall(message);
      return call
        ? calendarToolHandler.handle(call)
        : {
          ok: false,
          error: {
            code: "codex_dynamic_tools_incompatible",
            message: "Dynamic Tools互換性エラーです。phaseを確認し、Bittyのcalendar tool adapterを現行schemaへ更新してください。",
            retryable: false,
          },
        };
    },
    onCalendarRequestCancel: calendarToolHandler.cancel,
    autoSpeakAfterReply,
    isChatOpenForAutoSpeech,
    conversationMessagesRef,
    replyLoadingRef,
    streamSocketRef,
    streamAudioWaveformBarsRef,
    streamTtsSuppressedRef,
    llmRequestStartedAtRef,
    setTranscript,
    onMessageAccepted: recordAcceptedComposerMessage,
    setReply,
    setReplyLoadingWithRef,
    setError,
    setReplyDebug,
    setStreamMode,
    setStreamLlmNativeDeltaCount,
    setStreamLlmPseudoDeltaCount,
    setStreamFirstNativeDeltaOffsetMs,
    resetStreamLlmDeltas: () => setStreamLlmDeltas([]),
    resetStreamLlmProgress: () => setStreamLlmProgress([]),
    resetStreamSegments: () => setStreamSegments([]),
    setStreamWaveformPreview,
    setTtsPlaybackMessageIdWithRef,
    setStreamReplyYouTubeVideoIdsWithRef,
    clearStreamAudioQueue,
    runSlashCommand,
    prepareChatForOutgoingMessageWindow,
    setConversationMessagesWithLimit,
    buildConversationMessage,
    setHistory,
    createHistoryEntry,
    getPanelConversationMessages: (panelId) => (
      getPanelConversationMessagesForCodexRef.current(panelId)
    ),
    getSessionConversationMessages: (sessionId) => (
      getSessionConversationMessagesForCodexRef.current(sessionId)
    ),
    setPanelConversationMessages: (panelId, messages, options) => {
      setPanelConversationMessagesForCodexRef.current(panelId, messages, options);
    },
    normalizedLlmDirectoryForRequest,
    syncLlmConversationSessionId,
    rememberKnownCodexThreadId,
    handleApprovalRequest: handleRuntimeApprovalRequest,
    onApprovalRequestResolved: handleRuntimeApprovalResolved,
    onUserInputRequest: userInputController.ask,
    onUserInputRequestResolved: userInputController.resolved,
    setSelectedThreadStatusType,
    appendLlmDelta,
    applyAssistantReply,
    updateLlmStatus,
    startLlmRequest,
    finishLlmRequest,
    parseContextUsageUsedPct,
    fetchRunnerSessionContextUsedPct,
    extractYouTubeVideoIds,
    stripYouTubeTags,
    fetchYouTubeVideoMetadata,
    synthesizeSpeechStream,
    playUiSfx: (key) => playUiSfx(key),
    logAuto,
    logSessionDiag: (event, payload, options) => {
      logSessionDiag(event, payload, options);
    },
    uploadCodexWsPreflightLog,
    trimForInline,
    reportError,
    updateConversationRuntimeRequest: (input) => {
      const isRespondingRequest = isConversationRuntimeRequestResponding(input);
      const requestThreadStatusType = isRespondingRequest
        ? (input.status === "tool_waiting_approval" ? "waiting_approval" : "active")
        : "idle";
      upsertConversationRuntimeSnapshot({
        sessionId: input.sessionId,
        isResponding: isRespondingRequest,
        selectedThreadStatusType: requestThreadStatusType,
        request: input,
      });
    },
    startCodexRelayObserverForSession,
    // queue経路(codex_queue_turn)のobserver起動で、承認待ち中ならwatermarkを
    // 無視してpending approvalをreplayさせるためのruntime status参照。
    getSessionRuntimeStatus: (sessionIdRaw: unknown) => (
      sessionRuntimeStatusByIdRef.current[parseOptionalSessionId(sessionIdRaw)]
    ),
    onLlmMessageCompleted: handleLlmMessageCompleted,
  });

  const {
    sendReplyRequestWithSessionGuard,
    cancelCodexTurnRequestGuarded,
    suspendCodexTurnRequestForSessionSwitchGuarded,
  } = useSendReplyRequestController<SttMessageMeta>({
    queueSendReplyAfterSessionRestore,
    showChatBottomToast,
    normalizedLlmDirectoryForRequest,
    closeCodexRelayObserver,
    interruptCodexRelayObserver,
    resolvePanelSessionSnapshot: resolvePanelWriteSessionSnapshot,
    logSessionDiag,
    sendReplyRequestFromCodex,
    cancelReplyRequestFromCodex,
    suspendReplyRequestFromCodex,
  });

  type WriteSessionSnapshot = {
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
  type SendReplyOptions = {
    media?: MediaSend;
    onNativeAccepted?: () => void;
    inputDisposition?: ComposerInputDisposition;
    sttMeta?: SttMessageMeta;
    panelId?: string;
    sessionSnapshot?: WriteSessionSnapshot;
    onAccepted?: () => void;
  };

  function resolveWritePanelId(panelIdRaw: unknown): string | null {
    const panelId = normalizeRuntimePanelId(panelIdRaw);
    if (panelRuntimeEntriesById[panelId]) return panelId;
    logSessionDiag("panel_write_rejected_unknown_panel", {
      panelId,
      reason: "unknown_panel_id",
    }, {
      throttleMs: 1000,
      throttleKey: `panel_write_rejected_unknown_panel:${panelId}`,
    });
    return null;
  }

  function resolvePanelWriteSessionSnapshot(panelId: string): WriteSessionSnapshot | undefined {
    if (!panelId) return undefined;
    const entry = panelRuntimeEntriesById[panelId];
    const snapshot = entry?.snapshot;
    if (!snapshot) return undefined;
    const sessionId = String(snapshot.selectedSessionId || "").trim();
    if (!sessionId) {
      logSessionDiag("panel_write_missing_session_snapshot", {
        panelId,
      }, {
        throttleMs: 1000,
        throttleKey: `panel_write_missing_session_snapshot:${panelId}`,
      });
      return undefined;
    }
    const directory = String(snapshot.selectedDirectoryPath || "").trim() || normalizedLlmDirectoryForRequest();
    const threadId = isKnownCodexThreadId(sessionId) ? sessionId : "";
    logSessionDiag("panel_write_session_snapshot_resolved", {
      panelId,
      sessionId,
      threadId: threadId || undefined,
      directory,
      knownCodexThreadId: isKnownCodexThreadId(sessionId),
    }, {
      throttleMs: 0,
      throttleKey: `panel_write_session_snapshot_resolved:${panelId}:${Date.now()}`,
    });
    return {
      backendId: String(snapshot.backendId || llmBackend || "codex").trim() || "codex",
      sessionId,
      threadId,
      directory,
      directoryDisplayName: String(snapshot.selectedDirectoryDisplayName || "").trim(),
      sessionTitle: String(snapshot.selectedSessionTitle || "").trim(),
      modelRef: normalizeModelRef(snapshot.modelRef),
      reasoningEffort: String(snapshot.reasoningEffort || "").trim(),
      serviceTier: snapshot.serviceTier || "default",
      source: `panel_runtime_snapshot:panel=${panelId}`,
    };
  }

  async function sendReplyRequest(
    transcriptOverride?: string,
    options?: SendReplyOptions
  ) {
    endNetworkUsageIdleObservation("send_action");
    const requestPanelId = normalizeRuntimePanelId(options?.panelId);
    const requestSessionSnapshot = options?.sessionSnapshot;
    logSessionDiag("reply_send_requested", {
      panelId: requestPanelId,
      transcriptChars: typeof transcriptOverride === "string" ? transcriptOverride.trim().length : null,
      hasSttMeta: !!options?.sttMeta,
      hasSessionSnapshot: !!requestSessionSnapshot,
      requestSessionId: String(requestSessionSnapshot?.sessionId || "").trim() || undefined,
      requestThreadId: String(requestSessionSnapshot?.threadId || "").trim() || undefined,
      requestDirectory: String(requestSessionSnapshot?.directory || "").trim() || undefined,
    }, { throttleMs: 0 });
    const resolvedPanelId = resolveWritePanelId(options?.panelId);
    if (!resolvedPanelId) {
      showChatBottomToast("assistant", "不明なパネルIDのため送信を中止しました。");
      return;
    }
    const panelSessionSnapshot = resolvePanelWriteSessionSnapshot(resolvedPanelId);
    if (!panelSessionSnapshot && !options?.sessionSnapshot) {
      showChatBottomToast("assistant", "パネルのセッション情報が未同期です。少し待ってから再送してください。");
      return;
    }
    const nextOptions = {
      ...options,
      panelId: resolvedPanelId,
      sessionSnapshot: options?.sessionSnapshot || panelSessionSnapshot,
    };
    const effectiveSnapshot = nextOptions.sessionSnapshot;
    logSessionDiag("reply_send_dispatch_to_guard", {
      panelId: resolvedPanelId,
      hasSessionSnapshot: !!effectiveSnapshot,
      sessionId: String(effectiveSnapshot?.sessionId || "").trim() || undefined,
      threadId: String(effectiveSnapshot?.threadId || "").trim() || undefined,
      directory: String(effectiveSnapshot?.directory || "").trim() || undefined,
      source: String(effectiveSnapshot?.source || "").trim() || undefined,
    }, { throttleMs: 0 });
    await sendReplyRequestWithSessionGuard(transcriptOverride, nextOptions);
  }

  async function cancelCodexTurnRequest(options?: { panelId?: string; threadId?: string }) {
    await cancelCodexTurnRequestGuarded(options);
  }

  function suspendCodexTurnRequestForSessionSwitch(options?: { panelId?: string }) {
    return suspendCodexTurnRequestForSessionSwitchGuarded(options);
  }

  async function sendReplyTranscript(
    transcriptOverride?: string,
    options?: SendReplyOptions
  ) {
    const resolvedPanelId = resolveWritePanelId(options?.panelId);
    if (!resolvedPanelId) {
      showChatBottomToast("assistant", "不明なパネルIDのため送信を中止しました。");
      return;
    }
    const panelSessionSnapshot = resolvePanelWriteSessionSnapshot(resolvedPanelId);
    if (!panelSessionSnapshot && !options?.sessionSnapshot) {
      showChatBottomToast("assistant", "パネルのセッション情報が未同期です。少し待ってから再送してください。");
      return;
    }
    const effectiveOptions = {
      ...options,
      panelId: resolvedPanelId,
      sessionSnapshot: options?.sessionSnapshot || panelSessionSnapshot,
    };
    await sendReplyRequest(transcriptOverride, effectiveOptions);
  }

  const {
    openDrawer,
    closeDrawer,
    openSettingsScreen,
    openCloudflareTunnelMonitorScreen,
    openSkiaBoardScreen,
    changeLlmDirectory,
    saveRunnerToken,
    clearCloudflareAccessCredentials,
    applyCloudflareRunnerPairing,
    selectCodexApprovalPolicy,
    openModelSelect,
    openThinkSelect,
    selectModel,
    selectThinkOption,
    reloadSelectedSessionFromContext,
    goDirectoryParentFromContext,
    goDirectoryRootFromContext,
    selectCurrentDirectoryFromContext,
    openDirectoryEntryFromContext,
    resumeWaitingApprovalSessionFromContext,
    renameSelectedDirectoryFromContext,
    renameSelectedSessionTitleFromContext,
    selectSessionMarkerColorFromContext,
    removeSelectedDirectoryFromContext,
    stopLlmTurnFromComposerContext,
    stopWaveformPlaybackFromVisualContext,
    loadCodexAuthProfilesFromContext,
    switchCodexAuthProfileFromContext,
    loadVoicesFromSettingsContext,
    decreaseTtsSpeedFromSettingsContext,
    increaseTtsSpeedFromSettingsContext,
    selectVoiceIdFromSettingsContext,
  } = useAppContextActions({
    drawerOpen, runnerUrl, cloudflareRunnerUrl, localRunnerUrl,
    defaultLlmDirectory: DEFAULT_LLM_DIRECTORY,
    directoryExplorerParentPath,
    directoryExplorerRootPath,
    directoryExplorerPath,
    selectedRegisteredDirectory,
    ttsSpeed,
    ttsProvider,
    llmBackend,
    modelOptions,
    modelRef,
    modelBackendLocked: conversationMessages.length > 0 || selectedLlmSessionMaterialized,
    setDrawerOpen,
    setActiveScreen,
    setRunnerUrl,
    selectLlmDirectory,
    setRunnerToken,
    retryRunnerWsConnection,
    setCloudflareAccessClientId,
    setCloudflareAccessClientSecret,
    setCloudflareRunnerUrl,
    setLocalRunnerUrl,
    setLocalRunnerCertificate,
    setCodexApprovalPolicy,
    setModelSelectOpen,
    setThinkSelectOpen,
    setModelRef,
    setLlmBackend,
    setReasoningEffort,
    reloadActiveSession,
    loadDirectoryExplorer,
    upsertRegisteredDirectory,
    setDirectorySelectOpen,
    resumeWaitingApprovalForActiveSession,
    renameRegisteredDirectory,
    setSelectedSessionTitleOverride,
    setSelectedSessionMarkerColor,
    removeRegisteredDirectory,
    cancelCodexTurnRequest,
    stopWaveformPlayback,
    refreshCodexAuthProfiles,
    switchCodexAuthProfile,
    loadVoices,
    setTtsSpeedWithSync,
    setSelectedVoiceIdByProvider,
  });
  useEffect(() => {
    if (!approvalDialog) return;
    closeDrawer();
    setComposerInputFocused(false);
    setSlashCommandSelectOpen(false);
    setModelSelectOpen(false);
    setDirectorySelectOpen(false);
    setThinkSelectOpen(false);
  }, [approvalDialog, closeDrawer]);
  const sendReplyRequestForPanelWithTranscriptFromContext = useCallback((
    panelId: string,
    transcriptRaw: string
  ) => {
    const panel = normalizeRuntimePanelId(panelId);
    const transcriptValue = String(transcriptRaw || "").trim();
    if (!transcriptValue) return Promise.resolve();
    logSessionDiag("panel_send_request_with_transcript_triggered", {
      panelId: panel,
      transcriptChars: transcriptValue.length,
      route: "sendReplyRequestForPanelWithTranscript",
    }, { throttleMs: 0 });
    return sendReplyRequest(transcriptValue, { panelId: panel });
  }, [sendReplyRequest]);
  const sendReplyTranscriptForPanelFromContext = useCallback((panelId: string, transcriptOverride?: string, options?: SendReplyOptions) => {
    const panel = normalizeRuntimePanelId(panelId);
    const transcriptChars = typeof transcriptOverride === "string"
      ? transcriptOverride.trim().length
      : null;
    logSessionDiag("panel_send_transcript_triggered", {
      panelId: panel,
      transcriptChars,
      route: "sendReplyTranscriptForPanel",
    }, { throttleMs: 0 });
    return sendReplyTranscript(transcriptOverride, { ...options, panelId: panel });
  }, [sendReplyTranscript]);
  const cancelReplyRequestForPanelFromContext = useCallback((panelId: string, threadId: string) => {
    const panel = normalizeRuntimePanelId(panelId);
    const thread = String(threadId || "").trim();
    logSessionDiag("panel_cancel_triggered", {
      panelId: panel,
      threadId: thread || undefined,
      route: "cancelReplyRequestForPanel",
    }, { throttleMs: 0 });
    if (!thread) return;
    void cancelCodexTurnRequest({ panelId: panel, threadId: thread });
  }, [cancelCodexTurnRequest]);
  const selectedDirectoryPathForConversationContext = normalizedLlmDirectoryForRequest();
  const appShellContextValue = useAppShellContextValue({
    unreadCount: sessionNotificationLifecycle.unreadCount,
    activeScreen,
    drawerOpen,
    setActiveScreen,
    setDrawerOpen,
    openDrawer,
    closeDrawer,
    openSettingsScreen,
    openSkiaBoardScreen,
    openCloudflareTunnelMonitorScreen,
  });
  const appSettingsContextValue = useAppSettingsContextValue({
    runnerUrl,
    llmBackend,
    llmDirectory,
    runnerToken,
    cloudflareAccessClientId,
    cloudflareAccessEnabled,
    cloudflareRunnerUrl,
    localRunnerUrl,
    codexApprovalPolicy,
    selectedModelLabel,
    modelRef,
    reasoningEffort,
    modelOptions,
    titleModelId,
    titleReasoningEffort,
    selectTitleSettings: changeTitleSettings,
    thinkOptions: THINK_OPTIONS,
    ttsProvider,
    voicesLoading,
    filteredVoices,
    ttsSpeedInput,
    ttsSpeed,
    lightweightTtsOnCellular,
    voiceFilter,
    selectedVoiceId,
    autoReplyAfterStt,
    autoBargeInEnabled,
    autoSpeakerPriorityEnabled,
    autoSpeakAfterReply,
    faceIdRequiredForApproval,
    toolAutoApprovalRuleCount: Object.keys(toolAutoApprovalMap).length,
    changeCloudflareRunnerUrl: (value: string) => {
      if (value === cloudflareRunnerUrl) return;
      void saveRunnerToken("").then(() => clearCloudflareAccessCredentials())
        .then(() => setCloudflareRunnerUrl(value))
        .catch(() => Alert.alert("接続先を変更できません", "認証情報を消去できませんでした。再度お試しください。"));
    },
    changeLocalRunnerUrl: (value: string) => {
      if (value === localRunnerUrl) return;
      void saveRunnerToken("").then(() => clearCloudflareAccessCredentials()).then(() => setLocalRunnerUrl(value))
        .catch(() => Alert.alert("接続先を変更できません", "認証情報を消去できませんでした。再度お試しください。"));
    },
    changeLlmDirectory,
    saveRunnerToken,
    clearCloudflareAccessCredentials,
    applyCloudflareRunnerPairing,
    selectCodexApprovalPolicy,
    loadVoices: loadVoicesFromSettingsContext,
    changeTtsSpeedInput: setTtsSpeedInput,
    commitTtsSpeedInput,
    decreaseTtsSpeed: decreaseTtsSpeedFromSettingsContext,
    increaseTtsSpeed: increaseTtsSpeedFromSettingsContext,
    changeVoiceFilter: setVoiceFilter,
    selectVoiceId: selectVoiceIdFromSettingsContext,
    selectTtsProvider: setTtsProvider,
    toggleLightweightTtsOnCellular: setLightweightTtsOnCellular,
    toggleAutoReplyAfterStt: setAutoReplyAfterStt,
    toggleAutoBargeInEnabled: setAutoBargeInEnabled,
    toggleAutoSpeakerPriorityEnabled: setAutoSpeakerPriorityEnabled,
    toggleAutoSpeakAfterReply: setAutoSpeakAfterReply,
    toggleFaceIdRequiredForApproval: setFaceIdRequiredForApproval,
    exportSettingsJson,
    importSettingsJson,
    clearToolAutoApprovals,
    openModelSelect,
    openThinkSelect,
    modelSelectOpen,
    thinkSelectOpen,
    setModelSelectOpen,
    setThinkSelectOpen,
    selectModel,
    selectThinkOption,
  });
  const renameDirectoryForPathFromContext = useCallback((directoryPathRaw: string, nextDisplayName: string) => {
    const directoryPath = parseLlmDirectory(directoryPathRaw);
    const directory = registeredDirectories.find((item) => parseLlmDirectory(item.path) === directoryPath);
    if (!directory) return;
    renameRegisteredDirectory(directory.id, nextDisplayName);
  }, [registeredDirectories]);
  const renameSessionTitleForSessionFromContext = useCallback((sessionId: string, nextTitle: string, backendId?: string) => {
    setSessionTitleOverrideForSession(sessionId, nextTitle, backendId);
  }, [llmBackend, mutateRunnerClientState]);
  const selectSessionMarkerColorForSessionFromContext = useCallback((
    sessionId: string,
    nextMarkerColor: RegisteredDirectoryEntry["markerColor"],
    backendId?: string
  ) => {
    setSessionMarkerColorForSession(sessionId, nextMarkerColor, backendId);
  }, [llmBackend, mutateRunnerClientState]);
  const removeDirectoryForPathFromContext = useCallback((directoryPathRaw: string) => {
    const directoryPath = parseLlmDirectory(directoryPathRaw);
    const directory = registeredDirectories.find((item) => parseLlmDirectory(item.path) === directoryPath);
    if (!directory) return;
    removeRegisteredDirectory(directory.id);
  }, [registeredDirectories]);
  const loadSessionChildrenFromContext = useCallback((sessionId: string, directoryPath: string) => (
    loadSessionChildTreesForSessions([sessionId], directoryPath)
  ), [loadSessionChildTreesForSessions]);
  const openSessionHistoryEntryFromContext = useCallback((params: {
    backendId?: string;
    sessionId: string;
    source: LlmSessionSource;
    directory: string;
  }) => {
    const sessionId = parseOptionalSessionId(params.sessionId);
    if (!sessionId) return;
    void selectSpecificLlmSession(sessionId, {
      backendId: params.backendId,
      source: params.source || "all",
      directory: params.directory,
    });
  }, [selectSpecificLlmSession]);
  const selectedSessionIdForExecutionStatus = parseOptionalSessionId(
    selectedLlmSessionId || llmConversationSessionIdRef.current
  );
  const selectedSessionExecutionStatusType = deriveSessionExecutionStatusType({
    threadStatusType: selectedThreadStatusType,
    isResponding: replyLoading,
    isCompactRunning: isCodexCompactRunning(selectedSessionIdForExecutionStatus),
  });
  const conversationContextValue = useConversationContextValue({
    conversationMessages,
    llmSessionRestoreLoading,
    selectedSessionExecutionFact,
    selectedThreadStatusType: selectedSessionExecutionStatusType,
    selectedSessionWaitingApproval,
    waitingApprovalResumeLoading,
    waitingApprovalResumeStatusText,
    directorySelectOpen,
    selectedDirectoryLabel: selectedDirectoryPathForConversationContext,
    directoryExplorerPathLabel: directoryExplorerPath || "-",
    directoryExplorerHasParent: Boolean(directoryExplorerParentPath),
    directoryExplorerLoading,
    directoryExplorerError,
    directoryExplorerEntries,
    llmSessionRestoreError,
    registeredDirectories,
    directorySessionsById,
    directorySessionSync,
    sessionTitleOverridesById,
    sessionNotesById,
    saveSessionNote,
    sessionMarkerColorsById,
    selectedLlmSessionId,
    selectedLlmSessionMaterialized,
    hasSelectedDirectory: hasSelectedRegisteredDirectory,
    selectedDirectoryDisplayName,
    selectedSessionMarkerColor,
    selectedSessionTitle: selectedSessionHeaderTitle,
    selectedDirectoryPath: selectedDirectoryPathForConversationContext,
    reply,
    transcript,
    systemPrompt,
    canSend,
    replyLoading,
    startNewSession,
    setDirectorySelectOpen,
    goDirectoryParent: goDirectoryParentFromContext,
    goDirectoryRoot: goDirectoryRootFromContext,
    selectCurrentDirectory: selectCurrentDirectoryFromContext,
    openDirectoryEntry: openDirectoryEntryFromContext,
    formatSessionUpdatedAt,
    ensureRegisteredDirectorySessions,
    refreshRegisteredDirectorySessions,
    loadSessionChildren: loadSessionChildrenFromContext,
    watchSessionChildren: watchSessionChildTreesForSessions,
    openSessionHistoryEntry: openSessionHistoryEntryFromContext,
    markSessionRead: markSessionReadFromContext,
    markSessionReadManually: markSessionRead,
    markSelectedSessionUnread: markSelectedSessionUnreadFromContext,
    reloadSelectedSession: reloadSelectedSessionFromContext,
    resumeWaitingApprovalSession: resumeWaitingApprovalSessionFromContext,
    renameSelectedDirectory: renameSelectedDirectoryFromContext,
    renameSelectedSessionTitle: renameSelectedSessionTitleFromContext,
    selectSelectedSessionMarkerColor: selectSessionMarkerColorFromContext,
    removeSelectedDirectory: removeSelectedDirectoryFromContext,
    renameDirectoryForPath: renameDirectoryForPathFromContext,
    renameSessionTitleForSession: renameSessionTitleForSessionFromContext,
    selectSessionMarkerColorForSession: selectSessionMarkerColorForSessionFromContext,
    removeDirectoryForPath: removeDirectoryForPathFromContext,
    markSessionUnread,
    showChatBottomToast,
    setTranscript,
    setSystemPrompt,
    sendReplyRequest: () => {
      void sendReplyRequest();
    },
    sendReplyTranscript,
    sendReplyRequestForPanelWithTranscript: sendReplyRequestForPanelWithTranscriptFromContext,
    sendReplyTranscriptForPanel: sendReplyTranscriptForPanelFromContext,
    cancelReplyRequestForPanel: cancelReplyRequestForPanelFromContext,
    cancelCodexQueuedTurnForMessage,
    logSessionDiag,
  });
  const {
    beginPanelHydration,
    invalidatePanelHydration,
  } = usePanelHydrationGuard();
  useEffect(() => {
    panelRuntimeEntriesByIdRef.current = panelRuntimeEntriesById;
  }, [panelRuntimeEntriesById]);
  useDirectoryIdentityReconciliation({
    settingsLoaded,
    auxServerBaseUrl,
    runnerToken,
    selectedDirectory: normalizedLlmDirectoryForRequest(),
    registeredDirectories,
    setSelectedDirectory: setLlmDirectory,
    setRegisteredDirectories,
    mutateClientState: mutateRunnerClientState,
    setExpandedDirectoryIds,
    prepareDirectorySessionTargetChange,
    setGitChangedFilesByDirectory,
    setPanelRuntimeEntriesById,
    llmSessionDirectoryRef,
    gitChangedFilesByDirectoryRef,
    gitChangedFilesRefreshInFlightRef,
    directoryIdentityGenerationRef,
  });
  const createPanelRuntimeSnapshot = useCallback((
    panelIdRaw: string,
    baseSnapshot: PanelRuntimeSnapshot,
    patch: PanelRuntimeSnapshotPatch = {}
  ): PanelRuntimeSnapshot => {
    // backendIdはbuildPanelRuntimeSnapshotのpatch優先・base維持に委ねる。
    // selectedSessionId変更時にグローバルllmBackendへ戻すと、local draftが
    // native session IDへ確定した瞬間にpanel固有Providerが失われる。
    // Backend切替が必要な入口(新規チャット・履歴hydrate・model選択)は
    // patch.backendIdを明示する。
    return buildPanelRuntimeSnapshot({
      panelId: panelIdRaw,
      base: baseSnapshot,
      patch,
      isCompactRunning: isCodexCompactRunning,
    });
  }, [isCodexCompactRunning]);
  const createEmptyPanelRuntimeSnapshot = useCallback((panelIdRaw: string): PanelRuntimeSnapshot => ({
    panelId: normalizeRuntimePanelId(panelIdRaw),
    backendId: String(llmBackend || "codex").trim() || "codex",
    selectedSessionId: "",
    sessionMaterialized: false,
    selectedDirectoryPath: normalizedLlmDirectoryForRequest(),
    selectedDirectoryDisplayName: String(selectedDirectoryDisplayName || "").trim(),
    selectedSessionTitle: "（ユーザーメッセージなし）",
    selectedSessionUpdatedAt: "",
    selectedSessionMarkerColor: "none",
    selectedThreadStatusType: "unknown",
    modelRef: normalizeModelRef(modelRef),
    reasoningEffort: String(reasoningEffort || "").trim(),
    contextUsedPct: null,
    isResponding: false,
    isHydrating: false,
    inheritedConversationMessages: [],
    conversationMessages: [],
    scrollOffsetY: 0,
    scrollViewportHeight: 0,
    scrollNearBottom: true,
    ttsPlaybackMessageId: "",
  }), [
    llmBackend,
    modelRef,
    normalizedLlmDirectoryForRequest,
    reasoningEffort,
    selectedDirectoryDisplayName,
  ]);
  const {
    applyActive: applyLateActiveSessionLiveState,
    applyPanel: applyLatePanelSessionLiveState,
  } = useSessionLiveStateController({
    settingsLoaded,
    selectedSessionId: selectedLlmSessionId,
    codexWsUrl,
    runnerToken,
    backendId: llmBackend,
    runnerWebSocketManager,
    resolveBackendId: (sessionId) => (
      resolveSessionHistoryContextRef.current(sessionId)?.backendId || ""
    ),
    activeSessionId: () => parseOptionalSessionId(
      selectedLlmSessionIdRef.current || llmConversationSessionIdRef.current
    ),
    conversationMessagesRef,
    panelEntriesRef: panelRuntimeEntriesByIdRef,
    applyRestoredRuntime: applyRestoredSessionRuntimeFromMessages,
    hasOwnedRequest: hasInFlightReplyRequestForThread,
    getRuntime: getConversationRuntimeSnapshot,
    upsertRuntime: upsertConversationRuntimeSnapshot,
    setPanelEntries: setPanelRuntimeEntriesById,
    createPanelSnapshot: createPanelRuntimeSnapshot,
    setActiveResponding: () => {
      const wasResponding = replyLoadingRef.current;
      setReplyLoadingWithRef(false);
      if (wasResponding) {
        finishLlmRequest("completed", "thread status probe completed");
      }
    },
    setActiveThreadStatus: setSelectedThreadStatusType,
    startRelay: startCodexRelayObserverForSession,
    onLiveStateNotRunning: handleLateLiveStateNotRunning,
    log: logSessionDiag,
  });
  const activeConversationSnapshot = useMemo<PanelRuntimeSnapshot>(() => ({
    panelId: "",
    backendId: String(llmBackend || "codex").trim() || "codex",
    selectedSessionId: String(selectedLlmSessionId || "").trim(),
    sessionMaterialized: selectedLlmSessionMaterialized,
    selectedDirectoryPath: normalizedLlmDirectoryForRequest(),
    selectedDirectoryDisplayName: String(selectedDirectoryDisplayName || "").trim(),
    selectedSessionTitle: String(selectedSessionHeaderTitle || "").trim(),
    selectedSessionUpdatedAt: String(conversationMessages[conversationMessages.length - 1]?.at || "").trim(),
    selectedSessionMarkerColor,
    selectedThreadStatusType: selectedSessionExecutionStatusType,
    modelRef: normalizeModelRef(modelRef),
    reasoningEffort: String(reasoningEffort || "").trim(),
    contextUsedPct: chatContextUsedPct,
    isResponding: replyLoading,
    isHydrating: false,
    requestStartedAtMs: replyLoading && llmRequestStartedAtRef.current > 0
      ? llmRequestStartedAtRef.current
      : undefined,
    inheritedConversationMessages: [],
    conversationMessages,
    scrollOffsetY: chatScrollOffsetY,
    scrollViewportHeight: chatViewportHeight,
    scrollNearBottom: chatNearBottomRef.current,
    ttsPlaybackMessageId,
  }), [
    chatContextUsedPct,
    chatScrollOffsetY,
    chatViewportHeight,
    conversationMessages,
    llmDirectory,
    llmBackend,
    modelRef,
    reasoningEffort,
    replyLoading,
    selectedDirectoryDisplayName,
    selectedSessionMarkerColor,
    selectedSessionExecutionStatusType,
    selectedLlmSessionId,
    selectedLlmSessionMaterialized,
    selectedSessionHeaderTitle,
    ttsPlaybackMessageId,
  ]);
  useEffect(() => {
    const selectedSessionId = String(activeConversationSnapshot.selectedSessionId || "").trim();
    if (!selectedSessionId) return;
    upsertConversationRuntimeSnapshot({
      sessionId: selectedSessionId,
      conversationMessages: activeConversationSnapshot.conversationMessages,
      contextUsedPct: activeConversationSnapshot.contextUsedPct,
      isResponding: activeConversationSnapshot.isResponding,
      selectedThreadStatusType: activeConversationSnapshot.selectedThreadStatusType,
    });
  }, [
    activeConversationSnapshot.conversationMessages,
    activeConversationSnapshot.contextUsedPct,
    activeConversationSnapshot.isResponding,
    activeConversationSnapshot.selectedSessionId,
    activeConversationSnapshot.selectedThreadStatusType,
    upsertConversationRuntimeSnapshot,
  ]);
  const projectConversationRuntimeToPanelSnapshot = useCallback((
    panelIdRaw: string,
    baseSnapshot: PanelRuntimeSnapshot
  ) => {
    const sessionId = String(baseSnapshot.selectedSessionId || "").trim();
    if (!sessionId) return baseSnapshot;
    const runtimeSnapshot = getConversationRuntimeSnapshot(sessionId);
    if (!runtimeSnapshot) return baseSnapshot;
    const runtimeRequestStartedAtMs = runtimeSnapshot.isResponding &&
      runtimeSnapshot.request &&
      isConversationRuntimeRequestResponding(runtimeSnapshot.request) &&
      runtimeSnapshot.request.startedAtMs > 0
      ? runtimeSnapshot.request.startedAtMs
      : undefined;
    return createPanelRuntimeSnapshot(panelIdRaw, baseSnapshot, {
      conversationMessages: runtimeSnapshot.conversationMessages,
      contextUsedPct: runtimeSnapshot.contextUsedPct,
      isResponding: runtimeSnapshot.isResponding,
      requestStartedAtMs: runtimeRequestStartedAtMs,
      runtimeStatus: runtimeSnapshot.request?.status || "",
      runtimeStatusDetail: runtimeSnapshot.request?.statusDetail || "",
      runtimeActivityTrail: runtimeSnapshot.activityTrail,
      selectedThreadStatusType: runtimeSnapshot.selectedThreadStatusType,
    });
  }, [createPanelRuntimeSnapshot, getConversationRuntimeSnapshot]);
  useEffect(() => {
    setPanelRuntimeEntriesById((prev) => {
      let changed = false;
      const next: Record<string, PanelRuntimeEntry> = { ...prev };
      for (const [panelId, entry] of Object.entries(prev)) {
        if (!entry.snapshot) continue;
        const snapshotSessionId = parseOptionalSessionId(entry.snapshot.selectedSessionId);
        const entrySessionId = parseOptionalSessionId(entry.sessionId);
        const candidateSessionIds = [snapshotSessionId, entrySessionId].filter((id, index, source) => (
          !!id && source.indexOf(id) === index
        ));
        if (candidateSessionIds.length <= 0) continue;
        let overrideTitle = "";
        for (const candidateSessionId of candidateSessionIds) {
          const value = formatLlmSessionDisplayTitle(runnerSessionValue(sessionTitleOverridesById, entry.snapshot.backendId, candidateSessionId));
          if (!value) continue;
          overrideTitle = value;
          break;
        }
        const fallbackTitle = deriveSessionTitleFromConversationMessages(entry.snapshot.conversationMessages);
        const expectedTitle = overrideTitle || fallbackTitle;
        let expectedMarkerColor: RegisteredDirectoryEntry["markerColor"] = "none";
        for (const candidateSessionId of candidateSessionIds) {
          const value = parseDirectoryMarkerColor(runnerSessionValue(sessionMarkerColorsById, entry.snapshot.backendId, candidateSessionId));
          if (value === "none") continue;
          expectedMarkerColor = value;
          break;
        }
        if (
          expectedTitle === entry.snapshot.selectedSessionTitle &&
          expectedMarkerColor === entry.snapshot.selectedSessionMarkerColor
        ) {
          continue;
        }
        next[panelId] = {
          ...entry,
          snapshot: {
            ...entry.snapshot,
            selectedSessionTitle: expectedTitle,
            selectedSessionMarkerColor: expectedMarkerColor,
          },
        };
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [sessionMarkerColorsById, sessionTitleOverridesById]);
  const clearPanelSnapshot = useCallback((panelIdRaw: string) => {
    const panelId = normalizeRuntimePanelId(panelIdRaw);
    if (!panelId) return;
    invalidatePanelHydration(panelId);
    setPanelAutoSpeechOpen(panelId, false);
    setPanelRuntimeEntriesById((prev) => {
      if (!prev[panelId]) return prev;
      const next = { ...prev };
      delete next[panelId];
      return next;
    });
    logSessionDiag("panel_runtime_snapshot_cleared", {
      panelId,
    }, {
      throttleMs: 0,
      throttleKey: `panel_runtime_snapshot_cleared:${panelId}:${Date.now()}`,
    });
  }, [invalidatePanelHydration, logSessionDiag, setPanelAutoSpeechOpen]);
  const resolvePanelSnapshotForDisplay = useCallback((panelIdRaw: string): PanelRuntimeSnapshot => {
    const panelId = normalizeRuntimePanelId(panelIdRaw);
    const entry = panelRuntimeEntriesById[panelId];
    if (entry?.snapshot) {
      return projectConversationRuntimeToPanelSnapshot(panelId, entry.snapshot);
    }
    return createEmptyPanelRuntimeSnapshot(panelId);
  }, [createEmptyPanelRuntimeSnapshot, panelRuntimeEntriesById, projectConversationRuntimeToPanelSnapshot]);
  const getPanelRuntimePreview = useCallback((panelIdRaw: string) => {
    const base = panelRuntimeEntriesById[normalizeRuntimePanelId(panelIdRaw)]?.snapshot;
    const runtime = getConversationRuntimePreview(base?.selectedSessionId);
    return {
      selectedSessionId: base?.selectedSessionId || "",
      selectedSessionUpdatedAt: base?.selectedSessionUpdatedAt || "",
      isHydrating: base?.isHydrating || false,
      isResponding: runtime?.isResponding ?? base?.isResponding ?? false,
      lastMessageContent: runtime?.lastMessageContent
        ?? base?.conversationMessages[base.conversationMessages.length - 1]?.content ?? "",
      messageCount: runtime?.messageCount ?? base?.conversationMessages.length ?? 0,
      runtimeActivityTrail: runtime?.activityTrail ?? [...(base?.runtimeActivityTrail || [])],
    };
  }, [getConversationRuntimePreview, panelRuntimeEntriesById]);
  const startNewPanelSession = usePanelNewSessionController({
    registeredDirectories,
    normalizedLlmDirectoryForRequest,
    normalizeRuntimePanelId,
    resolvePanelSnapshotForDisplay,
    createEmptyPanelRuntimeSnapshot,
    createPanelRuntimeSnapshot,
    setSessionMarkerColorForSession,
    upsertConversationRuntimeSnapshot,
    setPanelRuntimeEntriesById,
    invalidatePanelHydration,
    logSessionDiag,
  });
  const copyPanelSnapshot = useCallback((sourcePanelIdRaw: string, targetPanelIdRaw: string) => {
    const sourcePanelId = normalizeRuntimePanelId(sourcePanelIdRaw);
    const targetPanelId = normalizeRuntimePanelId(targetPanelIdRaw);
    if (!targetPanelId) return;
    invalidatePanelHydration(targetPanelId);
    const sourceSnapshot = resolvePanelSnapshotForDisplay(sourcePanelId);
    // コピー先(ポップアップ等)にはhydrate完了を書き込む経路が無いため、
    // isHydratingを引き継ぐとスケルトン表示のまま固着する。コピー時点の内容を
    // 確定表示として扱う。
    const copiedSnapshot = createPanelRuntimeSnapshot(targetPanelId, sourceSnapshot, {
      isHydrating: false,
    });
    const copiedLastMessage = copiedSnapshot.conversationMessages.length > 0
      ? copiedSnapshot.conversationMessages[copiedSnapshot.conversationMessages.length - 1]
      : null;
    setPanelRuntimeEntriesById((prev) => ({
      ...prev,
      [targetPanelId]: {
        sessionId: copiedSnapshot.selectedSessionId,
        snapshot: copiedSnapshot,
      },
    }));
    logSessionDiag("panel_runtime_copy_snapshot", {
      sourcePanelId,
      targetPanelId,
      sessionId: copiedSnapshot.selectedSessionId || undefined,
      directory: copiedSnapshot.selectedDirectoryPath || undefined,
      messageCount: copiedSnapshot.conversationMessages.length,
      lastMessageId: String(copiedLastMessage?.id || "").trim(),
      lastMessageRole: String(copiedLastMessage?.role || "").trim(),
      lastMessageContentLength: String(copiedLastMessage?.content || "").length,
      lastMessagePreview: String(copiedLastMessage?.content || "").slice(0, 80),
    }, { throttleMs: 0 });
  }, [createPanelRuntimeSnapshot, invalidatePanelHydration, resolvePanelSnapshotForDisplay]);
  const updatePanelSettings = useCallback((
    panelIdRaw: string,
    settings: { backendId?: string; modelRef?: string; reasoningEffort?: string; serviceTier?: string }
  ) => {
    const panelId = normalizeRuntimePanelId(panelIdRaw);
    if (!panelId) return;
    const nextModelRef = normalizeModelRef(settings?.modelRef);
    const nextBackendId = String(settings?.backendId || "").trim();
    const nextReasoningEffort = String(settings?.reasoningEffort || "").trim();
    if (!nextBackendId && !nextModelRef && !nextReasoningEffort && !settings.serviceTier) return;
    const baseSnapshot = resolvePanelSnapshotForDisplay(panelId);
    const nextSnapshot = createPanelRuntimeSnapshot(panelId, baseSnapshot, {
      panelId,
      backendId: nextBackendId || String(baseSnapshot.backendId || llmBackend).trim() || "codex",
      modelRef: nextModelRef || normalizeModelRef(baseSnapshot.modelRef),
      reasoningEffort: nextReasoningEffort || String(baseSnapshot.reasoningEffort || "").trim(),
      serviceTier: settings.serviceTier ?? baseSnapshot.serviceTier,
      settingsRevision: (baseSnapshot.settingsRevision ?? 0) + 1,
    });
    const selectedSessionId = String(nextSnapshot.selectedSessionId || "").trim();
    const syncedPanelIds: string[] = [];
    setPanelRuntimeEntriesById((prev) => {
      const next: Record<string, PanelRuntimeEntry> = {
        ...prev,
        [panelId]: {
          sessionId: selectedSessionId,
          snapshot: nextSnapshot,
        },
      };
      if (selectedSessionId) {
        for (const [entryPanelId, entry] of Object.entries(prev)) {
          if (entryPanelId === panelId || !entry.snapshot) continue;
          const entrySessionId = String(entry.snapshot.selectedSessionId || entry.sessionId || "").trim();
          if (entrySessionId !== selectedSessionId) continue;
          next[entryPanelId] = {
            ...entry,
            sessionId: entry.sessionId || selectedSessionId,
            snapshot: {
              ...entry.snapshot,
              backendId: nextSnapshot.backendId,
              modelRef: nextSnapshot.modelRef,
              reasoningEffort: nextSnapshot.reasoningEffort,
              serviceTier: nextSnapshot.serviceTier,
              settingsRevision: (entry.snapshot.settingsRevision ?? 0) + 1,
            },
          };
          syncedPanelIds.push(entryPanelId);
        }
      }
      return next;
    });
    logSessionDiag("panel_runtime_settings_updated", {
      panelId,
      sessionId: selectedSessionId || undefined,
      backendId: nextSnapshot.backendId,
      modelRef: nextSnapshot.modelRef,
      reasoningEffort: nextSnapshot.reasoningEffort,
      syncedSameSessionPanelIds: syncedPanelIds,
    }, { throttleMs: 0 });
  }, [createPanelRuntimeSnapshot, llmBackend, logSessionDiag, resolvePanelSnapshotForDisplay]);
  const getPanelConversationMessagesForCodex = useCallback((panelIdRaw: string): ConversationMessage[] => {
    const panelId = normalizeRuntimePanelId(panelIdRaw);
    const snapshot = resolvePanelSnapshotForDisplay(panelId);
    return cloneConversationMessages(snapshot.conversationMessages);
  }, [cloneConversationMessages, resolvePanelSnapshotForDisplay]);
  const getVisibleSessionIdForPanelWrite = useCallback(() => (
    selectedLlmSessionIdRef.current || selectedLlmSessionId || llmConversationSessionIdRef.current
  ), [selectedLlmSessionId]);
  // setReplyLoadingWithRefは関数宣言で毎レンダー同一性が変わるため、refを介して安定化する。
  setReplyLoadingWithRefDelegateRef.current = setReplyLoadingWithRef;
  const setVisibleReplyLoadingForPanelWrite = useCallback((next: boolean) => {
    setReplyLoadingWithRefDelegateRef.current(next);
  }, []);
  // パネル書込は書込対象セッションが表示中セッションと一致する場合、トップレベルの会話表示state
  // (conversationMessages / replyLoading / selectedThreadStatusType / contextUsedPct)へも伝播する。
  // 伝播しないとアクティブ会話stateが古いまま activeConversationSnapshot 同期に巻き戻され、
  // /compact 開始メッセージのようなローカル追記が表示から消える。
  const { setPanelConversationMessagesForCodex } = usePanelConversationWriteController({
    resolvePanelSnapshotForDisplay,
    createPanelRuntimeSnapshot,
    getConversationRuntimeSnapshot,
    upsertConversationRuntimeSnapshot,
    setPanelRuntimeEntriesById,
    getVisibleSessionId: getVisibleSessionIdForPanelWrite,
    setVisibleConversationMessages: setConversationMessagesWithLimit,
    setVisibleReplyLoading: setVisibleReplyLoadingForPanelWrite,
    setVisibleThreadStatusType: setSelectedThreadStatusType,
    setVisibleContextUsedPct: setAcpContextUsedPct,
    logSessionDiag,
  });
  getSessionConversationMessagesForCodexRef.current = (sessionIdRaw: string) => {
    const sessionId = parseOptionalSessionId(sessionIdRaw);
    if (!sessionId) return [];
    const runtimeSnapshot = getConversationRuntimeSnapshot(sessionId);
    if (runtimeSnapshot) return runtimeSnapshot.conversationMessages;
    for (const entry of Object.values(panelRuntimeEntriesByIdRef.current as Record<string, PanelRuntimeEntry>)) {
      const snapshot = entry?.snapshot;
      const entrySessionId = parseOptionalSessionId(snapshot?.selectedSessionId || entry?.sessionId);
      if (entrySessionId !== sessionId || !snapshot) continue;
      return cloneConversationMessages(snapshot.conversationMessages);
    }
    const visibleSessionId = parseOptionalSessionId(
      selectedLlmSessionIdRef.current || selectedLlmSessionId || llmConversationSessionIdRef.current
    );
    if (visibleSessionId === sessionId) {
      return cloneConversationMessages(conversationMessagesRef.current);
    }
    return [];
  };
  setSessionConversationMessagesForCodexRef.current = (
    sessionIdRaw: string,
    messagesRaw: ConversationMessage[],
    options?: RuntimeConversationWriteOptions
  ) => {
    const sessionId = parseOptionalSessionId(options?.sessionId || sessionIdRaw);
    if (!sessionId) return;
    const runtimeSnapshot = getConversationRuntimeSnapshot(sessionId);
    const messages = cloneConversationMessages(messagesRaw);
    const isResponding = typeof options?.isResponding === "boolean"
      ? options.isResponding
      : Boolean(runtimeSnapshot?.isResponding);
    const selectedThreadStatusTypeForRuntime = typeof options?.selectedThreadStatusType === "string"
      ? String(options.selectedThreadStatusType || "unknown").trim() || "unknown"
      : String(runtimeSnapshot?.selectedThreadStatusType || "unknown").trim() || "unknown";
    const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
    const selectedSessionUpdatedAt = String(lastMessage?.at || "").trim() || new Date().toISOString();
    upsertConversationRuntimeSnapshot({
      sessionId,
      conversationMessages: messages,
      isResponding,
      selectedThreadStatusType: selectedThreadStatusTypeForRuntime,
      clearRespondingRequestStartedAtMs: options?.clearRespondingRequestStartedAtMs,
    });

    const visibleSessionId = parseOptionalSessionId(
      selectedLlmSessionIdRef.current || selectedLlmSessionId || llmConversationSessionIdRef.current
    );
    if (visibleSessionId === sessionId) {
      setConversationMessagesWithLimit(messages);
      setReplyLoadingWithRef(isResponding);
      setSelectedThreadStatusType(selectedThreadStatusTypeForRuntime);
    }

    const syncedPanelIds: string[] = [];
    setPanelRuntimeEntriesById((prev) => {
      let changed = false;
      const next: Record<string, PanelRuntimeEntry> = { ...prev };
      for (const [panelId, entry] of Object.entries(prev)) {
        const snapshot = entry.snapshot;
        const entrySessionId = parseOptionalSessionId(snapshot?.selectedSessionId || entry.sessionId);
        if (entrySessionId !== sessionId || !snapshot) continue;
        next[panelId] = {
          ...entry,
          sessionId,
          snapshot: createPanelRuntimeSnapshot(panelId, snapshot, {
            conversationMessages: messages,
            selectedSessionUpdatedAt,
            isResponding,
            selectedThreadStatusType: selectedThreadStatusTypeForRuntime,
          }),
        };
        syncedPanelIds.push(panelId);
        changed = true;
      }
      return changed ? next : prev;
    });
    logSessionDiag("session_runtime_messages_updated", {
      sessionId,
      isResponding,
      selectedThreadStatusType: selectedThreadStatusTypeForRuntime,
      syncedPanelIds,
      messageCount: messages.length,
      source: "session_event_projection",
    }, {
      throttleMs: isResponding ? 1000 : 0,
      throttleKey: isResponding
        ? `session_runtime_messages_updated:${sessionId}:stream`
        : `session_runtime_messages_updated:${sessionId}:${Date.now()}`,
    });
  };
  projectTtsPlaybackMessageIdToPanelsRef.current = (messageIdRaw: string) => {
    const target = ttsPlaybackProjectionTargetRef.current;
    const targetPanelId = normalizeRuntimePanelId(target.panelId);
    if (!targetPanelId) return;
    const targetSessionId = parseOptionalSessionId(target.sessionId);
    const nextMessageId = String(messageIdRaw || "").trim();
    const targetMessageId = String(target.messageId || "").trim();
    if (nextMessageId && targetMessageId && nextMessageId !== targetMessageId) return;
    if (nextMessageId && !targetMessageId) return;
    setPanelRuntimeEntriesById((prev) => {
      const targetEntry = prev[targetPanelId];
      if (!targetEntry?.snapshot) return prev;
      const snapshotSessionId = parseOptionalSessionId(targetEntry.snapshot.selectedSessionId);
      const syncSessionId = targetSessionId || snapshotSessionId;
      let changed = false;
      const next: Record<string, PanelRuntimeEntry> = { ...prev };
      for (const [entryPanelId, entry] of Object.entries(prev)) {
        if (entryPanelId !== targetPanelId) {
          if (!syncSessionId) continue;
          const entrySessionId = parseOptionalSessionId(entry.snapshot.selectedSessionId || entry.sessionId);
          if (entrySessionId !== syncSessionId) continue;
        }
        if (String(entry.snapshot.ttsPlaybackMessageId || "").trim() === nextMessageId) continue;
        next[entryPanelId] = {
          ...entry,
          snapshot: {
            ...entry.snapshot,
            ttsPlaybackMessageId: nextMessageId,
          },
        };
        changed = true;
      }
      return changed ? next : prev;
    });
  };
  projectTtsWaveformToPanelsRef.current = (messageIdRaw: string, waveformRaw?: number[]) => {
    const target = ttsPlaybackProjectionTargetRef.current;
    const targetPanelId = normalizeRuntimePanelId(target.panelId);
    if (!targetPanelId) return;
    const messageId = String(messageIdRaw || "").trim();
    const targetMessageId = String(target.messageId || "").trim();
    if (!messageId || !targetMessageId || messageId !== targetMessageId) return;
    if (!Array.isArray(waveformRaw) || waveformRaw.length <= 0) return;
    const targetSessionId = parseOptionalSessionId(target.sessionId);
    setPanelRuntimeEntriesById((prev) => {
      const targetEntry = prev[targetPanelId];
      if (!targetEntry?.snapshot) return prev;
      const snapshotSessionId = parseOptionalSessionId(targetEntry.snapshot.selectedSessionId);
      const syncSessionId = targetSessionId || snapshotSessionId;
      let changed = false;
      const next: Record<string, PanelRuntimeEntry> = { ...prev };
      for (const [entryPanelId, entry] of Object.entries(prev)) {
        if (entryPanelId !== targetPanelId) {
          if (!syncSessionId) continue;
          const entrySessionId = parseOptionalSessionId(entry.snapshot.selectedSessionId || entry.sessionId);
          if (entrySessionId !== syncSessionId) continue;
        }
        const messageIndex = entry.snapshot.conversationMessages.findIndex((message) => message.id === messageId);
        if (messageIndex < 0) continue;
        const existingWaveform = entry.snapshot.conversationMessages[messageIndex]?.ttsWaveform;
        if (
          Array.isArray(existingWaveform) &&
          existingWaveform.length === waveformRaw.length &&
          existingWaveform.every((value, index) => value === waveformRaw[index])
        ) {
          continue;
        }
        const nextMessages = [...entry.snapshot.conversationMessages];
        nextMessages[messageIndex] = {
          ...nextMessages[messageIndex],
          ttsWaveform: [...waveformRaw],
        };
        next[entryPanelId] = {
          ...entry,
          snapshot: {
            ...entry.snapshot,
            conversationMessages: nextMessages,
          },
        };
        changed = true;
      }
      return changed ? next : prev;
    });
  };
  const appendAssistantEventMessageForApproval = useCallback((line: string, request?: ApprovalRequest) => {
    const content = String(line || "").trim();
    if (!content) return;
    const sessionId = parseOptionalSessionId(
      request?.sessionInfo?.sessionId || request?.threadId
    );
    if (!sessionId) return;
    const messages = getSessionConversationMessagesForCodex(sessionId);
    const nextMessages = appendAssistantEventMessageToMessages({
      messages,
      line: content,
      buildConversationMessage,
    });
    if (!nextMessages) return;
    playAssistantEventSfx(content);
    setSessionConversationMessagesForCodex(sessionId, nextMessages, {
      sessionId,
    });
  }, [
    buildConversationMessage,
    getSessionConversationMessagesForCodex,
    playAssistantEventSfx,
    setSessionConversationMessagesForCodex,
  ]);
  appendAssistantEventMessageForApprovalRef.current = appendAssistantEventMessageForApproval;
  const hydratePanelFromSessionHistory = useCallback(async (params: {
    panelId: string;
    signal?: AbortSignal;
    backendId?: string;
    sessionId: string;
    directory: string;
    source?: LlmSessionSource;
    directoryDisplayName?: string;
    diagnosticCycleId?: string;
    title?: string;
    updatedAt?: string;
    modelRef?: string;
    reasoningEffort?: string;
    contextUsedPct?: number | null;
  }) => {
    const panelId = normalizeRuntimePanelId(params?.panelId);
    const backendId = String(params?.backendId || "codex").trim() || "codex";
    const sessionId = parseOptionalSessionId(params?.sessionId);
    const directoryRaw = String(params?.directory || "").trim();
    const directory = directoryRaw ? parseLlmDirectory(directoryRaw) : "";
    const directoryDisplayNameHint = String(params?.directoryDisplayName || "").trim();
    const diagnosticCycleId = String(params?.diagnosticCycleId || "").trim();
    const titleHint = String(params?.title || "").trim();
    const updatedAtHint = String(params?.updatedAt || "").trim();
    const modelRefHint = normalizeModelRef(params?.modelRef);
    const reasoningEffortHint = String(params?.reasoningEffort || "").trim();
    const source = parseLlmSessionSource(params?.source, "unknown");
    const contextUsedPctHint = clampContextUsedPct(params?.contextUsedPct);
    if (!panelId || !sessionId || !directory) {
      logSessionDiag("panel_runtime_hydrate_skipped_invalid_params", {
        diagnosticCycleId,
        panelId,
        sessionId,
        directory,
      }, { throttleMs: 0 });
      return "failed" as const;
    }
    const panelAtHydrationStart = panelRuntimeEntriesByIdRef.current[panelId]?.snapshot;
    const expectedSettingsRevision = panelAtHydrationStart?.selectedSessionId === sessionId
      ? panelAtHydrationStart.settingsRevision : undefined;
    const runtimeAtHydrationStart = getConversationRuntimeSnapshot(sessionId);
    const requestStartedAtMsAtHydrationStart = Number(runtimeAtHydrationStart?.request?.startedAtMs) || null;
    const currentHydration = beginPanelHydration(panelId);
    const isCurrentHydration = () => !params.signal?.aborted && currentHydration();
    logSessionDiag("panel_runtime_hydrate_start", {
      diagnosticCycleId,
      panelId,
      sessionId,
      directory,
    }, { throttleMs: 0 });
    const directoryDisplayName = (
      directoryDisplayNameHint ||
      registeredDirectories.find((item) => parseLlmDirectory(item.path) === directory)?.displayName ||
      deriveDirectoryDisplayName(directory)
    ).trim();
    setPanelRuntimeEntriesById((entries) => applyPanelHydrationStart({
      entries,
      panelId,
      backendId,
      sessionId,
      emptySnapshot: createEmptyPanelRuntimeSnapshot(panelId),
      directory,
      directoryDisplayName,
      titleHint,
      updatedAtHint,
      modelRefHint,
      reasoningEffortHint,
      contextUsedPctHint,
      runtimeConversationMessageCount: runtimeAtHydrationStart?.conversationMessages.length ?? 0,
    }));
    logSessionDiag("mini_board_hydrate_request_received", {
      diagnosticCycleId,
      panelId,
      requestedSessionId: sessionId,
      requestedDirectory: directory,
      requestedTitleHint: titleHint,
      requestedModelRefHint: modelRefHint,
      requestedReasoningEffortHint: reasoningEffortHint,
    }, { throttleMs: 0, detailed: true });
    try {
      const restored = await fetchRunnerSessionMessagesCached(sessionId, directory, { backendId,
        onCached: (messages) => {
          if (!isCurrentHydration()) return;
          const preview = buildRestoredPanelConversation({ messages, panelId, sessionId });
          setPanelRuntimeEntriesById((entries) => {
            const entry = entries[panelId];
            if (!entry || String(entry.snapshot.selectedSessionId || "") !== sessionId) return entries;
            return { ...entries, [panelId]: { ...entry, snapshot: { ...entry.snapshot,
              conversationMessages: preview.filter((message) => !message.inheritedFromParent),
              inheritedConversationMessages: preview.filter((message) => message.inheritedFromParent),
              historyVerified: false,
            } } };
          });
        },
      });
      const restoredSessionId = parseOptionalSessionId(restored.threadId);
      if (restoredSessionId && restoredSessionId !== sessionId) {
        throw new Error(`restored session mismatch: requested=${sessionId} received=${restoredSessionId}`);
      }
      registerSessionHistoryPage(restoredSessionId || sessionId, restored);
      if (!isCurrentHydration()) {
        logSessionDiag("panel_runtime_hydrate_superseded", {
          diagnosticCycleId,
          panelId,
          sessionId,
          directory,
          phase: "after_restore",
        }, { throttleMs: 0 });
        return "superseded" as const;
      }
      const hydratedPanelEntry = panelRuntimeEntriesByIdRef.current[panelId];
      if (parseOptionalSessionId(hydratedPanelEntry?.snapshot.selectedSessionId || hydratedPanelEntry?.sessionId) !== sessionId) {
        return "superseded" as const;
      }
      setPanelRuntimeEntriesById((entries) => {
        const entry = entries[panelId];
        return entry && entry.snapshot.selectedSessionId === sessionId
          ? { ...entries, [panelId]: { ...entry, snapshot: { ...entry.snapshot, historyVerified: true } } } : entries;
      });
      const restoredContextUsedPct = clampContextUsedPct(restored.contextUsedPct);
      const contextUsedPct = restoredContextUsedPct ?? contextUsedPctHint;
      const panelModelRef = normalizeModelRef(restored.modelRef || modelRefHint);
      const panelReasoningEffort = String(restored.reasoningEffort || reasoningEffortHint || "").trim();
      const resolvedSessionId = restoredSessionId || sessionId;
      const restoredDirectory = parseLlmDirectory(restored.cwd || directory);
      const restoredDirectoryDisplayName = restoredDirectory === directory
        ? directoryDisplayName
        : String(
          registeredDirectories.find(
            (item) => parseLlmDirectory(item.path) === restoredDirectory
          )?.displayName || deriveDirectoryDisplayName(restoredDirectory)
        ).trim();
      rememberKnownCodexThreadId(resolvedSessionId || sessionId);
      const markerSessionId = resolvedSessionId || sessionId;
      const restoredConversation = buildRestoredPanelConversation({
        messages: Array.isArray(restored.messages) ? restored.messages : [],
        panelId,
        sessionId: resolvedSessionId || sessionId,
      });
      const inheritedConversation = restoredConversation.filter(
        (message) => message.inheritedFromParent === true
      );
      const conversation = restoredConversation.filter(
        (message) => message.inheritedFromParent !== true
      );
      const firstConversation = conversation[0];
      const lastConversation = conversation.length > 0 ? conversation[conversation.length - 1] : null;
      logSessionDiag("mini_board_hydrate_loaded_messages", {
        diagnosticCycleId,
        panelId,
        requestedSessionId: sessionId,
        resolvedSessionId,
        requestedDirectory: directory,
        restoredThreadId: restored.threadId,
        restoredCwd: restored.cwd,
        restoredDirectory,
        modelRef: panelModelRef,
        reasoningEffort: panelReasoningEffort,
        contextUsedPct,
        messageCount: conversation.length,
        firstMessageRole: firstConversation?.role || "",
        firstMessagePreview: String(firstConversation?.content || "").slice(0, 80),
        lastMessageRole: lastConversation?.role || "",
        lastMessagePreview: String(lastConversation?.content || "").slice(0, 80),
      }, { throttleMs: 0, detailed: true });
      let selectedSessionTitle = titleHint;
      const overrideTitle = formatLlmSessionDisplayTitle(
        runnerSessionValue(sessionTitleOverridesById, backendId, markerSessionId) ||
        runnerSessionValue(sessionTitleOverridesById, backendId, sessionId) ||
        ""
      );
      selectedSessionTitle = overrideTitle || selectedSessionTitle;
      if (!selectedSessionTitle) selectedSessionTitle = deriveSessionTitleFromConversationMessages(conversation);
      const selectedSessionMarkerColor = parseDirectoryMarkerColor(
        runnerSessionValue(sessionMarkerColorsById, backendId, markerSessionId) || runnerSessionValue(sessionMarkerColorsById, backendId, sessionId)
      );
      const restoredResponding = Boolean(restored.hasRunningTurn);
      const restoredThreadStatusType = deriveRestoredSessionThreadStatusType(restored);
      const runtimeForFreshness = getConversationRuntimeSnapshot(resolvedSessionId || sessionId);
      // このsnapshotは共有conversation runtime storeへも書き込まれ、同一セッションを
      // 表示する全パネル(drawer含む)の表示を置換する。TTS再生中はターゲットの
      // ライブIDを復元会話側で維持し、再生表示が孤立しないようにする。
      const conversationForSnapshot = preserveTtsPlaybackMessageOnRestore({
        restoredConversation: projectRestoredRuntimeStatusToConversation({
          conversation,
          restored,
          fallbackMessageId: `panel-${panelId}-${resolvedSessionId || sessionId}-restored-live-assistant`,
          buildConversationMessage,
        }),
        currentConversation: runtimeForFreshness?.conversationMessages ?? [],
        ttsPlaybackMessageId: ttsPlaybackMessageIdRef.current,
      });
      const latestPanelSnapshot = panelRuntimeEntriesByIdRef.current[panelId]?.snapshot;
      const panelSnapshotForReconciliation = parseOptionalSessionId(latestPanelSnapshot?.selectedSessionId) === sessionId
        ? latestPanelSnapshot
        : createEmptyPanelRuntimeSnapshot(panelId);
      const hydrationConversation = resolvePanelConversationAfterHydration({
        hasOwnedRequest: hasInFlightReplyRequestForThread(resolvedSessionId || sessionId),
        runtime: runtimeForFreshness ? {
          conversationMessages: runtimeForFreshness.conversationMessages,
          updatedAtMs: runtimeForFreshness.updatedAtMs,
          isResponding: runtimeForFreshness.isResponding,
          requestStartedAtMs: Number(runtimeForFreshness.request?.startedAtMs) || null,
          requestCompletedAtMs: runtimeForFreshness.request?.completedAtMs ?? null,
          selectedThreadStatusType: runtimeForFreshness.selectedThreadStatusType,
        } : null,
        requestStartedAtMsAtHydrationStart,
        restoredConversation: conversationForSnapshot,
        restoredHasRunningTurn: restoredResponding,
        restoredThreadStatusType,
        restoredUpdatedAtMs: parseIsoTimestampMs(restored.updatedAt) ?? parseIsoTimestampMs(lastConversation?.at),
        restoredMessageCount: conversation.length,
        panelConversation: panelSnapshotForReconciliation.conversationMessages,
        ttsPlaybackMessageId: String(panelSnapshotForReconciliation.ttsPlaybackMessageId || ""),
        nowMs: Date.now(),
      });
      const snapshot = createPanelRuntimeSnapshot(panelId, createEmptyPanelRuntimeSnapshot(panelId), {
        backendId: String(restored.backendId || backendId).trim() || backendId,
        selectedSessionId: resolvedSessionId || sessionId,
        sessionMaterialized: true,
        selectedDirectoryPath: restoredDirectory,
        selectedDirectoryDisplayName: restoredDirectoryDisplayName,
        selectedSessionTitle,
        // hint未指定の呼び出し元(resume-sync / relay-loss回復など)でも既知updatedAtを
        // 潰さない。空に落とすと次回ボード入場時の条件付き再検証(decidePanelHydration)が
        // 常にsnapshot_staleになり全量再取得へ退行する。
        selectedSessionUpdatedAt: updatedAtHint ||
          String(restored.updatedAt || "").trim() ||
          panelSnapshotForReconciliation.selectedSessionUpdatedAt,
        selectedSessionMarkerColor,
        modelRef: panelModelRef,
        reasoningEffort: panelReasoningEffort,
        serviceTier: restored.serviceTier || "default",
        contextUsedPct,
        isResponding: hydrationConversation.isResponding,
        isHydrating: false,
        selectedThreadStatusType: hydrationConversation.selectedThreadStatusType,
        inheritedConversationMessages: inheritedConversation,
        conversationMessages: hydrationConversation.conversationMessages,
        ttsPlaybackMessageId: hydrationConversation.ttsPlaybackMessageId,
      });
      const runtimeAfterHydration = hydrationConversation.preserveRuntimeConversation
        ? runtimeForFreshness
        : upsertConversationRuntimeSnapshot({
          sessionId: snapshot.selectedSessionId,
          conversationMessages: snapshot.conversationMessages,
          contextUsedPct: snapshot.contextUsedPct,
          isResponding: snapshot.isResponding,
          selectedThreadStatusType: snapshot.selectedThreadStatusType,
          expectedRequestStartedAtMs: requestStartedAtMsAtHydrationStart,
          clearRespondingRequestStartedAtMs: requestStartedAtMsAtHydrationStart,
        });
      const expectedRequestStartedAtMs = runtimeAfterHydration
        ? (Number(runtimeAfterHydration.request?.startedAtMs) || null)
        : requestStartedAtMsAtHydrationStart;
      setPanelRuntimeEntriesById((prev) => applyPanelHydrationSnapshot({
        entries: prev,
        panelId,
        sessionId,
        snapshot,
        expectedRequestStartedAtMs,
        currentRequestStartedAtMs: Number(getConversationRuntimeSnapshot(snapshot.selectedSessionId)?.request?.startedAtMs) || null,
        expectedSettingsRevision,
      }));
      if (!runtimeAfterHydration) return "superseded" as const;
      logSessionDiag("panel_runtime_hydrate_done", {
        diagnosticCycleId,
        panelId,
        sessionId: snapshot.selectedSessionId,
        directory: restoredDirectory,
        modelRef: snapshot.modelRef,
        reasoningEffort: snapshot.reasoningEffort,
        contextUsedPct: snapshot.contextUsedPct,
        isResponding: snapshot.isResponding,
        selectedThreadStatusType: snapshot.selectedThreadStatusType,
        messageCount: snapshot.conversationMessages.length,
        preservedRuntimeConversation: hydrationConversation.preserveRuntimeConversation,
      }, { throttleMs: 0 });
      if (restoredResponding && snapshot.selectedSessionId) {
        const runningStartedAtMsRaw = Date.parse(String(restored.runningTurn?.startedAt || ""));
        const relayAttached = startCodexRelayObserverForSession(snapshot.selectedSessionId, {
          directory: restoredDirectory,
          agentBackendId: restored.sourceKind === "agent" ? restored.backendId : undefined,
          startedAtMs: Number.isFinite(runningStartedAtMsRaw) ? runningStartedAtMsRaw : Date.now(),
          reason: "session_restored_running_turn",
          // 承認待ち復元はpending approvalを再送するためwatermarkを無視する。
          ignoreWatermark: snapshot.selectedThreadStatusType === "waiting_approval",
        });
        logSessionDiag("panel_runtime_hydrate_session_player_attach", {
          diagnosticCycleId,
          panelId,
          sessionId: snapshot.selectedSessionId,
          directory: restoredDirectory,
          relayAttached,
          selectedThreadStatusType: snapshot.selectedThreadStatusType,
        }, { throttleMs: 0 });
      }
      const runtimeAtHydrationApply = getConversationRuntimePreview(snapshot.selectedSessionId);
      applyLatePanelSessionLiveState({
        restored,
        snapshot,
        panelId,
        directory: restoredDirectory,
        requestStartedAtMsAtHydrationApply: runtimeAtHydrationApply?.requestStartedAtMs ?? null,
        executionGenerationAtHydrationApply: Number(runtimeAtHydrationApply?.executionGeneration) || 0,
        isCurrent: isCurrentHydration,
      });
      return "applied" as const;
    } catch (error) {
      if (!isCurrentHydration()) {
        logSessionDiag("panel_runtime_hydrate_superseded", {
          diagnosticCycleId,
          panelId,
          sessionId,
          directory,
          phase: "after_error",
          message: error instanceof Error ? error.message : String(error),
        }, { throttleMs: 0 });
        return "superseded" as const;
      }
      logSessionDiag("panel_runtime_hydrate_error", {
        diagnosticCycleId,
        panelId,
        sessionId,
        directory,
        message: error instanceof Error ? error.message : String(error),
      }, { throttleMs: 0 });
      setPanelRuntimeEntriesById((prev) => {
        const current = prev[panelId];
        const currentSessionId = parseOptionalSessionId(current?.snapshot.selectedSessionId || current?.sessionId);
        if (currentSessionId && currentSessionId !== sessionId) return prev;
        const baseSnapshot = current?.snapshot || createEmptyPanelRuntimeSnapshot(panelId);
        const preserveCurrentState = currentSessionId === sessionId;
        return {
          ...prev,
          [panelId]: {
            sessionId: current?.sessionId || sessionId,
            snapshot: createPanelRuntimeSnapshot(panelId, baseSnapshot, {
              isHydrating: false,
              isResponding: preserveCurrentState ? baseSnapshot.isResponding : false,
              selectedThreadStatusType: preserveCurrentState ? baseSnapshot.selectedThreadStatusType : "error",
            }),
          },
        };
      });
      return "failed" as const;
    }
  }, [
    beginPanelHydration,
    applyLatePanelSessionLiveState,
    buildConversationMessage,
    createEmptyPanelRuntimeSnapshot,
    createPanelRuntimeSnapshot,
    fetchRunnerSessionMessagesCached,
    getConversationRuntimePreview,
    getConversationRuntimeSnapshot,
    logSessionDiag,
    registerSessionHistoryPage,
    rememberKnownCodexThreadId,
    registeredDirectories,
    sessionMarkerColorsById,
    sessionTitleOverridesById,
    startCodexRelayObserverForSession,
    upsertConversationRuntimeSnapshot,
  ]);
  const applyOlderSessionHistoryPageToState = useApplySessionHistoryPage({
    activeSessionId: () => parseOptionalSessionId(
      selectedLlmSessionIdRef.current || llmConversationSessionIdRef.current
    ),
    conversationMessagesRef,
    panelEntriesRef: panelRuntimeEntriesByIdRef,
    setConversationMessages: setConversationMessagesWithLimit,
    setPanelEntries: setPanelRuntimeEntriesById,
    getRuntime: getConversationRuntimeSnapshot,
    upsertRuntime: upsertConversationRuntimeSnapshot,
    createPanelSnapshot: createPanelRuntimeSnapshot,
    log: logSessionDiag,
  });
  applyOlderSessionHistoryPageRef.current = applyOlderSessionHistoryPageToState;
  getPanelConversationMessagesForCodexRef.current = getPanelConversationMessagesForCodex;
  setPanelConversationMessagesForCodexRef.current = setPanelConversationMessagesForCodex;
  hydratePanelFromSessionHistoryRef.current = hydratePanelFromSessionHistory;
  const panelRuntimeStoreContextValue = useMemo<PanelRuntimeStoreContextValue>(() => {
    return {
      subscribe: subscribeConversationRuntime,
      getRevision: getConversationRuntimeRevision,
      getBaseSnapshot: (panelId) => panelRuntimeEntriesById[normalizeRuntimePanelId(panelId)]?.snapshot,
      getSnapshot: resolvePanelSnapshotForDisplay,
      getPreview: getPanelRuntimePreview,
      getKnownPanelIds: () => Object.keys(panelRuntimeEntriesById),
    };
  }, [getConversationRuntimeRevision, getPanelRuntimePreview, panelRuntimeEntriesById, resolvePanelSnapshotForDisplay, subscribeConversationRuntime]);
  const panelRuntimeControllerContextValue = useMemo<PanelRuntimeControllerContextValue>(() => ({
    clearPanelSnapshot,
    copyPanelSnapshot,
    setPanelAutoSpeechOpen,
    startNewPanelSession,
    updatePanelSettings,
    hydratePanelFromSessionHistory,
  }), [
    clearPanelSnapshot,
    copyPanelSnapshot,
    hydratePanelFromSessionHistory,
    setPanelAutoSpeechOpen,
    startNewPanelSession,
    updatePanelSettings,
  ]);
  const youTubePlayerContextValue = useYouTubePlayerContextValue({
    activeYouTubeQueuePositionLabel,
    youtubeVideoMetaById,
    conversationInlineAnchorMessageId,
    showFloatingYouTubePlayer,
    setYoutubeInlineAnchor,
    youtubePlayerVideoId,
    youtubeEmbedHtml,
    youtubeWebViewRef,
    youtubePlayerSession,
    youtubeEmbedOrigin: YOUTUBE_EMBED_ORIGIN,
    handleYouTubeWebViewMessage,
    openYouTubeVideo,
    formatYouTubePublishedDate,
    formatYouTubeViewCount,
    updateYouTubeInlineLayoutFromAnchor,
    streamReplyYouTubeVideos,
    youtubePlayerMessageId,
    streamReplyYouTubeVideoIds,
    showYouTubeOverlayPlayer,
    youtubeFloatingAnimatedPosition,
    markYouTubeFloatingControlInteraction,
    youtubeFloatingInteractionMode,
    youtubeFloatingPanResponder,
    closeYouTubePlayer,
  });
  const chatDiagnosticsContextValue = useChatDiagnosticsContextValue({
    codexCliStatusSnapshot,
    codexCliStatusFetchedAtMs,
    codexCliStatusLoading,
    codexAuthProfilesSnapshot,
    codexAuthProfilesLoading,
    codexAuthSwitching,
    codexAuthSwitchError,
    gitChangedFilesByDirectory,
    refreshGitChangedFiles,
    loadCodexAuthProfiles: loadCodexAuthProfilesFromContext,
    switchCodexAuthProfile: switchCodexAuthProfileFromContext,
    startCodexAuthRegistration, completeCodexAuthRegistration, getCodexAuthRegistration, cancelCodexAuthRegistration,
    reauthCodexAuthProfile, deleteCodexAuthProfile,
  });
  const handleSelectSlashCommand = useCallback((command: string) => {
    chatComposerInputRef.current?.blur();
    void runSlashCommand(command);
  }, [chatComposerInputRef, runSlashCommand]);
  const onVoiceSpeechBegin = useCallback(() => {
    if (!voiceInputDuringTtsAllowed) return;
    if (!ttsPlayingRef.current && !ttsLoading && !ttsQueueProcessing) return;
    void stopTtsPlayback({ interruptStream: true, reason: "streaming_stt_speech_begin" });
  }, [stopTtsPlayback, ttsLoading, ttsQueueProcessing, voiceInputDuringTtsAllowed]);
  const chatComposerContextValue = useChatComposerContextValue({
    managedComposerDraftKeys, setComposerManaged,
    composerMessageHistory,
    composerDrafts, composerDraftsLoaded, setComposerDraft, runnerClientStateScopeId,
    chatComposerInputRef,
    showComposerFullscreenToggle,
    setComposerInputFocused,
    onVoiceSpeechBegin,
    voiceInputDuringTtsAllowed,
    hasComposerText,
    canStopLlmTurn: replyLoading,
    stopLlmTurn: stopLlmTurnFromComposerContext,
    setSlashCommandSelectOpen,
    slashCommandOptions: SLASH_COMMAND_OPTIONS,
    onSelectSlashCommand: handleSelectSlashCommand,
  });
  const chatVisualContextValue = useChatVisualContextValue({
    isRobotAnimating,
    pixelRobotImage: PIXEL_ROBOT_IMAGE,
    pixelRobotImageStatic: PIXEL_ROBOT_IMAGE,
    chatContextUsedPct,
    chatContextRingProgress,
    chatContextRingTrackColor,
    chatContextRingProgressColor,
    formatElapsedHhMmSs,
    llmStatusVisual,
    llmStatusLabel,
    resolvePixelStatusIconKey,
    buildSttMetaChips,
    ttsPlaybackMessageId,
    isTtsPlaybackActive,
    ttsSegmentProgress,
    pixelStatusAnimations: PIXEL_STATUS_ANIMATIONS,
    showChatThinkingPanel,
    chatThinkingCurrentMessage,
    llmElapsedLiveMs,
    chatThinkingLogLines,
    setChatThinkingLogExpanded,
    chatThinkingLogExpanded,
    stopWaveformPlayback: stopWaveformPlaybackFromVisualContext,
    error,
  });
  const clearSessionDeepLinkJumpTarget = useCallback((requestId: number) => {
    setSessionDeepLinkJumpTarget((current) => (
      current?.requestId === requestId ? null : current
    ));
  }, []);
  const chatScreenContextValue = useChatScreenContextValue({
    approvalDialogPending: !!approvalDialog,
    setChatScreenLayout,
    setChatViewportHeight,
    handleChatScroll,
    chatContentRef,
    handleChatTouchStart,
    handleChatTouchEnd,
    runnerUrl,
    runnerToken,
    runnerRouteSelection,
    isCodexCompactRunning,
    sanitizeTextForTts,
    handleAssistantAudioButtonPress,
    sessionHistoryPagingById,
    loadOlderSessionHistory,
    sessionDeepLinkJumpTarget,
    clearSessionDeepLinkJumpTarget,
  });
  const {
    drawerHighlightedSessionId,
    setDrawerPopupHighlightSessionId,
  } = useDrawerSessionHighlight(selectedLlmSessionId);
  const clearDrawerPopupHighlightOnCloseRef = useRef(false);
  const presentDrawerSessionPopup = useCallback((panelId: string) => {
    // A chat popup can cover a still-mounted voice conversation. Yield its browser before switching.
    for (const request of browserControlRef.current.requests) {
      if (request.status === "active" || request.status === "starting") void browserControlRef.current.command(request.requestId, "pause");
    }
    clearDrawerPopupHighlightOnCloseRef.current = false;
    setDrawerSessionPopupVisible(true);
    setDrawerSessionPopupPanelId(panelId);
  }, []);
  const requestDrawerSessionPopupClose = useCallback((options?: { clearHighlight?: boolean }) => {
    if (options?.clearHighlight) clearDrawerPopupHighlightOnCloseRef.current = true;
    setDrawerSessionPopupVisible(false);
  }, []);
  const resolvePopupCloseTarget = useCallback(() => {
    if (activeScreen !== "skia_board" || clearDrawerPopupHighlightOnCloseRef.current) return null;
    const entry = panelRuntimeEntriesByIdRef.current[drawerSessionPopupPanelId];
    const sessionId = parseOptionalSessionId(entry?.snapshot?.selectedSessionId || entry?.sessionId);
    if (!sessionId) return null;
    return boardPopupRef.current?.resolveCloseTarget({
      backendId: String(entry?.snapshot?.backendId || "codex"),
      sessionId,
    }) || null;
  }, [activeScreen, drawerSessionPopupPanelId]);
  const closeDrawerSessionPopup = useCallback(() => {
    if (drawerSessionPopupPanelId) {
      const popupEntry = panelRuntimeEntriesByIdRef.current[drawerSessionPopupPanelId];
      const popupSessionId = parseOptionalSessionId(
        popupEntry?.snapshot?.selectedSessionId || popupEntry?.sessionId
      );
      // ポップアップ中にセッションIDが変わっていても、閉じた時点の実セッションを
      // ドロワーのハイライトへ反映する。
      if (clearDrawerPopupHighlightOnCloseRef.current) {
        setDrawerPopupHighlightSessionId("");
      } else if (popupSessionId) {
        setDrawerPopupHighlightSessionId(popupSessionId);
      }
      clearPanelSnapshot(drawerSessionPopupPanelId);
    }
    clearDrawerPopupHighlightOnCloseRef.current = false;
    setDrawerSessionPopupVisible(false);
    setDrawerSessionPopupPanelId("");
    setDrawerSessionPopupCycleId("");
    setDrawerSessionPopupSourceRect(null);
    setDrawerSessionPopupOrigin("drawer");
  }, [clearPanelSnapshot, drawerSessionPopupPanelId, setDrawerPopupHighlightSessionId]);
  const openNewSessionPopup = useCallback((params: { directory: string }) => {
    const directory = parseLlmDirectory(params?.directory || normalizedLlmDirectoryForRequest());
    const sessionId = startNewPanelSession({
      panelId: DRAWER_SESSION_POPUP_PANEL_ID,
      directory,
    });
    if (!sessionId) return;
    const cycleId = `drawer-new-session-popup-${Date.now().toString(36)}`;
    setDrawerSessionPopupSourceRect(null);
    setDrawerSessionPopupCycleId(cycleId);
    setDrawerSessionPopupOrigin("drawer");
    presentDrawerSessionPopup(DRAWER_SESSION_POPUP_PANEL_ID);
    setDrawerPopupHighlightSessionId(sessionId);
    logSessionDiag("drawer_new_session_popup_opened", {
      panelId: DRAWER_SESSION_POPUP_PANEL_ID,
      sessionId,
      directory,
      cycleId,
    }, { throttleMs: 0 });
  }, [
    logSessionDiag,
    normalizedLlmDirectoryForRequest,
    presentDrawerSessionPopup,
    setDrawerPopupHighlightSessionId,
    startNewPanelSession,
  ]);
  const openSessionHistoryPopup = useOpenSessionHistoryPopup({
    panelId: DRAWER_SESSION_POPUP_PANEL_ID,
    resolveContext: resolveSessionHistoryContext,
    hydrate: hydratePanelFromSessionHistory,
    markRead: markSessionReadFromContext,
    presentPanel: presentDrawerSessionPopup,
    requestClose: requestDrawerSessionPopupClose,
    setCycleId: setDrawerSessionPopupCycleId,
    setSourceRect: setDrawerSessionPopupSourceRect,
    setOrigin: setDrawerSessionPopupOrigin,
    setHighlight: setDrawerPopupHighlightSessionId,
    showToast: showChatBottomToast,
    log: logSessionDiag,
  });
  voiceControl.configure({
    diag: (operationId, stage, reason) => logSessionDiag("voice_control", { operationId, stage, ...(reason ? { reason } : {}) }, { throttleMs: 0 }),
    releaseSpeech: async (target, panelId) => {
      await stopTtsPlayback({ interruptStream: true, reason: "voice_handoff", expectedTarget: target.kind === "orchestrator"
        ? { scope: "voice", orchestratorId: target.orchestratorId }
        : { scope: "chat", sessionId: target.sessionRef.nativeSessionId || "", panelId } });
    },
    preflight: async (target) => {
      if (target.kind === "orchestrator") {
        if (!composerDraftsLoaded) return "draft_conflict";
        if (composerDrafts.some((draft) => draft.backendId === "orchestrator"
          && draft.sessionId === target.orchestratorId && draft.text.trim())) return "draft_conflict";
        const { orchestrators } = await getVoiceOrchestrators(runnerWebSocketManager);
        if (!orchestrators.some((item) => item.id === target.orchestratorId)) return "target_not_found";
        const opened = await runnerWebSocketManager.request({ channel: "agent", op: "voice.open", payload: { orchestratorId: target.orchestratorId } });
        const status = (opened.payload as { status?: string })?.status;
        return status === "accepted" || status === "running" ? "target_busy" : null;
      }
      const context = resolveSessionHistoryContext(target.sessionRef.nativeSessionId || "", target.sessionRef.backendId);
      if (!context || context.directory !== target.cwd) return "target_not_found";
      if (!composerDraftsLoaded) return "draft_conflict";
      if (composerDrafts.some((draft) => draft.sessionId === target.sessionRef.nativeSessionId
        && (draft.backendId || "codex") === target.sessionRef.backendId && draft.text.trim())) return "draft_conflict";
      const runtime = getConversationRuntimeSnapshot(target.sessionRef.nativeSessionId || "");
      return runtime?.isResponding || runtime?.request?.lifecycle === "active" || runtime?.request?.lifecycle === "suspended" ? "target_busy" : null;
    },
    open: async (target, signal) => {
      if (signal.aborted) return false;
      closeDrawer();
      if (target.kind === "orchestrator") {
        setPendingVoiceOrchestratorId(target.orchestratorId, signal);
        return {};
      }
      clearPendingVoiceOrchestratorId(pendingVoiceOrchestratorId);
      const opened = await openSessionHistoryPopup({ backendId: target.sessionRef.backendId, sessionId: target.sessionRef.nativeSessionId || "",
        source: "all", directory: target.cwd, signal });
      return opened ? { panelId: DRAWER_SESSION_POPUP_PANEL_ID } : false;
    },
    announce: async (target, panelId, signal) => {
      const title = target.kind === "session"
        ? resolveSessionHistoryContext(target.sessionRef.nativeSessionId || "", target.sessionRef.backendId)?.sessionTitle || "選んだチャット"
        : "選んだオーケストレーター";
      const messageId = `voice-handoff-${Date.now()}`;
      const cancel = () => { void stopTtsPlayback({ interruptStream: true, expectedMessageId: messageId, reason: "voice_control_cancelled" }); };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        if (signal.aborted) return;
        await synthesizeSpeechStream(`${title}に切り替えました。合図の後に話してください。`, {
          panelId, messageId, scope: target.kind === "orchestrator" ? "voice" : "chat",
          ...(target.kind === "orchestrator" ? { orchestratorId: target.orchestratorId } : {}),
          ...(target.kind === "session" ? { sessionId: target.sessionRef.nativeSessionId || undefined } : {}),
        });
      } finally { signal.removeEventListener("abort", cancel); }
    },
  });
  useEffect(() => voiceControl.start(), [voiceControl]);
  useEffect(() => {
    voiceControl.setComputerVisible(activeScreen === "computer" && !drawerOpen && !drawerSessionPopupVisible);
    return () => voiceControl.setComputerVisible(false);
  }, [voiceControl, activeScreen, drawerOpen, drawerSessionPopupVisible]);
  usePendingPushSessionNavigationController({
    settingsLoaded,
    normalizedLlmDirectoryForRequest,
    closeDrawer,
    openSessionHistoryPopup,
  });
  const pendingVoiceOrchestratorId = usePendingVoiceNavigationController({
    popupMounted: Boolean(drawerSessionPopupPanelId),
    requestPopupClose: requestDrawerSessionPopupClose,
    closeDrawer,
    setActiveScreen,
  });
  useEffect(() => {
    const openVoiceLink = (url: string | null) => {
      const id = parseVoiceDeepLink(url);
      if (id) {
        endNetworkUsageIdleObservation("external_action");
        setPendingVoiceOrchestratorId(id);
      }
    };
    void Linking.getInitialURL().then(openVoiceLink);
    const voiceLink = Linking.addEventListener("url", ({ url }) => openVoiceLink(url));
    return () => voiceLink.remove();
  }, []);
  const getDeepLinkSessionMessages = useCallback((sessionId: string) => (
    getConversationRuntimeSnapshot(sessionId)?.conversationMessages || []
  ), [getConversationRuntimeSnapshot]);
  const showDeepLinkMessageNotFound = useCallback(() => showChatBottomToast(
    "assistant",
    "リンク先のメッセージを履歴の取得上限内で見つけられませんでした。"
  ), [showChatBottomToast]);
  useSessionDeepLinkNavigationController({
    settingsLoaded,
    openSession: openSessionHistoryPopup,
    closeDrawer,
    loadOlder: loadOlderSessionHistory,
    getMessages: getDeepLinkSessionMessages,
    setJumpTarget: setSessionDeepLinkJumpTarget,
    onNotFound: showDeepLinkMessageNotFound,
  });
  const appDrawerProps = useAppDrawerSessionController({
    selectedDirectoryPath: selectedDirectoryPathForConversationContext,
    highlightedSessionId: drawerHighlightedSessionId,
    registeredDirectories,
    expandedDirectoryIds,
    directorySessionsById,
    directoryReadProgressByPath, directoryUnreadCountByPath: sessionNotificationLifecycle.directoryUnreadCountByPath,
    directorySessionSync,
    sessionTitleOverridesById,
    sessionMarkerColorsById,
    llmSessionRestoreLoading,
    llmSessionRestoreTargetId,
    formatSessionUpdatedAt,
    closeDrawer,
    openSettingsScreen,
    openDirectoryExplorer,
    toggleDirectoryExpanded,
    loadMoreDirectorySessionTree,
    watchSessionChildren: watchSessionChildTreesForSessions,
    selectLlmDirectory,
    openNewSessionPopup,
    openSessionHistoryPopup,
    markDirectorySessionsRead,
  });
  const renderAppDrawerContent = useCallback(
    () => <AppDrawer {...appDrawerProps} />,
    [appDrawerProps]
  );
  const screenContent = (
    <AppScreenContent
        activeScreen={activeScreen}
        boardPopupRef={boardPopupRef}
        pendingVoiceOrchestratorId={pendingVoiceOrchestratorId}
        onVoiceNavigationHandled={clearPendingVoiceOrchestratorId}
        onStartNewSessionInDirectory={appDrawerProps.onStartNewSessionInDirectory}
        openSessionHistoryPopup={openSessionHistoryPopup}
        voicePlayback={{
          getPlaybackState: () => ({ messageId: ttsPlaybackMessageIdRef.current, active: Boolean(ttsPlaybackWantedRef.current
            || ttsPlayingRef.current || streamAudioQueueRef.current.length || streamAudioQueueProcessingRef.current
            || streamTtsControlRef.current || streamSocketRef.current) }),
          synthesizeSpeechStream,
          stopTtsPlayback,
          isTtsPlaybackActive,
          isTtsPlaying: ttsPlaying,
          ttsUiStatus,
          ttsSpeed,
          lightweightTtsOnCellular,
          runnerBaseUrl: baseUrl(),
          runnerToken,
        }}
      />
  );
  return (
      <GestureHandlerRootView style={styles.safeArea}
        onStartShouldSetResponderCapture={captureNetworkUsageInteraction}
        {...{ onChangeCapture: captureNetworkUsageInteraction }}
        {...(Platform.OS === "macos" || Platform.OS === "web" ? { onKeyDownCapture: captureNetworkUsageInteraction } : {})}>
      <RunnerWebSocketProvider
        bootstrapReady={settingsLoaded}
        url={codexWsUrl}
        token={runnerToken}
        localRunnerUrl={localRunnerUrl}
        cloudflareRunnerUrl={effectiveCloudflareRunnerUrl}
        cloudflareAccessClientId={cloudflareAccessClientId}
        cloudflareAccessClientSecret={cloudflareAccessClientSecret}
        onConnectionProblem={runnerRouteSelection.requestRouteRecheck}
        onDiagEvent={handleRunnerWsDiagEvent}
        manager={runnerWebSocketManager}
      >
      <BrowserControlContext.Provider value={browserControl}>
      <AppProviders
        appShell={appShellContextValue}
        appSettings={appSettingsContextValue}
        conversation={conversationContextValue}
        panelRuntimeStore={panelRuntimeStoreContextValue}
        panelRuntimeController={panelRuntimeControllerContextValue}
        youTubePlayer={youTubePlayerContextValue}
        chatDiagnostics={chatDiagnosticsContextValue}
        chatComposer={chatComposerContextValue}
        chatVisual={chatVisualContextValue}
        chatScreen={chatScreenContextValue}
      >
      <KeyboardProvider>
      <AppModalHost foreground={<>
        <RunnerConnectionIndicator
          enabled={settingsLoaded && !!runnerUrl && !!runnerToken}
          connectionInterrupted={runnerClientStateConnectionInterrupted}
        />
        {runnerSessionVerified && chatBottomToast ? (
          <KeyboardAvoidingView pointerEvents="none" style={styles.toastForeground}
            enabled={Platform.OS === "ios"} behavior="height" automaticOffset>
            <Animated.View pointerEvents="none" style={[styles.chatBottomToastWrap, {
              opacity: chatBottomToastAnimRef.current,
              transform: [{ translateY: chatBottomToastAnimRef.current.interpolate({ inputRange: [0, 1], outputRange: [22, 0] }) }],
            }]}>
              <View style={[styles.chatBottomToast, chatBottomToast.role === "user" ? styles.chatBottomToastUser : styles.chatBottomToastAssistant]}>
                <Text style={styles.chatBottomToastRole}>{chatBottomToast.role === "user" ? "YOU" : "ASSISTANT"}</Text>
                <Text style={styles.chatBottomToastText} accessibilityLiveRegion="polite">{chatBottomToast.text}</Text>
              </View>
            </Animated.View>
          </KeyboardAvoidingView>
        ) : null}
      </>}>
        {settingsLoaded && (runnerSessionVerified ? <>
        <AppDrawerLayout
        open={drawerOpen}
        onOpen={openDrawer}
        onClose={closeDrawer}
        playThemeSfx={playThemeSfx}
        drawerStyle={styles.appDrawerPanel}
        overlayStyle={styles.appDrawerOverlay}
        renderDrawerContent={renderAppDrawerContent}
        swipeEnabled={activeScreen === "skia_board"}
      >
      <View style={styles.safeArea}>
      {screenContent}
      <SafeAreaView pointerEvents="box-none" style={styles.appOverlaySafeArea}>
      <AppOverlays
        slashCommandSelectOpen={slashCommandSelectOpen}
        setSlashCommandSelectOpen={setSlashCommandSelectOpen}
        slashCommandOptions={SLASH_COMMAND_OPTIONS}
        onSelectSlashCommand={handleSelectSlashCommand}
        approvalDialog={approvalDialog}
        onApprovalDialogAction={respondToApprovalDialog}
      />
      <CalendarWriteApprovalModal
        request={calendarWriteController.request}
        onDecide={calendarWriteController.decide}
      />
      <UserInputModal request={userInputController.request} onDecide={userInputController.decide} />
      </SafeAreaView>
      </View>
        </AppDrawerLayout>
        {drawerSessionPopupPanelId ? (
          <DrawerSessionPopupHost
            origin={drawerSessionPopupOrigin}
            hostStyle={styles.drawerPopupOverlayHost}
            safeAreaStyle={styles.drawerPopupSafeArea}
          >
            <PopupChatOverlay
              target={questionPopupSnapshot ? { kind: "session", sessionRef: {
                backendId: questionPopupSnapshot.backendId || "codex",
                nativeSessionId: questionPopupSnapshot.sessionMaterialized === false ? null : questionPopupSnapshot.selectedSessionId || null,
              }, cwd: questionPopupSnapshot.selectedDirectoryPath } : undefined}
              visible={drawerSessionPopupVisible}
              panelId={drawerSessionPopupPanelId}
              cycleId={drawerSessionPopupCycleId}
              sourceRect={drawerSessionPopupSourceRect}
              resolveCloseTarget={resolvePopupCloseTarget}
              onClose={closeDrawerSessionPopup}
              onRequestClose={requestDrawerSessionPopupClose}
              playThemeSfx={playThemeSfx}
            />
          </DrawerSessionPopupHost>
        ) : null}
        <PushNotificationRegistrar onUnreadCountSnapshot={sessionNotificationLifecycle.applyUnreadCountSnapshot} />
        </> : <RunnerLoginScreen onRetry={() => void verifySession()} />)}
        <RunnerConnectionRecovery enabled={runnerSessionVerified}>
          <RunnerLoginScreen onRetry={() => {
            retryRunnerWsConnection();
            runnerRouteSelection.requestRouteRecheck();
            void verifySession();
          }} />
        </RunnerConnectionRecovery>
        <WidgetSnapshotPublisher ready={settingsLoaded} />
      </AppModalHost>
      </KeyboardProvider>
      </AppProviders>
      </BrowserControlContext.Provider>
      </RunnerWebSocketProvider>
      <ThemeSplash ready={settingsLoaded} onReady={onReady} />
      </GestureHandlerRootView>
  );
}
