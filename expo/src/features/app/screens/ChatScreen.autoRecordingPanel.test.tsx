import { configureCloudflareAccessFetch } from "../utils/cloudflareAccessFetch";
import React from "react";
import { act, fireEvent, render, userEvent, waitFor, within } from "@testing-library/react-native";
import { ActionSheetIOS, Alert, AppState, DeviceEventEmitter, Keyboard, NativeModules, Platform, ScrollView, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { CHAT_FIND_CANCEL_EVENT, CHAT_FIND_REQUEST_EVENT, ChatScreen } from "./ChatScreen";
import { CHAT_CONTENT_MAX_WIDTH } from "../styles/layoutConstants";
import { VisualThemeProvider } from "../theme/VisualThemeContext";
import { VISUAL_THEMES } from "../theme/visualThemes";
import type { ConversationMessage } from "../types/appTypes";
import { BrowserControlContext } from "../contexts/BrowserControlContext";
import type { BrowserControlRequest } from "../hooks/useBrowserControl";

jest.mock("react-native-gesture-handler/lib/commonjs/RNGestureHandlerModule", () => require("react-native-gesture-handler/lib/commonjs/mocks/mocks"));
jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: "file:///camera.jpg" }] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: "file:///a.jpg" }, { uri: "file:///b.jpg" }] })),
}));
jest.mock("../components/ChatMediaImages", () => ({ ChatMediaImages: () => null }));
let mockChatInput: ReturnType<typeof import("../hooks/useChatUserInput").useChatUserInput> | undefined;
jest.mock("../hooks/useChatUserInput", () => ({ ...jest.requireActual("../hooks/useChatUserInput"), useChatUserInput: (...args: unknown[]) =>
  mockChatInput || jest.requireActual("../hooks/useChatUserInput").useChatUserInput(...args) }));
let mockMediaDraft: ReturnType<typeof import("../hooks/useChatMediaDraft").useChatMediaDraft> | undefined;
jest.mock("../hooks/useChatMediaDraft", () => ({ useChatMediaDraft: (...args: unknown[]) =>
  mockMediaDraft || jest.requireActual("../hooks/useChatMediaDraft").useChatMediaDraft(...args) }));

const mockCallerStatus = jest.fn();
const mockRenameCaller = jest.fn();
const mockShowChatBottomToast = jest.fn();
jest.mock("../../callerId/callerDirectory", () => ({
  CALLER_SYNC_FINISHED: "BittyCallerSyncFinished",
  callerDirectory: {
    getAutomaticStatus: () => mockCallerStatus(),
    renameEntry: (...args: unknown[]) => mockRenameCaller(...args),
  },
}));

let mockImageResolver: ((url: string) => any) | undefined;
const mockStartStreamingStt = jest.fn(async () => undefined);
const mockStopStreamingStt = jest.fn();
const mockSendManualTranscript = jest.fn(async (_text: string, onAccepted: () => boolean, _resume: boolean) => { onAccepted(); });
const mockCancelCorrection = jest.fn(() => true);
const mockBeginCorrectionEdit = jest.fn();
const mockDiscardCorrection = jest.fn();
const mockSetCorrectionText = jest.fn();
const mockPushStreamingSample = jest.fn();
let mockStreamingSttPhase: "idle" | "connecting" | "recording" | "finalizing" = "idle";
let mockTranscript = "";
let mockRunnerStatusRenderCount = 0;
const mockStreamingSttOptions: { current: Record<string, any> | null } = { current: null };
let mockUseActualStreamingStt = false;
let mockUseActualLegendList = false;
let mockRenderMessageRows = false;
let mockActualLegendListRef: React.RefObject<import("@legendapp/list").LegendListRef | null> | null = null;
const mockSttSessions: Array<{ callbacks: { onMessage: (message: string) => void }; abort: jest.Mock }> = [];
const mockLogSessionDiag = jest.fn();
const mockLoadOlderSessionHistory = jest.fn();
const mockCodexScheduleProps: { current: Record<string, any> | null } = { current: null };
const mockLegendListProps: { current: Record<string, any> | null } = { current: null };
const mockScrollToEnd = jest.fn();
const mockScrollToIndex = jest.fn();
const mockScrollToOffset = jest.fn();
const mockScrollItemIntoView = jest.fn();
const mockAddSkiaBoardFile = jest.fn();
const mockRemoveSkiaBoardFile = jest.fn();
const mockHasSkiaBoardFile = jest.fn(() => false);
const mockMarkFileUnavailable = jest.fn();
const mockRenameBoardFile = jest.fn();
const mockMarkSessionReadManually = jest.fn();
const mockAddSkiaBoardSession = jest.fn();
let mockAcknowledgeAttention = jest.fn();
const mockMarkSessionRead = jest.fn();
const mockMarkSessionUnread = jest.fn();
const mockHydratePanelFromSessionHistory = jest.fn(async () => "applied");
const mockCancelReplyRequestForPanel = jest.fn();
const mockSendReplyTranscriptForPanel = jest.fn(async (
  _panelId?: string,
  _text?: string,
  _options?: { onAccepted?: () => void }
) => {});
const mockSetSlashCommandSelectOpen = jest.fn();
const mockGitDiffPanelProps: { current: Record<string, any> | null } = { current: null };
const mockChatSessionSubagentProps: { current: Record<string, any> | null } = { current: null };
const mockRunnerWsConnectionStatusProps: { current: Record<string, any> | null } = { current: null };
const mockSetStringAsync = jest.fn(async (_text: string) => {});
let mockPanelServiceTier = "default";
let mockServiceTiers = ["fast", "ultrafast"];
const mockUpdatePanelSettings = jest.fn();
let mockPanelBackendId = "codex";
let mockPanelSessionId = "session-1";
let mockPanelTitle = "Session";
let mockDeepLinkTarget: import("../utils/sessionDeepLink").SessionDeepLinkJumpTarget | null = null;
const mockClearDeepLinkTarget = jest.fn();
let mockPanelResponding = false;
let mockPanelHydrating = false;
let mockHistoryVerified: boolean | undefined;
let mockHistoryRetrying = false;
let mockPanelSessionMaterialized: boolean | undefined = true;
let mockSelectedLlmSessionMaterialized = true;
let mockScheduledThreadIds = new Set<string>();
let mockSkiaBoardSessionIds = new Set<string>();
jest.mock("../../codexSchedules/CodexSchedulesContext", () => ({
  useCodexSchedules: () => ({ scheduledThreadIds: mockScheduledThreadIds }),
}));
let mockSessionNotesById: Record<string, string> = {};
const mockSaveSessionNote = jest.fn(async () => {});
const mockSendReplyTranscript = jest.fn();
let mockRunnerUrl = "http://runner.test";
let mockRunnerClientStateScopeId = "runner-a";
let mockComposerDraftsLoaded = true;
let mockPanelConversationMessages: ConversationMessage[] = [];
const platformOSDescriptor = Object.getOwnPropertyDescriptor(Platform, "OS");
const mockUseWorkspaceFileMutations = jest.fn((_params: unknown) => ({
  renameTarget: null,
  requestRename: jest.fn(),
  cancelRename: jest.fn(),
  renameFile: jest.fn(),
  renameFileTarget: jest.fn(),
  deleteFile: jest.fn(),
}));

jest.mock("../voiceSounds", () => ({ playVoiceSound: jest.fn(async () => {}) }));
jest.mock("@legendapp/list", () => {
  const ReactModule = jest.requireActual<typeof React>("react");
  const { View } = jest.requireActual("react-native") as typeof import("react-native");
  return {
    LegendList: ReactModule.forwardRef((props: Record<string, any>, ref) => {
      mockLegendListProps.current = props;
      if (mockUseActualLegendList) {
        const { LegendList } = jest.requireActual("@legendapp/list");
        mockActualLegendListRef = ref as typeof mockActualLegendListRef;
        return ReactModule.createElement(LegendList, { ...props, ref, testID: "actual-legend-list" });
      }
      ReactModule.useImperativeHandle(ref, () => ({
        scrollToEnd: mockScrollToEnd,
        scrollToIndex: mockScrollToIndex,
        scrollToOffset: mockScrollToOffset,
        scrollItemIntoView: mockScrollItemIntoView,
      }));
      return ReactModule.createElement(View, { testID: "legend-list" }, mockRenderMessageRows
        ? props.data.map((item: any, index: number) => ReactModule.createElement(ReactModule.Fragment,
          { key: item.id }, props.renderItem({ item, index }))) : null,
        mockRenderMessageRows ? props.ListFooterComponent : null);
    }),
  };
});

jest.mock("@expo/vector-icons", () => {
  const ReactModule = jest.requireActual<typeof React>("react");
  const { Text: ReactNativeText } = jest.requireActual("react-native") as typeof import("react-native");
  return { MaterialCommunityIcons: () => null,
    Ionicons: ({ name }: { name: string }) => (
      ReactModule.createElement(ReactNativeText, null, name)
    ),
  };
});

jest.mock("react-native-reanimated", () => {
  const ReactModule = jest.requireActual<typeof React>("react");
  const { View } = jest.requireActual("react-native") as typeof import("react-native");
  return {
    __esModule: true,
    default: { View: (props: Record<string, unknown>) => ReactModule.createElement(View, props),
      createAnimatedComponent: (Component: unknown) => Component },
    useSharedValue: (initial: number) => ReactModule.useRef({ value: initial }).current,
    useEvent: () => undefined,
    useAnimatedStyle: (callback: () => unknown) => callback(),
    withTiming: (value: number) => value,
    withRepeat: (value: number) => value,
    cancelAnimation: jest.fn(),
    Easing: { sin: jest.fn(), inOut: (value: unknown) => value },
    ReduceMotion: { Never: "never" },
    FadeIn: { duration: (duration: number) => ({ type: "fade-in", duration }) },
    FadeOut: { duration: (duration: number) => ({ type: "fade-out", duration }) },
  };
});

jest.mock("react-native-keyboard-controller", () => {
  const { View } = jest.requireActual("react-native") as typeof import("react-native");
  return { KeyboardAvoidingView: View };
});

jest.mock("react-native-webview", () => ({ WebView: () => null }));
jest.mock("../components/StreamingSttFooter", () => {
  const ReactModule = jest.requireActual<typeof React>("react");
  const { View } = jest.requireActual("react-native") as typeof import("react-native");
  return {
    StreamingSttFooter: ReactModule.forwardRef((props: Record<string, any>, ref) => {
      ReactModule.useImperativeHandle(ref, () => ({ pushSample: mockPushStreamingSample, updateUsage: jest.fn() }));
      return ReactModule.createElement(View, { testID: "streaming-stt-footer", ...props } as any);
    }),
  };
});
const mockVoiceManager = { subscribeSnapshot: () => () => {}, getSnapshot: () => ({ connectionState: "disconnected", generation: 0 }) };
jest.mock("../../runnerWs/RunnerWebSocketContext", () => ({
  useRunnerWebSocketManager: () => mockVoiceManager,
}));
jest.mock("../../stt/useStreamingStt", () => ({
  useStreamingStt: (options: Record<string, any>) => {
    if (mockUseActualStreamingStt) {
      return jest.requireActual("../../stt/useStreamingStt").useStreamingStt(options);
    }
    mockStreamingSttOptions.current = options;
    return {
      active: mockStreamingSttPhase !== "idle",
      phase: mockStreamingSttPhase,
      start: mockStartStreamingStt,
      stop: mockStopStreamingStt,
      sendManualTranscript: mockSendManualTranscript,
      cancelCorrection: mockCancelCorrection,
      sendCorrectionPreview: jest.fn(),
      beginCorrectionEdit: mockBeginCorrectionEdit,
      discardCorrection: mockDiscardCorrection,
      setCorrectionText: mockSetCorrectionText,
      correctionPreview: null,
      abort: jest.fn(async () => {}),
      disarm: async () => { mockStopStreamingStt(); },
      getSnapshot: () => ({ desired: "stopped", observed: "stopped" }),
      getDraft: () => "",
      controlVersion: 0,
      hasPermission: async () => true,
      isArmed: () => false,
      isCapturing: () => false,
    };
  },
}));
jest.mock("../../stt/useStreamingSttTransport", () => ({
  useStreamingSttTransport: () => ({
    supported: true,
    connect: (_url: string, _token: string, callbacks: { onMessage: (message: string) => void }) => {
      const session = { callbacks, playReadyCue: jest.fn(async () => {}), setInputMuted: jest.fn(async () => {}), abort: jest.fn(async () => {}), stop: jest.fn(async () => {}) };
      mockSttSessions.push(session);
      return session;
    },
  }),
}));
jest.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => mockSetStringAsync(text) }));

jest.mock("../components/ChatContextUsageMenu", () => ({ ChatContextUsageMenu: () => null }));
let mockRunningSessionCount: number | null = 3;
jest.mock("../hooks/useRegisteredDirectoryActiveSessionCount", () => ({
  useRegisteredDirectoryActiveSessionCount: () => mockRunningSessionCount,
}));
jest.mock("../components/CodexStatusSummaryMenu", () => ({ CodexStatusSummaryMenu: () => null }));
jest.mock("../components/CommandExecutionRow", () => ({ CommandExecutionRow: () => null }));
jest.mock("../components/BouncingDotsIndicator", () => ({ BouncingDotsIndicator: () => null }));
jest.mock("../components/MarkdownText", () => {
  const ReactModule = jest.requireActual<typeof React>("react");
  const { TouchableOpacity } = jest.requireActual("react-native") as typeof import("react-native");
  return {
    MarkdownText: ({ onLocalFileLinkPress, resolveImageSource }: {
      onLocalFileLinkPress?: (path: string) => void;
      resolveImageSource?: (url: string) => unknown;
    }) => {
      mockImageResolver = resolveImageSource;
      return ReactModule.createElement(TouchableOpacity, {
        testID: "local-file-link",
        onPress: () => onLocalFileLinkPress?.("/external/tasks/today.checklist"),
      });
    },
  };
});
jest.mock("../components/PixelRobotIndicator", () => ({ PixelRobotIndicator: () => null }));
jest.mock("../components/SlashCommandSelectMenu", () => ({ SlashCommandSelectMenu: () => null }));
jest.mock("../components/TtsWaveformPlayer", () => ({ TtsWaveformPlayer: () => null }));
jest.mock("../components/YouTubeVideoList", () => ({ YouTubeVideoList: () => null }));
jest.mock("../components/GitDiffPanel", () => ({
  GitDiffPanel: (props: Record<string, any>) => {
    mockGitDiffPanelProps.current = props;
    return null;
  },
}));
jest.mock("../components/RunnerMediaViewer", () => ({ RunnerMediaViewer: () => null }));
jest.mock("../components/WorkspaceFileRenameDialog", () => ({ WorkspaceFileRenameDialog: () => null }));
jest.mock("../components/ChatSessionSubagentList", () => ({
  ChatSessionSubagentList: (props: Record<string, any>) => {
    mockChatSessionSubagentProps.current = props;
    return null;
  },
}));
jest.mock("../../runnerWs/RunnerWsConnectionStatus", () => ({
  RunnerWsConnectionStatus: (props: Record<string, any>) => {
    mockRunnerStatusRenderCount += 1;
    mockRunnerWsConnectionStatusProps.current = props;
    return null;
  },
}));
jest.mock("../../codexSchedules/CodexScheduleSettings", () => ({
  CodexScheduleSettings: (props: Record<string, any>) => {
    mockCodexScheduleProps.current = props;
    return null;
  },
}));

jest.mock("../hooks/useWorkspaceFileMutations", () => ({
  useWorkspaceFileMutations: (params: unknown) => mockUseWorkspaceFileMutations(params),
}));

jest.mock("../contexts/SkiaBoardContext", () => ({
  useSkiaBoard: () => ({
    addSession: mockAddSkiaBoardSession,
    acknowledgeAttention: mockAcknowledgeAttention,
    hasSession: (sessionId: string) => mockSkiaBoardSessionIds.has(sessionId),
    addFile: mockAddSkiaBoardFile,
    removeFile: mockRemoveSkiaBoardFile,
    hasFile: mockHasSkiaBoardFile,
    markFileUnavailable: mockMarkFileUnavailable,
    renameFile: mockRenameBoardFile,
    loaded: true,
  }),
}));

jest.mock("../contexts/AppShellContext", () => ({
  useAppShell: () => ({ openDrawer: jest.fn() }),
}));

jest.mock("../contexts/AppSettingsContext", () => ({
  useAppSettings: () => ({
    selectedModelLabel: "Claude Sonnet",
    reasoningEffort: "high",
    modelOptions: [
      {
        selectionKey: "codex::gpt-5.6-sol",
        backendId: "codex",
        modelId: "gpt-5.6-sol",
        label: "ChatGPT 5.6 Sol",
        supportsReasoningEffort: true,
        supportsScheduling: true,
        serviceTiers: mockServiceTiers,
      },
      {
        selectionKey: "claude::sonnet",
        backendId: "claude",
        modelId: "sonnet",
        label: "Claude Sonnet",
        supportsReasoningEffort: false,
        supportsScheduling: false,
      },
    ],
    llmBackend: "claude",
    modelRef: "sonnet",
    codexWsUrl: "ws://runner.test",
    thinkOptions: ["high"],
    selectModel: jest.fn(),
    selectThinkOption: jest.fn(),
  }),
}));

jest.mock("../contexts/PanelRuntimeStoreContext", () => ({
  usePanelRuntimeStore: () => ({
    getSnapshot: (panelId: string) => ({
      panelId,
      selectedSessionId: mockPanelSessionId,
      selectedDirectoryPath: "/workspace",
      selectedDirectoryDisplayName: "Workspace",
      selectedSessionTitle: mockPanelTitle,
      selectedSessionUpdatedAt: "",
      selectedSessionMarkerColor: "none",
      selectedThreadStatusType: "idle",
      backendId: mockPanelBackendId,
      sessionMaterialized: mockPanelSessionMaterialized,
      modelRef: "gpt-5.6-sol",
      reasoningEffort: "high",
      serviceTier: mockPanelServiceTier,
      contextUsedPct: 0,
      isResponding: mockPanelResponding,
      isHydrating: mockPanelHydrating,
      historyVerified: mockHistoryVerified,
      historyRetrying: mockHistoryRetrying,
      inheritedConversationMessages: [],
      conversationMessages: mockPanelConversationMessages,
    }),
  }),
}));

jest.mock("../contexts/PanelRuntimeControllerContext", () => ({
  usePanelRuntimeController: () => ({
    startNewPanelSession: jest.fn(),
    updatePanelSettings: mockUpdatePanelSettings,
    hydratePanelFromSessionHistory: mockHydratePanelFromSessionHistory,
  }),
}));

jest.mock("../contexts/YouTubePlayerContext", () => ({
  useYouTubePlayer: () => ({
    activeYouTubeQueuePositionLabel: "",
    youtubeVideoMetaById: {},
    conversationInlineAnchorMessageId: "",
    showFloatingYouTubePlayer: false,
    setYoutubeInlineAnchor: jest.fn(),
    youtubePlayerVideoId: "",
    youtubeEmbedHtml: "",
    youtubeWebViewRef: { current: null },
    youtubePlayerSession: "",
    youtubeEmbedOrigin: "",
    handleYouTubeWebViewMessage: jest.fn(),
    openYouTubeVideo: jest.fn(),
    formatYouTubePublishedDate: jest.fn(),
    formatYouTubeViewCount: jest.fn(),
    updateYouTubeInlineLayoutFromAnchor: jest.fn(),
    streamReplyYouTubeVideos: [],
    youtubePlayerMessageId: "",
    streamReplyYouTubeVideoIds: [],
    showYouTubeOverlayPlayer: false,
    youtubeFloatingAnimatedPosition: null,
    markYouTubeFloatingControlInteraction: jest.fn(),
    youtubeFloatingInteractionMode: "",
    youtubeFloatingPanResponder: { panHandlers: {} },
    closeYouTubePlayer: jest.fn(),
  }),
}));

jest.mock("../contexts/ChatDiagnosticsContext", () => ({
  useChatDiagnostics: () => ({
    codexCliStatusText: "",
    codexCliStatusFetchedAtMs: 0,
    codexCliStatusLoading: false,
    codexAuthProfileId: "",
    codexAuthProfiles: [],
    codexAuthProfilesLoading: false,
    codexAuthSwitching: false,
    codexAuthSwitchError: "",
    loadCodexAuthProfiles: jest.fn(),
    switchCodexAuthProfile: jest.fn(),
  }),
  useDirectoryGitChangedFiles: () => ({
    branchName: "main",
    branches: [],
    stagedFiles: [],
    unstagedFiles: [],
    loading: false,
    error: "",
    behindCount: 0,
    refresh: jest.fn(),
  }),
}));

jest.mock("../contexts/ChatComposerContext", () => ({
  useChatComposer: () => {
    const ReactModule = jest.requireActual<typeof React>("react");
    const [composerDrafts, setComposerDrafts] = ReactModule.useState<Array<{
      sessionId: string; text: string; updatedAt: number;
    }>>([]);
    return ({
    composerMessageHistory: [],
    composerDrafts,
    composerDraftsLoaded: mockComposerDraftsLoaded,
    runnerClientStateScopeId: mockRunnerClientStateScopeId,
    setComposerDraft: (sessionId: string, text: string) => setComposerDrafts((current) => [
      ...(text ? [{ sessionId, text, updatedAt: Date.now() }] : []),
      ...current.filter((draft) => draft.sessionId !== sessionId),
    ]),
    chatComposerInputRef: { current: null },
    showComposerFullscreenToggle: false,
    setComposerInputFocused: jest.fn(),
    onVoiceSpeechBegin: jest.fn(),
    voiceInputDuringTtsAllowed: false,
    registerVoiceInputSession: () => jest.fn(),
    canStopLlmTurn: false,
    stopLlmTurn: jest.fn(),
    setSlashCommandSelectOpen: mockSetSlashCommandSelectOpen,
    slashCommandOptions: [],
    onSelectSlashCommand: jest.fn(),
    });
  },
}));

jest.mock("../contexts/ChatVisualContext", () => ({
  useChatVisual: () => ({
    isRobotAnimating: false,
    pixelRobotImage: 0,
    pixelRobotImageStatic: 0,
    chatContextUsedPct: 0,
    chatContextRingTrackColor: "#000",
    chatContextRingProgressColor: "#000",
    formatElapsedHhMmSs: () => "00:00",
    llmStatusVisual: () => ({ icon: "○", tone: "neutral" }),
    llmStatusLabel: () => "",
    resolvePixelStatusIconKey: () => "idle",
    buildSttMetaChips: () => [],
    ttsPlaybackMessageId: "",
    isTtsPlaybackActive: false,
    ttsSegmentProgress: {},
    pixelStatusAnimations: {},
    llmElapsedLiveMs: 0,
    error: "",
    chatBottomToast: null,
    chatBottomToastAnimRef: { current: null },
  }),
}));

jest.mock("../contexts/ChatScreenContext", () => ({
  useChatScreen: () => ({
    approvalDialogPending: false,
    setChatScreenLayout: jest.fn(),
    setChatViewportHeight: jest.fn(),
    handleChatScroll: jest.fn(),
    chatContentRef: { current: null },
    onChatTouchStart: jest.fn(),
    onChatTouchEnd: jest.fn(),
    runnerUrl: mockRunnerUrl,
    runnerToken: "runner-token",
    runnerRouteSelection: { selectedRoute: "local" },
    isCodexCompactRunning: () => false,
    sanitizeTextForTts: (text: string) => text,
    handleAssistantAudioButtonPress: jest.fn(),
    sessionHistoryPagingById: {},
    loadOlderSessionHistory: mockLoadOlderSessionHistory,
    sessionDeepLinkJumpTarget: mockDeepLinkTarget,
    clearSessionDeepLinkJumpTarget: mockClearDeepLinkTarget,
  }),
}));

jest.mock("../contexts/ConversationContext", () => ({
  useConversation: () => ({
    conversationMessages: [],
    llmSessionRestoreLoading: false,
    llmSessionRestoreError: "",
    selectedSessionExecutionFact: null,
    selectedThreadStatusType: "idle",
    hasSelectedDirectory: true,
    selectedDirectoryDisplayName: "Workspace",
    selectedSessionMarkerColor: "none",
    selectedSessionTitle: "Session",
    selectedDirectoryPath: "/workspace",
    transcript: mockTranscript,
    canSend: true,
    replyLoading: false,
    sttLoading: false,
    startNewSession: jest.fn(),
    markSelectedSessionUnread: jest.fn(),
    reloadSelectedSession: jest.fn(),
    renameSelectedDirectory: jest.fn(),
    renameSelectedSessionTitle: jest.fn(),
    selectSelectedSessionMarkerColor: jest.fn(),
    removeSelectedDirectory: jest.fn(),
    renameDirectoryForPath: jest.fn(),
    renameSessionTitleForSession: jest.fn(),
    selectSessionMarkerColorForSession: jest.fn(),
    removeDirectoryForPath: jest.fn(),
    registeredDirectories: [],
    directorySessionsById: {},
    sessionTitleOverridesById: {},
    sessionNotesById: mockSessionNotesById,
    saveSessionNote: mockSaveSessionNote,
    formatSessionUpdatedAt: jest.fn(),
    loadSessionChildren: jest.fn(),
    openSessionHistoryEntry: jest.fn(),
    markSessionRead: mockMarkSessionRead,
    markSessionReadManually: mockMarkSessionReadManually,
    markSessionUnread: mockMarkSessionUnread,
    showChatBottomToast: mockShowChatBottomToast,
    setTranscript: jest.fn(),
    sendReplyTranscript: mockSendReplyTranscript,
    sendReplyRequestForPanelWithTranscript: jest.fn(),
    sendReplyTranscriptForPanel: mockSendReplyTranscriptForPanel,
    cancelReplyRequestForPanel: mockCancelReplyRequestForPanel,
    cancelCodexQueuedTurnForMessage: jest.fn(),
    logSessionDiag: mockLogSessionDiag,
    selectedLlmSessionId: "session-1",
    selectedLlmSessionMaterialized: mockSelectedLlmSessionMaterialized,
  }),
}));

describe("ChatScreen voice input", () => {
  beforeEach(() => {
    mockMediaDraft = undefined;
    mockChatInput = undefined;
    mockTranscript = "";
    mockRunningSessionCount = 3;
    mockScheduledThreadIds = new Set();
    mockSkiaBoardSessionIds = new Set();
    mockUseActualStreamingStt = false;
    mockUseActualLegendList = false;
    mockRenderMessageRows = false;
    mockActualLegendListRef = null;
    mockSessionNotesById = {};
    mockSaveSessionNote.mockReset().mockResolvedValue(undefined);
    mockSttSessions.length = 0;
    mockStreamingSttPhase = "idle";
    mockCancelCorrection.mockReturnValue(true);
    mockRunnerStatusRenderCount = 0;
    jest.clearAllMocks();
    mockSendReplyTranscriptForPanel.mockResolvedValue(undefined);
    mockCodexScheduleProps.current = null;
    mockChatSessionSubagentProps.current = null;
    mockGitDiffPanelProps.current = null;
    mockRunnerWsConnectionStatusProps.current = null;
    mockPanelServiceTier = "default";
    mockServiceTiers = ["fast", "ultrafast"];
    mockPanelBackendId = "codex";
    mockPanelSessionId = "session-1";
    mockPanelTitle = "Session";
    mockDeepLinkTarget = null;
    mockPanelResponding = false;
    mockPanelHydrating = false;
    mockHistoryVerified = undefined;
    mockHistoryRetrying = false;
    mockPanelSessionMaterialized = true;
    mockSelectedLlmSessionMaterialized = true;
    configureCloudflareAccessFetch({ runnerUrl: "", cloudflareRunnerUrl: "", credentials: { clientId: "", clientSecret: "" } });
    mockImageResolver = undefined;
    mockRunnerUrl = "http://runner.test";
    mockRunnerClientStateScopeId = "runner-a";
    mockComposerDraftsLoaded = true;
    mockPanelConversationMessages = [{ id: "message-1", role: "assistant", content: "hello" }];
  });

  afterEach(() => {
    if (platformOSDescriptor) Object.defineProperty(Platform, "OS", platformOSDescriptor);
  });

  it("renames a recent unknown caller locally from the composer and keeps regular chat intact", async () => {
    const phone = "09000000001";
    mockCallerStatus.mockResolvedValueOnce({ enabled: true, entries: [
      { phone, name: "不明", automatic: true, lookedUpAt: Date.now() },
    ] });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");
    const send = screen.getByTestId("chat-composer-action");
    await fireEvent.changeText(input, "さっきの電話、田中さんでした");
    await fireEvent.press(send);
    expect(mockRenameCaller).toHaveBeenCalledWith(phone, "不明", "田中さん");
    expect(mockShowChatBottomToast).toHaveBeenCalledWith("assistant", expect.stringContaining("田中さん"));
    expect(input.props.value).toBe("");
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    expect(mockSendReplyTranscript).not.toHaveBeenCalled();
    const message = "「さっきの電話、田中さんでした」を英訳して";
    await fireEvent.changeText(input, message);
    await fireEvent.press(send);
    expect(mockCallerStatus).toHaveBeenCalledTimes(1);
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith("panel-a", message, undefined);
    await screen.unmount();
  });

  it("does not interpret automatically transmitted speech as a caller rename", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    mockSendReplyTranscriptForPanel.mockImplementationOnce(async (_, __, options) => { options?.onAccepted?.(); });
    const text = "さっきの電話、田中さんでした";
    await act(async () => { await mockStreamingSttOptions.current?.sendTranscript(text, jest.fn()); });
    expect(mockCallerStatus).not.toHaveBeenCalled();
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith("panel-a", text, expect.anything());
    await screen.unmount();
  });

  it.each(["inline", "fullscreen"])("%s camera and multiple photos enter the existing media draft", async (editor) => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
    const image = { uri: "file:///staging/camera", mimeType: "image/jpeg", width: 3024, height: 4032 };
    const previousModule = NativeModules.BittyComposerPaste;
    NativeModules.BittyComposerPaste = { stageImage: jest.fn(async () => image), addListener: jest.fn(), removeListeners: jest.fn() };
    const paste = jest.fn(async () => {});
    mockMediaDraft = { images: [], busy: false, managed: true, supported: true, conflict: false,
      pending: false, unknown: false, retryReady: false, error: "", selectionLimit: 8, paste } as unknown as typeof mockMediaDraft;
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    if (editor === "fullscreen") {
      await fireEvent(screen.getByTestId("chat-composer-input"), "focus");
      await fireEvent.press(screen.getByLabelText("入力欄を全画面表示"));
    }
    if (editor === "fullscreen") expect(screen.getByTestId("composer-fullscreen-input")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByLabelText("カメラで撮影して添付")); });
    expect(paste).toHaveBeenCalledWith(image);
    mockMediaDraft!.images = [{ ...image, uploadId: "camera" }];
    let finishUpload!: () => void;
    paste.mockImplementationOnce(() => new Promise<void>((resolve) => { finishUpload = resolve; }));
    await act(async () => { fireEvent.press(screen.getByLabelText("写真を選択して添付")); });
    expect(paste).toHaveBeenCalledTimes(2);
    if (editor === "fullscreen") await fireEvent.press(screen.getByLabelText("全画面入力を閉じる"));
    expect(screen.getByTestId("chat-composer-action")).toBeDisabled();
    await act(async () => { finishUpload(); });
    expect(paste).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("chat-composer-action")).toBeEnabled();
    expect(mockSendReplyTranscript).not.toHaveBeenCalled();
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    await screen.unmount();
    NativeModules.BittyComposerPaste = previousModule;
  });

  it("accepts an image-only send during upload, shows progress and can cancel without sending text", async () => {
    let cancel!: () => void;
    const prepare = jest.fn(() => new Promise<null>((resolve) => { cancel = () => resolve(null); }));
    mockMediaDraft = { images: [{ uploadId: "image", mimeType: "image/png" }], busy: true, managed: true,
      preparing: false, prepare, cancelSend: () => cancel() } as unknown as typeof mockMediaDraft;
    const screen = await render(<ChatScreen />);
    await fireEvent.press(screen.getByTestId("chat-composer-action"));
    expect(prepare).toHaveBeenCalledWith("");
    mockMediaDraft!.preparing = true;
    await screen.rerender(<ChatScreen />);
    expect(screen.getByTestId("chat-composer-action")).toBeDisabled();
    expect(screen.getByText("画像のアップロード後に送信します（0/1）")).toBeTruthy();
    await fireEvent.press(screen.getByText("送信を取り消す"));
    expect(mockSendReplyTranscript).not.toHaveBeenCalled();
    expect(mockShowChatBottomToast).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it.each(["pending", "unknown"] as const)("keeps ordinary %s image submission silent", async (phase) => {
    mockMediaDraft = { images: [], busy: false, managed: true, supported: true, conflict: false,
      pending: phase === "pending", unknown: phase === "unknown", retryReady: false, error: "" } as unknown as typeof mockMediaDraft;
    const screen = await render(<ChatScreen />);
    expect(screen.queryByText("送信を受け付けました。実行を待っています…")).toBeNull();
    expect(screen.queryByText("送信の受付状態を確認")).toBeNull();
    expect(screen.queryByText("前の送信は開始されていません。下書きから送信できます。")).toBeNull();
    expect(screen.queryByLabelText("再試行")).toBeNull();
    await screen.unmount();
  });

  it.each([false, true])("retries a failed image submission with its restored caption and settles its request (reject=%s)", async (reject) => {
    mockTranscript = "復元した本文";
    if (reject) mockSendReplyTranscript.mockRejectedValueOnce(new Error("offline"));
    const media = { clientOperationId: "retry", images: [], draft: { draftId: "draft", scopeId: "session-1", revision: 2 },
      input: { blocks: [{ type: "text" as const, text: mockTranscript }] } };
    const prepare = jest.fn(async () => media), sendFinished = jest.fn(async () => {}), retry = jest.fn();
    mockMediaDraft = { images: [], busy: false, managed: true, supported: true, conflict: false,
      pending: false, unknown: false, retryReady: true, error: "送信できませんでした。", prepare, sendFinished, retry } as unknown as typeof mockMediaDraft;
    const screen = await render(<ChatScreen />);
    await fireEvent.press(screen.getByLabelText("再試行"));
    expect(prepare).toHaveBeenCalledWith("復元した本文");
    expect(mockSendReplyTranscript).toHaveBeenCalledWith("復元した本文", expect.objectContaining({ media }));
    expect(sendFinished).toHaveBeenCalledWith(media);
    expect(retry).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("retries an image upload without submitting a caption from the previous render", async () => {
    const retry = jest.fn(async () => true), prepare = jest.fn();
    mockMediaDraft = { images: [], busy: false, managed: true, supported: true, conflict: false,
      pending: false, unknown: true, retryReady: false, error: "offline", retry, prepare } as unknown as typeof mockMediaDraft;
    const screen = await render(<ChatScreen />);
    await fireEvent.press(screen.getByLabelText("再試行"));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(prepare).not.toHaveBeenCalled(); expect(mockSendReplyTranscript).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("renders only the original session's browser cards in timeline order and keeps values out of chat state", async () => {
    mockPanelConversationMessages = [{ id: "before", role: "user", content: "before", at: "2026-11-26T00:00:00Z" },
      { id: "after", role: "assistant", content: "after", at: "2026-11-26T00:02:00Z" }];
    const original = JSON.stringify(mockPanelConversationMessages);
    const card = (id: string, session: string): BrowserControlRequest => ({ scope: "desktop", requestId: id, status: "pending", label: "Private field",
      createdAt: "2026-11-26T00:01:00Z", origin: "https://example.com",
      target: { kind: "session", sessionRef: { backendId: "codex", nativeSessionId: session }, cwd: "/workspace" } });
    const controller = { requests: [card("one", "session-1"), card("two", "session-2")], typingRequestId: null as string | null, requestDesktop: jest.fn(async () => "direct"), command: jest.fn(async () => {}), input: jest.fn(async () => {}), ack: jest.fn(), diagnose: jest.fn(), failDisplay: jest.fn(), watch: jest.fn(() => () => {}) };
    const chat = () => <BrowserControlContext.Provider value={controller}><ChatScreen mode="mini_board_popup" panelId="panel-a" /></BrowserControlContext.Provider>;
    const screen = await render(chat());
    expect(mockLegendListProps.current?.data.map((item: { id: string }) => item.id)).toEqual(["before", "browser-control:one", "after"]);
    const row = await render(<BrowserControlContext.Provider value={controller}>{mockLegendListProps.current?.renderItem({ item: mockLegendListProps.current.data[1], index: 1 })}</BrowserControlContext.Provider>);
    await fireEvent.press(row.getByText("リモート操作"));
    expect(row.queryByText("操作を開始")).toBeNull();
    expect(controller.command).toHaveBeenCalledWith("one", "startRemote");
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    expect(JSON.stringify(mockPanelConversationMessages)).toBe(original);
    expect(JSON.stringify(mockStreamingSttOptions.current?.correctionContext)).not.toContain("Private field");
    expect(JSON.stringify(mockLogSessionDiag.mock.calls)).not.toContain("private browser value");
    mockPanelSessionId = "session-2"; await screen.rerender(chat());
    expect(mockLegendListProps.current?.data[1].id).toBe("browser-control:two");
    mockPanelSessionId = "session-1"; await screen.rerender(chat());
    expect(mockLegendListProps.current?.data[1].id).toBe("browser-control:one");
    await row.unmount(); await screen.unmount();
  });

  it("leaves the one-use keypad to the app and displays its result in the originating chat", async () => {
    const unlock: BrowserControlRequest = { requestId: "unlock", scope: "desktop", status: "pending", label: "Control",
      developmentUnlock: "pin", origin: "Mac全体", createdAt: "2026-11-26T00:01:00Z",
      target: { kind: "session", sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, cwd: "/workspace" } };
    const controller = { requests: [unlock], typingRequestId: null, diagnose: jest.fn(), requestDesktop: jest.fn(), command: jest.fn(), input: jest.fn(), ack: jest.fn(), failDisplay: jest.fn(), watch: jest.fn(() => () => {}) };
    const chat = () => <BrowserControlContext.Provider value={{ ...controller }}><ChatScreen mode="mini_board_popup" panelId="panel-a" /></BrowserControlContext.Provider>;
    const screen = await render(chat());
    expect(screen.queryByTestId("desktop-unlock")).toBeNull();
    expect(mockLegendListProps.current?.data.some((item: { browserInput?: unknown }) => item.browserInput)).toBe(false);
    controller.requests = [{ ...unlock, status: "active" }];
    await screen.rerender(chat());
    expect(controller.command).not.toHaveBeenCalled();
    controller.requests = [{ ...unlock, status: "completed" }];
    await screen.rerender(chat());
    expect(mockLegendListProps.current?.data.some((item: { browserInput?: unknown }) => item.browserInput)).toBe(true);
    expect(screen.queryByTestId("desktop-unlock")).toBeNull();
    await screen.unmount();
  });

  it.each(["main", "mini_board_popup"] as const)("hides the %s composer only for its browser typing and restores the same draft", async (mode) => {
    const card = (id: string, session: string): BrowserControlRequest => ({ scope: "desktop", requestId: id, status: "active", label: "Browser",
      createdAt: "2026-11-26T00:01:00Z", origin: "https://example.com",
      target: { kind: "session", sessionRef: { backendId: mode === "main" ? "claude" : "codex", nativeSessionId: session }, cwd: "/workspace" } });
    const controller = { requests: [card("one", "session-1"), card("two", "session-2")], typingRequestId: null as string | null, requestDesktop: jest.fn(async () => "direct"),
      command: jest.fn(async () => {}), input: jest.fn(async () => {}), ack: jest.fn(), diagnose: jest.fn(), failDisplay: jest.fn(), watch: jest.fn(() => () => {}) };
    mockTranscript = "既存の下書き";
    const content = () => <BrowserControlContext.Provider value={{ ...controller }}><ChatScreen mode={mode === "main" ? undefined : mode} panelId={mode === "main" ? undefined : "panel-a"} /></BrowserControlContext.Provider>;
    const screen = await render(content());
    if (mode === "mini_board_popup") await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "既存の下書き");
    const input = screen.getByTestId("chat-composer-input");
    controller.typingRequestId = "one"; await screen.rerender(content());
    expect(screen.queryByTestId("chat-composer-input")).toBeNull(); expect(screen.queryByTestId("chat-composer-action")).toBeNull();
    expect(screen.getByTestId("chat-composer-input", { includeHiddenElements: true })).toBe(input);
    controller.typingRequestId = "two"; await screen.rerender(content());
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("既存の下書き");
    controller.typingRequestId = null; await screen.rerender(content());
    expect(screen.getByTestId("chat-composer-input")).toBe(input);
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("既存の下書き");
    expect(mockSendReplyTranscript).not.toHaveBeenCalled(); expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("keeps an opened browser card anchored through frame growth, keyboard layout and completion", async () => {
    jest.useFakeTimers();
    const card: BrowserControlRequest = { scope: "desktop", requestId: "browser", status: "pending", label: "Browser",
      createdAt: "2026-11-26T00:01:00Z", origin: "https://example.com",
      target: { kind: "session", sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, cwd: "/workspace" } };
    const controller = { requests: [card], typingRequestId: null as string | null, requestDesktop: jest.fn(async () => "direct"), command: jest.fn(async () => {}), input: jest.fn(async () => {}), ack: jest.fn(), diagnose: jest.fn(), failDisplay: jest.fn(), watch: jest.fn(() => () => {}) };
    const chat = () => <BrowserControlContext.Provider value={controller}><ChatScreen panelId="panel-a" /></BrowserControlContext.Provider>;
    const screen = await render(chat());
    try {
      // Start while initial bottom-settling callbacks are still queued.
      controller.requests = [{ ...card, status: "starting" }];
      await screen.rerender(chat());
      mockScrollToEnd.mockClear(); mockScrollToIndex.mockClear(); mockScrollToOffset.mockClear(); mockScrollItemIntoView.mockClear();
      await act(async () => {
        mockLegendListProps.current?.onContentSizeChange?.(320, 1200);
        mockLegendListProps.current?.onScroll?.({ nativeEvent: {
          contentOffset: { y: 600 }, contentSize: { height: 1200 }, layoutMeasurement: { height: 600 },
        } });
        mockLegendListProps.current?.onTouchEnd?.();
        mockLegendListProps.current?.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 300 } } });
        jest.advanceTimersByTime(500);
      });
      controller.requests = [{ ...card, status: "active" }];
      await screen.rerender(chat());
      await act(async () => { mockLegendListProps.current?.onContentSizeChange?.(320, 1800); jest.advanceTimersByTime(500); });
      controller.requests = [{ ...card, status: "completed" }];
      await screen.rerender(chat());
      await act(async () => {
        // A native clamp after the card shrinks is not a user request to follow the tail.
        mockLegendListProps.current?.onScroll?.({ nativeEvent: {
          contentOffset: { y: 300 }, contentSize: { height: 600 }, layoutMeasurement: { height: 300 },
        } });
        mockLegendListProps.current?.onContentSizeChange?.(320, 1900);
        jest.advanceTimersByTime(500);
      });
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      expect(mockScrollToIndex).not.toHaveBeenCalled();
      expect(mockScrollToOffset).not.toHaveBeenCalled();
      expect(mockScrollItemIntoView).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByLabelText("チャットの末尾までスクロール"));
      await act(async () => { jest.advanceTimersByTime(20); });
      expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: true });
      mockScrollToEnd.mockClear();
      await act(async () => { mockLegendListProps.current?.onContentSizeChange?.(320, 2000); jest.advanceTimersByTime(20); });
      expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: true });
    } finally {
      await screen.unmount(); jest.clearAllTimers(); jest.useRealTimers();
    }
  });

  it("shows the shared running count and omits the raw thread status", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByLabelText("実行中のセッション 3件")).toBeTruthy();
    expect(screen.queryByText("idle")).toBeNull();
    mockRunningSessionCount = null;
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByTestId("running-session-count").props.children).toBe("--");
  });

  it("retries the visible popup after a failed sync and only marks it read after success", async () => {
    mockPanelBackendId = "claude";
    mockPanelSessionId = "popup-session";
    mockHistoryVerified = false;
    mockPanelConversationMessages = [];
    const screen = await render(<ChatScreen panelId="panel-a" />);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "pending");
    expect(screen.getByTestId("chat-composer-action")).toBeDisabled();
    mockHydratePanelFromSessionHistory.mockResolvedValueOnce("failed");
    expect(mockLegendListProps.current?.ListEmptyComponent).toBeNull();
    const retry = screen.getByLabelText("セッションを再読み込み");
    await fireEvent.press(retry);
    expect(mockHydratePanelFromSessionHistory).toHaveBeenCalledWith(expect.objectContaining({
      panelId: "panel-a", sessionId: "popup-session", backendId: "claude", directory: "/workspace",
    }));
    expect(mockMarkSessionRead).not.toHaveBeenCalled();
    await fireEvent.press(retry);
    expect(mockMarkSessionRead).toHaveBeenCalledWith("popup-session", "all", "/workspace", "claude");
  });

  it("shows reconnecting without manual reload and keeps cached rows visible during retries", async () => {
    mockPanelHydrating = true;
    mockHistoryVerified = false;
    mockHistoryRetrying = true;
    mockPanelConversationMessages = [];
    const chat = () => <ChatScreen panelId="panel-a" />;
    const screen = await render(chat());
    expect(screen.getByText("再接続中…")).toBeTruthy();
    expect(screen.queryByLabelText("セッションを再読み込み")).toBeNull();
    mockPanelConversationMessages = [{ id: "cached", role: "assistant", content: "saved" }];
    await screen.rerender(chat());
    expect(mockLegendListProps.current?.data).toEqual(mockPanelConversationMessages);
    expect(mockRunnerWsConnectionStatusProps.current?.dataSync.label).toBe("再接続中…");
    expect(screen.queryByLabelText("セッションを再読み込み")).toBeNull();
  });

  it("previews scoped popup history without sending, paging or acknowledging before sync", async () => {
    const previous = AppState.currentState;
    AppState.currentState = "active";
    mockPanelHydrating = true;
    mockPanelConversationMessages = [];
    const chat = () => <ChatScreen panelId="panel-a" />;
    try {
      const screen = await render(chat());
      expect(screen.queryByLabelText("セッションを再読み込み")).toBeNull();
      expect(screen.queryByTestId("legend-list")).toBeNull();

      mockRenderMessageRows = true;
      mockPanelConversationMessages = [{ id: "unscoped", role: "assistant", content: "shared runtime" }];
      await screen.rerender(chat());
      expect(screen.queryByTestId("legend-list")).toBeNull();

      mockHistoryVerified = false;
      mockPanelConversationMessages = [{ id: "preview", role: "assistant", content: "saved" }];
      await screen.rerender(chat());
      const list = screen.getByTestId("legend-list");
      expect(mockLegendListProps.current?.data).toEqual(mockPanelConversationMessages);
      expect(screen.queryByText("セッションを復元中...")).toBeNull();
      expect(mockRunnerWsConnectionStatusProps.current?.dataSync.label).toBe("同期中");
      expect(screen.getByLabelText("セッションを未読にする")).toBeDisabled();
      await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "pending");
      expect(screen.getByTestId("chat-composer-action")).toBeDisabled();
      mockLegendListProps.current?.onTouchStart();
      mockLegendListProps.current?.onStartReached?.();
      expect(mockLoadOlderSessionHistory).not.toHaveBeenCalled();
      expect(mockAcknowledgeAttention).not.toHaveBeenCalled();

      mockPanelHydrating = false;
      mockHistoryVerified = true;
      mockPanelConversationMessages = [...mockPanelConversationMessages, { id: "delta", role: "assistant", content: "latest" }];
      await screen.rerender(chat());
      expect(screen.getByTestId("legend-list")).toBe(list);
      expect(mockLegendListProps.current?.data).toEqual(mockPanelConversationMessages);
      expect(mockRunnerWsConnectionStatusProps.current?.dataSync.status).toBe("ok");
      expect(screen.getByTestId("chat-composer-action")).toBeEnabled();
      expect(screen.getAllByLabelText("セッションを未読にする")[0]).toBeEnabled();
      expect(mockAcknowledgeAttention).toHaveBeenCalledWith("codex", "session-1");
      expect(mockLoadOlderSessionHistory).toHaveBeenCalledTimes(1);
      await screen.rerender(chat());
      expect(mockLoadOlderSessionHistory).toHaveBeenCalledTimes(1);
    } finally {
      AppState.currentState = previous;
    }
  });

  it("keeps a failed preview read-only and discards its deferred paging request even after a successful retry", async () => {
    const previous = AppState.currentState;
    AppState.currentState = "active";
    mockPanelHydrating = true;
    mockHistoryVerified = false;
    const chat = () => <ChatScreen panelId="panel-a" />;
    try {
      const screen = await render(chat());
      await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "pending");
      mockLegendListProps.current?.onTouchStart();
      mockLegendListProps.current?.onStartReached();
      mockPanelHydrating = false;
      await screen.rerender(chat());
      expect(mockRunnerWsConnectionStatusProps.current?.dataSync.status).toBe("error");
      expect(screen.getByTestId("chat-composer-action")).toBeDisabled();
      expect(mockAcknowledgeAttention).not.toHaveBeenCalled();
      expect(mockLoadOlderSessionHistory).not.toHaveBeenCalled();

      mockPanelHydrating = true;
      await screen.rerender(chat());
      mockPanelHydrating = false;
      mockHistoryVerified = true;
      await screen.rerender(chat());
      expect(screen.getByTestId("chat-composer-action")).toBeEnabled();
      expect(mockLoadOlderSessionHistory).not.toHaveBeenCalled();
    } finally {
      AppState.currentState = previous;
    }
  });

  it.each(["scroll", "switch", "hide"])("discards a deferred history request after %s", async (action) => {
    mockPanelHydrating = true;
    mockHistoryVerified = false;
    const chat = (visible = true) => <ChatScreen panelId="panel-a" visible={visible} />;
    const screen = await render(chat());
    mockLegendListProps.current?.onTouchStart();
    mockLegendListProps.current?.onStartReached();
    expect(mockLoadOlderSessionHistory).not.toHaveBeenCalled();
    if (action === "scroll") mockLegendListProps.current?.onScroll({ nativeEvent: {
      contentOffset: { y: 200 }, contentSize: { height: 2000 }, layoutMeasurement: { height: 500 },
    } });
    if (action === "switch") mockPanelBackendId = "claude";
    if (action === "hide") await screen.rerender(chat(false));
    mockPanelHydrating = false;
    mockHistoryVerified = true;
    await screen.rerender(chat());
    expect(mockLoadOlderSessionHistory).not.toHaveBeenCalled();
  });

  it("gives a deep link priority over bottom settling in a new or already open popup", async () => {
    jest.useFakeTimers();
    mockPanelConversationMessages = Array.from({ length: 500 }, (_, index) => ({
      id: `message-${index}`, role: "assistant", content: `message ${index}`,
    }));
    mockDeepLinkTarget = { requestId: 41, sessionId: mockPanelSessionId, messageId: "message-2" };
    const chat = () => <ChatScreen mode="mini_board_popup" panelId="panel-a" />;
    const screen = await render(chat());
    try {
      expect(mockLegendListProps.current?.initialScrollIndex).toBe(2);
      await act(async () => { jest.advanceTimersByTime(50); });
      expect(mockScrollToIndex).toHaveBeenCalledWith({ index: 2, animated: false });
      expect(mockClearDeepLinkTarget).toHaveBeenCalledWith(41);

      mockDeepLinkTarget = null;
      await screen.rerender(chat());
      await act(async () => {
        mockLegendListProps.current?.onLoad?.({ elapsedTimeInMs: 550 });
        mockLegendListProps.current?.onContentSizeChange(400, 50000);
        jest.advanceTimersByTime(500);
      });
      expect(mockScrollToEnd).not.toHaveBeenCalled();

      mockDeepLinkTarget = { requestId: 42, sessionId: mockPanelSessionId, messageId: "message-37" };
      await screen.rerender(chat());
      await act(async () => { jest.advanceTimersByTime(50); });
      expect(mockScrollToIndex).toHaveBeenLastCalledWith({ index: 37, animated: false });
      expect(mockClearDeepLinkTarget).toHaveBeenCalledWith(42);
      expect(mockScrollToEnd).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it("anchors a long popup when the list finishes its first layout late", async () => {
    jest.useFakeTimers();
    mockPanelConversationMessages = Array.from({ length: 195 }, (_, index) => ({
      id: `message-${index}`, role: "assistant", content: `message ${index}`,
    }));
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    try {
      const list = mockLegendListProps.current!;
      await act(async () => {
        list.onContentSizeChange(400, 24000);
        jest.advanceTimersByTime(500);
      });
      mockScrollToEnd.mockClear();
      await act(async () => {
        list.onLoad?.({ elapsedTimeInMs: 500 });
        jest.advanceTimersByTime(20);
      });
      expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
      expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: false });
      list.onTouchStart();
      await act(async () => {
        list.onContentSizeChange(400, 21500);
        jest.advanceTimersByTime(20);
      });
      expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it("starts bottom settling when a delayed popup skeleton reveals the list", async () => {
    jest.useFakeTimers();
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" showPopupMessagesSkeleton />);
    try {
      await act(async () => { jest.advanceTimersByTime(3000); });
      expect(screen.queryByTestId("legend-list")).toBeNull();
      mockScrollToEnd.mockClear();
      await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
      await act(async () => {
        mockLegendListProps.current?.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 600 } } });
      });
      await act(async () => { jest.advanceTimersByTime(500); });
      expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it.each(["macos", "ios"])("keeps the actual list mounted through %s layout changes and resets it for a new session", async (os) => {
    jest.useFakeTimers();
    const previousFabric = (global as any).nativeFabricUIManager;
    (global as any).nativeFabricUIManager = {};
    mockUseActualLegendList = true;
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
    const viewMeasure = jest.spyOn(View.prototype, "measure").mockImplementation((callback) => callback(0, 0, 400, 100, 0, 0));
    const scrollMeasure = jest.spyOn(ScrollView.prototype as unknown as View, "measure").mockImplementation(function (this: View, callback) {
      callback(0, 0, 400, this.props.testID === "actual-legend-list" ? 600 : 100, 0, 0);
    });
    const originalMount = ScrollView.prototype.componentDidMount;
    let listMounts = 0;
    // Model different native measurements on successive mounts. A width change
    // must not recreate the view that produced the measurement.
    ScrollView.prototype.componentDidMount = function () {
      originalMount?.call(this);
      if (this.props.testID === "actual-legend-list") {
        listMounts++;
        this.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: listMounts % 2 ? 400 : 415, height: 600 } } } as LayoutChangeEvent);
      }
    };
    mockPanelConversationMessages = Array.from({ length: 40 }, (_, index) => ({
      id: `message-${index}`, role: index % 2 ? "user" : "assistant", content: `message ${index}`,
    }));
    let screen: Awaited<ReturnType<typeof render>> | undefined;
    try {
      screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
      const list = mockActualLegendListRef!.current!;
      expect(listMounts).toBe(1);
      expect(mockLegendListProps.current?.initialScrollIndex).toBe(39);
      await act(async () => { jest.advanceTimersByTime(20); });
      const lastRow = screen.getByTestId("chat-message-message-39");
      await fireEvent(lastRow, "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 1600 } },
      });
      mockLegendListProps.current?.onContentSizeChange(400, list.getState().contentLength);
      await act(async () => { jest.advanceTimersByTime(500); });
      await fireEvent(lastRow, "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 100 } },
      });
      mockLegendListProps.current?.onContentSizeChange(400, list.getState().contentLength);
      await act(async () => { jest.advanceTimersByTime(20); });
      expect(list.getState().scroll).toBeLessThan(list.getState().contentLength);
      expect(list.getState().sizeAtIndex(38)).toBe(100);
      await fireEvent(screen.getByTestId("actual-legend-list"), "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 350, height: 600 } },
      });
      await fireEvent(screen.getByTestId("chat-message-message-38"), "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 350, height: 180 } },
      });
      expect(mockActualLegendListRef!.current).toBe(list);
      expect(listMounts).toBe(1);
      expect(list.getState().sizeAtIndex(38)).toBe(180);
      expect(list.getState().positionAtIndex(39) - list.getState().positionAtIndex(38)).toBe(180);
      await act(async () => { jest.advanceTimersByTime(400); });
      await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));
      const scrollToEnd = jest.spyOn(list, "scrollToEnd");
      mockPanelTitle = "Restored title";
      await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
      await fireEvent(screen.getByTestId("actual-legend-list"), "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 600 } },
      });
      await act(async () => {
        mockLegendListProps.current?.onContentSizeChange?.(320, 6000);
        jest.advanceTimersByTime(500);
      });
      expect(mockActualLegendListRef!.current).toBe(list);
      expect(scrollToEnd).not.toHaveBeenCalled();
      scrollToEnd.mockRestore();
      mockPanelSessionId = "session-2";
      mockPanelConversationMessages = [{ id: "new-message", role: "user", content: "new session" }];
      await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
      expect(listMounts).toBe(2);
      expect(mockActualLegendListRef!.current).not.toBe(list);
      expect(mockActualLegendListRef!.current!.getState().data).toEqual(mockPanelConversationMessages);
    } finally {
      await screen?.unmount();
      mockUseActualLegendList = false;
      ScrollView.prototype.componentDidMount = originalMount;
      viewMeasure.mockRestore();
      scrollMeasure.mockRestore();
      (global as any).nativeFabricUIManager = previousFabric;
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it("updates popup image sources when the Runner becomes available and Access credentials rotate", async () => {
    mockUseActualLegendList = true;
    mockRunnerUrl = "";
    mockRunnerClientStateScopeId = JSON.stringify(["runner-a", "runner-token"]);
    mockPanelConversationMessages[0].content = "![screen](/private/tmp/sensitive.jpg)";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent(screen.getByTestId("actual-legend-list"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 350, height: 600 } },
    });
    expect(mockImageResolver!("/private/tmp/sensitive.jpg")).toBeNull();
    mockRunnerUrl = "https://runner.test";
    configureCloudflareAccessFetch({ runnerUrl: mockRunnerUrl, cloudflareRunnerUrl: mockRunnerUrl, credentials: { clientId: "access-id", clientSecret: "secret-first" } });
    const events: unknown[] = [];
    const subscription = DeviceEventEmitter.addListener("BittyRunnerImageDiagnostic", (payload) => events.push(payload));
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const first = mockImageResolver!;
    expect(first("/private/tmp/sensitive.jpg").headers["CF-Access-Client-Secret"]).toBe("secret-first");
    configureCloudflareAccessFetch({ runnerUrl: mockRunnerUrl, cloudflareRunnerUrl: mockRunnerUrl, credentials: { clientId: "access-id", clientSecret: "secret-second" } });
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(mockImageResolver).not.toBe(first);
    expect(mockImageResolver!("/private/tmp/sensitive.jpg").headers["CF-Access-Client-Secret"]).toBe("secret-second");
    expect(events).toHaveLength(2);
    expect(events[1]).toEqual({ transportStage: "image-source", pathKind: "runner-image", origin: "https://runner.test",
      resolved: true, authorizationPresent: true, accessIdPresent: true, accessSecretPresent: true });
    expect(JSON.stringify([events, mockLegendListProps.current?.extraData])).not.toMatch(/sensitive|secret-first|secret-second|runner-token|access-id/);
    subscription.remove();
    await screen.unmount();
  });

  it("gives the input row the full popup width while keeping the header inset", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByTestId("chat-header")).toHaveStyle({ marginHorizontal: 12 });
    expect(screen.getByLabelText("スラッシュコマンドを開く")).toHaveStyle({ width: 36, height: 44 });
    expect(screen.getByTestId("chat-composer-action")).toHaveTextContent("mic-outline");
    expect(screen.queryByTestId("chat-composer-action-background")).toBeNull();
    expect(StyleSheet.flatten(screen.getByTestId("chat-composer-action").props.style).marginHorizontal ?? 0).toBe(0);
    const input = screen.getByTestId("chat-composer-input-wrapper");
    for (let node: typeof input | null = input; node; node = node.parent) {
      const style = StyleSheet.flatten(node.props.style);
      expect(style?.marginHorizontal ?? 0).toBe(0);
      expect(style?.paddingHorizontal ?? 0).toBe(0);
    }
    await screen.unmount();
  });

  it.each(["caret-forward", "stop"])("insets the %s background without shrinking its tap target", async (icon) => {
    mockPanelResponding = icon === "stop";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "あ");
    const action = screen.getByTestId("chat-composer-action");
    expect(action).toHaveTextContent(icon);
    expect(action).toHaveStyle({ width: 42, height: 42, marginHorizontal: 4 });
    expect(StyleSheet.flatten(action.props.style).backgroundColor).toBeUndefined();
    expect(screen.getByTestId("chat-composer-action-background")).toHaveStyle({ width: 38, height: 38 });
    await screen.unmount();
  });

  it("replaces the whole composer with the recording panel at the same position", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "既存の入力");
    expect(StyleSheet.flatten(screen.getByTestId("chat-keyboard-avoiding").props.style).overflow).toBe("hidden");

    mockStreamingSttPhase = "recording";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(StyleSheet.flatten(screen.getByTestId("chat-keyboard-avoiding").props.style).overflow).toBe("visible");

    expect(screen.queryByTestId("chat-composer-input")).toBeNull();
    expect(screen.queryByLabelText("スラッシュコマンドを開く")).toBeNull();
    expect(screen.queryByTestId("chat-composer-action")).toBeNull();
    expect(screen.getByTestId("streaming-stt-footer").props).toMatchObject({
      transcript: "既存の入力",
      phase: "recording",
    });
    await act(async () => {
      screen.getByTestId("streaming-stt-footer").props.onEditCorrection();
      screen.getByTestId("streaming-stt-footer").props.onChangeCorrectionText("修正した文章");
      screen.getByTestId("streaming-stt-footer").props.onDiscardCorrection();
    });
    expect(mockBeginCorrectionEdit).toHaveBeenCalledTimes(1);
    expect(mockSetCorrectionText).toHaveBeenCalledWith("修正した文章");
    expect(mockDiscardCorrection).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("streaming-stt-transition").props).toMatchObject({
      entering: { type: "fade-in", duration: 220 },
      exiting: { type: "fade-out", duration: 220 },
    });
    await act(async () => {
      screen.getByTestId("streaming-stt-footer").props.onStop();
    });
    expect(mockStopStreamingStt).toHaveBeenCalledTimes(1);

    mockStreamingSttPhase = "idle";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(StyleSheet.flatten(screen.getByTestId("chat-keyboard-avoiding").props.style).overflow).toBe("visible");
    expect(screen.getByTestId("chat-composer-input")).toBeTruthy();
    expect(screen.queryByTestId("streaming-stt-footer")).toBeNull();
    await waitFor(() => {
      expect(StyleSheet.flatten(screen.getByTestId("chat-keyboard-avoiding").props.style).overflow).toBe("hidden");
    });
    await screen.unmount();
  });

  it("keeps the recording footer editable after focus stops STT and submits the edited text", async () => {
    mockStreamingSttPhase = "recording";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await act(async () => { screen.getByTestId("streaming-stt-footer").props.onFocus(); });
    expect(mockStopStreamingStt).toHaveBeenCalledTimes(1);
    mockStreamingSttPhase = "idle";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByTestId("streaming-stt-footer")).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
    expect(StyleSheet.flatten(screen.getByTestId("chat-keyboard-avoiding").props.style).overflow).toBe("visible");
    await act(async () => { screen.getByTestId("streaming-stt-footer").props.onChangeText("edited transcript"); });
    mockSendReplyTranscriptForPanel.mockImplementationOnce(async (_panel, _text, options) => { options?.onAccepted?.(); });
    await act(async () => {
      await screen.getByTestId("streaming-stt-footer").props.onSubmit("edited transcript", () => true);
    });
    expect(mockSendManualTranscript).toHaveBeenCalledWith("edited transcript", expect.any(Function), false);
    expect(screen.queryByTestId("streaming-stt-footer")).toBeNull();
    expect(mockStartStreamingStt).not.toHaveBeenCalled();
  });

  it("delegates manual submission and correction ownership to the shared voice lifecycle", async () => {
    mockStreamingSttPhase = "recording";
    mockCancelCorrection.mockReturnValue(false);
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await act(async () => {
      await screen.getByTestId("streaming-stt-footer").props.onSubmit("old transcript", () => true);
    });
    expect(mockSendManualTranscript).toHaveBeenCalledWith("old transcript", expect.any(Function), false);
    expect(mockCancelCorrection).not.toHaveBeenCalled();
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
  });

  it("logs the STT send gate and forwards transcript-free lifecycle diagnostics", async () => {
    mockRunnerUrl = "";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await act(async () => {
      mockStreamingSttOptions.current?.onDiagnostic("stt_done_received", { finalChars: 8 });
      await expect(mockStreamingSttOptions.current?.sendTranscript("private words", jest.fn()))
        .rejects.toThrow("streaming_stt_transcript_not_accepted");
    });
    expect(mockLogSessionDiag).toHaveBeenCalledWith("stt_done_received", {
      panelId: "panel-a", finalChars: 8,
    }, { throttleMs: 0 });
    expect(mockLogSessionDiag).toHaveBeenCalledWith("stt_send_blocked", {
      panelId: "panel-a", reason: "runner_endpoint_missing", chars: 13,
    }, { throttleMs: 0 });
    expect(mockLogSessionDiag).toHaveBeenCalledWith("stt_send_returned_without_acceptance", {
      panelId: "panel-a", chars: 13,
    }, { throttleMs: 0 });
    expect(JSON.stringify(mockLogSessionDiag.mock.calls)).not.toContain("private words");
    await screen.unmount();
  });

  it("forwards RMS samples without rendering ChatScreen or its connection status", async () => {
    mockStreamingSttPhase = "recording";
    const onRender = jest.fn();
    const screen = await render(
      <React.Profiler id="chat-screen" onRender={onRender}>
        <ChatScreen mode="mini_board_popup" panelId="panel-a" />
      </React.Profiler>
    );
    const commits = onRender.mock.calls.length;
    const statusRenders = mockRunnerStatusRenderCount;

    await act(async () => {
      mockStreamingSttOptions.current?.onSample(0.6);
    });

    expect(mockPushStreamingSample).toHaveBeenCalledWith(0.6);
    expect(onRender).toHaveBeenCalledTimes(commits);
    expect(mockRunnerStatusRenderCount).toBe(statusRenders);
    await screen.unmount();
  });

  it("shows the scheduled clock beside the note only for the matching Codex popup", async () => {
    mockScheduledThreadIds = new Set(["session-1"]);
    mockSessionNotesById = { [JSON.stringify(["codex", "session-1"])]: "Saved reminder" };
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByLabelText("スケジュール実行予定あり")).toBeTruthy();
    expect(screen.getByLabelText("保存済みのメモを編集")).toBeTruthy();
    expect(screen.getByText("time-outline")).toBeTruthy();
    mockScheduledThreadIds = new Set(["other-session"]);
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByLabelText("スケジュール実行予定あり")).toBeNull();
    mockScheduledThreadIds = new Set(["session-1"]);
    mockPanelBackendId = "claude";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByLabelText("スケジュール実行予定あり")).toBeNull();
    await screen.unmount();
  });

  it("acknowledges attention only when the correct chat becomes visible and ready", async () => {
    const previous = AppState.currentState;
    const originalAcknowledge = mockAcknowledgeAttention;
    const listeners = new Set<(state: typeof previous) => void>();
    const addEventListener = AppState.addEventListener;
    AppState.addEventListener = (event, listener) => {
      if (event === "change") listeners.add(listener);
      return { remove: () => { listeners.delete(listener); } };
    };
    const changeAppState = (state: typeof previous) => act(async () => {
      AppState.currentState = state;
      listeners.forEach((listener) => listener(state));
    });
    AppState.currentState = "active";
    mockAcknowledgeAttention.mockClear();
    mockPanelBackendId = "claude";
    const chat = (visible: boolean, loading: boolean) =>
      <ChatScreen panelId="panel-a" visible={visible} showPopupMessagesSkeleton={loading} />;
    try {
      const screen = await render(chat(false, false));
      await screen.rerender(chat(true, true));
      expect(mockAcknowledgeAttention).not.toHaveBeenCalled();
      await screen.rerender(chat(true, false));
      expect(mockAcknowledgeAttention.mock.calls).toEqual([["claude", "session-1"]]);

      await changeAppState("background");
      // A new board snapshot supplies an acknowledgement bound to the new signal.
      mockAcknowledgeAttention = jest.fn();
      await screen.rerender(chat(true, false));
      await changeAppState("inactive");
      expect(mockAcknowledgeAttention).not.toHaveBeenCalled();
      await changeAppState("active");
      expect(mockAcknowledgeAttention.mock.calls).toEqual([["claude", "session-1"]]);
      await screen.unmount();
      expect(listeners.size).toBe(0);
    } finally {
      AppState.addEventListener = addEventListener;
      mockAcknowledgeAttention = originalAcknowledge;
      AppState.currentState = previous;
    }
  });

  it.each([false, true])("reflects board placement independently of the clock (popup=%s)", async (popup) => {
    const props = popup ? { mode: "mini_board_popup" as const, panelId: "panel-a" } : {};
    mockScheduledThreadIds = new Set(["session-1"]);
    const screen = await render(<ChatScreen {...props} />);
    expect(screen.queryByLabelText("Skiaボードに配置済み")).toBeNull();

    mockSkiaBoardSessionIds = new Set(["session-1"]);
    await screen.rerender(<ChatScreen {...props} />);
    expect(screen.getByLabelText("Skiaボードに配置済み")).toBeTruthy();
    expect(within(screen.getByTestId("chat-header")).getAllByText(/^(time-outline|square-outline)$/)
      .map((icon) => icon.props.children)).toEqual(popup ? ["time-outline", "square-outline"] : ["square-outline"]);

    mockSkiaBoardSessionIds = new Set();
    await screen.rerender(<ChatScreen {...props} />);
    expect(screen.queryByLabelText("Skiaボードに配置済み")).toBeNull();
    expect(Boolean(screen.queryByLabelText("スケジュール実行予定あり"))).toBe(popup);
    await screen.unmount();
  });

  it("uses the displayed popup session for board placement and follows session changes", async () => {
    mockPanelSessionId = "popup-session";
    mockSkiaBoardSessionIds = new Set(["session-1"]);
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByLabelText("Skiaボードに配置済み")).toBeNull();

    mockSkiaBoardSessionIds = new Set(["popup-session"]);
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByLabelText("Skiaボードに配置済み")).toBeTruthy();

    mockPanelSessionId = "other-session";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByLabelText("Skiaボードに配置済み")).toBeNull();
    await screen.unmount();
  });

  it.each(["既読にする", "未読にする", "Skiaボードへ追加"])("opens the shared context menu from the title and runs %s", async (action) => {
    const screen = await render(<ChatScreen />);
    await userEvent.setup().longPress(screen.getByLabelText("チャットタイトルメニューを開く"));
    expect(within(screen.getByTestId("session-context-menu")).getByText("Session")).toBeTruthy();
    expect(screen.queryByTestId("chat-title-menu")).toBeNull();
    await fireEvent.press(screen.getByText(action));
    if (action === "Skiaボードへ追加") {
      expect(mockAddSkiaBoardSession).toHaveBeenCalledWith({
        sessionId: "session-1", backendId: "claude", directory: "/workspace",
      });
    } else {
      expect(action === "既読にする" ? mockMarkSessionReadManually : mockMarkSessionUnread).toHaveBeenCalledWith({
        backendId: "claude", sessionId: "session-1", source: "all", directory: "/workspace",
      });
    }
    expect(screen.queryByTestId("session-context-menu")).toBeNull();
  });

  it("targets the popup session rather than the main session", async () => {
    mockPanelBackendId = "codex";
    mockPanelSessionId = "popup-session";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent(screen.getByLabelText("チャットタイトルメニューを開く"), "longPress");
    await fireEvent.press(screen.getByText("未読にする"));
    expect(mockMarkSessionUnread).toHaveBeenCalledWith({
      backendId: "codex", sessionId: "popup-session", source: "all", directory: "/workspace",
    });
  });

  it("keeps the regular title menu available for drafts without exposing session actions", async () => {
    mockSelectedLlmSessionMaterialized = false;
    const screen = await render(<ChatScreen />);
    await fireEvent(screen.getByLabelText("チャットタイトルメニューを開く"), "longPress");
    expect(screen.queryByTestId("session-context-menu")).toBeNull();
    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));
    expect(screen.getByTestId("chat-title-menu")).toBeTruthy();
  });

  it.each([false, true])("does not expose session actions for an unmaterialized or empty popup (materialized=%s)", async (materialized) => {
    mockPanelSessionMaterialized = materialized;
    if (materialized) mockPanelSessionId = "";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent(screen.getByLabelText("チャットタイトルメニューを開く"), "longPress");
    expect(screen.queryByTestId("session-context-menu")).toBeNull();
  });

  it("adds private notes from the title menu with no header indicator before saving", async () => {
    const screen = await render(<ChatScreen />);
    expect(screen.queryByLabelText("保存済みのメモを編集")).toBeNull();
    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));
    await fireEvent.press(screen.getByLabelText("メモを開く"));
    await fireEvent.changeText(screen.getByLabelText("セッションメモ"), "明日検証する");
    expect(mockSaveSessionNote).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("メモを保存"));
    expect(mockSaveSessionNote).toHaveBeenCalledWith("claude", "session-1", "明日検証する", "", "runner-a");
    expect(mockSendReplyTranscript).not.toHaveBeenCalled();
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("opens the title menu from either header row while keeping note editing separate", async () => {
    mockSessionNotesById = { [JSON.stringify(["claude", "session-1"])]: "Saved reminder" };
    const screen = await render(<ChatScreen />);
    await fireEvent.press(screen.getByLabelText("ディレクトリー名からチャットタイトルメニューを開く"));
    await fireEvent.press(screen.getByLabelText("メモを開く"));
    expect(screen.getByLabelText("セッションメモ").props.value).toBe("Saved reminder");
    await fireEvent.press(screen.getByLabelText("メモ編集をキャンセル"));
    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));
    expect(screen.getByLabelText("メモを開く")).toBeTruthy();
    expect(screen.queryByLabelText("セッションメモ")).toBeNull();
    expect(mockSaveSessionNote).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("opens saved notes directly from a compact icon and supports clearing", async () => {
    mockSessionNotesById = { [JSON.stringify(["claude", "session-1"])]: "Saved reminder" };
    const screen = await render(<ChatScreen />);
    await fireEvent.press(screen.getByLabelText("保存済みのメモを編集"));
    expect(screen.getByLabelText("セッションメモ").props.value).toBe("Saved reminder");
    await fireEvent.changeText(screen.getByLabelText("セッションメモ"), "");
    await fireEvent.press(screen.getByLabelText("メモを保存"));
    expect(mockSaveSessionNote).toHaveBeenCalledWith("claude", "session-1", "", "Saved reminder", "runner-a");
    mockSessionNotesById = {};
    await screen.rerender(<ChatScreen />);
    expect(screen.queryByLabelText("保存済みのメモを編集")).toBeNull();
    await screen.unmount();
  });

  it("keeps a failed note edit open and closes it when Runner or panel backend changes", async () => {
    mockSessionNotesById = { [JSON.stringify(["codex", "session-1"])]: "Saved reminder" };
    mockSaveSessionNote.mockRejectedValue(new Error("Cannot save"));
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByLabelText("保存済みのメモを編集"));
    await fireEvent.changeText(screen.getByLabelText("セッションメモ"), "Keep draft");
    await fireEvent.press(screen.getByLabelText("メモを保存"));
    expect(screen.getByText("Cannot save")).toBeTruthy();
    expect(screen.getByLabelText("セッションメモ").props.value).toBe("Keep draft");
    mockPanelBackendId = "claude";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByLabelText("セッションメモ")).toBeNull();
    expect(screen.queryByLabelText("保存済みのメモを編集")).toBeNull();
    mockPanelBackendId = "codex";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByLabelText("保存済みのメモを編集"));
    mockRunnerClientStateScopeId = "runner-b";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByLabelText("セッションメモ")).toBeNull();
    await screen.unmount();
  });

  it("does not let a pending save dismiss the editor for a different session", async () => {
    let finishSave!: () => void;
    mockSaveSessionNote.mockImplementationOnce(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));
    await fireEvent.press(screen.getByLabelText("メモを開く"));
    await fireEvent.changeText(screen.getByLabelText("セッションメモ"), "Old panel note");
    await fireEvent.press(screen.getByLabelText("メモを保存"));
    mockPanelSessionId = "session-2";
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));
    await fireEvent.press(screen.getByLabelText("メモを開く"));
    await fireEvent.changeText(screen.getByLabelText("セッションメモ"), "New panel draft");
    await act(async () => { finishSave(); });
    expect(screen.getByLabelText("セッションメモ").props.value).toBe("New panel draft");
    expect(mockSaveSessionNote).toHaveBeenCalledWith("codex", "session-1", "Old panel note", "", "runner-a");
    await fireEvent.press(screen.getByLabelText("メモ編集をキャンセル"));
    expect(mockSaveSessionNote).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it("keeps note creation disabled until the session has a materialized identity", async () => {
    mockPanelSessionMaterialized = false;
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));
    expect(screen.getByText("最初のメッセージ送信後に利用できます")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("メモを開く"));
    expect(screen.queryByLabelText("セッションメモ")).toBeNull();
    expect(mockSaveSessionNote).not.toHaveBeenCalled();
    mockPanelSessionMaterialized = true;
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByLabelText("メモを開く"));
    expect(screen.getByLabelText("セッションメモ")).toBeTruthy();
    await screen.unmount();
  });

  it("passes the current panel ID from a panel runtime view", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    await fireEvent.press(screen.getByLabelText("音声入力を開始"));

    expect(mockStartStreamingStt).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));
    expect(mockCodexScheduleProps.current?.currentThreadId).toBe("session-1");
    await screen.unmount();
  });

  it("uses the selected theme's raised surface throughout popup chat", async () => {
    const screen = await render(
      <VisualThemeProvider themeId="cyberpunk" onSelectTheme={jest.fn()}>
        <ChatScreen mode="mini_board_popup" panelId="panel-a" />
      </VisualThemeProvider>,
    );

    expect(StyleSheet.flatten(screen.getByTestId("chat-screen").props.style)).toMatchObject({
      backgroundColor: VISUAL_THEMES.cyberpunk.colors.surfaceRaised,
    });
    expect(StyleSheet.flatten(screen.getByTestId("chat-header").props.style)).toMatchObject({
      backgroundColor: VISUAL_THEMES.cyberpunk.colors.surfaceRaised,
    });
    expect(StyleSheet.flatten(mockLegendListProps.current?.style)).not.toHaveProperty("backgroundColor");
    await screen.unmount();
  });

  it("copies the current panel session history reference", async () => {
    mockPanelBackendId = "claude";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    expect(mockRunnerWsConnectionStatusProps.current).toMatchObject({
      sessionBackendId: "claude",
      sessionId: "session-1",
      sessionMaterialized: true,
    });
    await act(async () => {
      mockRunnerWsConnectionStatusProps.current?.onCopySessionHistoryReference();
    });

    expect(mockSetStringAsync).toHaveBeenCalledWith("bitty-history read claude session-1");
    await screen.unmount();
  });

  it("does not expose an unmaterialized panel session as a history reference", async () => {
    mockPanelSessionMaterialized = false;
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    expect(mockRunnerWsConnectionStatusProps.current?.sessionMaterialized).toBe(false);
    mockRunnerWsConnectionStatusProps.current?.onCopySessionHistoryReference();
    expect(mockSetStringAsync).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("does not expose an unmaterialized main session as a history reference", async () => {
    mockSelectedLlmSessionMaterialized = false;
    const screen = await render(<ChatScreen mode="mini_board_popup" />);

    expect(mockRunnerWsConnectionStatusProps.current).toMatchObject({
      sessionBackendId: "claude",
      sessionId: "session-1",
      sessionMaterialized: false,
    });
    mockRunnerWsConnectionStatusProps.current?.onCopySessionHistoryReference();
    expect(mockSetStringAsync).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("keeps the no-argument behavior for a non-panel view", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" />);

    await fireEvent.press(screen.getByLabelText("音声入力を開始"));

    expect(mockStartStreamingStt).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it("keeps macOS Runner segments in one iPhone chat draft without sending on a pause", async () => {
    expect(Platform.OS).toBe("ios");
    AppState.currentState = "active";
    mockUseActualStreamingStt = true;
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    try {
      await fireEvent.press(screen.getByTestId("chat-composer-action"));
      await waitFor(() => expect(mockSttSessions).toHaveLength(1));
      const first = mockSttSessions[0];
      await act(async () => {
        first.callbacks.onMessage('{"type":"ready"}');
        first.callbacks.onMessage('{"type":"transcript","text":"前の文章","isFinal":false}');
        first.callbacks.onMessage('{"type":"transcript","text":"前の文章","isFinal":true}');
        first.callbacks.onMessage('{"type":"done","reason":"recognition_segment_end","hasSpeech":true}');
        await Promise.resolve();
      });
      expect(screen.getByTestId("streaming-stt-footer").props.transcript).toBe("前の文章");
      expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
      await waitFor(() => expect(mockSttSessions).toHaveLength(2));
      await act(async () => {
        mockSttSessions[1].callbacks.onMessage('{"type":"ready"}');
        mockSttSessions[1].callbacks.onMessage('{"type":"transcript","text":"続き","isFinal":false}');
      });
      expect(screen.getByTestId("streaming-stt-footer").props.transcript).toBe("前の文章 続き");
      expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
      mockUseActualStreamingStt = false;
    }
  });

  it("pins a blocking question above the composer while ordinary chat sending is blocked", async () => {
    const respond = jest.fn(async () => {});
    mockChatInput = { connected: true, error: undefined, replyRequest: undefined, retry: jest.fn(), respond, requests: [{ requestId: "input", runId: "run-1", subscriptionId: "sub-1",
      threadId: "session-1", startedAtMs: 1, questions: [{ id: "q1", header: "Choice", question: "Which?", isOther: false,
        isSecret: false, options: [{ label: "A", description: "First" }] }] }] };
    mockRenderMessageRows = true; mockPanelResponding = true;
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(within(screen.getByTestId("chat-composer")).getByText("回答待ち・作業停止中")).toBeTruthy();
    expect(screen.queryByText("次へ")).toBeNull();
    await fireEvent.press(screen.getByText("A"));
    expect(respond).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Which?")).toBeNull();
    expect(screen.getByRole("radio", { checked: true })).toHaveTextContent(/First/);
    expect(screen.getByText("回答を送信")).toBeEnabled();
    await fireEvent.press(screen.getByText("自由に入力"));
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    expect(screen.getByText("回答を送信")).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText("Which?"), "free-form answer");
    await fireEvent.press(screen.getByText("回答を送信"));
    expect(respond).toHaveBeenCalledWith(mockChatInput.requests[0], { answers: { q1: { answers: ["free-form answer"] } } });
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("");
    await screen.unmount();
  });

  const replyRequest = { requestId: "reply", runId: "run-1", subscriptionId: "sub-1", threadId: "session-1", startedAtMs: 1, itemId: "question" };

  it("switches the same action slot from stop to send and back on the running turn", async () => {
    const respond = jest.fn(async () => {});
    mockPanelResponding = true;
    const request = { ...replyRequest, itemId: "" };
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest: request };
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");
    expect(screen.getByLabelText("応答を停止")).toBeEnabled();
    await fireEvent.changeText(input, "   ");
    expect(screen.queryByLabelText("追加の指示を送信")).toBeNull();
    await fireEvent.changeText(input, "  追加の内容  ");
    expect(screen.queryByLabelText("応答を停止")).toBeNull();
    expect(screen.getByTestId("chat-composer-action")).toHaveTextContent(/arrow-up/);
    expect(screen.getByTestId("chat-composer-action")).toHaveTextContent(/ellipsis-horizontal/);
    await fireEvent.press(screen.getByLabelText("追加の指示を送信"));
    expect(respond).toHaveBeenCalledWith(request, { text: "追加の内容" });
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("");
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    expect(screen.getByLabelText("応答を停止")).toBeEnabled();
    expect(mockCancelReplyRequestForPanel).not.toHaveBeenCalled();
    mockChatInput.connected = false;
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.changeText(input, "offline");
    expect(screen.queryByLabelText("追加の指示を送信")).toBeNull();
    await fireEvent.press(screen.getByLabelText("応答を停止"));
    expect(mockCancelReplyRequestForPanel).toHaveBeenCalledWith("panel-a", "session-1");
    await screen.unmount();
  });

  it.each(["stop", "cancel", "next run"])("opens the iOS stop menu without sending the draft (%s)", async (choice) => {
    const sheet = jest.spyOn(ActionSheetIOS, "showActionSheetWithOptions").mockImplementation(() => {});
    try {
      mockPanelResponding = true;
      const respond = jest.fn();
      mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest };
      const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
      const input = screen.getByTestId("chat-composer-input");
      await fireEvent.changeText(input, "draft");
      await fireEvent(screen.getByLabelText("回答を送信"), "longPress");
      const [options, select] = sheet.mock.calls[0];
      expect(options.options).toEqual(["応答を停止", "キャンセル"]);
      expect(mockCancelReplyRequestForPanel).not.toHaveBeenCalled();
      if (choice === "next run") {
        mockChatInput.replyRequest = { ...replyRequest, runId: "run-2", requestId: "other" };
        await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
      }
      select(choice === "cancel" ? 1 : 0);
      expect(mockCancelReplyRequestForPanel).toHaveBeenCalledTimes(choice === "stop" ? 1 : 0);
      expect(respond).not.toHaveBeenCalled();
      expect(input.props.value).toBe("draft");
      await screen.unmount();
    } finally {
      sheet.mockRestore();
    }
  });

  it("offers stop as an accessibility action with confirmation on macOS", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    try {
      mockPanelResponding = true;
      mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond: jest.fn(), requests: [], replyRequest };
      const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
      await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "draft");
      await fireEvent(screen.getByLabelText("回答を送信"), "accessibilityAction", { nativeEvent: { actionName: "stop" } });
      expect(mockCancelReplyRequestForPanel).not.toHaveBeenCalled();
      alert.mock.calls[0][2]?.find((entry) => entry.style === "destructive")?.onPress?.();
      expect(mockCancelReplyRequestForPanel).toHaveBeenCalledWith("panel-a", "session-1");
      await screen.unmount();
    } finally {
      alert.mockRestore();
    }
  });

  it("collapses, retries and explicitly submits all blocking answers under their original ids", async () => {
    const respond = jest.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const request = { ...replyRequest, questions: [
      { id: "a", header: "", question: "First?", isSecret: false, isOther: true, options: [{ label: "A", description: "Alpha" }] },
      { id: "b", header: "", question: "Second?", isSecret: true, isOther: true, options: null },
      { id: "c", header: "", question: "Third?", isSecret: false, isOther: false, options: [{ label: "C", description: "" }] },
    ] };
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [request], replyRequest: undefined };
    mockPanelResponding = true;
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByText("A"));
    expect(screen.getByText("1/3 回答済み")).toBeTruthy();
    expect(screen.getByLabelText("Second?").props.secureTextEntry).toBe(true);
    await fireEvent.changeText(screen.getByLabelText("Second?"), "secret");
    await fireEvent.press(screen.getByText("回答待ち・作業停止中"));
    expect(screen.getByText("2/3 回答済み")).toBeTruthy();
    expect(screen.queryByLabelText("Second?")).toBeNull();
    await fireEvent.press(screen.getByText("回答待ち・作業停止中"));
    expect(screen.getByRole("radio", { checked: true })).toHaveTextContent(/Alpha/);
    await fireEvent.press(screen.getByText("自由に入力"));
    expect(screen.getByText("2/3 回答済み")).toBeTruthy();
    await fireEvent(screen.getByLabelText("First?"), "focus");
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    expect(screen.getByText("1/3 回答済み")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("First?"), "A");
    expect(screen.getByLabelText("First?").props.value).toBe("A");
    await fireEvent.changeText(screen.getByLabelText("First?"), "Apple");
    expect(screen.getByLabelText("Second?").props.value).toBe("secret");
    expect(screen.getByText("回答を送信")).toBeDisabled();
    await fireEvent.press(screen.getByText("C"));
    expect(respond).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("回答を送信"));
    expect(screen.getByText("offline")).toBeTruthy();
    await fireEvent.press(screen.getByText("回答を送信"));
    expect(respond).toHaveBeenCalledTimes(2);
    expect(respond).toHaveBeenLastCalledWith(request, { answers: {
      a: { answers: ["Apple"] }, b: { answers: ["secret"] }, c: { answers: ["C"] },
    } });
    expect(screen.queryByLabelText("回答せずすべて閉じる")).toBeNull();
    await fireEvent.press(screen.getByText("すべて見送る"));
    expect(respond).toHaveBeenLastCalledWith(request, { answers: {} });
    await screen.unmount();
  });

  it("keeps both decisions visible and sends only the choices explicitly confirmed together", async () => {
    const respond = jest.fn();
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest };
    mockPanelResponding = mockRenderMessageRows = true;
    mockPanelConversationMessages = [{ id: "question", itemId: "question", role: "assistant", content: "Which?",
      questions: [{ title: "配信を更新？\n終了後に再起動", options: ["再起動を予約", "見送る"] },
        { title: "iPhone を更新？", options: ["ビルドを予約", "見送る"] }] }];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByText("配信を更新？")).toBeTruthy();
    expect(screen.getByText("終了後に再起動")).toBeTruthy();
    expect(screen.getByText("iPhone を更新？")).toBeTruthy();
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    await fireEvent.press(screen.getByText("再起動を予約"));
    expect(screen.getByText("回答を送信")).toBeDisabled();
    await fireEvent.press(screen.getByLabelText("iPhone を更新？: 見送る"));
    expect(screen.getAllByRole("radio", { checked: true })).toHaveLength(2);
    expect(respond).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("回答を送信"));
    expect(respond).toHaveBeenCalledWith(replyRequest, { text: "配信を更新？\n終了後に再起動: 再起動を予約\niPhone を更新？: 見送る" });
    await screen.unmount();
  });

  it("skips an optional question locally across turn completion and reopening, without skipping another chat or question", async () => {
    const respond = jest.fn();
    const question: ConversationMessage = { id: "codex-item-session-1-skip-live", role: "assistant", content: "Which?",
      questions: [{ title: "Which?", options: ["A", "見送る"] }] };
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest: { ...replyRequest, itemId: "skip-live" } };
    mockPanelResponding = mockRenderMessageRows = true;
    mockPanelConversationMessages = [question];
    const chat = <ChatScreen mode="mini_board_popup" panelId="panel-a" />;
    const screen = await render(chat);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "draft");
    await fireEvent.press(screen.getByLabelText("Which?: A"));
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    try {
      expect(screen.queryByText("回答せず閉じる")).toBeNull();
      await fireEvent.press(screen.getByLabelText("回答せず閉じる"));
      expect(alert.mock.calls[0][0]).toBe("回答せずに閉じますか？");
      const cancel = alert.mock.calls[0][2]?.find((button) => button.style === "cancel");
      expect(cancel?.text).toBe("キャンセル");
      cancel?.onPress?.();
      expect(screen.getByLabelText("Which?: A")).toBeChecked();
      await fireEvent.press(screen.getByText("作業中・回答は任意"));
      expect(screen.queryByLabelText("Which?: A")).toBeNull();
      await fireEvent.press(screen.getByLabelText("回答せず閉じる"));
      expect(alert).toHaveBeenCalledTimes(2);
      await act(async () => { alert.mock.calls[1][2]?.find((button) => button.text === "閉じる")?.onPress?.(); });
    } finally {
      alert.mockRestore();
    }
    expect(screen.queryByTestId("chat-question-panel")).toBeNull();
    expect(screen.getByText("A ・ 見送る")).toBeTruthy();
    expect(screen.getByLabelText("追加の指示を送信")).toBeEnabled();
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("draft");
    expect(respond).not.toHaveBeenCalled();
    expect(mockCancelReplyRequestForPanel).not.toHaveBeenCalled();
    await screen.unmount();

    mockPanelResponding = false;
    mockChatInput.replyRequest = undefined;
    mockPanelConversationMessages = [{ ...question, id: "restored", itemId: "skip-live" }];
    const restored = await render(chat);
    expect(restored.queryByTestId("chat-question-panel")).toBeNull();
    mockPanelSessionId = "other-session";
    await restored.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(restored.getByLabelText("Which?: A")).toBeEnabled();
    mockPanelSessionId = "session-1";
    mockPanelConversationMessages = [question, { ...question, id: "next-question", itemId: "next-question" }];
    await restored.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(restored.getByLabelText("Which?: A")).toBeEnabled();
    await restored.unmount();
  });

  it("skips all follow-up questions without sending an answer or touching attachments", async () => {
    const prepare = jest.fn();
    mockMediaDraft = { images: [{ uploadId: "i", mimeType: "image/png" }], managed: true, unknown: true, prepare } as unknown as typeof mockMediaDraft;
    mockPanelConversationMessages = [{ id: "skip-followup", role: "assistant", content: "First?",
      questions: [{ title: "First?" }, { title: "Second?" }] }];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    try {
      const close = screen.getByLabelText("回答せずすべて閉じる");
      await fireEvent.press(close);
      expect(alert.mock.calls[0][0]).toBe("回答せずにすべて閉じますか？");
      alert.mock.calls[0][2]?.find((button) => button.style === "cancel")?.onPress?.();
      await fireEvent.changeText(screen.getByLabelText("First?"), "partial answer");
      await fireEvent.press(close);
      alert.mock.calls[1][2]?.find((button) => button.style === "cancel")?.onPress?.();
      expect(screen.getByLabelText("First?").props.value).toBe("partial answer");
      await fireEvent.press(close);
      await act(async () => { alert.mock.calls[2][2]?.find((button) => button.text === "閉じる")?.onPress?.(); });
    } finally {
      alert.mockRestore();
    }
    expect(screen.queryByTestId("chat-question-panel")).toBeNull();
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("sends the selected answers separately from the draft even when the turn ends before a retry", async () => {
    const respond = jest.fn().mockRejectedValueOnce(new Error("offline"));
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest };
    mockPanelResponding = true;
    mockPanelConversationMessages = [{ id: "question", itemId: "question", role: "assistant", content: "Which?",
      questions: [{ title: "Which?", options: ["A", "B"] }, { title: "Anything else?" }] }];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const composer = within(screen.getByTestId("chat-composer"));
    expect(composer.getByText("作業中・回答は任意")).toBeTruthy();
    await fireEvent.changeText(composer.getByTestId("chat-composer-input"), "other draft");
    await fireEvent.press(composer.getByText("B"));
    await fireEvent.changeText(composer.getByLabelText("Anything else?"), "No");
    await fireEvent.press(composer.getByText("自由に入力"));
    await fireEvent(composer.getByLabelText("Which?"), "focus");
    await fireEvent.changeText(composer.getByLabelText("Which?"), "Other");
    await fireEvent.press(composer.getByText("B"));
    expect(composer.getByLabelText("Which?").props.value).toBe("");
    await fireEvent.press(composer.getByLabelText("Which?"));
    expect(composer.getByText("回答を送信")).toBeDisabled();
    await fireEvent.press(composer.getByText("B"));
    expect(respond).not.toHaveBeenCalled();
    await fireEvent.press(composer.getByText("回答を送信"));
    expect(respond).toHaveBeenCalledWith(replyRequest, { text: "Which?: B\nAnything else?: No" });
    expect(composer.getByTestId("chat-composer-input").props.value).toBe("other draft");
    mockChatInput.replyRequest = undefined;
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    mockPanelResponding = false;
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(composer.getByText("2/2 回答済み")).toBeTruthy();
    expect(composer.getByText("新しいメッセージとして送信")).toBeTruthy();
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    await fireEvent.press(composer.getByText("回答を送信"));
    expect(composer.getByTestId("chat-composer-input").props.value).toBe("other draft");
    expect(respond).toHaveBeenCalledTimes(1);
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledTimes(1);
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith("panel-a", "Which?: B\nAnything else?: No", { source: "question" });
    await screen.unmount();
  });

  it("does not clear an identical draft when answering from the pinned panel", async () => {
    const respond = jest.fn(async () => {});
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest };
    mockPanelResponding = true;
    mockPanelConversationMessages = [{ id: "question", itemId: "question", role: "assistant", content: "Which?",
      questions: [{ title: "Which?", options: ["A", "B"] }] }];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");
    await fireEvent.changeText(input, "Which?: A");
    await fireEvent.press(screen.getByText("A"));
    await fireEvent.press(screen.getByText("回答を送信"));
    expect(respond).toHaveBeenCalledWith(replyRequest, { text: "Which?: A" });
    expect(input.props.value).toBe("Which?: A");
    await screen.unmount();
  });

  it("does not send an attached draft as a text-only answer", async () => {
    const respond = jest.fn();
    mockPanelResponding = true;
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest };
    mockMediaDraft = { images: [{ uploadId: "i", mimeType: "image/png" }], managed: true } as unknown as typeof mockMediaDraft;
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByText("実行中はテキストのみ送信できます")).toBeTruthy();
    expect(screen.queryByLabelText("回答を送信")).toBeNull();
    expect(screen.getByLabelText("応答を停止")).toBeEnabled();
    expect(respond).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("protects a changed draft while an active answer is being submitted", async () => {
    let accept!: () => void;
    const respond = jest.fn(() => new Promise<void>((resolve) => { accept = resolve; }));
    mockPanelResponding = mockRenderMessageRows = true;
    mockPanelConversationMessages = [{ id: "codex-item-session-1-question", role: "assistant", content: "Which?",
      questions: [{ title: "Which?", options: ["A", "B"] }] }];
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest };
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "Which?: A");
    await fireEvent.press(screen.getByLabelText("Which?: B"));
    expect(screen.getByLabelText("質問パネルの回答を送信")).toBeEnabled();
    await fireEvent.press(screen.getByLabelText("回答を送信"));
    expect(screen.queryByLabelText("回答を送信")).toBeNull();
    expect(screen.getByLabelText("応答を停止")).toBeEnabled();
    expect(screen.getByLabelText("質問パネルの回答を送信")).toBeDisabled();
    expect(screen.getByLabelText("回答せず閉じる")).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "next draft");
    mockChatInput.replyRequest = undefined;
    await act(async () => { accept(); });
    expect(screen.queryByLabelText("Which?: A")).toBeNull();
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("next draft");
    await screen.unmount();
  });

  it("sends the edited async answer during a running turn, retaining stop and the draft on failure", async () => {
    const respond = jest.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest };
    mockPanelResponding = mockRenderMessageRows = true;
    mockPanelConversationMessages = [{ id: "question", role: "assistant", content: "Which?", itemId: "question",
      questions: [{ title: "Which?", options: ["A", "B"] }] }];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByText("入力欄の回答を送信")).toBeNull();
    expect(screen.getByText("回答を送信")).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "Which?: A");
    expect(respond).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-composer-action")).toHaveTextContent(/arrow-up/);
    await fireEvent.press(screen.getByLabelText("回答を送信"));
    expect(respond).toHaveBeenCalledWith(replyRequest, { text: "Which?: A" });
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("Which?: A");
    expect(screen.getByLabelText("Which?: B")).toBeEnabled();
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "edited answer");
    await fireEvent.press(screen.getByLabelText("回答を送信"));
    expect(respond).toHaveBeenLastCalledWith(replyRequest, { text: "edited answer" });
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("");
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();

    mockChatInput.replyRequest = undefined;
    mockPanelConversationMessages = [...mockPanelConversationMessages, { id: "answer", role: "user", content: "edited answer" }];
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByLabelText("Which?: B")).toBeNull();
    mockPanelConversationMessages = [...mockPanelConversationMessages, { id: "followup", role: "assistant", content: "Done" }];
    mockPanelResponding = false;
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByTestId("chat-message-answer")).toBeTruthy();
    expect(screen.getByTestId("chat-message-followup")).toBeTruthy();
    expect(mockLegendListProps.current?.data).toEqual(mockPanelConversationMessages);
    expect(screen.queryByLabelText("Which?: B")).toBeNull();
    await screen.unmount();
  });

  it("keeps answered choices readable but inactive across live updates and history restores", async () => {
    mockPanelResponding = mockRenderMessageRows = true;
    const question: ConversationMessage = { id: "codex-item-session-1-question", role: "assistant", content: "Which?",
      questions: [{ title: "Which?", options: ["A", "B"] }] };
    const followup: ConversationMessage = { id: "next", itemId: "next", role: "assistant", content: "Next?",
      questions: [{ title: "Next?", options: ["A"] }] };
    mockPanelConversationMessages = [question];
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond: jest.fn(), requests: [], replyRequest };
    const chat = <ChatScreen mode="mini_board_popup" panelId="panel-a" />;
    const screen = await render(chat);
    expect(mockLegendListProps.current?.data).toEqual([]);
    expect(mockRunnerWsConnectionStatusProps.current?.dataSync.status).toBe("ok");
    expect(screen.getByLabelText("Which?: A")).toBeEnabled();

    mockPanelConversationMessages = [question, { id: "answer", role: "user", content: "free-form reply" }];
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(mockLegendListProps.current?.data).toEqual(mockPanelConversationMessages);
    expect(screen.queryByLabelText("Which?: A")).toBeNull();
    expect(screen.getByText("Which?")).toBeTruthy();
    expect(screen.getByText("A ・ B")).toBeTruthy();
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("");

    mockPanelConversationMessages = [...mockPanelConversationMessages, followup];
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByLabelText("Next?: A")).toBeNull();
    mockChatInput.replyRequest = { ...replyRequest, requestId: "new", itemId: "next" };
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByLabelText("Next?: A")).toBeEnabled();
    expect(screen.queryByLabelText("Which?: B")).toBeNull();
    await screen.unmount();

    mockPanelResponding = false;
    mockChatInput = undefined;
    const restored = await render(chat);
    expect(restored.getByText("A ・ B")).toBeTruthy();
    expect(restored.getByLabelText("Next?: A")).toBeEnabled();
    await restored.unmount();
  });

  it("sends restored choices on explicit confirmation and leaves the composer available for a separate send", async () => {
    const question: ConversationMessage = { id: "question", itemId: "question", role: "assistant", content: "Which?\n- A\n- B",
      questions: [{ title: "Which?", options: ["A", "B"] }, { title: "Anything else?" }] };
    mockRenderMessageRows = true;
    mockPanelConversationMessages = [question];
    mockPanelResponding = true;
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond: jest.fn(), requests: [], replyRequest };
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.queryByText("Which?\n- A\n- B")).toBeNull();
    expect(within(screen.getByTestId("legend-list")).queryByText("Which?")).toBeNull();
    expect(within(screen.getByTestId("chat-composer")).getByText("Which?")).toBeTruthy();
    expect(screen.getByText("Anything else?")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "My own answer");
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("My own answer");
    await fireEvent.press(screen.getByLabelText("Which?: B"));
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("My own answer");
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    mockPanelSessionId = "other-session";
    mockPanelConversationMessages = [];
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "Other chat draft");
    expect(screen.queryByLabelText("Which?: A")).toBeNull();
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("Other chat draft");
    mockPanelSessionId = "session-1";
    mockPanelConversationMessages = [question];
    mockPanelResponding = false;
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "I prefer");
    await fireEvent.press(screen.getByLabelText("Which?: A"));
    await fireEvent.changeText(screen.getByLabelText("Anything else?"), "No");
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("回答を送信"));
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith("panel-a", "Which?: A\nAnything else?: No", { source: "question" });
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("I prefer");
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "A different free-form answer");
    await fireEvent.press(screen.getByTestId("chat-composer-action"));
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith("panel-a", "A different free-form answer", undefined);
    await screen.unmount();
  });

  it("retries an unsent answer without preparing the composer's attachments", async () => {
    mockPanelConversationMessages = [{ id: "question", role: "assistant", content: "Which?",
      questions: [{ title: "Which?", options: ["A", "B"] }] }];
    const prepare = jest.fn();
    mockMediaDraft = { images: [{ uploadId: "i", mimeType: "image/png" }], managed: true, prepare } as unknown as typeof mockMediaDraft;
    mockSendReplyTranscriptForPanel.mockRejectedValueOnce(new Error("offline"));
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByText("B"));
    await fireEvent.press(screen.getByText("回答を送信"));
    expect(screen.getByText("offline")).toBeTruthy();
    expect(screen.getByRole("radio", { checked: true })).toHaveTextContent(/B/);
    await fireEvent.press(screen.getByText("回答を送信"));
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledTimes(2);
    expect(mockSendReplyTranscriptForPanel).toHaveBeenLastCalledWith("panel-a", "Which?: B", { source: "question" });
    expect(prepare).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("keeps inherited async question text visible without interactive choices", async () => {
    mockRenderMessageRows = true;
    mockPanelConversationMessages = [{ id: "inherited", role: "assistant", inheritedFromParent: true,
      content: "Parent question\n- A\n- B", questions: [{ title: "Parent question", options: ["A", "B"] }] }];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    expect(screen.getByTestId("local-file-link")).toBeTruthy();
    expect(screen.queryByLabelText("Parent question: A")).toBeNull();
    await screen.unmount();
  });

  it("folds tools on focus and returns to a single line when the arrow dismisses the keyboard", async () => {
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");
    const tools = ["スラッシュコマンドを開く", "カメラで撮影して添付", "写真を選択して添付"];
    for (const label of tools) expect(screen.getByLabelText(label)).toBeVisible();
    await fireEvent(input, "focus");
    for (const label of tools) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.getByLabelText("入力ツールを表示")).toBeVisible();
    expect(screen.getByLabelText("音声入力を開始")).toBeVisible();

    const draft = "あいうえお\nかきくけこ";
    await fireEvent.changeText(input, draft);
    await fireEvent.press(screen.getByLabelText("入力ツールを表示"));
    expect(dismiss).toHaveBeenCalledTimes(1);
    dismiss.mockRestore();
    await fireEvent(input, "blur");
    for (const label of tools) expect(screen.getByLabelText(label)).toBeVisible();
    expect(screen.queryByLabelText("入力欄を全画面表示")).toBeNull();
    const { controlTextPrimary, surface } = VISUAL_THEMES.standard.colors;
    expect(input).toHaveStyle({ maxHeight: 42, color: controlTextPrimary });
    const preview = screen.getByText("あいうえお かきくけこ");
    expect(preview.props.numberOfLines).toBe(1);
    expect(preview.props.pointerEvents).toBe("none");
    expect(preview).toHaveStyle({ backgroundColor: surface });
    expect(input.props.value).toBe(draft);
    expect(screen.getByLabelText("送信")).toHaveTextContent("caret-forward");

    await fireEvent(input, "focus");
    expect(input).toHaveStyle({ maxHeight: 160, color: controlTextPrimary });
    expect(input).toBeVisible();
    expect(screen.queryByText("あいうえお かきくけこ")).toBeNull();
    expect(input.props.value).toBe(draft);
    await fireEvent.changeText(input, "");
    expect(screen.getByLabelText("入力ツールを表示")).toBeVisible();
    await screen.unmount();
  });

  it("shows only send with an existing draft", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "existing draft");

    expect(screen.getByLabelText("送信")).toBeEnabled();
    expect(mockStreamingSttOptions.current?.transcript).toBe("existing draft");
    expect(screen.queryByTestId("chat-composer-mic")).toBeNull();
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("existing draft");
    await fireEvent.press(screen.getByTestId("chat-composer-action"));
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith(
      "panel-a",
      "existing draft",
      undefined
    );
    await screen.unmount();
  });

  it("clears a popup draft when the Runner changes before its new drafts load", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "old Runner draft");
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("old Runner draft");

    mockRunnerClientStateScopeId = "runner-b";
    mockComposerDraftsLoaded = false;
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await waitFor(() => expect(screen.getByTestId("chat-composer-input").props.value).toBe(""));
    await screen.unmount();
  });

  it("disables panel send when the runner URL cannot produce a WebSocket endpoint", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    mockRunnerUrl = "invalid";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    const input = screen.getByTestId("chat-composer-input");
    await fireEvent.changeText(input, "hello");

    expect(screen.getByTestId("chat-composer-action")).toBeDisabled();
    await fireEvent(input, "submitEditing", {
      nativeEvent: { text: "hello" },
    });
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("submits the normal macOS composer only through its Command+Enter event", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");

    await fireEvent.changeText(input, "hello");
    expect(input.props.submitKeyEvents).toEqual([
      { key: "Enter", metaKey: true },
    ]);
    await fireEvent(input, "submitEditing", {
      nativeEvent: { text: "hello" },
    });
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledTimes(1);
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith(
      "panel-a",
      "hello",
      expect.objectContaining({ onAccepted: expect.any(Function) })
    );

    await screen.unmount();
  });

  it("submits the latest native IME text instead of a delayed controlled value", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");

    await fireEvent.changeText(input, "t");
    await fireEvent(input, "submitEditing", { nativeEvent: { text: "続けて" } });

    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith(
      "panel-a",
      "続けて",
      expect.objectContaining({ onAccepted: expect.any(Function) })
    );

    await screen.unmount();
  });

  it("searches all stored message content and cycles matches from the native Find command", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    mockPanelConversationMessages = [
      { id: "message-1", role: "assistant", content: "Alpha alpha" },
      { id: "message-2", role: "assistant", kind: "internal_context", content: "collapsed ALPHA" },
    ];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    await act(async () => DeviceEventEmitter.emit(CHAT_FIND_REQUEST_EVENT));
    expect(screen.getByTestId("chat-find-bar")).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText("チャット内を検索"), "alpha");
    expect(screen.getByLabelText("検索結果数").props.children).toBe("1 / 3");
    await fireEvent.press(screen.getByLabelText("次の検索結果"));
    expect(screen.getByLabelText("検索結果数").props.children).toBe("2 / 3");
    await fireEvent.press(screen.getByLabelText("次の検索結果"));
    expect(screen.getByLabelText("検索結果数").props.children).toBe("3 / 3");
    await waitFor(() => expect(mockScrollItemIntoView).toHaveBeenLastCalledWith({
      item: mockPanelConversationMessages[1],
      animated: true,
    }));
    await fireEvent.press(screen.getByLabelText("次の検索結果"));
    expect(screen.getByLabelText("検索結果数").props.children).toBe("1 / 3");
    await fireEvent.press(screen.getByLabelText("前の検索結果"));
    expect(screen.getByLabelText("検索結果数").props.children).toBe("3 / 3");
    await fireEvent.changeText(screen.getByLabelText("チャット内を検索"), "a");
    expect(screen.getByLabelText("検索結果数").props.children).toBe("1 / 7");
    await fireEvent.press(screen.getByLabelText("次の検索結果"));
    expect(screen.getByLabelText("検索結果数").props.children).toBe("2 / 7");
    await fireEvent.changeText(screen.getByLabelText("チャット内を検索"), "collapsed");
    expect(screen.getByLabelText("検索結果数").props.children).toBe("1 / 1");
    const focusedRow = await render(mockLegendListProps.current?.renderItem?.({
      item: mockPanelConversationMessages[1],
      index: 1,
    }));
    expect(StyleSheet.flatten(focusedRow.getByTestId("chat-message-message-2").props.style)).toMatchObject({
      backgroundColor: "#fef9c3",
    });

    await focusedRow.unmount();
    await screen.unmount();
  });

  it("keeps the query when native Find fires again and closes search with Escape", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    await act(async () => DeviceEventEmitter.emit(CHAT_FIND_REQUEST_EVENT));
    const searchInput = screen.getByLabelText("チャット内を検索");
    expect(searchInput.props.autoFocus).toBeUndefined();
    expect(searchInput.props.selectTextOnFocus).toBeUndefined();
    await fireEvent.changeText(searchInput, "hello");
    await act(async () => DeviceEventEmitter.emit(CHAT_FIND_REQUEST_EVENT));
    expect(screen.getByLabelText("チャット内を検索").props.value).toBe("hello");
    await act(async () => DeviceEventEmitter.emit(CHAT_FIND_CANCEL_EVENT));
    expect(screen.queryByTestId("chat-find-bar")).toBeNull();
    await act(async () => DeviceEventEmitter.emit(CHAT_FIND_REQUEST_EVENT));
    expect(screen.getByLabelText("チャット内を検索").props.value).toBe("");
    expect(screen.getByLabelText("検索結果数").props.children).toBe("0 / 0");

    await screen.unmount();
  });

  it("ignores native Escape requests while search is closed", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    await act(async () => DeviceEventEmitter.emit(CHAT_FIND_CANCEL_EVENT));
    expect(screen.queryByTestId("chat-find-bar")).toBeNull();

    await act(async () => DeviceEventEmitter.emit(CHAT_FIND_REQUEST_EVENT));
    expect(screen.getByTestId("chat-find-bar")).toBeTruthy();

    await screen.unmount();
  });

  it("scrolls only when a search or result navigation is requested", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    mockPanelConversationMessages = [
      { id: "message-1", role: "assistant", content: "alpha first" },
      { id: "message-2", role: "assistant", content: "alpha second" },
    ];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await act(async () => DeviceEventEmitter.emit(CHAT_FIND_REQUEST_EVENT));
    mockScrollItemIntoView.mockClear();

    await fireEvent.changeText(screen.getByLabelText("チャット内を検索"), "alpha");
    expect(mockScrollItemIntoView).toHaveBeenCalledTimes(1);

    await act(async () => {
      mockLegendListProps.current?.onScroll?.({
        nativeEvent: {
          contentOffset: { y: 120 },
          contentSize: { height: 600 },
          layoutMeasurement: { height: 200 },
        },
      });
      screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    });
    expect(mockScrollItemIntoView).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByLabelText("次の検索結果"));
    expect(mockScrollItemIntoView).toHaveBeenCalledTimes(2);

    await screen.unmount();
  });

  it("waits for macOS end editing before a send-button submission", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");

    await fireEvent.changeText(input, "t");
    await fireEvent(input, "focus");
    await fireEvent.press(screen.getByTestId("chat-composer-action"));
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();

    await fireEvent(input, "endEditing", { nativeEvent: { text: "続けて" } });
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith(
      "panel-a",
      "続けて",
      expect.objectContaining({ onAccepted: expect.any(Function) })
    );

    await fireEvent(input, "endEditing", { nativeEvent: { text: "続けて" } });
    expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it.each(["active", "completed", "replaced"])("waits for macOS IME text and steers only the original request (%s)", async (status) => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const respond = jest.fn(async () => {});
    const request = { ...replyRequest, itemId: "" };
    mockPanelResponding = true;
    mockChatInput = { connected: true, error: undefined, retry: jest.fn(), respond, requests: [], replyRequest: request };
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");
    await fireEvent.changeText(input, "t");
    await fireEvent(input, "focus");
    await fireEvent.press(screen.getByLabelText("追加の指示を送信"));
    expect(respond).not.toHaveBeenCalled();

    if (status !== "active") {
      mockPanelResponding = status === "replaced";
      mockChatInput.replyRequest = mockPanelResponding ? { ...request, requestId: "next" } : undefined;
      await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    }
    await fireEvent(input, "endEditing", { nativeEvent: { text: "続けて" } });
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();
    if (status === "active") {
      expect(respond).toHaveBeenCalledWith(request, { text: "続けて" });
      expect(input.props.value).toBe("");
    } else {
      expect(respond).not.toHaveBeenCalled();
      expect(input.props.value).toBe("続けて");
    }
    await screen.unmount();
  });

  it("uses text committed by macOS end editing before the send-button press", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");

    await fireEvent.changeText(input, "t");
    await fireEvent(input, "focus");
    await fireEvent(input, "endEditing", { nativeEvent: { text: "続けて" } });
    expect(mockSendReplyTranscriptForPanel).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("chat-composer-action"));
    await waitFor(() => expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith(
      "panel-a",
      "続けて",
      expect.objectContaining({ onAccepted: expect.any(Function) })
    ));
    await screen.unmount();
  });

  it("closes an accepted fullscreen turn without erasing a new normal draft", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    let finishTurn!: () => void;
    let acceptTurn!: () => void;
    const turnCompletion = new Promise<void>((resolve) => { finishTurn = resolve; });
    mockSendReplyTranscriptForPanel.mockImplementation(async (
      _panelId?: string,
      _text?: string,
      options?: { onAccepted?: () => void }
    ) => {
      acceptTurn = () => options?.onAccepted?.();
      await turnCompletion;
    });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "initial draft");
    await fireEvent(screen.getByTestId("chat-composer-input"), "focus");
    await fireEvent.press(screen.getByLabelText("入力欄を全画面表示"));

    await act(async () => {
      const fullscreenInput = screen.getByTestId("composer-fullscreen-input");
      fullscreenInput.props.onChangeText("send me");
      fullscreenInput.props.onSubmitEditing();
      await Promise.resolve();
    });
    await waitFor(() => expect(mockSendReplyTranscriptForPanel).toHaveBeenCalledWith(
      "panel-a",
      "send me",
      expect.objectContaining({ onAccepted: expect.any(Function) })
    ));
    await act(async () => {
      acceptTurn();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByTestId("composer-fullscreen-input")).toBeNull());
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("");
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "new draft");

    await act(async () => {
      finishTurn();
      await turnCompletion;
    });

    expect(screen.getByTestId("chat-composer-input").props.value).toBe("new draft");
    await screen.unmount();
  });

  it("keeps the macOS fullscreen button mounted across input blur", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");

    expect(screen.getByLabelText("入力欄を全画面表示")).toBeTruthy();
    await fireEvent(input, "focus");
    await fireEvent(input, "blur");
    await fireEvent.press(screen.getByLabelText("入力欄を全画面表示"));
    expect(screen.getByTestId("composer-fullscreen-input")).toBeTruthy();
    await screen.unmount();
  });

  it("keeps the fullscreen button focus-gated on non-macOS platforms", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const input = screen.getByTestId("chat-composer-input");

    expect(screen.queryByLabelText("入力欄を全画面表示")).toBeNull();
    await fireEvent(input, "focus");
    expect(screen.getByLabelText("入力欄を全画面表示")).toBeTruthy();
    await fireEvent(input, "blur");
    expect(screen.queryByLabelText("入力欄を全画面表示")).toBeNull();
    await screen.unmount();
  });

  it("opens the Git diff panel from the chat header", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    expect(mockGitDiffPanelProps.current?.visible).toBe(false);
    await fireEvent.press(screen.getByLabelText("Git差分パネルを開く"));
    expect(mockGitDiffPanelProps.current?.visible).toBe(true);
    await screen.unmount();
  });

  it("constrains the macOS chat title menu to the shared chat width", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));

    await waitFor(() => {
      expect(StyleSheet.flatten(screen.getByTestId("chat-title-menu").props.style)).toMatchObject({
        width: "100%",
        maxWidth: CHAT_CONTENT_MAX_WIDTH,
        alignSelf: "center",
      });
    });
    await screen.unmount();
  });

  it("remounts the title menu scroll view when switching to and from subagents", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);

    await fireEvent.press(screen.getByLabelText("チャットタイトルメニューを開く"));

    expect(StyleSheet.flatten(screen.getByTestId("chat-title-menu").props.style)).toMatchObject({
      maxHeight: "85%",
      backgroundColor: VISUAL_THEMES.standard.colors.surfaceRaised,
    });
    const actionsScrollView = screen.getByTestId("chat-title-menu-scroll");
    expect(actionsScrollView.props.nestedScrollEnabled).toBe(true);
    expect(mockChatSessionSubagentProps.current).toBeNull();

    await fireEvent.press(screen.getByLabelText("サブエージェント一覧を開く"));

    const subagentsScrollView = screen.getByTestId("chat-title-menu-scroll");
    expect(subagentsScrollView).not.toBe(actionsScrollView);
    expect(screen.getByText("サブエージェント")).toBeTruthy();
    expect(screen.getByLabelText("ディレクトリーメニューに戻る")).toBeTruthy();
    expect(mockChatSessionSubagentProps.current).not.toBeNull();

    await fireEvent.press(screen.getByLabelText("ディレクトリーメニューに戻る"));

    expect(screen.getByTestId("chat-title-menu-scroll")).not.toBe(subagentsScrollView);
    expect(screen.getByText("チャット")).toBeTruthy();
    await screen.unmount();
  });

  it("keeps Codex-only schedule models when the active chat uses Claude", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" />);

    await fireEvent.press(screen.getByText("Workspace"));

    const expectedModels = [{ value: "gpt-5.6-sol", label: "ChatGPT 5.6 Sol" }];
    expect(mockCodexScheduleProps.current).toMatchObject({
      currentModelRef: "gpt-5.6-sol",
      currentThreadId: "",
      modelOptions: expectedModels,
    });
    await screen.unmount();
  });

  it("does not duplicate board mutation callbacks in the screen", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const mutationParams = mockUseWorkspaceFileMutations.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(mutationParams.onPathRenamed).toBeUndefined();
    expect(mutationParams.onPathDeleted).toBeUndefined();
    await screen.unmount();
  });

  it("adds and removes an external chat file link with its owning root", async () => {
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const message = mockLegendListProps.current?.data?.[0];
    const row = await render(mockLegendListProps.current?.renderItem?.({ item: message, index: 0 }));

    await fireEvent.press(row.getByTestId("local-file-link"));
    const menuCall = alertSpy.mock.calls.find((call) => call[0] === "today.checklist");
    const actions = (menuCall?.[2] || []) as Array<{ text: string; onPress?: () => void }>;
    actions.find((action) => action.text === "Skiaボードへ追加")?.onPress?.();

    expect(mockHasSkiaBoardFile).toHaveBeenCalledWith(
      "/external/tasks",
      "/external/tasks/today.checklist",
    );
    expect(mockAddSkiaBoardFile).toHaveBeenCalledWith({
      rootDir: "/external/tasks",
      path: "/external/tasks/today.checklist",
      name: "today.checklist",
    });

    mockHasSkiaBoardFile.mockReturnValueOnce(true);
    await fireEvent.press(row.getByTestId("local-file-link"));
    const menuCalls = alertSpy.mock.calls.filter((call) => call[0] === "today.checklist");
    const removeActions = (menuCalls[menuCalls.length - 1]?.[2] || []) as Array<{
      text: string;
      onPress?: () => void;
    }>;
    removeActions.find((action) => action.text === "Skiaボードから除外")?.onPress?.();
    expect(mockRemoveSkiaBoardFile).toHaveBeenCalledWith(
      "/external/tasks",
      "/external/tasks/today.checklist",
    );

    alertSpy.mockRestore();
    await row.unmount();
    await screen.unmount();
  });

  it("loads older history only after the user interacts with the list", async () => {
    jest.useFakeTimers();
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await act(async () => {
      jest.advanceTimersByTime(400);
    });

    mockLegendListProps.current?.onStartReached?.();
    expect(mockLoadOlderSessionHistory).not.toHaveBeenCalled();

    mockLegendListProps.current?.onTouchStart?.();
    mockLegendListProps.current?.onStartReached?.();
    expect(mockLoadOlderSessionHistory).toHaveBeenCalledWith({
      backendId: "codex",
      sessionId: "session-1",
      directory: "/workspace",
    });

    await screen.unmount();
    jest.useRealTimers();
  });

  it("wires the scroll controls to the shared chat list", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const visibleMessage = mockLegendListProps.current?.data?.[0];
    mockLegendListProps.current?.onViewableItemsChanged?.({
      viewableItems: [{ item: visibleMessage, index: 0, isViewable: true }],
      changed: [],
    });
    mockScrollToOffset.mockClear();
    mockScrollToEnd.mockClear();

    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));
    expect(mockScrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: true });

    await fireEvent.press(screen.getByLabelText("チャットの末尾までスクロール"));
    await waitFor(() => expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: true }));
    await screen.unmount();
  });

  it("advances through previous user messages on consecutive presses", async () => {
    mockPanelConversationMessages = [
      { id: "user-1", role: "user", content: "first" },
      { id: "assistant-1", role: "assistant", content: "reply" },
      { id: "user-2", role: "user", content: "second" },
      { id: "assistant-2", role: "assistant", content: "reply" },
      { id: "user-3", role: "user", content: "third" },
      { id: "assistant-3", role: "assistant", content: "reply" },
    ];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    mockLegendListProps.current?.onViewableItemsChanged?.({
      viewableItems: [{ item: mockPanelConversationMessages[5], index: 5, isViewable: true }],
      changed: [],
    });
    mockScrollToIndex.mockClear();

    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));
    mockLegendListProps.current?.onScroll?.({
      nativeEvent: {
        contentOffset: { y: 200 },
        contentSize: { height: 700 },
        layoutMeasurement: { height: 200 },
      },
    });
    mockLegendListProps.current?.onViewableItemsChanged?.({
      viewableItems: [{ item: mockPanelConversationMessages[5], index: 5, isViewable: true }],
      changed: [],
    });
    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));

    expect(mockScrollToIndex.mock.calls).toEqual([
      [{ index: 4, animated: true, viewPosition: 0 }],
      [{ index: 2, animated: true, viewPosition: 0 }],
    ]);
    await screen.unmount();
  });

  it("accepts normal viewability updates after the navigation target becomes visible", async () => {
    mockPanelConversationMessages = [
      { id: "user-1", role: "user", content: "first" },
      { id: "assistant-1", role: "assistant", content: "reply" },
      { id: "user-2", role: "user", content: "second" },
      { id: "assistant-2", role: "assistant", content: "reply" },
      { id: "user-3", role: "user", content: "third" },
      { id: "assistant-3", role: "assistant", content: "reply" },
    ];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    mockLegendListProps.current?.onViewableItemsChanged?.({
      viewableItems: [{ item: mockPanelConversationMessages[5], index: 5, isViewable: true }],
      changed: [],
    });
    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));
    mockLegendListProps.current?.onViewableItemsChanged?.({
      viewableItems: [{ item: mockPanelConversationMessages[4], index: 4, isViewable: true }],
      changed: [],
    });
    mockLegendListProps.current?.onScroll?.({
      nativeEvent: {
        contentOffset: { y: 200 },
        contentSize: { height: 700 },
        layoutMeasurement: { height: 200 },
      },
    });
    mockLegendListProps.current?.onViewableItemsChanged?.({
      viewableItems: [{ item: mockPanelConversationMessages[1], index: 1, isViewable: true }],
      changed: [],
    });
    mockScrollToIndex.mockClear();

    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));

    expect(mockScrollToIndex).toHaveBeenCalledWith({ index: 0, animated: true, viewPosition: 0 });
    await screen.unmount();
  });

  it("keeps auto-scroll paused while an upward jump is leaving the bottom", async () => {
    jest.useFakeTimers();
    mockPanelConversationMessages = [
      { id: "user-1", role: "user", content: "first" },
      { id: "assistant-1", role: "assistant", content: "reply" },
    ];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    mockLegendListProps.current?.onViewableItemsChanged?.({
      viewableItems: [{ item: mockPanelConversationMessages[1], index: 1, isViewable: true }],
      changed: [],
    });
    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));
    mockScrollToEnd.mockClear();

    mockLegendListProps.current?.onScroll?.({
      nativeEvent: {
        contentOffset: { y: 400 },
        contentSize: { height: 600 },
        layoutMeasurement: { height: 200 },
      },
    });
    mockLegendListProps.current?.onContentSizeChange?.(0, 700);
    mockLegendListProps.current?.onScroll?.({
      nativeEvent: {
        contentOffset: { y: 200 },
        contentSize: { height: 700 },
        layoutMeasurement: { height: 200 },
      },
    });
    mockLegendListProps.current?.onContentSizeChange?.(0, 800);
    await act(async () => {
      jest.advanceTimersByTime(500);
    });

    expect(mockScrollToEnd).not.toHaveBeenCalled();
    await screen.unmount();
    jest.useRealTimers();
  });

  it("resumes at the bottom for a compact command and its progress in one update, but not completion alone", async () => {
    jest.useFakeTimers();
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));
    mockScrollToEnd.mockClear();
    mockPanelConversationMessages = [
      ...mockPanelConversationMessages,
      { id: "compact", role: "user", content: "/compact" },
      { id: "progress", role: "assistant", content: "圧縮中", llmStatusDetail: "slash command running: /compact" },
    ];
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await act(async () => { jest.advanceTimersByTime(20); });
    expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: true });

    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));
    mockScrollToEnd.mockClear();
    mockPanelConversationMessages = [
      ...mockPanelConversationMessages,
      { id: "done", role: "assistant", content: "完了", llmStatusDetail: "slash command: /compact" },
    ];
    await screen.rerender(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await act(async () => { jest.advanceTimersByTime(20); });
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    await screen.unmount();
    jest.useRealTimers();
  });

  it("resumes auto-scroll when the bottom control is pressed", async () => {
    jest.useFakeTimers();
    mockPanelConversationMessages = [
      { id: "user-1", role: "user", content: "first" },
      { id: "assistant-1", role: "assistant", content: "reply" },
    ];
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    mockLegendListProps.current?.onViewableItemsChanged?.({
      viewableItems: [{ item: mockPanelConversationMessages[1], index: 1, isViewable: true }],
      changed: [],
    });
    await fireEvent.press(screen.getByLabelText("前のユーザーメッセージまでスクロール"));
    mockScrollToEnd.mockClear();

    await fireEvent.press(screen.getByLabelText("チャットの末尾までスクロール"));
    await act(async () => {
      jest.advanceTimersByTime(20);
    });
    expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: true });

    mockScrollToEnd.mockClear();
    mockLegendListProps.current?.onContentSizeChange?.(0, 700);
    await act(async () => {
      jest.advanceTimersByTime(20);
    });
    expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: true });
    await screen.unmount();
    jest.useRealTimers();
  });

  it("marks a hydrated Claude subagent read with its Backend identity", async () => {
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    await fireEvent.press(screen.getByText("Workspace"));
    await fireEvent.press(screen.getByLabelText("サブエージェント一覧を開く"));

    await act(async () => {
      await mockChatSessionSubagentProps.current?.openSessionHistoryEntry?.({
        backendId: "claude",
        sessionId: "shared-session",
        source: "cli",
        directory: "/workspace",
      });
    });

    await waitFor(() => expect(mockMarkSessionRead).toHaveBeenCalledWith(
      "shared-session",
      "cli",
      "/workspace",
      "claude",
    ));
    await screen.unmount();
  });

  it("marks the visible Claude panel unread without targeting same-id Codex", async () => {
    mockPanelBackendId = "claude";
    const screen = await render(<ChatScreen mode="mini_board_popup" panelId="panel-a" />);
    const message = mockLegendListProps.current?.data?.[0];
    const row = await render(mockLegendListProps.current?.renderItem?.({ item: message, index: 0 }));

    await fireEvent.press(row.getByLabelText("セッションを未読にする"));

    expect(mockMarkSessionUnread).toHaveBeenCalledWith({
      backendId: "claude",
      sessionId: "session-1",
      source: "all",
      directory: "/workspace",
    });
    await row.unmount();
    await screen.unmount();
  });
test("chat footer opens advertised speed choices, saves Ultrafast and returns to Standard", async () => {
  const measure = jest.spyOn(View.prototype, "measureInWindow").mockImplementation((callback) => callback(80, 600, 90, 24));
  const screen = await render(<ChatScreen panelId="speed-panel" />);
  expect(screen.getByText("flash-outline")).toBeTruthy();
  expect(screen.getByText("Std")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "速度設定を開く: Standard" }));
  expect(screen.getByRole("radio", { name: "Standard", checked: true })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Fast", checked: false })).toBeTruthy();
  await fireEvent.press(screen.getByRole("radio", { name: "Ultrafast" }));
  expect(mockUpdatePanelSettings).toHaveBeenLastCalledWith("speed-panel", { serviceTier: "ultrafast" });
  expect(screen.queryByRole("radio", { name: "Ultrafast" })).toBeNull();

  mockPanelServiceTier = "ultrafast";
  await screen.rerender(<ChatScreen panelId="speed-panel" />);
  expect(screen.getByText("flash")).toBeTruthy();
  expect(screen.getByText("Ultrafast")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "速度設定を開く: Ultrafast" }));
  expect(screen.getByRole("radio", { name: "Ultrafast", checked: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole("radio", { name: "Standard" }));
  expect(mockUpdatePanelSettings).toHaveBeenLastCalledWith("speed-panel", { serviceTier: "default" });
  await screen.unmount();
  measure.mockRestore();
});

test("speed menu follows model support and falls back from unsupported saved Ultrafast", async () => {
  const measure = jest.spyOn(View.prototype, "measureInWindow").mockImplementation((callback) => callback(80, 600, 90, 24));
  mockServiceTiers = ["fast"];
  mockPanelServiceTier = "ultrafast";
  const screen = await render(<ChatScreen panelId="speed-panel" />);
  await fireEvent.press(screen.getByRole("button", { name: "速度設定を開く: Standard" }));
  expect(screen.queryByRole("radio", { name: "Ultrafast" })).toBeNull();
  await fireEvent.press(screen.getByRole("radio", { name: "Fast" }));
  expect(mockUpdatePanelSettings).toHaveBeenLastCalledWith("speed-panel", { serviceTier: "fast" });

  mockServiceTiers = [];
  await screen.rerender(<ChatScreen panelId="speed-panel" />);
  expect(screen.queryByLabelText(/速度設定を開く/)).toBeNull();
  expect(screen.queryByRole("radio")).toBeNull();
  await screen.unmount();
  measure.mockRestore();
});

  test.each(["standard", "cyberpunk"] as const)("Fast mode highlights the input in the %s theme and preserves the draft", async (themeId) => {
    const chat = () => (
      <VisualThemeProvider themeId={themeId} onSelectTheme={jest.fn()}>
        <ChatScreen panelId="speed-panel" />
      </VisualThemeProvider>
    );
    const screen = await render(chat());
    const inputBackground = () => StyleSheet.flatten(screen.getByTestId("chat-composer-input-wrapper").props.style).backgroundColor;
    expect(inputBackground()).toBe(VISUAL_THEMES[themeId].colors.surface);
    await fireEvent.changeText(screen.getByTestId("chat-composer-input"), "keep this draft");

    mockPanelServiceTier = "fast";
    await screen.rerender(chat());
    expect(inputBackground()).toBe(themeId === "standard" ? "#fff2cc" : VISUAL_THEMES[themeId].colors.surfaceActionSelected);
    expect(screen.getByText("keep this draft")).toHaveStyle({ backgroundColor: inputBackground() });
    expect(screen.getByTestId("chat-composer-input")).toHaveStyle({ color: VISUAL_THEMES[themeId].colors.controlTextPrimary });
    expect(StyleSheet.flatten(screen.getByRole("button", { name: "速度設定を開く: Fast" }).props.style).backgroundColor)
      .toBe(VISUAL_THEMES[themeId].tones.warning.background);
    expect(screen.getByText("Fast")).toBeTruthy();
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("keep this draft");

    mockPanelServiceTier = "default";
    await screen.rerender(chat());
    expect(inputBackground()).toBe(VISUAL_THEMES[themeId].colors.surface);
    expect(screen.getByText("Std")).toBeTruthy();
    expect(StyleSheet.flatten(screen.getByRole("button", { name: "速度設定を開く: Standard" }).props.style).backgroundColor)
      .toBe("transparent");
    expect(screen.getByTestId("chat-composer-input").props.value).toBe("keep this draft");
    await screen.unmount();
  });

});
