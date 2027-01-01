import { parseSlashCommandInput } from "../utils/statusText";
import { useRunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketContext";
import { renameCallerFromChat } from "../../callerId/renameCallerFromChat";
import { useChatMediaDraft } from "../hooks/useChatMediaDraft";
import { useChatMediaSnapshot } from "../hooks/useChatMediaSnapshot";
import { useChatUserInput, useOptionalQuestion } from "../hooks/useChatUserInput";
import { ChatQuestionPanel } from "../components/ChatQuestionPanel";
import { ReplyQuestions } from "../components/ReplyQuestions";
import { ChatMediaImages } from "../components/ChatMediaImages";
import { useComposerImageInput } from "../components/ComposerImageButtons";
import { ComposerImageAttachment } from "../components/ComposerImageAttachment";
import type { MediaSend } from "../../agent/media";
import { getCloudflareAccessHeadersForUrl } from "../utils/cloudflareAccessFetch";
import { resolveRunnerMarkdownImage } from "../utils/runnerFileResources";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  DeviceEventEmitter,
  Image,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  View,
} from "react-native";
import { LegendList, type LegendListRef } from "@legendapp/list";
import Reanimated, { FadeIn, FadeOut } from "react-native-reanimated";
import * as Clipboard from "../clipboard";
import { Ionicons } from "@expo/vector-icons";
import { KeyboardAvoidingView } from "../keyboardController";
import { WebView } from "react-native-webview";
import type { ConversationMessage } from "../types/appTypes";
import { useBrowserControlRequests, useBrowserControlTyping } from "../contexts/BrowserControlContext";
import { browserControlTimeline, type BrowserControlTimelineCard } from "../utils/browserControlTimeline";
import { BrowserControlCard } from "../components/BrowserControlCard";
import type { DirectoryMarkerColor } from "../types/directorySessions";
import { useAppStyles } from "../styles";
import { DIRECTORY_MARKER_COLORS } from "../theme/directoryMarkerColors";
import { useVisualTheme } from "../theme/VisualThemeContext";
import { AppModal } from "../components/AppModal";
import { SessionContextMenu, type SessionContextMenuTarget } from "../components/SessionContextMenu";
import { useAppShell } from "../contexts/AppShellContext";
import { useAppSettings } from "../contexts/AppSettingsContext";
import { useConversation } from "../contexts/ConversationContext";
import { usePanelRuntimeStore } from "../contexts/PanelRuntimeStoreContext";
import { usePanelRuntimeController } from "../contexts/PanelRuntimeControllerContext";
import { useYouTubePlayer } from "../contexts/YouTubePlayerContext";
import {
  useDirectoryGitChangedFiles,
} from "../contexts/ChatDiagnosticsContext";
import { useChatComposer } from "../contexts/ChatComposerContext";
import { useChatVisual } from "../contexts/ChatVisualContext";
import { useChatScreen } from "../contexts/ChatScreenContext";
import { useSkiaBoard } from "../contexts/SkiaBoardContext";
import { ChatContextUsageMenu } from "../components/ChatContextUsageMenu";
import { RunningSessionCount } from "../components/RunningSessionCount";
import { SpeedModeButton } from "../components/SpeedModeButton";
import { CodexStatusSummaryMenu } from "../components/CodexStatusSummaryMenu";
import { CommandExecutionRow } from "../components/CommandExecutionRow";
import { BouncingDotsIndicator } from "../components/BouncingDotsIndicator";
import { MarkdownText } from "../components/MarkdownText";
import { PixelRobotIndicator } from "../components/PixelRobotIndicator";
import { SlashCommandSelectMenu } from "../components/SlashCommandSelectMenu";
import { TtsWaveformPlayer } from "../components/TtsWaveformPlayer";
import { YouTubeVideoList } from "../components/YouTubeVideoList";
import { GitDiffPanel } from "../components/GitDiffPanel";
import { InternalContextMessage } from "../components/InternalContextMessage";
import { RunnerMediaViewer } from "../components/RunnerMediaViewer";
import { RunnerFileViewer } from "../components/RunnerFileViewer";
import { WorkspaceFileRenameDialog } from "../components/WorkspaceFileRenameDialog";
import { WorkspaceTextFileEditor } from "../components/WorkspaceTextFileEditor";
import { SessionNoteEditor } from "../components/SessionNoteEditor";
import { runnerSessionValue } from "../utils/runnerClientState";
import { ChatSessionSubagentList } from "../components/ChatSessionSubagentList";
import { ComposerFullscreenEditor } from "../components/ComposerFullscreenEditor";
import { ChatComposerInput, MACOS_CHAT_SUBMIT_KEY_EVENTS } from "../components/ChatComposerInput";
import {
  StreamingSttFooter,
  type StreamingSttFooterHandle,
} from "../components/StreamingSttFooter";
import { useControlledStreamingStt } from "../../appControl/useControlledStreamingStt";
import { useWorkspaceFileMutations } from "../hooks/useWorkspaceFileMutations";
import { useComposerDraftSync } from "../hooks/useComposerPersistence";
import { RunnerWsConnectionStatus, type RunnerWsDataSyncStatus } from "../../runnerWs/RunnerWsConnectionStatus";
import type { ReasoningEffort } from "../utils/settingsParsers";
import { useChatModelSelection } from "../hooks/useChatModelSelection";
import { useChatScrollNavigation } from "../hooks/useChatScrollNavigation";
import { countGitChangedFiles } from "../utils/gitChangedFiles";
import {
  normalizeRunnerPath,
  openRunnerFileContextMenu,
  type RunnerFileViewerTarget,
  type RunnerMediaFile,
} from "../utils/runnerFileContextMenu";
import type { WorkspaceFileTarget } from "../utils/workspaceFiles";
import { deriveSessionExecutionStatusType } from "../utils/sessionExecutionStatus";
import { suggestRunnerWsUrlFromRunnerUrl } from "../utils/urlResolvers";
import { findChatMessageMatches } from "../utils/chatFind";
import { formatMessageTimestampLabel } from "../utils/formatting";
import { formatOutputTokens } from "../utils/messageTokens";
import { useCodexSchedules } from "../../codexSchedules/CodexSchedulesContext";
import { CodexScheduleSettings } from "../../codexSchedules/CodexScheduleSettings";

type ChatFooterSelectTarget = "model" | "think" | "speed";
type DirectoryMenuMode = "actions" | "rename_directory" | "edit_session_title" | "select_marker" | "subagents" | "edit_note";
type ChatScreenMode = "mini_board_popup";
type ChatScreenProps = {
  mode?: ChatScreenMode;
  panelId?: string;
  miniBoardCycleId?: string;
  onTogglePopupPresentation?: () => void;
  onMinimizePopupChat?: () => void;
  onPopupHeaderDragMove?: (offsetY: number) => void;
  onPopupHeaderDragEnd?: (offsetY: number, velocityY: number) => void;
  showPopupMessagesSkeleton?: boolean;
  visible?: boolean;
};
type ChatScrollDiagnosticState = {
  contentHeight: number;
  viewportHeight: number;
  contentSizeHeight: number;
};

const LEGACY_MAIN_PANEL_ID = "main";

function normalizeChatPanelId(panelIdRaw: unknown) {
  const panelId = String(panelIdRaw || "").trim();
  if (!panelId || panelId === LEGACY_MAIN_PANEL_ID) return "";
  return panelId;
}

function isPanelScopedChatView(mode: ChatScreenMode, panelIdRaw: unknown) {
  const panelId = normalizeChatPanelId(panelIdRaw);
  return mode === "mini_board_popup" && !!panelId;
}

const CHAT_ESTIMATED_ITEM_SIZE = 120;
const HISTORY_START_THRESHOLD = 0.1;
const CHAT_INITIAL_SCROLL_SETTLE_MS = 350;
const CHAT_BOTTOM_SETTLE_RETRY_DELAYS_MS = [96, 220] as const;
const CHAT_BOTTOM_RESUME_THRESHOLD_PX = 4;
const VOICE_PANEL_FADE_MS = 220;
const voicePanelFadeIn = FadeIn.duration(VOICE_PANEL_FADE_MS);
const voicePanelFadeOut = FadeOut.duration(VOICE_PANEL_FADE_MS);
export const CHAT_FIND_REQUEST_EVENT = "bittyChatFindRequested";
export const CHAT_FIND_CANCEL_EVENT = "bittyChatFindCancelRequested";
const DIRECTORY_MARKER_OPTIONS: { value: DirectoryMarkerColor; label: string; color: string }[] = [
  { value: "gray", label: "灰", color: DIRECTORY_MARKER_COLORS.gray },
  { value: "red", label: "赤", color: DIRECTORY_MARKER_COLORS.red },
  { value: "yellow", label: "黄", color: DIRECTORY_MARKER_COLORS.yellow },
  { value: "green", label: "緑", color: DIRECTORY_MARKER_COLORS.green },
  { value: "black", label: "黒", color: DIRECTORY_MARKER_COLORS.black },
  { value: "none", label: "なし", color: "transparent" },
];

function getMessageTimeValue(atRaw: unknown) {
  const time = new Date(String(atRaw || "")).getTime();
  return Number.isFinite(time) ? time : 0;
}

export function ChatScreen({
  mode = "mini_board_popup",
  panelId: panelIdRaw = "",
  miniBoardCycleId = "",
  onTogglePopupPresentation,
  onMinimizePopupChat,
  onPopupHeaderDragMove,
  onPopupHeaderDragEnd,
  showPopupMessagesSkeleton = false,
  visible = true,
}: ChatScreenProps) {
  const styles = useAppStyles();
  const { theme } = useVisualTheme();
  const panelId = normalizeChatPanelId(panelIdRaw);
  const isMiniBoardPopupMode = mode === "mini_board_popup";
  const chatScreenStyle = isMiniBoardPopupMode
    ? [styles.chatScreen, styles.chatScreenPopup]
    : styles.chatScreen;
  const chatHeaderStyle = [styles.chatInset, styles.chatHeader, isMiniBoardPopupMode && styles.chatHeaderPopup];
  const isPanelRuntimeView = isPanelScopedChatView(mode, panelId);
  const { getSnapshot } = usePanelRuntimeStore();
  const {
    startNewPanelSession,
    updatePanelSettings,
    hydratePanelFromSessionHistory,
  } = usePanelRuntimeController();
  const { openDrawer } = useAppShell();
  const {
    selectedModelLabel,
    reasoningEffort,
    modelOptions,
    modelRef,
    llmBackend,
    thinkOptions,
    selectModel,
    selectThinkOption,
    autoReplyAfterStt,
  } = useAppSettings();
  const {
    activeYouTubeQueuePositionLabel,
    youtubeVideoMetaById,
    conversationInlineAnchorMessageId,
    showFloatingYouTubePlayer,
    setYoutubeInlineAnchor,
    youtubePlayerVideoId,
    youtubeEmbedHtml,
    youtubeWebViewRef,
    youtubePlayerSession,
    youtubeEmbedOrigin,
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
  } = useYouTubePlayer();
  const {
    isRobotAnimating,
    pixelRobotImage,
    pixelRobotImageStatic,
    chatContextUsedPct,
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
    pixelStatusAnimations,
    llmElapsedLiveMs,
    error,
  } = useChatVisual();
  const {
    composerMessageHistory,
    composerDrafts, composerDraftsLoaded, setComposerDraft, runnerClientStateScopeId,
    managedComposerDraftKeys, setComposerManaged,
    chatComposerInputRef,
    showComposerFullscreenToggle,
    setComposerInputFocused,
    onVoiceSpeechBegin,
    voiceInputDuringTtsAllowed,
    canStopLlmTurn,
    stopLlmTurn,
    setSlashCommandSelectOpen,
    slashCommandOptions,
    onSelectSlashCommand,
  } = useChatComposer();
  const {
    approvalDialogPending,
    setChatScreenLayout,
    setChatViewportHeight,
    handleChatScroll,
    chatContentRef,
    onChatTouchStart,
    onChatTouchEnd,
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
  } = useChatScreen();
  const {
    hasSession: hasSkiaBoardSession,
    acknowledgeAttention,
    addFile: addSkiaBoardFile,
    removeFile: removeSkiaBoardFile,
    hasFile: hasSkiaBoardFile,
    loaded: skiaBoardLoaded,
  } = useSkiaBoard();
  const popupHeaderDragStartPageYRef = useRef<number | null>(null);
  const popupHeaderPanResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, gestureState) => (
      isMiniBoardPopupMode
      && (!!onPopupHeaderDragEnd || !!onMinimizePopupChat)
      && gestureState.dy > 12
      && gestureState.dy > Math.abs(gestureState.dx) * 1.2
    ),
    onPanResponderGrant: (event) => {
      popupHeaderDragStartPageYRef.current = Number(event.nativeEvent.pageY || 0);
      onPopupHeaderDragMove?.(0);
    },
    onPanResponderMove: (event, gestureState) => {
      const startPageY = popupHeaderDragStartPageYRef.current;
      const offsetY = startPageY === null
        ? gestureState.dy
        : Number(event.nativeEvent.pageY || startPageY) - startPageY;
      onPopupHeaderDragMove?.(Math.max(0, offsetY));
    },
    onPanResponderRelease: (event, gestureState) => {
      const startPageY = popupHeaderDragStartPageYRef.current;
      const offsetY = Math.max(0, startPageY === null
        ? gestureState.dy
        : Number(event.nativeEvent.pageY || startPageY) - startPageY);
      popupHeaderDragStartPageYRef.current = null;
      if (onPopupHeaderDragEnd) {
        onPopupHeaderDragEnd(offsetY, gestureState.vy);
      } else if (isMiniBoardPopupMode && onMinimizePopupChat && (offsetY > 44 || gestureState.vy > 0.6)) {
        onMinimizePopupChat();
      }
    },
    onPanResponderTerminate: () => {
      popupHeaderDragStartPageYRef.current = null;
      onPopupHeaderDragEnd?.(0, 0);
    },
    onPanResponderTerminationRequest: () => true,
  }), [isMiniBoardPopupMode, onMinimizePopupChat, onPopupHeaderDragEnd, onPopupHeaderDragMove]);
  const {
    conversationMessages,
    llmSessionRestoreLoading,
    llmSessionRestoreError,
    selectedSessionExecutionFact,
    selectedThreadStatusType,
    hasSelectedDirectory,
    selectedDirectoryDisplayName,
    selectedSessionMarkerColor,
    selectedSessionTitle,
    selectedDirectoryPath,
    transcript,
    canSend,
    replyLoading,
    startNewSession,
    markSelectedSessionUnread,
    reloadSelectedSession,
    renameSelectedDirectory,
    renameSelectedSessionTitle,
    selectSelectedSessionMarkerColor,
    removeSelectedDirectory,
    renameDirectoryForPath,
    renameSessionTitleForSession,
    selectSessionMarkerColorForSession,
    removeDirectoryForPath,
    registeredDirectories,
    directorySessionsById,
    sessionTitleOverridesById,
    sessionNotesById,
    saveSessionNote,
    formatSessionUpdatedAt,
    loadSessionChildren,
    watchSessionChildren,
    openSessionHistoryEntry,
    markSessionRead,
    markSessionUnread,
    showChatBottomToast,
    setTranscript,
    sendReplyTranscript,
    sendReplyRequestForPanelWithTranscript,
    sendReplyTranscriptForPanel,
    cancelReplyRequestForPanel,
    cancelCodexQueuedTurnForMessage,
    logSessionDiag,
    selectedLlmSessionId,
    selectedLlmSessionMaterialized,
  } = useConversation();
  const panelSnapshot = getSnapshot(panelId);
  const miniSourceMessages = panelSnapshot.conversationMessages;
  const miniInheritedSourceMessages = panelSnapshot.inheritedConversationMessages;
  const miniSourceDirectoryDisplayName = panelSnapshot.selectedDirectoryDisplayName;
  const miniSourceSessionTitle = panelSnapshot.selectedSessionTitle;
  const miniSourceSessionMarkerColor = panelSnapshot.selectedSessionMarkerColor;
  const panelContextUsedPct = panelSnapshot.contextUsedPct !== null &&
    typeof panelSnapshot.contextUsedPct !== "undefined" &&
    Number.isFinite(Number(panelSnapshot.contextUsedPct))
    ? Math.max(0, Math.min(100, Math.round(Number(panelSnapshot.contextUsedPct))))
    : null;
  const panelHydrating = Boolean(panelSnapshot.isHydrating);
  const panelReplyLoading = Boolean(panelSnapshot.isResponding);
  const replyLoadingForView = isPanelRuntimeView ? panelReplyLoading : replyLoading;
  const codexCompactRunningForView = isCodexCompactRunning(
    isPanelRuntimeView ? panelSnapshot.selectedSessionId : selectedLlmSessionId
  );
  const canStopLlmTurnForView = (isPanelRuntimeView ? panelReplyLoading : canStopLlmTurn) && !codexCompactRunningForView;
  const llmSessionRestoreLoadingForView = isPanelRuntimeView ? panelHydrating : llmSessionRestoreLoading;
  const historyPending = llmSessionRestoreLoadingForView || panelSnapshot.historyVerified === false;
  const selectedThreadStatusTypeForView = isPanelRuntimeView
    ? deriveSessionExecutionStatusType({
      threadStatusType: panelSnapshot.selectedThreadStatusType,
      isResponding: panelReplyLoading,
      isCompactRunning: codexCompactRunningForView,
    })
    : (String(selectedThreadStatusType || "unknown").trim() || "unknown");
  const [footerSelectOpen, setFooterSelectOpen] = useState<ChatFooterSelectTarget | null>(null);
  const { backendIdForView, normalizedModelRefForView, modelOptionForView,
    selectableModelOptions, reasoningEffortSupportedForView, effortOptionsForView,
    scheduleModelOptions,
    scheduleModelRef, reasoningEffortForView, selectedModelLabelForView,
    selectModelForView, speedSelectionSupported, serviceTierOptions, selectedServiceTier, selectServiceTier } = useChatModelSelection({
    isPanelRuntimeView, panelId, panelSnapshot,
    conversationMessageCount: isPanelRuntimeView
      ? miniInheritedSourceMessages.length + miniSourceMessages.length
      : conversationMessages.length,
    llmBackend, modelRef, reasoningEffort, selectedModelLabel, modelOptions,
    selectModel, updatePanelSettings,
    closePicker: setFooterSelectOpen,
  });
  const fastModeActive = selectedServiceTier.value !== "default";
  const chatContextUsedPctForView = isPanelRuntimeView ? panelContextUsedPct : chatContextUsedPct;
  const chatContextPctTextForView = chatContextUsedPctForView === null ? "--" : `${chatContextUsedPctForView}%`;
  const chatContextRingProgressForView = chatContextUsedPctForView === null
    ? 0
    : Math.max(0, Math.min(1, chatContextUsedPctForView / 100));
  const isPanelSnapshotView = isPanelRuntimeView;
  const hasSelectedDirectoryForView = isPanelSnapshotView
    ? Boolean(String(panelSnapshot.selectedSessionId || panelSnapshot.selectedDirectoryPath || "").trim())
    : hasSelectedDirectory;
  const selectedDirectoryDisplayNameForView = isPanelSnapshotView
    ? (miniSourceDirectoryDisplayName || selectedDirectoryDisplayName)
    : selectedDirectoryDisplayName;
  const selectedSessionTitleForView = isPanelSnapshotView
    ? (miniSourceSessionTitle || selectedSessionTitle)
    : selectedSessionTitle;
  const selectedSessionMarkerColorForView = isPanelRuntimeView
    ? miniSourceSessionMarkerColor
    : selectedSessionMarkerColor;
  const ttsPlaybackMessageIdForView = isPanelRuntimeView
    ? String(panelSnapshot.ttsPlaybackMessageId || "").trim()
    : ttsPlaybackMessageId;
  const showActiveSessionStreamReplyArtifacts = !isPanelRuntimeView;
  const errorForView = isPanelRuntimeView ? "" : error;
  const selectedDirectoryPathForView = isPanelSnapshotView
    ? (String(panelSnapshot.selectedDirectoryPath || "").trim() || selectedDirectoryPath)
    : selectedDirectoryPath;
  const selectedSessionIdForView = isPanelSnapshotView
    ? String(panelSnapshot.selectedSessionId || "").trim()
    : String(selectedLlmSessionId || "").trim();
  const [sessionContextMenuTarget, setSessionContextMenuTarget] = useState<SessionContextMenuTarget | null>(null);
  const { scheduledThreadIds } = useCodexSchedules();
  const hasScheduledExecution = backendIdForView === "codex" && scheduledThreadIds.has(selectedSessionIdForView);
  const sessionNoteForView = runnerSessionValue(sessionNotesById, backendIdForView, selectedSessionIdForView) || "";
  const chatIdentity = JSON.stringify([runnerClientStateScopeId, backendIdForView, selectedSessionIdForView]);
  const selectedSessionMaterializedForView = isPanelSnapshotView
    ? panelSnapshot.sessionMaterialized !== false
    : selectedLlmSessionMaterialized;
  const sessionHistoryPagingState = sessionHistoryPagingById[selectedSessionIdForView];
  const openSessionHistoryEntryForView = useCallback((params: {
    backendId: string;
    sessionId: string;
    source: Parameters<typeof openSessionHistoryEntry>[0]["source"];
    directory: string;
  }) => {
    if (!isPanelRuntimeView) {
      openSessionHistoryEntry(params);
      return;
    }
    const sessionId = String(params.sessionId || "").trim();
    const directory = String(params.directory || "").trim();
    if (!sessionId || !directory) return;
    const diagnosticCycleId = `chat-history-${Date.now().toString(36)}`;
    void hydratePanelFromSessionHistory({
      panelId,
      backendId: params.backendId,
      sessionId,
      directory,
      source: params.source,
      diagnosticCycleId,
    }).then((result) => {
      if (result === "superseded") return;
      if (result === "failed") {
        showChatBottomToast("assistant", "セッションを読み込めませんでした。");
        return;
      }
      markSessionRead(sessionId, params.source, directory, params.backendId);
    }).catch((error) => {
      showChatBottomToast(
        "assistant",
        `セッション読込に失敗しました: ${error instanceof Error ? error.message : String(error)}`
      );
    });
  }, [
    hydratePanelFromSessionHistory,
    isPanelRuntimeView,
    markSessionRead,
    openSessionHistoryEntry,
    panelId,
    showChatBottomToast,
  ]);
  function reloadSessionForView() {
    if (!isPanelRuntimeView) return reloadSelectedSession();
    openSessionHistoryEntryForView({
      backendId: backendIdForView,
      sessionId: selectedSessionIdForView,
      directory: selectedDirectoryPathForView,
      source: "all",
    });
  }
  const gitChangedFiles = useDirectoryGitChangedFiles(selectedDirectoryPathForView);
  const startNewSessionForView = useCallback(() => {
    if (isPanelRuntimeView) {
      startNewPanelSession({
        panelId,
        directory: selectedDirectoryPathForView,
      });
      return;
    }
    startNewSession({ directory: selectedDirectoryPathForView });
  }, [isPanelRuntimeView, panelId, selectedDirectoryPathForView, startNewPanelSession, startNewSession]);
  const allConversationMessagesForView = isPanelSnapshotView
    ? [...miniInheritedSourceMessages, ...miniSourceMessages]
    : conversationMessages;
  const previewingHistory = isPanelRuntimeView && panelHydrating && panelSnapshot.historyVerified === false
    && allConversationMessagesForView.length > 0;
  const [directoryMenuOpen, setDirectoryMenuOpen] = useState(false);
  const [directoryMenuMode, setDirectoryMenuMode] = useState<DirectoryMenuMode>("actions");
  useEffect(() => {
    setDirectoryMenuOpen(false);
    setDirectoryMenuMode("actions");
  }, [chatIdentity]);
  const [directoryRenameInput, setDirectoryRenameInput] = useState("");
  const [directorySessionTitleInput, setDirectorySessionTitleInput] = useState("");
  const [popupComposerFullscreenOpen, setPopupComposerFullscreenOpen] = useState(false);
  const [popupSlashCommandSelectOpen, setPopupSlashCommandSelectOpen] = useState(false);
  const [footerSelectAnchor, setFooterSelectAnchor] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const [executionNowTick, setExecutionNowTick] = useState(0);
  const [gitDiffPanelOpen, setGitDiffPanelOpen] = useState(false);
  const [runnerMedia, setRunnerMedia] = useState<RunnerMediaFile | null>(null);
  const [runnerFileViewerTarget, setRunnerFileViewerTarget] = useState<RunnerFileViewerTarget | null>(null);
  const [chatFindOpen, setChatFindOpen] = useState(false);
  const [chatFindQuery, setChatFindQuery] = useState("");
  const [chatFindCurrentIndex, setChatFindCurrentIndex] = useState(-1);
  const chatFindInputRef = useRef<TextInput | null>(null);
  const modelSelectTriggerRef = useRef<View | null>(null);
  const thinkSelectTriggerRef = useRef<View | null>(null);
  const speedSelectTriggerRef = useRef<View | null>(null);
  const embeddedChatListRef = useRef<LegendListRef | null>(null);
  const popupChatListRef = useRef<LegendListRef | null>(null);
  const didInitialScrollRef = useRef(false);
  const initialSettlingRef = useRef(false);
  const bottomScrollRafRefs = useRef<ReturnType<typeof requestAnimationFrame>[]>([]);
  const bottomScrollTimeoutRefs = useRef<ReturnType<typeof setTimeout>[]>([]);
  const initialSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isAtBottomRef = useRef(true);
  const chatAutoScrollPausedRef = useRef(false);
  const chatScrollDragActiveRef = useRef(false);
  const lastConversationMessageForViewRef = useRef<ConversationMessage | BrowserControlTimelineCard | null>(null);
  const lastConversationMessageIndexForViewRef = useRef(-1);
  const chatScrollDiagnosticRef = useRef<ChatScrollDiagnosticState>({
    contentHeight: 0,
    viewportHeight: 0,
    contentSizeHeight: 0,
  });
  const previousMessageCountRef = useRef(0);
  const previousLastMessageIdRef = useRef("");
  const pendingOlderHistoryRef = useRef(false);
  const requestOlderSessionHistory = useCallback(() => {
    if (
      !didInitialScrollRef.current
      || initialSettlingRef.current
      || !chatAutoScrollPausedRef.current
      || !visible
      || !selectedSessionIdForView
      || !selectedDirectoryPathForView
    ) return;
    pendingOlderHistoryRef.current = previewingHistory;
    if (historyPending) return;
    void loadOlderSessionHistory({
      backendId: backendIdForView,
      sessionId: selectedSessionIdForView,
      directory: selectedDirectoryPathForView,
    });
  }, [backendIdForView, historyPending, loadOlderSessionHistory, previewingHistory, selectedDirectoryPathForView,
    selectedSessionIdForView, visible]);
  // LegendList won't emit a second start event while the user stays at the top.
  useEffect(() => {
    pendingOlderHistoryRef.current = false;
  }, [chatIdentity, panelId, visible]);
  useEffect(() => {
    if (previewingHistory || !pendingOlderHistoryRef.current) return;
    pendingOlderHistoryRef.current = false;
    if (!historyPending) requestOlderSessionHistory();
  }, [historyPending, previewingHistory, requestOlderSessionHistory]);
  const retryOlderSessionHistory = useCallback(() => {
    if (!selectedSessionIdForView || !selectedDirectoryPathForView) return;
    void loadOlderSessionHistory({
      backendId: backendIdForView,
      sessionId: selectedSessionIdForView,
      directory: selectedDirectoryPathForView,
      retry: true,
    });
  }, [backendIdForView, loadOlderSessionHistory, selectedDirectoryPathForView, selectedSessionIdForView]);
  const popupComposerFullscreenInputRef = useRef<TextInput | null>(null);
  const [panelTranscript, setPanelTranscript] = useState("");
  const [panelComposerFocused, setPanelComposerFocused] = useState(false);
  const [chatViewportSize, setChatViewportSize] = useState({ width: 0, height: 0 });
  const [popupChatViewportSize, setPopupChatViewportSize] = useState({ width: 0, height: 0 });
  const miniBoardMountLoggedRef = useRef(false);
  const miniBoardPrevSessionIdRef = useRef("");
  const usesPanelComposerState = isMiniBoardPopupMode && !!panelId;
  const runnerWebSocketManager = useRunnerWebSocketManager();
  const userInput = useChatUserInput(runnerWebSocketManager, backendIdForView, selectedSessionIdForView);
  const transcriptForView = usesPanelComposerState ? panelTranscript : transcript;
  const setRawTranscriptForView = usesPanelComposerState ? setPanelTranscript : setTranscript;
  const mediaDraft = useChatMediaDraft({ runnerUrl, runnerToken, backendId: backendIdForView,
    scopeId: selectedSessionIdForView, text: transcriptForView, setText: setRawTranscriptForView,
    manager: runnerWebSocketManager, setManaged: setComposerManaged });
  useComposerDraftSync({
    backendId: backendIdForView, sessionId: selectedSessionIdForView, scopeId: runnerClientStateScopeId,
    text: panelTranscript, enabled: usesPanelComposerState && !mediaDraft.managed
      && !managedComposerDraftKeys?.includes(JSON.stringify([backendIdForView, selectedSessionIdForView])),
    drafts: composerDrafts, loaded: composerDraftsLoaded,
    setText: setPanelTranscript, setDraft: setComposerDraft,
  });
  const setTranscriptForView = mediaDraft.changeText;
  const replyDraftScope = chatIdentity;
  const replyDraftRef = useRef({ scope: replyDraftScope, text: transcriptForView, changeText: setTranscriptForView });
  replyDraftRef.current = { scope: replyDraftScope, text: transcriptForView, changeText: setTranscriptForView };
  const [composerSubmitRequest, setComposerSubmitRequest] = useState<{ target: string }>();
  const imageInput = useComposerImageInput({
    scope: JSON.stringify([runnerUrl, backendIdForView, selectedSessionIdForView, mediaDraft.identity]),
    paste: mediaDraft.paste,
    onError: (message) => showChatBottomToast("assistant", message),
    selectionLimit: mediaDraft.selectionLimit,
  });
  const hasComposerTextForView = Boolean(transcriptForView.trim() || mediaDraft.images.length);
  const showComposerFullscreenToggleForView = usesPanelComposerState
    ? Platform.OS === "macos" || panelComposerFocused
    : showComposerFullscreenToggle;
  const hasRunnerWsEndpoint = !!suggestRunnerWsUrlFromRunnerUrl(runnerUrl);
  const replyRequest = replyLoadingForView && !codexCompactRunningForView && !userInput.requests.length
    ? userInput.replyRequest : undefined;
  const submitTarget = replyRequest?.requestId ?? chatIdentity;
  const draftReady = !historyPending && hasRunnerWsEndpoint
    && !imageInput.busy && !mediaDraft.preparing && !mediaDraft.conflict && !mediaDraft.pending;
  const canSendForView = draftReady && hasComposerTextForView && (!replyLoadingForView || codexCompactRunningForView)
    && (!mediaDraft.unknown || mediaDraft.retryReady);
  const [sendingReply, setSendingReply] = useState<typeof replyRequest>();
  const submittingReply = sendingReply && sendingReply.runId === replyRequest?.runId;
  const canReply = draftReady && userInput.connected && !mediaDraft.unknown && !mediaDraft.images.length && !submittingReply;
  const blockingRequest = userInput.requests[0];
  const { questionMessage, answeringQuestion, skipQuestion } = useOptionalQuestion(chatIdentity, allConversationMessagesForView, replyRequest);
  const canShowQuestion = !blockingRequest && !historyPending && (!replyLoadingForView || !!replyRequest?.itemId);
  const pinnedQuestion = canShowQuestion ? questionMessage : undefined;
  const canSendTurnInput = !!replyRequest && canReply && hasComposerTextForView;
  const selectedSessionExecutionFactForView = useMemo(() => {
    if (!isMiniBoardPopupMode) return selectedSessionExecutionFact;
    const panelSessionId = String(panelSnapshot.selectedSessionId || "").trim();
    const factSessionId = String(selectedSessionExecutionFact?.sessionId || "").trim();
    if (!panelSessionId || !factSessionId || panelSessionId !== factSessionId) return null;
    return selectedSessionExecutionFact;
  }, [isMiniBoardPopupMode, panelSnapshot.selectedSessionId, selectedSessionExecutionFact]);

  const miniMessages = useMemo(
    () => miniSourceMessages
      .filter((message) => String(message.content || "").trim().length > 0)
      .slice(-8),
    [miniSourceMessages]
  );
  const miniBoardLastSourceMessage = miniSourceMessages.length > 0
    ? miniSourceMessages[miniSourceMessages.length - 1]
    : null;
  const miniBoardLastSourceMessagePreview = String(miniBoardLastSourceMessage?.content || "").slice(0, 80);
  const miniBoardSnapshotLogKey = isMiniBoardPopupMode
    ? [
      miniBoardCycleId,
      panelId,
      mode,
      panelSnapshot.selectedSessionId,
      panelSnapshot.selectedDirectoryPath,
      panelSnapshot.modelRef,
      panelSnapshot.reasoningEffort,
      panelSnapshot.isResponding ? "responding" : "idle",
      panelHydrating ? "hydrating" : "ready",
      miniSourceMessages.length,
      miniBoardLastSourceMessage?.id || "",
      miniBoardLastSourceMessage?.role || "",
      String(miniBoardLastSourceMessage?.content || "").length,
      miniBoardLastSourceMessagePreview,
    ].join("|")
    : "";
  const conversationMessagesForView = useMemo(() => pinnedQuestion
    ? allConversationMessagesForView.filter((message) => message !== pinnedQuestion)
    : allConversationMessagesForView, [allConversationMessagesForView, pinnedQuestion]);
  const browserInputs = useBrowserControlRequests({ kind: "session", sessionRef: {
    backendId: backendIdForView, nativeSessionId: selectedSessionIdForView || null,
  }, cwd: selectedDirectoryPathForView });
  const browserControlActive = browserInputs.some((request) => request.status === "starting" || request.status === "active");
  const browserTyping = useBrowserControlTyping(browserInputs);
  // Mount the one-use viewer outside virtualized chat rows, even when scrolled away from the latest message.
  const unlock = browserInputs.find((request) => request.developmentUnlock && ["pending", "starting", "active"].includes(request.status));
  const timelineItems = useMemo(() => browserControlTimeline(conversationMessagesForView, browserInputs.filter((request) => request !== unlock)), [conversationMessagesForView, browserInputs, unlock]);
  const messageIndexById = useMemo(() => new Map(conversationMessagesForView.map((message, index) => [message.id, index])), [conversationMessagesForView]);
  const showMessagesSkeletonForView = isMiniBoardPopupMode && (showPopupMessagesSkeleton || panelHydrating) && !previewingHistory;
  useEffect(() => {
    if (!visible || !selectedSessionIdForView || !selectedSessionMaterializedForView
      || showMessagesSkeletonForView || historyPending) return;
    if (AppState.currentState === "active") {
      acknowledgeAttention(backendIdForView, selectedSessionIdForView);
      return;
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") acknowledgeAttention(backendIdForView, selectedSessionIdForView);
    });
    return () => subscription.remove();
  }, [acknowledgeAttention, backendIdForView, historyPending, selectedSessionIdForView,
    selectedSessionMaterializedForView, showMessagesSkeletonForView, visible]);
  const connectionDataSync = useMemo<RunnerWsDataSyncStatus>(() => {
    const selectedSessionIdForSync = isPanelSnapshotView
      ? String(panelSnapshot.selectedSessionId || "").trim()
      : String(selectedLlmSessionId || "").trim();
    const lastMessage = allConversationMessagesForView[allConversationMessagesForView.length - 1] ?? null;
    const messageCount = allConversationMessagesForView.length;
    const lastUpdatedAtMs = getMessageTimeValue(lastMessage?.at);
    const totalCount = selectedSessionIdForSync || messageCount > 0 ? 1 : 0;
    if (llmSessionRestoreLoadingForView) {
      return {
        status: "loading",
        label: panelSnapshot.historyRetrying ? "再接続中…" : previewingHistory ? "同期中" : "取得中",
        detail: selectedSessionIdForSync ? "選択セッション取得中" : "セッション取得中",
        totalCount,
        loadingCount: 1,
        staleCount: 0,
        errorCount: 0,
        lastUpdatedAtMs,
      };
    }
    const restoreError = isPanelSnapshotView
      ? (panelSnapshot.historyVerified === false ? "セッションの同期に失敗しました" : "")
      : String(llmSessionRestoreError || "").trim();
    if (restoreError) {
      return {
        status: "error",
        label: "取得失敗",
        detail: restoreError,
        totalCount,
        loadingCount: 0,
        staleCount: 0,
        errorCount: 1,
        lastUpdatedAtMs,
      };
    }
    if (!hasSelectedDirectoryForView) {
      return {
        status: "unknown",
        label: "同期不明",
        detail: "ディレクトリ未選択",
        totalCount: 0,
        loadingCount: 0,
        staleCount: 0,
        errorCount: 0,
        lastUpdatedAtMs,
      };
    }
    if (selectedSessionIdForSync && messageCount <= 0) {
      return {
        status: "stale",
        label: "未取得",
        detail: "会話データなし",
        totalCount: 1,
        loadingCount: 0,
        staleCount: 1,
        errorCount: 0,
        lastUpdatedAtMs,
      };
    }
    if (!selectedSessionIdForSync && messageCount <= 0) {
      return {
        status: "unknown",
        label: "同期不明",
        detail: "新規チャット",
        totalCount: 0,
        loadingCount: 0,
        staleCount: 0,
        errorCount: 0,
        lastUpdatedAtMs,
      };
    }
    return {
      status: "ok",
      label: "表示中",
      detail: `メッセージ${messageCount}件表示中`,
      totalCount: 1,
      loadingCount: 0,
      staleCount: 0,
      errorCount: 0,
      lastUpdatedAtMs,
    };
  }, [
    allConversationMessagesForView,
    hasSelectedDirectoryForView,
    isPanelSnapshotView,
    llmSessionRestoreError,
    llmSessionRestoreLoadingForView,
    previewingHistory,
    panelSnapshot.historyVerified,
    panelSnapshot.historyRetrying,
    panelSnapshot.selectedSessionId,
    selectedLlmSessionId,
  ]);
  lastConversationMessageForViewRef.current = timelineItems[timelineItems.length - 1] ?? null;
  lastConversationMessageIndexForViewRef.current = timelineItems.length - 1;
  const chatListRefForView = isMiniBoardPopupMode ? popupChatListRef : embeddedChatListRef;
  const handleChatTouchStartForView = isMiniBoardPopupMode ? undefined : onChatTouchStart;
  const handleChatTouchEndForView = isMiniBoardPopupMode ? undefined : onChatTouchEnd;
  const currentChatViewportSize = isMiniBoardPopupMode ? popupChatViewportSize : chatViewportSize;
  const estimatedChatListSize = currentChatViewportSize.width > 0 && currentChatViewportSize.height > 0
    ? currentChatViewportSize
    : undefined;
  const keyboardVerticalOffset = Platform.OS === "ios"
    ? (isMiniBoardPopupMode ? 0 : 6)
    : 0;
  const conversationScrollResetKey = [
    isMiniBoardPopupMode ? "popup" : "full",
    panelId,
    isPanelSnapshotView
      ? String(panelSnapshot.selectedSessionId || "").trim()
      : "",
    selectedDirectoryPathForView,
    selectedSessionTitleForView,
  ].join("|");
  const latestMessageForLayout = conversationMessagesForView[conversationMessagesForView.length - 1] ?? null;
  const chatListLayoutVersion = [
    conversationScrollResetKey,
    conversationMessagesForView.length,
    latestMessageForLayout?.id || "",
    latestMessageForLayout?.role || "",
    String(latestMessageForLayout?.content || "").length,
  ].join("|");
  const clearPendingBottomScrollFrames = useCallback(() => {
    bottomScrollRafRefs.current.forEach((frame) => cancelAnimationFrame(frame));
    bottomScrollRafRefs.current = [];
    bottomScrollTimeoutRefs.current.forEach((timer) => clearTimeout(timer));
    bottomScrollTimeoutRefs.current = [];
  }, []);
  const cancelPendingChatBottomSettling = useCallback(() => {
    initialSettlingRef.current = false;
    if (initialSettleTimerRef.current !== null) {
      clearTimeout(initialSettleTimerRef.current);
      initialSettleTimerRef.current = null;
    }
    clearPendingBottomScrollFrames();
  }, [clearPendingBottomScrollFrames]);
  const pauseChatAutoScrollForInteraction = useCallback(() => {
    chatAutoScrollPausedRef.current = true;
    cancelPendingChatBottomSettling();
  }, [cancelPendingChatBottomSettling]);
  const queueBottomScrollFrame = useCallback((callback: () => void) => {
    const frame = requestAnimationFrame(() => {
      bottomScrollRafRefs.current = bottomScrollRafRefs.current.filter((queuedFrame) => queuedFrame !== frame);
      callback();
    });
    bottomScrollRafRefs.current.push(frame);
  }, []);
  const queueBottomScrollRetry = useCallback((delayMs: number, callback: () => void) => {
    const timer = setTimeout(() => {
      bottomScrollTimeoutRefs.current = bottomScrollTimeoutRefs.current.filter((queuedTimer) => queuedTimer !== timer);
      callback();
    }, delayMs);
    bottomScrollTimeoutRefs.current.push(timer);
  }, []);
  const scrollChatListToLastMessageTarget = useCallback((animated = false) => {
    const list = chatListRefForView.current;
    if (!list) return;
    const lastMessage = lastConversationMessageForViewRef.current;
    const lastIndex = lastConversationMessageIndexForViewRef.current;
    if (!lastMessage || lastIndex < 0) return;
    try {
      list.scrollItemIntoView({ item: lastMessage, animated });
      return;
    } catch {
      // Fall back to index targeting when item lookup is not available yet.
    }
    try {
      list.scrollToIndex({
        index: lastIndex,
        animated,
        viewPosition: 1,
      });
    } catch {
      list.scrollToEnd({ animated });
    }
  }, [chatListRefForView]);
  const scrollChatListToMeasuredBottom = useCallback((animated = false) => {
    const list = chatListRefForView.current;
    if (!list) return;
    const diagnostic = chatScrollDiagnosticRef.current;
    const contentHeight = Math.max(diagnostic.contentHeight, diagnostic.contentSizeHeight);
    const viewportHeight = diagnostic.viewportHeight || currentChatViewportSize.height;
    if (contentHeight <= 0 || viewportHeight <= 0) return;
    list.scrollToOffset({
      offset: Math.max(0, contentHeight - viewportHeight + 2),
      animated,
    });
  }, [chatListRefForView, currentChatViewportSize.height]);
  const scrollChatListToBottom = useCallback((animated = false) => {
    clearPendingBottomScrollFrames();
    queueBottomScrollFrame(() => {
      chatListRefForView.current?.scrollToEnd({ animated });
      scrollChatListToLastMessageTarget(animated);
      scrollChatListToMeasuredBottom(animated);
    });
  }, [
    chatListRefForView,
    clearPendingBottomScrollFrames,
    queueBottomScrollFrame,
    scrollChatListToLastMessageTarget,
    scrollChatListToMeasuredBottom,
  ]);
  const resumeChatAutoScroll = useCallback(() => {
    if (browserControlActive) return;
    chatAutoScrollPausedRef.current = false;
    isAtBottomRef.current = true;
  }, [browserControlActive]);
  const {
    handleScrollInteractionBegin: handleChatScrollInteractionBegin,
    handleScrollInteractionEnd: handleChatScrollInteractionEnd,
    handleTouchCancel: handleChatTouchCancelForAutoScroll,
    handleTouchEnd: handleChatTouchEndForAutoScroll,
    handleTouchStart: handleChatTouchStartForAutoScroll,
    handleViewableItemsChanged: handleChatViewableItemsChanged,
    resetNavigation: resetChatScrollNavigation,
    scrollToBottomAndResume: resumeChatAtBottom,
    scrollToMessage,
    scrollToPreviousUser: scrollChatListToPreviousUser,
    shouldKeepAutoScrollPaused,
  } = useChatScrollNavigation({
    messages: timelineItems,
    listRef: chatListRefForView,
    isAtBottomRef,
    interactionActiveRef: chatScrollDragActiveRef,
    pauseAutoScroll: pauseChatAutoScrollForInteraction,
    resumeAutoScroll: resumeChatAutoScroll,
    scrollToBottom: scrollChatListToBottom,
    onTouchStart: handleChatTouchStartForView,
    onTouchEnd: handleChatTouchEndForView,
    deepLinkTarget: sessionDeepLinkJumpTarget,
    sessionId: selectedSessionIdForView,
    onDeepLinkHandled: clearSessionDeepLinkJumpTarget,
  });
  const chatFindMatches = useMemo(
    () => findChatMessageMatches(conversationMessagesForView, chatFindQuery),
    [chatFindQuery, conversationMessagesForView]
  );
  const safeChatFindCurrentIndex = chatFindMatches.length > 0
    ? Math.min(Math.max(chatFindCurrentIndex, 0), chatFindMatches.length - 1)
    : -1;
  const activeChatFindMatch = safeChatFindCurrentIndex >= 0
    ? chatFindMatches[safeChatFindCurrentIndex]
    : null;
  const openChatFind = useCallback(() => {
    setChatFindOpen(true);
    requestAnimationFrame(() => chatFindInputRef.current?.focus());
  }, []);
  const closeChatFind = useCallback(() => {
    setChatFindOpen(false);
    setChatFindQuery("");
    setChatFindCurrentIndex(-1);
    chatFindInputRef.current?.blur();
  }, []);
  const scrollToChatFindMatch = useCallback((match: (typeof chatFindMatches)[number] | undefined) => {
    if (!match) return;
    const message = conversationMessagesForView[match.messageIndex];
    if (!message || message.id !== match.messageId) return;
    scrollToMessage(message, 0.2);
  }, [conversationMessagesForView, scrollToMessage]);
  const changeChatFindQuery = useCallback((query: string) => {
    const matches = findChatMessageMatches(conversationMessagesForView, query);
    setChatFindQuery(query);
    setChatFindCurrentIndex(matches.length > 0 ? 0 : -1);
    scrollToChatFindMatch(matches[0]);
  }, [conversationMessagesForView, scrollToChatFindMatch]);
  const moveChatFind = useCallback((direction: -1 | 1) => {
    if (chatFindMatches.length === 0) return;
    const nextIndex = (safeChatFindCurrentIndex + direction + chatFindMatches.length) % chatFindMatches.length;
    setChatFindCurrentIndex(nextIndex);
    scrollToChatFindMatch(chatFindMatches[nextIndex]);
  }, [chatFindMatches, safeChatFindCurrentIndex, scrollToChatFindMatch]);
  useEffect(() => {
    if (Platform.OS !== "macos") return;
    const subscription = DeviceEventEmitter.addListener(CHAT_FIND_REQUEST_EVENT, openChatFind);
    return () => subscription.remove();
  }, [openChatFind]);

  useEffect(() => {
    if (Platform.OS !== "macos" || !chatFindOpen) return;
    const subscription = DeviceEventEmitter.addListener(CHAT_FIND_CANCEL_EVENT, closeChatFind);
    return () => subscription.remove();
  }, [chatFindOpen, closeChatFind]);

  useEffect(() => {
    setChatFindCurrentIndex(chatFindMatches.length > 0 ? 0 : -1);
  }, [conversationScrollResetKey]);

  useEffect(() => {
    if (chatFindMatches.length === 0) {
      if (chatFindCurrentIndex !== -1) setChatFindCurrentIndex(-1);
      return;
    }
    if (chatFindCurrentIndex < 0 || chatFindCurrentIndex >= chatFindMatches.length) {
      setChatFindCurrentIndex(0);
    }
  }, [chatFindCurrentIndex, chatFindMatches.length]);

  const chatListRevision = `${chatListLayoutVersion}|find:${chatFindOpen ? activeChatFindMatch?.messageId || "" : ""}:${activeChatFindMatch?.offset ?? -1}|browser:${browserInputs.map((request) => `${request.requestId}:${request.status}`).join(",")}`;
  const scrollChatListToBottomSettled = useCallback((animated = false) => {
    clearPendingBottomScrollFrames();
    const scrollToBottomOnNextFrame = (nextAnimated: boolean) => {
      queueBottomScrollFrame(() => {
        if (chatAutoScrollPausedRef.current) return;
        chatListRefForView.current?.scrollToEnd({ animated: nextAnimated });
        scrollChatListToLastMessageTarget(nextAnimated);
        scrollChatListToMeasuredBottom(nextAnimated);
      });
    };
    queueBottomScrollFrame(() => {
      if (chatAutoScrollPausedRef.current) return;
      chatListRefForView.current?.scrollToEnd({ animated });
      scrollChatListToLastMessageTarget(animated);
      scrollChatListToMeasuredBottom(animated);
      queueBottomScrollFrame(() => {
        if (chatAutoScrollPausedRef.current) return;
        chatListRefForView.current?.scrollToEnd({ animated: false });
        scrollChatListToLastMessageTarget(false);
        scrollChatListToMeasuredBottom(false);
        queueBottomScrollFrame(() => {
          if (chatAutoScrollPausedRef.current) return;
          chatListRefForView.current?.scrollToEnd({ animated: false });
          scrollChatListToLastMessageTarget(false);
          scrollChatListToMeasuredBottom(false);
        });
      });
    });
    CHAT_BOTTOM_SETTLE_RETRY_DELAYS_MS.forEach((delayMs) => {
      queueBottomScrollRetry(delayMs, () => {
        scrollToBottomOnNextFrame(false);
      });
    });
  }, [
    chatListRefForView,
    clearPendingBottomScrollFrames,
    queueBottomScrollFrame,
    queueBottomScrollRetry,
    scrollChatListToLastMessageTarget,
    scrollChatListToMeasuredBottom,
  ]);
  const updateChatViewportSizeForView = useCallback((widthRaw: number, heightRaw: number) => {
    const width = Number.isFinite(widthRaw) ? widthRaw : 0;
    const height = Number.isFinite(heightRaw) ? heightRaw : 0;
    const setViewportSize = isMiniBoardPopupMode ? setPopupChatViewportSize : setChatViewportSize;
    setViewportSize((prev) => {
      if (Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1) return prev;
      return { width, height };
    });
    if (!isMiniBoardPopupMode) {
      setChatViewportHeight(height);
    }
  }, [isMiniBoardPopupMode, setChatViewportHeight]);
  const maybeSettleChatListToBottom = useCallback(() => {
    if (chatAutoScrollPausedRef.current) return;
    if (!initialSettlingRef.current) return;
    scrollChatListToBottomSettled(false);
  }, [scrollChatListToBottomSettled]);
  const getConversationMessageItemType = useCallback((message: ConversationMessage) => {
    if (message.kind === "internal_context" || message.kind === "unclassified_context" || message.kind === "sidechain") {
      return "internal_context";
    }
    return message.role === "assistant" ? "assistant" : "user";
  }, []);
  const getEstimatedConversationMessageSize = useCallback((
    _index: number,
    message: ConversationMessage,
    itemType: string | undefined
  ) => {
    const resolvedItemType = itemType || getConversationMessageItemType(message);
    if (resolvedItemType === "internal_context") return 72;
    const content = String(message.content || "");
    const len = content.length;
    const lineCount = content.length > 0 ? content.split(/\r\n|\r|\n/).length : 1;
    const codeFenceCount = content.match(/```/g)?.length ?? 0;
    const hasCodeBlock = content.includes("```");
    const hasList = /(^|\n)\s*([-*]|\d+\.)\s+/.test(content);
    const hasTable = /(^|\n)\s*\|.+\|\s*(\n|$)/.test(content);
    const hasMedia = Array.isArray(message.youtubeVideoIds) && message.youtubeVideoIds.length > 0;
    const hasWaveform = Array.isArray(message.ttsWaveform) && message.ttsWaveform.length > 0;
    let size = resolvedItemType === "assistant" ? 120 : 92;
    if (len >= 80) size = resolvedItemType === "assistant" ? 220 : 170;
    if (len >= 300) size = resolvedItemType === "assistant" ? 360 : 260;
    if (len >= 1000) size = resolvedItemType === "assistant" ? 620 : 440;
    if (len >= 2400) size = resolvedItemType === "assistant" ? 920 : 700;
    size = Math.max(size, 72 + lineCount * 24);
    if (hasCodeBlock) size += 160 + codeFenceCount * 32;
    if (hasList) size += Math.min(220, lineCount * 12);
    if (hasTable) size += Math.min(260, lineCount * 16);
    if (hasMedia) size += 240;
    if (hasWaveform && resolvedItemType === "assistant") size += 58;
    return Math.min(size, 1_400);
  }, [getConversationMessageItemType]);
  const handleChatScrollForView = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = Number(event?.nativeEvent?.contentOffset?.y || 0);
    const contentHeight = Number(event?.nativeEvent?.contentSize?.height || 0);
    const viewportHeight = Number(event?.nativeEvent?.layoutMeasurement?.height || 0);
    if (offsetY > viewportHeight * HISTORY_START_THRESHOLD) pendingOlderHistoryRef.current = false;
    const distanceToBottom = Math.max(0, contentHeight - (offsetY + viewportHeight));
    chatScrollDiagnosticRef.current.contentHeight = contentHeight;
    chatScrollDiagnosticRef.current.viewportHeight = viewportHeight;
    const isAtBottom = distanceToBottom <= CHAT_BOTTOM_RESUME_THRESHOLD_PX;
    isAtBottomRef.current = isAtBottom;
    shouldKeepAutoScrollPaused(isAtBottom);
    if (!isMiniBoardPopupMode) {
      handleChatScroll(event);
    }
  }, [handleChatScroll, isMiniBoardPopupMode, shouldKeepAutoScrollPaused]);
  const handleChatContentSizeChangeForView = useCallback((_widthRaw: number, heightRaw: number) => {
    const previousHeight = chatScrollDiagnosticRef.current.contentSizeHeight;
    const nextHeight = Number(heightRaw || 0);
    chatScrollDiagnosticRef.current.contentSizeHeight = nextHeight;
    updateYouTubeInlineLayoutFromAnchor();
    if (
      nextHeight > previousHeight &&
      didInitialScrollRef.current &&
      !initialSettlingRef.current &&
      !chatAutoScrollPausedRef.current
    ) {
      scrollChatListToBottom(true);
      return;
    }
    maybeSettleChatListToBottom();
  }, [maybeSettleChatListToBottom, scrollChatListToBottom, updateYouTubeInlineLayoutFromAnchor]);
  const handleChatItemSizeChangedForView = useCallback(() => {
    maybeSettleChatListToBottom();
  }, [maybeSettleChatListToBottom]);
  useEffect(() => {
    if (!isMiniBoardPopupMode) return;
    if (miniBoardMountLoggedRef.current) return;
    miniBoardMountLoggedRef.current = true;
    logSessionDiag("mini_board_chat_screen_first_effect", {
      miniBoardCycleId,
      panelId,
      mode,
      selectedSessionId: panelSnapshot.selectedSessionId,
      selectedDirectoryPath: panelSnapshot.selectedDirectoryPath,
      selectedDirectoryDisplayName: panelSnapshot.selectedDirectoryDisplayName,
      selectedSessionTitle: panelSnapshot.selectedSessionTitle,
      modelRef: panelSnapshot.modelRef,
      reasoningEffort: panelSnapshot.reasoningEffort,
      contextUsedPct: panelSnapshot.contextUsedPct,
      isResponding: panelSnapshot.isResponding,
      messageCount: miniSourceMessages.length,
    }, { throttleMs: 0 });
    return () => {
      logSessionDiag("mini_board_chat_screen_unmounted", {
        miniBoardCycleId,
        panelId,
      }, { throttleMs: 0 });
    };
  }, [
    isMiniBoardPopupMode,
    logSessionDiag,
    miniBoardCycleId,
    miniSourceMessages.length,
    mode,
    panelId,
    panelSnapshot.selectedDirectoryDisplayName,
    panelSnapshot.selectedDirectoryPath,
    panelSnapshot.modelRef,
    panelSnapshot.reasoningEffort,
    panelSnapshot.contextUsedPct,
    panelSnapshot.isResponding,
    panelSnapshot.selectedSessionId,
    panelSnapshot.selectedSessionTitle,
  ]);
  useEffect(() => {
    if (!isMiniBoardPopupMode) return;
    const nextSessionId = String(panelSnapshot.selectedSessionId || "").trim();
    const prevSessionId = String(miniBoardPrevSessionIdRef.current || "").trim();
    if (prevSessionId && prevSessionId !== nextSessionId) {
      logSessionDiag("mini_board_chat_screen_session_changed", {
        miniBoardCycleId,
        panelId,
        prevSessionId,
        nextSessionId,
        selectedDirectoryPath: panelSnapshot.selectedDirectoryPath,
      }, { throttleMs: 0 });
    }
    miniBoardPrevSessionIdRef.current = nextSessionId;
  }, [isMiniBoardPopupMode, logSessionDiag, miniBoardCycleId, panelId, panelSnapshot.selectedDirectoryPath, panelSnapshot.selectedSessionId]);
  useEffect(() => {
    if (!isMiniBoardPopupMode) return;
    logSessionDiag("mini_board_panel_snapshot_applied", {
      miniBoardCycleId,
      panelId,
      selectedSessionId: panelSnapshot.selectedSessionId,
      selectedDirectoryPath: panelSnapshot.selectedDirectoryPath,
      selectedDirectoryDisplayName: panelSnapshot.selectedDirectoryDisplayName,
      selectedSessionTitle: panelSnapshot.selectedSessionTitle,
      modelRef: panelSnapshot.modelRef,
      reasoningEffort: panelSnapshot.reasoningEffort,
      isResponding: panelSnapshot.isResponding,
      messageCount: miniSourceMessages.length,
      lastMessageId: miniBoardLastSourceMessage?.id || "",
      lastMessageRole: miniBoardLastSourceMessage?.role || "",
      lastMessageContentLength: String(miniBoardLastSourceMessage?.content || "").length,
      lastMessagePreview: miniBoardLastSourceMessagePreview,
      miniMessageCount: miniMessages.length,
    }, { throttleMs: 0 });
  }, [
    isMiniBoardPopupMode,
    logSessionDiag,
    miniBoardCycleId,
    miniBoardLastSourceMessage?.id,
    miniBoardLastSourceMessage?.role,
    miniMessages.length,
    miniBoardLastSourceMessagePreview,
    miniBoardSnapshotLogKey,
    miniSourceMessages.length,
    panelId,
    panelSnapshot.selectedDirectoryDisplayName,
    panelSnapshot.selectedDirectoryPath,
    panelSnapshot.modelRef,
    panelSnapshot.reasoningEffort,
    panelSnapshot.isResponding,
    panelSnapshot.selectedSessionId,
    panelSnapshot.selectedSessionTitle,
  ]);
  const sendReplyTranscriptByPanel = useCallback(async (transcriptOverride?: string, onAccepted?: () => void) => {
    const text = (transcriptOverride ?? transcriptForView).trim();
    const blockedReason = imageInput.busy ? "picking_images"
      : mediaDraft.preparing ? "waiting_for_images"
      : panelSnapshot.historyVerified === false ? "history_verifying"
      : !text && !mediaDraft.images.length ? "empty_text"
      : llmSessionRestoreLoadingForView ? "session_restoring"
      : !hasRunnerWsEndpoint ? "runner_endpoint_missing"
      : replyLoadingForView && !codexCompactRunningForView ? "reply_loading" : "";
    if (blockedReason) {
      if (onAccepted) logSessionDiag("stt_send_blocked", {
        panelId, reason: blockedReason, chars: text.length,
      }, { throttleMs: 0 });
      return Promise.resolve();
    }
    let media: MediaSend | undefined;
    try {
      const prepared = await mediaDraft.prepare(text);
      if (prepared === null) return;
      media = prepared;
      if (prepared && replyDraftRef.current.scope !== replyDraftScope) return;
      if (!prepared && mediaDraft.images.length) throw new Error("画像の準備ができませんでした。接続を確認してください。");
      const sentText = prepared ? prepared.input.blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n") : text;
      const managedCommand = mediaDraft.managed && !prepared && Boolean(parseSlashCommandInput(text));
      const sendOptions = prepared || onAccepted || managedCommand ? { ...(prepared ? { media: prepared } : {}), onAccepted: () => {
        if (prepared) void mediaDraft.admitted(prepared).catch((error) => showChatBottomToast("assistant", error.message));
        else if (managedCommand) void mediaDraft.commandAccepted(text).catch((error) => showChatBottomToast("assistant", error.message));
        onAccepted?.();
      }, ...(prepared ? { onNativeAccepted: () => void mediaDraft.accepted(prepared).catch((error) => showChatBottomToast("assistant", error.message)) } : {}) } : undefined;
      return await (usesPanelComposerState ? sendReplyTranscriptForPanel(panelId, sentText, sendOptions) : sendReplyTranscript(media ? sentText : transcriptOverride, sendOptions));
    } catch (error) {
      if (replyDraftRef.current.scope === replyDraftScope) {
        showChatBottomToast("assistant", error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (media) void mediaDraft.sendFinished(media).catch(() => {});
    }
  }, [
    mediaDraft, imageInput.busy, replyDraftScope, showChatBottomToast,
    codexCompactRunningForView,
    hasRunnerWsEndpoint,
    llmSessionRestoreLoadingForView,
    panelSnapshot.historyVerified,
    logSessionDiag,
    panelId,
    replyLoadingForView,
    sendReplyTranscript,
    sendReplyTranscriptForPanel,
    transcriptForView,
    usesPanelComposerState,
  ]);
  // Only the iPhone composer button can change caller labels. Dictation,
  // queued sends, retries and replies to agent questions use the regular path.
  const choosingCaller = useRef(false);
  const sendComposerText = async () => {
    if (Platform.OS === "macos") {
      setComposerSubmitRequest({ target: submitTarget });
      return;
    }
    if (replyRequest) return sendTurnInput(transcriptForView, () => {
      const draft = replyDraftRef.current;
      if (draft.text === transcriptForView) draft.changeText("");
    });
    chatComposerInputRef.current?.blur();
    if (choosingCaller.current) return;
    const current = () => replyDraftRef.current.scope === replyDraftScope && replyDraftRef.current.text === transcriptForView;
    const rename = mediaDraft.images.length || mediaDraft.retryReady || mediaDraft.unknown
      ? undefined : renameCallerFromChat(transcriptForView, current);
    if (!rename) return sendReplyTranscriptByPanel();
    choosingCaller.current = true;
    try {
      const result = await rename;
      if (result === "cancel" || !current()) return;
      if (result === "chat") return sendReplyTranscriptByPanel();
      replyDraftRef.current.changeText("");
      showChatBottomToast("assistant", result.message);
    } catch {
      showChatBottomToast("assistant", "着信名を変更できませんでした。設定の「着信識別」を確認してください。");
    } finally {
      choosingCaller.current = false;
    }
  };
  const sendQuestionAnswer = (text: string) => usesPanelComposerState
    ? sendReplyTranscriptForPanel(panelId, text, { source: "question" })
    : sendReplyTranscript(text, { source: "question" });
  const sendTurnInput = async (value: string, onAccepted?: () => void) => {
    if (!replyRequest || !canReply || !value.trim()) return;
    setSendingReply(replyRequest);
    try {
      await userInput.respond(replyRequest, { text: value.trim() });
      const draft = replyDraftRef.current;
      if (draft.scope !== replyDraftScope) return;
      onAccepted?.();
      showChatBottomToast("assistant", answeringQuestion ? "回答を送信しました" : "追加の指示を送信しました");
    } catch (error) {
      if (replyDraftRef.current.scope === replyDraftScope) {
        showChatBottomToast("assistant", error instanceof Error ? error.message : String(error));
      }
    } finally {
      setSendingReply((current) => current === replyRequest ? undefined : current);
    }
  };
  const streamingSttFooterRef = useRef<StreamingSttFooterHandle>(null);
  const handleStreamingSttSample = useCallback((sample: number) => {
    streamingSttFooterRef.current?.pushSample(sample);
  }, []);
  const handleStreamingSttUsage = useCallback((usage: Parameters<StreamingSttFooterHandle["updateUsage"]>[0]) => {
    streamingSttFooterRef.current?.updateUsage(usage);
  }, []);
  const sendStreamingTranscript = useCallback(async (text: string, onAccepted: () => void) => {
    let accepted = false;
    await sendReplyTranscriptByPanel(text, () => {
      accepted = true;
      onAccepted();
    });
    if (!accepted) {
      logSessionDiag("stt_send_returned_without_acceptance", {
        panelId, chars: text.length,
      }, { throttleMs: 0 });
      throw new Error("streaming_stt_transcript_not_accepted");
    }
  }, [logSessionDiag, panelId, sendReplyTranscriptByPanel]);
  const reportStreamingSttError = useCallback((message: string) => {
    showChatBottomToast("assistant", message);
  }, [showChatBottomToast]);
  const streamingStt = useControlledStreamingStt({
    target: { kind: "session", sessionRef: { backendId: backendIdForView, nativeSessionId: selectedSessionMaterializedForView ? selectedSessionIdForView || null : null }, cwd: selectedDirectoryPathForView },
    panelId,
    busy: replyLoadingForView,
    canStart: !llmSessionRestoreLoadingForView && !replyLoadingForView,
    runnerUrl,
    runnerToken,
    transcript: transcriptForView,
    autoReplyAfterStt,
    continuousDictation: true,
    correctionContext: allConversationMessagesForView.filter((message) => !message.kind && message.content.trim())
      .slice(-12).map((message) => ({ role: message.role, text: message.content.slice(0, 2000) })),
    correctionIdentity: `${panelId}:${backendIdForView}:${selectedSessionIdForView}`,
    setTranscript: setTranscriptForView,
    sendTranscript: sendStreamingTranscript,
    onUsage: handleStreamingSttUsage,
    onSample: handleStreamingSttSample,
    onError: reportStreamingSttError,
    onDiagnostic: (event, payload) => logSessionDiag(event, { panelId, ...payload }, { throttleMs: 0 }),
    onSpeechBegin: onVoiceSpeechBegin,
    replyLoading: replyLoadingForView,
    ttsPlaybackActive: isTtsPlaybackActive,
    voiceInputDuringTtsAllowed,
  });
  const stopComposerTurn = () => {
    logSessionDiag("chat_stop_llm_pressed", {
      panelId: String(panelId || "").trim() || undefined,
      sessionId: isMiniBoardPopupMode
        ? (String(panelSnapshot.selectedSessionId || "").trim() || undefined)
        : undefined,
      directory: isMiniBoardPopupMode
        ? (String(panelSnapshot.selectedDirectoryPath || "").trim() || undefined)
        : undefined,
      route: isPanelRuntimeView ? "cancelReplyRequestForPanel" : "stopLlmTurn",
    }, { throttleMs: 0 });
    if (isPanelRuntimeView) cancelReplyRequestForPanel(panelId, selectedSessionIdForView);
    else void stopLlmTurn();
  };
  const stopMenuRunId = canStopLlmTurnForView && visible ? replyRequest?.runId : undefined;
  const activeRunId = useRef(stopMenuRunId);
  useLayoutEffect(() => {
    activeRunId.current = stopMenuRunId;
    return () => { activeRunId.current = undefined; };
  }, [stopMenuRunId]);
  const showStopMenu = canSendTurnInput && stopMenuRunId ? () => {
    // The native menu may outlive the turn that opened it.
    const stop = () => {
      if (activeRunId.current === stopMenuRunId) stopComposerTurn();
    };
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({
        options: ["応答を停止", "キャンセル"], destructiveButtonIndex: 0, cancelButtonIndex: 1,
      }, (index) => { if (index === 0) stop(); });
    } else {
      Alert.alert("応答を停止しますか？", undefined, [
        { text: "キャンセル", style: "cancel" },
        { text: "応答を停止", style: "destructive", onPress: stop },
      ]);
    }
  } : undefined;
  const composerAction = canSendTurnInput
    ? { icon: "arrow-up", label: answeringQuestion ? "回答を送信" : "追加の指示を送信", disabled: false, onPress: sendComposerText } as const
    : canStopLlmTurnForView
      ? { icon: "stop", label: "応答を停止", disabled: false, onPress: stopComposerTurn } as const
      : hasComposerTextForView
        ? { icon: "caret-forward", label: "送信", disabled: !canSendForView, onPress: sendComposerText } as const
        : { icon: "mic-outline", label: "音声入力を開始", disabled: replyLoadingForView, onPress: streamingStt.start } as const;
  const showComposerMic = composerAction.icon === "mic-outline";
  const [editingSttTranscript, setEditingSttTranscript] = useState(false);
  const [voiceGlowVisible, setVoiceGlowVisible] = useState(streamingStt.active);
  useEffect(() => {
    if (streamingStt.active) {
      if (!voiceGlowVisible) setVoiceGlowVisible(true);
      return;
    }
    if (!voiceGlowVisible) return;
    const timeout = setTimeout(() => setVoiceGlowVisible(false), VOICE_PANEL_FADE_MS);
    return () => clearTimeout(timeout);
  }, [streamingStt.active, voiceGlowVisible]);
  const openComposerFullscreenForView = useCallback(() => {
    setComposerInputFocused(false);
    setPopupComposerFullscreenOpen(true);
  }, [setComposerInputFocused]);
  const closePopupComposerFullscreen = useCallback(() => {
    setPopupComposerFullscreenOpen(false);
    setTimeout(() => {
      chatComposerInputRef.current?.focus();
    }, 60);
  }, [chatComposerInputRef]);
  const openSlashCommandSelectForView = useCallback(() => {
    if (!isMiniBoardPopupMode) {
      setSlashCommandSelectOpen(true);
      return;
    }
    setPopupSlashCommandSelectOpen(true);
  }, [isMiniBoardPopupMode, setSlashCommandSelectOpen]);
  const closePopupSlashCommandSelect = useCallback(() => {
    setPopupSlashCommandSelectOpen(false);
  }, []);
  const selectPopupSlashCommand = useCallback((command: string) => {
    setPopupSlashCommandSelectOpen(false);
    if (historyPending) return;
    if (isMiniBoardPopupMode && panelId) {
      logSessionDiag("popup_slash_command_selected", {
        miniBoardCycleId,
        panelId,
        sessionId: String(panelSnapshot.selectedSessionId || "").trim() || undefined,
        directory: String(panelSnapshot.selectedDirectoryPath || "").trim() || undefined,
        command,
      }, { throttleMs: 0 });
      sendReplyRequestForPanelWithTranscript(panelId, command);
      return;
    }
    onSelectSlashCommand(command);
  }, [
    isMiniBoardPopupMode,
    logSessionDiag,
    miniBoardCycleId,
    onSelectSlashCommand,
    panelId,
    panelSnapshot.selectedDirectoryPath,
    panelSnapshot.selectedSessionId,
    sendReplyRequestForPanelWithTranscript,
    historyPending,
  ]);
  const selectThinkOptionForView = useCallback((nextReasoningEffort: ReasoningEffort) => {
    if (isPanelRuntimeView) {
      updatePanelSettings(panelId, { reasoningEffort: nextReasoningEffort });
    } else {
      selectThinkOption(nextReasoningEffort);
    }
    setFooterSelectOpen(null);
  }, [isPanelRuntimeView, panelId, selectThinkOption, updatePanelSettings]);

  useEffect(() => {
    if (!approvalDialogPending) return;
    setFooterSelectOpen(null);
    setDirectoryMenuMode("actions");
    setDirectoryMenuOpen(false);
    setPopupComposerFullscreenOpen(false);
    setPopupSlashCommandSelectOpen(false);
    setSlashCommandSelectOpen(false);
    setGitDiffPanelOpen(false);
    setRunnerMedia(null);
    setRunnerFileViewerTarget(null);
  }, [approvalDialogPending, setSlashCommandSelectOpen]);

  useEffect(() => {
    if (!isMiniBoardPopupMode) return undefined;
    return () => {
      setFooterSelectOpen(null);
      setDirectoryMenuMode("actions");
      setDirectoryMenuOpen(false);
      setPopupComposerFullscreenOpen(false);
      setPopupSlashCommandSelectOpen(false);
      setSlashCommandSelectOpen(false);
    };
  }, [isMiniBoardPopupMode, setSlashCommandSelectOpen]);

  useEffect(() => {
    if (!directoryMenuOpen) return;
    setDirectoryRenameInput(String(selectedDirectoryDisplayNameForView || "").trim());
    setDirectorySessionTitleInput(String(selectedSessionTitleForView || "").trim());
  }, [directoryMenuOpen, selectedDirectoryDisplayNameForView, selectedSessionTitleForView]);

  useEffect(() => {
    const timer = setInterval(() => {
      setExecutionNowTick((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    didInitialScrollRef.current = false;
    initialSettlingRef.current = false;
    isAtBottomRef.current = true;
    resetChatScrollNavigation();
    chatAutoScrollPausedRef.current = false;
    chatScrollDragActiveRef.current = false;
    previousMessageCountRef.current = 0;
    previousLastMessageIdRef.current = "";
    chatScrollDiagnosticRef.current.contentSizeHeight = 0;
    if (initialSettleTimerRef.current !== null) {
      clearTimeout(initialSettleTimerRef.current);
      initialSettleTimerRef.current = null;
    }
    clearPendingBottomScrollFrames();
  }, [clearPendingBottomScrollFrames, conversationScrollResetKey, resetChatScrollNavigation]);
  useEffect(() => {
    if (showMessagesSkeletonForView || timelineItems.length <= 0) return;
    if (didInitialScrollRef.current) return;
    didInitialScrollRef.current = true;
    initialSettlingRef.current = true;
    isAtBottomRef.current = true;
    previousMessageCountRef.current = timelineItems.length;
    previousLastMessageIdRef.current = timelineItems[timelineItems.length - 1]?.id || "";
    scrollChatListToBottomSettled(false);
    if (initialSettleTimerRef.current !== null) {
      clearTimeout(initialSettleTimerRef.current);
    }
    initialSettleTimerRef.current = setTimeout(() => {
      initialSettlingRef.current = false;
      initialSettleTimerRef.current = null;
    }, CHAT_INITIAL_SCROLL_SETTLE_MS);
  }, [timelineItems.length, conversationScrollResetKey, scrollChatListToBottomSettled, showMessagesSkeletonForView]);
  useEffect(() => {
    const currentMessageCount = timelineItems.length;
    const previousMessageCount = previousMessageCountRef.current;
    const currentLastMessage = timelineItems[currentMessageCount - 1];
    const currentLastMessageId = currentLastMessage?.id || "";
    const previousLastMessageId = previousLastMessageIdRef.current;
    previousMessageCountRef.current = currentMessageCount;
    previousLastMessageIdRef.current = currentLastMessageId;
    if (browserControlActive) return;
    if (!didInitialScrollRef.current) return;
    if (currentMessageCount <= previousMessageCount) return;
    if (!currentLastMessageId) return;
    if (currentLastMessageId === previousLastMessageId) return;
    // A slash command and its progress can arrive in the same render.
    const userAppended = currentLastMessage?.role === "user" || (
      timelineItems[previousMessageCount - 1]?.id === previousLastMessageId &&
      timelineItems.slice(previousMessageCount).some((item) => item.role === "user")
    );
    if (userAppended) {
      resumeChatAtBottom();
      return;
    }
    if (chatAutoScrollPausedRef.current) return;
    scrollChatListToBottom(true);
  }, [browserControlActive, timelineItems.length, conversationScrollResetKey, resumeChatAtBottom, scrollChatListToBottom]);
  useEffect(() => {
    if (browserControlActive) pauseChatAutoScrollForInteraction();
  }, [browserControlActive, conversationScrollResetKey, pauseChatAutoScrollForInteraction]);
  useEffect(() => () => {
    if (initialSettleTimerRef.current !== null) {
      clearTimeout(initialSettleTimerRef.current);
    }
    clearPendingBottomScrollFrames();
  }, [clearPendingBottomScrollFrames]);
  const getPathLabel = useCallback((pathRaw: unknown) => {
    const normalized = normalizeRunnerPath(pathRaw);
    const fallbackLabel = String(selectedDirectoryDisplayNameForView || "").trim() || "Directory";
    if (!normalized || normalized === ".") return fallbackLabel;
    if (normalized === "/") return "/";
    const parts = normalized.split("/").map((part) => String(part || "").trim()).filter(Boolean).filter((part) => part !== ".");
    return parts[parts.length - 1] || fallbackLabel;
  }, [selectedDirectoryDisplayNameForView]);

  const openGitDiffPanel = useCallback(() => {
    chatComposerInputRef?.current?.blur?.();
    setComposerInputFocused(false);
    setGitDiffPanelOpen(true);
  }, [chatComposerInputRef, setComposerInputFocused]);
  const closeGitDiffPanel = useCallback(() => setGitDiffPanelOpen(false), []);
  const showInfoToast = useCallback((textRaw: unknown) => {
    const text = String(textRaw || "").trim();
    if (!text) return;
    if (typeof showChatBottomToast === "function") {
      showChatBottomToast("assistant", text);
      return;
    }
    Alert.alert("通知", text);
  }, [showChatBottomToast]);
  const copyMessageContent = useCallback((contentRaw: unknown) => {
    const content = String(contentRaw || "");
    if (!content.trim()) return;
    Clipboard.setStringAsync(content)
      .then(() => {
        showInfoToast("メッセージをコピーしました");
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        Alert.alert("コピー失敗", message || "メッセージをコピーできませんでした。");
      });
  }, [showInfoToast]);
  const copySessionHistoryReference = useCallback(() => {
    if (!selectedSessionMaterializedForView || !backendIdForView || !selectedSessionIdForView) return;
    Clipboard.setStringAsync(`bitty-history read ${backendIdForView} ${selectedSessionIdForView}`)
      .then(() => {
        showInfoToast("セッションIDをコピーしました");
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        Alert.alert("コピー失敗", message || "セッションIDをコピーできませんでした。");
      });
  }, [backendIdForView, selectedSessionIdForView, selectedSessionMaterializedForView, showInfoToast]);
  const {
    renameTarget: chatFileRenameTarget,
    requestRename: requestChatFileRename,
    cancelRename: cancelChatFileRename,
    renameFile: renameChatFile,
    renameFileTarget: renameChatFileTarget,
    editTarget: chatFileEditTarget,
    requestEdit: requestChatFileEdit,
    cancelEdit: cancelChatFileEdit,
    writeFileContent: writeChatFileContent,
    autoSaveFileContent: autoSaveChatFileContent,
    deleteFile: deleteChatFile,
  } = useWorkspaceFileMutations({
    runnerUrl,
    runnerToken,
    rootDirectory: selectedDirectoryPathForView,
    refreshChangedFiles: gitChangedFiles.refresh,
    showInfoToast,
  });
  const speakRunnerFileText = useCallback((textRaw: unknown, target: WorkspaceFileTarget) => {
    const text = String(textRaw || "").trim();
    if (!sanitizeTextForTts(text)) {
      showInfoToast(`読み上げるテキストがありません: ${target.path}`);
      return;
    }
    void handleAssistantAudioButtonPress({
      id: `runner-file-tts:${target.path}`,
      role: "assistant",
      content: text,
    }, {
      panelId: isPanelRuntimeView ? panelId : undefined,
      sessionId: isPanelRuntimeView
        ? (String(panelSnapshot.selectedSessionId || "").trim() || undefined)
        : undefined,
    });
  }, [
    handleAssistantAudioButtonPress,
    isPanelRuntimeView,
    panelId,
    panelSnapshot.selectedSessionId,
    sanitizeTextForTts,
    showInfoToast,
  ]);
  const imageAccessHeaders = getCloudflareAccessHeadersForUrl(runnerUrl);
  const resolveChatImageSource = useCallback((url: string) => {
    const source = resolveRunnerMarkdownImage(url, {
      runnerUrl, runnerToken, rootDir: selectedDirectoryPathForView,
    });
    if (!source || source.headers?.authorization) {
      let origin = "";
      try { origin = new URL(source?.uri || runnerUrl).origin; } catch {}
      DeviceEventEmitter.emit("BittyRunnerImageDiagnostic", {
        transportStage: "image-source", pathKind: "runner-image", origin,
        resolved: Boolean(source), authorizationPresent: Boolean(source?.headers?.authorization),
        accessIdPresent: Boolean(source?.headers?.["CF-Access-Client-Id"]),
        accessSecretPresent: Boolean(source?.headers?.["CF-Access-Client-Secret"]),
      });
    }
    return source;
  }, [runnerUrl, runnerToken, selectedDirectoryPathForView,
    imageAccessHeaders["CF-Access-Client-Id"], imageAccessHeaders["CF-Access-Client-Secret"]]);
  const openChatFileLinkContextMenu = useCallback((filePathRaw: unknown) => {
    const filePath = normalizeRunnerPath(filePathRaw);
    if (!filePath) return;
    openRunnerFileContextMenu({
      filePathRaw: filePath,
      fileNameRaw: getPathLabel(filePath),
      runnerUrl,
      runnerToken,
      rootDir: selectedDirectoryPathForView,
      allowExecute: true,
      allowMutate: true,
      getPathLabel,
      showInfoToast,
      onOpenMedia: setRunnerMedia,
      onOpenFile: setRunnerFileViewerTarget,
      onSpeakText: speakRunnerFileText,
      onShellScriptStarted: () => {
        setGitDiffPanelOpen(true);
      },
      onRequestRename: requestChatFileRename,
      onRequestEdit: requestChatFileEdit,
      onRequestDelete: deleteChatFile,
      onRenameFile: renameChatFileTarget,
      skiaBoard: skiaBoardLoaded
        ? {
          addFile: addSkiaBoardFile,
          removeFile: removeSkiaBoardFile,
          hasFile: hasSkiaBoardFile,
        }
        : undefined,
    });
  }, [
    addSkiaBoardFile,
    deleteChatFile,
    getPathLabel,
    hasSkiaBoardFile,
    renameChatFileTarget,
    removeSkiaBoardFile,
    requestChatFileRename,
    requestChatFileEdit,
    runnerToken,
    runnerUrl,
    selectedDirectoryPathForView,
    showInfoToast,
    skiaBoardLoaded,
    speakRunnerFileText,
  ]);
  const readSelectedMessageText = useCallback((message: ConversationMessage, selectedTextRaw: unknown) => {
    const selectedText = String(selectedTextRaw || "").trim();
    if (!sanitizeTextForTts(selectedText)) return;
    void handleAssistantAudioButtonPress({
      ...message,
      role: "assistant",
      content: selectedText,
    }, {
      panelId: isPanelRuntimeView ? panelId : undefined,
      sessionId: isPanelRuntimeView
        ? (String(panelSnapshot.selectedSessionId || "").trim() || undefined)
        : undefined,
    });
  }, [
    handleAssistantAudioButtonPress,
    isPanelRuntimeView,
    panelId,
    panelSnapshot.selectedSessionId,
    sanitizeTextForTts,
  ]);

  const openFooterSelect = (target: ChatFooterSelectTarget) => {
    const triggerRef = target === "model" ? modelSelectTriggerRef
      : target === "think" ? thinkSelectTriggerRef : speedSelectTriggerRef;
    if (!triggerRef.current || typeof triggerRef.current.measureInWindow !== "function") {
      setFooterSelectOpen(target);
      return;
    }
    triggerRef.current.measureInWindow((x, y, width, height) => {
      setFooterSelectAnchor({
        x: Number.isFinite(x) ? x : 0,
        y: Number.isFinite(y) ? y : 0,
        width: Number.isFinite(width) ? width : 0,
        height: Number.isFinite(height) ? height : 0,
      });
      setFooterSelectOpen(target);
    });
  };

  const selectedSessionMarkerLabel = useMemo(() => {
    const found = DIRECTORY_MARKER_OPTIONS.find((item) => item.value === selectedSessionMarkerColorForView);
    return found?.label || "なし";
  }, [selectedSessionMarkerColorForView]);
  const directoryHeaderMarkerColorHex = DIRECTORY_MARKER_COLORS[selectedSessionMarkerColorForView] ?? "";
  const actionSessionIdForView = isPanelSnapshotView
    ? String(panelSnapshot.selectedSessionId || "").trim()
    : String(selectedLlmSessionId || "").trim();
  const actionDirectoryPathForView = String(selectedDirectoryPathForView || "").trim();
  const renameDirectoryForView = useCallback((nextDisplayName: string) => {
    if (isPanelSnapshotView) {
      renameDirectoryForPath(actionDirectoryPathForView, nextDisplayName);
      return;
    }
    renameSelectedDirectory(nextDisplayName);
  }, [actionDirectoryPathForView, isPanelSnapshotView, renameDirectoryForPath, renameSelectedDirectory]);
  const renameSessionTitleForView = useCallback((nextTitle: string) => {
    if (isPanelSnapshotView) {
      renameSessionTitleForSession(actionSessionIdForView, nextTitle, backendIdForView);
      return;
    }
    renameSelectedSessionTitle(nextTitle);
  }, [actionSessionIdForView, backendIdForView, isPanelSnapshotView, renameSelectedSessionTitle, renameSessionTitleForSession]);
  const selectSessionMarkerColorForView = useCallback((nextMarkerColor: DirectoryMarkerColor) => {
    if (isPanelSnapshotView) {
      selectSessionMarkerColorForSession(actionSessionIdForView, nextMarkerColor, backendIdForView);
      return;
    }
    selectSelectedSessionMarkerColor(nextMarkerColor);
  }, [actionSessionIdForView, backendIdForView, isPanelSnapshotView, selectSelectedSessionMarkerColor, selectSessionMarkerColorForSession]);
  const removeDirectoryForView = useCallback(() => {
    if (isPanelSnapshotView) {
      removeDirectoryForPath(actionDirectoryPathForView);
      return;
    }
    removeSelectedDirectory();
  }, [actionDirectoryPathForView, isPanelSnapshotView, removeDirectoryForPath, removeSelectedDirectory]);
  const markSessionUnreadForView = useCallback(() => {
    if (isPanelSnapshotView) {
      if (!actionSessionIdForView) return;
      markSessionUnread({
        backendId: backendIdForView,
        sessionId: actionSessionIdForView,
        source: "all",
        directory: actionDirectoryPathForView,
      });
      return;
    }
    markSelectedSessionUnread();
  }, [
    actionDirectoryPathForView,
    actionSessionIdForView,
    backendIdForView,
    isPanelSnapshotView,
    markSelectedSessionUnread,
    markSessionUnread,
  ]);
  const submitDirectoryRename = () => {
    renameDirectoryForView(String(directoryRenameInput || "").trim());
    setDirectoryMenuMode("actions");
    setDirectoryMenuOpen(false);
  };
  const submitSessionTitleRename = () => {
    renameSessionTitleForView(String(directorySessionTitleInput || "").trim());
    setDirectoryMenuMode("actions");
    setDirectoryMenuOpen(false);
  };

  const executionNowMs = Date.now() + (executionNowTick * 0);
  const executionElapsedLabel = (() => {
    if (replyLoadingForView) {
      const panelRequestStartedAtMs = Number(panelSnapshot.requestStartedAtMs || 0);
      if (isPanelRuntimeView && Number.isFinite(panelRequestStartedAtMs) && panelRequestStartedAtMs > 0) {
        return formatElapsedHhMmSs(Math.max(0, executionNowMs - panelRequestStartedAtMs));
      }
      return formatElapsedHhMmSs(llmElapsedLiveMs);
    }
    const startedAtMs = Number(selectedSessionExecutionFactForView?.startedAtMs || 0);
    if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return "不明";
    return formatElapsedHhMmSs(Math.max(0, executionNowMs - startedAtMs));
  })();
  const footerSelectEstimatedHeight = (
    (footerSelectOpen === "model" ? selectableModelOptions.length
      : footerSelectOpen === "speed" ? serviceTierOptions.length : effortOptionsForView.length) * 34
  ) + 8;
  const footerSelectTop = Math.max(8, footerSelectAnchor.y - footerSelectEstimatedHeight - 6);
  const gitDiffBranchName = String(gitChangedFiles.branchName || "").trim() || "HEAD";
  const gitDiffBehindCount = Math.max(0, Math.floor(Number(gitChangedFiles.behindCount) || 0));
  const gitDiffAddedCount = countGitChangedFiles(gitChangedFiles.stagedFiles);
  const gitDiffRemovedCount = countGitChangedFiles(gitChangedFiles.unstagedFiles);

  const renderAssistantStatusChip = useCallback((message: ConversationMessage): ReactElement | null => {
    if (message.role === "user") return null;
    const messageStatus = message.llmStatus || "completed";
    if (messageStatus === "completed") return null;
    const messageVisual = llmStatusVisual(messageStatus);
    const messageTone = theme.tones[messageVisual.tone];
    const messageStatusText = llmStatusLabel(messageStatus);
    const messagePixelIconKey = resolvePixelStatusIconKey(messageStatus, message.llmStatusDetail || "");
    const useBouncingDotsStatus = messagePixelIconKey === "model_generating" || messagePixelIconKey === "model_processing";
    return (
      <View style={styles.chatAssistantMetaRow}>
        {useBouncingDotsStatus ? (
          <View style={styles.chatStatusLottieWrap}>
            <BouncingDotsIndicator />
          </View>
        ) : (
          <View
            style={[
              styles.chatStatusChip,
              { backgroundColor: messageTone.background, borderColor: messageTone.border },
            ]}
          >
            <View style={styles.chatStatusLottieWrap}>
              <Image source={pixelStatusAnimations[messagePixelIconKey]} style={styles.chatStatusLottie} />
            </View>
            <Text style={[styles.chatStatusText, { color: messageTone.foreground }]}> {messageStatusText}</Text>
          </View>
        )}
      </View>
    );
  }, [
    llmStatusLabel,
    llmStatusVisual,
    pixelStatusAnimations,
    resolvePixelStatusIconKey,
    styles,
    theme.tones,
  ]);

  const mediaSnapshot = useChatMediaSnapshot({ runnerUrl, runnerToken, backendId: backendIdForView,
    sessionId: selectedSessionIdForView, messages: allConversationMessagesForView, identity: mediaDraft.identity,
    pendingItemId: mediaDraft.pendingItemId });
  const chatListExtraData = useMemo(() => ({
    chatListRevision, mediaRevision: mediaSnapshot.revisionKey, resolveChatImageSource, historyPending,
  }), [chatListRevision, mediaSnapshot.revisionKey, resolveChatImageSource, historyPending]);
  const composerAttachments = mediaDraft.images.length || mediaDraft.error ? (
    <View style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 4 }}>
      <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}>
        {mediaDraft.images.map((entry, index) => <ComposerImageAttachment
          key={JSON.stringify([backendIdForView, selectedSessionIdForView, entry.uploadId])}
          uri={entry.uri} image={entry.image} identity={mediaDraft.identity} connection={{ runnerUrl, runnerToken }}
          label={`画像 ${index + 1}`} disabled={mediaDraft.busy || mediaDraft.preparing || mediaDraft.unknown || mediaDraft.pending}
          onRemove={() => mediaDraft.remove(entry.uploadId)} />)}
      </ScrollView>
      {replyRequest && mediaDraft.images.length ? <Text style={{ color: theme.colors.textSecondary }}>
        実行中はテキストのみ送信できます
      </Text> : null}
      {mediaDraft.busy ? <Text style={{ color: theme.colors.textSecondary }}>
        {mediaDraft.preparing ? "画像のアップロード後に送信します" : "画像をアップロード中"}
        {`（${mediaDraft.images.filter((entry) => entry.image).length}/${mediaDraft.images.length}）`}
      </Text> : null}
      {mediaDraft.preparing && !mediaDraft.unknown ? <TouchableOpacity accessibilityRole="button" onPress={mediaDraft.cancelSend}>
        <Text style={{ color: theme.colors.primaryAction }}>送信を取り消す</Text>
      </TouchableOpacity> : null}
      {mediaDraft.error ? <Text style={{ color: theme.colors.textSecondary }}>{mediaDraft.error}</Text> : null}
      {mediaDraft.conflict ? <TouchableOpacity accessibilityLabel="下書きの競合を解決"
        onPress={() => Alert.alert("別の端末で下書きが更新されています", "どちらの下書きを使うか選んでください。", [
          { text: "キャンセル", style: "cancel" },
          { text: "接続先の下書きを使う", onPress: () => void mediaDraft.resolveConflict(true).catch((error) => showChatBottomToast("assistant", error.message)) },
          { text: "この端末の下書きを保存", onPress: () => void mediaDraft.resolveConflict(false).catch((error) => showChatBottomToast("assistant", error.message)) },
        ])}><Text style={{ color: theme.colors.primaryAction }}>下書きを選ぶ</Text></TouchableOpacity> : null}
      {!mediaDraft.busy && !mediaDraft.preparing && !mediaDraft.conflict && mediaDraft.error ? <TouchableOpacity
        accessibilityLabel="再試行"
        onPress={() => {
          if (mediaDraft.retryReady) void sendReplyTranscriptByPanel();
          else void mediaDraft.retry().catch((error) => showChatBottomToast("assistant", error.message));
        }}>
        <Text style={{ color: theme.colors.primaryAction }}>再試行</Text>
      </TouchableOpacity> : null}
    </View>
  ) : null;
  const renderConversationMessage = ({
    item: message,
    index,
  }: {
    item: ConversationMessage;
    index: number;
  }) => {
    const isUser = message.role === "user";
    const hasMeasuredOutputTokens = !isUser
      && Number.isSafeInteger(message.outputTokens)
      && Number(message.outputTokens) >= 0;
    const inheritedFromParent = message.inheritedFromParent === true;
    const showReplyQuestions = !isUser && !inheritedFromParent && !!message.questions?.length;
    const showSubagentBoundary = (
      !inheritedFromParent
      && index > 0
      && conversationMessagesForView[index - 1]?.inheritedFromParent === true
    );
    const messageSttMetaChips = isUser ? buildSttMetaChips(message.sttMeta) : [];
    const messageYouTubeVideoIds = message.youtubeVideoIds || [];
    const messageYouTubeVideos = messageYouTubeVideoIds.map((videoId: string) => {
      const meta = youtubeVideoMetaById[videoId];
      return {
        videoId,
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        channelTitle: String(meta?.channelTitle || "").trim(),
        publishedAt: String(meta?.publishedAt || "").trim(),
        viewCount: Number.isFinite(Number(meta?.viewCount)) ? Number(meta?.viewCount) : null,
      };
    });
    const isActiveMessage = conversationInlineAnchorMessageId === message.id;
    const isMessagePlaybackActive = ttsPlaybackMessageIdForView === message.id && isTtsPlaybackActive;
    const isMessagePlaybackTarget = ttsPlaybackMessageIdForView === message.id;
    const messagePlaybackRingProgress = isMessagePlaybackTarget ? ttsSegmentProgress.playbackRatio : 0;
    const messageStatusRingProgress = isMessagePlaybackTarget ? ttsSegmentProgress.generationRatio : 0;
    const messageTimestampLabel = formatMessageTimestampLabel(message.at);
    const codexQueue = isUser ? message.codexQueue : null;
    const queuedTurnId = String(codexQueue?.queuedTurnId || "").trim();
    const queueStatus = String(codexQueue?.status || "").trim();
    const queueCanCancel = !historyPending && !!queuedTurnId && (queueStatus === "queued" || queueStatus === "waiting_compact");
    const isChatFindFocused = chatFindOpen && activeChatFindMatch?.messageIndex === index;
    return (
      <View
        testID={`chat-message-${message.id}`}
        style={[styles.chatMessageGroup, isChatFindFocused ? styles.chatFindFocusedMessage : null]}
      >
        {showSubagentBoundary ? (
          <View style={styles.chatSubagentBoundary}>
            <View style={styles.chatSubagentBoundaryLine} />
            <Text style={styles.chatSubagentBoundaryText}>サブエージェント開始</Text>
            <View style={styles.chatSubagentBoundaryLine} />
          </View>
        ) : null}
        {message.commandExecution ? (
          <CommandExecutionRow {...message.commandExecution} />
        ) : (
        <View
          style={[
            styles.chatBubble,
            isUser ? styles.chatBubbleUser : styles.chatBubbleAssistant,
            inheritedFromParent ? styles.chatBubbleInheritedFromParent : null,
          ]}
        >
          <Text
            style={[
              styles.chatBubbleLabel,
              isUser ? styles.chatBubbleLabelUser : styles.chatBubbleLabelAssistant,
            ]}
          >
            {isUser ? "YOU" : "ASSISTANT"}
          </Text>
          {message.kind === "internal_context" || message.kind === "unclassified_context" || message.kind === "sidechain" ? (
            <InternalContextMessage
              content={message.content}
              resolveImageSource={resolveChatImageSource}
              unclassified={message.kind === "unclassified_context"}
              {...(message.kind === "sidechain" ? { title: "SUBAGENT" } : {})}
              textStyle={[styles.chatBubbleText, styles.chatBubbleTextAssistant]}
              onLocalFileLinkPress={openChatFileLinkContextMenu}
              onSelectedTextTtsPress={(selectedText) => readSelectedMessageText(message, selectedText)}
            />
          ) : message.content && !showReplyQuestions ? (
            <MarkdownText
              content={message.content}
              resolveImageSource={resolveChatImageSource}
              tone={isUser ? "user" : "assistant"}
              textStyle={[
                styles.chatBubbleText,
                isUser ? styles.chatBubbleTextUser : styles.chatBubbleTextAssistant,
              ]}
              onLocalFileLinkPress={openChatFileLinkContextMenu}
              onSelectedTextTtsPress={(selectedText) => readSelectedMessageText(message, selectedText)}
            />
          ) : null}
          {showReplyQuestions ? <ReplyQuestions questions={message.questions!} /> : null}
          {mediaSnapshot.imagesForMessage(message).length > 0 ? <ChatMediaImages images={mediaSnapshot.imagesForMessage(message)} active={mediaSnapshot.isVisible(message)}
            identity={message.mediaIdentity && JSON.stringify(message.mediaIdentity) !== JSON.stringify(mediaDraft.identity) ? undefined : mediaDraft.identity}
            connection={{ runnerUrl, runnerToken }} /> : null}
          {isUser && messageSttMetaChips.length > 0 ? (
            <View style={styles.chatUserMetaRow}>
              {messageSttMetaChips.map((chip: string, chipIndex: number) => (
                <Text key={`${message.id}-stt-${chipIndex}`} style={styles.chatUserMetaChip}>
                  {chip}
                </Text>
              ))}
            </View>
          ) : null}
          {queuedTurnId ? (
            <View style={styles.chatUserQueueRow}>
              <Text style={styles.chatUserQueueText}>
                {queueStatus === "cancelled"
                  ? "queue キャンセル済み"
                  : queueStatus === "running"
                    ? "queue 実行中"
                    : queueStatus === "completed"
                      ? "queue 実行済み"
                      : queueStatus === "failed"
                        ? "queue 失敗"
                        : "queue 追加済み"}
              </Text>
              {queueCanCancel ? (
                <TouchableOpacity
                  style={styles.chatUserQueueCancelButton}
                  onPress={() => {
                    void cancelCodexQueuedTurnForMessage({
                      queuedTurnId,
                      messageId: message.id,
                      panelId: isPanelRuntimeView ? panelId : undefined,
                    });
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="queueをキャンセル"
                >
                  <Text style={styles.chatUserQueueCancelButtonText}>キャンセル</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
          {!isUser && messageYouTubeVideos.length > 0 ? (
            <View style={styles.chatSection}>
              <Text style={styles.chatSectionTitle}>YouTube</Text>
              <YouTubeVideoList
                videos={messageYouTubeVideos}
                isVideoActive={(videoId) => isActiveMessage && youtubePlayerVideoId === videoId}
                onOpenVideo={(videoId, queueIndex) => {
                  openYouTubeVideo(videoId, message.id, {
                    queueVideoIds: messageYouTubeVideoIds,
                    queueIndex,
                  });
                }}
                youtubePlayerVideoId={youtubePlayerVideoId}
                youtubePlayerSession={youtubePlayerSession}
                youtubeEmbedHtml={youtubeEmbedHtml}
                youtubeEmbedOrigin={youtubeEmbedOrigin}
                youtubeWebViewRef={youtubeWebViewRef}
                onYouTubeWebViewMessage={handleYouTubeWebViewMessage}
                formatYouTubePublishedDate={formatYouTubePublishedDate}
                formatYouTubeViewCount={formatYouTubeViewCount}
                showFloatingYouTubePlayer={showFloatingYouTubePlayer}
                setYoutubeInlineAnchor={setYoutubeInlineAnchor}
                onUpdateYouTubeInlineLayout={updateYouTubeInlineLayoutFromAnchor}
              />
            </View>
          ) : null}
          {renderAssistantStatusChip(message)}
          {!isUser && message.llmStatusDetail ? (
            <Text style={styles.chatStatusDetailText}>{message.llmStatusDetail}</Text>
          ) : null}
          <View
            style={[
              styles.chatMessageMetaRow,
              isUser ? styles.chatMessageMetaRowUser : styles.chatMessageMetaRowAssistant,
            ]}
          >
            {messageTimestampLabel ? (
              <Text
                style={[
                  styles.chatMessageTimestampText,
                  isUser ? styles.chatMessageTimestampTextUser : styles.chatMessageTimestampTextAssistant,
                ]}
              >
                {messageTimestampLabel}
              </Text>
            ) : null}
            <TouchableOpacity
              style={styles.chatMessageMetaIconButton}
              disabled={historyPending}
              onPress={markSessionUnreadForView}
              accessibilityRole="button"
              accessibilityLabel="セッションを未読にする"
            >
              <Ionicons name="mail-unread-outline" size={13} color={theme.colors.borderStrong} />
            </TouchableOpacity>
            {message.content ? (
              <TouchableOpacity
                style={styles.chatMessageMetaIconButton}
                onPress={() => copyMessageContent(message.content)}
                accessibilityRole="button"
                accessibilityLabel="メッセージをコピー"
              >
                <Ionicons name="copy-outline" size={13} color={theme.colors.borderStrong} />
              </TouchableOpacity>
            ) : null}
            {message.content && hasMeasuredOutputTokens ? (
              <Text style={styles.chatMessageTimestampText}>
                {formatOutputTokens(message.outputTokens)}
              </Text>
            ) : null}
          </View>
        </View>
        )}
        {!isUser && !message.commandExecution ? (
          <TtsWaveformPlayer
            isPlaybackActive={isMessagePlaybackActive}
            playButtonDisabled={!runnerUrl.trim() || !runnerToken.trim() || !sanitizeTextForTts(message.content)}
            playbackRingProgress={messagePlaybackRingProgress}
            statusRingProgress={messageStatusRingProgress}
            onPressPlayStop={() => {
              void handleAssistantAudioButtonPress(message, {
                panelId: isPanelRuntimeView ? panelId : undefined,
                sessionId: isPanelRuntimeView
                  ? (String(panelSnapshot.selectedSessionId || "").trim() || undefined)
                  : undefined,
              });
            }}
          />
        ) : null}
      </View>
    );
  };

  if (!hasSelectedDirectoryForView) {
    return (
      <View style={chatScreenStyle} testID="chat-screen">
        <View
          style={chatHeaderStyle}
          testID="chat-header"
          {...popupHeaderPanResponder.panHandlers}
        >
          <View style={styles.chatHeaderLeft}>
            <TouchableOpacity
              onPress={isMiniBoardPopupMode && onTogglePopupPresentation ? onTogglePopupPresentation : openDrawer}
              accessibilityRole="button"
              accessibilityLabel={isMiniBoardPopupMode ? "ポップアップチャットの表示サイズを切り替え" : "メニューを開く"}
            >
              <PixelRobotIndicator
                active={isRobotAnimating}
                activeSource={pixelRobotImage}
                idleSource={pixelRobotImageStatic}
              />
            </TouchableOpacity>
          </View>
        </View>
        <KeyboardAvoidingView
          style={styles.chatKeyboardAvoiding}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          automaticOffset={Platform.OS === "ios"}
          keyboardVerticalOffset={keyboardVerticalOffset}
        >
          <View style={styles.chatKeyboardAvoidingBody}>
            <View style={[styles.chatInset, styles.chatSelectionRequiredWrap]}>
              <Text style={styles.chatSelectionRequiredTitle}>ディレクトリーを選択してください</Text>
              <Text style={styles.chatSelectionRequiredHint}>
                左メニューから「+ 追加」で登録し、ディレクトリーを選択するとチャットを開始できます。
              </Text>
              <TouchableOpacity style={styles.chatSelectionRequiredButton} onPress={openDrawer}>
                <Text style={styles.chatSelectionRequiredButtonText}>メニューを開く</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
    );
  }

  return (
    <View
      style={chatScreenStyle}
      testID="chat-screen"
      onLayout={(event) => {
        const layout = event.nativeEvent.layout;
        const width = Number(layout?.width || 0);
        const height = Number(layout?.height || 0);
        setChatScreenLayout((prev: { width: number; height: number }) => {
          if (Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1) {
            return prev;
          }
          return { width, height };
        });
      }}
    >
      <View
        style={chatHeaderStyle}
        testID="chat-header"
        {...popupHeaderPanResponder.panHandlers}
      >
        <View style={styles.chatHeaderLeft}>
          <TouchableOpacity
            onPress={isMiniBoardPopupMode && onTogglePopupPresentation ? onTogglePopupPresentation : openDrawer}
            accessibilityRole="button"
            accessibilityLabel={isMiniBoardPopupMode ? "ポップアップチャットの表示サイズを切り替え" : "メニューを開く"}
          >
            <PixelRobotIndicator
              active={isRobotAnimating}
              activeSource={pixelRobotImage}
              idleSource={pixelRobotImageStatic}
            />
          </TouchableOpacity>
          <View style={styles.chatDirectoryHeaderTitles}>
            <View style={styles.chatDirectoryHeaderPrimaryRow}>
              <TouchableOpacity
                style={styles.chatDirectoryHeaderDirectoryButton}
                onPress={() => {
                  setDirectoryMenuMode("actions");
                  setDirectoryMenuOpen(true);
                }}
                accessibilityRole="button"
                accessibilityLabel="ディレクトリー名からチャットタイトルメニューを開く"
              >
                {directoryHeaderMarkerColorHex ? (
                  <View
                    style={[
                      styles.chatDirectoryHeaderMarkerDot,
                      { backgroundColor: directoryHeaderMarkerColorHex },
                    ]}
                  />
                ) : null}
                <Text style={[styles.chatDirectoryHeaderButtonText, { flexShrink: 1 }]} numberOfLines={1}>
                  {selectedDirectoryDisplayNameForView}
                </Text>
              </TouchableOpacity>
              {hasScheduledExecution ? (
                <View style={styles.chatDirectoryHeaderIcon} accessible accessibilityLabel="スケジュール実行予定あり">
                  <Ionicons name="time-outline" size={15} color={theme.colors.controlAccent} />
                </View>
              ) : null}
              {hasSkiaBoardSession(selectedSessionIdForView) ? (
                <View style={styles.chatDirectoryHeaderIcon} accessible accessibilityLabel="Skiaボードに配置済み">
                  <Ionicons name="square-outline" size={15} color={theme.colors.controlAccent} />
                </View>
              ) : null}
              {sessionNoteForView ? (
                <TouchableOpacity
                  style={styles.chatDirectoryHeaderIcon}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="保存済みのメモを編集"
                  onPress={() => {
                    setDirectoryMenuMode("edit_note");
                    setDirectoryMenuOpen(true);
                  }}
                >
                  <Ionicons name="document-text-outline" size={15} color={theme.colors.controlAccent} />
                </TouchableOpacity>
              ) : null}
            </View>
            <TouchableOpacity
              onPress={() => {
                setDirectoryMenuMode("actions");
                setDirectoryMenuOpen(true);
              }}
              accessibilityRole="button"
              onLongPress={() => {
                if (!selectedSessionMaterializedForView || !selectedSessionIdForView) return;
                setSessionContextMenuTarget({
                  backendId: backendIdForView,
                  sessionId: selectedSessionIdForView,
                  source: "all",
                  directory: selectedDirectoryPathForView,
                  title: selectedSessionTitleForView,
                });
              }}
              accessibilityLabel="チャットタイトルメニューを開く"
            >
              <Text style={styles.chatDirectoryHeaderSessionTitleText} numberOfLines={1}>
                {selectedSessionTitleForView}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
        <View style={styles.chatHeaderRight}>
          <TouchableOpacity
            style={styles.gitDiffHeaderButton}
            onPress={openGitDiffPanel}
            accessibilityRole="button"
            accessibilityLabel="Git差分パネルを開く"
          >
            <Text style={styles.gitDiffHeaderBehindText}>{`↓${gitDiffBehindCount}`}</Text>
            <View style={styles.gitDiffHeaderSummary}>
              <Text style={styles.gitDiffHeaderBranchText} numberOfLines={1}>
                {gitDiffBranchName}
              </Text>
              <View style={styles.gitDiffHeaderCountRow}>
                <Text style={styles.gitDiffHeaderButtonPlusText}>{`+${gitDiffAddedCount}`}</Text>
                <Text style={styles.gitDiffHeaderButtonMinusText}>{`-${gitDiffRemovedCount}`}</Text>
              </View>
            </View>
          </TouchableOpacity>
          <View style={styles.chatContextWrap}>
            <ChatContextUsageMenu
              dismissed={approvalDialogPending}
              contextPctText={chatContextPctTextForView}
              directoryPath={selectedDirectoryPathForView}
              progress={chatContextRingProgressForView}
              trackColor={chatContextRingTrackColor}
              progressColor={chatContextRingProgressColor}
              onStartNewSession={startNewSessionForView}
            />
          </View>
        </View>
      </View>
      {chatFindOpen ? (
        <View style={styles.chatFindBar} testID="chat-find-bar">
          <TextInput
            ref={chatFindInputRef}
            style={styles.chatFindInput}
            value={chatFindQuery}
            onChangeText={changeChatFindQuery}
            onSubmitEditing={() => moveChatFind(1)}
            placeholder="検索"
            accessibilityLabel="チャット内を検索"
          />
          <Text style={styles.chatFindCount} accessibilityLabel="検索結果数">
            {`${safeChatFindCurrentIndex >= 0 ? safeChatFindCurrentIndex + 1 : 0} / ${chatFindMatches.length}`}
          </Text>
          <TouchableOpacity
            style={[styles.chatFindButton, chatFindMatches.length === 0 ? styles.chatFindButtonDisabled : null]}
            onPress={() => moveChatFind(-1)}
            disabled={chatFindMatches.length === 0}
            accessibilityRole="button"
            accessibilityLabel="前の検索結果"
          >
            <Ionicons name="chevron-up" size={17} color={theme.colors.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.chatFindButton, chatFindMatches.length === 0 ? styles.chatFindButtonDisabled : null]}
            onPress={() => moveChatFind(1)}
            disabled={chatFindMatches.length === 0}
            accessibilityRole="button"
            accessibilityLabel="次の検索結果"
          >
            <Ionicons name="chevron-down" size={17} color={theme.colors.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.chatFindButton}
            onPress={closeChatFind}
            accessibilityRole="button"
            accessibilityLabel="検索を閉じる"
          >
            <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
          </TouchableOpacity>
        </View>
      ) : null}
      {visible && !approvalDialogPending && unlock && <BrowserControlCard key={unlock.requestId} request={unlock} initiallyOpened />}
      <KeyboardAvoidingView
        testID="chat-keyboard-avoiding"
        style={[styles.chatKeyboardAvoiding, (streamingStt.active || voiceGlowVisible || editingSttTranscript) && { overflow: "visible" }]}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        automaticOffset={Platform.OS === "ios"}
        keyboardVerticalOffset={keyboardVerticalOffset}
      >
        <View style={styles.chatKeyboardAvoidingBody}>
        {activeYouTubeQueuePositionLabel ? (
          <Text style={[styles.chatInset, styles.chatYouTubeQueueHint]}>YouTube キュー: {activeYouTubeQueuePositionLabel}</Text>
        ) : null}
        {isPanelRuntimeView && !panelHydrating && panelSnapshot.historyVerified === false ? (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="セッションを再読み込み"
            style={[styles.chatSessionRestoreReloadButton, { alignSelf: "center" }]} onPress={reloadSessionForView}>
            <Text style={styles.chatSessionRestoreReloadButtonText}>同期に失敗しました。タップして再読み込み</Text>
          </TouchableOpacity>
        ) : null}
        <View
          ref={chatContentRef}
          style={[styles.chatInset, styles.chatScroll]}
          onLayout={() => {
            updateYouTubeInlineLayoutFromAnchor();
          }}
        >
          {showMessagesSkeletonForView ? (
            <View style={styles.popupMessagesSkeleton}>
              <View style={styles.popupMessagesSkeletonBubbleWide} />
              <View style={styles.popupMessagesSkeletonBubble} />
              <View style={styles.popupMessagesSkeletonBubbleShort} />
            </View>
          ) : (
            <LegendList
              key={conversationScrollResetKey}
              ref={chatListRefForView}
              style={styles.chatScroll}
              data={timelineItems}
              renderItem={({ item }) => "browserInput" in item ? <BrowserControlCard key={item.id} request={item.browserInput} />
                : renderConversationMessage({ item, index: messageIndexById.get(item.id) ?? 0 })}
              keyExtractor={(message) => message.id}
              maintainVisibleContentPosition
              onStartReached={requestOlderSessionHistory}
              onStartReachedThreshold={HISTORY_START_THRESHOLD}
              estimatedItemSize={CHAT_ESTIMATED_ITEM_SIZE}
              estimatedListSize={estimatedChatListSize}
              extraData={chatListExtraData}
              getItemType={(item) => "browserInput" in item ? "browser_input" : getConversationMessageItemType(item)}
              getEstimatedItemSize={(index, item, type) => "browserInput" in item ? 280 : getEstimatedConversationMessageSize(index, item, type)}
              suggestEstimatedItemSize={__DEV__}
              waitForInitialLayout
              contentContainerStyle={styles.chatScrollContent}
              keyboardShouldPersistTaps="handled"
              onTouchStart={handleChatTouchStartForAutoScroll}
              onTouchEnd={handleChatTouchEndForAutoScroll}
              onTouchCancel={handleChatTouchCancelForAutoScroll}
              onScrollBeginDrag={handleChatScrollInteractionBegin}
              onScrollEndDrag={handleChatScrollInteractionEnd}
              onMomentumScrollBegin={handleChatScrollInteractionBegin}
              onMomentumScrollEnd={handleChatScrollInteractionEnd}
              onLayout={(event) => {
                const layout = event.nativeEvent.layout;
                updateChatViewportSizeForView(Number(layout?.width || 0), Number(layout?.height || 0));
              }}
              onScroll={handleChatScrollForView}
              onViewableItemsChanged={(event) => {
                handleChatViewableItemsChanged(event);
                mediaSnapshot.onVisible(event.viewableItems.flatMap((entry) => {
                  const message = entry.item as ConversationMessage;
                  return message.itemId ? [message.itemId] : [];
                }));
              }}
              scrollEventThrottle={16}
              onContentSizeChange={handleChatContentSizeChangeForView}
              onItemSizeChanged={handleChatItemSizeChangedForView}
              ListEmptyComponent={!historyPending && timelineItems.length === 0 && !pinnedQuestion && !replyLoadingForView ? (
                <Text style={styles.chatEmpty}>まだ会話がありません。下の入力欄から送信してください。</Text>
              ) : null}
              ListHeaderComponent={!historyPending && sessionHistoryPagingState ? (
                <View style={{ height: 44, justifyContent: "center" }}>
                  {sessionHistoryPagingState.loading ? (
                    <ActivityIndicator size="small" color={theme.colors.primaryAction} />
                  ) : sessionHistoryPagingState.errorCode === "stale_history_cursor" ? (
                    <Text style={styles.chatEmpty} numberOfLines={1}>
                      履歴が更新されました。セッションを開き直してください
                    </Text>
                  ) : sessionHistoryPagingState.error ? (
                    <TouchableOpacity onPress={retryOlderSessionHistory} accessibilityRole="button">
                      <Text style={styles.chatEmpty} numberOfLines={1}>
                        過去の履歴を取得できませんでした。タップして再試行
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              ) : null}
              ListFooterComponent={(
                <>
                  {userInput.error ? <TouchableOpacity onPress={userInput.retry} accessibilityRole="button" accessibilityLabel="質問を再取得">
                    <Text style={styles.errorText}>{userInput.error} · タップして再試行</Text>
                  </TouchableOpacity> : null}
                  {replyLoadingForView && !userInput.requests.length ? (
                    <View style={styles.chatMessageGroup}>
                      <View style={[styles.chatBubble, styles.chatBubbleAssistant]}>
                        <Text style={[styles.chatBubbleLabel, styles.chatBubbleLabelAssistant]}>ASSISTANT</Text>
                        <View style={styles.chatGeneratingInlineStatus}>
                          <BouncingDotsIndicator />
                          <Text style={styles.chatGeneratingElapsedText}>{executionElapsedLabel}</Text>
                        </View>
                        {showActiveSessionStreamReplyArtifacts && streamReplyYouTubeVideos.length > 0 ? (
                          <View style={styles.chatSection}>
                            <Text style={styles.chatSectionTitle}>YouTube (stream)</Text>
                            <YouTubeVideoList
                              videos={streamReplyYouTubeVideos}
                              isVideoActive={(videoId) => youtubePlayerMessageId === "__stream__" && youtubePlayerVideoId === videoId}
                              onOpenVideo={(videoId, queueIndex) => {
                                openYouTubeVideo(videoId, "__stream__", {
                                  queueVideoIds: streamReplyYouTubeVideoIds,
                                  queueIndex,
                                });
                              }}
                              youtubePlayerVideoId={youtubePlayerVideoId}
                              youtubePlayerSession={youtubePlayerSession}
                              youtubeEmbedHtml={youtubeEmbedHtml}
                              youtubeEmbedOrigin={youtubeEmbedOrigin}
                              youtubeWebViewRef={youtubeWebViewRef}
                              onYouTubeWebViewMessage={handleYouTubeWebViewMessage}
                              formatYouTubePublishedDate={formatYouTubePublishedDate}
                              formatYouTubeViewCount={formatYouTubeViewCount}
                              showFloatingYouTubePlayer={showFloatingYouTubePlayer}
                              setYoutubeInlineAnchor={setYoutubeInlineAnchor}
                              onUpdateYouTubeInlineLayout={updateYouTubeInlineLayoutFromAnchor}
                            />
                          </View>
                        ) : null}
                      </View>
                    </View>
                  ) : null}
                  {errorForView ? <Text style={styles.errorText}>{errorForView}</Text> : null}
                  <View
                    collapsable={false}
                    style={styles.chatScrollEndSentinel}
                    onLayout={maybeSettleChatListToBottom}
                  />
                </>
              )}
            />
          )}
          {mediaSnapshot.retry || mediaDraft.retryInitialization ? (
            <TouchableOpacity accessibilityRole="button" onPress={mediaSnapshot.retry ?? mediaDraft.retryInitialization}
              style={{ position: "absolute", bottom: 0, alignSelf: "center", paddingHorizontal: 8, backgroundColor: theme.colors.surface }}>
              <Text style={styles.chatEmpty}>画像情報を取得できませんでした。タップして再読み込み</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        {llmSessionRestoreLoadingForView && !previewingHistory ? (
          <View pointerEvents="auto" style={[styles.chatInset, styles.chatSessionRestoreOverlay]}>
            <View style={styles.chatSessionRestoreCard}>
              <ActivityIndicator size="large" color={theme.colors.primaryAction} />
              <Text style={styles.chatSessionRestoreText}>
                {panelSnapshot.historyRetrying ? "再接続中…" : "セッションを復元中..."}
              </Text>
              {!isPanelRuntimeView ? (
                <TouchableOpacity
                  style={styles.chatSessionRestoreReloadButton}
                  onPress={reloadSessionForView}
                  accessibilityRole="button"
                  accessibilityLabel="セッションを再読み込み"
                >
                  <Text style={styles.chatSessionRestoreReloadButtonText}>再読み込み</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        ) : null}
        {showYouTubeOverlayPlayer ? (
          <View pointerEvents="box-none" style={[styles.chatInset, styles.youtubeOverlayWrap]}>
            <Animated.View
              style={[
                styles.youtubeFloatingContainer,
                {
                  transform: [
                    { translateX: youtubeFloatingAnimatedPosition.x },
                    { translateY: youtubeFloatingAnimatedPosition.y },
                  ],
                },
              ]}
              onTouchStart={markYouTubeFloatingControlInteraction}
              onTouchMove={markYouTubeFloatingControlInteraction}
              onTouchEnd={markYouTubeFloatingControlInteraction}
              onTouchCancel={markYouTubeFloatingControlInteraction}
            >
              <View style={styles.youtubeFloatingPlayer}>
                <WebView
                  ref={youtubeWebViewRef}
                  key={`${youtubePlayerVideoId}:${youtubePlayerSession}`}
                  source={{ html: youtubeEmbedHtml, baseUrl: youtubeEmbedOrigin }}
                  style={styles.youtubeWebView}
                  javaScriptEnabled
                  allowsInlineMediaPlayback
                  mediaPlaybackRequiresUserAction={false}
                  allowsPictureInPictureMediaPlayback
                  allowsFullscreenVideo
                  onMessage={handleYouTubeWebViewMessage}
                />
              </View>
              <View
                pointerEvents={youtubeFloatingInteractionMode === "drag" ? "auto" : "none"}
                style={styles.youtubeFloatingGestureLayer}
                accessibilityRole="adjustable"
                accessibilityLabel="YouTube ミニプレイヤーをドラッグして移動"
                {...youtubeFloatingPanResponder.panHandlers}
              />
              {youtubeFloatingInteractionMode === "control" ? (
                <View pointerEvents="none" style={styles.youtubeFloatingControlOutline} />
              ) : null}
              <TouchableOpacity
                style={styles.youtubeFloatingCloseButton}
                onPress={closeYouTubePlayer}
                accessibilityRole="button"
                accessibilityLabel="YouTube ミニプレイヤーを閉じる"
              >
                <Ionicons name="close" size={14} color={theme.colors.surfaceSubtle} />
              </TouchableOpacity>
            </Animated.View>
          </View>
        ) : null}
        <GitDiffPanel
          visible={gitDiffPanelOpen && !approvalDialogPending}
          runnerUrl={runnerUrl}
          runnerToken={runnerToken}
          selectedDirectoryPath={selectedDirectoryPathForView}
          selectedDirectoryDisplayName={selectedDirectoryDisplayNameForView}
          gitBranchName={gitChangedFiles.branchName}
          gitBranches={gitChangedFiles.branches}
          gitChangedFilesStaged={gitChangedFiles.stagedFiles}
          gitChangedFilesUnstaged={gitChangedFiles.unstagedFiles}
          gitChangedFilesLoading={gitChangedFiles.loading}
          gitChangedFilesError={gitChangedFiles.error}
          onRequestClose={closeGitDiffPanel}
          onRefreshGitChangedFiles={gitChangedFiles.refresh}
          showInfoToast={showInfoToast}
          onOpenMedia={setRunnerMedia}
          onOpenFile={setRunnerFileViewerTarget}
          onSpeakText={speakRunnerFileText}
          logSessionDiag={logSessionDiag}
        />
        <RunnerMediaViewer
          media={approvalDialogPending ? null : runnerMedia}
          onRequestClose={() => setRunnerMedia(null)}
        />
        <RunnerFileViewer target={approvalDialogPending ? null : runnerFileViewerTarget}
          runnerUrl={runnerUrl}
          runnerToken={runnerToken}
          onRequestClose={() => setRunnerFileViewerTarget(null)}
          onAutoSave={autoSaveChatFileContent}
        />
        <WorkspaceFileRenameDialog
          target={approvalDialogPending ? null : chatFileRenameTarget}
          onCancel={cancelChatFileRename}
          onRename={renameChatFile}
        />
        <WorkspaceTextFileEditor
          target={approvalDialogPending ? null : chatFileEditTarget}
          runnerUrl={runnerUrl}
          runnerToken={runnerToken}
          rootDirectory={selectedDirectoryPathForView}
          onClose={cancelChatFileEdit}
          onSave={writeChatFileContent}
        />
        <View testID="chat-composer" accessibilityElementsHidden={browserTyping} importantForAccessibility={browserTyping ? "no-hide-descendants" : "auto"}
          style={[{ flexShrink: 1 }, browserTyping && { display: "none" }]}>
          <View style={[styles.chatInset, styles.chatComposerDivider]}>
            <View style={styles.connectionStatusArea}>
              <View style={styles.chatScrollControls}>
                <TouchableOpacity
                  style={styles.chatScrollControlButton}
                  onPress={scrollChatListToPreviousUser}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="前のユーザーメッセージまでスクロール"
                >
                  <Ionicons name="chevron-up" size={14} color={theme.colors.textMuted} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.chatScrollControlButton}
                  onPress={resumeChatAtBottom}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="チャットの末尾までスクロール"
                >
                  <Ionicons name="chevron-down" size={14} color={theme.colors.textMuted} />
                </TouchableOpacity>
              </View>
              <RunnerWsConnectionStatus
                turnState={replyLoadingForView ? "running" : selectedThreadStatusTypeForView}
                dataSync={connectionDataSync}
                selectedRoute={runnerRouteSelection.selectedRoute}
                sessionBackendId={backendIdForView}
                sessionId={selectedSessionIdForView}
                sessionMaterialized={selectedSessionMaterializedForView}
                onCopySessionHistoryReference={copySessionHistoryReference}
              />
            </View>
          </View>
          {blockingRequest ? (
            <View style={[styles.chatInset, { flexShrink: 1 }]}>
              <ChatQuestionPanel key={`${chatIdentity}:${blockingRequest.runId}:${blockingRequest.requestId}`}
                mode="blocking" questions={blockingRequest.questions} disabled={historyPending || !userInput.connected}
                onSubmit={(response) => userInput.respond(blockingRequest, response)} />
            </View>
          ) : questionMessage?.questions ? (
            <View style={[styles.chatInset, { flexShrink: 1 }, !canShowQuestion && { display: "none" }]}>
              <ChatQuestionPanel key={`${chatIdentity}:${questionMessage.id}`}
                mode={replyRequest ? "async" : "followup"} questions={questionMessage.questions}
                disabled={replyRequest ? !canReply : !draftReady || mediaDraft.unknown}
                onSkip={submittingReply ? undefined : skipQuestion}
                onSubmit={replyRequest ? sendTurnInput : sendQuestionAnswer} />
            </View>
          ) : null}
          {streamingStt.active || editingSttTranscript ? (
            <Reanimated.View style={styles.chatInset} testID="streaming-stt-transition" entering={voicePanelFadeIn} exiting={voicePanelFadeOut}>
              <StreamingSttFooter
                ref={streamingSttFooterRef}
                transcript={transcriptForView}
                phase={streamingStt.phase}
                correctionPreview={streamingStt.correctionPreview}
                onSendCorrection={streamingStt.sendCorrectionPreview}
                onEditCorrection={streamingStt.beginCorrectionEdit}
                onDiscardCorrection={streamingStt.discardCorrection}
                onChangeCorrectionText={streamingStt.setCorrectionText}
                onStop={() => {
                  streamingStt.stop();
                  setEditingSttTranscript(false);
                }}
                onFocus={() => {
                  streamingStt.cancelCorrection();
                  setEditingSttTranscript(true);
                  streamingStt.stop();
                }}
                onChangeText={(text) => { streamingStt.cancelCorrection(); setTranscriptForView(text); }}
                onSubmit={async (text, onAccepted) => {
                  await streamingStt.sendManualTranscript(text, () => {
                    if (!onAccepted()) return false;
                    setEditingSttTranscript(false);
                    return true;
                  }, false);
                }}
              />
            </Reanimated.View>
          ) : (
          <>
            <View style={styles.chatInset}>
              {composerAttachments}
            </View>
            <View style={styles.chatComposerRow}>
              <ChatComposerInput
                imageInput={imageInput}
                onOpenSlashCommands={openSlashCommandSelectForView}
                fastModeActive={fastModeActive}
                inputRef={chatComposerInputRef}
                value={transcriptForView}
                showFullscreenButton={showComposerFullscreenToggleForView}
                onChangeText={setTranscriptForView}
                onFocus={() => {
                  if (usesPanelComposerState) setPanelComposerFocused(true);
                  setComposerInputFocused(true);
                }}
                onBlur={() => {
                  if (usesPanelComposerState) setPanelComposerFocused(false);
                  setComposerInputFocused(false);
                }}
                onSubmit={replyRequest ? sendTurnInput : sendReplyTranscriptByPanel}
                submitRequest={composerSubmitRequest}
                submitTarget={submitTarget}
                onOpenFullscreen={openComposerFullscreenForView}
              />
              <TouchableOpacity
                key={canSendTurnInput ? replyRequest.requestId : canStopLlmTurnForView ? "stop" : "compose"}
                testID="chat-composer-action"
                accessibilityRole="button"
                accessibilityLabel={composerAction.label}
                accessibilityHint={showStopMenu && "長押しで停止メニューを開きます"}
                accessibilityActions={showStopMenu && [{ name: "stop", label: "応答を停止" }]}
                onAccessibilityAction={showStopMenu && ((event) => {
                  if (event.nativeEvent.actionName === "stop") showStopMenu();
                })}
                onLongPress={showStopMenu}
                style={[
                  styles.chatComposerActionButton,
                  !showComposerMic && { marginHorizontal: 4 },
                  composerAction.disabled && styles.buttonDisabled,
                ]}
                disabled={composerAction.disabled}
                onPress={() => void composerAction.onPress()}
              >
                {!showComposerMic && (
                  <View testID="chat-composer-action-background" pointerEvents="none" style={[
                    styles.chatComposerActionBackground, canSendTurnInput && { backgroundColor: theme.colors.primaryAction },
                  ]} />
                )}
                <Ionicons
                  name={composerAction.icon}
                  size={showComposerMic ? 24 : canSendTurnInput ? 22 : 18}
                  style={showStopMenu && { marginBottom: 6 }}
                  color={showComposerMic ? theme.colors.textSecondary : theme.colors.textOnAccent}
                />
                {showStopMenu && (
                  <Ionicons name="ellipsis-horizontal" size={14} style={{ position: "absolute", bottom: 3 }} color={theme.colors.textOnAccent} />
                )}
              </TouchableOpacity>
            </View>
          </>
          )}
        </View>
        <View accessibilityElementsHidden={browserTyping} importantForAccessibility={browserTyping ? "no-hide-descendants" : "auto"}
          style={[
            styles.chatInset,
            styles.chatFooterSettingsRow,
            Platform.OS === "ios" && showComposerFullscreenToggleForView && { marginBottom: 8 },
            browserTyping && { display: "none" },
          ]}>
          <View style={styles.chatFooterSettingsInline}>
            <View ref={modelSelectTriggerRef} collapsable={false}>
              <TouchableOpacity
                onPress={() => openFooterSelect("model")}
                accessibilityRole="button"
                accessibilityLabel="モデル選択を開く"
              >
                <Text style={styles.chatFooterSettingsText}>{selectedModelLabelForView}</Text>
              </TouchableOpacity>
            </View>
            {reasoningEffortSupportedForView ? <View ref={thinkSelectTriggerRef} collapsable={false}>
              <TouchableOpacity
                onPress={() => openFooterSelect("think")}
                accessibilityRole="button"
                accessibilityLabel="think設定を開く"
              >
                <Text style={styles.chatFooterSettingsText}>{reasoningEffortForView || "-"}</Text>
              </TouchableOpacity>
            </View> : null}
            {speedSelectionSupported ? <View ref={speedSelectTriggerRef} collapsable={false}>
              <SpeedModeButton
                active={fastModeActive}
                label={selectedServiceTier.label}
                shortLabel={selectedServiceTier.shortLabel}
                onPress={() => openFooterSelect("speed")}
              />
            </View> : null}
          </View>
          <View style={styles.chatFooterStatusRow}>
            <RunningSessionCount />
            <CodexStatusSummaryMenu dismissed={approvalDialogPending} />
          </View>
        </View>
        <ComposerFullscreenEditor
          imageInput={imageInput}
          attachments={composerAttachments} hasAttachments={mediaDraft.images.length > 0}
          visible={popupComposerFullscreenOpen && !approvalDialogPending && !browserTyping}
          inputRef={popupComposerFullscreenInputRef}
          value={transcriptForView}
          history={composerMessageHistory}
          onChangeText={setTranscriptForView}
          onSubmit={replyRequest ? sendTurnInput : sendReplyTranscriptByPanel}
          submitKeyEvents={Platform.OS === "macos" ? MACOS_CHAT_SUBMIT_KEY_EVENTS : undefined}
          onClose={closePopupComposerFullscreen}
          onFocus={() => {
            if (usesPanelComposerState) setPanelComposerFocused(true);
            setComposerInputFocused(true);
          }}
          onBlur={() => {
            if (usesPanelComposerState) setPanelComposerFocused(false);
            setComposerInputFocused(false);
          }}
        />
        <SessionContextMenu
          target={sessionContextMenuTarget}
          onClose={() => setSessionContextMenuTarget(null)}
        />
        <AppModal
          visible={footerSelectOpen !== null && !approvalDialogPending}
          transparent
          animationType="fade"
          onRequestClose={() => setFooterSelectOpen(null)}
        >
          <Pressable style={styles.chatFooterSelectBackdrop} onPress={() => setFooterSelectOpen(null)}>
            <Pressable
              style={[
                styles.chatFooterSelectCard,
                {
                  left: footerSelectAnchor.x,
                  top: footerSelectTop,
                  minWidth: Math.max(120, footerSelectAnchor.width),
                },
              ]}
              onPress={() => {}}
            >
              {footerSelectOpen === "model"
                ? selectableModelOptions.map((item) => {
                    const selected = item.backendId === backendIdForView && item.modelId === normalizedModelRefForView;
                    return (
                      <TouchableOpacity
                        key={item.selectionKey}
                        style={[styles.chatFooterSelectOption, selected && styles.chatFooterSelectOptionSelected]}
                        onPress={() => {
                          selectModelForView(item.selectionKey);
                        }}
                      >
                        <Text style={[styles.chatFooterSelectOptionText, selected && styles.chatFooterSelectOptionTextSelected]}>
                          {item.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })
                : footerSelectOpen === "speed" && speedSelectionSupported ? serviceTierOptions.map((item) => {
                    const selected = item.value === selectedServiceTier.value;
                    return (
                      <TouchableOpacity
                        key={item.value}
                        style={[styles.chatFooterSelectOption, selected && styles.chatFooterSelectOptionSelected]}
                        accessibilityRole="radio"
                        accessibilityLabel={item.label}
                        accessibilityState={{ checked: selected }}
                        onPress={() => selectServiceTier(item.value)}
                      >
                        <Text style={[styles.chatFooterSelectOptionText, selected && styles.chatFooterSelectOptionTextSelected]}>
                          {item.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })
                : footerSelectOpen === "think" && reasoningEffortSupportedForView ? effortOptionsForView.map((item) => {
                    const selected = item === reasoningEffortForView;
                    return (
                      <TouchableOpacity
                        key={item}
                        style={[styles.chatFooterSelectOption, selected && styles.chatFooterSelectOptionSelected]}
                        onPress={() => {
                          selectThinkOptionForView(item);
                        }}
                      >
                        <Text style={[styles.chatFooterSelectOptionText, selected && styles.chatFooterSelectOptionTextSelected]}>
                          {item}
                        </Text>
                      </TouchableOpacity>
                    );
                  }) : null}
            </Pressable>
          </Pressable>
        </AppModal>
        <AppModal
          visible={directoryMenuOpen && !approvalDialogPending}
          transparent
          animationType="fade"
          onRequestClose={() => {
            setDirectoryMenuMode("actions");
            setDirectoryMenuOpen(false);
          }}
        >
          <Pressable
            style={styles.modalBackdrop}
            onPress={() => {
              setDirectoryMenuMode("actions");
              setDirectoryMenuOpen(false);
            }}
          >
            <Pressable
              testID="chat-title-menu"
              style={[styles.chatDirectoryModalCard, Platform.OS === "macos" && styles.chatContentWidth]}
              onPress={() => {}}
            >
              <ScrollView
                key={directoryMenuMode}
                testID="chat-title-menu-scroll"
                style={styles.chatDirectoryModalScroll}
                contentContainerStyle={styles.chatDirectoryModalContent}
                keyboardShouldPersistTaps="handled"
                nestedScrollEnabled
                automaticallyAdjustKeyboardInsets={directoryMenuMode === "edit_note"}
              >
                <View style={styles.chatDirectoryModalHeader}>
                  {directoryMenuMode === "subagents" ? (
                    <TouchableOpacity
                      style={styles.chatDirectoryModalBackButton}
                      onPress={() => setDirectoryMenuMode("actions")}
                      accessibilityRole="button"
                      accessibilityLabel="ディレクトリーメニューに戻る"
                    >
                      <Text style={styles.settingsBackButtonText}>‹ 戻る</Text>
                    </TouchableOpacity>
                  ) : null}
                  <Text style={styles.chatDirectoryModalTitle}>
                    {directoryMenuMode === "subagents" ? "サブエージェント" : directoryMenuMode === "edit_note" ? "メモ" : "ディレクトリー"}
                  </Text>
                  <Text style={styles.chatDirectoryMenuPathText} numberOfLines={2}>
                    {selectedDirectoryPathForView}
                  </Text>
                </View>
              {directoryMenuMode === "edit_note" ? (
                <SessionNoteEditor
                  key={chatIdentity}
                  note={sessionNoteForView}
                  onSave={(note, expectedNote) => saveSessionNote(backendIdForView, selectedSessionIdForView, note, expectedNote, runnerClientStateScopeId)}
                  onClose={() => {
                    setDirectoryMenuMode("actions");
                    setDirectoryMenuOpen(false);
                  }}
                />
              ) : directoryMenuMode === "rename_directory" ? (
                <View style={[styles.chatDirectoryRenameBlock, styles.settingsGroup, styles.chatDirectoryEditorGroup]}>
                  <Text style={styles.chatDirectoryRenameTitle}>名前を編集</Text>
                  <TextInput
                    style={styles.chatDirectoryRenameInput}
                    value={directoryRenameInput}
                    onChangeText={setDirectoryRenameInput}
                    placeholder="表示名を入力"
                    autoCorrect={false}
                    autoCapitalize="none"
                  />
                  <View style={styles.chatDirectoryRenameActions}>
                    <TouchableOpacity style={styles.chatDirectoryRenamePrimaryButton} onPress={submitDirectoryRename}>
                      <Text style={styles.chatDirectoryRenamePrimaryButtonText}>保存</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.chatDirectoryRenameSecondaryButton}
                      onPress={() => {
                        setDirectoryMenuMode("actions");
                        setDirectoryRenameInput(String(selectedDirectoryDisplayNameForView || "").trim());
                      }}
                    >
                      <Text style={styles.chatDirectoryRenameSecondaryButtonText}>戻る</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : directoryMenuMode === "edit_session_title" ? (
                <View style={[styles.chatDirectoryRenameBlock, styles.settingsGroup, styles.chatDirectoryEditorGroup]}>
                  <Text style={styles.chatDirectoryRenameTitle}>セッションタイトルを編集</Text>
                  <View style={styles.chatDirectoryRenameInputRow}>
                    <TextInput
                      style={[styles.chatDirectoryRenameInput, styles.chatDirectoryRenameInputWithClear]}
                      value={directorySessionTitleInput}
                      onChangeText={setDirectorySessionTitleInput}
                      placeholder="タイトルを入力（空で自動タイトル）"
                      autoCorrect={false}
                      autoCapitalize="none"
                    />
                    {directorySessionTitleInput ? (
                      <TouchableOpacity
                        style={styles.chatDirectoryRenameInputClearButton}
                        onPress={() => setDirectorySessionTitleInput("")}
                        accessibilityRole="button"
                        accessibilityLabel="セッションタイトル入力をクリア"
                      >
                        <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  <View style={styles.chatDirectoryRenameActions}>
                    <TouchableOpacity style={styles.chatDirectoryRenamePrimaryButton} onPress={submitSessionTitleRename}>
                      <Text style={styles.chatDirectoryRenamePrimaryButtonText}>保存</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.chatDirectoryRenameSecondaryButton}
                      onPress={() => {
                        setDirectoryMenuMode("actions");
                        setDirectorySessionTitleInput(String(selectedSessionTitleForView || "").trim());
                      }}
                    >
                      <Text style={styles.chatDirectoryRenameSecondaryButtonText}>戻る</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : directoryMenuMode === "select_marker" ? (
                <View style={styles.chatDirectoryRenameBlock}>
                  <Text style={styles.chatDirectoryRenameTitle}>ドット色</Text>
                  <View style={styles.settingsGroup}>
                    {DIRECTORY_MARKER_OPTIONS.map((option, index) => {
                      const selected = option.value === selectedSessionMarkerColorForView;
                      return (
                        <TouchableOpacity
                          key={option.value}
                          style={[
                            styles.chatDirectoryMenuOption,
                            index < DIRECTORY_MARKER_OPTIONS.length - 1 && styles.settingsRowDivider,
                          ]}
                          onPress={() => {
                            selectSessionMarkerColorForView(option.value);
                            setDirectoryMenuMode("actions");
                            setDirectoryMenuOpen(false);
                          }}
                        >
                          <View style={styles.chatDirectoryMarkerOptionRow}>
                            <View
                              style={[
                                styles.chatDirectoryMarkerOptionDot,
                                option.value === "none"
                                  ? styles.chatDirectoryMarkerOptionDotNone
                                  : { backgroundColor: option.color },
                              ]}
                            />
                            <Text style={styles.chatDirectoryMenuOptionText}>{option.label}</Text>
                            {selected ? <Ionicons name="checkmark" size={18} color={theme.colors.controlAccent} /> : null}
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                  <TouchableOpacity
                    style={styles.chatDirectoryRenameSecondaryButton}
                    onPress={() => setDirectoryMenuMode("actions")}
                  >
                    <Text style={styles.chatDirectoryRenameSecondaryButtonText}>戻る</Text>
                  </TouchableOpacity>
                </View>
              ) : directoryMenuMode === "subagents" && directoryMenuOpen && !approvalDialogPending ? (
                <ChatSessionSubagentList
                  selectedSessionId={selectedSessionIdForView}
                  selectedDirectoryPath={selectedDirectoryPathForView}
                  registeredDirectories={registeredDirectories}
                  directorySessionsById={directorySessionsById}
                  sessionTitleOverridesById={sessionTitleOverridesById}
                  formatSessionUpdatedAt={formatSessionUpdatedAt}
                  loadSessionChildren={loadSessionChildren}
                  watchSessionChildren={watchSessionChildren}
                  openSessionHistoryEntry={openSessionHistoryEntryForView}
                  onCloseMenu={() => {
                    setDirectoryMenuMode("actions");
                    setDirectoryMenuOpen(false);
                  }}
                />
              ) : (
                <>
                  <View style={styles.settingsSection}>
                    <View style={styles.settingsSectionHeader}>
                      <Text style={styles.settingsSectionTitle}>チャット</Text>
                    </View>
                    <View style={styles.settingsGroup}>
                      <TouchableOpacity
                        style={[styles.settingsRow, styles.settingsRowDivider]}
                        onPress={() => setDirectoryMenuMode("rename_directory")}
                      >
                        <View style={styles.settingsRowLabelWrap}>
                          <Text style={styles.settingsRowLabel}>ディレクトリー名</Text>
                        </View>
                        <Text style={styles.settingsRowValue} numberOfLines={1}>{selectedDirectoryDisplayNameForView}</Text>
                        <Ionicons name="chevron-forward" size={18} color={theme.colors.disclosure} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.settingsRow, styles.settingsRowDivider]}
                        onPress={() => setDirectoryMenuMode("edit_session_title")}
                      >
                        <View style={styles.settingsRowLabelWrap}>
                          <Text style={styles.settingsRowLabel}>セッションタイトル</Text>
                        </View>
                        <Text style={styles.settingsRowValue} numberOfLines={1}>
                          {String(selectedSessionTitleForView || "").trim() || "未設定"}
                        </Text>
                        <Ionicons name="chevron-forward" size={18} color={theme.colors.disclosure} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.settingsRow, styles.settingsRowDivider]}
                        onPress={() => setDirectoryMenuMode("edit_note")}
                        disabled={!selectedSessionIdForView || !selectedSessionMaterializedForView || !composerDraftsLoaded}
                        accessibilityRole="button"
                        accessibilityLabel="メモを開く"
                      >
                        <View style={styles.settingsRowLabelWrap}>
                          <Text style={styles.settingsRowLabel}>メモ</Text>
                          {!selectedSessionMaterializedForView ? <Text style={styles.settingsRowDescription}>最初のメッセージ送信後に利用できます</Text> : null}
                        </View>
                        {sessionNoteForView ? <Ionicons name="document-text-outline" size={18} color={theme.colors.controlAccent} /> : null}
                        <Ionicons name="chevron-forward" size={18} color={theme.colors.disclosure} />
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.settingsRow} onPress={() => setDirectoryMenuMode("select_marker")}>
                        <View style={styles.settingsRowLabelWrap}>
                          <Text style={styles.settingsRowLabel}>ドット色</Text>
                        </View>
                        <Text style={styles.settingsRowValue}>{selectedSessionMarkerLabel}</Text>
                        <Ionicons name="chevron-forward" size={18} color={theme.colors.disclosure} />
                      </TouchableOpacity>
                    </View>
                  </View>
                  <View style={styles.settingsSection}>
                    <View style={styles.settingsSectionHeader}>
                      <Text style={styles.settingsSectionTitle}>自動実行</Text>
                    </View>
                    <View style={styles.settingsGroup}>
                      <CodexScheduleSettings
                        runnerUrl={runnerUrl}
                        runnerToken={runnerToken}
                        currentCwd={selectedDirectoryPathForView}
                        currentModelRef={scheduleModelRef}
                        currentReasoningEffort={reasoningEffortForView as ReasoningEffort}
                        currentThreadId={backendIdForView === "codex" && (!isPanelRuntimeView || panelSnapshot.sessionMaterialized !== false) ? selectedSessionIdForView : ""}
                        directories={registeredDirectories}
                        modelOptions={scheduleModelOptions}
                        thinkOptions={thinkOptions}
                      />
                    </View>
                  </View>
                  <View style={styles.settingsSection}>
                    <View style={styles.settingsSectionHeader}>
                      <Text style={styles.settingsSectionTitle}>セッション</Text>
                    </View>
                    <View style={styles.settingsGroup}>
                      <TouchableOpacity
                        style={styles.settingsRow}
                        onPress={() => setDirectoryMenuMode("subagents")}
                        accessibilityRole="button"
                        accessibilityLabel="サブエージェント一覧を開く"
                      >
                        <View style={styles.settingsRowLabelWrap}>
                          <Text style={styles.settingsRowLabel}>サブエージェント</Text>
                          <Text style={styles.settingsRowDescription}>親エージェントと子セッションを表示</Text>
                        </View>
                        <Ionicons name="chevron-forward" size={18} color={theme.colors.disclosure} />
                      </TouchableOpacity>
                    </View>
                  </View>
                  <View style={styles.settingsSection}>
                    <View style={styles.settingsGroup}>
                      <TouchableOpacity
                        style={styles.settingsRow}
                        onPress={() => {
                          setDirectoryMenuOpen(false);
                          Alert.alert("ディレクトリーを非表示にしますか？", selectedDirectoryDisplayNameForView, [
                            { text: "キャンセル", style: "cancel" },
                            {
                              text: "削除",
                              style: "destructive",
                              onPress: removeDirectoryForView,
                            },
                          ]);
                        }}
                      >
                        <Text style={styles.settingsDangerText}>表示から削除</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </>
              )}
              </ScrollView>
            </Pressable>
          </Pressable>
        </AppModal>
        </View>
      </KeyboardAvoidingView>
      <SlashCommandSelectMenu
        visible={isMiniBoardPopupMode && popupSlashCommandSelectOpen}
        presentation="inline"
        options={slashCommandOptions}
        onClose={closePopupSlashCommandSelect}
        onSelect={selectPopupSlashCommand}
      />
    </View>
  );
}
