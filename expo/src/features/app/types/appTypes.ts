import type { ReplyQuestion } from "../../agent/questions";
import type { MediaImage, MediaIdentity, MediaSend } from "../../agent/media";
import type { CodexCommandExecutionInfo } from "../../codex/client/types";
import type { LlmUiStatus } from "../hooks/useLlmRequestStatus";
import type { LlmSessionSource } from "../hooks/useLlmSessionExplorer";

export type HistoryEntry = {
  id: string;
  createdAt: string;
  transcript: string;
  reply: string;
};

export type SttMessageMeta = {
  source: "recording_uri" | "native_direct";
  // Historical messages may contain provider names removed from the active voice-input path.
  sttProvider?: string;
  durationMs?: number;
  speechMs?: number;
  silenceTrimmedMs?: number;
  speechRatio?: number;
  mimeType?: string;
  payloadBytes?: number;
  segmentSeq?: number;
  sttRoundtripMs?: number;
  profile?: string;
};

export type ConversationMessage = {
  questions?: ReplyQuestion[];
  images?: MediaImage[];
  mediaIdentity?: MediaIdentity;
  mediaSnapshotRevision?: number;
  itemId?: string;
  id: string;
  role: "user" | "assistant";
  content: string;
  at?: string;
  // Measured output usage for the completed assistant turn.
  outputTokens?: number;
  kind?: "internal_context" | "unclassified_context" | "sidechain";
  inheritedFromParent?: boolean;
  youtubeVideoIds?: string[];
  ttsWaveform?: number[];
  llmStatus?: LlmUiStatus;
  llmStatusDetail?: string;
  llmElapsedMs?: number;
  sttMeta?: SttMessageMeta;
  commandExecution?: CodexCommandExecutionInfo;
  codexQueue?: {
    queuedTurnId: string;
    status: "queued" | "waiting_compact" | "running" | "completed" | "failed" | "cancelled";
    errorMessage?: string;
  };
};

export type AudioModeSwitchOptions = {
  force?: boolean;
  reason?: string;
  allowsRecordingIOS?: boolean;
};

export type YouTubeVideoMeta = {
  videoId: string;
  channelTitle: string;
  publishedAt: string;
  viewCount: number | null;
};

export type StreamSegmentStatus = "queued" | "synthesizing" | "ready" | "playing" | "played";

export type StreamSegment = {
  messageId: string;
  seq: number;
  text: string;
  status: StreamSegmentStatus;
  chunkChars?: number | null;
  segmentTargetChars?: number | null;
  estimatedDurationMs?: number | null;
  actualDurationMs?: number | null;
  playedSinceFirstNativeDeltaMs?: number | null;
  llmNativeDeltaCountAtPlayed?: number | null;
  llmNativeDeltaLastAtPlayed?: string | null;
};

export type StreamAudioQueueItem = {
  seq: number;
  mimeType: string;
  playbackMessageId: string;
  uri: string;
  chunkChars?: number | null;
  segmentTargetChars?: number | null;
  estimatedDurationMs?: number | null;
  actualDurationMs?: number | null;
};

export type SelectSpecificLlmSessionOptions = {
  backendId?: string;
  source?: LlmSessionSource;
  directory?: string;
  // 復帰時の同一セッション再同期など「切替ではない再取得」で使う。
  // trueのとき、restore中もライブrelay observer(別スレッドのものを含む)をcloseしない。
  preserveLiveObserver?: boolean;
};

export type LlmDeltaSource = "native" | "pseudo" | "mock" | "unknown";

export type LlmDeltaEntry = {
  source: LlmDeltaSource;
  text: string;
};

export type LlmBackend = string;
export type AudioContainer = "wav" | "mp3" | "ogg" | "m4a" | "unknown";

export type TtsDebugStats = {
  synthRequests: number;
  synthMimeType: string;
  synthDetected: AudioContainer;
  synthAudioBytes: number;
  synthWaveformBars: number;
  synthTargetMessageId: string;
  playAttempts: number;
  playExt: string;
  playDetected: AudioContainer;
  playAudioBytes: number;
  playStatusErrors: number;
  playLastStatusError: string;
  streamChunkCount: number;
  streamLastSeq: number;
  streamLastMimeType: string;
  streamLastAudioBytes: number;
  streamLastWaveformBars: number;
  streamMergedWaveformBars: number;
};

export type ToolAutoApprovalMap = Record<string, true>;
export type TtsUiStatus = "idle" | "queued" | "synthesizing" | "playing" | "error";
export type TtsPlaybackTarget = {
  scope?: "chat" | "voice";
  orchestratorId?: string;
  messageId?: string;
  panelId?: string;
  sessionId?: string;
  jobId?: string;
  ttsProvider?: string;
  voiceId?: string;
};
export type StreamTtsControlState = {
  operationId: string;
  requestId: string;
  streamId?: string;
  cleanup: () => void;
};

export type LlmMessageCompletion = {
  backendId: string;
  sessionId: string;
  directory: string;
};
export type MediaTarget = "all" | "youtube" | "tts";
export type MediaAction = "stop" | "next" | "prev";

export type ChatYouTubeQueueEntry = {
  videoId: string;
  messageId: string;
};

export type ToolCallPhase = "start" | "done";
export type ToolCallEntry = {
  at: number;
  phase: ToolCallPhase;
  toolName: string;
  status?: string;
  durationMs?: number | null;
  summary?: string;
};

export type LlmProgressEntry = {
  at: number;
  stage: string;
  message: string;
  round: number | null;
  maxToolRounds: number | null;
  toolCalls: number | null;
  pendingToolCalls: number | null;
  toolName: string;
  status: string;
  durationMs: number | null;
};

export type LlmSessionMessageRole = "user" | "assistant";
export type LlmSessionMessage = {
  role: LlmSessionMessageRole;
  content: string;
  at: string;
  outputTokens?: number;
  commandExecution?: CodexCommandExecutionInfo;
};

export type SessionExecutionFact = {
  sessionId: string;
  reasonLabel: string;
  reasonDetail: string;
  startedAtMs: number | null;
  lastUpdatedAtMs: number | null;
};

export type SessionRuntimeStatus = {
  hasRunningTurn: boolean;
  hasPendingAssistant: boolean;
  restoredInFlight: boolean;
  waitingApproval: boolean;
  updatedAtMs: number;
};

export type LlmRuntimeLimitsSnapshot = {
  llmTimeoutMs: number | null;
  fetchedAt: string;
};

export type CodexCliStatusLimitLine = {
  section: string;
  label: string;
  value: string;
};

export type CodexCliStatusSnapshot = {
  statusText: string;
  rateLimits?: CodexAuthRateLimit[];
  usageLimitReached?: boolean;
  limitLines: CodexCliStatusLimitLine[];
  fetchedAt: string;
};

export type CodexAuthProfileEntry = {
  authId: string;
  displayName?: string;
  planType?: string;
  status?: string;
  rateLimits?: CodexAuthRateLimit[];
  isCurrent: boolean;
};

export type CodexAuthRateLimit = {
  windowDurationMins: number;
  usedPercent: number;
  resetsAt?: string;
};

export type CodexAuthProfilesSnapshot = {
  currentAuthId: string;
  profiles: CodexAuthProfileEntry[];
  fetchedAt: string;
};

export type GitChangedFilesSnapshot = {
  branchName: string;
  behindCount: number;
  branches: {
    name: string;
    kind: "local" | "remote";
  }[];
  stagedFiles: string[];
  unstagedFiles: string[];
  untrackedFiles: string[];
  fetchedAt: string;
};

export type GitChangedFilesDirectoryState = {
  snapshot: GitChangedFilesSnapshot | null;
  loading: boolean;
  error: string;
};

export type AppScreen = "skia_board" | "settings" | "alarms" | "computer" | "cloudflare_tunnel_monitor";
export type VoiceContextStats = {
  contextUsagePercent: number | null;
  unsummarizedMessageCount: number;
  memoryCharacterCount: number;
  subagentRunningCount?: number;
  subagentTotalCount?: number;
};
export type SlashCommandName = "/status" | "/compact";

export type UiSfxKey =
  | "send"
  | "reply"
  | "toolStart"
  | "toolDone"
  | "youtubePlay"
  | "youtubeStop"
  | "recordStart"
  | "recordStop"
  | "approval"
  | "error";

export type AutoClientLogEntry = {
  sessionId: string;
  seq: number;
  at: string;
  event: string;
  payload: Record<string, unknown>;
  screen: AppScreen;
  autoEnabled: boolean;
  autoState: string;
  autoEvent: string;
  ttsPlaying: boolean;
  ttsLoading: boolean;
  replyLoading: boolean;
};

export type PersistedDirectoryUiState = {
  expandedDirectoryIds: string[];
};

export type ComposerInputDisposition = "clear" | "preserve";

export type ReplyRequestOptions<TSttMeta = SttMessageMeta> = {
  source?: "question";
  inputDisposition?: ComposerInputDisposition;
  sttMeta?: TSttMeta;
  panelId?: string;
  sessionSnapshot?: ReplyRequestSessionSnapshot;
  onAccepted?: () => void;
  media?: MediaSend;
  onNativeAccepted?: () => void;
};

export type SessionSwitchQueuedSend = {
  transcript: string;
  inputDisposition: ComposerInputDisposition;
  sttMeta?: SttMessageMeta;
  panelId: string;
  sessionSnapshot?: ReplyRequestSessionSnapshot;
  restoreRequestSeq: number;
  queuedAt: number;
  source: "send_reply_request" | "send_reply_transcript";
};

export type ReplyRequestSessionSnapshot = {
  backendId?: string;
  sessionId?: string;
  threadId?: string;
  directory?: string;
  directoryDisplayName?: string;
  sessionTitle?: string;
  modelRef?: string;
  reasoningEffort?: string;
  serviceTier?: string;
  source?: string;
};
