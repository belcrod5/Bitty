import { createRunnerLoginLocation } from "./runner-login-location.mjs";
import { createRunnerLoginService } from "./runner-login-service.mjs";
import { createRunnerLoginMailer } from "./runner-login-mail.mjs";
import { createRunnerLoginHttp, RUNNER_AUTHENTICATION, runnerBearerToken } from "./runner-login-http.mjs";
import { createRunnerRestart } from "./runner-restart.mjs";
import { startRunnerControlListener } from "./runner-control-listener.mjs";
import { createAppControlService, createAppControlHttpHandler } from "./app-control-service.mjs";
import { createBrowserControlService, createBrowserControlHttp } from "./browser-control.mjs";
import { createAppStatusSnapshot } from "./app-status-snapshot.mjs";
import { createWidgetRefreshNotifier } from "./widget-refresh-notifier.mjs";
import { createRuntimeLogWriter, truncateRuntimeLogFiles } from "./runtime-log-writer.mjs";
import { json } from "./http-json.mjs";
import { withLlmSessionRollout } from "./llm-session-rollout-file.mjs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { createReadStream, promises as fs } from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { createLlmFileBrowseTools } from "./llm-file-browse-tools.mjs";
import { createLlmFileExecutionTools } from "./llm-file-execution-tools.mjs";
import { createLlmFilePatchTools } from "./llm-file-patch-tools.mjs";
import { createLlmAcpSessionStore } from "./llm-acp-session-store.mjs";
import { ClientStateStoreUnavailableError, createClientStateStore } from "./client-state-store.mjs";
import { createChatMediaStore } from "./chat-media-store.mjs";
import { createChatMediaHttpHandler } from "./chat-media-http.mjs";
import { createLlmCliRolloutWriter } from "./llm-cli-rollout-writer.mjs";
import { createLlmCliSessionIndex } from "./llm-cli-session-index.mjs";
import { parseLlmSessionRelationship } from "./llm-session-metadata.mjs";
import { createLlmSessionRolloutReaders } from "./llm-session-rollout-readers.mjs";
import { createLlmSessionService } from "./llm-session-service.mjs";
import { createWorkspaceFilesService, isProbablyBinary, isShellScriptPath } from "./workspace-files.mjs";
import { fetchGitBranches, fetchGitBranchStatus } from "./git-branches.mjs";
import {
  listRunnerConnectionEvents,
  trackRunnerWebSocket,
} from "./runner-connection-events.mjs";
import { installRunnerWebSocketUpgradeHandler } from "./runner-websocket-upgrade.mjs";
import { loadLocalRunnerTls, resolveLocalRunnerTlsConfig } from "./local-runner-tls.mjs";
import { createApnsClient, maskApnsToken } from "./apns-client.mjs";
import { createPushDeviceStore } from "./push-device-store.mjs";
import { calendarConversationDynamicTools, createCalendarToolDispatcher } from "./calendar-tool-service.mjs";
import { createICloudCalendarService } from "./icloud-calendar-service.mjs";
import { createICloudCalendarClient } from "./icloud-calendar-client.mjs";
import { createICloudCalendarHttpHandler } from "./icloud-calendar-http.mjs";
import { removeLegacyLocationStore } from "./remove-legacy-location-store.mjs";
import { createCalendarRelayService } from "./calendar-relay-service.mjs";
import { createPushSummarizer } from "./push-summarizer.mjs";
import { generateAutomaticChatTitle } from "./automatic-chat-title.mjs";
import { createRunnerWsLlmRelayIdentityIndex } from "./runner-ws-llm-relay-identity.mjs";
import {
  codexTurnEventMatches,
  isActiveCodexChild,
  executeCodexTurn,
  extractCodexAgentMessageText,
  getCodexTurnEventIdentity,
} from "./codex-turn-execution.mjs";
import { createCodexAppServerClient } from "./codex-app-server-client.mjs";
import { createLegacyOrchestratorRuntime } from "./orchestrator-runtime.mjs";
import { conditionalOrchestratorList, createVoiceOrchestratorService } from "./voice-orchestrator-service.mjs";
import { createVoiceConsultationService, consultationRoomSummary } from "./voice-consultation-service.mjs";
import { createCodexSessionChildrenObserver } from "./codex-session-children.mjs";
import { createStreamTtsSegments, TTS_SEGMENT_BOUNDARY } from "./stream-tts-segments.mjs";
import { convertTtsAudioToMp3 } from "./tts-audio.mjs";
import { createVoiceRequestBridge } from "./voice-request-bridge.mjs";
import { createCodexAuthService } from "./codex-auth-service.mjs";
import { createCodexAuthRuntime } from "./codex-auth-runtime.mjs";
import { createCodexUsageService, codexUsageFromWham, buildCodexStatusFromWham } from "./codex-usage-service.mjs";
import { createScheduledCodexTurnStarter } from "./codex-scheduled-turn.mjs";
import { createCodexScheduleService } from "./codex-schedule-service.mjs";
import { createAlarmHttpHandler } from "./alarm-http.mjs";
import { createCodexScheduleHttpHandler } from "./codex-schedule-http.mjs";
import { createSkiaBoardService } from "./skia-board-service.mjs";
import { createSkiaBoardHttpHandler } from "./skia-board-http.mjs";
import { createOrchestratorActivity } from "./orchestrator-activity.mjs";
import { createSkiaBoardIngest } from "./skia-board-ingest.mjs";
import { createApprovalPushService } from "./approval-push-service.mjs";
import { createPrivateRunnerAgentRuntime } from "./agent/agent-runtime.mjs";
import { codexMediaItems, projectCodexMediaForLegacy } from "./codex-media.mjs";
import { createCodexRawSessionOwnership } from "./agent/codex-raw-session-ownership.mjs";
import {
  createTurnCompletionNotifier,
  derivePushDirectoryTitle,
} from "./turn-completion-notification.mjs";
import { createGoogleCloudService } from "./google-cloud-service.mjs";
import { createGoogleCloudUsageLedger } from "./google-cloud-usage.mjs";
import { createGoogleCloudHttpHandler } from "./google-cloud-http.mjs";
import { MAX_FRAME_BYTES } from "./streaming-stt-protocol.mjs";
import { createStreamingSttHandler } from "./streaming-stt-handler.mjs";
import { createMacosStreamingSttHandler } from "./macos-streaming-stt.mjs";
import { createSttSettingsService, createSttSettingsHttpHandler } from "./stt-settings.mjs";
import { createCallerIdHttpHandler } from "./caller-id.mjs";
import { createSttCorrectionService, createSttCorrectionHttpHandler } from "./stt-correction.mjs";

const SERVER_FILE_PATH = fileURLToPath(import.meta.url);
const SERVER_DIR = path.dirname(SERVER_FILE_PATH);
const WORKSPACE_ROOT = path.resolve(SERVER_DIR, "../..");

const PORT = Number(process.env.PORT || process.env.RUNNER_PORT || 8788);
// Plain HTTP is reserved for the local Tunnel and CLI, regardless of old HOST settings.
const HOST = "127.0.0.1";
const RUNNER_TOKEN = process.env.RUNNER_TOKEN || "";
const RUNNER_MOCK = process.env.RUNNER_MOCK === "1";
const RUNNER_SKIP_SERVER_START = process.env.RUNNER_SKIP_SERVER_START === "1";
const CODEX_AUTH_STORE_DIR = path.resolve(process.env.CODEX_AUTH_STORE_DIR || "private_runner/logs/codex-auth");
const CODEX_BIN = String(process.env.CODEX_BIN || "codex").trim() || "codex";
const codexAuthService = createCodexAuthService({ rootDir: CODEX_AUTH_STORE_DIR, codexBin: CODEX_BIN,
  onRateLimits: async (accountId, update, options) => {
    await codexUsageService.observe(accountId, update, options);
    return codexUsageService.rateLimits(accountId);
  },
});
let codexAuthOwnerLockRelease = null;
let codexAuthOwnerLockReleased = false;
const releaseCodexAuthOwnerLock = async () => {
  const release = codexAuthOwnerLockRelease;
  if (!release || codexAuthOwnerLockReleased) return;
  codexAuthOwnerLockReleased = true;
  codexAuthOwnerLockRelease = null;
  await release();
};
const AGENT_CLAUDE_BINARY = String(process.env.AGENT_CLAUDE_BINARY || "claude").trim() || "claude";
const AGENT_PROCESS_EPOCH = randomUUID();
const RUNNER_WS_PATH = "/runner-ws";
const RUNNER_WS_CHANNELS = new Set(["agent", "llm", "tts", "relay", "control"]);
const RUNNER_WS_ENVELOPE_MAX_CHARS = 32 * 1024 * 1024;
const CODEX_WS_PROXY_UPSTREAM_URL = String(
  process.env.CODEX_WS_PROXY_UPSTREAM_URL || "ws://127.0.0.1:4500"
).trim();
const CODEX_WS_PROXY_UPSTREAM_TOKEN = String(process.env.CODEX_WS_PROXY_UPSTREAM_TOKEN || "").trim();
const OPENAI_CODEX_PROVIDER = "openai-codex";
const OPENAI_CODEX_ROUTE = "openai-codex-responses";
const OPENAI_CODEX_MODEL_REF = String(
  process.env.OPENAI_CODEX_MODEL || process.env.CODEX_MODEL || "openai-codex/gpt-5.4-mini"
).trim();
const OPENAI_CODEX_REASONING_EFFORT = String(
  process.env.OPENAI_CODEX_REASONING_EFFORT || process.env.CODEX_REASONING_EFFORT || "low"
).trim().toLowerCase();
const OPENAI_CODEX_RESPONSES_BASE_URL = (
  process.env.OPENAI_CODEX_RESPONSES_BASE_URL || "https://chatgpt.com/backend-api/codex"
).replace(/\/+$/, "");
const OPENAI_CODEX_INSTRUCTIONS = String(process.env.OPENAI_CODEX_INSTRUCTIONS || "").trim();
const OPENAI_CODEX_INSTRUCTIONS_FALLBACK = [
  "You are a coding assistant operating in file-tools mode.",
  "Follow this loop: observe -> small edit(apply_patch) -> verify -> diff -> finalize.",
  "Observe with list_dir/search_text/read_file_range, edit with apply_patch, verify with run_tests, and inspect changes with git_diff.",
  "Prefer minimal, precise edits and avoid broad or destructive commands.",
].join(" ");
const OPENAI_CODEX_OAUTH_PROFILE = String(process.env.OPENAI_CODEX_OAUTH_PROFILE || "default").trim();
const NEAR_UNLIMITED_TIMEOUT_MS = 24 * 60 * 60 * 1000; // 24h
const CODEX_CLI_STATUS_HTTP_TIMEOUT_MS = Math.max(
  1000,
  Number(process.env.CODEX_CLI_STATUS_HTTP_TIMEOUT_MS || 12000)
);
const CODEX_CLI_STATUS_CACHE_TTL_MS = Math.max(0, Number(process.env.CODEX_CLI_STATUS_CACHE_TTL_MS || 60000));
const CODEX_CLI_WHAM_USAGE_URL = String(
  process.env.CODEX_CLI_WHAM_USAGE_URL || "https://chatgpt.com/backend-api/wham/usage"
).trim();
const OPENAI_CODEX_TIMEOUT_MS = Number(
  process.env.OPENAI_CODEX_TIMEOUT_MS || process.env.CODEX_TIMEOUT_MS || NEAR_UNLIMITED_TIMEOUT_MS
);
const CODEX_QUEUE_WAIT_FOR_COMPACT_MAX_MS = Math.max(
  1000,
  Number(process.env.CODEX_QUEUE_WAIT_FOR_COMPACT_MAX_MS || 30000)
);
const OPENAI_CODEX_UPSTREAM_MAX_RETRIES = Math.max(
  0,
  Number(process.env.OPENAI_CODEX_UPSTREAM_MAX_RETRIES || 3)
);
const OPENAI_CODEX_UPSTREAM_RETRY_BASE_MS = Math.max(
  100,
  Number(process.env.OPENAI_CODEX_UPSTREAM_RETRY_BASE_MS || 700)
);
const OPENAI_CODEX_UPSTREAM_RETRY_MAX_MS = Math.max(
  OPENAI_CODEX_UPSTREAM_RETRY_BASE_MS,
  Number(process.env.OPENAI_CODEX_UPSTREAM_RETRY_MAX_MS || 4000)
);
const OPENAI_CODEX_TOKEN_REFRESH_SKEW_SEC = Number(process.env.OPENAI_CODEX_TOKEN_REFRESH_SKEW_SEC || 120);
const OPENAI_CODEX_ORIGINATOR = process.env.OPENAI_CODEX_ORIGINATOR || "bitty_private_runner";
const OPENAI_CODEX_VERSION = process.env.OPENAI_CODEX_VERSION || "runner/1";
const CLI_SESSION_META_ORIGINATOR = String(process.env.CLI_SESSION_META_ORIGINATOR || "codex-tui").trim() || "codex-tui";
const CLI_SESSION_META_SOURCE = String(process.env.CLI_SESSION_META_SOURCE || "cli").trim().toLowerCase() === "exec"
  ? "exec"
  : "cli";
const CLI_SESSION_META_VERSION = String(process.env.CLI_SESSION_META_VERSION || "0.125.0").trim() || "0.125.0";
const DEFAULT_CODEX_HOME = path.resolve(os.homedir(), ".codex");
const CODEX_HOME = path.resolve(process.env.CODEX_HOME || DEFAULT_CODEX_HOME);
const CODEX_AUTH_PATH = path.join(CODEX_HOME, "auth.json");
const CODEX_CLI_SESSIONS_DIR = path.resolve(
  process.env.CODEX_CLI_SESSIONS_DIR || path.join(os.homedir(), ".codex", "sessions")
);
const OPENAI_OAUTH_ISSUER = process.env.OPENAI_OAUTH_ISSUER || "https://auth.openai.com";
const OPENAI_OAUTH_TOKEN_URL = `${OPENAI_OAUTH_ISSUER.replace(/\/+$/, "")}/oauth/token`;
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || "";
const ELEVENLABS_API_BASE_URL = process.env.ELEVENLABS_API_BASE_URL || "https://api.elevenlabs.io";
const ELEVENLABS_TTS_MODEL = process.env.ELEVENLABS_TTS_MODEL || "eleven_multilingual_v2";
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || "JBFqnCBsd6RMkjVDRZzb";
const ELEVENLABS_OUTPUT_FORMAT = process.env.ELEVENLABS_OUTPUT_FORMAT || "mp3_44100_128";
const AIVISSPEECH_API_BASE_URL = process.env.AIVISSPEECH_API_BASE_URL || "http://127.0.0.1:10101";
const AIVISSPEECH_SPEAKER = String(process.env.AIVISSPEECH_SPEAKER || "").trim();
const AIVISSPEECH_APP_PATH = path.resolve(
  process.env.AIVISSPEECH_APP_PATH || "/Applications/AivisSpeech.app"
);
const AIVISSPEECH_READY_TIMEOUT_MS = Math.max(
  3000,
  Number(process.env.AIVISSPEECH_READY_TIMEOUT_MS || NEAR_UNLIMITED_TIMEOUT_MS)
);
const AIVISSPEECH_READY_POLL_MS = Math.max(
  200,
  Number(process.env.AIVISSPEECH_READY_POLL_MS || 700)
);
const TTS_PROVIDER_RAW = String(process.env.TTS_PROVIDER || "elevenlabs").trim().toLowerCase();
const GOOGLE_CLOUD_PROJECT_ID = String(process.env.GOOGLE_CLOUD_PROJECT_ID || "").trim();
const YOUTUBE_API_KEY = String(process.env.YOUTUBE_API_KEY || process.env.YOUTUBE_DATA_API_KEY || "").trim();
const GOOGLE_CLOUD_TTS_API_BASE_URL =
  process.env.GOOGLE_CLOUD_TTS_API_BASE_URL || "https://texttospeech.googleapis.com";
const GOOGLE_CLOUD_TTS_LANGUAGE_CODE = process.env.GOOGLE_CLOUD_TTS_LANGUAGE_CODE || "ja-JP";
const GOOGLE_CLOUD_TTS_VOICE_NAME = process.env.GOOGLE_CLOUD_TTS_VOICE_NAME || "ja-JP-Neural2-B";
const GOOGLE_CLOUD_TTS_AUDIO_ENCODING = process.env.GOOGLE_CLOUD_TTS_AUDIO_ENCODING || "MP3";
const MAX_WORKSPACE_UPLOAD_BYTES = Number(
  process.env.MAX_WORKSPACE_UPLOAD_BYTES || 25 * 1024 * 1024
);
const MAX_TTS_CHARS = Number(process.env.MAX_TTS_CHARS || 5000);
const STREAM_TTS_MAX_CHARS = Math.max(
  1000,
  Number(process.env.STREAM_TTS_MAX_CHARS || 50000)
);
const STREAM_TTS_EST_BASE_CHARS_PER_SEC = Math.max(
  1,
  Number(process.env.STREAM_TTS_EST_BASE_CHARS_PER_SEC || 7.5)
);
const TTS_FETCH_TIMEOUT_MS = Math.max(
  1000,
  Number(process.env.TTS_FETCH_TIMEOUT_MS || 30000)
);
const TTS_MEDIA_DIR = path.resolve(
  WORKSPACE_ROOT,
  process.env.TTS_MEDIA_DIR || "private_runner/.cache/tts-media"
);
const TTS_MEDIA_TTL_MS = Math.max(
  10000,
  Number(process.env.TTS_MEDIA_TTL_MS || 10 * 60 * 1000)
);
const TTS_MEDIA_SWEEP_INTERVAL_MS = Math.max(
  5000,
  Number(process.env.TTS_MEDIA_SWEEP_INTERVAL_MS || 60 * 1000)
);
const TTS_MEDIA_MAX_ENTRIES = Math.max(
  16,
  Number(process.env.TTS_MEDIA_MAX_ENTRIES || 512)
);
const RUNNER_LOG_REQUESTS = process.env.RUNNER_LOG_REQUESTS !== "0";
const SUPPORTED_TTS_PROVIDERS = new Set(["elevenlabs", "google", "aivisspeech"]);
const TTS_PROVIDER = SUPPORTED_TTS_PROVIDERS.has(TTS_PROVIDER_RAW) ? TTS_PROVIDER_RAW : "elevenlabs";
const googleCloudService = createGoogleCloudService({ initialProjectId: GOOGLE_CLOUD_PROJECT_ID });
const googleCloudUsageLedger = createGoogleCloudUsageLedger({
  filePath: path.join(googleCloudService.authDir, "usage.json"),
  getLimitMinutes: async () => (await googleCloudService.getSettings()).monthlyLimitMinutes,
});
const sttSettings = createSttSettingsService({ filePath: path.join(WORKSPACE_ROOT, "private_runner/logs/stt-settings.json") });
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const DEFAULT_LLM_FILE_ROOT = path.resolve(WORKSPACE_ROOT, process.env.LLM_FILE_ROOT || "llm_root");
const DEFAULT_LLM_FILE_ROOT_RELATIVE = toUnixPath(path.relative(WORKSPACE_ROOT, DEFAULT_LLM_FILE_ROOT)) || ".";
const LLM_FILE_MAX_READ_BYTES = Number(process.env.LLM_FILE_MAX_READ_BYTES || 65536);
const LLM_FILE_DEFAULT_READ_BYTES = Number(process.env.LLM_FILE_DEFAULT_READ_BYTES || 8192);
const CLIENT_FILE_CONTENT_MAX_BYTES = 5 * 1024 * 1024;
const LLM_FILE_MAX_READ_LINES = Math.max(1, Number(process.env.LLM_FILE_MAX_READ_LINES || 400));
let codexCliStatusCache = {
  authId: "",
  fetchedAtMs: 0,
  snapshot: null,
};
const LLM_FILE_MAX_FIND_RESULTS = Number(process.env.LLM_FILE_MAX_FIND_RESULTS || 500);
const LLM_FILE_MAX_SEARCH_RESULTS = Number(process.env.LLM_FILE_MAX_SEARCH_RESULTS || 200);
const LLM_FILE_MAX_SCAN_FILES = Number(process.env.LLM_FILE_MAX_SCAN_FILES || 5000);
const DIRECTORY_EXPLORER_MAX_ENTRIES = Number(process.env.DIRECTORY_EXPLORER_MAX_ENTRIES || 500);
const SCRIPT_EXEC_TIMEOUT_MS_DEFAULT = 2 * 60 * 1000;
const SCRIPT_EXEC_TIMEOUT_MS_MAX = 10 * 60 * 1000;
const SCRIPT_JOB_MAX_STORED = Math.max(10, Number(process.env.SCRIPT_JOB_MAX_STORED || 120));
const SCRIPT_JOB_KILL_GRACE_MS = Math.max(200, Number(process.env.SCRIPT_JOB_KILL_GRACE_MS || 700));
const LLM_FILE_MAX_EDIT_FILE_BYTES = Number(process.env.LLM_FILE_MAX_EDIT_FILE_BYTES || 2 * 1024 * 1024);
const LLM_FILE_ENABLE_LEGACY_WRITE_TOOLS = String(process.env.LLM_FILE_ENABLE_LEGACY_WRITE_TOOLS || "0").trim() === "1";
const LLM_EXECUTION_SESSION_ID_MAX_CHARS = 120;
const LLM_REQUEST_LOG_ENABLED = process.env.LLM_REQUEST_LOG_ENABLED !== "0";
const LLM_REQUEST_LOG_DIR = path.resolve(
  WORKSPACE_ROOT,
  process.env.LLM_REQUEST_LOG_DIR || "private_runner/logs/llm_request_payloads"
);
const RUNNER_SESSION_STARTED_AT = new Date();
const RUNNER_SESSION_STAMP = formatDateForFilename(RUNNER_SESSION_STARTED_AT);
const llmRequestLogWriter = createRuntimeLogWriter({ directory: LLM_REQUEST_LOG_DIR, stamp: RUNNER_SESSION_STAMP,
  maxFiles: process.env.LLM_REQUEST_LOG_MAX_FILES, sessionStartedAt: RUNNER_SESSION_STARTED_AT });
const CLIENT_APP_LOG_DIR = path.resolve(
  WORKSPACE_ROOT,
  process.env.CLIENT_APP_LOG_DIR || "private_runner/logs/client_auto_logs"
);
const clientAppLogWriter = createRuntimeLogWriter({
  directory: CLIENT_APP_LOG_DIR, stamp: RUNNER_SESSION_STAMP, maxFiles: process.env.CLIENT_APP_LOG_MAX_FILES,
});
const CLIENT_APP_LOG_SESSION_DIAG_DETAIL_ENABLED = (
  String(process.env.CLIENT_APP_LOG_SESSION_DIAG_DETAIL_ENABLED || "0").trim() === "1"
);
const workspaceFilesService = createWorkspaceFilesService({
  workspaceRoot: WORKSPACE_ROOT,
  maxUploadBytes: MAX_WORKSPACE_UPLOAD_BYTES,
  maxTextFileBytes: CLIENT_FILE_CONTENT_MAX_BYTES,
});
const CODEX_WS_PROXY_DEBUG_LOG_DIR = path.resolve(
  WORKSPACE_ROOT,
  process.env.CODEX_WS_PROXY_DEBUG_LOG_DIR || "private_runner/logs/codex_ws_proxy"
);
const codexWsProxyDebugLogWriter = createRuntimeLogWriter({ directory: CODEX_WS_PROXY_DEBUG_LOG_DIR,
  stamp: RUNNER_SESSION_STAMP, maxFiles: process.env.CODEX_WS_PROXY_DEBUG_LOG_MAX_FILES });
const CODEX_WS_PROXY_DEBUG_BUFFER_MAX = Math.max(
  50,
  Number(process.env.CODEX_WS_PROXY_DEBUG_BUFFER_MAX || 500)
);
const CODEX_WS_RELAY_EVENT_MAX = Math.max(
  100,
  Number(process.env.CODEX_WS_RELAY_EVENT_MAX || 6000)
);
const CODEX_WS_MAX_PAYLOAD_BYTES = 100 * 1024 * 1024;
const CODEX_WS_RELAY_IDLE_TTL_MS = Math.max(
  10000,
  Number(process.env.CODEX_WS_RELAY_IDLE_TTL_MS || 30 * 60 * 1000)
);
const CODEX_WS_RELAY_COMPLETED_TTL_MS = Math.max(
  5000,
  Number(process.env.CODEX_WS_RELAY_COMPLETED_TTL_MS || 60 * 1000)
);
const CODEX_WS_RELAY_MAX_ACTIVE = Math.max(
  8,
  Number(process.env.CODEX_WS_RELAY_MAX_ACTIVE || 64)
);
const CLIENT_APP_LOG_MAX_EVENTS_PER_REQUEST = Math.max(
  1,
  Number(process.env.CLIENT_APP_LOG_MAX_EVENTS_PER_REQUEST || 200)
);
const CLIENT_APP_LOG_MAX_EVENT_NAME_CHARS = Math.max(
  24,
  Number(process.env.CLIENT_APP_LOG_MAX_EVENT_NAME_CHARS || 80)
);
const CLIENT_APP_LOG_MAX_STRING_CHARS = Math.max(
  64,
  Number(process.env.CLIENT_APP_LOG_MAX_STRING_CHARS || 1200)
);
const CLIENT_APP_LOG_SEND_TRACE_EVENTS = new Set([
  "chat_composer_primary_button_pressed",
  "chat_composer_send_action_dispatched",
  "reply_send_requested",
  "reply_send_dispatch_to_guard",
  "reply_send_guard_enter",
  "reply_send_guard_queued_after_session_restore",
  "reply_send_guard_blocked_missing_panel_snapshot",
  "reply_send_guard_blocked_missing_panel_session_snapshot",
  "reply_send_guard_dispatch_panel_snapshot",
  "reply_send_guard_blocked_session_alignment_failed",
  "reply_send_guard_blocked_missing_session_id",
  "reply_send_guard_unverified_session_restore_start",
  "reply_send_guard_unverified_session_restore_failed",
  "reply_send_guard_dispatch_main",
  "reply_http_send_skipped",
  "reply_http_request_start",
]);
const LLM_FILE_SKIP_SCAN_DIRS = new Set([".git", "node_modules", ".expo"]);
const LLM_FILE_GLOB_MATCHER_VERSION = "glob-v2";
const LLM_JOB_RESULT_TTL_MS = Math.max(60000, Number(process.env.LLM_JOB_RESULT_TTL_MS || 86400000));
const LLM_JOB_MAX_ACTIVE = Math.max(1, Number(process.env.LLM_JOB_MAX_ACTIVE || 3));
const LLM_JOB_MAX_STORED = Math.max(10, Number(process.env.LLM_JOB_MAX_STORED || 50));
const LLM_JOB_EVENT_MAX = Math.max(100, Number(process.env.LLM_JOB_EVENT_MAX || 5000));
const LLM_JOB_SESSION_ACTIVE_POLICY = String(
  process.env.LLM_JOB_SESSION_ACTIVE_POLICY || "cancel_and_replace"
).trim().toLowerCase();
const LLM_JOB_CLIENT_REQUEST_ID_MAX_CHARS = 120;
const RUNNER_WS_TTS_OPERATION_TTL_MS = Math.max(
  60000,
  Number(process.env.RUNNER_WS_TTS_OPERATION_TTL_MS || 30 * 60 * 1000)
);
const RUNNER_WS_TTS_OPERATION_MAX_ENTRIES = Math.max(
  16,
  Number(process.env.RUNNER_WS_TTS_OPERATION_MAX_ENTRIES || 512)
);
const RUNNER_WS_LLM_OPERATION_TTL_MS = Math.max(
  60000,
  Number(process.env.RUNNER_WS_LLM_OPERATION_TTL_MS || 30 * 60 * 1000)
);
const RUNNER_WS_LLM_OPERATION_MAX_ENTRIES = Math.max(
  16,
  Number(process.env.RUNNER_WS_LLM_OPERATION_MAX_ENTRIES || 512)
);
const COMMAND_EXEC_BIN_DIR = path.resolve(
  WORKSPACE_ROOT,
  process.env.COMMAND_EXEC_BIN_DIR || "private_runner/bin"
);
const COMMAND_APPROVAL_POLICY_PATH = path.resolve(
  WORKSPACE_ROOT,
  process.env.COMMAND_APPROVAL_POLICY_PATH || "private_runner/command_approval_policy.json"
);
const DEFAULT_SANDBOXED_COMMANDS = [
  "git",
  "npm",
  "pnpm",
  "yarn",
  "node",
  "python",
  "python3",
  "npx",
  "toolrun",
  "firebase",
  "which",
  "pytest",
  "go",
  "cargo",
  "make",
  "ls",
  "cat",
  "rg",
  "sed",
  "awk",
  "head",
  "tail",
  "wc",
  "echo",
];
const SANDBOXED_RUN_ALLOWED_COMMANDS = new Set(
  String(process.env.SANDBOXED_RUN_ALLOWED_COMMANDS || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
);
if (SANDBOXED_RUN_ALLOWED_COMMANDS.size === 0) {
  for (const command of DEFAULT_SANDBOXED_COMMANDS) {
    SANDBOXED_RUN_ALLOWED_COMMANDS.add(command);
  }
}
const SANDBOXED_RUN_DENY_COMMANDS = new Set([
  "rm",
  "rmdir",
  "mv",
  "dd",
  "mkfs",
  "mount",
  "umount",
  "shutdown",
  "reboot",
  "halt",
  "sudo",
  "su",
  "chmod",
  "chown",
  "kill",
  "killall",
  "pkill",
  "ssh",
  "scp",
  "curl",
  "wget",
]);
const SANDBOXED_RUN_DEFAULT_TIMEOUT_MS = Math.max(
  1000,
  Number(process.env.SANDBOXED_RUN_DEFAULT_TIMEOUT_MS || NEAR_UNLIMITED_TIMEOUT_MS)
);
const SANDBOXED_RUN_MAX_TIMEOUT_MS = Math.max(
  SANDBOXED_RUN_DEFAULT_TIMEOUT_MS,
  Number(process.env.SANDBOXED_RUN_MAX_TIMEOUT_MS || NEAR_UNLIMITED_TIMEOUT_MS)
);
const SANDBOXED_RUN_MAX_ARGS = Math.max(1, Number(process.env.SANDBOXED_RUN_MAX_ARGS || 64));
const SANDBOXED_RUN_MAX_ARG_LENGTH = Math.max(8, Number(process.env.SANDBOXED_RUN_MAX_ARG_LENGTH || 4000));
const SANDBOXED_RUN_MAX_OUTPUT_BYTES = Math.max(1024, Number(process.env.SANDBOXED_RUN_MAX_OUTPUT_BYTES || 65536));
const SANDBOXED_RUN_AUTO_APPROVE_COMMANDS = new Set(
  String(process.env.SANDBOXED_RUN_AUTO_APPROVE_COMMANDS || "which")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
);
const TOOL_APPROVAL_CACHE_MAX_SESSIONS = Math.max(
  1,
  Number(process.env.TOOL_APPROVAL_CACHE_MAX_SESSIONS || 200)
);
const RUN_TESTS_DEFAULT_TIMEOUT_MS = Math.max(
  1000,
  Number(process.env.RUN_TESTS_DEFAULT_TIMEOUT_MS || NEAR_UNLIMITED_TIMEOUT_MS)
);
const RUN_TESTS_MAX_TIMEOUT_MS = Math.max(
  RUN_TESTS_DEFAULT_TIMEOUT_MS,
  Number(process.env.RUN_TESTS_MAX_TIMEOUT_MS || NEAR_UNLIMITED_TIMEOUT_MS)
);
const SESSION_ROOT_BINDING_ENABLED = String(process.env.SESSION_ROOT_BINDING_ENABLED || "0").trim() !== "0";
const ACP_SESSION_STORE_PATH = path.resolve(
  WORKSPACE_ROOT,
  process.env.ACP_SESSION_STORE_PATH || "private_runner/logs/acp_sessions.json"
);
const CLI_SESSION_INDEX_PATH = path.resolve(
  WORKSPACE_ROOT,
  process.env.CLI_SESSION_INDEX_PATH || "private_runner/logs/cli_sessions_index.json"
);
// PUSH notifications (APNs). Unset APNS_KEY_PATH/APNS_KEY_ID/APPLE_TEAM_ID disables the
// feature entirely (registration endpoints and the turn-completed hook become no-ops)
// so an unconfigured runner behaves exactly as before this feature existed.
const APNS_KEY_PATH = String(process.env.APNS_KEY_PATH || "").trim();
const APNS_KEY_ID = String(process.env.APNS_KEY_ID || "").trim();
const APPLE_TEAM_ID = String(process.env.APPLE_TEAM_ID || "").trim();
const APNS_TOPIC = String(process.env.APNS_TOPIC || "app.bitty.mobile").trim();
const APNS_ENV = String(process.env.APNS_ENV || "sandbox").trim().toLowerCase() === "production"
  ? "production"
  : "sandbox";
const PUSH_DEVICE_STORE_PATH = path.resolve(
  WORKSPACE_ROOT,
  process.env.PUSH_DEVICE_STORE_PATH || "private_runner/logs/push_devices.json"
);
const LEGACY_LOCATION_SCHEDULE_STORE_PATH = path.resolve(
  WORKSPACE_ROOT,
  process.env.LOCATION_SCHEDULE_STORE_PATH || "private_runner/logs/location_schedules.json"
);
const CLIENT_STATE_STORE_PATH = path.resolve(
  WORKSPACE_ROOT,
  process.env.CLIENT_STATE_STORE_PATH || "private_runner/logs/client_state.json"
);
const mediaService = createChatMediaStore({ directory: process.env.BITTY_MEDIA_DIRECTORY,
  generatedDirectory: path.join(CODEX_HOME, "generated_images") });
const clientStateStore = createClientStateStore(CLIENT_STATE_STORE_PATH, {
  mediaStore: mediaService, ownerSubjectId: () => runnerLoginService.ownerSubjectId,
});
const ALARM_STORE_PATH = path.resolve(WORKSPACE_ROOT, "private_runner/logs/alarms.json");
const SKIA_BOARD_STORE_PATH = path.resolve(
  WORKSPACE_ROOT,
  process.env.SKIA_BOARD_STORE_PATH || "private_runner/logs/skia_board_state.json"
);
const CODEX_SCHEDULE_DEFINITIONS_PATH = path.resolve(
  WORKSPACE_ROOT,
  "private_runner/logs/codex_schedules.json"
);
const CODEX_SCHEDULE_RUNTIME_PATH = path.resolve(
  WORKSPACE_ROOT,
  "private_runner/logs/codex_schedule_runtime.json"
);
const PUSH_SUMMARY_MODEL_REF = String(process.env.PUSH_SUMMARY_MODEL || "openai-codex/gpt-5.6-luna").trim();
const PUSH_ENABLED = Boolean(APNS_KEY_PATH && APNS_KEY_ID && APPLE_TEAM_ID);
const SESSIONS_LIST_MAX_LIMIT = Math.max(10, Number(process.env.SESSIONS_LIST_MAX_LIMIT || 500));
const SESSIONS_LIST_DEFAULT_LIMIT = Math.max(
  1,
  Math.min(SESSIONS_LIST_MAX_LIMIT, Number(process.env.SESSIONS_LIST_DEFAULT_LIMIT || 200))
);
const SESSION_READ_BODY_MAX_BYTES = 32 * 1024;
const SESSION_MESSAGES_PAGE_SIZE = 20;
const SESSION_ROLLOUT_MAX_READ_BYTES = Math.max(
  128 * 1024,
  Number(process.env.SESSION_ROLLOUT_MAX_READ_BYTES || 8 * 1024 * 1024)
);
const SESSION_SUMMARY_HEAD_MAX_READ_BYTES = Math.max(
  64 * 1024,
  Number(process.env.SESSION_SUMMARY_HEAD_MAX_READ_BYTES || 512 * 1024)
);
const SESSION_SUMMARY_TAIL_MAX_READ_BYTES = Math.max(
  64 * 1024,
  Number(process.env.SESSION_SUMMARY_TAIL_MAX_READ_BYTES || 512 * 1024)
);
let commandApprovalPolicyCache = null;
let commandApprovalPolicyCacheSignature = "";
let commandApprovalPolicyLastWarning = "";
const CLI_SESSION_INDEX_REFRESH_MIN_INTERVAL_MS = Math.max(
  500,
  Number(process.env.CLI_SESSION_INDEX_REFRESH_MIN_INTERVAL_MS || 5000)
);
const codexWsProxyDebugBuffer = [];
let aivisSpeechBootPromise = null;
let ttsMediaDirReadyPromise = null;
let ttsMediaSweepTimer = null;
let ttsMediaSweepInFlight = false;
const ttsMediaEntries = new Map();
const toolApprovedKeysBySessionId = new Map();
const llmJobsById = new Map();
const llmJobOrder = [];
const runnerWsTtsJobIdByOperationId = new Map();
const scriptJobsById = new Map();
const scriptJobOrder = [];
const codexQueuedTurnsById = new Map();
const codexQueuedTurnOrder = [];
const codexRunningTurnByThreadId = new Map();
const codexCompactByThreadId = new Map();
const codexQueueDrainTimerByThreadId = new Map();
if (TTS_PROVIDER_RAW && TTS_PROVIDER_RAW !== TTS_PROVIDER) {
  console.warn(`[config] invalid TTS_PROVIDER=${TTS_PROVIDER_RAW}, fallback=${TTS_PROVIDER}`);
}

function makeApiError(status, error, message, extra = {}) {
  const err = new Error(String(message || error || "api_error"));
  err.apiStatus = Number(status) || 500;
  err.apiPayload = {
    error: String(error || "api_error"),
    ...(message ? { message: String(message) } : {}),
    ...(extra && typeof extra === "object" ? extra : {}),
  };
  return err;
}

function isApiError(err) {
  return Boolean(
    err &&
    typeof err === "object" &&
    Number.isFinite(Number(err.apiStatus)) &&
    err.apiPayload &&
    typeof err.apiPayload === "object"
  );
}

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

function writeJsonRequestError(res, err, fallbackError) {
  if (["authentication_required", "reauthentication_required"].includes(err?.code)) return json(res, err.status, { error: err.code });
  if (isApiError(err)) return json(res, err.apiStatus, err.apiPayload);
  const message = errorMessage(err);
  if (err instanceof SyntaxError || message === "request body is too large") {
    return json(res, 400, {
      error: message === "request body is too large" ? "request_body_too_large" : "invalid_json",
      message,
    });
  }
  return json(res, 500, { error: fallbackError, message });
}

function formatDateForFilename(date = new Date()) {
  const y = String(date.getFullYear()).padStart(4, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${y}${m}${d}_${hh}${mm}${ss}_${ms}`;
}

function isOpenAICodexRetryableStatus(status) {
  const code = Number(status || 0);
  return code === 408 || code === 409 || code === 425 || code === 429 || code === 500 || code === 502 || code === 503 || code === 504;
}

function isOpenAICodexRetryableMessage(message) {
  const s = String(message || "").toLowerCase();
  if (!s) return false;
  const hints = [
    "openai-codex responses failed (429)",
    "openai-codex responses failed (500)",
    "openai-codex responses failed (502)",
    "openai-codex responses failed (503)",
    "openai-codex responses failed (504)",
    "openai-codex responses returned empty body",
    "failed to parse openai-codex response payload",
    "upstream connect error",
    "connection refused",
    "remote connection failure",
    "transport failure",
    "delayed connect error",
    "fetch failed",
    "socket hang up",
    "econnreset",
    "etimedout",
    "timeout",
    "abort",
    "network",
    "temporarily unavailable",
  ];
  return hints.some((hint) => s.includes(hint));
}

function openAICodexRetryDelayMs(nextAttemptIndex) {
  const n = Math.max(1, Number(nextAttemptIndex || 1));
  const raw = OPENAI_CODEX_UPSTREAM_RETRY_BASE_MS * (2 ** (n - 1));
  const capped = Math.min(OPENAI_CODEX_UPSTREAM_RETRY_MAX_MS, raw);
  const jitter = 0.85 + Math.random() * 0.3;
  return Math.max(100, Math.round(capped * jitter));
}

async function waitForOpenAICodexRetry(reason, nextAttemptIndex, opts = {}) {
  const max = OPENAI_CODEX_UPSTREAM_MAX_RETRIES;
  const delayMs = openAICodexRetryDelayMs(nextAttemptIndex);
  if (RUNNER_LOG_REQUESTS) {
    console.warn(
      `[openai-codex] transient upstream failure: ${String(reason || "-")} (retry ${nextAttemptIndex}/${max} in ${delayMs}ms)`
    );
  }
  if (opts.signal?.aborted) return false;
  await sleep(delayMs);
  if (opts.signal?.aborted) return false;
  return true;
}

function isCodexAuthErrorMessage(message) {
  const s = String(message || "").toLowerCase();
  if (!s) return false;
  const hints = [
    "codex login",
    "not logged in",
    "unauthorized",
    "authentication",
    "oauth",
    "refresh token",
    "access token",
    "token exchange",
    "token",
    "401",
    "403",
    "auth.json",
    "oauth profile",
  ];
  return hints.some((hint) => s.includes(hint));
}

function codexAuthHelp() {
  return [
    "Runner host で `codex login` を実行し、ブラウザ OAuth (Authorization Code + PKCE) を完了してください。",
    "通常は localhost callback (例: 127.0.0.1) で完了します。",
    "headless/remote などで callback を受けられない場合は、CLI が求める redirect URL か code を貼り戻して完了してください。",
    "`codex login status` でログイン状態を確認できます。",
  ];
}

function parseOpenAICodexModelRef(rawModelRef) {
  const modelRef = String(rawModelRef || "").trim();
  if (!modelRef) {
    throw new Error("OPENAI_CODEX_MODEL is required (example: openai-codex/gpt-5.4-mini)");
  }
  const hasProviderPrefix = modelRef.includes("/");
  if (!hasProviderPrefix) {
    return {
      modelRef: `${OPENAI_CODEX_PROVIDER}/${modelRef}`,
      model: modelRef,
      provider: OPENAI_CODEX_PROVIDER,
    };
  }

  const [provider, model] = modelRef.split("/", 2);
  if (provider !== OPENAI_CODEX_PROVIDER || !model) {
    throw new Error(
      `OPENAI_CODEX_MODEL must be "<model>" or "${OPENAI_CODEX_PROVIDER}/<model>" (received: ${modelRef})`
    );
  }
  return {
    modelRef: `${provider}/${model}`,
    model,
    provider,
  };
}

const OPENAI_CODEX_MODEL_INFO = parseOpenAICodexModelRef(OPENAI_CODEX_MODEL_REF);
const OPENAI_CODEX_DEFAULT_REASONING_EFFORT = normalizeReasoningEffort(OPENAI_CODEX_REASONING_EFFORT);
function decodeJwtPayload(token) {
  const raw = String(token || "").trim();
  const parts = raw.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = Buffer.from(parts[1], "base64url").toString("utf8");
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function resolveClientId(tokens = {}) {
  const accessPayload = decodeJwtPayload(tokens.access_token);
  if (typeof accessPayload?.client_id === "string" && accessPayload.client_id) {
    return accessPayload.client_id;
  }
  const idPayload = decodeJwtPayload(tokens.id_token);
  const aud = idPayload?.aud;
  if (Array.isArray(aud) && typeof aud[0] === "string" && aud[0]) {
    return aud[0];
  }
  if (typeof aud === "string" && aud) {
    return aud;
  }
  return "";
}

function resolveAccountId(tokens = {}) {
  if (tokens.account_id) return String(tokens.account_id);
  const accessPayload = decodeJwtPayload(tokens.access_token);
  const auth = accessPayload?.["https://api.openai.com/auth"];
  if (auth && typeof auth === "object" && typeof auth.chatgpt_account_id === "string") {
    return auth.chatgpt_account_id;
  }
  return "";
}

function isTokenExpiringSoon(accessToken, skewSec = OPENAI_CODEX_TOKEN_REFRESH_SKEW_SEC) {
  const payload = decodeJwtPayload(accessToken);
  const exp = Number(payload?.exp || 0);
  if (!exp) return true;
  const nowSec = Math.floor(Date.now() / 1000);
  return nowSec >= exp - Math.max(30, Number(skewSec) || 0);
}

async function readOAuthAuthJson() {
  let raw;
  try {
    raw = await fs.readFile(CODEX_AUTH_PATH, "utf8");
  } catch (err) {
    throw new Error(
      `OAuth profile is missing. run 'codex login' with CODEX_HOME=${CODEX_HOME} (${err instanceof Error ? err.message : String(err)})`
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`auth.json is invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return parsed;
}

function resolveOAuthProfileRecord(authJson, profileName = OPENAI_CODEX_OAUTH_PROFILE) {
  const normalized = String(profileName || "default").trim();
  if (authJson?.profiles && typeof authJson.profiles === "object") {
    const profileKey = normalized || "default";
    const record = authJson.profiles[profileKey];
    if (!record || typeof record !== "object") {
      throw new Error(`OAuth profile not found in auth.json: ${profileKey}`);
    }
    return {
      key: profileKey,
      record,
      setRecord(nextRecord) {
        authJson.profiles[profileKey] = nextRecord;
      },
    };
  }
  return {
    key: normalized || "default",
    record: authJson,
    setRecord(nextRecord) {
      Object.keys(authJson).forEach((k) => delete authJson[k]);
      Object.assign(authJson, nextRecord);
    },
  };
}

let oauthRefreshInFlight = null;

async function refreshNativeOAuthTokens({ force = false } = {}) {
  if (oauthRefreshInFlight) return oauthRefreshInFlight;
  oauthRefreshInFlight = (async () => {
    const authJson = await readOAuthAuthJson();
    const profile = resolveOAuthProfileRecord(authJson);
    const currentRecord = profile.record && typeof profile.record === "object" ? profile.record : {};
    const currentTokens = currentRecord.tokens && typeof currentRecord.tokens === "object"
      ? currentRecord.tokens
      : {};
    const refreshToken = String(currentTokens.refresh_token || "").trim();
    if (!refreshToken) {
      throw new Error("refresh_token is missing in OAuth profile");
    }

    if (!force && !isTokenExpiringSoon(currentTokens.access_token)) {
      const accountId = resolveAccountId(currentTokens);
      if (!accountId) {
        throw new Error("chatgpt account id is missing in OAuth profile");
      }
      return {
        accessToken: String(currentTokens.access_token || ""),
        accountId,
      };
    }

    const body = new URLSearchParams();
    body.set("grant_type", "refresh_token");
    body.set("refresh_token", refreshToken);
    const clientId = resolveClientId(currentTokens);
    if (clientId) {
      body.set("client_id", clientId);
    }

    const response = await fetch(OPENAI_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    const raw = await response.text().catch(() => "");
    if (!response.ok) {
      throw new Error(`oauth token refresh failed (${response.status}): ${raw}`);
    }

    let tokenResult;
    try {
      tokenResult = JSON.parse(raw);
    } catch {
      throw new Error("oauth token refresh returned non-JSON response");
    }

    const nextTokens = {
      ...currentTokens,
      access_token: String(tokenResult?.access_token || ""),
      refresh_token: String(tokenResult?.refresh_token || refreshToken),
      id_token: String(tokenResult?.id_token || currentTokens.id_token || ""),
      account_id: String(currentTokens.account_id || ""),
    };

    if (!nextTokens.access_token) {
      throw new Error("oauth token refresh returned empty access_token");
    }
    nextTokens.account_id = resolveAccountId(nextTokens);
    if (!nextTokens.account_id) {
      throw new Error("oauth token refresh returned token without chatgpt_account_id");
    }

    const nextRecord = {
      ...currentRecord,
      tokens: nextTokens,
      last_refresh: new Date().toISOString(),
    };
    profile.setRecord(nextRecord);
    if (authJson === profile.record) {
      authJson.last_refresh = nextRecord.last_refresh;
    }
    await fs.writeFile(CODEX_AUTH_PATH, `${JSON.stringify(authJson, null, 2)}\n`, "utf8");

    return {
      accessToken: nextTokens.access_token,
      accountId: nextTokens.account_id,
    };
  })();

  try {
    return await oauthRefreshInFlight;
  } finally {
    oauthRefreshInFlight = null;
  }
}

async function resolveCodexResponseAuth({ forceRefresh = false } = {}) {
  const snapshot = await codexAuthService.snapshot();
  if (snapshot.profiles.length > 0) {
    if (!snapshot.activeAuthId) throw new Error("active auth profile unavailable");
    const payload = await codexAuthService.externalTokenPayload(snapshot.activeAuthId, { forceRefresh });
    return { accessToken: payload.accessToken, accountId: payload.chatgptAccountId };
  }
  return refreshNativeOAuthTokens({ force: forceRefresh });
}

async function withCodexAuthLease(operation) {
  const release = await codexAuthService.acquireLease();
  try {
    return await operation();
  } finally {
    release();
  }
}

function normalizeReasoningEffort(raw, opts = {}) {
  const warnInvalid = opts.warnInvalid !== false;
  const value = String(raw || "").trim().toLowerCase();
  if (!value) return "";
  if (value === "minimal") return "low";
  if (value === "none" || value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max" || value === "ultra") {
    return value;
  }
  if (warnInvalid) {
    console.warn(`[config] invalid OPENAI_CODEX_REASONING_EFFORT=${value}, ignored`);
  }
  return "";
}

function resolveCodexRequestOptions(rawModelRef, rawReasoningEffort) {
  const modelRefInput = String(rawModelRef || "").trim();
  const modelInfo = modelRefInput ? parseOpenAICodexModelRef(modelRefInput) : OPENAI_CODEX_MODEL_INFO;
  const reasoningInput = String(rawReasoningEffort || "").trim();
  if (!reasoningInput) {
    return {
      modelInfo,
      reasoningEffort: OPENAI_CODEX_DEFAULT_REASONING_EFFORT,
    };
  }
  const normalizedReasoning = normalizeReasoningEffort(reasoningInput, { warnInvalid: false });
  if (!normalizedReasoning) {
    throw new Error("reasoningEffort must be one of: none, low, medium, high, xhigh, max, ultra");
  }
  return {
    modelInfo,
    reasoningEffort: normalizedReasoning,
  };
}

function normalizeLlmExecutionSessionId(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (value.length > LLM_EXECUTION_SESSION_ID_MAX_CHARS) {
    throw makeApiError(400, "invalid_session_id", "", {
      max: LLM_EXECUTION_SESSION_ID_MAX_CHARS,
    });
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw makeApiError(400, "invalid_session_id", "sessionId contains unsupported characters");
  }
  return value;
}

function generateLlmExecutionSessionId(date = new Date()) {
  const dateMs = Number(date instanceof Date ? date.getTime() : Date.now());
  const safeMs = Number.isFinite(dateMs) && dateMs > 0 ? Math.floor(dateMs) : Date.now();
  const tsHex = safeMs.toString(16).padStart(12, "0").slice(-12);
  const randomHex = randomBytes(10).toString("hex");
  const randPart1 = randomHex.slice(0, 3);
  const randPart2Raw = Number.parseInt(randomHex.slice(3, 7), 16);
  const randPart2 = ((Number.isFinite(randPart2Raw) ? randPart2Raw : 0) & 0x3fff) | 0x8000;
  const randPart3 = randomHex.slice(7, 19).padEnd(12, "0");
  return `${tsHex.slice(0, 8)}-${tsHex.slice(8, 12)}-7${randPart1}-${randPart2
    .toString(16)
    .padStart(4, "0")}-${randPart3}`;
}

function normalizeSessionRootRelativePath(rawRootRelativePath) {
  const value = toUnixPath(String(rawRootRelativePath || "").trim());
  return value || ".";
}

function normalizeSessionUpdatedAt(rawUpdatedAt) {
  const value = String(rawUpdatedAt || "").trim();
  if (!value) return "";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toISOString();
}

const {
  agentSessionActivityStore, acquireAgentSessionLease,
  approveAgentWorkspace,
  bindAgentSession,
  bindSessionToRootDir,
  claimAgentOperation,
  completeAgentOperation,
  inspectAgentOperation,
  getAcpSessionStoreStats,
  getAgentModelInfo,
  setAgentModelInfo,
  getAgentSessionBinding,
  getAgentSessionMode,
  handoffAgentSessionMode,
  setAgentSessionSettings,
  listAgentWorkspaces,
  listAcpSessionsForDirectories,
  listAcpSessionsForDirectory,
  markAcpDirectoryRead,
  markAcpSessionsRead,
  migrateAcpSessionDirectoryIdentity,
  revokeAgentWorkspace,
  settleAgentSessionLease,
  updateAgentSessionLeaseIdentity,
} = createLlmAcpSessionStore({
  acpSessionStorePath: ACP_SESSION_STORE_PATH,
  compareSessionHistoryEntries,
  generateLlmExecutionSessionId,
  makeApiError,
  normalizeLlmExecutionSessionId,
  normalizeSessionRootRelativePath,
  normalizeSessionUpdatedAt,
  sessionRootBindingEnabled: SESSION_ROOT_BINDING_ENABLED,
  workspaceRoot: WORKSPACE_ROOT,
  agentProcessEpoch: AGENT_PROCESS_EPOCH,
});

function normalizeSessionSource(rawSource, fallback = "all") {
  const value = String(rawSource || "").trim().toLowerCase();
  if (value === "acp" || value === "cli" || value === "all") return value;
  return fallback;
}

function normalizeSessionListLimit(rawLimit) {
  const value = String(rawLimit ?? "").trim();
  if (!value) return SESSIONS_LIST_DEFAULT_LIMIT;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw makeApiError(400, "invalid_limit", "limit must be a positive integer", {
      max: SESSIONS_LIST_MAX_LIMIT,
    });
  }
  return Math.min(SESSIONS_LIST_MAX_LIMIT, n);
}

const {
  buildTokenCountPayloadFromContextUsage,
  normalizeSessionMessagesLimit,
  readCliSessionSummaryFromRolloutFile,
  readSessionContextUsageFromRolloutFile,
  readSessionMetaFromRolloutFile,
  readSessionMessagesFromRolloutFile,
} = createLlmSessionRolloutReaders({
  makeApiError,
  normalizeReasoningEffort,
  normalizeSessionUpdatedAt,
  normalizeTokenCount,
  parseOpenAICodexModelRef,
  sessionMessagesPageSize: SESSION_MESSAGES_PAGE_SIZE,
  sessionRolloutMaxReadBytes: SESSION_ROLLOUT_MAX_READ_BYTES,
  sessionSummaryHeadMaxReadBytes: SESSION_SUMMARY_HEAD_MAX_READ_BYTES,
  sessionSummaryTailMaxReadBytes: SESSION_SUMMARY_TAIL_MAX_READ_BYTES,
});

function toDirectoryHandlePath(workspaceReal, targetReal) {
  const relRaw = path.relative(workspaceReal, targetReal);
  const rel = toUnixPath(relRaw);
  if (!rel) return ".";
  if (rel === ".." || rel.startsWith("../")) {
    return toUnixPath(path.resolve(targetReal)) || "/";
  }
  return rel;
}

function toWorkspaceRelativeFromAbsolutePath(rawAbsolutePath) {
  const absolutePath = path.resolve(String(rawAbsolutePath || "").trim());
  if (!absolutePath) return "";
  const relativeRaw = path.relative(WORKSPACE_ROOT, absolutePath);
  if (relativeRaw === "") return ".";
  const relativePath = toUnixPath(relativeRaw);
  if (!relativePath || relativePath.startsWith("../") || relativePath === "..") {
    return "";
  }
  return normalizeSessionRootRelativePath(relativePath);
}

async function resolveCanonicalDirectoryIdentity(rawDirectory, fallback = DEFAULT_LLM_FILE_ROOT_RELATIVE) {
  const directory = String(rawDirectory || "").trim() || fallback;
  try {
    const resolved = await resolveToolRoot(directory, { create: false });
    return toUnixPath(resolved.rootReal);
  } catch (err) {
    if (String(err?.code || "").toUpperCase() !== "ENOENT") throw err;
    const absolutePath = path.isAbsolute(directory)
      ? path.resolve(directory)
      : path.resolve(WORKSPACE_ROOT, directory);
    return toUnixPath(absolutePath);
  }
}

async function listLlmDirectories(rawPath, identityOnly = false, computerView = false) {
  const requestedPath = (computerView ? String(rawPath || "") : String(rawPath || "").trim())
    || DEFAULT_LLM_FILE_ROOT_RELATIVE;
  let resolved = null;
  try {
    resolved = { rootReal: await fs.realpath(path.resolve(WORKSPACE_ROOT, requestedPath)) };
  } catch (err) {
    const code = String(err?.code || "").toUpperCase();
    if (code === "ENOENT") {
      throw makeApiError(404, "directory_not_found", "directory not found");
    }
    throw err;
  }
  if (identityOnly) {
    try {
      if (!(await fs.stat(resolved.rootReal)).isDirectory()) throw new Error("not a directory");
    } catch (error) { throw makeApiError(500, "directory_list_failed", errorMessage(error)); }
    return { basePath: toUnixPath(resolved.rootReal) };
  }
  const rootAbs = path.parse(resolved.rootReal).root || path.sep;
  let rootReal = rootAbs;
  try {
    rootReal = await fs.realpath(rootAbs);
  } catch {}
  let dirEntries = [];
  try {
    dirEntries = await fs.readdir(resolved.rootReal, { withFileTypes: true });
  } catch (err) {
    throw makeApiError(500, "directory_list_failed", errorMessage(err));
  }
  const directories = [];
  const files = [];
  for (const entry of dirEntries) {
    if (entry.name.startsWith(".") && entry.name !== ".agents") continue;
    const childAbs = path.join(resolved.rootReal, entry.name);
    const linkedStat = computerView && entry.isSymbolicLink()
      ? await fs.stat(childAbs).catch(() => null) : null;
    if (entry.isDirectory() || linkedStat?.isDirectory()) {
      if (!computerView && LLM_FILE_SKIP_SCAN_DIRS.has(entry.name)) continue;
      let childReal = childAbs;
      try {
        childReal = await fs.realpath(childAbs);
      } catch {
        continue;
      }
      directories.push({
        name: entry.name,
        path: toUnixPath(entry.isSymbolicLink() ? childAbs : childReal),
      });
      continue;
    }
    if (!entry.isFile() && !linkedStat?.isFile()) continue;
    const resolvedPath = entry.isSymbolicLink() ? await fs.realpath(childAbs).catch(() => "") : "";
    if (entry.isSymbolicLink() && !resolvedPath) continue;
    files.push({
      name: entry.name,
      path: toUnixPath(childAbs),
      ...(resolvedPath ? { resolvedPath: toUnixPath(resolvedPath) } : {}),
    });
  }
  directories.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  const limitedDirectories = directories.slice(0, Math.max(1, DIRECTORY_EXPLORER_MAX_ENTRIES));
  const limitedFiles = files.slice(0, Math.max(1, DIRECTORY_EXPLORER_MAX_ENTRIES));
  await Promise.all([...limitedDirectories, ...limitedFiles].map(async (item) => {
    item.modifiedAt = await fs.stat(item.path)
      .then((stat) => stat.mtime.toISOString()).catch(() => null);
  }));
  const entries = [
    ...limitedDirectories.map((item) => ({
      ...item,
      kind: "dir",
    })),
    ...limitedFiles.map((item) => ({
      ...item,
      kind: "file",
    })),
  ];
  let parentPath = "";
  if (resolved.rootReal !== rootReal) {
    const parentAbs = path.dirname(resolved.rootReal);
    let parentReal = parentAbs;
    try {
      parentReal = await fs.realpath(parentAbs);
    } catch {}
    parentPath = toUnixPath(parentReal);
  }
  return {
    basePath: toUnixPath(resolved.rootReal),
    parentPath,
    rootPath: toUnixPath(rootReal),
    directories: limitedDirectories,
    files: limitedFiles,
    entries,
    truncated: (
      directories.length > limitedDirectories.length ||
      files.length > limitedFiles.length
    ),
    maxEntries: Math.max(1, DIRECTORY_EXPLORER_MAX_ENTRIES),
  };
}

async function migrateLlmDirectoryIdentity(rawSource, rawTarget) {
  const source = String(rawSource || "").trim();
  const target = String(rawTarget || "").trim();
  if (!source || path.isAbsolute(source) || !target || !path.isAbsolute(target)) {
    throw makeApiError(400, "invalid_directory_migration", "relative source and absolute target are required");
  }
  const [resolvedSource, resolvedTarget] = await Promise.all([
    resolveToolRoot(source, { create: false }),
    resolveToolRoot(target, { create: false }),
  ]);
  if (resolvedSource.rootReal !== resolvedTarget.rootReal) {
    throw makeApiError(409, "directory_migration_mismatch", "source and target do not identify the same directory");
  }
  const result = await migrateAcpSessionDirectoryIdentity(source, resolvedTarget.rootReal);
  return {
    source,
    target: resolvedTarget.rootReal,
    migratedAcpSessions: result.migratedSessions,
  };
}

function compareSessionHistoryEntries(a, b) {
  const aUpdatedAt = normalizeSessionUpdatedAt(a?.updatedAt) || new Date(0).toISOString();
  const bUpdatedAt = normalizeSessionUpdatedAt(b?.updatedAt) || new Date(0).toISOString();
  if (aUpdatedAt !== bUpdatedAt) return bUpdatedAt.localeCompare(aUpdatedAt);
  const aSource = String(a?.source || "").trim();
  const bSource = String(b?.source || "").trim();
  if (aSource !== bSource) return aSource.localeCompare(bSource);
  return String(b?.sessionId || "").localeCompare(String(a?.sessionId || ""));
}

const {
  ensureCliSessionIndexLoaded,
  findCliSessionIndexEntriesBySessionIds,
  findCliSessionIndexEntryBySessionId,
  selectCliSessionIndexEntryBySessionId,
  getCliSessionIndexStats,
  listCliSessionsForDirectories,
  listCliSessionChildren,
  listCliSessionsForDirectory,
  markCliDirectoryRead,
  markCliSessionsRead,
  resolveCliSessionEntryDirectory,
  upsertCliSessionIndexEntryFromRolloutFile,
} = createLlmCliSessionIndex({
  cliSessionIndexPath: CLI_SESSION_INDEX_PATH,
  cliSessionIndexRefreshMinIntervalMs: CLI_SESSION_INDEX_REFRESH_MIN_INTERVAL_MS,
  codeCliSessionsDir: CODEX_CLI_SESSIONS_DIR,
  compareSessionHistoryEntries,
  normalizeLlmExecutionSessionId,
  normalizeReasoningEffort,
  normalizeSessionRootRelativePath,
  normalizeSessionUpdatedAt,
  toUnixPath,
  toWorkspaceRelativeFromAbsolutePath,
});

const {
  countUnreadSessions, getLlmSessionSummaries, getPushUnreadSnapshot, getSessionUnreadState,
  listAgentSessionsForDirectories, listLlmSessions, listLlmSessionsForDirectories,
  markLlmSessionReadRequest,
} = createLlmSessionService({
  compareSessionHistoryEntries, agentSessionActivityStore,
  findCliSessionIndexEntriesBySessionIds,
  listAcpSessionsForDirectories,
  listAcpSessionsForDirectory, listAgentSessionSnapshot: (options) => agentService.listSessionSnapshot(options),
  listCliSessionsForDirectories,
  listCliSessionsForDirectory,
  makeApiError,
  markAcpDirectoryRead,
  markAcpSessionsRead,
  markCliDirectoryRead,
  markCliSessionsRead,
  normalizeLlmExecutionSessionId,
  normalizeSessionListLimit,
  normalizeSessionSource,
  normalizeSessionUpdatedAt,
  readCliSessionSummaryFromRolloutFile,
  resolveCanonicalDirectoryIdentity,
});

const pushDeviceStore = createPushDeviceStore(PUSH_DEVICE_STORE_PATH);
const apnsClient = PUSH_ENABLED
  ? createApnsClient({
    // Imported runtimes can exercise push hooks with a mocked sendToDevice,
    // but only a started Runner may load the signing key and deliver to APNs.
    keyPath: RUNNER_SKIP_SERVER_START ? "" : APNS_KEY_PATH,
    keyId: APNS_KEY_ID,
    teamId: APPLE_TEAM_ID,
    topic: APNS_TOPIC,
    env: APNS_ENV,
  }, { canDeliver: async (token, sessionId) => Boolean(sessionId && (await pushDeviceStore.listDevices()).some((device) => device.apnsToken === token && device.authSessionId === sessionId)),
    isSessionActive: (sessionId) => runnerLoginService.isSessionActive(sessionId) })
  : null;
const widgetRefreshNotifier = createWidgetRefreshNotifier({ enabled: PUSH_ENABLED, apnsClient, deviceStore: pushDeviceStore });
const pushSummarizer = PUSH_ENABLED
  ? createPushSummarizer({
    runCodex,
    modelInfo: parseOpenAICodexModelRef(PUSH_SUMMARY_MODEL_REF),
    reasoningEffort: "low",
  })
  : null;
const turnCompletionNotifier = createTurnCompletionNotifier({
  pushEnabled: PUSH_ENABLED,
  apnsClient,
  pushSummarizer,
  pushDeviceStore,
  getPushUnreadSnapshot, getAgentSessionBinding,
  getVoiceUnreadCount: (id) => id ? voiceContextService.unreadState(id) : voiceContextService.unreadCount(),
  getVoiceReplyUnread: (id, conversationId, ordinal) => voiceContextService.replyUnread(id, conversationId, ordinal),
  getNormalUnreadCount: async (directories) => (await countUnreadSessions(directories)).unreadCount,
  broadcastVoice: (payload) => {
    for (const client of runnerWsActiveClients) sendRunnerWsEnvelope(client, {
      channel: "agent", op: "voice.turn.completed.notification", payload,
    });
  },
  broadcast: (payload) => {
    // ターン完了はSkiaボードの自動カード追加(ingest)の主トリガでもある。
    // relay/スケジュール/agent runの3経路がここに収束する。失敗はingest側で握る。
    void skiaBoardIngest.onTurnCompleted(payload);
    return broadcastRunnerWsTurnCompletedNotification(null, payload);
  },
});
const codexUsageService = createCodexUsageService({
  storePath: path.join(CODEX_AUTH_STORE_DIR, "usage.json"),
  onLimitReached: turnCompletionNotifier.notifyUsageLimitReached,
  onChanged: async ({ accountId, snapshot }) => {
    if (accountId !== await captureCodexUsageAccount()) return;
    const authId = await codexAuthService.activeAuthId();
    if (codexAuthRuntime.activePayload()?.chatgptAccountId && accountId !== codexAuthRuntime.activePayload().chatgptAccountId) return;
    codexCliStatusCache = { authId, fetchedAtMs: Date.now(), snapshot };
    widgetRefreshNotifier.changed();
    for (const client of runnerWsActiveClients) {
      sendRunnerWsEnvelope(client, { channel: "control", op: "codex_usage_updated", payload: snapshot });
    }
  },
});

// Capture while the client's auth lease prevents switching. The promise belongs
// to this connection, so late notifications retain their original account.
function captureCodexUsageAccount() {
  const accountId = codexAuthRuntime.activePayload()?.chatgptAccountId;
  if (accountId) return Promise.resolve(accountId);
  return readOAuthAuthJson().then((auth) => resolveAccountId(resolveOAuthProfileRecord(auth).record.tokens)).catch(() => "");
}

function observeCodexUsageNotification(account, method, params) {
  if (method !== "account/rateLimits/updated" && method !== "error" && method !== "turn/completed") return;
  void Promise.resolve(account).then(async (accountId) => {
    // Rolling quota updates are account-global. Idle raw relays can survive a
    // switch, so their old connection cannot identify this unscoped message.
    if (method === "account/rateLimits/updated" &&
      (codexAuthService.gateSnapshot().state !== "open" || accountId !== await captureCodexUsageAccount())) return;
    return codexUsageService.observeNotification(accountId, method, params);
  })
    .catch(() => console.warn("[codex-usage] quota observation failed"));
}

const {
  appendAppConversationToCliRollout,
} = createLlmCliRolloutWriter({
  buildTokenCountPayloadFromContextUsage,
  cliSessionMetaOriginator: CLI_SESSION_META_ORIGINATOR,
  cliSessionMetaSource: CLI_SESSION_META_SOURCE,
  cliSessionMetaVersion: CLI_SESSION_META_VERSION,
  codeCliSessionsDir: CODEX_CLI_SESSIONS_DIR,
  ensureCliSessionIndexLoaded,
  normalizeLlmExecutionSessionId,
  normalizeReasoningEffort,
  normalizeSessionRootRelativePath,
  normalizeSessionUpdatedAt,
  findCliSessionIndexEntryBySessionId,
  toWorkspaceRelativeFromAbsolutePath,
  upsertCliSessionIndexEntryFromRolloutFile,
  workspaceRoot: WORKSPACE_ROOT,
});

async function listLlmSessionMessages(rawSessionId, opts = {}) {
  const startedAt = Date.now();
  const sessionId = normalizeLlmExecutionSessionId(rawSessionId);
  if (!sessionId) {
    throw makeApiError(400, "invalid_session_id", "sessionId is required");
  }
  const source = normalizeSessionSource(opts?.source, "all");
  const cursor = String(opts?.cursor || "").trim();
  const sinceCursor = String(opts?.sinceCursor || "").trim();
  const limit = normalizeSessionMessagesLimit(opts?.limit, sinceCursor);
  if (cursor && sinceCursor) {
    throw makeApiError(400, "conflicting_history_cursor", "cursor と sinceCursor は同時に指定できません");
  }
  const directoryRaw = String(opts?.directory || "").trim();
  const requestedDirectory = directoryRaw
    ? await resolveCanonicalDirectoryIdentity(directoryRaw)
    : "";

  const shouldCheckCli = source === "cli" || source === "acp" || source === "all";
  let cliEntry = null;
  const cliLookupStartedAt = Date.now();
  if (shouldCheckCli) {
    cliEntry = await findCliSessionIndexEntryBySessionId(sessionId, { directory: requestedDirectory });
  }
  const cliLookupMs = Math.max(0, Date.now() - cliLookupStartedAt);
  if (!cliEntry) {
    return {
      sessionId,
      source,
      directory: requestedDirectory || "",
      cwd: "",
      updatedAt: "",
      found: false,
      limit,
      messages: [],
      olderCursor: null,
      latestCursor: null,
      ...(sinceCursor ? { moreAfter: false } : {}),
      contextUsage: null,
      modelRef: "",
      reasoningEffort: "",
      diagnostics: {
        totalMs: Math.max(0, Date.now() - startedAt),
        cliLookupMs,
      },
    };
  }
  const readParallelStartedAt = Date.now();
  const readRollout = async (filePath, sourceStat) => {
    const messagesPromise = (async () => {
      const t0 = Date.now();
      const result = await readSessionMessagesFromRolloutFile(filePath, {
        limit,
        cursor,
        sinceCursor,
        sessionId,
        importImage: opts.importImage,
      }, sourceStat);
      return { result, elapsedMs: Math.max(0, Date.now() - t0) };
    })();
    const contextPromise = (async () => {
      if (cursor) return { result: null, elapsedMs: 0 };
      const t0 = Date.now();
      const result = await readSessionContextUsageFromRolloutFile(filePath);
      return { result, elapsedMs: Math.max(0, Date.now() - t0) };
    })();
    const metaPromise = (async () => {
      if (cursor) return { result: { modelRef: "", reasoningEffort: "" }, elapsedMs: 0 };
      const t0 = Date.now();
      const result = await readSessionMetaFromRolloutFile(filePath);
      return { result, elapsedMs: Math.max(0, Date.now() - t0) };
    })();
    return await Promise.all([
      messagesPromise,
      contextPromise,
      metaPromise,
    ]);
  };
  const [messagesTimed, contextTimed, metaTimed] = await withLlmSessionRollout(cliEntry.filePath, readRollout)
    .catch((error) => {
      // Keep the history reader's missing-file / stale-cursor contract if an
      // archive disappears after index lookup, just as for an ordinary rollout.
      if (error?.code === "ENOENT") return readRollout(cliEntry.filePath);
      throw error;
    });
  const readParallelMs = Math.max(0, Date.now() - readParallelStartedAt);
  const messagesResult = messagesTimed.result;
  const contextUsage = contextTimed.result;
  const meta = metaTimed.result;
  const messages = Array.isArray(messagesResult?.messages) ? messagesResult.messages : [];
  const messageDiagnostics = messagesResult?.diagnostics && typeof messagesResult.diagnostics === "object"
    ? messagesResult.diagnostics
    : null;
  const diagnostics = {
    ...(messageDiagnostics || {}),
    cliLookupMs,
    messagesReadMs: messagesTimed.elapsedMs,
    contextUsageReadMs: contextTimed.elapsedMs,
    metaReadMs: metaTimed.elapsedMs,
    readParallelMs,
    totalMs: Math.max(0, Date.now() - startedAt),
    messageCount: messages.length,
  };
  return {
    sessionId,
    source: "cli",
    directory: resolveCliSessionEntryDirectory(cliEntry),
    cwd: String(messagesResult?.workingDirectory || cliEntry.cwd || ""),
    isSubagent: messagesResult?.isSubagent === true,
    parentSessionId: String(messagesResult?.parentSessionId || ""),
    updatedAt: normalizeSessionUpdatedAt(cliEntry.updatedAt) || "",
    found: true,
    limit,
    messages,
    olderCursor: String(messagesResult?.olderCursor || "").trim() || null,
    latestCursor: String(messagesResult?.latestCursor || "").trim() || null,
    ...(sinceCursor ? { moreAfter: messagesResult?.moreAfter === true } : {}),
    contextUsage: contextUsage || null,
    modelRef: String(meta?.modelRef || "").trim(),
    reasoningEffort: String(meta?.reasoningEffort || "").trim(),
    diagnostics,
  };
}

// Agent Backendへ渡すCodexセッションのcwdは実行identity(絶対パス)。
// resolveCliSessionEntryDirectoryは一覧スコープ用のworkspace相対パスで、
// workspace外のセッションでは空になり resolveCanonicalDirectoryIdentity の
// llm_rootフォールバックへ誤解決される(session_cwd_mismatchの根本原因)。
function resolveCliSessionEntryExecutionCwd(entry) {
  const nativeCwd = String(entry?.cwd || "").trim();
  if (nativeCwd) return toUnixPath(path.resolve(nativeCwd));
  // 旧indexエントリ(cwd未記録)のみworkspace相対スコープから復元する。
  // resolveCliSessionEntryDirectoryはcwd空だとprocess cwdを拾うため使わない。
  const scopeDirectory = String(entry?.directory || "").trim();
  if (scopeDirectory) {
    return toUnixPath(path.resolve(WORKSPACE_ROOT, normalizeSessionRootRelativePath(scopeDirectory)));
  }
  return "";
}

const runnerLoginService = createRunnerLoginService({
  directory: path.resolve(process.env.RUNNER_LOGIN_DIRECTORY || "private_runner/logs/runner-login"),
  legacyToken: RUNNER_TOKEN,
  sendMail: createRunnerLoginMailer(),
});
if (!RUNNER_SKIP_SERVER_START) await runnerLoginService.initialize();
const runnerLoginHttp = createRunnerLoginHttp({ service: runnerLoginService, location: createRunnerLoginLocation() });
const iCloudCalendarService = createICloudCalendarService({
  directory: path.join(WORKSPACE_ROOT, "private_runner/logs/icloud-calendar"),
  ownerSubjectId: () => runnerLoginService.ownerSubjectId,
  clientFactory: createICloudCalendarClient,
});
const dispatchCalendarTool = createCalendarToolDispatcher({ cloudService: iCloudCalendarService });
let controlListener = null;

let agentService;
const rawSessionChildren = { children: new Map(), pending: new Map() };
const runnerRestart = createRunnerRestart({
  root: WORKSPACE_ROOT,
  notify: turnCompletionNotifier.notifyOperationCompleted,
  busy: () => agentService.hasActiveSessions() || voiceContextService.activeSessionCount() > 0
    || [...codexWsRelaysById.values()].some(relay => relay.agentLease)
    || [...rawSessionChildren.children.values()].some(isActiveCodexChild)
    || [...codexQueuedTurnsById.values()].some(turn => ["queued", "waiting_compact", "running"].includes(turn.status)),
});
const approvalPushService = createApprovalPushService({
  enabled: PUSH_ENABLED, apnsClient, deviceStore: pushDeviceStore,
  getAgentSessionBinding,
  respondToAgentAction: (request) => agentService.respondToAction(
    request,
    { subjectId: agentOwnerSubjectId, approvalResponder: true },
  ),
  getRawRelay: (relayId) => codexWsRelaysById.get(relayId),
  forwardRawData: (relay, data) => forwardCodexRelayClientData(relay, data, false),
  readJsonBody, json, writeJsonRequestError,
});
const orchestratorActivity = createOrchestratorActivity({ broadcast: (payload) => {
  for (const client of runnerWsActiveClients) {
    sendRunnerWsEnvelope(client, { channel: "control", op: "orchestrator_activity_updated", payload });
  }
}, log: RUNNER_LOG_REQUESTS ? (message) => console.log(message) : null });
const agentRuntime = createPrivateRunnerAgentRuntime({
  prepareDevelopment: (options) => browserControlService.prepareDevelopment(options),
  mediaService, mediaNativeStoreId: CODEX_HOME,
  claudeBinary: AGENT_CLAUDE_BINARY, ownerSubjectId: runnerLoginService.ownerSubjectId, dynamicTools: calendarConversationDynamicTools(), handleDynamicTool: dispatchCalendarTool,
  stores: {
    bindSession: bindAgentSession, getSessionBinding: getAgentSessionBinding, getSessionMode: getAgentSessionMode,
    acquireSessionLease: acquireAgentSessionLease, settleSessionLease: settleAgentSessionLease,
    updateSessionLeaseIdentity: updateAgentSessionLeaseIdentity, handoffSessionMode: handoffAgentSessionMode,
    setSessionSettings: setAgentSessionSettings,
    recordSessionActivity: agentSessionActivityStore.recordActivity, inspectOperation: inspectAgentOperation,
    getSessionReadState: agentSessionActivityStore.getReadState,
    claimOperation: claimAgentOperation,
    completeOperation: completeAgentOperation,
    getModelInfo: getAgentModelInfo, setModelInfo: setAgentModelInfo,
    listWorkspaces: listAgentWorkspaces, approveWorkspace: approveAgentWorkspace, revokeWorkspace: revokeAgentWorkspace, listRegisteredDirectories: pushDeviceStore.listDirectories,
  },
  createCodexClient: (options) => createCodexRpcClient(options), normalizeSessionId: normalizeLlmExecutionSessionId,
  listCodexModels: RUNNER_MOCK ? async () => [{ modelId: "gpt-5.6-sol", label: "Mock Codex", effortOptions: ["low", "medium", "high", "xhigh", "max", "ultra"] }] : undefined,
  findSession: findCliSessionIndexEntryBySessionId, resolveSessionDirectory: resolveCliSessionEntryExecutionCwd,
  selectCachedSession: selectCliSessionIndexEntryBySessionId,
  listSessions: listLlmSessions, listSessionsForDirectories: listLlmSessionsForDirectories,
  listSessionChildren: listCliSessionChildren,
  getSessionTitles: clientStateStore.getSessionTitles,
  onNewRegularSession: async ({ sessionRef, input }) => {
    const { status } = await agentService.validateExecutionOptions({ backendId: "codex" });
    await generateAutomaticChatTitle({
      sessionRef, input, catalog: status?.capabilities?.model?.catalog,
      store: clientStateStore, runCodex,
    });
  },
  listMessages: listLlmSessionMessages,
  resolveCanonicalCwd: resolveCanonicalDirectoryIdentity, json,
  normalizeSessionListLimit, normalizeSessionMessagesLimit, readJsonBody,
  runEventObservers: [approvalPushService.onRunEvent, turnCompletionNotifier.onAgentRunEvent],
  activity: orchestratorActivity,
  onActiveSessionsChanged: broadcastActiveSessionsChanged,
  beginSessionOperation: runnerRestart.beginOperation,
  getAdditionalActiveSessionCount: ({ subjectId }) => subjectId === agentOwnerSubjectId
    ? voiceContextService.activeSessionCount() : 0,
  onSessionChildrenChanged: broadcastSessionChildrenChanged,
  listRawActiveSessions: () => [...codexWsRelaysById.values()].flatMap((relay) => {
    const lease = relay.agentLease;
    return lease && !relay.closed ? [{ sessionRef: lease.sessionRef, canonicalCwd: lease.canonicalCwd,
      isSubagent: lease.isSubagent }] : [];
  }).concat([...codexQueuedTurnsById.values()].flatMap((turn) => (
    ["queued", "waiting_compact", "running"].includes(turn.status) && turn.canonicalCwd
      ? [{ sessionRef: { backendId: "codex", nativeSessionId: turn.threadId },
        canonicalCwd: turn.canonicalCwd,
        isSubagent: turn.isSubagent }]
      : []
  ))),
  getRegisteredDirectoryPaths: clientStateStore.getRegisteredDirectoryPaths,
});
({ service: agentService } = agentRuntime);
const { httpHandler: agentHttpHandler, ownerSubjectId: agentOwnerSubjectId } = agentRuntime;
const chatMediaHttpHandler = createChatMediaHttpHandler({ store: mediaService, clientStateStore, json, readJsonBody });
async function maintainRuntimeStorage() {
  for (const [category, writer] of [["client-app-log", clientAppLogWriter], ["llm-request-log", llmRequestLogWriter], ["codex-ws-debug", codexWsProxyDebugLogWriter]]) {
    try { await writer.prune(); }
    catch (error) { console.warn(`[storage-maintenance] ${category} failed`, error?.code || "log_retention_failed"); }
  }
  const failures = await truncateRuntimeLogFiles([
    process.env.RUN_LOCAL_LOG_FILE || path.join(WORKSPACE_ROOT, "private_runner/logs/run-local.log"),
    process.env.CLOUDFLARE_TUNNEL_LOG_FILE || path.join(WORKSPACE_ROOT, "private_runner/logs/cloudflared-tunnel.log"),
    process.env.LLM_FILE_AUDIT_LOG_PATH || path.join(WORKSPACE_ROOT, "private_runner/logs/llm_tool_audit.jsonl"),
  ]);
  for (const code of failures) console.warn("[storage-maintenance] stdout-log failed", code);
  try {
    const result = await mediaService.recover({ limit: 4 });
    if (Number(result?.failed) > 0) console.warn("[storage-maintenance] media-recovery incomplete", result.failed);
  } catch (error) { console.warn("[storage-maintenance] media-recovery failed", error?.code || "media_recovery_failed"); }
  try {
    const result = await mediaService.collectGarbage({ limit: 64 });
    if (result?.blocked) console.warn("[storage-maintenance] media-retention remains over budget");
  } catch (error) { console.warn("[storage-maintenance] media-retention failed", error?.code || "media_retention_failed"); }
  try {
    const result = await mediaService.collectGeneratedGarbage({ limit: 64 });
    if (result?.blocked) console.warn("[storage-maintenance] generated-retention remains over budget");
    if (Number(result?.unsafe) > 0) console.warn("[storage-maintenance] generated-retention retained changed or unknown files", result.unsafe);
  } catch (error) { console.warn("[storage-maintenance] generated-retention failed", error?.code || "generated_retention_failed"); }
}
if (!RUNNER_SKIP_SERVER_START) {
  let maintenance;
  const runMaintenance = () => {
    if (!maintenance) maintenance = maintainRuntimeStorage().catch(() => console.warn("[storage-maintenance] failed"))
      .finally(() => { maintenance = null; });
  };
  runMaintenance();
  setInterval(runMaintenance, 60_000).unref();
}
const appControlService = createAppControlService({
  isSessionActive: (sessionId) => runnerLoginService.isSessionActive(sessionId),
  sendEnvelope: sendRunnerWsEnvelope,
  validateTarget: async (target, context) => {
    if (target.kind === "session") {
      try { return await agentService.validateAppControlTarget(target, context); }
      catch (error) {
        if (error?.code === "session_busy") throw Object.assign(new Error("Target is busy"), { code: "target_busy" });
        throw Object.assign(new Error("Target was not found or approved"), { code: "target_not_found" });
      }
    }
    const { orchestrators } = await voiceContextService.list();
    if (!orchestrators.some((entry) => entry.id === target.orchestratorId)) {
      throw Object.assign(new Error("Target was not found"), { code: "target_not_found" });
    }
    if (context.originTarget?.orchestratorId !== target.orchestratorId
      && await voiceContextService.isBusy(target.orchestratorId)) {
      throw Object.assign(new Error("Target is busy"), { code: "target_busy" });
    }
  },
});
const appControlHttpHandler = createAppControlHttpHandler({ service: appControlService,
  goalForActiveTurn: agentService.goalForActiveTurn,
  desktopForActiveTurn: agentService.desktopForActiveTurn,
  json, readJsonBody, subjectId: agentOwnerSubjectId });
const browserControlService = createBrowserControlService({ appControl: appControlService, sendEnvelope: sendRunnerWsEnvelope,
  onSessionControl: agentRuntime.setBrowserControlSession,
  isSessionActive: (sessionId) => runnerLoginService.isSessionActive(sessionId),
  log: (event) => console.log(`[browser-control] ${JSON.stringify(event)}`) });
const browserControlHttp = createBrowserControlHttp({ service: browserControlService, json, readJsonBody });
const codexRawSessionOwnership = createCodexRawSessionOwnership({
  beginSessionOperation: runnerRestart.beginOperation,
  bindSession: bindAgentSession,
  getSessionBinding: getAgentSessionBinding,
  acquireLease: acquireAgentSessionLease,
  settleLease: settleAgentSessionLease,
  resolveCanonicalCwd: resolveCanonicalDirectoryIdentity,
  isSubagentSession: async (sessionRef, cwd, relay) => {
    if (relay.nativeRelationship?.threadId === sessionRef.nativeSessionId) {
      return relay.nativeRelationship.isSubagent;
    }
    if (relay.startedNewThreadId === sessionRef.nativeSessionId) return false;
    await ensureCliSessionIndexLoaded();
    const entry = selectCliSessionIndexEntryBySessionId(sessionRef.nativeSessionId, { directory: cwd })
      || selectCliSessionIndexEntryBySessionId(sessionRef.nativeSessionId)
      || await findCliSessionIndexEntryBySessionId(sessionRef.nativeSessionId, { directory: cwd });
    return !entry || entry.isSubagent === true || Boolean(entry.parentSessionId);
  },
  onActiveSessionsChanged: broadcastActiveSessionsChanged,
  makeConflictError: (code, message) => makeApiError(409, code, message),
  errorMessage,
  sendRpc: sendCodexRelayRpcToClient,
});

function buildOpenAICodexResponseRequest(prompt, opts = {}) {
  const modelInfo = opts.modelInfo || OPENAI_CODEX_MODEL_INFO;
  const reasoningEffort = String(opts.reasoningEffort || OPENAI_CODEX_DEFAULT_REASONING_EFFORT || "").trim();
  const body = {
    model: modelInfo.model,
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: String(prompt || ""),
          },
        ],
      },
    ],
    store: false,
    stream: true,
  };
  body.instructions = resolveOpenAICodexInstructions(opts.instructions);
  const effort = normalizeReasoningEffort(reasoningEffort, { warnInvalid: false });
  if (effort) {
    body.reasoning = { effort };
  }
  return body;
}

function resolveOpenAICodexInstructions(...candidates) {
  for (const candidate of candidates) {
    const normalized = String(candidate || "").trim();
    if (normalized) return normalized;
  }
  if (OPENAI_CODEX_INSTRUCTIONS) return OPENAI_CODEX_INSTRUCTIONS;
  return OPENAI_CODEX_INSTRUCTIONS_FALLBACK;
}

function extractOpenAICodexCompletedText(event) {
  if (event?.type !== "response.completed") return "";
  const output = Array.isArray(event?.response?.output) ? event.response.output : [];
  for (const item of output) {
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const c of content) {
      if (c?.type === "output_text" && typeof c?.text === "string" && c.text) {
        return c.text;
      }
    }
  }
  return "";
}

function parseSseEventBlock(block) {
  const lines = String(block || "").split(/\r?\n/);
  let eventName = "";
  const dataLines = [];
  for (const line of lines) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  const data = dataLines.join("\n").trim();
  return { eventName, data };
}

async function runCodexStream(prompt, opts = {}) {
  return withCodexAuthLease(() => runCodexStreamLeased(prompt, opts));
}

async function runCodexStreamLeased(prompt, opts = {}) {
  const onText = typeof opts.onText === "function" ? opts.onText : null;
  const onMode = typeof opts.onMode === "function" ? opts.onMode : null;
  const externalSignal = opts.signal;
  const modelInfo = opts.modelInfo || OPENAI_CODEX_MODEL_INFO;
  const reasoningEffort = String(opts.reasoningEffort || OPENAI_CODEX_DEFAULT_REASONING_EFFORT || "").trim();

  const payload = buildOpenAICodexResponseRequest(prompt, {
    modelInfo,
    reasoningEffort,
    instructions: opts.instructions,
  });
  let streamedReply = "";
  let completedReply = "";
  let seenDelta = false;
  let modeSent = false;
  let done = false;
  let triedAuthRefresh = false;
  let upstreamRetryCount = 0;

  while (true) {
    if (externalSignal?.aborted) throw new Error("openai-codex request aborted");
    const auth = await resolveCodexResponseAuth({ forceRefresh: triedAuthRefresh });
    const requestId = randomUUID();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OPENAI_CODEX_TIMEOUT_MS);
    const abortHandler = () => controller.abort();
    if (externalSignal) externalSignal.addEventListener("abort", abortHandler);
    if (externalSignal?.aborted) controller.abort();

    try {
      const response = await fetch(`${OPENAI_CODEX_RESPONSES_BASE_URL}/responses`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${auth.accessToken}`,
          "chatgpt-account-id": auth.accountId,
          "content-type": "application/json",
          accept: "text/event-stream",
          originator: OPENAI_CODEX_ORIGINATOR,
          version: OPENAI_CODEX_VERSION,
          "x-client-request-id": requestId,
          "x-openai-codex-route": OPENAI_CODEX_ROUTE,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        const status = Number(response.status || 0);
        if (!triedAuthRefresh && (status === 401 || status === 403)) {
          triedAuthRefresh = true;
          continue;
        }
        if (
          isOpenAICodexRetryableStatus(status) &&
          upstreamRetryCount < OPENAI_CODEX_UPSTREAM_MAX_RETRIES
        ) {
          upstreamRetryCount += 1;
          const keepGoing = await waitForOpenAICodexRetry(`status=${status}`, upstreamRetryCount, {
            signal: externalSignal,
          });
          if (!keepGoing) {
            throw new Error("openai-codex retry aborted");
          }
          continue;
        }
        throw new Error(`openai-codex responses failed (${status}): ${bodyText}`);
      }
      if (!response.body) {
        throw new Error("openai-codex responses returned empty stream");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = "";

      while (true) {
        const { done: streamDone, value } = await reader.read();
        if (streamDone) break;
        sseBuffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

        while (true) {
          const splitAt = sseBuffer.indexOf("\n\n");
          if (splitAt < 0) break;
          const block = sseBuffer.slice(0, splitAt);
          sseBuffer = sseBuffer.slice(splitAt + 2);
          const parsed = parseSseEventBlock(block);
          if (!parsed.data || parsed.data === "[DONE]") {
            done = true;
            continue;
          }

          let event;
          try {
            event = JSON.parse(parsed.data);
          } catch {
            continue;
          }

          if (event?.type === "response.output_text.delta" && typeof event?.delta === "string") {
            seenDelta = true;
            if (!modeSent && onMode) {
              onMode("native_delta");
              modeSent = true;
            }
            streamedReply += event.delta;
            if (onText) onText(event.delta, "native");
            continue;
          }

          if (event?.type === "response.completed") {
            done = true;
            const completedText = extractOpenAICodexCompletedText(event);
            if (completedText) completedReply = completedText;
          }
        }
      }

      if (sseBuffer.trim()) {
        const parsed = parseSseEventBlock(sseBuffer.trim());
        if (parsed.data && parsed.data !== "[DONE]") {
          try {
            const event = JSON.parse(parsed.data);
            if (event?.type === "response.output_text.delta" && typeof event?.delta === "string") {
              seenDelta = true;
              if (!modeSent && onMode) {
                onMode("native_delta");
                modeSent = true;
              }
              streamedReply += event.delta;
              if (onText) onText(event.delta, "native");
            }
            if (event?.type === "response.completed") {
              done = true;
              const completedText = extractOpenAICodexCompletedText(event);
              if (completedText) completedReply = completedText;
            }
          } catch {}
        }
      }

      break;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (!triedAuthRefresh && isCodexAuthErrorMessage(errMsg)) {
        triedAuthRefresh = true;
        continue;
      }
      if (
        !externalSignal?.aborted &&
        isOpenAICodexRetryableMessage(errMsg) &&
        upstreamRetryCount < OPENAI_CODEX_UPSTREAM_MAX_RETRIES
      ) {
        upstreamRetryCount += 1;
        const keepGoing = await waitForOpenAICodexRetry(errMsg, upstreamRetryCount, {
          signal: externalSignal,
        });
        if (!keepGoing) {
          throw new Error("openai-codex retry aborted");
        }
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", abortHandler);
    }
  }

  if (!seenDelta && completedReply && onText) {
    if (!modeSent && onMode) {
      onMode("pseudo_delta");
      modeSent = true;
    }
    onText(completedReply, "pseudo");
  }

  const reply = String(streamedReply || completedReply || "").trim();
  if (!done && !reply) {
    throw new Error("openai-codex stream did not complete");
  }
  if (!reply) {
    throw new Error("openai-codex returned empty response");
  }
  return reply;
}

async function runCodex(prompt, opts = {}) {
  return runCodexStream(prompt, opts);
}

function elevenOutputFormatToMimeType(outputFormat) {
  const value = String(outputFormat || "").toLowerCase();
  if (value.startsWith("mp3_")) return "audio/mpeg";
  if (value.startsWith("wav_")) return "audio/wav";
  if (value.startsWith("ogg_")) return "audio/ogg";
  if (value.startsWith("pcm_")) return "audio/pcm";
  return "application/octet-stream";
}

function googleAudioEncodingToMimeType(audioEncoding) {
  const value = String(audioEncoding || "").toUpperCase();
  if (value === "MP3") return "audio/mpeg";
  if (value === "LINEAR16") return "audio/wav";
  if (value === "OGG_OPUS") return "audio/ogg";
  if (value === "MULAW") return "audio/basic";
  if (value === "ALAW") return "audio/basic";
  return "application/octet-stream";
}

function resolveTtsProvider(rawProvider) {
  const v = String(rawProvider || "").trim().toLowerCase();
  if (!v) return TTS_PROVIDER;
  return v;
}

function isSupportedTtsProvider(provider) {
  return SUPPORTED_TTS_PROVIDERS.has(provider);
}

function ensureAivisSpeechLocalMode() {
  let apiBaseUrl;
  try {
    apiBaseUrl = new URL(AIVISSPEECH_API_BASE_URL);
  } catch {
    throw new Error("AIVISSPEECH_API_BASE_URL must be a valid URL");
  }
  const hostname = apiBaseUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (process.platform !== "darwin") {
    throw new Error("aivisspeech is only supported on macOS in this runner");
  }
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error("AIVISSPEECH_API_BASE_URL must point to localhost in local-mac mode");
  }
  return apiBaseUrl;
}

async function launchAivisSpeechAppFront() {
  await fs.access(AIVISSPEECH_APP_PATH);
  await new Promise((resolve, reject) => {
    const child = spawn("open", ["-a", AIVISSPEECH_APP_PATH], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      if (stdout.length >= 500) return;
      stdout += String(chunk || "").slice(0, 500 - stdout.length);
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length >= 800) return;
      stderr += String(chunk || "").slice(0, 800 - stderr.length);
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      const detail = [stderr.trim(), stdout.trim()].filter(Boolean).join(" | ");
      reject(new Error(`open -a failed (code=${String(code)})${detail ? `: ${detail}` : ""}`));
    });
  });
}

async function probeAivisSpeechReady(apiBaseUrl, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(300, Number(timeoutMs) || 1500));
  try {
    const response = await fetch(new URL("/speakers", apiBaseUrl), {
      method: "GET",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForAivisSpeechReady(apiBaseUrl, timeoutMs = AIVISSPEECH_READY_TIMEOUT_MS) {
  const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || AIVISSPEECH_READY_TIMEOUT_MS);
  while (Date.now() < deadline) {
    if (await probeAivisSpeechReady(apiBaseUrl, 1200)) {
      return true;
    }
    await sleep(AIVISSPEECH_READY_POLL_MS);
  }
  return false;
}

async function ensureAivisSpeechReady() {
  const apiBaseUrl = ensureAivisSpeechLocalMode();
  if (await probeAivisSpeechReady(apiBaseUrl, 1000)) {
    return apiBaseUrl;
  }

  if (!aivisSpeechBootPromise) {
    aivisSpeechBootPromise = (async () => {
      try {
        await launchAivisSpeechAppFront();
      } catch (err) {
        throw makeApiError(
          503,
          "aivisspeech_launch_failed",
          `failed to launch AivisSpeech app at ${AIVISSPEECH_APP_PATH}: ${errorMessage(err)}`
        );
      }

      const ready = await waitForAivisSpeechReady(apiBaseUrl, AIVISSPEECH_READY_TIMEOUT_MS);
      if (!ready) {
        throw makeApiError(
          503,
          "aivisspeech_not_ready",
          `AivisSpeech is not ready after ${AIVISSPEECH_READY_TIMEOUT_MS}ms (${String(apiBaseUrl)})`
        );
      }
    })().finally(() => {
      aivisSpeechBootPromise = null;
    });
  }

  await aivisSpeechBootPromise;
  return apiBaseUrl;
}

function normalizeAivisSpeechSpeakerId(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  const speakerId = Number(value);
  if (!Number.isInteger(speakerId)) {
    throw new Error(`invalid aivisspeech speaker id: ${value}`);
  }
  return String(speakerId);
}

function resolveAivisSpeechDefaultVoiceId(voices = []) {
  try {
    const configured = normalizeAivisSpeechSpeakerId(AIVISSPEECH_SPEAKER);
    if (configured) return configured;
  } catch (err) {
    console.warn(
      `[config] invalid AIVISSPEECH_SPEAKER=${AIVISSPEECH_SPEAKER}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  return String(voices[0]?.voiceId || "");
}

function parseRequestUrl(req) {
  return new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
}

function resolvePublicBaseUrl(req, reqUrl) {
  const forwardedProtoHeader = String(req?.headers?.["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const forwardedHostHeader = String(req?.headers?.["x-forwarded-host"] || "")
    .split(",")[0]
    .trim();
  const encrypted = Boolean(req?.socket?.encrypted);
  const protocol = encrypted || forwardedProtoHeader === "https" ? "https" : "http";
  const host = (!encrypted && forwardedHostHeader) || String(req?.headers?.host || reqUrl?.host || `${HOST}:${PORT}`);
  return `${protocol}://${host}`;
}

function resolveAudioExtensionFromMimeType(mimeType) {
  const normalized = String(mimeType || "").trim().toLowerCase();
  if (!normalized) return "bin";
  if (normalized.includes("mpeg") || normalized.includes("mp3")) return "mp3";
  if (normalized.includes("wav")) return "wav";
  if (normalized.includes("ogg")) return "ogg";
  if (normalized.includes("aac")) return "aac";
  if (normalized.includes("webm")) return "webm";
  if (normalized.includes("mp4") || normalized.includes("m4a")) return "m4a";
  return "bin";
}

function buildTtsMediaUrl(baseUrl, mediaKey) {
  const normalizedBase = String(baseUrl || "").replace(/\/+$/, "");
  const normalizedId = encodeURIComponent(String(mediaKey || "").trim());
  return `${normalizedBase}/tts-media/${normalizedId}`;
}

async function ensureTtsMediaDir() {
  if (!ttsMediaDirReadyPromise) {
    ttsMediaDirReadyPromise = fs.mkdir(TTS_MEDIA_DIR, { recursive: true });
  }
  await ttsMediaDirReadyPromise;
}

async function removeTtsMediaEntry(mediaKey, entry) {
  if (!entry || typeof entry !== "object") return;
  ttsMediaEntries.delete(mediaKey);
  try {
    await fs.unlink(entry.filePath);
  } catch {}
}

async function sweepTtsMediaEntries() {
  if (ttsMediaSweepInFlight) return;
  ttsMediaSweepInFlight = true;
  try {
    const now = Date.now();
    for (const [mediaKey, entry] of ttsMediaEntries.entries()) {
      if (Number(entry.expiresAt || 0) > now) continue;
      await removeTtsMediaEntry(mediaKey, entry);
    }
    const overflow = ttsMediaEntries.size - TTS_MEDIA_MAX_ENTRIES;
    if (overflow > 0) {
      const oldest = Array.from(ttsMediaEntries.entries())
        .sort((a, b) => Number(a[1]?.createdAt || 0) - Number(b[1]?.createdAt || 0))
        .slice(0, overflow);
      for (const [mediaKey, entry] of oldest) {
        await removeTtsMediaEntry(mediaKey, entry);
      }
    }
  } finally {
    ttsMediaSweepInFlight = false;
  }
}

function ensureTtsMediaSweepTimer() {
  if (ttsMediaSweepTimer) return;
  ttsMediaSweepTimer = setInterval(() => {
    void sweepTtsMediaEntries();
  }, TTS_MEDIA_SWEEP_INTERVAL_MS);
  if (typeof ttsMediaSweepTimer.unref === "function") {
    ttsMediaSweepTimer.unref();
  }
}

async function registerTtsMedia(audioBuffer, mimeType, publicBaseUrl) {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length <= 0) {
    throw new Error("tts media buffer is empty");
  }
  await ensureTtsMediaDir();
  await sweepTtsMediaEntries();
  ensureTtsMediaSweepTimer();

  const mediaId = randomUUID();
  const ext = resolveAudioExtensionFromMimeType(mimeType);
  const mediaKey = `${mediaId}.${ext}`;
  const filePath = path.join(TTS_MEDIA_DIR, `${mediaId}.${ext}`);
  await fs.writeFile(filePath, audioBuffer);
  ttsMediaEntries.set(mediaKey, {
    filePath,
    mimeType: String(mimeType || "application/octet-stream"),
    ext,
    createdAt: Date.now(),
    expiresAt: Date.now() + TTS_MEDIA_TTL_MS,
  });
  return {
    mediaId: mediaKey,
    audioUrl: buildTtsMediaUrl(publicBaseUrl, mediaKey),
    audioBytes: audioBuffer.length,
  };
}

function parseSingleByteRange(rangeHeader, totalBytes) {
  const header = String(rangeHeader || "").trim();
  const total = Number(totalBytes);
  if (!header || !Number.isFinite(total) || total <= 0) return null;
  if (!header.toLowerCase().startsWith("bytes=")) return null;
  const raw = header.slice(6).trim();
  if (!raw || raw.includes(",")) return null;
  const [startRaw, endRaw] = raw.split("-", 2);
  const hasStart = String(startRaw || "").trim() !== "";
  const hasEnd = String(endRaw || "").trim() !== "";

  let start = 0;
  let end = total - 1;

  if (hasStart) {
    start = Number.parseInt(startRaw, 10);
    if (!Number.isFinite(start) || start < 0) return null;
    if (hasEnd) {
      end = Number.parseInt(endRaw, 10);
      if (!Number.isFinite(end) || end < start) return null;
    }
  } else if (hasEnd) {
    const suffixLen = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
    start = Math.max(0, total - suffixLen);
    end = total - 1;
  } else {
    return null;
  }

  if (start >= total) return null;
  end = Math.min(end, total - 1);
  return { start, end };
}

const CLIENT_MEDIA_MIME_BY_EXT = new Map([
  [".mp4", "video/mp4"],
  [".m4v", "video/mp4"],
  [".mov", "video/quicktime"],
  [".webm", "video/webm"],
  [".mkv", "video/x-matroska"],
  [".avi", "video/x-msvideo"],
  [".wav", "audio/wav"],
  [".mp3", "audio/mpeg"],
  [".m4a", "audio/mp4"],
  [".aac", "audio/aac"],
  [".flac", "audio/flac"],
  [".ogg", "audio/ogg"],
  [".opus", "audio/ogg"],
  [".aif", "audio/aiff"],
  [".aiff", "audio/aiff"],
  [".caf", "audio/x-caf"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
  [".bmp", "image/bmp"],
  [".tif", "image/tiff"],
  [".tiff", "image/tiff"],
]);

function getClientMediaMimeType(filePath) {
  return CLIENT_MEDIA_MIME_BY_EXT.get(path.extname(String(filePath || "")).trimEnd().toLowerCase()) || "";
}

function buildInlineContentDisposition(rawFileName) {
  const fileName = String(rawFileName || "").trim() || "media";
  const asciiFileName = fileName.replace(/[^A-Za-z0-9._-]+/g, "_") || "media";
  const encodedFileName = encodeURIComponent(fileName).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `inline; filename="${asciiFileName}"; filename*=UTF-8''${encodedFileName}`;
}

function canSendWs(ws) {
  return ws && ws.readyState === 1;
}

function sendWsJson(ws, payload) {
  if (!canSendWs(ws)) return false;
  ws.send(JSON.stringify(payload));
  return true;
}

function sendRunnerWsEnvelope(ws, message) {
  return sendWsJson(ws, message);
}

function sendRunnerWsTtsEnvelope(ws, job, event) {
  const eventType = String(event?.type || "event").trim() || "event";
  return sendRunnerWsEnvelope(ws, {
    channel: "tts",
    op: eventType,
    streamId: String(job?.jobId || event?.jobId || ""),
    sessionId: String(job?.sessionId || event?.sessionId || ""),
    seq: Number.isFinite(Number(event?.eventSeq)) ? Math.max(0, Math.floor(Number(event.eventSeq))) : undefined,
    payload: event,
  });
}

function runnerWsErrorEnvelope(error, message, extra = {}) {
  const envelope = {
    channel: "control",
    op: "error",
    payload: {
      error: String(error || "runner_ws_error"),
      message: String(message || error || "runner_ws_error"),
      ...(extra && typeof extra === "object" ? extra : {}),
    },
  };
  if (extra && typeof extra === "object") {
    for (const key of ["requestId", "operationId", "sessionId", "threadId", "streamId"]) {
      const value = typeof extra[key] === "string" ? extra[key].trim() : "";
      if (value) envelope[key] = value;
    }
  }
  return envelope;
}

function normalizeRunnerWsOptionalString(value, key) {
  if (value === undefined || value === null) return { ok: true, value: "" };
  if (typeof value !== "string") {
    return { ok: false, error: `${key} must be a string` };
  }
  return { ok: true, value: value.trim() };
}

function normalizeRunnerWsClientInstanceId(value) {
  return String(value || "").trim();
}

function countRunnerWsConnectionsForClient(activeClients, clientInstanceIds, clientInstanceIdRaw) {
  const clientInstanceId = normalizeRunnerWsClientInstanceId(clientInstanceIdRaw);
  if (!clientInstanceId) return activeClients?.size || 0;
  let count = 0;
  for (const client of Array.from(activeClients || [])) {
    if (clientInstanceIds?.get(client) === clientInstanceId) count += 1;
  }
  return count;
}

function parseRunnerWsEnvelope(raw, isBinary) {
  if (isBinary) {
    return { ok: false, error: "binary messages are not supported" };
  }
  const rawText = String(raw || "");
  if (rawText.length > RUNNER_WS_ENVELOPE_MAX_CHARS) {
    return { ok: false, error: "message exceeds maximum size" };
  }
  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "message must be valid JSON" };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "message must be a JSON object" };
  }
  const channel = String(payload.channel || "").trim();
  if (!RUNNER_WS_CHANNELS.has(channel)) {
    return { ok: false, error: "channel must be one of agent, llm, tts, relay, control" };
  }
  const op = String(payload.op || "").trim();
  if (!op) {
    return { ok: false, error: "op is required" };
  }
  const message = { channel, op };
  for (const key of ["requestId", "operationId", "sessionId", "threadId", "streamId"]) {
    const normalized = normalizeRunnerWsOptionalString(payload[key], key);
    if (!normalized.ok) return { ok: false, error: normalized.error };
    if (normalized.value) message[key] = normalized.value;
  }
  if (payload.seq !== undefined && payload.seq !== null) {
    const seq = Number(payload.seq);
    if (!Number.isFinite(seq) || seq < 0 || Math.floor(seq) !== seq) {
      return { ok: false, error: "seq must be a non-negative integer" };
    }
    message.seq = seq;
  }
  if (Object.prototype.hasOwnProperty.call(payload, "payload")) {
    message.payload = payload.payload;
  }
  return { ok: true, message };
}

function runnerWsRelayKey(kind, value) {
  const normalizedKind = String(kind || "").trim();
  const normalizedValue = String(value || "").trim();
  if (!normalizedKind || !normalizedValue) return "";
  return `${normalizedKind}:${normalizedValue}`;
}

function runnerWsLlmRelayKeyCandidates(message = {}, meta = {}) {
  const threadId = pickFirstNonEmptyString(message.threadId, meta?.threadId);
  const sessionId = pickFirstNonEmptyString(message.sessionId);
  const operationId = pickFirstNonEmptyString(message.operationId);
  const keys = [
    runnerWsRelayKey("thread", threadId),
    runnerWsRelayKey("session", sessionId),
    runnerWsRelayKey("operation", operationId),
  ].filter(Boolean);
  return keys.length > 0 ? keys : ["connection:fallback"];
}

// Threadless single-shot RPCs (mostly thread/list) share one relay per runner-ws
// connection under this key instead of creating a fresh relay + upstream WS per
// operation. Turn-owning RPCs never ride this relay (see ensureRunnerWsLlmRelay).
const RUNNER_WS_LLM_SHARED_THREADLESS_KEY = "connection:llm-threadless";
const RUNNER_WS_THREADLESS_HANDSHAKE_MAX = 64;

// thread/start, thread/resume and turn/start begin/own an app-server conversation,
// so they need a dedicated relay whose upstream carries that conversation.
function isCodexTurnOwningMethod(methodRaw) {
  const method = String(methodRaw || "").trim();
  return method === "thread/start" || method === "thread/resume" || method === "turn/start";
}

function resolveRunnerWsLlmRelayKey(message = {}, meta = {}) {
  return runnerWsLlmRelayKeyCandidates(message, meta)[0];
}

function resolveRunnerWsTtsApprovalTargetJobId(message = {}, payload = {}, attachedJobIds = new Set()) {
  const explicitJobId = pickFirstNonEmptyString(message.streamId, payload?.jobId);
  if (explicitJobId) return explicitJobId;
  if (!(attachedJobIds instanceof Set) || attachedJobIds.size !== 1) return "";
  return String(Array.from(attachedJobIds)[0] || "").trim();
}

function jobNowIso() {
  return new Date().toISOString();
}

function llmJobSummary(job) {
  if (!job || typeof job !== "object") return null;
  const errorPayload = job.error && typeof job.error === "object" ? job.error : null;
  return {
    jobId: String(job.jobId || ""),
    sessionId: String(job.sessionId || ""),
    status: String(job.status || ""),
    createdAt: String(job.createdAt || ""),
    updatedAt: String(job.updatedAt || ""),
    completedAt: String(job.completedAt || "") || null,
    startedAt: String(job.startedAt || "") || null,
    mode: String(job.mode || "") || null,
    endpoint: String(job.endpoint || ""),
    route: String(job.route || ""),
    modelRef: String(job.modelRef || ""),
    clientRequestId: String(job.clientRequestId || ""),
    lastEventSeq: Number.isFinite(Number(job.lastEventSeq)) ? Number(job.lastEventSeq) : 0,
    lastAudioChunkSeq: Number.isInteger(job.lastAudioChunkSeq) ? job.lastAudioChunkSeq : -1,
    reply: String(job.reply || ""),
    toolCalls: Number.isFinite(Number(job.toolCalls)) ? Number(job.toolCalls) : 0,
    rootRelativePath: String(job.rootRelativePath || ""),
    selectedSkillPath: String(job.selectedSkillPath || ""),
    contextUsage: job.contextUsage && typeof job.contextUsage === "object" ? job.contextUsage : undefined,
    error: errorPayload ? {
      error: String(errorPayload.error || "job_failed"),
      message: String(errorPayload.message || "job failed"),
      detail: String(errorPayload.detail || ""),
    } : null,
    pendingApprovalCount: job.pendingApprovals instanceof Map ? job.pendingApprovals.size : 0,
  };
}

function llmJobSnapshot(job, opts = {}) {
  const summary = llmJobSummary(job);
  if (!summary) return null;
  const includeEvents = opts.includeEvents === true;
  const sinceSeqRaw = Number(opts.sinceSeq || 0);
  const sinceSeq = Number.isFinite(sinceSeqRaw) ? Math.max(0, Math.floor(sinceSeqRaw)) : 0;
  const events = Array.isArray(job.events) ? job.events : [];
  const nextSeq = Number.isFinite(Number(job.nextEventSeq)) ? Number(job.nextEventSeq) : (events.length + 1);
  return {
    ...summary,
    nextEventSeq: nextSeq,
    events: includeEvents
      ? events.filter((event) => Number(event?.eventSeq || 0) > sinceSeq)
      : [],
  };
}

function pruneLlmJobStorage() {
  const now = Date.now();
  while (llmJobOrder.length > 0) {
    const oldestId = llmJobOrder[0];
    const oldest = llmJobsById.get(oldestId);
    if (!oldest) {
      llmJobOrder.shift();
      continue;
    }
    const done = oldest.status === "completed" || oldest.status === "failed" || oldest.status === "cancelled";
    const completedAtTs = oldest.completedAt ? Date.parse(String(oldest.completedAt)) : NaN;
    const ttlExpired = done && Number.isFinite(completedAtTs)
      ? (completedAtTs + LLM_JOB_RESULT_TTL_MS) < now
      : false;
    const overStored = llmJobOrder.length > LLM_JOB_MAX_STORED;
    if (!ttlExpired && !overStored) break;
    if (oldest.pendingApprovals instanceof Map && oldest.pendingApprovals.size > 0) break;
    if (oldest.subscribers instanceof Set && oldest.subscribers.size > 0) break;
    llmJobOrder.shift();
    llmJobsById.delete(oldestId);
  }
}

function activeLlmJobCount() {
  let count = 0;
  for (const job of llmJobsById.values()) {
    const status = String(job?.status || "");
    if (status === "queued" || status === "running" || status === "waiting_approval") {
      count += 1;
    }
  }
  return count;
}

function normalizeLlmClientRequestId(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (value.length > LLM_JOB_CLIENT_REQUEST_ID_MAX_CHARS) {
    throw makeApiError(400, "invalid_client_request_id", "", {
      max: LLM_JOB_CLIENT_REQUEST_ID_MAX_CHARS,
    });
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw makeApiError(
      400,
      "invalid_client_request_id",
      "clientRequestId contains unsupported characters"
    );
  }
  return value;
}

function isActiveLlmJobStatus(statusRaw) {
  const status = String(statusRaw || "");
  return status === "queued" || status === "running" || status === "waiting_approval";
}

function findActiveLlmJobBySessionId(sessionIdRaw) {
  const sessionId = normalizeLlmExecutionSessionId(sessionIdRaw);
  if (!sessionId) return null;
  for (let i = llmJobOrder.length - 1; i >= 0; i -= 1) {
    const jobId = llmJobOrder[i];
    const job = llmJobsById.get(jobId);
    if (!job) continue;
    if (String(job.sessionId || "") !== sessionId) continue;
    if (!isActiveLlmJobStatus(job.status)) continue;
    return job;
  }
  return null;
}

function findLlmJobByClientRequestId(clientRequestIdRaw, opts = {}) {
  const clientRequestId = normalizeLlmClientRequestId(clientRequestIdRaw);
  if (!clientRequestId) return null;
  const sessionId = normalizeLlmExecutionSessionId(opts.sessionId);
  for (let i = llmJobOrder.length - 1; i >= 0; i -= 1) {
    const jobId = llmJobOrder[i];
    const job = llmJobsById.get(jobId);
    if (!job) continue;
    if (String(job.clientRequestId || "") !== clientRequestId) continue;
    if (sessionId && String(job.sessionId || "") !== sessionId) continue;
    return job;
  }
  return null;
}

function createLlmJob(payload = {}, meta = {}) {
  pruneLlmJobStorage();
  if (activeLlmJobCount() >= LLM_JOB_MAX_ACTIVE) {
    throw makeApiError(
      429,
      "job_capacity_exceeded",
      `too many active jobs (max=${LLM_JOB_MAX_ACTIVE})`,
      { maxActiveJobs: LLM_JOB_MAX_ACTIVE }
    );
  }
  const createdAt = jobNowIso();
  const jobId = `llmjob_${randomUUID()}`;
  const job = {
    jobId,
    status: "queued",
    createdAt,
    updatedAt: createdAt,
    startedAt: "",
    completedAt: "",
    mode: String(meta.mode || ""),
    endpoint: String(meta.endpoint || "/stream-tts"),
    route: "",
    modelRef: "",
    clientRequestId: String(meta.clientRequestId || ""),
    sessionId: String(payload?.sessionId || ""),
    requestPayload: payload && typeof payload === "object" ? payload : {},
    reply: "",
    toolCalls: 0,
    rootRelativePath: "",
    selectedSkillPath: "",
    contextUsage: null,
    lastEventSeq: 0,
    lastAudioChunkSeq: -1,
    nextEventSeq: 1,
    events: [],
    subscribers: new Set(),
    pendingApprovals: new Map(),
    abortController: new AbortController(),
    runPromise: null,
    error: null,
  };
  llmJobsById.set(jobId, job);
  llmJobOrder.push(jobId);
  return job;
}

function getLlmJobById(rawJobId) {
  const jobId = String(rawJobId || "").trim();
  if (!jobId) return null;
  return llmJobsById.get(jobId) || null;
}

function sweepRunnerWsTtsOperationJobs(nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  for (const [operationId, entry] of runnerWsTtsJobIdByOperationId.entries()) {
    const updatedAtMs = Number(entry?.updatedAtMs || entry?.createdAtMs || 0);
    const expired = updatedAtMs > 0 && (updatedAtMs + RUNNER_WS_TTS_OPERATION_TTL_MS) < now;
    const jobId = String(entry?.jobId || "").trim();
    if (!jobId || expired || !getLlmJobById(jobId)) {
      runnerWsTtsJobIdByOperationId.delete(operationId);
    }
  }
  if (runnerWsTtsJobIdByOperationId.size <= RUNNER_WS_TTS_OPERATION_MAX_ENTRIES) return;
  const overflow = runnerWsTtsJobIdByOperationId.size - RUNNER_WS_TTS_OPERATION_MAX_ENTRIES;
  const oldest = Array.from(runnerWsTtsJobIdByOperationId.entries())
    .sort((a, b) => Number(a[1]?.updatedAtMs || 0) - Number(b[1]?.updatedAtMs || 0))
    .slice(0, overflow);
  for (const [operationId] of oldest) {
    runnerWsTtsJobIdByOperationId.delete(operationId);
  }
}

function rememberRunnerWsTtsOperationJob(operationIdRaw, job) {
  const operationId = String(operationIdRaw || "").trim();
  const jobId = String(job?.jobId || job || "").trim();
  if (!operationId || !jobId) return false;
  sweepRunnerWsTtsOperationJobs();
  const now = Date.now();
  const existing = runnerWsTtsJobIdByOperationId.get(operationId) || null;
  runnerWsTtsJobIdByOperationId.set(operationId, {
    jobId,
    createdAtMs: Number(existing?.createdAtMs || now),
    updatedAtMs: now,
  });
  sweepRunnerWsTtsOperationJobs();
  return true;
}

function resolveRunnerWsTtsOperationJob(operationIdRaw) {
  const operationId = String(operationIdRaw || "").trim();
  if (!operationId) return null;
  sweepRunnerWsTtsOperationJobs();
  const entry = runnerWsTtsJobIdByOperationId.get(operationId) || null;
  const job = entry ? getLlmJobById(entry.jobId) : null;
  if (!job) {
    runnerWsTtsJobIdByOperationId.delete(operationId);
    return null;
  }
  entry.updatedAtMs = Date.now();
  return job;
}

const runnerWsLlmRelayIdentities = createRunnerWsLlmRelayIdentityIndex({
  getRelay: (relayId) => codexWsRelaysById.get(relayId) || null,
  ttlMs: RUNNER_WS_LLM_OPERATION_TTL_MS,
  maxEntries: RUNNER_WS_LLM_OPERATION_MAX_ENTRIES,
});

function llmJobSetStatus(job, status) {
  if (!job) return;
  job.status = String(status || job.status || "");
  job.updatedAt = jobNowIso();
  if ((job.status === "completed" || job.status === "failed" || job.status === "cancelled") && !job.completedAt) {
    job.completedAt = job.updatedAt;
  }
}

function llmJobPruneEvents(job) {
  if (!job || !Array.isArray(job.events)) return;
  if (job.events.length <= LLM_JOB_EVENT_MAX) return;
  const removableIndexes = [];
  for (let i = 0; i < job.events.length; i += 1) {
    const t = String(job.events[i]?.type || "");
    if (t === "progress" || t === "text_delta" || t === "segment_queued" || t === "segment_tts_started" || t === "segment_tts_done") {
      removableIndexes.push(i);
    }
  }
  let removeCount = job.events.length - LLM_JOB_EVENT_MAX;
  while (removeCount > 0 && removableIndexes.length > 0) {
    const idx = removableIndexes.shift();
    if (!Number.isInteger(idx)) continue;
    if (!job.events[idx]) continue;
    job.events[idx] = null;
    removeCount -= 1;
  }
  if (removeCount > 0) {
    for (let i = 0; i < job.events.length && removeCount > 0; i += 1) {
      if (!job.events[i]) continue;
      job.events[i] = null;
      removeCount -= 1;
    }
  }
  job.events = job.events.filter(Boolean);
}

function llmJobEmit(job, payload) {
  if (!job || !payload || typeof payload !== "object") return false;
  if (payload.type === "audio_chunk" && Number.isInteger(payload.seq)) job.lastAudioChunkSeq = payload.seq;
  const event = {
    ...payload,
    eventSeq: job.nextEventSeq,
    at: String(payload?.at || jobNowIso()),
  };
  job.nextEventSeq += 1;
  job.lastEventSeq = Number(event.eventSeq || 0);
  job.updatedAt = String(event.at || jobNowIso());
  job.events.push(event);
  llmJobPruneEvents(job);
  const subscribers = job.subscribers instanceof Set ? Array.from(job.subscribers.values()) : [];
  for (const subscriber of subscribers) {
    if (isRunnerWsEnvelopeClient(subscriber)) {
      sendRunnerWsTtsEnvelope(subscriber, job, event);
    } else {
      sendWsJson(subscriber, event);
    }
  }
  return true;
}

function llmJobAttachSubscriber(job, ws, opts = {}) {
  if (!job || !ws) return false;
  if (!(job.subscribers instanceof Set)) job.subscribers = new Set();
  job.subscribers.add(ws);
  const sinceSeqRaw = Number(opts.sinceSeq || 0);
  const sinceSeq = Number.isFinite(sinceSeqRaw) ? Math.max(0, Math.floor(sinceSeqRaw)) : 0;
  const snapshot = llmJobSnapshot(job, { includeEvents: false });
  const snapshotEvent = {
    type: "job_snapshot",
    ...snapshot,
  };
  if (isRunnerWsEnvelopeClient(ws)) {
    sendRunnerWsTtsEnvelope(ws, job, snapshotEvent);
  } else {
    sendWsJson(ws, snapshotEvent);
  }
  for (const event of job.events) {
    if (Number(event?.eventSeq || 0) <= sinceSeq) continue;
    if (isRunnerWsEnvelopeClient(ws)) {
      sendRunnerWsTtsEnvelope(ws, job, event);
    } else {
      sendWsJson(ws, event);
    }
  }
  return true;
}

function llmJobDetachSubscriber(job, ws) {
  if (!job || !ws) return false;
  if (!(job.subscribers instanceof Set)) return false;
  return job.subscribers.delete(ws);
}

function llmJobCancel(job, reason = "cancelled") {
  if (!job) return false;
  if (job.abortController && !job.abortController.signal.aborted) {
    job.abortController.abort();
  }
  llmJobSetStatus(job, "cancelled");
  llmJobEmit(job, {
    type: "cancelled",
    reason: String(reason || "cancelled"),
    message: String(reason || "cancelled"),
  });
  for (const [requestId, pending] of job.pendingApprovals.entries()) {
    job.pendingApprovals.delete(requestId);
    clearTimeout(pending.timer);
    pending.reject(new Error("job cancelled"));
  }
  pruneLlmJobStorage();
  return true;
}

function normalizeSpeedScaleForTtsEstimate(speedScale) {
  const value = Number(speedScale);
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.max(0.5, Math.min(2.0, value));
}

function estimateStreamTtsSegmentDurationMs(text, speedScale) {
  const normalizedText = String(text || "").trim();
  if (!normalizedText) return 0;
  const normalizedSpeedScale = normalizeSpeedScaleForTtsEstimate(speedScale);
  const charsPerSec = Math.max(0.1, STREAM_TTS_EST_BASE_CHARS_PER_SEC * normalizedSpeedScale);
  return Math.max(0, Math.round((normalizedText.length / charsPerSec) * 1000));
}

function stripYouTubeTags(raw) {
  return String(raw || "").replace(/[{\uFF5B]\s*youtube\s*[:\uFF1A]\s*[A-Za-z0-9_-]{1,32}\s*[}\uFF5D]/gi, "");
}

function stripMarkdownAndUrlsForTts(raw) {
  return String(raw || "")
    .replace(/[{\uFF5B]?\s*youtube\s*[:\uFF1A]\s*[A-Za-z0-9_-]{0,64}\s*[}\uFF5D]?/gi, " ")
    .replace(/```([\s\S]*?)```/g, "$1")
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/\bhttps?\s*[:\uFF1A]\s*\/\/[^\s]+/gi, " ")
    .replace(/\bwww\.[^\s]+/gi, " ")
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|net|org|jp|io|co|dev|ai|app|gg|tv|info|biz|xyz|me|ly)(?:\/[^\s]*)?/gi, " ")
    .replace(/(?:https?:\/\/|www\.)[^\s<>"')\]}]+/gi, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)([^*_]+)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/^[ \t]*#{1,6}[ \t]*/gm, "")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "")
    .replace(/^[ \t]*(?:-{3,}|_{3,}|\*{3,})[ \t]*$/gm, "")
    .replace(/[`*_#~|[\]{}()<>]/g, " ")
    .replace(/\\/g, "");
}

function sanitizeTtsInputText(raw) {
  return stripMarkdownAndUrlsForTts(stripYouTubeTags(raw)).replaceAll(TTS_SEGMENT_BOUNDARY, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function createRunnerStreamTtsSegments({ emit, signal, publicBaseUrl, ttsProvider, voiceId, speedScale,
  modelId, outputFormat, languageCode, audioEncoding, applyLanguageTextNormalization, audioQuality }) {
  const normalizedSpeed = normalizeSpeedScaleForTtsEstimate(speedScale);
  return createStreamTtsSegments({
    emit, signal, speedScale: normalizedSpeed,
    sanitizeText: sanitizeTtsInputText,
    estimateDurationMs: estimateStreamTtsSegmentDurationMs,
    synthesizeSegment: async (text, seq) => {
      try {
        const synthesisStartedAt = performance.now();
        const tts = await runTtsByProvider(ttsProvider, text, {
          voiceId: voiceId || undefined,
          modelId: modelId || undefined,
          outputFormat: outputFormat || undefined,
          languageCode: languageCode || undefined,
          audioEncoding: audioEncoding || undefined,
          applyLanguageTextNormalization,
          speedScale,
          audioQuality,
        });
        const synthesisMs = performance.now() - synthesisStartedAt;
        const registrationStartedAt = performance.now();
        const media = await registerTtsMedia(tts.audioBuffer, tts.mimeType, publicBaseUrl);
        const mediaRegistrationMs = performance.now() - registrationStartedAt;
        return {
          synthesisMs, mediaRegistrationMs,
          audioUrl: media.audioUrl, audioBytes: media.audioBytes, mimeType: tts.mimeType,
          provider: tts.provider, voiceId: tts.voiceId, speedScale: tts.speedScale,
          audioQuality: tts.audioQuality,
        };
      } catch (error) {
        if (isApiError(error)) throw error;
        throw new Error(`stream-tts segment failed: seq=${seq} provider=${ttsProvider} message=${errorMessage(error)}`);
      }
    },
  });
}

// Shared by ordinary voice turns and subscribed consultation turns. Both use
// the same job transport, sentence segmenter, provider and cancellation path.
function createVoiceTurnSpeech(operationId, tts, voice, publicBaseUrl) {
  let job = null, segments = null, finishing = false;
  const inactive = () => !job || job.abortController.signal.aborted || ["cancelled", "failed", "completed"].includes(job.status);
  function fail(error) {
    if (inactive()) return;
    segments?.cancel();
    const detail = errorMessage(error);
    job.error = { error: "stream_tts_failed", message: detail, detail };
    llmJobSetStatus(job, "failed");
    llmJobEmit(job, { type: "error", ...job.error });
  }
  try {
    job = createLlmJob({}, { mode: "voice", endpoint: "voice.turn", clientRequestId: operationId });
    job.startedAt = jobNowIso(); llmJobSetStatus(job, "running");
    rememberRunnerWsTtsOperationJob(operationId, job);
    llmJobEmit(job, { type: "job_started", jobId: job.jobId, mode: "voice", endpoint: "voice.turn" });
    if (!tts || typeof tts !== "object") throw new Error("Voice TTS speedScale is required");
    const speedScale = parseOptionalSpeedScale(tts.speedScale), ttsProvider = voice.ttsProvider;
    if (speedScale === undefined) throw new Error("Voice TTS speedScale is required");
    if (!isSupportedTtsProvider(ttsProvider)) throw new Error(`Unsupported ttsProvider: ${ttsProvider}`);
    const validation = validateTtsProviderRequirements(ttsProvider, "/stream-tts");
    if (validation) throw new Error(validation.payload.message || validation.payload.error);
    segments = createRunnerStreamTtsSegments({ emit: (event) => llmJobEmit(job, event),
      signal: job.abortController.signal, publicBaseUrl, ttsProvider, voiceId: voice.voiceId,
      speedScale, audioQuality: tts.audioQuality });
    llmJobEmit(job, { type: "started", provider: ttsProvider, route: "voice.turn", mode: "voice" });
  } catch (error) { fail(error); }
  return {
    get job() { return job; },
    append(delta) { if (!inactive()) segments?.append(delta); },
    complete(text) {
      if (inactive() || !segments || finishing) return;
      finishing = true;
      job.reply = text;
      job.runPromise = segments.finish().then(() => {
        if (inactive()) return;
        llmJobSetStatus(job, "completed"); llmJobEmit(job, { type: "done", reply: text }); pruneLlmJobStorage();
      }).catch(fail);
    },
    fail,
    cancel(reason = "voice_cancelled") { segments?.cancel(); if (job && job.status !== "cancelled") llmJobCancel(job, reason); },
  };
}

function normalizeStreamTtsMode(raw) {
  const mode = String(raw || "").trim().toLowerCase();
  if (!mode || mode === "text") return "text";
  throw makeApiError(400, "stream_tts_mode_invalid", "only mode=text is supported");
}

function parseOptionalSpeedScale(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error("speedScale must be a number");
  }
  if (value <= 0) {
    throw new Error("speedScale must be greater than 0");
  }
  return Math.max(0.5, Math.min(2.0, value));
}

async function runCommandCapture(bin, args, opts = {}) {
  const result = await runCommandWithCapture(bin, args, {
    timeoutMs: Number(opts.timeoutMs || NEAR_UNLIMITED_TIMEOUT_MS),
    cwd: opts.cwd,
    env: opts.env,
    maxOutputBytes: Number(opts.maxOutputBytes || 128 * 1024),
  });
  if (result.timedOut) {
    throw new Error(`${bin} timed out after ${result.timeoutMs}ms`);
  }
  if (result.exitCode !== 0) {
    throw new Error(`${bin} exited with code ${result.exitCode}: ${result.stderr.trim()}`);
  }
  return {
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
  };
}

function splitCommandLine(raw) {
  const input = String(raw || "").trim();
  if (!input) return [];
  const parts = [];
  let token = "";
  let quote = "";
  let escaping = false;
  for (const ch of input) {
    if (escaping) {
      token += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = "";
      } else {
        token += ch;
      }
      continue;
    }
    if (ch === "'" || ch === "\"") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (token) {
        parts.push(token);
        token = "";
      }
      continue;
    }
    token += ch;
  }
  if (quote) {
    throw makeToolError("invalid_command_line", "unclosed quote in command line");
  }
  if (escaping) {
    token += "\\";
  }
  if (token) parts.push(token);
  return parts;
}

async function runCommandWithCapture(bin, args, opts = {}) {
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs || NEAR_UNLIMITED_TIMEOUT_MS));
  const cwd = opts.cwd ? path.resolve(opts.cwd) : undefined;
  const env = opts.env && typeof opts.env === "object" ? opts.env : process.env;
  const maxOutputBytes = Math.max(256, Number(opts.maxOutputBytes || 65536));

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  let stdout = "";
  let stderr = "";
  const startedAt = Date.now();
  let resolved = false;

  try {
    const runResult = await new Promise((resolve) => {
      const child = spawn(bin, args, {
        env,
        cwd,
        signal: controller.signal,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const finish = (payload) => {
        if (resolved) return;
        resolved = true;
        resolve(payload);
      };
      child.stdout.on("data", (d) => {
        const chunk = String(d || "");
        if (stdout.length < maxOutputBytes) {
          stdout += chunk.slice(0, Math.max(0, maxOutputBytes - stdout.length));
        }
      });
      child.stderr.on("data", (d) => {
        const chunk = String(d || "");
        if (stderr.length < maxOutputBytes) {
          stderr += chunk.slice(0, Math.max(0, maxOutputBytes - stderr.length));
        }
      });
      child.on("error", (err) => finish({
        exitCode: -1,
        error: err instanceof Error ? err.message : String(err),
      }));
      child.on("close", (code) => {
        finish({
          exitCode: Number.isFinite(Number(code)) ? Number(code) : -1,
          error: "",
        });
      });
    });
    return {
      command: String(bin || ""),
      args: Array.isArray(args) ? args.map((item) => String(item || "")) : [],
      timeoutMs,
      timedOut,
      durationMs: Date.now() - startedAt,
      exitCode: Number(runResult?.exitCode ?? -1),
      stdout,
      stderr: runResult?.error
        ? `${stderr}\n${String(runResult.error)}`.trim()
        : stderr,
    };
  } catch (err) {
    return {
      command: String(bin || ""),
      args: Array.isArray(args) ? args.map((item) => String(item || "")) : [],
      timeoutMs,
      timedOut,
      durationMs: Date.now() - startedAt,
      exitCode: -1,
      stdout,
      stderr: `${stderr}\n${errorMessage(err)}`.trim(),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWhamUsage(accessToken, accountId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CODEX_CLI_STATUS_HTTP_TIMEOUT_MS);
  try {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    };
    if (String(accountId || "").trim()) {
      headers["ChatGPT-Account-Id"] = String(accountId).trim();
    }
    const response = await fetch(CODEX_CLI_WHAM_USAGE_URL, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    const raw = await response.text().catch(() => "");
    if (!response.ok) {
      throw new Error(`wham usage failed (${response.status}): ${raw}`);
    }
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error("wham usage returned non-JSON response");
    }
    return payload;
  } catch (err) {
    const isAbort = String(err?.name || "").toLowerCase() === "aborterror";
    if (isAbort) {
      throw new Error(`wham usage timeout (${CODEX_CLI_STATUS_HTTP_TIMEOUT_MS}ms)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCodexCliStatusSnapshotLeased() {
  const startedAt = Date.now();
  const profiles = await codexAuthService.snapshot();
  if (profiles.profiles.length > 0) {
    if (!profiles.activeAuthId) throw new Error("active auth profile unavailable");
    await codexAuthService.refreshRateLimits(profiles.activeAuthId);
    const profile = await codexAuthService.read(profiles.activeAuthId);
    const formatted = await codexUsageService.snapshot(profile.accountId);
    if (!formatted?.limitLines.length) throw new Error("profile usage payload missing 5h/weekly windows");
    return { ...formatted, exitCode: 0, durationMs: Date.now() - startedAt };
  }
  let triedAuthRefresh = false;
  while (true) {
    const auth = await resolveCodexResponseAuth({ forceRefresh: triedAuthRefresh });
    const observedAt = Date.now();
    const whamUsage = await fetchWhamUsage(auth.accessToken, auth.accountId);
    if (!whamUsage?.rate_limit && !triedAuthRefresh) {
      triedAuthRefresh = true;
      continue;
    }
    buildCodexStatusFromWham(whamUsage); // Validate supported quota windows before persisting.
    const formatted = await codexUsageService.observe(auth.accountId, codexUsageFromWham(whamUsage), { observedAt });
    return {
      ...formatted,
      exitCode: 0,
      durationMs: Date.now() - startedAt,
    };
  }
}

function parseGitChangedFileList(rawStdout, opts = {}) {
  const nulTerminated = opts?.nulTerminated === true;
  const out = [];
  const seen = new Set();
  const lines = nulTerminated
    ? String(rawStdout || "").split("\0")
    : String(rawStdout || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const filePath = String(rawLine || "").trim();
    if (!filePath) continue;
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    out.push(filePath);
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

async function runGitChangedFileListCommand(args, opts = {}) {
  const cwd = String(opts?.cwd || "").trim() || WORKSPACE_ROOT;
  const gitArgs = ["-C", cwd, "-c", "core.quotepath=false", ...args];
  const result = await runCommandWithCapture("git", gitArgs, {
    timeoutMs: Math.max(10000, SANDBOXED_RUN_DEFAULT_TIMEOUT_MS),
    maxOutputBytes: Math.max(SANDBOXED_RUN_MAX_OUTPUT_BYTES, 512 * 1024),
  });
  if (result.timedOut) {
    throw new Error(`git command timed out: git ${args.join(" ")}`);
  }
  if (result.exitCode !== 0) {
    throw new Error(`git command failed (${result.exitCode}): git ${args.join(" ")} ${result.stderr || ""}`.trim());
  }
  return parseGitChangedFileList(result.stdout || "", { nulTerminated: gitArgs.includes("-z") });
}

async function fetchGitChangedFilesSnapshot(rawDirectory) {
  const directory = String(rawDirectory || "").trim();
  let cwd = await getWorkspaceRealPath();
  let canonicalDirectory = toUnixPath(cwd);
  if (directory) {
    try {
      const resolved = await resolveToolRoot(directory, { create: false });
      cwd = resolved.rootReal;
      canonicalDirectory = toUnixPath(resolved.rootReal);
    } catch (err) {
      const code = String(err?.code || "").toUpperCase();
      if (code === "ENOENT") {
        throw makeApiError(404, "directory_not_found", "directory not found");
      }
      throw makeApiError(400, "directory_invalid", errorMessage(err));
    }
  }
  const [branchStatus, branches, stagedFiles, unstagedDiffFiles, untrackedFiles] = await Promise.all([
    fetchGitBranchStatus({ cwd, runCommandWithCapture, timeoutMs: Math.max(10000, SANDBOXED_RUN_DEFAULT_TIMEOUT_MS) }),
    fetchGitBranches({ cwd, runCommandWithCapture, timeoutMs: Math.max(10000, SANDBOXED_RUN_DEFAULT_TIMEOUT_MS) }),
    runGitChangedFileListCommand(["diff", "--name-only", "--staged", "-z"], { cwd }),
    runGitChangedFileListCommand(["diff", "--name-only", "-z"], { cwd }),
    runGitChangedFileListCommand(["ls-files", "--others", "--exclude-standard", "-z"], { cwd }),
  ]);
  const unstagedSet = new Set();
  for (const filePath of unstagedDiffFiles) unstagedSet.add(filePath);
  for (const filePath of untrackedFiles) unstagedSet.add(filePath);
  const unstagedFiles = Array.from(unstagedSet).sort((a, b) => a.localeCompare(b));
  return {
    directory: canonicalDirectory,
    branchName: branchStatus.branchName,
    behindCount: branchStatus.behindCount,
    branches,
    stagedFiles,
    unstagedFiles,
    untrackedFiles,
    fetchedAt: new Date().toISOString(),
  };
}

async function executeWorkspaceShellScript(rawPath) {
  const target = await resolveWorkspaceShellScriptTarget(rawPath);
  const result = await runCommandWithCapture("bash", [target.resolved.realPath], {
    cwd: target.cwdAbs,
    timeoutMs: target.timeoutMs,
    maxOutputBytes: Math.max(SANDBOXED_RUN_MAX_OUTPUT_BYTES, 1024 * 1024),
  });
  return {
    ok: result.exitCode === 0 && !result.timedOut,
    path: target.resolved.relativePath,
    command: "bash",
    args: [target.resolved.relativePath],
    cwd: toUnixPath(path.relative(target.workspaceReal, target.cwdAbs)) || ".",
    timeoutMs: target.timeoutMs,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    exitCode: result.exitCode,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
  };
}

function resolveScriptExecutionTimeoutMs() {
  return Math.max(
    1000,
    Math.min(
      SCRIPT_EXEC_TIMEOUT_MS_MAX,
      Number(process.env.SCRIPT_EXEC_TIMEOUT_MS || SCRIPT_EXEC_TIMEOUT_MS_DEFAULT)
    )
  );
}

async function resolveWorkspaceShellScriptTarget(rawPath, opts = {}) {
  const requestedPath = String(rawPath || "").trim();
  if (!requestedPath) {
    throw makeApiError(400, "path_required", "path is required");
  }
  const workspaceReal = await getWorkspaceRealPath();
  let resolved;
  try {
    if (path.isAbsolute(requestedPath)) {
      if (!opts.allowExternal) {
        throw new Error("absolute script path requires confirmation");
      }
      const realPath = await fs.realpath(requestedPath);
      resolved = {
        absPath: requestedPath,
        realPath,
        exists: true,
        relativePath: isPathInsideRoot(workspaceReal, realPath)
          ? (toUnixPath(path.relative(workspaceReal, realPath)) || ".")
          : realPath,
      };
    } else {
      resolved = await resolvePathWithinToolRoot(workspaceReal, requestedPath, { defaultPath: "." });
    }
  } catch (err) {
    throw makeApiError(400, classifyPathResolutionError(err), errorMessage(err));
  }
  let stat;
  try {
    stat = await fs.stat(resolved.realPath);
  } catch (err) {
    const code = classifyFsError(err, "script_stat_failed");
    const status = code === "not_found" ? 404 : 400;
    throw makeApiError(status, code, errorMessage(err));
  }
  if (!stat.isFile()) {
    throw makeApiError(400, "not_a_file", "path is not a file");
  }
  if (!isShellScriptPath(resolved.relativePath)) {
    throw makeApiError(400, "script_extension_invalid", "only .sh, .command and .comman files can be executed");
  }
  if (opts.allowedRoot) {
    let allowedRootReal;
    try {
      allowedRootReal = await fs.realpath(String(opts.allowedRoot));
      const allowedRootStat = await fs.stat(allowedRootReal);
      if (!allowedRootStat.isDirectory()) throw new Error("allowed root is not a directory");
    } catch (err) {
      throw makeApiError(400, classifyPathResolutionError(err), errorMessage(err));
    }
    if (!isPathInsideRoot(allowedRootReal, resolved.realPath)) {
      throw makeApiError(400, "path_outside_root", "script path is outside the selected directory");
    }
  }
  const cwdAbs = path.dirname(resolved.realPath);
  const timeoutMs = resolveScriptExecutionTimeoutMs();
  return {
    workspaceReal,
    resolved,
    cwdAbs,
    timeoutMs,
  };
}

function appendScriptJobOutput(current, chunk, maxBytes) {
  const base = String(current || "");
  if (!chunk || base.length >= maxBytes) return base;
  const limit = Math.max(0, maxBytes - base.length);
  if (limit <= 0) return base;
  return base + String(chunk).slice(0, limit);
}

function formatScriptJobStatus(job) {
  if (!job) return "failed";
  if (job.status === "running" && job.killRequestedAtMs) return "stopping";
  if (job.status === "running") return "running";
  if (job.timedOut) return "timed_out";
  if (job.killRequestedAtMs) return "killed";
  return Number(job.exitCode) === 0 ? "completed" : "failed";
}

function toScriptJobSnapshot(job) {
  const startedAtMs = Number(job?.startedAtMs || 0);
  const finishedAtMs = Number(job?.finishedAtMs || 0);
  const durationMs = finishedAtMs > 0
    ? Math.max(0, finishedAtMs - startedAtMs)
    : Math.max(0, Date.now() - startedAtMs);
  return {
    jobId: String(job?.jobId || ""),
    path: String(job?.path || ""),
    command: job.command,
    args: [...job.args],
    cwd: String(job?.cwd || "."),
    pid: Number(job?.pid || 0),
    status: formatScriptJobStatus(job),
    timeoutMs: Number(job?.timeoutMs || 0),
    startedAtMs,
    startedAt: startedAtMs > 0 ? new Date(startedAtMs).toISOString() : "",
    finishedAtMs: finishedAtMs > 0 ? finishedAtMs : 0,
    finishedAt: finishedAtMs > 0 ? new Date(finishedAtMs).toISOString() : "",
    durationMs,
    exitCode: Number.isInteger(job?.exitCode) ? job.exitCode : null,
    timedOut: Boolean(job?.timedOut),
    signal: String(job?.signal || ""),
    killRequested: Boolean(job?.killRequestedAtMs),
    killRequestedAtMs: Number(job?.killRequestedAtMs || 0),
    killReason: String(job?.killReason || ""),
    stdout: String(job?.stdout || ""),
    stderr: String(job?.stderr || ""),
  };
}

function trimStoredScriptJobs() {
  if (scriptJobOrder.length <= SCRIPT_JOB_MAX_STORED) return;
  for (let idx = 0; idx < scriptJobOrder.length && scriptJobOrder.length > SCRIPT_JOB_MAX_STORED; ) {
    const jobId = scriptJobOrder[idx];
    const job = scriptJobsById.get(jobId);
    if (job && job.status === "running") {
      idx += 1;
      continue;
    }
    scriptJobOrder.splice(idx, 1);
    scriptJobsById.delete(jobId);
  }
}

function requestScriptJobTermination(job, reason = "manual") {
  if (!job || job.status !== "running") return false;
  if (!job.killRequestedAtMs) {
    job.killRequestedAtMs = Date.now();
    job.killReason = String(reason || "manual");
  }
  const child = job.child;
  if (!child || child.killed) return false;
  try {
    child.kill("SIGTERM");
  } catch {}
  if (job.killForceTimer) clearTimeout(job.killForceTimer);
  job.killForceTimer = setTimeout(() => {
    if (job.status !== "running") return;
    try {
      child.kill("SIGKILL");
    } catch {}
  }, SCRIPT_JOB_KILL_GRACE_MS);
  return true;
}

async function startWorkspaceShellScript(rawPath, opts = {}) {
  const target = await resolveWorkspaceShellScriptTarget(rawPath, opts);
  const maxOutputBytes = Math.max(SANDBOXED_RUN_MAX_OUTPUT_BYTES, 1024 * 1024);
  const startedAtMs = Date.now();
  const jobId = `script_${randomUUID()}`;
  const job = {
    jobId,
    path: target.resolved.relativePath,
    command: "bash",
    args: [target.resolved.realPath],
    cwd: target.cwdAbs,
    timeoutMs: target.timeoutMs,
    status: "running",
    startedAtMs,
    finishedAtMs: 0,
    durationMs: 0,
    exitCode: null,
    timedOut: false,
    signal: "",
    pid: 0,
    stdout: "",
    stderr: "",
    killRequestedAtMs: 0,
    killReason: "",
    timeoutTimer: null,
    killForceTimer: null,
    child: null,
  };

  scriptJobsById.set(jobId, job);
  scriptJobOrder.push(jobId);
  trimStoredScriptJobs();

  try {
    const child = spawn(job.command, job.args, {
      cwd: job.cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    job.child = child;
    job.pid = Number(child?.pid || 0);

    const finalize = ({ exitCode, signal, appendError }) => {
      if (job.status !== "running") return;
      if (appendError) {
        job.stderr = appendScriptJobOutput(job.stderr, `\n${appendError}`.trim(), maxOutputBytes);
      }
      job.status = "finished";
      job.finishedAtMs = Date.now();
      job.durationMs = Math.max(0, job.finishedAtMs - job.startedAtMs);
      job.exitCode = Number.isInteger(exitCode) ? exitCode : -1;
      job.signal = String(signal || "");
      if (job.timeoutTimer) clearTimeout(job.timeoutTimer);
      if (job.killForceTimer) clearTimeout(job.killForceTimer);
      job.timeoutTimer = null;
      job.killForceTimer = null;
      const status = formatScriptJobStatus(job);
      if (status !== "completed") {
        const error = Object.assign(new Error(`Script ${status} (exit ${job.exitCode}${job.signal ? `, ${job.signal}` : ""})`), {
          code: `script_${status}`,
        });
        try { opts.onFailed?.(error, { jobId }); }
        catch (observerError) { console.warn(`[script] failure observer failed: ${errorMessage(observerError)}`); }
      }
      try { opts.onSettled?.(); }
      catch (observerError) { console.warn(`[script] settlement observer failed: ${errorMessage(observerError)}`); }
      trimStoredScriptJobs();
    };

    child.stdout.on("data", (chunk) => {
      job.stdout = appendScriptJobOutput(job.stdout, String(chunk || ""), maxOutputBytes);
    });
    child.stderr.on("data", (chunk) => {
      job.stderr = appendScriptJobOutput(job.stderr, String(chunk || ""), maxOutputBytes);
    });
    child.on("error", (err) => {
      finalize({
        exitCode: -1,
        signal: "",
        appendError: errorMessage(err),
      });
    });
    child.on("close", (code, signal) => {
      finalize({
        exitCode: code,
        signal,
        appendError: "",
      });
    });

    job.timeoutTimer = setTimeout(() => {
      if (job.status !== "running") return;
      job.timedOut = true;
      requestScriptJobTermination(job, "timeout");
    }, target.timeoutMs);
  } catch (err) {
    job.status = "finished";
    job.finishedAtMs = Date.now();
    job.durationMs = Math.max(0, job.finishedAtMs - job.startedAtMs);
    job.exitCode = -1;
    job.stderr = appendScriptJobOutput(job.stderr, errorMessage(err), maxOutputBytes);
    try { opts.onFailed?.(Object.assign(new Error("Script failed to start"), { code: "script_start_failed" }), { jobId }); }
    catch (observerError) { console.warn(`[script] failure observer failed: ${errorMessage(observerError)}`); }
    try { opts.onSettled?.(); }
    catch (observerError) { console.warn(`[script] settlement observer failed: ${errorMessage(observerError)}`); }
  }

  return toScriptJobSnapshot(job);
}

function listWorkspaceShellScriptJobs() {
  const jobs = [];
  for (let idx = scriptJobOrder.length - 1; idx >= 0; idx -= 1) {
    const jobId = scriptJobOrder[idx];
    const job = scriptJobsById.get(jobId);
    if (!job) continue;
    jobs.push(toScriptJobSnapshot(job));
  }
  return jobs;
}

function killWorkspaceShellScriptJob(rawJobId) {
  const jobId = String(rawJobId || "").trim();
  if (!jobId) {
    throw makeApiError(400, "job_id_required", "jobId is required");
  }
  const job = scriptJobsById.get(jobId);
  if (!job) throw makeApiError(404, "job_not_found", "job not found");
  const running = job.status === "running";
  if (running) requestScriptJobTermination(job, "manual");
  return { ok: true, running, ...toScriptJobSnapshot(job) };
}
async function getHostGoogleCloudAccessTokenForYouTube() {
  try {
    const adc = await runCommandCapture("gcloud", ["auth", "application-default", "print-access-token"]);
    if (adc.stdout) return adc.stdout;
  } catch {}

  const fallback = await runCommandCapture("gcloud", ["auth", "print-access-token"]);
  if (!fallback.stdout) {
    throw new Error("failed to acquire Google Cloud access token from gcloud");
  }
  return fallback.stdout;
}

async function fetchTtsWithTimeout(label, url, init = {}) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TTS_FETCH_TIMEOUT_MS) });
  } catch (err) {
    const name = String(err?.name || "").toLowerCase();
    if (name === "timeouterror" || name === "aborterror") {
      throw new Error(`${label} timeout (${TTS_FETCH_TIMEOUT_MS}ms)`);
    }
    throw err;
  }
}

function googleTtsHeaders(accessToken, projectId) {
  const headers = {
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json; charset=utf-8",
  };
  if (projectId) {
    headers["x-goog-user-project"] = projectId;
  }
  return headers;
}

function normalizeYouTubeVideoIds(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const id = String(item || "").trim();
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 20) break;
  }
  return out;
}

function parseYouTubeViewCount(raw) {
  const value = Number(String(raw ?? "").trim());
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

async function fetchYouTubeVideosMetadata(videoIds) {
  const normalizedIds = normalizeYouTubeVideoIds(videoIds);
  if (normalizedIds.length === 0) {
    throw makeApiError(400, "video_ids_required", "videoIds must include at least one YouTube video ID");
  }
  const url = new URL("https://youtube.googleapis.com/youtube/v3/videos");
  url.searchParams.set("part", "snippet,statistics");
  url.searchParams.set("id", normalizedIds.join(","));
  url.searchParams.set("maxResults", String(Math.min(normalizedIds.length, 20)));
  url.searchParams.set(
    "fields",
    "items(id,snippet/channelTitle,snippet/publishedAt,statistics/viewCount)"
  );
  const requestHeaders = {
    accept: "application/json",
  };
  if (YOUTUBE_API_KEY) {
    url.searchParams.set("key", YOUTUBE_API_KEY);
  } else {
    const accessToken = await getHostGoogleCloudAccessTokenForYouTube();
    requestHeaders.authorization = `Bearer ${accessToken}`;
    if (GOOGLE_CLOUD_PROJECT_ID) {
      requestHeaders["x-goog-user-project"] = GOOGLE_CLOUD_PROJECT_ID;
    }
  }
  const response = await fetch(url, {
    method: "GET",
    headers: requestHeaders,
  });
  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    if (
      !YOUTUBE_API_KEY &&
      response.status === 403 &&
      /ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientPermissions|Insufficient Permission/i.test(bodyText)
    ) {
      throw new Error(
        "youtube videos failed (403): insufficient auth scopes for gcloud token. set YOUTUBE_API_KEY in private_runner/.env"
      );
    }
    throw new Error(`youtube videos failed (${response.status}): ${bodyText}`);
  }
  const data = await response.json().catch(() => ({}));
  const items = Array.isArray(data?.items) ? data.items : [];
  const results = items.map((item) => ({
    videoId: String(item?.id || "").trim(),
    channelTitle: String(item?.snippet?.channelTitle || "").trim(),
    publishedAt: String(item?.snippet?.publishedAt || "").trim(),
    viewCount: parseYouTubeViewCount(item?.statistics?.viewCount),
  })).filter((item) => /^[A-Za-z0-9_-]{11}$/.test(item.videoId));
  return results;
}

async function runGoogleCloudTts(text, opts = {}) {
  const languageCode = String(opts.languageCode || GOOGLE_CLOUD_TTS_LANGUAGE_CODE).trim();
  const voiceName = String(opts.voiceId || opts.voiceName || GOOGLE_CLOUD_TTS_VOICE_NAME).trim();
  const audioEncoding = String(opts.audioEncoding || GOOGLE_CLOUD_TTS_AUDIO_ENCODING).trim().toUpperCase();
  const speedScale = typeof opts.speedScale === "number" ? opts.speedScale : undefined;
  const { accessToken, projectId } = await googleCloudService.accessToken();

  const response = await fetchTtsWithTimeout("google tts", `${GOOGLE_CLOUD_TTS_API_BASE_URL}/v1/text:synthesize`, {
    method: "POST",
    headers: googleTtsHeaders(accessToken, projectId),
    body: JSON.stringify({
      input: { text },
      voice: {
        languageCode,
        name: voiceName,
      },
      audioConfig: {
        audioEncoding,
        ...(typeof speedScale === "number" ? { speakingRate: speedScale } : {}),
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`google tts failed (${response.status})`);
  }

  const data = await response.json().catch(() => ({}));
  const audioContent = String(data?.audioContent || "").trim();
  if (!audioContent) {
    throw new Error("google tts returned empty audio");
  }

  return {
    audioBuffer: Buffer.from(audioContent, "base64"),
    voiceId: voiceName,
    languageCode,
    audioEncoding,
    speedScale,
  };
}

async function listGoogleCloudVoices(opts = {}) {
  const languageCode = String(opts.languageCode || GOOGLE_CLOUD_TTS_LANGUAGE_CODE).trim();
  const { accessToken, projectId } = await googleCloudService.accessToken();
  const url = new URL(`${GOOGLE_CLOUD_TTS_API_BASE_URL}/v1/voices`);
  if (languageCode) {
    url.searchParams.set("languageCode", languageCode);
  }

  const response = await fetchTtsWithTimeout("google voices", url, {
    method: "GET",
    headers: googleTtsHeaders(accessToken, projectId),
  });
  if (!response.ok) {
    throw new Error(`google voices failed (${response.status})`);
  }

  const data = await response.json().catch(() => ({}));
  const rawVoices = Array.isArray(data?.voices) ? data.voices : [];
  return rawVoices.map((voice) => ({
    voiceId: String(voice?.name || ""),
    name: String(voice?.name || ""),
    category: String(voice?.ssmlGender || ""),
    previewUrl: "",
    languageCodes: Array.isArray(voice?.languageCodes) ? voice.languageCodes : [],
  })).filter((voice) => voice.voiceId);
}

async function listAivisSpeechVoices() {
  const apiBaseUrl = await ensureAivisSpeechReady();
  const response = await fetchTtsWithTimeout("aivisspeech voices", new URL("/speakers", apiBaseUrl), {
    method: "GET",
  });
  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(`aivisspeech voices failed (${response.status}): ${bodyText}`);
  }

  const data = await response.json().catch(() => []);
  const rawSpeakers = Array.isArray(data) ? data : [];
  const voices = [];
  for (const speaker of rawSpeakers) {
    const speakerName = String(speaker?.name || "").trim();
    const styles = Array.isArray(speaker?.styles) ? speaker.styles : [];
    for (const style of styles) {
      const voiceId = normalizeAivisSpeechSpeakerId(style?.id);
      if (!voiceId) continue;
      const styleName = String(style?.name || "").trim();
      const styleType = String(style?.type || "").trim();
      voices.push({
        voiceId,
        name: styleName ? `${speakerName} / ${styleName}` : speakerName,
        category: styleType || speakerName,
        previewUrl: "",
      });
    }
  }
  return voices;
}

async function resolveAivisSpeechSpeakerId(preferredVoiceId) {
  const candidate = normalizeAivisSpeechSpeakerId(preferredVoiceId || AIVISSPEECH_SPEAKER);
  if (candidate) return candidate;

  const voices = await listAivisSpeechVoices();
  const fallbackVoiceId = String(voices[0]?.voiceId || "");
  if (!fallbackVoiceId) {
    throw new Error("aivisspeech voice is unavailable. install a model and check /speakers");
  }
  return fallbackVoiceId;
}

async function runAivisSpeechTts(text, opts = {}) {
  const apiBaseUrl = await ensureAivisSpeechReady();
  const speakerId = await resolveAivisSpeechSpeakerId(opts.voiceId || "");
  const speedScale = typeof opts.speedScale === "number" ? opts.speedScale : undefined;

  const audioQueryUrl = new URL("/audio_query", apiBaseUrl);
  audioQueryUrl.searchParams.set("speaker", speakerId);
  audioQueryUrl.searchParams.set("text", text);
  const audioQueryRes = await fetchTtsWithTimeout("aivisspeech audio_query", audioQueryUrl, {
    method: "POST",
  });
  if (!audioQueryRes.ok) {
    const bodyText = await audioQueryRes.text().catch(() => "");
    throw new Error(`aivisspeech audio_query failed (${audioQueryRes.status}): ${bodyText}`);
  }

  const audioQuery = await audioQueryRes.json().catch(() => null);
  if (!audioQuery || typeof audioQuery !== "object") {
    throw new Error("aivisspeech audio_query returned invalid payload");
  }
  if (typeof speedScale === "number") {
    audioQuery.speedScale = speedScale;
  }

  const synthesisUrl = new URL("/synthesis", apiBaseUrl);
  synthesisUrl.searchParams.set("speaker", speakerId);
  const synthesisRes = await fetchTtsWithTimeout("aivisspeech synthesis", synthesisUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(audioQuery),
  });
  if (!synthesisRes.ok) {
    const bodyText = await synthesisRes.text().catch(() => "");
    throw new Error(`aivisspeech synthesis failed (${synthesisRes.status}): ${bodyText}`);
  }

  const audioBuffer = Buffer.from(await synthesisRes.arrayBuffer());
  if (!audioBuffer.length) {
    throw new Error("aivisspeech synthesis returned empty audio");
  }

  return {
    audioBuffer,
    voiceId: speakerId,
    speedScale: Number.isFinite(Number(audioQuery.speedScale))
      ? Number(audioQuery.speedScale)
      : undefined,
  };
}

async function runElevenLabsTts(text, opts = {}) {
  const voiceId = opts.voiceId || ELEVENLABS_VOICE_ID;
  const modelId = opts.modelId || ELEVENLABS_TTS_MODEL;
  const outputFormat = opts.outputFormat || ELEVENLABS_OUTPUT_FORMAT;

  const url = new URL(`${ELEVENLABS_API_BASE_URL}/v1/text-to-speech/${encodeURIComponent(voiceId)}`);
  url.searchParams.set("output_format", outputFormat);

  const payload = {
    text,
    model_id: modelId,
  };
  if (typeof opts.applyLanguageTextNormalization === "boolean") {
    payload.apply_language_text_normalization = opts.applyLanguageTextNormalization;
  }

  const response = await fetchTtsWithTimeout("elevenlabs tts", url, {
    method: "POST",
    headers: {
      "xi-api-key": ELEVENLABS_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(`elevenlabs tts failed (${response.status}): ${bodyText}`);
  }

  const audioBuffer = Buffer.from(await response.arrayBuffer());
  if (!audioBuffer.length) {
    throw new Error("elevenlabs tts returned empty audio");
  }

  return {
    audioBuffer,
    voiceId,
    modelId,
    outputFormat,
  };
}

async function listElevenLabsVoices() {
  const response = await fetchTtsWithTimeout("elevenlabs voices", `${ELEVENLABS_API_BASE_URL}/v1/voices`, {
    method: "GET",
    headers: {
      "xi-api-key": ELEVENLABS_API_KEY,
    },
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(`elevenlabs voices failed (${response.status}): ${bodyText}`);
  }

  const data = await response.json().catch(() => ({}));
  const rawVoices = Array.isArray(data?.voices) ? data.voices : [];
  return rawVoices.map((voice) => ({
    voiceId: String(voice?.voice_id || ""),
    name: String(voice?.name || ""),
    category: String(voice?.category || ""),
    previewUrl: String(voice?.preview_url || ""),
    labels: voice?.labels && typeof voice.labels === "object" ? voice.labels : {},
  })).filter((voice) => voice.voiceId);
}

function validateTtsProviderRequirements(ttsProvider, endpointName) {
  if (ttsProvider === "elevenlabs" && !ELEVENLABS_API_KEY) {
    return {
      status: 500,
      payload: {
        error: "tts_key_missing",
        message: `ELEVENLABS_API_KEY is required for ${endpointName} when ttsProvider=elevenlabs`,
      },
    };
  }
  return null;
}

async function runTtsByProvider(ttsProvider, text, opts = {}) {
  const audioQuality = opts.audioQuality === undefined ? "standard" : opts.audioQuality;
  if (audioQuality !== "standard" && audioQuality !== "lightweight") {
    throw makeApiError(400, "audio_quality_invalid", "audioQuality must be standard or lightweight");
  }
  const lightweight = audioQuality === "lightweight";
  if (ttsProvider === "google") {
    const tts = await runGoogleCloudTts(text, {
      voiceId: opts.voiceId || undefined,
      languageCode: opts.languageCode || undefined,
      audioEncoding: lightweight ? "MP3" : opts.audioEncoding || undefined,
      speedScale: typeof opts.speedScale === "number" ? opts.speedScale : undefined,
    });
    return {
      audioBuffer: lightweight ? await convertTtsAudioToMp3(tts.audioBuffer, { audioQuality }) : tts.audioBuffer,
      mimeType: lightweight ? "audio/mpeg" : googleAudioEncodingToMimeType(tts.audioEncoding),
      audioQuality,
      provider: "google",
      voiceId: tts.voiceId,
      languageCode: tts.languageCode,
      audioEncoding: tts.audioEncoding,
      speedScale: tts.speedScale,
    };
  }

  if (ttsProvider === "aivisspeech") {
    const tts = await runAivisSpeechTts(text, {
      voiceId: opts.voiceId || undefined,
      speedScale: typeof opts.speedScale === "number" ? opts.speedScale : undefined,
    });
    const audioBuffer = await convertTtsAudioToMp3(tts.audioBuffer, { audioQuality, inputFormat: "wav" });
    return {
      audioBuffer,
      mimeType: "audio/mpeg",
      provider: "aivisspeech",
      audioQuality,
      voiceId: tts.voiceId,
      speedScale: tts.speedScale,
    };
  }

  const tts = await runElevenLabsTts(text, {
    voiceId: opts.voiceId || undefined,
    modelId: opts.modelId || undefined,
    outputFormat: lightweight ? "mp3_44100_128" : opts.outputFormat || undefined,
    applyLanguageTextNormalization: opts.applyLanguageTextNormalization,
  });
  return {
    audioBuffer: lightweight ? await convertTtsAudioToMp3(tts.audioBuffer, { audioQuality }) : tts.audioBuffer,
    mimeType: lightweight ? "audio/mpeg" : elevenOutputFormatToMimeType(tts.outputFormat),
    audioQuality,
    provider: "elevenlabs",
    voiceId: tts.voiceId,
    modelId: tts.modelId,
    outputFormat: lightweight ? "mp3_24000_32" : tts.outputFormat,
  };
}

let workspaceRealPathPromise = null;

function toUnixPath(value) {
  return String(value || "").split(path.sep).join("/");
}

function clamp(value, min, max) {
  if (!Number.isFinite(Number(value))) return min;
  const n = Number(value);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function normalizeCommandApproval(raw, fallback = "required") {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "none" || value === "skip" || value === "auto") return "none";
  if (value === "required" || value === "ask") return "required";
  return fallback === "none" ? "none" : "required";
}

function normalizeCommandApprovalPolicy(raw) {
  const root = raw && typeof raw === "object" ? raw : {};
  const defaultApproval = normalizeCommandApproval(root.defaultApproval, "required");
  const commands = {};
  const rawCommands = root.commands && typeof root.commands === "object" ? root.commands : {};
  for (const [rawCommand, rawPolicy] of Object.entries(rawCommands)) {
    const command = String(rawCommand || "").trim().toLowerCase();
    if (!command) continue;
    const policyObj = rawPolicy && typeof rawPolicy === "object"
      ? rawPolicy
      : { approval: String(rawPolicy || "") };
    const approval = normalizeCommandApproval(policyObj.approval, defaultApproval);
    const firstArgPolicies = {};
    const rawFirstArg = policyObj.firstArgPolicies && typeof policyObj.firstArgPolicies === "object"
      ? policyObj.firstArgPolicies
      : {};
    for (const [rawArg, rawArgPolicy] of Object.entries(rawFirstArg)) {
      const argKey = String(rawArg || "").trim().toLowerCase();
      if (!argKey) continue;
      const argApproval = rawArgPolicy && typeof rawArgPolicy === "object"
        ? normalizeCommandApproval(rawArgPolicy.approval, approval)
        : normalizeCommandApproval(rawArgPolicy, approval);
      firstArgPolicies[argKey] = { approval: argApproval };
    }
    commands[command] = { approval, firstArgPolicies };
  }
  return { defaultApproval, commands };
}

async function loadCommandApprovalPolicy() {
  const fallback = {
    defaultApproval: "required",
    commands: {},
  };
  try {
    const stat = await fs.stat(COMMAND_APPROVAL_POLICY_PATH);
    const signature = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
    if (commandApprovalPolicyCache && commandApprovalPolicyCacheSignature === signature) {
      return commandApprovalPolicyCache;
    }
    const raw = await fs.readFile(COMMAND_APPROVAL_POLICY_PATH, "utf8");
    const parsed = JSON.parse(raw);
    const normalized = normalizeCommandApprovalPolicy(parsed);
    commandApprovalPolicyCache = normalized;
    commandApprovalPolicyCacheSignature = signature;
    commandApprovalPolicyLastWarning = "";
    return normalized;
  } catch (err) {
    if (err?.code === "ENOENT") {
      return fallback;
    }
    const message = err instanceof Error ? err.message : String(err);
    if (commandApprovalPolicyLastWarning !== message) {
      commandApprovalPolicyLastWarning = message;
      console.warn(`[command_approval_policy] fallback to default: ${message}`);
    }
    return fallback;
  }
}

async function resolveCommandApprovalPolicyForCommand(command, args = []) {
  const policy = await loadCommandApprovalPolicy();
  const commandKey = String(command || "").trim().toLowerCase();
  const commandPolicy = policy.commands[commandKey] || null;
  let approval = commandPolicy?.approval || policy.defaultApproval;
  let key = commandKey;
  const firstArg = String(args[0] || "").trim().toLowerCase();
  if (firstArg && commandPolicy?.firstArgPolicies?.[firstArg]) {
    const sub = commandPolicy.firstArgPolicies[firstArg];
    approval = sub.approval || approval;
    key = `${commandKey}:${firstArg}`;
  }
  return {
    approval: approval === "none" ? "none" : "required",
    key,
  };
}

function getToolApprovalSessionSet(sessionId, create = false) {
  const normalized = normalizeLlmExecutionSessionId(sessionId);
  if (!normalized) return null;
  let current = toolApprovedKeysBySessionId.get(normalized);
  if (!current && create) {
    if (toolApprovedKeysBySessionId.size >= TOOL_APPROVAL_CACHE_MAX_SESSIONS) {
      const firstKey = toolApprovedKeysBySessionId.keys().next().value;
      if (firstKey) {
        toolApprovedKeysBySessionId.delete(firstKey);
      }
    }
    current = new Set();
    toolApprovedKeysBySessionId.set(normalized, current);
  }
  return current || null;
}

function hasToolApprovalInSession(sessionId, approvalKey) {
  const key = String(approvalKey || "").trim();
  if (!key) return false;
  const set = getToolApprovalSessionSet(sessionId, false);
  return Boolean(set && set.has(key));
}

function rememberToolApprovalInSession(sessionId, approvalKey) {
  const key = String(approvalKey || "").trim();
  if (!key) return;
  const set = getToolApprovalSessionSet(sessionId, true);
  if (!set) return;
  set.add(key);
}

async function resolveSandboxedRunApprovalPolicy(command, args = []) {
  const commandKey = String(command || "").trim().toLowerCase();
  if (!commandKey) {
    return { approval: "required", key: "" };
  }
  if (commandKey === "toolrun") {
    return resolveCommandApprovalPolicyForCommand(commandKey, args);
  }
  if (SANDBOXED_RUN_AUTO_APPROVE_COMMANDS.has(commandKey)) {
    return { approval: "none", key: commandKey };
  }
  const firstArg = String(args[0] || "").trim().toLowerCase();
  return {
    approval: "required",
    key: firstArg ? `${commandKey}:${firstArg}` : commandKey,
  };
}

function isPathInsideRoot(root, target) {
  const normalizedRoot = path.resolve(root);
  const normalizedTarget = path.resolve(target);
  const rel = path.relative(normalizedRoot, normalizedTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function getWorkspaceRealPath() {
  if (!workspaceRealPathPromise) {
    workspaceRealPathPromise = fs.realpath(WORKSPACE_ROOT).catch(() => WORKSPACE_ROOT);
  }
  return workspaceRealPathPromise;
}

async function pathExists(absPath) {
  try {
    await fs.access(absPath);
    return true;
  } catch {
    return false;
  }
}

function summarizeValueForAudit(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 2) return "[truncated]";
  if (typeof value === "string") {
    if (value.length <= 180) return value;
    return `${value.slice(0, 180)}...[${value.length} chars]`;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 8).map((item) => summarizeValueForAudit(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "content" || k === "audioUrl") {
        out[k] = typeof v === "string" ? `[redacted:${v.length}]` : "[redacted]";
        continue;
      }
      out[k] = summarizeValueForAudit(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function extractYouTubeVideoIdsFromToolResult(toolName, normalizedArgs, output) {
  const normalizedToolName = String(toolName || "").trim();
  if (normalizedToolName !== "run_command_sandboxed") return [];
  const command = String(normalizedArgs?.command || "").trim().toLowerCase();
  const args = Array.isArray(normalizedArgs?.args) ? normalizedArgs.args.map((item) => String(item || "").trim().toLowerCase()) : [];
  if (command !== "toolrun") return [];
  const toolrunToolName = String(args[0] || "");
  if (
    toolrunToolName !== "youtube_search" &&
    toolrunToolName !== "youtube_channel_latest" &&
    toolrunToolName !== "youtube_favorites"
  ) return [];

  const stdout = String(output?.result?.stdout || "").trim();
  if (!stdout) return [];
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const results = Array.isArray(parsed?.results) ? parsed.results : [];
  const out = [];
  const seen = new Set();
  for (const item of results) {
    const videoId = String(item?.videoId || "").trim();
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) continue;
    if (seen.has(videoId)) continue;
    seen.add(videoId);
    out.push(videoId);
  }
  return out;
}

async function appendLlmRequestLog(entry) {
  if (!LLM_REQUEST_LOG_ENABLED) return;
  const payload = entry && typeof entry === "object" ? entry : { message: String(entry || "") };
  try {
    const { droppedLines } = await llmRequestLogWriter.append([JSON.stringify({ timestamp: new Date().toISOString(), ...payload })]);
    if (droppedLines) console.warn("[llm-request-log] dropped oversized line");
  } catch (error) { console.error("[llm-request-log] failed", error.code || "log_write_failed"); }
}

function truncateClientLogString(raw, max = CLIENT_APP_LOG_MAX_STRING_CHARS) {
  const text = String(raw || "");
  if (text.length <= max) return text;
  return `${text.slice(0, max)}...(truncated:${text.length - max})`;
}

function sanitizeClientLogValue(raw, depth = 0) {
  if (raw === null || raw === undefined) return raw;
  if (typeof raw === "string") return truncateClientLogString(raw);
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "boolean") return raw;
  if (depth >= 4) return truncateClientLogString(raw);
  if (Array.isArray(raw)) {
    return raw.slice(0, 64).map((item) => sanitizeClientLogValue(item, depth + 1));
  }
  if (typeof raw === "object") {
    const entries = Object.entries(raw).slice(0, 80);
    const out = {};
    for (const [key, value] of entries) {
      out[String(key)] = sanitizeClientLogValue(value, depth + 1);
    }
    return out;
  }
  return truncateClientLogString(raw);
}

function pickClientSendTracePayloadField(payload, key) {
  if (!payload || typeof payload !== "object") return "";
  const value = payload[key];
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  return String(value || "").trim();
}

function logClientSendTrace(source, sessionId, event) {
  if (String(source || "").trim() !== "session_diag") return;
  if (!CLIENT_APP_LOG_SEND_TRACE_EVENTS.has(String(event?.event || ""))) return;
  const payload = event?.payload && typeof event.payload === "object" ? event.payload : {};
  const requestTraceId = pickClientSendTracePayloadField(payload, "requestTraceId");
  const panelId = pickClientSendTracePayloadField(payload, "panelId");
  const action = pickClientSendTracePayloadField(payload, "action");
  const reason = pickClientSendTracePayloadField(payload, "reason");
  const requestSeq = pickClientSendTracePayloadField(payload, "requestSeq");
  const transcriptChars = pickClientSendTracePayloadField(payload, "transcriptChars");
  const parts = [
    `event=${event.event}`,
    panelId ? `panel=${panelId}` : "",
    action ? `action=${action}` : "",
    reason ? `reason=${reason}` : "",
    requestTraceId ? `trace=${requestTraceId}` : "",
    requestSeq ? `seq=${requestSeq}` : "",
    transcriptChars ? `chars=${transcriptChars}` : "",
    sessionId ? `session=${sessionId}` : "",
  ].filter(Boolean);
  console.info(`[client-send-diag] ${parts.join(" ")}`);
}

function normalizeClientAppLogEvent(raw, index = 0) {
  const item = raw && typeof raw === "object" ? raw : {};
  const seqRaw = Number(item.seq);
  const seq = Number.isFinite(seqRaw) ? Math.max(0, Math.floor(seqRaw)) : index + 1;
  const event = truncateClientLogString(item.event || "unknown", CLIENT_APP_LOG_MAX_EVENT_NAME_CHARS);
  const atRaw = String(item.at || "").trim();
  const at = atRaw || new Date().toISOString();
  return {
    seq,
    at,
    event,
    payload: sanitizeClientLogValue(item.payload && typeof item.payload === "object" ? item.payload : {}),
    screen: truncateClientLogString(item.screen || "", 24),
    autoEnabled: Boolean(item.autoEnabled),
    autoState: truncateClientLogString(item.autoState || "", 32),
    autoEvent: truncateClientLogString(item.autoEvent || "", 64),
    ttsPlaying: Boolean(item.ttsPlaying),
    ttsLoading: Boolean(item.ttsLoading),
    replyLoading: Boolean(item.replyLoading),
  };
}

const SESSION_DIAG_DETAIL_EVENTS = new Set([
  "session_open_perf_thread_read_done",
  "session_open_perf_messages_hydrated",
  "session_open_perf_state_apply_queued",
  "session_open_perf_mark_read_async_done",
  "session_open_perf_mark_read_async_error",
]);

function shouldPersistClientAppLogEvent(sourceRaw, eventRaw) {
  const source = String(sourceRaw || "").trim();
  if (source !== "session_diag") return true;
  if (CLIENT_APP_LOG_SESSION_DIAG_DETAIL_ENABLED) return true;
  const eventName = String(eventRaw || "").trim();
  return !SESSION_DIAG_DETAIL_EVENTS.has(eventName);
}

async function appendClientAppLogs(entry) {
  const payload = entry && typeof entry === "object" ? entry : {};
  try {
    const eventsRaw = Array.isArray(payload.events) ? payload.events : [];
    if (eventsRaw.length <= 0) return;
    const source = truncateClientLogString(payload.source || "unknown", 48);
    const events = eventsRaw
      .slice(0, CLIENT_APP_LOG_MAX_EVENTS_PER_REQUEST)
      .map((item, index) => normalizeClientAppLogEvent(item, index))
      .filter((item) => shouldPersistClientAppLogEvent(source, item.event));
    if (events.length <= 0) return;
    const base = {
      timestamp: new Date().toISOString(),
      source,
      sessionId: truncateClientLogString(payload.sessionId || "", 80),
      device: truncateClientLogString(payload.device || "", 80),
      remoteAddress: truncateClientLogString(payload.remoteAddress || "", 80),
    };
    const lines = events.map((event) => JSON.stringify({
      ...base,
      ...event,
    }));
    for (const event of events) {
      logClientSendTrace(source, base.sessionId, event);
    }
    const { droppedLines } = await clientAppLogWriter.append(lines);
    if (droppedLines) console.warn(`[client-app-log] dropped oversized lines=${droppedLines}`);
  } catch (err) {
    console.error("[client-app-log] failed", err);
  }
}

async function appendCodexWsProxyDebug(event, payload = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    event: truncateClientLogString(event || "unknown", 80),
    payload: sanitizeClientLogValue(payload && typeof payload === "object" ? payload : {}),
  };
  codexWsProxyDebugBuffer.push(entry);
  if (codexWsProxyDebugBuffer.length > CODEX_WS_PROXY_DEBUG_BUFFER_MAX) {
    codexWsProxyDebugBuffer.splice(0, codexWsProxyDebugBuffer.length - CODEX_WS_PROXY_DEBUG_BUFFER_MAX);
  }
  try {
    const { droppedLines } = await codexWsProxyDebugLogWriter.append([JSON.stringify(entry)]);
    if (droppedLines) console.warn("[codex-ws-debug] dropped oversized line");
  } catch (error) { console.error("[codex-ws-debug] failed", error.code || "log_write_failed"); }
}

function listCodexWsProxyDebug(limitRaw) {
  const raw = Number(limitRaw);
  const limit = Number.isFinite(raw) ? Math.max(1, Math.min(200, Math.floor(raw))) : 50;
  return codexWsProxyDebugBuffer.slice(-limit);
}

function escapeRegExp(raw) {
  return String(raw || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function looksLikeUrl(raw) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(String(raw || "").trim());
}

function buildCommandPreview(command, args = []) {
  const cmd = String(command || "").trim();
  const rawArgs = Array.isArray(args) ? args : [];
  const joined = [cmd, ...rawArgs.map((item) => String(item || ""))]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (joined.length <= 180) return joined;
  return `${joined.slice(0, 180)}...`;
}

function buildCommandExecutionEnv(opts = {}) {
  const env = { ...process.env };
  const rawPath = String(env.PATH || "");
  const entries = rawPath
    .split(path.delimiter)
    .map((item) => String(item || "").trim())
    .filter(Boolean);
  if (!entries.includes(COMMAND_EXEC_BIN_DIR)) {
    entries.unshift(COMMAND_EXEC_BIN_DIR);
  }
  env.PATH = entries.join(path.delimiter);
  const llmSessionId = normalizeLlmExecutionSessionId(opts.llmSessionId);
  if (llmSessionId) {
    env.YOUTUBE_FAVORITES_SESSION_ID = llmSessionId;
  } else {
    delete env.YOUTUBE_FAVORITES_SESSION_ID;
  }
  return env;
}

function makeToolError(code, message, details = {}) {
  const err = new Error(String(message || "tool failed"));
  err.toolErrorCode = String(code || "tool_error");
  err.toolErrorDetails = details && typeof details === "object" ? details : {};
  return err;
}

async function resolveToolRoot(rawRootDir, opts = {}) {
  const rootValue = String(rawRootDir || "");
  const rootInput = path.isAbsolute(rootValue) ? rootValue : rootValue.trim();
  const rootAbs = rootInput
    ? (path.isAbsolute(rootInput) ? path.resolve(rootInput) : path.resolve(WORKSPACE_ROOT, rootInput))
    : DEFAULT_LLM_FILE_ROOT;
  if (opts.create !== false) {
    await fs.mkdir(rootAbs, { recursive: true });
  }
  const rootReal = await fs.realpath(rootAbs);
  const workspaceReal = await getWorkspaceRealPath();
  return {
    rootAbs,
    rootReal,
    workspaceReal,
    relativeRoot: toDirectoryHandlePath(workspaceReal, rootReal),
  };
}

async function resolvePathWithinToolRoot(rootReal, rawPath, opts = {}) {
  const defaultPath = opts.defaultPath || ".";
  const requested = rawPath === undefined || rawPath === null || rawPath === ""
    ? defaultPath
    : String(rawPath);
  if (requested.includes("\u0000")) {
    throw new Error("path must not include NUL");
  }
  if (path.isAbsolute(requested)) {
    throw new Error("path must be relative");
  }
  const absPath = path.resolve(rootReal, requested);
  if (!isPathInsideRoot(rootReal, absPath)) {
    throw new Error("path escapes root directory");
  }
  if (opts.allowMissing) {
    const parentAbs = path.dirname(absPath);
    if (opts.ensureParentDir) {
      await fs.mkdir(parentAbs, { recursive: true });
    }
    const parentReal = await fs.realpath(parentAbs);
    if (!isPathInsideRoot(rootReal, parentReal)) {
      throw new Error("path parent escapes root directory");
    }
    try {
      const realPath = await fs.realpath(absPath);
      if (!isPathInsideRoot(rootReal, realPath)) {
        throw new Error("path escapes root directory by symlink");
      }
      return {
        absPath,
        realPath,
        exists: true,
        relativePath: toUnixPath(path.relative(rootReal, realPath)) || ".",
      };
    } catch (err) {
      if (err && typeof err === "object" && err.code === "ENOENT") {
        return {
          absPath,
          realPath: absPath,
          exists: false,
          relativePath: toUnixPath(path.relative(rootReal, absPath)) || ".",
        };
      }
      throw err;
    }
  }

  const realPath = await fs.realpath(absPath);
  if (!isPathInsideRoot(rootReal, realPath)) {
    throw new Error("path escapes root directory by symlink");
  }
  return {
    absPath,
    realPath,
    exists: true,
    relativePath: toUnixPath(path.relative(rootReal, realPath)) || ".",
  };
}

function classifyPathResolutionError(err) {
  const msg = String(err instanceof Error ? err.message : err || "").toLowerCase();
  if (!msg) return "path_resolution_failed";
  if (msg.includes("path must not include nul")) return "path_contains_nul";
  if (msg.includes("absolute script path requires confirmation")) return "script_absolute_path_unconfirmed";
  if (msg.includes("path must be relative")) return "path_not_relative";
  if (msg.includes("escapes root directory")) return "path_escapes_root";
  if (msg.includes("path parent escapes root directory")) return "path_parent_escapes_root";
  return "path_resolution_failed";
}

function classifyFsError(err, fallback = "filesystem_error") {
  const code = String(err?.code || "").toUpperCase();
  if (code === "ENOENT") return "not_found";
  if (code === "EISDIR") return "not_a_file";
  if (code === "ENOTDIR") return "not_a_directory";
  if (code === "EACCES" || code === "EPERM") return "permission_denied";
  if (code === "EMFILE" || code === "ENFILE") return "too_many_open_files";
  return fallback;
}

function normalizeToolExecutionError(err, fallbackCode, fallbackMessage, details = {}) {
  if (err && typeof err === "object" && typeof err.toolErrorCode === "string") {
    return {
      code: err.toolErrorCode,
      message: err instanceof Error ? err.message : String(err),
      details: err.toolErrorDetails && typeof err.toolErrorDetails === "object" ? err.toolErrorDetails : details,
    };
  }
  return {
    code: fallbackCode,
    message: err instanceof Error ? err.message : String(err || fallbackMessage || fallbackCode),
    details,
  };
}

const {
  runFindFilesTool,
  runListDirTool,
  runReadFileTool,
  runSearchTextTool,
} = createLlmFileBrowseTools({
  classifyFsError,
  classifyPathResolutionError,
  clamp,
  escapeRegExp,
  globMatcherVersion: LLM_FILE_GLOB_MATCHER_VERSION,
  isProbablyBinary,
  makeToolError,
  maxEditFileBytes: LLM_FILE_MAX_EDIT_FILE_BYTES,
  maxFindResults: LLM_FILE_MAX_FIND_RESULTS,
  maxReadBytes: LLM_FILE_MAX_READ_BYTES,
  maxScanFiles: LLM_FILE_MAX_SCAN_FILES,
  maxSearchResults: LLM_FILE_MAX_SEARCH_RESULTS,
  normalizeToolExecutionError,
  readDefaultBytes: LLM_FILE_DEFAULT_READ_BYTES,
  resolvePathWithinToolRoot,
  toUnixPath,
});

async function resolveClientFilePath(rawPath, rawRootDir = "") {
  const pathValue = String(rawPath || "");
  const requestedPath = path.isAbsolute(pathValue) ? pathValue : pathValue.trim();
  if (!requestedPath) {
    throw makeApiError(400, "path_required", "path is required");
  }
  const workspaceReal = await getWorkspaceRealPath();
  const rootValue = String(rawRootDir || "");
  const rootInput = path.isAbsolute(rootValue) ? rootValue : rootValue.trim();
  try {
    const rootReal = rootInput
      ? (await resolveToolRoot(rootInput, { create: false })).rootReal
      : workspaceReal;
    if (path.isAbsolute(requestedPath)) {
      const targetReal = await fs.realpath(path.resolve(requestedPath));
      if (!isPathInsideRoot(rootReal, targetReal)) {
        throw new Error("path escapes root directory");
      }
      return {
        realPath: targetReal,
        rootReal,
        relativePath: toUnixPath(path.relative(rootReal, targetReal)) || ".",
      };
    }
    const workspaceCandidate = await fs.realpath(path.resolve(workspaceReal, requestedPath)).catch(() => "");
    if (workspaceCandidate && isPathInsideRoot(rootReal, workspaceCandidate)) {
      return {
        realPath: workspaceCandidate,
        rootReal,
        relativePath: toUnixPath(path.relative(rootReal, workspaceCandidate)) || ".",
      };
    }
    return {
      ...await resolvePathWithinToolRoot(rootReal, requestedPath, { defaultPath: "." }),
      rootReal,
    };
  } catch (err) {
    throw makeApiError(400, classifyPathResolutionError(err), errorMessage(err));
  }
}

async function sendClientMediaFile(req, res, rawPath, rawRootDir = "") {
  const resolved = await resolveClientFilePath(rawPath, rawRootDir);
  let stat;
  try {
    stat = await fs.stat(resolved.realPath);
  } catch (err) {
    const code = classifyFsError(err, "read_stat_failed");
    throw makeApiError(code === "not_found" ? 404 : 400, code, errorMessage(err));
  }
  if (!stat.isFile()) {
    throw makeApiError(400, "not_a_file", "path is not a file");
  }
  const mimeType = getClientMediaMimeType(resolved.realPath);
  if (!mimeType) {
    throw makeApiError(415, "unsupported_media_type", "file is not a supported media type");
  }

  const totalBytes = Number(stat.size || 0);
  const fileName = path.basename(resolved.realPath);
  const baseHeaders = {
    "content-type": mimeType,
    "content-disposition": buildInlineContentDisposition(fileName),
    "cache-control": "no-store",
    "accept-ranges": "bytes",
  };
  if (totalBytes <= 0) {
    res.writeHead(200, {
      ...baseHeaders,
      "content-length": "0",
    });
    res.end();
    return;
  }
  const rangeHeader = String(req.headers.range || "").trim();
  let statusCode = 200;
  let start = 0;
  let end = Math.max(0, totalBytes - 1);

  if (rangeHeader) {
    const range = parseSingleByteRange(rangeHeader, totalBytes);
    if (!range) {
      res.writeHead(416, {
        ...baseHeaders,
        "content-range": `bytes */${totalBytes}`,
        "content-length": "0",
      });
      res.end();
      return;
    }
    statusCode = 206;
    start = range.start;
    end = range.end;
  }

  const contentLength = Math.max(0, end - start + 1);
  res.writeHead(statusCode, {
    ...baseHeaders,
    "content-length": String(contentLength),
    ...(statusCode === 206 ? { "content-range": `bytes ${start}-${end}/${totalBytes}` } : {}),
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(resolved.realPath, { start, end });
  stream.on("error", (err) => {
    console.error("[files/media] stream failed", err);
    res.destroy(err);
  });
  stream.pipe(res);
}

const {
  runApplyPatchTool,
  runReadFileRangeTool,
} = createLlmFilePatchTools({
  classifyFsError,
  classifyPathResolutionError,
  isProbablyBinary,
  makeToolError,
  maxReadLines: LLM_FILE_MAX_READ_LINES,
  resolvePathWithinToolRoot,
  toUnixPath,
});

const {
  runCommandSandboxedTool,
  runEditFileTool,
  runGitDiffTool,
  runMediaTool,
  runTestsTool,
  runWriteFileTool,
} = createLlmFileExecutionTools({
  buildCommandExecutionEnv,
  buildCommandPreview,
  clamp,
  isPathInsideRoot,
  isProbablyBinary,
  makeToolError,
  maxEditFileBytes: LLM_FILE_MAX_EDIT_FILE_BYTES,
  pathExists,
  resolvePathWithinToolRoot,
  resolveSandboxedRunApprovalPolicy,
  runCommandWithCapture,
  runTestsDefaultTimeoutMs: RUN_TESTS_DEFAULT_TIMEOUT_MS,
  runTestsMaxTimeoutMs: RUN_TESTS_MAX_TIMEOUT_MS,
  sandboxedRunAllowedCommands: SANDBOXED_RUN_ALLOWED_COMMANDS,
  sandboxedRunDefaultTimeoutMs: SANDBOXED_RUN_DEFAULT_TIMEOUT_MS,
  sandboxedRunDenyCommands: SANDBOXED_RUN_DENY_COMMANDS,
  sandboxedRunMaxArgLength: SANDBOXED_RUN_MAX_ARG_LENGTH,
  sandboxedRunMaxArgs: SANDBOXED_RUN_MAX_ARGS,
  sandboxedRunMaxOutputBytes: SANDBOXED_RUN_MAX_OUTPUT_BYTES,
  sandboxedRunMaxTimeoutMs: SANDBOXED_RUN_MAX_TIMEOUT_MS,
  splitCommandLine,
  toUnixPath,
});

function normalizeToolPathArg(rawPath, ctx = {}) {
  if (rawPath === undefined || rawPath === null) return rawPath;
  const original = String(rawPath);
  if (!original.trim()) return "";
  let normalized = original.trim().replace(/\\/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  const aliases = Array.isArray(ctx.rootPathAliases) ? ctx.rootPathAliases : [];
  for (const aliasRaw of aliases) {
    const alias = String(aliasRaw || "")
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\.\/+/, "")
      .replace(/\/+$/, "");
    if (!alias) continue;
    if (normalized === alias) return ".";
    if (normalized.startsWith(`${alias}/`)) {
      return normalized.slice(alias.length + 1);
    }
  }
  return normalized;
}

function normalizeToolArgsForExecution(rawArgs, ctx = {}) {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  const normalizedArgs = { ...args };
  if (Object.prototype.hasOwnProperty.call(normalizedArgs, "path")) {
    normalizedArgs.path = normalizeToolPathArg(normalizedArgs.path, ctx);
  }
  if (Object.prototype.hasOwnProperty.call(normalizedArgs, "cwd")) {
    normalizedArgs.cwd = normalizeToolPathArg(normalizedArgs.cwd, ctx);
  }
  return normalizedArgs;
}

async function executeLlmFileToolCall(name, rawArgs, ctx, opts = {}) {
  const normalizedArgs = opts.normalizedArgs && typeof opts.normalizedArgs === "object"
    ? opts.normalizedArgs
    : normalizeToolArgsForExecution(rawArgs, ctx);
  if (name === "list_dir") return runListDirTool(normalizedArgs, ctx);
  if (name === "find_files") return runFindFilesTool(normalizedArgs, ctx);
  if (name === "search_text") return runSearchTextTool(normalizedArgs, ctx);
  if (name === "read_file_range") return runReadFileRangeTool(normalizedArgs, ctx);
  if (name === "apply_patch") return runApplyPatchTool(normalizedArgs, ctx);
  if (name === "run_tests") return runTestsTool(normalizedArgs, ctx);
  if (name === "run_command_sandboxed") return runCommandSandboxedTool(normalizedArgs, ctx, opts);
  if (name === "git_diff") return runGitDiffTool(normalizedArgs, ctx);
  if (name === "read_file") return runReadFileTool(normalizedArgs, ctx);
  if (name === "write_file") {
    if (!LLM_FILE_ENABLE_LEGACY_WRITE_TOOLS) throw new Error("unsupported tool: write_file");
    return runWriteFileTool(normalizedArgs, ctx);
  }
  if (name === "edit_file") {
    if (!LLM_FILE_ENABLE_LEGACY_WRITE_TOOLS) throw new Error("unsupported tool: edit_file");
    return runEditFileTool(normalizedArgs, ctx);
  }
  if (name === "media") return runMediaTool(normalizedArgs, ctx);
  throw new Error(`unsupported tool: ${name}`);
}

function normalizeTokenCount(rawValue) {
  const value = Number(rawValue);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function extractResponseOutputItems(responsePayload) {
  if (Array.isArray(responsePayload?.output)) return responsePayload.output;
  if (Array.isArray(responsePayload?.response?.output)) return responsePayload.response.output;
  return [];
}

function extractResponseOutputText(responsePayload) {
  const directOutputText = responsePayload?.output_text;
  if (typeof directOutputText === "string" && directOutputText.trim()) {
    return directOutputText.trim();
  }
  const nestedOutputText = responsePayload?.response?.output_text;
  if (typeof nestedOutputText === "string" && nestedOutputText.trim()) {
    return nestedOutputText.trim();
  }
  const items = extractResponseOutputItems(responsePayload);
  const chunks = [];
  for (const item of items) {
    if (item?.type === "message") {
      const content = Array.isArray(item?.content) ? item.content : [];
      for (const c of content) {
        if (typeof c?.text === "string" && c.text) {
          chunks.push(c.text);
          continue;
        }
        if (typeof c?.output_text === "string" && c.output_text) {
          chunks.push(c.output_text);
          continue;
        }
        if (typeof c?.refusal === "string" && c.refusal) {
          chunks.push(c.refusal);
        }
      }
      continue;
    }
    if (item?.type === "refusal" && typeof item?.refusal === "string" && item.refusal) {
      chunks.push(item.refusal);
      continue;
    }
    if (item?.type === "output_text" && typeof item?.text === "string" && item.text) {
      chunks.push(item.text);
      continue;
    }
    if (typeof item?.output_text === "string" && item.output_text) {
      chunks.push(item.output_text);
      continue;
    }
    if (typeof item?.text === "string" && item.text) {
      chunks.push(item.text);
    }
  }
  return chunks.join("").trim();
}

function notFound(res) {
  json(res, 404, { error: "not_found" });
}

async function readJsonBody(req, maxBytes = 0) {
  const chunks = [];
  let totalBytes = 0;
  for await (const c of req) {
    totalBytes += c.length;
    if (maxBytes > 0 && totalBytes > maxBytes) throw new Error("request body is too large");
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  return JSON.parse(raw);
}

function splitMockStreamChunks(text) {
  const chunks = [];
  let rest = String(text || "");
  while (rest) {
    chunks.push(rest.slice(0, 16));
    rest = rest.slice(16);
  }
  return chunks;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function compactCodexInputPreview(value, maxChars = 160) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 3))}...`;
}

function normalizeCodexQueueEffort(value) {
  const effort = String(value || "").trim().toLowerCase();
  return ["low", "medium", "high", "xhigh", "max", "ultra"].includes(effort) ? effort : "";
}

function normalizeCodexQueueApprovalPolicy(value) {
  const policy = String(value || "").trim();
  return policy === "never" ? "never" : "on-request";
}

function normalizeCodexQueueModel(value) {
  return String(value || "").trim();
}

function normalizeCodexQueueWaitForCompactMs(value) {
  const ms = Math.floor(Number(value || 0));
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(ms, CODEX_QUEUE_WAIT_FOR_COMPACT_MAX_MS);
}

function isCodexCompactRunning(threadIdRaw) {
  const threadId = String(threadIdRaw || "").trim();
  if (!threadId) return false;
  const compact = codexCompactByThreadId.get(threadId);
  return compact?.status === "running";
}

function codexCompactSnapshot(compact) {
  if (!compact) return null;
  return {
    compactId: compact.compactId,
    threadId: compact.threadId,
    status: compact.status,
    method: compact.method || "",
    errorMessage: compact.errorMessage || "",
    createdAtMs: compact.createdAtMs,
    startedAtMs: compact.startedAtMs,
    completedAtMs: compact.completedAtMs || null,
    updatedAtMs: compact.updatedAtMs,
  };
}

function codexQueuedTurnSnapshot(turn) {
  return {
    queuedTurnId: turn.queuedTurnId,
    threadId: turn.threadId,
    status: turn.status,
    inputPreview: turn.inputPreview,
    cwd: turn.cwd || "",
    model: turn.model || "",
    effort: turn.effort || "",
    approvalPolicy: turn.approvalPolicy || "",
    sourcePanelId: turn.sourcePanelId || "",
    clientRequestId: turn.clientRequestId || "",
    errorMessage: turn.errorMessage || "",
    turnId: turn.turnId || "",
    createdAtMs: turn.createdAtMs,
    startedAtMs: turn.startedAtMs || null,
    completedAtMs: turn.completedAtMs || null,
    cancelledAtMs: turn.cancelledAtMs || null,
    waitForCompactUntilMs: turn.waitForCompactUntilMs || null,
    updatedAtMs: turn.updatedAtMs,
  };
}

function listCodexQueuedTurnSnapshots(threadIdRaw = "") {
  const threadId = String(threadIdRaw || "").trim();
  return codexQueuedTurnOrder
    .map((id) => codexQueuedTurnsById.get(id))
    .filter((turn) => turn && (!threadId || turn.threadId === threadId))
    .map(codexQueuedTurnSnapshot);
}

function codexQueueSnapshot(threadIdRaw = "") {
  const threadId = String(threadIdRaw || "").trim();
  const compact = threadId ? codexCompactByThreadId.get(threadId) : null;
  return {
    compact: codexCompactSnapshot(compact),
    queuedTurns: listCodexQueuedTurnSnapshots(threadId),
  };
}

function broadcastCodexQueueSnapshot(threadIdRaw = "") {
  const threadId = String(threadIdRaw || "").trim();
  if (typeof runnerWsActiveClients === "undefined") return;
  const payload = codexQueueSnapshot(threadId);
  for (const client of Array.from(runnerWsActiveClients)) {
    sendRunnerWsEnvelope(client, {
      channel: "control",
      op: "codex_queue_snapshot",
      threadId,
      payload,
    });
  }
}

function markCodexQueuedTurn(turn, patch) {
  const statusChanged = patch.status && patch.status !== turn.status;
  Object.assign(turn, patch, { updatedAtMs: Date.now() });
  broadcastCodexQueueSnapshot(turn.threadId);
  if (statusChanged) broadcastActiveSessionsChanged();
  return turn;
}

function createCodexRpcClient({
  signal,
  upstreamUrl = CODEX_WS_PROXY_UPSTREAM_URL,
  upstreamToken = CODEX_WS_PROXY_UPSTREAM_TOKEN,
  authRefreshHandler,
  bypassAuthGate = false,
  sessionScoped = false,
  onClose,
} = {}) {
  const authLease = bypassAuthGate || sessionScoped ? null : codexAuthService.acquireLease();
  const usageAccount = bypassAuthGate || sessionScoped ? null : captureCodexUsageAccount();
  let releaseOperation;
  try {
    const client = createCodexAppServerClient({
      signal,
      upstreamUrl,
      upstreamToken,
      authRefreshHandler: authRefreshHandler || ((request) => codexAuthRuntime.handleRefresh(request)),
      onClose: () => { authLease?.(); releaseOperation?.(); onClose?.(); },
      turnCompletionTimeoutMs: NEAR_UNLIMITED_TIMEOUT_MS,
    });
    if (usageAccount) client.addNotificationListener((method, params) => observeCodexUsageNotification(usageAccount, method, params));
    if (sessionScoped) client.acquireOperation = () => {
      if (releaseOperation) throw new Error("Codex client already has an active operation");
      const releaseLease = codexAuthService.acquireLease();
      try {
        const account = captureCodexUsageAccount();
        const removeListener = client.addNotificationListener((method, params) => {
          if (method === "account/rateLimits/updated") observeCodexUsageNotification(account, method, params);
        });
        const release = () => {
          if (releaseOperation !== release) return;
          releaseOperation = null;
          removeListener();
          releaseLease();
        };
        releaseOperation = release;
        return {
          release,
          observeNotification(method, params) {
            if (releaseOperation === release) observeCodexUsageNotification(account, method, params);
          },
        };
      } catch (error) {
        releaseLease();
        throw error;
      }
    };
    return client;
  } catch (error) {
    authLease?.();
    throw error;
  }
}

// Compatibility only: old native threads remain in their original Codex homes
// until recovery and the safe parent switch complete. New turns use the normal client.
const legacyOrchestratorRuntime = createLegacyOrchestratorRuntime({
  rootDir: path.join(WORKSPACE_ROOT, "private_runner/logs/voice_context/v1"),
  codexBin: CODEX_BIN, resolveAuth: resolveCodexResponseAuth,
});

function broadcastVoiceChecklistChanged({ orchestratorId, logicalConversationId }) {
  if (orchestratorId === "main") widgetRefreshNotifier.changed();
  for (const client of runnerWsActiveClients) {
    sendRunnerWsEnvelope(client, { channel: "agent", op: "voice.task-checklist.changed",
      payload: { orchestratorId, logicalConversationId } });
  }
}

const voiceContextService = createVoiceOrchestratorService({
  handleCalendarTool: dispatchCalendarTool,
  rootDir: path.join(WORKSPACE_ROOT, "private_runner/logs/voice_context/v1"),
  createClient: (options) => createCodexRpcClient(options),
  createLegacyClient: (options) => legacyOrchestratorRuntime.createClient(options),
  disposeRuntime: (id) => legacyOrchestratorRuntime.dispose(id),
  getAgentService: () => agentService,
  subjectId: () => agentOwnerSubjectId,
  activity: orchestratorActivity,
  defaultTtsProvider: TTS_PROVIDER,
  onChecklistChanged: broadcastVoiceChecklistChanged,
  onLearningUnreadChanged: broadcastVoiceUnreadState,
  onActiveSessionsChanged: broadcastActiveSessionsChanged,
  onCompleted: (result, orchestratorName) => {
    void broadcastVoiceUnreadState();
    void turnCompletionNotifier.notifyVoiceCompleted({ orchestratorId: result.orchestratorId,
      orchestratorName, logicalConversationId: result.logicalConversationId,
      clientOperationId: result.clientOperationId, completedOrdinal: result.completedOrdinal,
      text: result.text }).catch((error) => console.warn(`[push] voice completion notification failed: ${errorMessage(error)}`));
  },
});

const codexAuthRuntime = createCodexAuthRuntime({
  authService: codexAuthService,
  createClient: (options) => createCodexRpcClient(options),
});

function parseCodexThreadStatus(params) {
  const values = [
    params?.status,
    params?.state,
    params?.phase,
    params?.thread?.status,
    params?.thread?.state,
    params?.thread?.phase,
    params?.turn?.status,
    params?.turn?.state,
    params?.turn?.phase,
  ];
  const status = values.map((value) => String(value || "").trim().toLowerCase()).find(Boolean) || "";
  if (["idle", "ready", "completed", "complete", "done", "succeeded", "success"].includes(status)) return "idle";
  if (["active", "running", "busy", "processing", "working", "compacting", "inprogress", "in_progress", "starting", "queued"].includes(status)) return "active";
  return "";
}

function noteCodexCompactStarted(threadIdRaw, methodRaw = "thread/compact/start") {
  const threadId = String(threadIdRaw || "").trim();
  if (!threadId) return null;
  const existing = codexCompactByThreadId.get(threadId);
  if (existing?.status === "running") return existing;
  const now = Date.now();
  const compact = {
    compactId: `codexcompact_${randomUUID()}`,
    threadId,
    status: "running",
    method: String(methodRaw || "thread/compact/start").trim(),
    errorMessage: "",
    createdAtMs: now,
    startedAtMs: now,
    completedAtMs: null,
    updatedAtMs: now,
    sawActivity: false,
  };
  codexCompactByThreadId.set(threadId, compact);
  broadcastCodexQueueSnapshot(threadId);
  void appendCodexWsProxyDebug("codex_compact_state", {
    stage: "started",
    compactId: compact.compactId,
    threadId,
    method: compact.method,
  });
  return compact;
}

function noteCodexCompactActivity(threadIdRaw) {
  const compact = codexCompactByThreadId.get(String(threadIdRaw || "").trim());
  if (compact?.status !== "running") return;
  compact.sawActivity = true;
  compact.updatedAtMs = Date.now();
}

function noteCodexCompactCompleted(threadIdRaw, methodRaw = "thread/compact/start") {
  const threadId = String(threadIdRaw || "").trim();
  if (!threadId) return;
  const compact = codexCompactByThreadId.get(threadId);
  if (!compact || compact.status !== "running") return;
  compact.status = "completed";
  compact.method = String(methodRaw || compact.method || "thread/compact/start").trim();
  compact.completedAtMs = Date.now();
  compact.updatedAtMs = compact.completedAtMs;
  broadcastCodexQueueSnapshot(threadId);
  drainCodexQueuedTurns(threadId);
  void appendCodexWsProxyDebug("codex_compact_state", {
    stage: "completed",
    compactId: compact.compactId,
    threadId,
    method: compact.method,
  });
}

function noteCodexCompactFailed(threadIdRaw, messageRaw) {
  const threadId = String(threadIdRaw || "").trim();
  if (!threadId) return;
  const compact = codexCompactByThreadId.get(threadId);
  if (!compact || compact.status !== "running") return;
  compact.status = "failed";
  compact.errorMessage = String(messageRaw || "compact failed").trim();
  compact.completedAtMs = Date.now();
  compact.updatedAtMs = compact.completedAtMs;
  failWaitingCodexQueuedTurns(threadId, `compact failed: ${compact.errorMessage}`);
  broadcastCodexQueueSnapshot(threadId);
  void appendCodexWsProxyDebug("codex_compact_state", {
    stage: "failed",
    compactId: compact.compactId,
    threadId,
    message: compact.errorMessage,
  });
}

function isCodexCompactItemType(value) {
  return String(value || "").trim().toLowerCase().includes("compact");
}

function observeCodexCompactClientRpc(relay, meta) {
  if (!meta || (meta.method !== "thread/compact/start" && meta.method !== "thread/compact")) return;
  const threadId = String(meta.threadId || relay?.threadId || "").trim();
  noteCodexCompactStarted(threadId, meta.method);
}
const completeCodexRawCompact = (relay, threadId, method) => { noteCodexCompactCompleted(threadId, method); codexRawSessionOwnership.settle(relay, "released", "compact"); };

function observeCodexCompactUpstreamRpc(relay, meta, responseRpcMethodRaw = "") {
  if (!meta) return;
  const threadId = String(meta.threadId || relay?.threadId || "").trim();
  if (!threadId) return;
  const responseRpcMethod = String(responseRpcMethodRaw || "").trim();
  if (responseRpcMethod === "thread/compact/start" || responseRpcMethod === "thread/compact") {
    if (meta.hasError) {
      noteCodexCompactFailed(threadId, meta.errorMessage || `${responseRpcMethod} failed`);
      codexRawSessionOwnership.settle(relay, "released", "compact");
      return;
    }
    if (responseRpcMethod === "thread/compact" && meta.hasResult) {
      completeCodexRawCompact(relay, threadId, responseRpcMethod);
      return;
    }
  }
  if (meta.method === "thread/compacted") {
    completeCodexRawCompact(relay, threadId, "thread/compact/start");
    return;
  }
  if (meta.method === "item/started" && isCodexCompactItemType(meta.itemType)) {
    noteCodexCompactActivity(threadId);
    return;
  }
  if (meta.method === "item/completed" && isCodexCompactItemType(meta.itemType)) {
    completeCodexRawCompact(relay, threadId, "thread/compact/start");
    return;
  }
  if (meta.method === "thread/status/changed") {
    const status = parseCodexThreadStatus({ status: meta.threadStatus });
    if (status === "active") {
      noteCodexCompactActivity(threadId);
      return;
    }
    const compact = codexCompactByThreadId.get(threadId);
    if (status === "idle" && compact?.sawActivity) {
      completeCodexRawCompact(relay, threadId, "thread/compact/start");
      return;
    }
    return;
  }
  if (meta.method === "turn/completed") {
    const compact = codexCompactByThreadId.get(threadId);
    if (compact?.sawActivity) {
      completeCodexRawCompact(relay, threadId, "thread/compact/start");
    }
  }
}

async function runRunnerInitiatedTurn({
  clientName,
  origin,
  signal,
  onTurnStarted,
  request,
}) {
  const client = createCodexRpcClient({ signal });
  // Cloud calendars execute on Runner; unconfigured device tools receive an
  // explicit unavailable response when a runner-initiated turn has no owner.
  let identity;
  let identityReadyResolve;
  const identityReady = new Promise((resolve) => { identityReadyResolve = resolve; });
  const removeServerRequestHandler = client.addServerRequestHandler(async (toolRequest) => {
    if (toolRequest?.method !== "item/tool/call") return undefined;
    if (!toolRequest.params?.threadId || !toolRequest.params?.turnId) return runnerInitiatedCalendarResponse(toolRequest, signal);
    await identityReady;
    if (signal?.aborted || !identity || !codexTurnEventMatches(toolRequest.params, identity)) return undefined;
    return runnerInitiatedCalendarResponse(toolRequest, signal);
  });
  try {
    const result = await executeCodexTurn({ client, clientName, ...request, onTurnStarted: (started) => {
      identity = started; identityReadyResolve(); onTurnStarted?.(started);
    } });
    void turnCompletionNotifier.notifyTurnCompleted({
      backendId: "codex",
      threadId: result.threadId,
      turnId: result.turnId,
      agentMessageText: result.lastAgentMessageText,
      directory: request.cwd,
      origin,
    });
    return result;
  } finally {
    identityReadyResolve();
    removeServerRequestHandler();
    client.close(1000, "turn_done");
  }
}

const startScheduledCodexTurn = createScheduledCodexTurnStarter({
  agentService,
  subjectId: agentOwnerSubjectId,
  dynamicToolResponse: (request) => runnerInitiatedCalendarResponse(request),
});
const scheduledVoiceApprovals = createVoiceRequestBridge({
  send: ({ requestId, operationId, method, params, threadId, turnId, orchestratorId, orchestratorName, startedAtMs }) => {
    let sent = false;
    for (const client of runnerWsActiveClients) {
      if (sendRunnerWsEnvelope(client, {
        channel: "agent", op: method === "item/tool/call" ? "voice.calendar.request"
          : method === "item/tool/requestUserInput" ? "voice.userInput.request" : "voice.approval.request", operationId, streamId: operationId,
        payload: { requestId, method, params, threadId, turnId, orchestratorId, orchestratorName, startedAtMs },
      })) sent = true;
    }
    return sent;
  },
  onResolved: ({ requestId, operationId, orchestratorId, method }) => {
    for (const client of runnerWsActiveClients) {
      sendRunnerWsEnvelope(client, { channel: "agent", op: method === "item/tool/call" ? "voice.calendar.resolved"
        : method === "item/tool/requestUserInput" ? "voice.userInput.resolved" : "voice.approval.resolved",
        operationId, payload: { requestId, orchestratorId } });
    }
  },
});
const consultationSubscriptions = new Map();
const consultationSpeechSubscribers = new Map();
function broadcastConsultationChanged(room) {
  for (const [client, subscription] of consultationSubscriptions) {
    if (subscription.legacy) sendRunnerWsEnvelope(client, { channel: "agent", op: "voice.consultations.changed", payload: room });
    else if (subscription.roomId === room.id) {
      if (subscription.initializing) {
        if (!subscription.room || subscription.room.revision <= room.revision) subscription.room = room;
      }
      else sendRunnerWsEnvelope(client, { channel: "agent", op: "voice.consultations.changed", operationId: subscription.id, payload: room });
    } else sendRunnerWsEnvelope(client, { channel: "agent", op: "voice.consultations.summary", operationId: subscription.id, payload: consultationRoomSummary(room) });
  }
}
function broadcastConsultationProgress(progress, change) {
  for (const [client, subscription] of consultationSubscriptions) {
    if (subscription.legacy) sendRunnerWsEnvelope(client, { channel: "agent", op: "voice.consultations.progress", payload: progress });
    else if (subscription.roomId === progress.roomId) {
      if (subscription.initializing) {
        const previous = subscription.progress;
        if ((!subscription.room?.run || subscription.room.run.id === progress.runId)
          && (!previous || previous.runId !== progress.runId || previous.generation < progress.generation || previous.seq < progress.seq)) subscription.progress = progress;
      }
      else sendRunnerWsEnvelope(client, { channel: "agent", op: "voice.consultations.progress.delta", operationId: subscription.id, payload: change });
    }
  }
}
function broadcastConsultationSpeech(event) {
  for (const [client, subscriptions] of consultationSpeechSubscribers) {
    if (subscriptions.get(event.roomId) === event.subscriptionId) sendRunnerWsEnvelope(client, {
      channel: "agent", op: "voice.consultations.speech", payload: event,
    });
  }
}
const consultationService = createVoiceConsultationService({
  rootDir: path.join(WORKSPACE_ROOT, "private_runner/logs/consultations"),
  orchestrators: voiceContextService,
  onChanged: broadcastConsultationChanged,
  onProgress: broadcastConsultationProgress,
  onSpeech: broadcastConsultationSpeech,
  requestApproval: async ({ operationId, orchestratorId, request, signal }) => {
    const { orchestrators } = await voiceContextService.list();
    return scheduledVoiceApprovals.request(operationId, request, orchestratorId,
      orchestrators.find((item) => item.id === orchestratorId)?.name || "", signal);
  },
  requestUserInput: ({ operationId, orchestratorId, request, signal }) =>
    scheduledVoiceApprovals.request(operationId, request, orchestratorId, "", signal),
});
const codexScheduleService = createCodexScheduleService({
  definitionsPath: CODEX_SCHEDULE_DEFINITIONS_PATH,
  runtimePath: CODEX_SCHEDULE_RUNTIME_PATH,
  parseCodexOptions: resolveCodexRequestOptions,
  validateSessionCwd: (action) => agentService.resolveExecutionCwd({
    sessionRef: { backendId: "codex", nativeSessionId: action.threadId },
    cwd: action.cwd,
  }),
  validateLlmOptions: async (action) => {
    const options = resolveCodexRequestOptions(action.modelRef, action.reasoningEffort);
    await agentService.validateExecutionOptions({
      backendId: "codex",
      model: options.modelInfo.model,
      effort: options.reasoningEffort,
    });
  },
  onExecutionFailed: turnCompletionNotifier.notifyScheduleFailed,
  validateCwd: async (cwd) => {
    const resolved = path.resolve(String(cwd || "").trim());
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) throw new Error(`cwd is not a directory: ${resolved}`);
  },
  validateShellScript: resolveWorkspaceShellScriptTarget,
  startScheduledCodexTurn,
  startShellScript: startWorkspaceShellScript,
  voiceContextService,
  onVoiceApproval: async (operationId, orchestratorId, request, signal) => {
    const { orchestrators } = await voiceContextService.list();
    return scheduledVoiceApprovals.request(operationId, request, orchestratorId,
      orchestrators.find((item) => item.id === orchestratorId)?.name || "", signal);
  },
});
const codexScheduleHttpHandler = createCodexScheduleHttpHandler({
  service: codexScheduleService,
  readJsonBody,
  json,
});
const alarmHttpHandler = createAlarmHttpHandler({
  storePath: ALARM_STORE_PATH,
  readJsonBody,
  broadcast(revision) {
    for (const client of runnerWsActiveClients) sendRunnerWsEnvelope(client, {
      channel: "control", op: "alarms_updated", payload: { revision },
    });
  },
});
const skiaBoardService = createSkiaBoardService({
  storePath: SKIA_BOARD_STORE_PATH,
  broadcast: (payload) => broadcastSkiaBoardUpdated(payload),
});
const skiaBoardIngest = createSkiaBoardIngest({
  boardService: skiaBoardService,
  getRegisteredDirectoryPaths: clientStateStore.getRegisteredDirectoryPaths,
  listAgentSessionsForDirectories,
  resolveDirectory: resolveCanonicalDirectoryIdentity,
});
const skiaBoardHttpHandler = createSkiaBoardHttpHandler({
  service: skiaBoardService,
  ingest: skiaBoardIngest,
  sessionForActiveTurn: (contextId) => agentService.sessionForActiveTurn(contextId, agentOwnerSubjectId),
  readJsonBody,
  json,
  activity: orchestratorActivity,
});
const iCloudCalendarHttpHandler = createICloudCalendarHttpHandler({ service: iCloudCalendarService, readJsonBody, json });
const googleCloudHttpHandler = createGoogleCloudHttpHandler({
  readJsonBody,
  json,
  googleCloudService,
  usageLedger: googleCloudUsageLedger,
});
const callerIdHttpHandler = createCallerIdHttpHandler({
  history: {
    apnsClient, pushDeviceStore, isSessionActive: runnerLoginService.isSessionActive,
    checkpointFile: RUNNER_SKIP_SERVER_START ? null : path.join(WORKSPACE_ROOT, "private_runner/logs/caller-subscriptions.json"),
  },
  createClient: createCodexRpcClient,
  workspaceDirectory: path.join(WORKSPACE_ROOT, "private_runner/logs/caller-id-workspace"),
  readJsonBody,
  json,
});
const sttCorrectionService = createSttCorrectionService({
    createClient: (options) => createCodexRpcClient(options),
    settings: sttSettings,
    workspaceDirectory: path.join(WORKSPACE_ROOT, "private_runner/logs/stt-correction-workspace"),
});
const sttSettingsHttpHandler = createSttSettingsHttpHandler({
  service: sttSettings,
  listModels: sttCorrectionService.listModels,
  readJsonBody,
  json,
});
const sttCorrectionHttpHandler = createSttCorrectionHttpHandler({
  service: sttCorrectionService,
  readJsonBody,
  json,
});

async function runCodexQueuedTurn(turn) {
  const abortController = new AbortController();
  markCodexQueuedTurn(turn, {
    status: "running",
    startedAtMs: Date.now(),
    abortController,
  });
  codexRunningTurnByThreadId.set(turn.threadId, turn.queuedTurnId);
  const sessionRef = { backendId: "codex", nativeSessionId: turn.threadId };
  try {
    const ownership = await getAgentSessionMode(sessionRef);
    if (ownership?.mode === "neutral") {
      const run = await agentService.startTurn({
        backendId: "codex",
        sessionRef,
        cwd: turn.cwd,
        input: { blocks: [{ type: "text", text: turn.inputText }] },
        model: turn.model,
        effort: turn.effort,
        policyProfileId: turn.approvalPolicy === "never" ? "codex-never" : "codex-on-request",
        clientOperationId: turn.queuedTurnId,
      }, { subjectId: agentOwnerSubjectId });
      turn.agentRunId = run.runId;
      const consumeEvents = (async () => {
        for await (const event of run.events) {
          if (event.type !== "action.requested") continue;
          const requestId = String(event.payload?.requestId || "");
          if (event.payload?.kind === "dynamic_tool") {
            await agentService.claimAction(
              { runId: run.runId, requestId },
              { subjectId: agentOwnerSubjectId, actionConsumerId: run.actionConsumerId },
            );
            const input = event.payload?.input || {};
            await agentService.respondToAction({
              runId: run.runId,
              requestId,
              decision: "result",
              result: await runnerInitiatedCalendarResponse({
                id: requestId,
                method: input.method,
                params: input.params,
              }),
            }, { subjectId: agentOwnerSubjectId, actionConsumerId: run.actionConsumerId });
          } else {
            await agentService.respondToAction(
              { runId: run.runId, requestId, decision: "deny" },
              { subjectId: agentOwnerSubjectId, actionConsumerId: run.actionConsumerId },
            );
          }
        }
      })();
      const result = await run.completion;
      await consumeEvents;
      if (result.outcome !== "completed") throw new Error(`queued Agent turn ${result.outcome}`);
    } else {
      let acquired = null;
      const canonicalCwd = await resolveCanonicalDirectoryIdentity(turn.cwd);
      const bound = await bindAgentSession(sessionRef, canonicalCwd, "raw");
      if (bound?.status !== "bound") throw new Error(`queued Codex session binding failed: ${bound?.status || "unknown"}`);
      acquired = await acquireAgentSessionLease({ sessionRef, mode: "raw", owner: "codex-queue", runId: turn.queuedTurnId });
      if (acquired?.status !== "acquired" && acquired?.status !== "existing") throw new Error("queued Codex session is busy");
      turn.agentLease = acquired.lease;
      try {
        await runRunnerInitiatedTurn({
          clientName: "private-runner-codex-queued-turn",
          origin: "queued_turn",
          signal: abortController.signal,
          onTurnStarted: ({ turnId }) => {
            if (turnId) markCodexQueuedTurn(turn, { turnId });
          },
          request: {
            threadId: turn.threadId, inputText: turn.inputText, cwd: turn.cwd,
            model: turn.model, effort: turn.effort, approvalPolicy: turn.approvalPolicy,
          },
        });
        if (acquired) await settleAgentSessionLease(sessionRef, acquired.lease.generation, "released");
      } catch (error) {
        if (acquired) await settleAgentSessionLease(sessionRef, acquired.lease.generation, "recovering").catch(() => {});
        throw error;
      } finally {
        turn.agentLease = null;
      }
    }
    if (turn.status !== "cancelled") {
      markCodexQueuedTurn(turn, {
        status: "completed",
        completedAtMs: Date.now(),
        abortController: null,
      });
    }
  } catch (error) {
    if (turn.status === "cancelled") return;
    markCodexQueuedTurn(turn, {
      status: "failed",
      errorMessage: errorMessage(error),
      completedAtMs: Date.now(),
      abortController: null,
    });
  } finally {
    if (codexRunningTurnByThreadId.get(turn.threadId) === turn.queuedTurnId) {
      codexRunningTurnByThreadId.delete(turn.threadId);
    }
    drainCodexQueuedTurns(turn.threadId);
  }
}

function failWaitingCodexQueuedTurns(threadIdRaw, message) {
  const threadId = String(threadIdRaw || "").trim();
  for (const turn of codexQueuedTurnsById.values()) {
    if (turn.threadId !== threadId) continue;
    if (turn.status !== "queued" && turn.status !== "waiting_compact") continue;
    markCodexQueuedTurn(turn, {
      status: "failed",
      errorMessage: message,
      completedAtMs: Date.now(),
    });
  }
}

function scheduleCodexQueueDrain(threadIdRaw, delayMsRaw) {
  const threadId = String(threadIdRaw || "").trim();
  if (!threadId || codexQueueDrainTimerByThreadId.has(threadId)) return;
  const delayMs = Math.max(1, Math.min(CODEX_QUEUE_WAIT_FOR_COMPACT_MAX_MS, Math.floor(Number(delayMsRaw || 1))));
  const timer = setTimeout(() => {
    codexQueueDrainTimerByThreadId.delete(threadId);
    drainCodexQueuedTurns(threadId);
  }, delayMs);
  codexQueueDrainTimerByThreadId.set(threadId, timer);
}

function drainCodexQueuedTurns(threadIdRaw) {
  const threadId = String(threadIdRaw || "").trim();
  if (!threadId || isCodexCompactRunning(threadId) || codexRunningTurnByThreadId.has(threadId)) return;
  const compact = codexCompactByThreadId.get(threadId);
  for (const id of codexQueuedTurnOrder) {
    const turn = codexQueuedTurnsById.get(id);
    if (!turn || turn.threadId !== threadId) continue;
    if (turn.status !== "queued" && turn.status !== "waiting_compact") continue;
    const compactCompletedAfterQueue = compact?.status === "completed" &&
      Number(compact.completedAtMs || 0) >= Number(turn.createdAtMs || 0);
    const compactFailedAfterQueue = compact?.status === "failed" &&
      Number(compact.completedAtMs || 0) >= Number(turn.createdAtMs || 0);
    if (turn.status === "waiting_compact" && turn.waitForCompactUntilMs && !compactCompletedAfterQueue) {
      const remainingMs = Math.max(0, Number(turn.waitForCompactUntilMs) - Date.now());
      if (remainingMs > 0 && !compactFailedAfterQueue) {
        scheduleCodexQueueDrain(threadId, remainingMs);
        return;
      }
      markCodexQueuedTurn(turn, {
        status: "failed",
        errorMessage: compactFailedAfterQueue
          ? `compact failed: ${compact.errorMessage || "unknown"}`
          : "compact did not start before queue wait timeout",
        completedAtMs: Date.now(),
      });
      continue;
    }
    void runCodexQueuedTurn(turn);
    return;
  }
}

function enqueueCodexTurn(body) {
  if (runnerRestart.starting) throw makeApiError(503, "runner_restarting", "Runner is restarting");
  const threadId = String(body?.threadId || "").trim();
  const inputText = String(body?.inputText || body?.text || "").trim();
  if (!threadId) throw makeApiError(400, "thread_id_required", "threadId is required");
  if (!inputText) throw makeApiError(400, "input_text_required", "inputText is required");
  const waitForCompactMs = normalizeCodexQueueWaitForCompactMs(body?.waitForCompactMs);
  const compactRunning = isCodexCompactRunning(threadId);
  if (body?.onlyIfCompacting && !compactRunning && waitForCompactMs <= 0) {
    return { queued: false, reason: "not_compacting", turn: null };
  }
  const clientRequestId = String(body?.clientRequestId || "").trim();
  if (clientRequestId) {
    const duplicate = Array.from(codexQueuedTurnsById.values()).find((turn) => (
      turn.threadId === threadId && turn.clientRequestId === clientRequestId
    ));
    if (duplicate) {
      return { queued: true, reason: "duplicate", turn: duplicate };
    }
  }
  const now = Date.now();
  const sessionEntry = selectCliSessionIndexEntryBySessionId(threadId);
  const sourceRelay = codexWsRelaysById.get(codexWsRelayIdByThreadId.get(threadId));
  const nativeRelationship = sourceRelay?.nativeRelationship?.threadId === threadId
    ? sourceRelay.nativeRelationship : null;
  const knownNewMain = sourceRelay?.startedNewThreadId === threadId;
  const turn = {
    queuedTurnId: `codexq_${randomUUID()}`,
    threadId,
    isSubagent: sessionEntry
      ? sessionEntry.isSubagent === true || Boolean(sessionEntry.parentSessionId)
      : nativeRelationship?.isSubagent ?? !knownNewMain,
    status: (compactRunning || waitForCompactMs > 0) ? "waiting_compact" : "queued",
    inputText,
    inputPreview: compactCodexInputPreview(inputText),
    cwd: String(body?.cwd || body?.directory || "").trim(),
    model: normalizeCodexQueueModel(body?.model || body?.modelRef),
    effort: normalizeCodexQueueEffort(body?.effort || body?.reasoningEffort),
    approvalPolicy: normalizeCodexQueueApprovalPolicy(body?.approvalPolicy),
    sourcePanelId: String(body?.sourcePanelId || body?.panelId || "").trim(),
    clientRequestId,
    errorMessage: "",
    turnId: "",
    createdAtMs: now,
    startedAtMs: null,
    completedAtMs: null,
    cancelledAtMs: null,
    waitForCompactUntilMs: waitForCompactMs > 0 ? now + waitForCompactMs : null,
    updatedAtMs: now,
    abortController: null,
  };
  codexQueuedTurnsById.set(turn.queuedTurnId, turn);
  codexQueuedTurnOrder.push(turn.queuedTurnId);
  runnerRestart.changed();
  void (async () => {
    if (!sessionEntry && !nativeRelationship && !knownNewMain) await ensureCliSessionIndexLoaded();
    const entry = sessionEntry || (!nativeRelationship && !knownNewMain
      ? selectCliSessionIndexEntryBySessionId(threadId) || await findCliSessionIndexEntryBySessionId(threadId)
      : null);
    if (entry) turn.isSubagent = entry.isSubagent === true || Boolean(entry.parentSessionId);
    const cwd = turn.cwd || (await getAgentSessionBinding({ backendId: "codex", nativeSessionId: threadId }))?.canonicalCwd
      || (entry && resolveCliSessionEntryExecutionCwd(entry)) || sourceRelay?.threadCwd;
    if (!cwd) return;
    turn.canonicalCwd = await resolveCanonicalDirectoryIdentity(cwd);
    broadcastActiveSessionsChanged();
  })().catch(() => {});
  broadcastCodexQueueSnapshot(threadId);
  drainCodexQueuedTurns(threadId);
  return { queued: true, reason: "queued", turn };
}

function cancelCodexQueuedTurn(queuedTurnIdRaw) {
  const queuedTurnId = String(queuedTurnIdRaw || "").trim();
  const turn = codexQueuedTurnsById.get(queuedTurnId);
  if (!turn) throw makeApiError(404, "queued_turn_not_found", `queued turn not found: ${queuedTurnId}`);
  if (turn.status === "completed" || turn.status === "failed" || turn.status === "cancelled") {
    return turn;
  }
  if (turn.status === "running" && turn.abortController) {
    turn.abortController.abort();
    if (turn.agentRunId) {
      void agentService.interrupt(turn.agentRunId, { subjectId: agentOwnerSubjectId }).catch(() => {});
    }
  }
  markCodexQueuedTurn(turn, {
    status: "cancelled",
    cancelledAtMs: Date.now(),
    completedAtMs: Date.now(),
    abortController: null,
  });
  drainCodexQueuedTurns(turn.threadId);
  return turn;
}

async function handleStreamTtsSession(startPayload, opts = {}) {
  const signal = opts.signal;
  const publicBaseUrl = String(opts.publicBaseUrl || "").trim() || `http://${HOST}:${PORT}`;
  const emit = typeof opts.emit === "function" ? opts.emit : (() => false);
  const directText = String(startPayload?.text || "").trim();
  if (!directText) {
    emit({ type: "error", error: "text_required", message: "text is required when mode=text" });
    return;
  }
  if (directText.length > STREAM_TTS_MAX_CHARS) {
    emit({ type: "error", error: "text_too_long", max: STREAM_TTS_MAX_CHARS });
    return;
  }
  const ttsProvider = resolveTtsProvider(startPayload?.ttsProvider);
  const voiceId = String(startPayload?.voiceId || "").trim();
  const modelId = String(startPayload?.modelId || "").trim();
  const outputFormat = String(startPayload?.outputFormat || "").trim();
  const languageCode = String(startPayload?.languageCode || "").trim();
  const audioEncoding = String(startPayload?.audioEncoding || "").trim();
  const applyLanguageTextNormalization =
    typeof startPayload?.applyLanguageTextNormalization === "boolean"
      ? startPayload.applyLanguageTextNormalization
      : undefined;
  let speedScale;
  try {
    speedScale = parseOptionalSpeedScale(startPayload?.speedScale);
  } catch (err) {
    emit({ type: "error", error: "speed_scale_invalid", message: errorMessage(err) });
    return;
  }
  if (!isSupportedTtsProvider(ttsProvider)) {
    emit({
      type: "error", error: "tts_provider_invalid",
      message: `Unsupported ttsProvider: ${ttsProvider}`,
      supportedProviders: Array.from(SUPPORTED_TTS_PROVIDERS),
    });
    return;
  }
  const ttsValidation = validateTtsProviderRequirements(ttsProvider, "/stream-tts");
  if (ttsValidation) {
    emit({ type: "error", ...ttsValidation.payload });
    return;
  }
  if (RUNNER_LOG_REQUESTS) {
    console.log(`[stream-tts] mode=text transcriptChars=${directText.length}`);
  }
  const segments = createRunnerStreamTtsSegments({
    emit, signal, publicBaseUrl, ttsProvider, voiceId, speedScale,
    modelId, outputFormat, languageCode, audioEncoding, applyLanguageTextNormalization,
    audioQuality: startPayload?.audioQuality,
  });
  emit({ type: "started", provider: ttsProvider, route: "stream-tts:text", mode: "text" });
  emit({ type: "stream_mode", mode: "direct_text" });
  segments.append(directText);
  await segments.finish();
  if (signal?.aborted) return;
  emit({ type: "done", reply: directText, provider: ttsProvider, route: "stream-tts:text", toolCalls: 0 });
}

function listLlmJobs(limit = 20) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 20));
  const items = [];
  for (let i = llmJobOrder.length - 1; i >= 0 && items.length < safeLimit; i -= 1) {
    const jobId = llmJobOrder[i];
    const job = llmJobsById.get(jobId);
    if (!job) continue;
    const summary = llmJobSummary(job);
    if (summary) items.push(summary);
  }
  return items;
}

function settleJobPendingApproval(job, requestId, value, isError = false) {
  if (!job || !(job.pendingApprovals instanceof Map)) return false;
  const pending = job.pendingApprovals.get(requestId);
  if (!pending) return false;
  job.pendingApprovals.delete(requestId);
  clearTimeout(pending.timer);
  if (isError) pending.reject(value);
  else pending.resolve(value);
  if (job.status === "waiting_approval" && job.pendingApprovals.size === 0) {
    llmJobSetStatus(job, "running");
  }
  return true;
}

function rejectAllJobPendingApprovals(job, message = "approval channel closed") {
  if (!job || !(job.pendingApprovals instanceof Map)) return;
  for (const [requestId, pending] of job.pendingApprovals.entries()) {
    job.pendingApprovals.delete(requestId);
    clearTimeout(pending.timer);
    pending.reject(new Error(String(message || "approval channel closed")));
  }
}

function startLlmStreamJob(startPayload, opts = {}) {
  const endpoint = String(opts.endpoint || "/stream-tts");
  const remoteAddress = String(opts.remoteAddress || "");
  const publicBaseUrl = String(opts.publicBaseUrl || "").trim() || `http://${HOST}:${PORT}`;
  const mode = normalizeStreamTtsMode(startPayload?.mode);
  const normalizedSessionId = normalizeLlmExecutionSessionId(startPayload?.sessionId);
  const normalizedClientRequestId = normalizeLlmClientRequestId(startPayload?.clientRequestId);

  if (normalizedClientRequestId) {
    const existingByRequestId = findLlmJobByClientRequestId(normalizedClientRequestId, {
      sessionId: normalizedSessionId,
    });
    if (existingByRequestId) {
      if (RUNNER_LOG_REQUESTS) {
        console.log(
          `[stream-tts] dedupe_hit clientRequestId=${normalizedClientRequestId} sessionId=${normalizedSessionId || "-"} jobId=${existingByRequestId.jobId} status=${existingByRequestId.status}`
        );
      }
      return existingByRequestId;
    }
  }

  if (normalizedSessionId) {
    const existingActiveBySession = findActiveLlmJobBySessionId(normalizedSessionId);
    if (existingActiveBySession) {
      if (LLM_JOB_SESSION_ACTIVE_POLICY === "cancel_and_replace") {
        llmJobCancel(existingActiveBySession, `superseded_by_new_request:${normalizedSessionId}`);
      } else if (LLM_JOB_SESSION_ACTIVE_POLICY === "reject") {
        throw makeApiError(
          409,
          "session_active_job_exists",
          `active job already exists for sessionId=${normalizedSessionId}`,
          { sessionId: normalizedSessionId, activeJobId: existingActiveBySession.jobId }
        );
      }
    }
  }

  const job = createLlmJob(startPayload, {
    mode,
    endpoint,
    clientRequestId: normalizedClientRequestId,
  });
  if (normalizedSessionId) {
    job.sessionId = normalizedSessionId;
  }
  const emitFromSession = (payload) => {
    if (!payload || typeof payload !== "object") return false;
    const type = String(payload.type || "");
    if (type === "started") {
      job.route = String(payload.route || "");
      job.modelRef = String(payload.modelRef || "");
      job.sessionId = String(payload.sessionId || job.sessionId || "");
      llmJobSetStatus(job, "running");
    } else if (type === "done") {
      job.reply = String(payload.reply || "");
      job.route = String(payload.route || job.route || "");
      job.modelRef = String(payload.modelRef || job.modelRef || "");
      job.sessionId = String(payload.sessionId || job.sessionId || "");
      job.toolCalls = Number.isFinite(Number(payload.toolCalls)) ? Number(payload.toolCalls) : job.toolCalls;
      job.rootRelativePath = String(payload.rootRelativePath || job.rootRelativePath || "");
      job.selectedSkillPath = String(payload.selectedSkillPath || job.selectedSkillPath || "");
      job.contextUsage = payload.contextUsage && typeof payload.contextUsage === "object"
        ? payload.contextUsage
        : (job.contextUsage || null);
      llmJobSetStatus(job, "completed");
    } else if (type === "error") {
      job.error = {
        error: String(payload.error || "stream_tts_failed"),
        message: String(payload.message || payload.error || "stream_tts_failed"),
        detail: String(payload.detail || payload.message || ""),
      };
      llmJobSetStatus(job, "failed");
    }
    return llmJobEmit(job, payload);
  };

  llmJobEmit(job, {
    type: "job_started",
    jobId: job.jobId,
    mode,
    endpoint,
    remoteAddress,
    message: `job ${job.jobId} started`,
  });

  job.runPromise = (async () => {
    llmJobSetStatus(job, "running");
    job.startedAt = jobNowIso();
    try {
      await handleStreamTtsSession(startPayload, {
        signal: job.abortController.signal,
        endpoint,
        remoteAddress,
        publicBaseUrl,
        emit: emitFromSession,
      });
      if (job.status === "running" || job.status === "waiting_approval") {
        if (job.error) llmJobSetStatus(job, "failed");
        else llmJobSetStatus(job, "completed");
      }
    } catch (err) {
      if (job.abortController.signal.aborted && job.status === "cancelled") {
        return;
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      job.error = {
        error: "stream_tts_failed",
        message: rawMessage,
        detail: rawMessage,
      };
      llmJobSetStatus(job, "failed");
      llmJobEmit(job, {
        type: "error",
        error: "stream_tts_failed",
        message: rawMessage,
        detail: rawMessage,
      });
    } finally {
      if (job.status === "cancelled") {
        rejectAllJobPendingApprovals(job, "job cancelled");
      } else if (job.status === "failed") {
        rejectAllJobPendingApprovals(job, "job failed");
      }
      pruneLlmJobStorage();
    }
  })();

  return job;
}

const handleRunnerRequest = async (req, res) => {
  const reqUrl = parseRequestUrl(req);
  const pathname = reqUrl.pathname;

  if (RUNNER_LOG_REQUESTS) {
    console.log(`[request] ${req.method} ${pathname} from ${req.socket.remoteAddress || "unknown"}`);
  }

  if (pathname === "/runner/build" && req[RUNNER_AUTHENTICATION]?.local && req.method === "POST") {
    const body = await readJsonBody(req, 256).catch(() => null);
    const result = runnerRestart.build(body?.platform, body?.restart);
    return json(res, result.error ? 409 : 200, result);
  }

  if (pathname === "/runner/restart" && req[RUNNER_AUTHENTICATION]?.local) {
    if (!["GET", "POST", "DELETE"].includes(req.method)) return notFound(res);
    const body = req.method === "POST" ? await readJsonBody(req, 4096).catch(() => null) : null;
    const result = runnerRestart.control(req.method, body?.target);
    return json(res, result.error ? 409 : 200, result);
  }

  if (await iCloudCalendarHttpHandler(req, res, pathname)) return;
  if (await googleCloudHttpHandler(req, res, pathname)) return;
  if (await sttSettingsHttpHandler(req, res, pathname)) return;
  if (await sttCorrectionHttpHandler(req, res, pathname)) return;
  if (await callerIdHttpHandler(req, res, pathname)) return;
  if (await browserControlHttp(req, res, pathname)) return;

  if (req.method === "GET" && pathname === "/health") {
    let llmFileRoot = "";
    try {
      const root = await resolveToolRoot("");
      llmFileRoot = root.relativeRoot;
    } catch {
      llmFileRoot = "";
    }
    return json(res, 200, {
      ok: true,
      mode: RUNNER_MOCK ? "mock" : OPENAI_CODEX_PROVIDER,
      route: RUNNER_MOCK ? "mock" : OPENAI_CODEX_ROUTE,
      modelRef: RUNNER_MOCK ? "mock" : OPENAI_CODEX_MODEL_INFO.modelRef,
      llmFileRoot,
    });
  }

  if (req.method === "GET" && pathname === "/codex-ws-debug") {
    const limit = Number(reqUrl.searchParams.get("limit") || 50);
    return json(res, 200, {
      ok: true,
      events: listCodexWsProxyDebug(limit),
      logPath: path.relative(WORKSPACE_ROOT, codexWsProxyDebugLogWriter.path),
      bufferSize: codexWsProxyDebugBuffer.length,
    });
  }

  if (req.method === "GET" && pathname === "/runner/connection-events") {
    try {
      const sinceSeq = Number(reqUrl.searchParams.get("sinceSeq") || 0);
      const limit = Number(reqUrl.searchParams.get("limit") || 50);
      return json(res, 200, {
        ok: true,
        ...listRunnerConnectionEvents({ sinceSeq, limit }),
      });
    } catch (err) {
      console.error("[runner/connection-events] failed", err);
      return json(res, 500, {
        error: "runner_connection_events_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "GET" && pathname === "/config/limits") {
    return json(res, 200, {
      llm: {
        timeoutMs: OPENAI_CODEX_TIMEOUT_MS,
        upstreamMaxRetries: OPENAI_CODEX_UPSTREAM_MAX_RETRIES,
        upstreamRetryBaseMs: OPENAI_CODEX_UPSTREAM_RETRY_BASE_MS,
        upstreamRetryMaxMs: OPENAI_CODEX_UPSTREAM_RETRY_MAX_MS,
      },
      stt: { maxDurationSeconds: 290 },
      tts: {
        maxChars: MAX_TTS_CHARS,
        segmentMaxEstMs: null, // No duration/character cap; retained for older clients.
      },
    });
  }

  if (req.method === "GET" && pathname === "/app/status-snapshot") {
    const diagnosticHeader = req.headers["x-bitty-widget-refresh-id"];
    const diagnosticId = typeof diagnosticHeader === "string"
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(diagnosticHeader) ? diagnosticHeader : "none";
    const startedAt = performance.now();
    let responseCount = -1;
    res.once("finish", () => console.log(`[widget-refresh] event=response at=${new Date().toISOString()} id=${diagnosticId} status=${res.statusCode} count=${responseCount} duration_ms=${Math.round(performance.now() - startedAt)}`));
    const snapshot = createAppStatusSnapshot({
      listOrchestrators: () => voiceContextService.list(),
      countActiveSessions: () => agentService.countActiveSessions({}, { subjectId: agentOwnerSubjectId }),
      taskOverview: () => voiceContextService.taskOverview(),
      currentUsage: () => withCodexAuthLease(async () => codexUsageService.snapshot(await captureCodexUsageAccount())),
    });
    try {
      const result = await snapshot(req.headers["if-bitty-orchestrator-metadata-match"]);
      responseCount = Number.isSafeInteger(result.runningCount) ? result.runningCount : -1;
      return json(res, 200, result, { vary: "Authorization, If-Bitty-Orchestrator-Metadata-Match, Accept-Encoding" });
    }
    catch { return json(res, 503, { error: "app_status_unavailable" }); }
  }

  if (req.method === "GET" && pathname === "/codex-cli/status") {
    try {
      const forceRefresh = String(reqUrl.searchParams.get("force") || "").trim() === "1";
      const status = await withCodexAuthLease(async () => {
        const authId = await codexAuthService.activeAuthId();
        const cacheFresh = (
          !forceRefresh &&
          CODEX_CLI_STATUS_CACHE_TTL_MS > 0 &&
          codexCliStatusCache.authId === authId &&
          codexCliStatusCache.snapshot &&
          (Date.now() - Number(codexCliStatusCache.fetchedAtMs || 0)) <= CODEX_CLI_STATUS_CACHE_TTL_MS
        );
        if (cacheFresh) {
          return { cached: true, snapshot: codexCliStatusCache.snapshot };
        }
        const snapshot = await fetchCodexCliStatusSnapshotLeased();
        if (codexCliStatusCache.authId !== authId || !codexCliStatusCache.snapshot || Date.parse(snapshot.fetchedAt) >= Date.parse(codexCliStatusCache.snapshot.fetchedAt)) {
          codexCliStatusCache = { authId, fetchedAtMs: Date.now(), snapshot };
        }
        return { cached: false, snapshot };
      });
      return json(res, 200, {
        ok: true,
        cached: status.cached,
        ...status.snapshot,
      });
    } catch (err) {
      return json(res, 500, {
        error: "codex_cli_status_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "GET" && pathname === "/git/changed-files") {
    try {
      const directory = String(reqUrl.searchParams.get("directory") || "").trim();
      const snapshot = await fetchGitChangedFilesSnapshot(directory);
      return json(res, 200, {
        ok: true,
        ...snapshot,
      });
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "git_changed_files_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "POST" && pathname === "/scripts/execute") {
    try {
      const body = await readJsonBody(req);
      const result = await executeWorkspaceShellScript(body?.path);
      return json(res, 200, {
        ...result,
      });
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "script_execute_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "GET" && pathname === "/scripts/jobs") {
    try {
      return json(res, 200, {
        ok: true,
        jobs: listWorkspaceShellScriptJobs(),
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "scripts_jobs_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "POST" && pathname === "/scripts/start") {
    try {
      const body = await readJsonBody(req);
      const job = await startWorkspaceShellScript(body?.path, {
        allowExternal: body?.allowExternal === true,
      });
      return json(res, 200, {
        ok: true,
        job,
      });
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "script_start_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "POST" && pathname === "/scripts/kill") {
    try {
      const body = await readJsonBody(req);
      const payload = killWorkspaceShellScriptJob(body?.jobId);
      return json(res, 200, payload);
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "script_kill_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "GET" && pathname === "/codex-auth/profiles") {
    try {
      if (reqUrl.searchParams.get("refresh") === "1") {
        try {
          const release = codexAuthService.acquireLease();
          release();
        } catch {
          return json(res, 503, { error: "codex_auth_unready", message: "Codex auth service is unavailable" });
        }
        await codexAuthService.refreshAllRateLimits();
      }
      const snapshot = await codexAuthService.snapshot();
      const currentUsage = snapshot.profiles.some((profile) => profile.authId === snapshot.activeAuthId && profile.status !== "invalid")
        ? await codexUsageService.snapshot((await codexAuthService.read(snapshot.activeAuthId)).accountId)
        : null;
      return json(res, 200, {
        ok: true,
        currentAuthId: snapshot.activeAuthId,
        profiles: snapshot.profiles,
        currentUsage: currentUsage || null,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "codex_auth_profiles_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "POST" && pathname === "/codex-auth/switch") {
    try {
      const body = await readJsonBody(req);
      const authId = String(body?.authId ?? "");
      await codexAuthRuntime.switchAccount(authId);
      widgetRefreshNotifier.changed();
      const snapshot = await codexAuthService.snapshot();
      json(res, 200, {
        ok: true,
        authId,
        currentAuthId: snapshot.activeAuthId,
        profiles: snapshot.profiles,
        fetchedAt: new Date().toISOString(),
      });
      return;
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      if (["auth profile not found", "auth profile unavailable"].includes(String(err?.message))) return json(res, 404, { error: "auth_profile_not_found", message: "Auth profile not found" });
      if (String(err?.message) === "invalid auth id") return json(res, 400, { error: "invalid_auth_id", message: "Invalid auth id" });
      return json(res, 409, { error: "codex_auth_switch_unavailable", message: "Account switch unavailable" });
    }
  }

  const codexAuthRegistrationMatch = pathname.match(/^\/codex-auth\/registrations\/([^/]+)$/);
  const codexAuthDeleteMatch = pathname.match(/^\/codex-auth\/profiles\/([^/]+)$/);
  const codexAuthReauthMatch = pathname.match(/^\/codex-auth\/profiles\/([^/]+)\/reauth$/);
  const isCodexAuthManagementRoute = pathname === "/codex-auth/registrations" || codexAuthRegistrationMatch || codexAuthReauthMatch || codexAuthDeleteMatch;
  if (isCodexAuthManagementRoute) {
    const isCodexAuthMutation = (req.method === "POST" && (pathname === "/codex-auth/registrations" || codexAuthReauthMatch || codexAuthRegistrationMatch)) || (req.method === "DELETE" && codexAuthDeleteMatch);
    if (isCodexAuthMutation && codexAuthService.gateSnapshot().state === "unready") {
      return json(res, 503, { error: "codex_auth_unready", message: "Codex auth service is unavailable" });
    }
    const decodeSegment = (value) => {
      try { return decodeURIComponent(value); } catch { throw Object.assign(new Error("invalid_uri"), { status: 400 }); }
    };
    try {
      if (req.method === "POST" && pathname === "/codex-auth/registrations") {
        const body = await readJsonBody(req);
        const registration = await codexAuthService.startRegistration(body?.authId);
        return json(res, 202, { ok: true, ...registration });
      }
      if (req.method === "POST" && codexAuthReauthMatch) {
        const authId = decodeSegment(codexAuthReauthMatch[1]);
        const registration = await codexAuthService.startRegistration(authId, { reauth: true });
        return json(res, 202, { ok: true, ...registration });
      }
      if (req.method === "DELETE" && codexAuthDeleteMatch) {
        const authId = decodeSegment(codexAuthDeleteMatch[1]);
        await codexAuthService.deleteProfile(authId);
        return json(res, 200, { ok: true });
      }
      if (codexAuthRegistrationMatch && req.method === "POST") {
        const registrationId = decodeSegment(codexAuthRegistrationMatch[1]);
        const body = await readJsonBody(req);
        const result = await codexAuthService.completeRegistration(registrationId, body?.displayName);
        return json(res, 200, { ok: true, ...result });
      }
      if (codexAuthRegistrationMatch && (req.method === "GET" || req.method === "DELETE")) {
        const registrationId = decodeSegment(codexAuthRegistrationMatch[1]);
        if (req.method === "GET") return json(res, 200, { ok: true, ...(await codexAuthService.registrationStatus(registrationId)) });
        await codexAuthService.cancelRegistration(registrationId);
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: "not_found", message: "Not found" });
    } catch (err) {
      if (err?.status === 400) return json(res, 400, { error: "invalid_uri", message: "Invalid URI" });
      const text = String(err?.message || "");
      if (text === "registration already pending") return json(res, 409, { error: "registration_already_pending", message: "Registration already pending" });
      if (text === "auth profile exists") return json(res, 409, { error: "auth_profile_exists", message: "Auth profile already exists" });
      if (text === "auth profile busy") return json(res, 409, { error: "auth_profile_busy", message: "Auth profile has an active registration" });
      if (text === "auth profile not found") return json(res, 404, { error: "auth_profile_not_found", message: "Auth profile not found" });
      if (text === "active auth profile") return json(res, 409, { error: "active_auth_profile", message: "Active auth profile cannot be deleted" });
      if (text === "invalid auth id") return json(res, 400, { error: "invalid_auth_id", message: "Invalid auth id" });
      if (text === "display_name_required") return json(res, 400, { error: "display_name_required", message: "Display name is required" });
      if (text === "registration_not_ready") return json(res, 409, { error: "registration_not_ready", message: "Registration is not ready" });
      return json(res, 503, { error: "registration_unavailable", message: "Registration unavailable" });
    }
  }

  if (req.method === "GET" && pathname === "/codex/queued-turns") {
    const threadId = String(reqUrl.searchParams.get("threadId") || "").trim();
    return json(res, 200, {
      ok: true,
      queue: codexQueueSnapshot(threadId),
    });
  }

  if ((req.method === "GET" || req.method === "POST") && pathname === "/client-state") {
    try {
      let snapshot, patch;
      if (req.method === "GET") snapshot = await clientStateStore.snapshot();
      else {
        const { operation, baseEtag } = await readJsonBody(req, 3 * 1024 * 1024);
        if (typeof baseEtag === "string") {
          const result = await clientStateStore.mutate(operation, { includeChanges: true });
          snapshot = result.snapshot;
          // The base and mutation share one store serialization boundary. A
          // restored store may have the same revision with different content.
          const previousEtag = `"${createHash("sha256").update(JSON.stringify({ ok: true, snapshot: result.previousSnapshot })).digest("hex")}"`;
          if (baseEtag.replace(/^W\//, "") === previousEtag) patch = { baseEtag, changes: result.changes };
        } else snapshot = await clientStateStore.mutate(operation);
      }
      const body = JSON.stringify({ ok: true, snapshot });
      const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
      // The validator identifies the snapshot across gzip and identity representations.
      const headers = { etag: `W/${etag}`, "cache-control": req.method === "GET" ? "private, no-cache" : "no-store", vary: "Authorization, Accept-Encoding" };
      if (req.method === "GET") {
        const validators = String(req.headers["if-none-match"] || "").split(",").map((value) => value.trim().replace(/^W\//, ""));
        if (validators.includes(etag) || validators.includes("*")) {
          res.writeHead(304, headers);
          return res.end();
        }
      }
      return json(res, 200, patch ? { ok: true, patch } : { ok: true, snapshot }, headers);
    } catch (error) {
      return json(res, error instanceof ClientStateStoreUnavailableError ? 503 : error.status || 400, {
        error: error.code || "client_state_unavailable",
        message: errorMessage(error),
      });
    }
  }

  if (req.method === "POST" && pathname === "/codex/queued-turns") {
    try {
      const body = await readJsonBody(req);
      const result = enqueueCodexTurn(body);
      return json(res, result.queued ? 202 : 200, {
        ok: true,
        queued: result.queued,
        reason: result.reason,
        queuedTurn: result.turn ? codexQueuedTurnSnapshot(result.turn) : null,
        queue: codexQueueSnapshot(String(body?.threadId || "").trim()),
      });
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "codex_queue_enqueue_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "POST" && pathname.startsWith("/codex/queued-turns/")) {
    const parts = pathname.split("/").filter(Boolean);
    const queuedTurnId = String(parts[2] || "").trim();
    const action = String(parts[3] || "").trim().toLowerCase();
    if (action !== "cancel") {
      return json(res, 404, { error: "not_found" });
    }
    try {
      const turn = cancelCodexQueuedTurn(queuedTurnId);
      return json(res, 200, {
        ok: true,
        queuedTurn: codexQueuedTurnSnapshot(turn),
        queue: codexQueueSnapshot(turn.threadId),
      });
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "codex_queue_cancel_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "GET" && pathname === "/jobs") {
    const rawLimit = Number(reqUrl.searchParams.get("limit") || 20);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 20;
    return json(res, 200, {
      jobs: listLlmJobs(limit),
    });
  }

  if ((req.method === "GET" || req.method === "POST") && pathname.startsWith("/jobs/")) {
    const parts = pathname.split("/").filter(Boolean);
    const jobId = String(parts[1] || "").trim();
    const action = String(parts[2] || "").trim().toLowerCase();
    if (!jobId) {
      return json(res, 400, {
        error: "job_id_required",
        message: "job id is required",
      });
    }
    const job = getLlmJobById(jobId);
    if (!job) {
      return json(res, 404, {
        error: "job_not_found",
        message: `job not found: ${jobId}`,
      });
    }
    if (req.method === "GET" && !action) {
      const sinceSeqRaw = Number(reqUrl.searchParams.get("sinceSeq") || 0);
      const sinceSeq = Number.isFinite(sinceSeqRaw) ? Math.max(0, Math.floor(sinceSeqRaw)) : 0;
      return json(res, 200, {
        job: llmJobSnapshot(job, {
          includeEvents: true,
          sinceSeq,
        }),
      });
    }
    if (req.method === "POST" && action === "cancel") {
      llmJobCancel(job, "cancel requested");
      return json(res, 200, {
        ok: true,
        job: llmJobSummary(job),
      });
    }
  }

  if (await appControlHttpHandler(req, res, reqUrl, pathname)) return;
  if (await chatMediaHttpHandler(req, res, reqUrl, pathname)) return;
  if (await agentHttpHandler(req, res, reqUrl, pathname)) return;

  if (req.method === "GET" && (pathname === "/directories" || pathname === "/computer")) {
    try {
      if (pathname === "/computer") {
        return json(res, 200, {
          hostname: os.hostname(),
          operatingSystem: process.platform === "darwin" ? "macOS" : os.type(),
          architecture: os.arch(),
          totalMemory: os.totalmem(),
          homePath: toUnixPath(os.homedir()),
        });
      }
      const pathParam = reqUrl.searchParams.get("path") || DEFAULT_LLM_FILE_ROOT_RELATIVE;
      const view = reqUrl.searchParams.get("view");
      const payload = await listLlmDirectories(pathParam, view === "identity", view === "computer");
      return json(res, 200, payload);
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "directories_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "POST" && pathname === "/directory-identities/migrate") {
    try {
      const body = await readJsonBody(req);
      const result = await migrateLlmDirectoryIdentity(body?.source, body?.target);
      return json(res, 200, { ok: true, ...result });
    } catch (err) {
      if (isApiError(err)) return json(res, err.apiStatus, err.apiPayload);
      return json(res, 500, {
        error: "directory_identity_migration_failed",
        message: errorMessage(err),
      });
    }
  }

  if (await codexScheduleHttpHandler(req, res, pathname)) return;
  if (await alarmHttpHandler(req, res, pathname)) return;
  if (await skiaBoardHttpHandler(req, res, pathname)) return;

  if (req.method === "POST" && pathname === "/push/operation-completed" && req[RUNNER_AUTHENTICATION]?.local) {
    const body = await readJsonBody(req, 256).catch(() => null);
    const sent = await turnCompletionNotifier.notifyOperationCompleted(body?.operation, body?.stage);
    if (sent === null) return json(res, 400, { error: "invalid_operation" });
    return json(res, 200, { sent });
  }

  if (req.method === "POST" && pathname === "/push/devices") {
    if (!PUSH_ENABLED) {
      return json(res, 200, { ok: true, enabled: false });
    }
    try {
      const body = await readJsonBody(req, 32 * 1024);
      const deviceId = String(body?.deviceId || "").trim();
      const apnsToken = String(body?.apnsToken || "").trim();
      if (!deviceId || !apnsToken) {
        return json(res, 400, {
          error: "invalid_request",
          message: "deviceId and apnsToken are required",
        });
      }
      const rawDirectories = body?.directories === undefined ? [] : body.directories;
      if (!Array.isArray(rawDirectories) || rawDirectories.length > 100) {
        return json(res, 400, {
          error: "invalid_directories",
          message: "directories must be an array with at most 100 entries",
        });
      }
      const directories = [];
      const seenDirectories = new Set();
      for (let index = 0; index < rawDirectories.length; index += 1) {
        const rawDirectory = rawDirectories[index];
        if (typeof rawDirectory !== "string" || !rawDirectory.trim()) {
          return json(res, 400, {
            error: "invalid_directory",
            message: "directory must be a non-empty string",
            index,
          });
        }
        const directory = await resolveCanonicalDirectoryIdentity(rawDirectory);
        if (seenDirectories.has(directory)) continue;
        seenDirectories.add(directory);
        directories.push(directory);
      }
      const env = String(body?.env || "").trim().toLowerCase() === "production" ? "production" : APNS_ENV;
      const context = req[RUNNER_AUTHENTICATION];
      if (!context.sessionId) return json(res, 403, { error: "reauthentication_required" });
      const previous = await pushDeviceStore.getDevice(deviceId);
      if (previous && previous.authSessionId !== context.sessionId) runnerLoginService.assertReauthenticated(context);
      const record = await pushDeviceStore.upsertDevice({
        authSessionId: context.sessionId, deviceId, apnsToken, env, directories });
      return json(res, 200, {
        ok: true,
        enabled: true,
        device: {
          deviceId: record.deviceId,
          env: record.env,
          directories: record.directories,
          registeredAt: record.registeredAt,
        },
      });
    } catch (err) {
      return writeJsonRequestError(res, err, "push_device_register_failed");
    }
  }

  if (req.method === "DELETE" && pathname.startsWith("/push/devices/")) {
    let deviceId = "";
    try {
      deviceId = decodeURIComponent(pathname.slice("/push/devices/".length)).trim();
    } catch {
      // Malformed percent-encoding (e.g. "%E0%A4") throws URIError; treat as a bad request
      // instead of letting the rejection crash the process.
      deviceId = "";
    }
    if (!deviceId) {
      return json(res, 400, { error: "device_id_required", message: "device id is required" });
    }
    if (!PUSH_ENABLED) {
      return json(res, 200, { ok: true, enabled: false });
    }
    try {
      const context = req[RUNNER_AUTHENTICATION];
      const previous = await pushDeviceStore.getDevice(deviceId);
      if (previous && previous.authSessionId !== context.sessionId) runnerLoginService.assertReauthenticated(context);
      const removed = await pushDeviceStore.removeDevice(deviceId);
      return json(res, 200, { ok: true, enabled: true, removed });
    } catch (err) {
      return writeJsonRequestError(res, err, "push_device_remove_failed");
    }
  }

  if (await approvalPushService.handleHttpRequest(req, res, pathname)) return;

  if (
    (req.method === "GET" || req.method === "POST" || req.method === "PUT" || req.method === "PATCH" || req.method === "DELETE") &&
    pathname === "/workspace/files"
  ) {
    return workspaceFilesService.handleRequest(req, res, {
      authenticated: Boolean(req[RUNNER_AUTHENTICATION]),
      pathname,
    });
  }

  if ((req.method === "GET" || req.method === "HEAD") && pathname === "/files/media") {
    try {
      const pathParam = reqUrl.searchParams.get("path") || "";
      const rootDirParam = reqUrl.searchParams.get("rootDir") || "";
      await sendClientMediaFile(req, res, pathParam, rootDirParam);
      return;
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "file_media_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "POST" && pathname === "/session-summaries") {
    try {
      const body = await readJsonBody(req, 32 * 1024);
      return json(res, 200, await getLlmSessionSummaries(body));
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      const message = errorMessage(err);
      if (err instanceof SyntaxError || message === "request body is too large") {
        return json(res, 400, {
          error: message === "request body is too large" ? "request_body_too_large" : "invalid_json",
          message,
        });
      }
      return json(res, 500, {
        error: "session_summaries_failed",
        message,
      });
    }
  }

  const sessionStateRequest = req.method === "POST" && (
    pathname === "/sessions/unread-count"
      ? {
        error: "session_unread_count_failed",
        run: async (body) => {
          const sessions = await countUnreadSessions(body?.directories);
          const voiceUnreadCount = await voiceContextService.unreadCount();
          return { ...sessions, voiceUnreadCount, unreadCount: sessions.unreadCount + voiceUnreadCount };
        },
      }
      : pathname === "/sessions/unread-state" ? {
        error: "session_unread_state_failed",
        run: (body) => getSessionUnreadState(body?.sessionId, body?.directory, body?.backendId),
      } : pathname === "/voice/unread-state" ? {
        error: "voice_unread_state_failed",
        run: (body) => voiceContextService.replyUnread(body?.orchestratorId,
          body?.logicalConversationId, body?.completedOrdinal),
      } : null
  );
  if (sessionStateRequest) {
    try {
      const body = await readJsonBody(req, 32 * 1024);
      return json(res, 200, { ok: true, ...await sessionStateRequest.run(body) });
    } catch (err) {
      return writeJsonRequestError(res, err, sessionStateRequest.error);
    }
  }

  if (req.method === "POST" && pathname === "/sessions/read") {
    try {
      const routeStartedAtMs = Date.now();
      const bodyReadStartedAtMs = Date.now();
      const body = await readJsonBody(req, SESSION_READ_BODY_MAX_BYTES);
      const bodyReadMs = Math.max(0, Date.now() - bodyReadStartedAtMs);
      const markReadStartedAtMs = Date.now();
      const payload = await markLlmSessionReadRequest(body);
      const markReadMs = Math.max(0, Date.now() - markReadStartedAtMs);
      const routeTotalMs = Math.max(0, Date.now() - routeStartedAtMs);
      const diagnostics = payload?.diagnostics && typeof payload.diagnostics === "object"
        ? payload.diagnostics
        : {};
      return json(res, 200, {
        ok: true,
        ...payload,
        diagnostics: {
          ...diagnostics,
          routeBodyReadMs: bodyReadMs,
          routeMarkReadMs: markReadMs,
          routeTotalMs,
        },
      });
    } catch (err) {
      return writeJsonRequestError(res, err, "session_read_failed");
    }
  }

  if (req.method === "GET" && pathname === "/session-messages") {
    try {
      const routeStartedAt = Date.now();
      const sessionId = String(reqUrl.searchParams.get("sessionId") || "").trim();
      const source = normalizeSessionSource(reqUrl.searchParams.get("source"), "all");
      const directory = String(reqUrl.searchParams.get("directory") || "").trim();
      const limit = normalizeSessionMessagesLimit(reqUrl.searchParams.get("limit"));
      const cursor = String(reqUrl.searchParams.get("cursor") || "").trim();
      const sinceCursor = String(reqUrl.searchParams.get("sinceCursor") || "").trim();
      const payloadStartedAt = Date.now();
      const payload = await listLlmSessionMessages(sessionId, {
        source,
        directory,
        limit,
        cursor,
        sinceCursor,
      });
      const payloadBuildMs = Math.max(0, Date.now() - payloadStartedAt);
      const diagnostics = payload?.diagnostics && typeof payload.diagnostics === "object"
        ? payload.diagnostics
        : {};
      const responsePayload = {
        ...payload,
        diagnostics: {
          ...diagnostics,
          routePayloadBuildMs: payloadBuildMs,
          routeTotalMs: Math.max(0, Date.now() - routeStartedAt),
        },
      };
      const serializeStartedAt = Date.now();
      const body = JSON.stringify(responsePayload);
      const serializeMs = Math.max(0, Date.now() - serializeStartedAt);
      const routeTotalMs = Math.max(0, Date.now() - routeStartedAt);
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
        "x-session-messages-serialize-ms": String(serializeMs),
        "x-session-messages-response-bytes": String(Buffer.byteLength(body)),
        "x-session-messages-route-total-ms": String(routeTotalMs),
      });
      res.end(body);
      return;
    } catch (err) {
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "session_messages_failed",
        message: errorMessage(err),
      });
    }
  }

  if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/tts-media/")) {
    let mediaKey = "";
    try {
      mediaKey = decodeURIComponent(pathname.slice("/tts-media/".length)).trim();
    } catch {
      mediaKey = "";
    }
    if (!mediaKey) {
      return notFound(res);
    }
    const entry = ttsMediaEntries.get(mediaKey);
    if (!entry) {
      return notFound(res);
    }
    if (Number(entry.expiresAt || 0) <= Date.now()) {
      await removeTtsMediaEntry(mediaKey, entry);
      return notFound(res);
    }
    try {
      const file = await fs.readFile(entry.filePath);
      const totalBytes = file.byteLength;
      const baseHeaders = {
        "content-type": String(entry.mimeType || "application/octet-stream"),
        "content-disposition": buildInlineContentDisposition(`tts.${String(entry.ext || "bin")}`),
        "cache-control": "no-store",
        "accept-ranges": "bytes",
      };
      const rangeHeader = String(req.headers.range || "").trim();
      if (rangeHeader) {
        const range = parseSingleByteRange(rangeHeader, totalBytes);
        if (!range) {
          res.writeHead(416, {
            ...baseHeaders,
            "content-range": `bytes */${totalBytes}`,
            "content-length": "0",
          });
          res.end();
          return;
        }
        const chunk = file.subarray(range.start, range.end + 1);
        res.writeHead(206, {
          ...baseHeaders,
          "content-length": chunk.byteLength,
          "content-range": `bytes ${range.start}-${range.end}/${totalBytes}`,
        });
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        res.end(chunk);
        return;
      }
      res.writeHead(200, {
        ...baseHeaders,
        "content-length": totalBytes,
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      res.end(file);
      return;
    } catch {
      await removeTtsMediaEntry(mediaKey, entry);
      return notFound(res);
    }
  }

  if (req.method === "POST" && pathname === "/client-logs") {
    try {
      const body = await readJsonBody(req);
      const eventsRaw = Array.isArray(body?.events) ? body.events : [];
      if (eventsRaw.length <= 0) {
        return json(res, 400, {
          error: "events_required",
          message: "events must be a non-empty array",
        });
      }
      if (eventsRaw.length > CLIENT_APP_LOG_MAX_EVENTS_PER_REQUEST) {
        return json(res, 400, {
          error: "too_many_events",
          max: CLIENT_APP_LOG_MAX_EVENTS_PER_REQUEST,
        });
      }
      await appendClientAppLogs({
        source: body?.source,
        sessionId: body?.sessionId,
        device: body?.device,
        remoteAddress: req.socket?.remoteAddress || "",
        events: eventsRaw,
      });
      return json(res, 200, {
        ok: true,
        accepted: eventsRaw.length,
        logPath: path.relative(WORKSPACE_ROOT, clientAppLogWriter.path),
      });
    } catch (err) {
      console.error("[client-logs] failed", err);
      return json(res, 500, {
        error: "client_logs_failed",
        message: errorMessage(err),
      });
    }
  }

  if (req.method === "GET" && pathname === "/voices") {


    try {
      const ttsProvider = resolveTtsProvider(reqUrl.searchParams.get("ttsProvider"));
      if (!isSupportedTtsProvider(ttsProvider)) {
        return json(res, 400, {
          error: "tts_provider_invalid",
          message: `Unsupported ttsProvider: ${ttsProvider}`,
          supportedProviders: Array.from(SUPPORTED_TTS_PROVIDERS),
        });
      }

      if (ttsProvider === "elevenlabs" && !ELEVENLABS_API_KEY) {
        return json(res, 500, {
          error: "tts_key_missing",
          message: "ELEVENLABS_API_KEY is required for /voices when ttsProvider=elevenlabs",
        });
      }

      const voices = ttsProvider === "google"
        ? await listGoogleCloudVoices()
        : ttsProvider === "aivisspeech"
          ? await listAivisSpeechVoices()
          : await listElevenLabsVoices();
      const defaultVoiceId = ttsProvider === "google"
        ? GOOGLE_CLOUD_TTS_VOICE_NAME
        : ttsProvider === "aivisspeech"
          ? resolveAivisSpeechDefaultVoiceId(voices)
          : ELEVENLABS_VOICE_ID;
      return json(res, 200, {
        voices,
        defaultVoiceId,
        provider: ttsProvider,
      });
    } catch (err) {
      console.error("[voices] failed", err);
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "voices_failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (req.method === "POST" && pathname === "/tts") {


    try {
      const body = await readJsonBody(req);
      const ttsProvider = resolveTtsProvider(body.ttsProvider);
      const sourceText = String(body.text || "").trim();
      const text = sanitizeTtsInputText(sourceText);
      const voiceId = String(body.voiceId || "").trim();
      const modelId = String(body.modelId || "").trim();
      const outputFormat = String(body.outputFormat || "").trim();
      const languageCode = String(body.languageCode || "").trim();
      const audioEncoding = String(body.audioEncoding || "").trim();
      const applyLanguageTextNormalization =
        typeof body.applyLanguageTextNormalization === "boolean"
          ? body.applyLanguageTextNormalization
          : undefined;
      let speedScale;
      try {
        speedScale = parseOptionalSpeedScale(body.speedScale);
      } catch (err) {
        return json(res, 400, {
          error: "speed_scale_invalid",
          message: err instanceof Error ? err.message : String(err),
        });
      }

      if (!isSupportedTtsProvider(ttsProvider)) {
        return json(res, 400, {
          error: "tts_provider_invalid",
          message: `Unsupported ttsProvider: ${ttsProvider}`,
          supportedProviders: Array.from(SUPPORTED_TTS_PROVIDERS),
        });
      }

      if (ttsProvider === "elevenlabs" && !ELEVENLABS_API_KEY) {
        return json(res, 500, {
          error: "tts_key_missing",
          message: "ELEVENLABS_API_KEY is required for /tts when ttsProvider=elevenlabs",
        });
      }

      if (!text) {
        return json(res, 400, { error: "text_required" });
      }
      if (text.length > MAX_TTS_CHARS) {
        return json(res, 400, {
          error: "text_too_long",
          max: MAX_TTS_CHARS,
        });
      }

      const tts = await runTtsByProvider(ttsProvider, text, {
        voiceId: voiceId || undefined,
        modelId: modelId || undefined,
        outputFormat: outputFormat || undefined,
        languageCode: languageCode || undefined,
        audioEncoding: audioEncoding || undefined,
        applyLanguageTextNormalization,
        speedScale,
        audioQuality: body.audioQuality,
      });
      const publicBaseUrl = resolvePublicBaseUrl(req, reqUrl);
      const media = await registerTtsMedia(tts.audioBuffer, tts.mimeType, publicBaseUrl);
      return json(res, 200, {
        audioUrl: media.audioUrl,
        audioBytes: media.audioBytes,
        mimeType: tts.mimeType,
        audioQuality: tts.audioQuality,
        provider: tts.provider,
        voiceId: tts.voiceId,
        modelId: tts.modelId,
        outputFormat: tts.outputFormat,
        languageCode: tts.languageCode,
        audioEncoding: tts.audioEncoding,
        speedScale: tts.speedScale,
      });
    } catch (err) {
      console.error("[tts] failed", err);
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "tts_failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (req.method === "POST" && pathname === "/youtube-videos") {
    try {
      const body = await readJsonBody(req);
      const videoIds = normalizeYouTubeVideoIds(body?.videoIds);
      if (videoIds.length === 0) {
        return json(res, 400, {
          error: "video_ids_required",
          message: "videoIds must include at least one YouTube video ID",
        });
      }
      const results = await fetchYouTubeVideosMetadata(videoIds);
      return json(res, 200, {
        results,
      });
    } catch (err) {
      console.error("[youtube-videos] failed", err);
      if (isApiError(err)) {
        return json(res, err.apiStatus, err.apiPayload);
      }
      return json(res, 500, {
        error: "youtube_videos_failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return notFound(res);
};
const authenticatedRunnerRequest = runnerLoginHttp.wrap(handleRunnerRequest, { tunnel: true });
const server = http.createServer(authenticatedRunnerRequest);

const runnerWsEnvelopeClients = new WeakSet();
const runnerWsActiveClients = new Set();
const runnerWsOrchestratorEtags = new WeakMap();
function sendOrchestratorList(ws, message) {
  const list = message.payload;
  const payload = runnerWsOrchestratorEtags.has(ws)
    ? conditionalOrchestratorList(list, runnerWsOrchestratorEtags.get(ws)) : list;
  if (sendRunnerWsEnvelope(ws, { ...message, payload }) && runnerWsOrchestratorEtags.has(ws)) {
    runnerWsOrchestratorEtags.set(ws, list.etag);
  }
}
async function broadcastVoiceUnreadState() {
  try {
    const payload = await voiceContextService.list();
    for (const client of runnerWsActiveClients) {
      sendOrchestratorList(client, { channel: "agent", op: "voice.unread.changed", payload });
    }
  } catch (error) {
    console.warn(`[voice] unread broadcast failed: ${errorMessage(error)}`);
  }
}
const runnerWsClientInstanceIds = new WeakMap();
const runnerWsServer = new WebSocketServer({
  noServer: true,
  perMessageDeflate: {
    serverNoContextTakeover: true,
    clientNoContextTakeover: true,
    threshold: 1024,
  },
});
const wsServer = new WebSocketServer({ noServer: true });
const streamSttWsServer = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
const macosSttLog = {
  info(event, payload) {
    console.info(event, payload);
    return appendClientAppLogs({
      source: "runner_stt", sessionId: payload.streamId, device: "runner_macos",
      events: [{ at: new Date().toISOString(), event: event.replace("[stream-stt] ", ""), payload }],
    });
  },
};
const handleStreamingStt = createStreamingSttHandler({
  sttSettings,
  googleCloudService,
  usageLedger: googleCloudUsageLedger,
  macosHandler: createMacosStreamingSttHandler({ log: macosSttLog }),
});

streamSttWsServer.on("connection", (ws, req) => {
  trackRunnerWebSocket(req, ws, {
    connectionId: `stream_stt_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
    route: "stream-stt",
    endpoint: "/stream-stt",
  });
  handleStreamingStt(ws, req);
});

runnerWsServer.on("connection", (ws, req) => {
  const reqUrl = req ? parseRequestUrl(req) : { pathname: RUNNER_WS_PATH };
  const remote = String(req?.socket?.remoteAddress || "unknown");
  const publicBaseUrl = resolvePublicBaseUrl(req, reqUrl);
  const connectionId = `runner_ws_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const protocolList = req?.headers?.["sec-websocket-protocol"];
  const protocols = Array.isArray(protocolList)
    ? protocolList
    : (protocolList ? String(protocolList).split(",").map((item) => item.trim()).filter(Boolean) : []);
  const llmRelaysByKey = new Map();
  const attachedTtsJobIds = new Set();
  const voiceRequests = createVoiceRequestBridge({
    send: ({ requestId, operationId, method, params, threadId, turnId, orchestratorId, orchestratorName, startedAtMs }) => sendRunnerWsEnvelope(ws, {
      channel: "agent", op: method === "item/tool/call" ? "voice.calendar.request"
        : method === "item/tool/requestUserInput" ? "voice.userInput.request" : "voice.approval.request",
      operationId, streamId: operationId,
      payload: { requestId, method, params, threadId, turnId, orchestratorId, orchestratorName, startedAtMs },
    }),
    onResolved: ({ requestId, operationId, orchestratorId, method }) => sendRunnerWsEnvelope(ws, {
      channel: "agent", op: method === "item/tool/call" ? "voice.calendar.resolved"
        : method === "item/tool/requestUserInput" ? "voice.userInput.resolved" : "voice.approval.resolved",
      operationId, payload: { requestId, orchestratorId },
    }),
  });
  runnerWsActiveClients.add(ws);
  runnerWsEnvelopeClients.add(ws);
  codexWsRelayClientMode.set(ws, "runner-ws-envelope");
  trackRunnerWebSocket(req, ws, {
    connectionId,
    route: "runner-ws",
    endpoint: reqUrl.pathname,
    perMessageDeflate: String(ws.extensions || "").split(",").includes("permessage-deflate"),
  });
  const agentConnection = agentRuntime.createWsConnection({
    ws,
    sendEnvelope: sendRunnerWsEnvelope,
    displayCaller: String(req?.headers?.["x-bitty-display-caller"] || "").trim(),
    appControl: appControlService,
  });

  const consultationSpeechSubscriptions = new Map();
  consultationSpeechSubscribers.set(ws, consultationSpeechSubscriptions);
  let consultationSpeechClosed = false;
  ws.once("close", () => {
    consultationSpeechClosed = true;
    consultationSubscriptions.delete(ws);
    consultationSpeechSubscribers.delete(ws);
    for (const [roomId, subscriptionId] of consultationSpeechSubscriptions) {
      void consultationService.unsubscribeSpeech(roomId, subscriptionId).catch(() => {});
    }
    consultationSpeechSubscriptions.clear();
  });
  function sendVoiceError(message, error) {
    sendRunnerWsEnvelope(ws, {
      channel: "agent", op: "error", requestId: message.requestId || "",
      operationId: message.operationId || "", streamId: message.streamId || "",
      payload: { code: error?.code || "turn_failed", backendId: "codex", retryable: false,
        message: String(error?.message || "Voice operation failed") },
    });
  }

  function handleVoiceMessage(message) {
    if (message.channel !== "agent") return false;
    if (message.op === "voice.userInput.respond" || message.op === "voice.calendar.respond") {
      const requestId = String(message.payload?.requestId || "");
      const accepted = voiceRequests.respond(message.operationId, requestId, message.payload?.result)
        || scheduledVoiceApprovals.respond(message.operationId, requestId, message.payload?.result);
      sendRunnerWsEnvelope(ws, {
        channel: "agent", op: `${message.op}.result`, requestId: message.requestId || "",
        operationId: message.operationId, payload: { requestId, accepted },
      });
      return true;
    }
    if (message.op === "voice.approval.decision") {
      const requestId = String(message.payload?.requestId || "");
      const decision = String(message.payload?.decision || "");
      if (!voiceRequests.decide(message.operationId, requestId, decision)
        && !scheduledVoiceApprovals.decide(message.operationId, requestId, decision)) {
        sendVoiceError(message, { code: "turn_rejected", message: "Invalid voice approval decision" });
        return true;
      }
      sendRunnerWsEnvelope(ws, {
        channel: "agent", op: "voice.approval.decision.result", requestId: message.requestId || "",
        operationId: message.operationId, payload: { requestId },
      });
      return true;
    }
    if (message.op.startsWith("voice.consultations.")) {
      const payload = message.payload || {};
      const methods = {
        "voice.consultations.speech.subscribe": async () => {
          if (!payload.tts || parseOptionalSpeedScale(payload.tts.speedScale) === undefined) throw new Error("Voice TTS speedScale is required");
          const result = await consultationService.subscribeSpeech(payload.roomId, payload.subscriptionId,
            (operationId, voice) => createVoiceTurnSpeech(operationId, payload.tts, voice, publicBaseUrl));
          if (consultationSpeechClosed) {
            await consultationService.unsubscribeSpeech(payload.roomId, payload.subscriptionId);
          } else consultationSpeechSubscriptions.set(payload.roomId, payload.subscriptionId);
          return result;
        },
        "voice.consultations.speech.cancel": () => consultationService.cancelSpeech(payload.roomId, payload.subscriptionId),
        "voice.consultations.speech.unsubscribe": async () => {
          const result = await consultationService.unsubscribeSpeech(payload.roomId, payload.subscriptionId);
          if (consultationSpeechSubscriptions.get(payload.roomId) === payload.subscriptionId) consultationSpeechSubscriptions.delete(payload.roomId);
          return result;
        },
        "voice.consultations.list": async () => {
          const modern = payload.updates === "delta" && typeof payload.subscriptionId === "string" && payload.subscriptionId.length > 0 && payload.subscriptionId.length <= 200;
          const subscription = modern
            ? { id: payload.subscriptionId, roomId: String(payload.roomId || ""), initializing: Boolean(payload.roomId) }
            : { legacy: true };
          if (!consultationSpeechClosed) consultationSubscriptions.set(ws, subscription);
          const result = await consultationService.list({ summaries: modern });
          return modern ? { ...result, updates: "delta", subscriptionId: subscription.id } : result;
        },
        "voice.consultations.get": () => {
          if (payload.subscriptionId) {
            const subscription = consultationSubscriptions.get(ws);
            if (!subscription || subscription.id !== payload.subscriptionId) throw new Error("Consultation subscription expired");
            subscription.roomId = String(payload.roomId || ""); subscription.initializing = Boolean(subscription.roomId);
            subscription.requestId = message.requestId; subscription.room = null; subscription.progress = null;
            if (!subscription.roomId) return { room: null };
          }
          return consultationService.get(payload.roomId);
        },
        "voice.consultations.unsubscribe": () => {
          const removed = typeof payload.subscriptionId === "string" && consultationSubscriptions.get(ws)?.id === payload.subscriptionId;
          if (removed) consultationSubscriptions.delete(ws);
          return { removed };
        },
        "voice.consultations.create": () => consultationService.create(payload),
        "voice.consultations.resume": () => consultationService.resume(payload.roomId),
        "voice.consultations.stop": () => consultationService.stop(payload.roomId),
        "voice.consultations.supplement": () => consultationService.supplement(payload.roomId, payload),
        "voice.consultations.configure": () => consultationService.configure(payload.roomId, payload),
        "voice.consultations.reset": () => consultationService.confirmReset(payload.roomId, payload.decision),
      };
      const work = methods[message.op];
      if (!work) { sendVoiceError(message, { code: "turn_rejected", message: "Unknown consultation operation" }); return true; }
      void Promise.resolve().then(work).then((result) => {
        const subscription = consultationSubscriptions.get(ws);
        const initializing = message.op === "voice.consultations.get" && payload.subscriptionId
          && subscription?.id === payload.subscriptionId && subscription.requestId === message.requestId;
        if (initializing && result?.id === subscription.roomId) {
          if (subscription.room && subscription.room.revision >= result.revision) result = subscription.room;
          const progress = subscription.progress;
          if (progress && result.run?.id === progress.runId && result.generation === progress.generation
            && (result.run.progress?.seq || 0) < progress.seq) result = { ...result, run: { ...result.run, progress } };
        }
        sendRunnerWsEnvelope(ws, { channel: "agent", op: `${message.op}.result`, requestId: message.requestId || "", payload: result });
        if (initializing) { subscription.initializing = false; subscription.room = null; subscription.progress = null; }
      }).catch((error) => {
        const subscription = consultationSubscriptions.get(ws);
        if (message.op === "voice.consultations.get" && subscription?.id === payload.subscriptionId && subscription.requestId === message.requestId) {
          subscription.initializing = false; subscription.room = null; subscription.progress = null;
        }
        sendVoiceError(message, error);
      });
      return true;
    }
    const orchestratorId = message.payload?.orchestratorId || "main";
    if (["voice.orchestrators.list", "voice.orchestrators.select", "voice.orchestrators.create",
      "voice.orchestrators.update", "voice.orchestrators.delete", "voice.orchestrators.introduction.draft"].includes(message.op)) {
      if (message.op === "voice.orchestrators.list" && message.payload?.updates === "conditional") {
        runnerWsOrchestratorEtags.set(ws, typeof message.payload.ifNoneMatch === "string" ? message.payload.ifNoneMatch : "");
      }
      const operation = message.op === "voice.orchestrators.list" ? voiceContextService.list()
        : message.op === "voice.orchestrators.select" ? voiceContextService.select(orchestratorId)
          : message.op === "voice.orchestrators.create"
            ? voiceContextService.create(message.payload?.name, message.payload?.icon,
              message.payload?.model, message.payload?.effort, message.payload?.systemInstruction,
              message.payload?.topicModel, message.payload?.topicEffort,
              message.payload?.ttsProvider, message.payload?.voiceId,
              message.payload?.overviewModel, message.payload?.overviewEffort, message.payload?.publicIntroduction)
            : message.op === "voice.orchestrators.update"
              ? voiceContextService.update(orchestratorId, message.payload)
              : message.op === "voice.orchestrators.introduction.draft"
                ? voiceContextService.draftIntroduction(orchestratorId, message.payload)
                : voiceContextService.remove(orchestratorId);
      void operation.then((payload) => {
        if (message.op === "voice.orchestrators.list" && message.payload?.updates === "conditional") {
          sendOrchestratorList(ws, { channel: "agent", op: `${message.op}.result`, requestId: message.requestId || "", payload });
        } else sendRunnerWsEnvelope(ws, { channel: "agent", op: `${message.op}.result`, requestId: message.requestId || "", payload });
        if (["voice.orchestrators.select", "voice.orchestrators.create",
          "voice.orchestrators.update", "voice.orchestrators.delete"].includes(message.op)) {
          widgetRefreshNotifier.changed();
          void broadcastVoiceUnreadState();
        }
      }).catch((error) => sendVoiceError(message, error));
      return true;
    }
    if (message.op === "voice.open" || message.op === "voice.status" || message.op === "voice.history") {
      const operation = message.op === "voice.open"
        ? voiceContextService.open(orchestratorId, message.payload?.conversationKey)
        : message.op === "voice.history" ? voiceContextService.history(orchestratorId, message.payload?.conversationKey, message.payload?.ifNoneMatch)
          : voiceContextService.status(orchestratorId, message.payload?.logicalConversationId, message.payload?.clientOperationId, message.payload?.conversationKey);
      void operation.then((payload) => {
        const job = resolveRunnerWsTtsOperationJob(payload.clientOperationId);
        sendRunnerWsEnvelope(ws, {
          channel: "agent", op: `${message.op}.result`, requestId: message.requestId || "",
          payload: { ...payload, orchestratorId, ...(job ? { jobId: job.jobId } : {}) },
        });
      }).catch((error) => sendVoiceError(message, error));
      return true;
    }
    if (message.op === "voice.task-checklist.complete.respond") {
      void voiceContextService.respondToChecklistCompletion(orchestratorId,
        message.payload?.sourceHash, message.payload?.version, message.payload?.decision, message.payload?.conversationKey).then((payload) => {
        sendRunnerWsEnvelope(ws, { channel: "agent", op: "voice.task-checklist.complete.respond.result",
          requestId: message.requestId || "", payload: { ...payload, orchestratorId } });
      }).catch((error) => sendVoiceError(message, error));
      return true;
    }
    if (message.op === "voice.read") {
      void voiceContextService.markRead(orchestratorId, message.payload?.logicalConversationId,
        message.payload?.completedOrdinal).then(async (payload) => {
        sendRunnerWsEnvelope(ws, { channel: "agent", op: "voice.read.result",
          requestId: message.requestId || "", payload: { ...payload, orchestratorId } });
        if (payload.changed) await broadcastVoiceUnreadState();
      }).catch((error) => sendVoiceError(message, error));
      return true;
    }
    if (message.op === "voice.turn.interrupt") {
      void voiceContextService.interrupt(orchestratorId, message.payload?.logicalConversationId, message.payload?.clientOperationId, message.payload?.conversationKey)
        .then((payload) => {
          const job = resolveRunnerWsTtsOperationJob(payload.clientOperationId);
          if (job && job.status !== "completed" && job.status !== "failed" && job.status !== "cancelled") {
            llmJobCancel(job, "voice turn interrupted");
          }
          sendRunnerWsEnvelope(ws, {
            channel: "agent", op: "voice.turn.interrupt.result", requestId: message.requestId || "",
            operationId: payload.clientOperationId, payload: { ...payload, orchestratorId },
          });
        }).catch((error) => sendVoiceError(message, error));
      return true;
    }
    if (message.op === "voice.session-reset.respond") {
      void voiceContextService.respondToResetConfirmation(orchestratorId, {
        logicalConversationId: message.payload?.logicalConversationId,
        clientOperationId: message.payload?.clientOperationId,
        parentGeneration: message.payload?.parentGeneration,
        turnSeq: message.payload?.turnSeq,
        decision: message.payload?.decision,
      }, message.payload?.conversationKey).then((payload) => sendRunnerWsEnvelope(ws, {
        channel: "agent", op: "voice.session-reset.respond.result",
        requestId: message.requestId || "", operationId: message.operationId || "", payload,
      })).catch((error) => sendVoiceError(message, error));
      return true;
    }
    if (["voice.learning.status", "voice.learning.read", "voice.learning.configure", "voice.learning.usage", "voice.learning.price.configure", "voice.learning.decide", "voice.learning.change", "voice.learning.correct", "voice.learning.correction.cancel", "voice.learning.forget", "voice.learning.proposal", "voice.learning.delivery", "voice.learning.retry"].includes(message.op)) {
      const learningPayload = { ...message.payload };
      delete learningPayload.orchestratorId;
      const operation = message.op === "voice.learning.status" ? voiceContextService.learningStatus(orchestratorId)
        : message.op === "voice.learning.configure" ? voiceContextService.configureLearning(learningPayload, orchestratorId)
        : message.op === "voice.learning.usage" ? voiceContextService.learningUsage(learningPayload, orchestratorId)
        : message.op === "voice.learning.price.configure" ? voiceContextService.configureLearningPrice(message.payload?.snapshot ?? null, orchestratorId)
        : message.op === "voice.learning.delivery" ? voiceContextService.learningDelivery(message.payload || {})
        : voiceContextService.manageLearning(message.op.split(".").at(-1), learningPayload, orchestratorId);
      void operation.then((payload) => sendRunnerWsEnvelope(ws, { channel: "agent", op: `${message.op}.result`,
        requestId: message.requestId || "", payload: { ...payload, orchestratorId } })).catch((error) => sendVoiceError(message, error));
      return true;
    }
    if (["voice.settings", "voice.settings.update", "voice.memory.clear", "voice.messages.clear"].includes(message.op)) {
      let operation;
      if (message.op === "voice.settings") operation = voiceContextService.getSettings(orchestratorId);
      else if (message.op === "voice.settings.update") {
        operation = voiceContextService.configure(orchestratorId, message.payload?.model,
          message.payload?.effort, message.payload?.systemInstruction,
          message.payload?.topicModel, message.payload?.topicEffort,
          message.payload?.overviewModel, message.payload?.overviewEffort);
      } else if (message.op === "voice.memory.clear") operation = voiceContextService.clearMemory(orchestratorId);
      else operation = voiceContextService.clearMessages(orchestratorId);
      void operation.then((payload) => {
        sendRunnerWsEnvelope(ws, { channel: "agent", op: `${message.op}.result`,
          requestId: message.requestId || "", payload: { ...payload, orchestratorId } });
        if (message.op === "voice.messages.clear") void broadcastVoiceUnreadState();
      }).catch((error) => sendVoiceError(message, error));
      return true;
    }
    if (message.op !== "turn.start" || !Object.hasOwn(message.payload || {}, "logicalConversationId")) return false;
    const operationId = message.operationId;
    const { tts: voiceTts, appControlOrigin, ...voicePayload } = message.payload || {};
    const onApproval = async (request, signal) => {
      const orchestratorId = voicePayload.orchestratorId || "main";
      const { orchestrators } = await voiceContextService.list();
      return voiceRequests.request(operationId, request, orchestratorId,
        orchestrators.find((item) => item.id === orchestratorId)?.name || "", signal);
    };
    const voiceMessage = { ...message, payload: { ...voicePayload, orchestratorId: voicePayload.orchestratorId || "main" } };
    let voiceSpeech = null;
    const hooks = {
      acceptAppControl: () => appControlService.acceptTurn(ws, appControlOrigin, {
        target: { kind: "orchestrator", orchestratorId: voicePayload.orchestratorId || "main" },
        callerOperationId: operationId, subjectId: agentOwnerSubjectId,
      }),
      onUserInput: (request, signal) => voiceRequests.request(operationId, request,
        voicePayload.orchestratorId || "main", "", signal),
      onCalendarToolCall: (request, signal) => voiceRequests.request(operationId, {
        ...request, threadId: request.params.threadId, turnId: request.params.turnId,
      }, voicePayload.orchestratorId || "main", "", signal),
      onAccepted: (orchestratorTts) => {
        if (voiceTts !== undefined) voiceSpeech = createVoiceTurnSpeech(operationId, voiceTts, orchestratorTts, publicBaseUrl);
      },
      onStarted: (result) => sendRunnerWsEnvelope(ws, {
        channel: "agent", op: "voice.turn.started", operationId, streamId: operationId,
        payload: { ...result, orchestratorId: voicePayload.orchestratorId || "main" },
      }),
      onText: (delta) => {
        sendRunnerWsEnvelope(ws, {
          channel: "agent", op: "voice.turn.delta",
          operationId, streamId: operationId,
          payload: {
            logicalConversationId: voicePayload.logicalConversationId,
            orchestratorId: voicePayload.orchestratorId || "main",
            clientOperationId: operationId,
            delta,
          },
        });
        voiceSpeech?.append(delta);
      },
      onTextError: (error) => voiceSpeech?.fail(error),
      onCompleted: (text) => voiceSpeech?.complete(text),
      onFailed: (error) => voiceSpeech?.fail(error),
    };
    void voiceContextService.start(voiceMessage, (result) => {
      const job = voiceSpeech?.job || resolveRunnerWsTtsOperationJob(operationId);
      sendRunnerWsEnvelope(ws, {
        channel: "agent", op: result.status === "completed" ? "voice.turn.completed" : "voice.turn.failed",
        operationId: result.clientOperationId, streamId: result.clientOperationId,
        payload: { ...result, ...(job ? { jobId: job.jobId } : {}) },
      });
    }, onApproval, hooks).then((payload) => {
      const job = voiceSpeech?.job || resolveRunnerWsTtsOperationJob(operationId);
      sendRunnerWsEnvelope(ws, {
        channel: "agent", op: "turn.accepted", requestId: message.requestId || "",
        operationId: payload.clientOperationId, streamId: payload.clientOperationId,
        payload: { ...payload, orchestratorId: voicePayload.orchestratorId || "main",
          runId: payload.clientOperationId, ...(job ? { jobId: job.jobId } : {}) },
      });
    }).catch((error) => sendVoiceError(message, error));
    return true;
  }

  function attachedRunnerWsLlmRelays() {
    const relays = [];
    const seen = new Set();
    for (const [key, relay] of Array.from(llmRelaysByKey.entries())) {
      if (!relay || relay.closed) {
        llmRelaysByKey.delete(key);
        continue;
      }
      if (seen.has(relay.relayId)) continue;
      seen.add(relay.relayId);
      relays.push(relay);
    }
    return relays;
  }

  function attachRunnerWsToRelay(relay, options = {}) {
    if (!relay || relay.closed) return 0;
    const keys = Array.isArray(options.keys) && options.keys.length > 0
      ? options.keys
      : [String(options.key || "connection:fallback").trim()].filter(Boolean);
    for (const key of keys) {
      llmRelaysByKey.set(key, relay);
    }
    if (relay.clients.has(ws) && !options.replayIfAlreadyAttached) return 0;
    return attachClientToCodexRelay(relay, ws, {
      replayAfterSeq: options.replayAfterSeq || 0,
      envelopeMode: true,
      controlMetadata: options.controlMetadata,
    });
  }

  // Raw initialize/initialized texts of operations that started on the shared
  // threadless relay, kept so a later turn-owning RPC of the same operation can
  // replay the handshake on its dedicated relay's fresh upstream.
  const runnerWsThreadlessHandshakes = new Map();

  function rememberRunnerWsThreadlessHandshake(operationIdRaw, method, text) {
    const operationId = String(operationIdRaw || "").trim();
    if (!operationId || !text) return;
    const entry = runnerWsThreadlessHandshakes.get(operationId) || {};
    if (method === "initialize") entry.initializeText = text;
    if (method === "initialized") entry.initializedText = text;
    runnerWsThreadlessHandshakes.delete(operationId);
    runnerWsThreadlessHandshakes.set(operationId, entry);
    while (runnerWsThreadlessHandshakes.size > RUNNER_WS_THREADLESS_HANDSHAKE_MAX) {
      runnerWsThreadlessHandshakes.delete(runnerWsThreadlessHandshakes.keys().next().value);
    }
  }

  function replayRunnerWsThreadlessHandshake(relay, operationId, sessionId) {
    const handshake = operationId ? runnerWsThreadlessHandshakes.get(operationId) : null;
    if (!handshake?.initializeText) return false;
    // Keep the entry (LRU refresh only) so the same operation can replay again if
    // this relay's upstream dies right away and the RPC is retried.
    runnerWsThreadlessHandshakes.delete(operationId);
    runnerWsThreadlessHandshakes.set(operationId, handshake);
    for (const text of [handshake.initializeText, handshake.initializedText]) {
      if (!text) continue;
      forwardCodexRelayClientData(relay, text, false, {
        remote,
        endpoint: RUNNER_WS_PATH,
        clientWs: ws,
        operationId,
        sessionId,
      });
    }
    void appendCodexWsProxyDebug("runner_ws_llm_threadless_handshake_replayed", {
      relayId: relay.relayId,
      remote,
      endpoint: RUNNER_WS_PATH,
      operationId,
    });
    return true;
  }

  function ensureRunnerWsLlmRelay(message, meta) {
    const keys = runnerWsLlmRelayKeyCandidates(message, meta);
    const operationId = String(message?.operationId || "").trim();
    const sessionId = String(message?.sessionId || "").trim();
    const hasIdentity = Boolean(operationId || sessionId);
    if (hasIdentity && (!operationId || !sessionId)) {
      return { relay: null, error: "runner_ws_llm_identity_required" };
    }
    const threadId = pickFirstNonEmptyString(message?.threadId, meta?.threadId);
    const useSharedThreadlessRelay = hasIdentity && !threadId && !isCodexTurnOwningMethod(meta?.method);
    // The shared relay is mapped only under the shared key (never under
    // operation/session keys), so a turn-owning RPC of an operation that began
    // there falls through to the dedicated-relay paths below.
    const lookupKeys = useSharedThreadlessRelay
      ? [...keys, RUNNER_WS_LLM_SHARED_THREADLESS_KEY]
      : keys;
    const claimRelay = (relay) => {
      if (!hasIdentity || relay.runnerWsSharedThreadless) return { relay, error: "" };
      const claimed = runnerWsLlmRelayIdentities.claim(relay, { operationId, sessionId });
      return claimed.ok ? { relay, error: "" } : { relay: null, error: claimed.reason };
    };
    for (const key of lookupKeys) {
      const existing = llmRelaysByKey.get(key);
      if (existing && !existing.closed) {
        // A shared relay with a dead upstream would silently swallow RPCs until its
        // cleanup timer fires; retire it now so the next RPC gets a fresh one.
        // (Per-op relays never reused a dead upstream, so this window is new here.)
        const upstreamReadyState = Number(existing.upstreamWs?.readyState);
        if (
          existing.runnerWsSharedThreadless &&
          (upstreamReadyState === WebSocket.CLOSING || upstreamReadyState === WebSocket.CLOSED)
        ) {
          cleanupCodexRelay(existing, "shared_threadless_upstream_lost");
          llmRelaysByKey.delete(key);
          continue;
        }
        const claimed = claimRelay(existing);
        if (!claimed.relay) return claimed;
        const aliases = existing.runnerWsSharedThreadless
          ? [RUNNER_WS_LLM_SHARED_THREADLESS_KEY]
          : keys;
        for (const alias of aliases) {
          llmRelaysByKey.set(alias, existing);
        }
        if (!existing.clients.has(ws)) {
          attachRunnerWsToRelay(existing, { keys: aliases, replayAfterSeq: 0 });
        }
        return claimed;
      }
      if (existing?.closed) {
        llmRelaysByKey.delete(key);
      }
    }
    const identityMatch = hasIdentity
      ? runnerWsLlmRelayIdentities.resolveExact({ operationId, sessionId })
      : { ok: false, relay: null };
    const identityRelay = identityMatch.relay;
    if (identityRelay) {
      const claimed = claimRelay(identityRelay);
      if (!claimed.relay) return claimed;
      attachRunnerWsToRelay(identityRelay, { keys, replayAfterSeq: 0 });
      return claimed;
    }
    const claimRelayByIdentity = hasIdentity
      ? runnerWsLlmRelayIdentities.findClaimRelay({ operationId, sessionId })
      : null;
    if (claimRelayByIdentity) {
      const claimed = claimRelay(claimRelayByIdentity);
      if (!claimed.relay) return claimed;
      attachRunnerWsToRelay(claimRelayByIdentity, { keys, replayAfterSeq: 0 });
      return claimed;
    }
    const threadRelay = pickBestRelayForThread(threadId);
    if (threadRelay && !threadRelay.closed) {
      const claimed = claimRelay(threadRelay);
      if (!claimed.relay) return claimed;
      attachRunnerWsToRelay(threadRelay, { keys, replayAfterSeq: 0 });
      return claimed;
    }
    if (hasIdentity && identityMatch.reason === "relay_identity_mismatch") {
      return { relay: null, error: "runner_ws_llm_identity_collision" };
    }
    let relay;
    try {
      relay = createCodexRelayWithUpstream({
        endpoint: RUNNER_WS_PATH,
        remote,
        upstreamUrl: CODEX_WS_PROXY_UPSTREAM_URL,
        protocols,
      });
    } catch (error) {
      if (error?.code === "codex_relay_capacity") {
        return { relay: null, error: "codex_relay_capacity" };
      }
      throw error;
    }
    if (useSharedThreadlessRelay) {
      relay.runnerWsSharedThreadless = true;
      void appendCodexWsProxyDebug("runner_ws_llm_shared_relay_created", {
        relayId: relay.relayId,
        remote,
        endpoint: RUNNER_WS_PATH,
        connectionId,
        method: String(meta?.method || ""),
      });
    }
    const claimed = claimRelay(relay);
    if (!claimed.relay) {
      cleanupCodexRelay(relay, "runner_ws_llm_identity_rejected");
      return claimed;
    }
    attachRunnerWsToRelay(relay, {
      keys: useSharedThreadlessRelay ? [RUNNER_WS_LLM_SHARED_THREADLESS_KEY] : keys,
      replayAfterSeq: 0,
    });
    if (!useSharedThreadlessRelay && hasIdentity) {
      const replayed = replayRunnerWsThreadlessHandshake(relay, operationId, sessionId);
      // A turn-owning threadless RPC always needs the handshake replay; a miss means
      // the stored handshake was evicted (RUNNER_WS_THREADLESS_HANDSHAKE_MAX overflow).
      if (!replayed && !threadId && isCodexTurnOwningMethod(meta?.method)) {
        void appendCodexWsProxyDebug("runner_ws_llm_threadless_handshake_replay_miss", {
          relayId: relay.relayId,
          remote,
          endpoint: RUNNER_WS_PATH,
          operationId,
          method: String(meta?.method || ""),
        });
      }
    }
    return claimed;
  }

  function detachRunnerWsFromAllRelays(reason) {
    const relays = attachedRunnerWsLlmRelays();
    llmRelaysByKey.clear();
    if (relays.length === 0) {
      codexWsRelayClientMode.delete(ws);
      return;
    }
    for (const relay of relays) {
      removeClientFromRelay(relay, ws);
      cleanupOrScheduleDetachedRelay(relay, reason);
    }
  }

  function attachRunnerWsTtsJob(job, sinceSeq = 0) {
    if (!job) return false;
    attachedTtsJobIds.add(job.jobId);
    llmJobAttachSubscriber(job, ws, { sinceSeq });
    return true;
  }

  function detachRunnerWsTtsJobs() {
    for (const jobId of Array.from(attachedTtsJobIds)) {
      const job = getLlmJobById(jobId);
      if (job) {
        llmJobDetachSubscriber(job, ws);
      }
    }
    attachedTtsJobIds.clear();
  }

  function normalizeRunnerWsLlmRpcPayload(payload) {
    if (typeof payload === "string") {
      const trimmed = payload.trim();
      if (!trimmed) return { ok: false, error: "payload must not be empty" };
      return { ok: true, text: trimmed };
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, error: "payload must be a JSON-RPC object" };
    }
    try {
      return { ok: true, text: JSON.stringify(payload) };
    } catch {
      return { ok: false, error: "payload must be JSON serializable" };
    }
  }

  sendRunnerWsEnvelope(ws, {
    channel: "control",
    op: "ready",
    sessionId: connectionId,
    payload: {
      endpoint: RUNNER_WS_PATH,
      connectionId,
      channels: Array.from(RUNNER_WS_CHANNELS),
      supportedControlEvents: ["session_children_changed"],
      restartFailure: req?.[RUNNER_AUTHENTICATION] ? runnerRestart.unreadFailure() : undefined,
    },
  });

  ws.on("message", (raw, isBinary) => {
    const parsed = parseRunnerWsEnvelope(raw, isBinary);
    if (!parsed.ok) {
      sendRunnerWsEnvelope(
        ws,
        runnerWsErrorEnvelope("invalid_envelope", parsed.error, { endpoint: RUNNER_WS_PATH })
      );
      return;
    }

    const message = parsed.message;
    if (message.channel === "control" && message.op === "restart_failure_ack" && req?.[RUNNER_AUTHENTICATION]) {
      runnerRestart.acknowledgeFailure(message.payload?.id);
      return;
    }
    if (appControlService.handleMessage(ws, message, req[RUNNER_AUTHENTICATION])) {
      if (message.op === "app.control.register") browserControlService.disconnect(ws);
      else if (message.op === "app.control.update") browserControlService.refreshConnection(ws);
      return;
    }
    if (browserControlService.handleMessage(ws, message, req[RUNNER_AUTHENTICATION])) return;
    if (message.channel === "control" && message.op === "orchestrator_activity_snapshot") {
      sendRunnerWsEnvelope(ws, { channel: "control", op: "orchestrator_activity_snapshot",
        requestId: message.requestId || "", payload: orchestratorActivity.snapshot() });
      return;
    }
    if (handleVoiceMessage(message) || agentConnection.handleMessage(message)) return;

    if (message.channel === "control" && message.op === "ping") {
      const pingPayload = message.payload && typeof message.payload === "object" && !Array.isArray(message.payload)
        ? message.payload
        : {};
      const clientInstanceId = normalizeRunnerWsClientInstanceId(pingPayload.clientInstanceId || message.sessionId);
      if (clientInstanceId) {
        runnerWsClientInstanceIds.set(ws, clientInstanceId);
      }
      const scopedRunnerWsConnectionCount = countRunnerWsConnectionsForClient(
        runnerWsActiveClients,
        runnerWsClientInstanceIds,
        clientInstanceId
      );
      const activeRelays = Array.from(codexWsRelaysById.values())
        .filter((relay) => relay && !relay.closed);
      const attachedRelays = attachedRunnerWsLlmRelays()
        .sort((a, b) => Number(b.updatedAtMs || 0) - Number(a.updatedAtMs || 0));
      const statusRelay = attachedRelays[0]
        || activeRelays
          .slice()
          .sort((a, b) => Number(b.updatedAtMs || 0) - Number(a.updatedAtMs || 0))[0]
        || null;
      const lastRelayEvent = statusRelay?.eventLog?.length
        ? statusRelay.eventLog[statusRelay.eventLog.length - 1]
        : null;
      const upstreamReadyState = Number(statusRelay?.upstreamWs?.readyState);
      const codexQueuedCount = Array.from(codexQueuedTurnsById.values())
        .filter((turn) => turn && (turn.status === "queued" || turn.status === "waiting_compact")).length;
      const codexRunningQueuedTurnCount = Array.from(codexQueuedTurnsById.values())
        .filter((turn) => turn && turn.status === "running").length;
      const codexCompactRunningCount = Array.from(codexCompactByThreadId.values())
        .filter((compact) => compact && compact.status === "running").length;
      sendRunnerWsEnvelope(ws, {
        channel: "control",
        op: "pong",
        requestId: message.requestId,
        operationId: message.operationId,
        sessionId: message.sessionId || connectionId,
        payload: {
          endpoint: RUNNER_WS_PATH,
          clientInstanceId: clientInstanceId || undefined,
          connectionId,
          at: new Date().toISOString(),
          status: {
            runnerWsConnectionCount: scopedRunnerWsConnectionCount,
            activeRelayCount: activeRelays.length,
            relayClientCount: statusRelay?.clients?.size || 0,
            upstreamOpen: statusRelay ? Boolean(statusRelay.upstreamOpen) : undefined,
            upstreamReadyState: Number.isFinite(upstreamReadyState) ? upstreamReadyState : undefined,
            upstreamQueueCount: Array.isArray(statusRelay?.pendingToUpstream)
              ? statusRelay.pendingToUpstream.length
              : 0,
            lastSeq: Number(statusRelay?.lastSeq || 0),
            pendingRpcCount: statusRelay?.requestIdByRpcId instanceof Map
              ? statusRelay.requestIdByRpcId.size
              : 0,
            pendingApprovalCount: statusRelay?.pendingApprovalRequestIds instanceof Set
              ? statusRelay.pendingApprovalRequestIds.size
              : 0,
            codexQueuedTurnCount: codexQueuedCount,
            codexRunningQueuedTurnCount,
            codexCompactRunningCount,
            turnState: String(statusRelay?.turnStatus || (
              statusRelay?.turnCompleted ? "completed" : (statusRelay?.turnStarted ? "running" : "")
            )),
            lastEventAtMs: Number(lastRelayEvent?.atMs || 0),
          },
        },
      });
      return;
    }
    if (message.channel === "relay" && (message.op === "attach" || message.op === "resume")) {
      const threadId = String(message.threadId || "").trim();
      const operationId = String(message.operationId || "").trim();
      const sessionId = String(message.sessionId || "").trim();
      const requestId = String(message.requestId || "").trim();
      const replayAfterSeq = Number.isFinite(Number(message.seq || 0))
        ? Math.max(0, Math.floor(Number(message.seq || 0)))
        : 0;
      const usesIdentity = Boolean(operationId || sessionId);
      const identityMatch = usesIdentity ? runnerWsLlmRelayIdentities.authorizeResume(
        { operationId, sessionId }, { threadId, replayAfterSeq }
      ) : null;
      const relay = usesIdentity ? identityMatch.relay : pickBestRelayForThread(threadId);
      const missReason = identityMatch?.ok ? "" : (identityMatch?.reason || "relay_identity_not_found");
      if ((!usesIdentity && !threadId) || !relay || relay.closed || (usesIdentity && missReason)) {
        sendCodexRelayControl(null, ws, {
          type: "runner_relay_resume_miss",
          threadId,
          resumeFromSeq: replayAfterSeq,
          requestId,
          operationId,
          sessionId,
          reason: usesIdentity ? missReason : "relay_identity_not_found",
        });
        return;
      }
      attachRunnerWsToRelay(relay, {
        keys: runnerWsLlmRelayKeyCandidates({ threadId, operationId, sessionId }),
        replayAfterSeq,
        replayIfAlreadyAttached: true,
        controlMetadata: {
          requestId,
          operationId,
          sessionId,
          match: usesIdentity ? "identity" : "thread",
        },
      });
      return;
    }
    if (message.channel === "llm" && message.op === "rpc") {
      const normalized = normalizeRunnerWsLlmRpcPayload(message.payload);
      if (!normalized.ok) {
        sendRunnerWsEnvelope(
          ws,
          runnerWsErrorEnvelope("invalid_llm_rpc_payload", normalized.error, {
            requestId: message.requestId || "",
            operationId: message.operationId || "",
            sessionId: message.sessionId || "",
            threadId: message.threadId || "",
          })
        );
        return;
      }
      const requestId = String(message.requestId || "").trim();
      const meta = parseCodexRpcMeta(normalized.text, false);
      const ensured = ensureRunnerWsLlmRelay(message, meta);
      const relay = ensured.relay;
      if (relay?.runnerWsSharedThreadless && (meta?.method === "initialize" || meta?.method === "initialized")) {
        rememberRunnerWsThreadlessHandshake(message.operationId, meta.method, normalized.text);
      }
      if (!relay) {
        sendRunnerWsEnvelope(ws, runnerWsErrorEnvelope(
          ensured.error || "runner_ws_llm_identity_collision",
          "LLM relay identity was rejected",
          {
            requestId: message.requestId || "",
            operationId: message.operationId || "",
            sessionId: message.sessionId || "",
            threadId: message.threadId || "",
          }
        ));
        return;
      }
      if (requestId) {
        sendRunnerWsLlmRpcAck(relay, ws, {
          op: "llm_rpc_received",
          requestId,
          operationId: message.operationId || "",
          method: meta?.method || "",
          id: meta?.id ?? null,
          threadId: message.threadId || meta?.threadId || relay.threadId || "",
          state: "received",
        });
      }
      void appendCodexWsProxyDebug("runner_ws_llm_rpc_received", {
        remote,
        endpoint: RUNNER_WS_PATH,
        relayId: relay.relayId,
        requestId,
        method: meta?.method || "",
        id: meta?.id ?? null,
        threadId: message.threadId || meta?.threadId || relay.threadId || "",
      });
      if (message.threadId) {
        bindCodexRelayThreadMapping(relay, message.threadId, { allowSwitch: true });
        cleanupNoClientRelaysForThread(message.threadId, relay, "runner_ws_llm_rebind");
      }
      const forwarded = forwardCodexRelayClientData(relay, normalized.text, false, {
        remote,
        endpoint: RUNNER_WS_PATH,
        clientWs: ws,
        requestId,
        operationId: message.operationId || "",
        sessionId: message.sessionId || "",
        threadId: message.threadId || "",
      });
      const acknowledgeForward = (didForward) => {
        if (requestId && didForward !== false) {
          sendRunnerWsLlmRpcAck(relay, ws, {
            op: "llm_rpc_forwarded",
            requestId,
            operationId: message.operationId || "",
            method: meta?.method || "",
            id: meta?.id ?? null,
            threadId: message.threadId || meta?.threadId || relay.threadId || "",
            state: "forwarded",
          });
        }
      };
      if (forwarded && typeof forwarded.then === "function") {
        void forwarded.then(acknowledgeForward).catch((error) => {
          sendRunnerWsEnvelope(ws, runnerWsErrorEnvelope(
            "runner_ws_llm_forward_failed",
            errorMessage(error),
            { requestId, operationId: message.operationId || "", threadId: message.threadId || "" },
          ));
        });
      } else {
        acknowledgeForward(forwarded);
      }
      return;
    }

    if (message.channel === "tts" && message.op === "attach") {
      const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
      const operationId = pickFirstNonEmptyString(message.operationId, payload?.operationId);
      let jobId = String(message.streamId || payload?.jobId || "").trim();
      const sinceSeqRaw = Number.isFinite(Number(message.seq))
        ? Number(message.seq)
        : Number(payload?.sinceSeq || 0);
      const sinceSeq = Number.isFinite(sinceSeqRaw) ? Math.max(0, Math.floor(sinceSeqRaw)) : 0;
      let job = getLlmJobById(jobId);
      if (!job && !jobId && operationId) {
        job = resolveRunnerWsTtsOperationJob(operationId);
        jobId = String(job?.jobId || "").trim();
      }
      if (!job) {
        sendRunnerWsEnvelope(ws, {
          channel: "tts",
          op: "error",
          streamId: jobId,
          operationId: operationId || undefined,
          payload: {
            type: "error",
            error: "job_not_found",
            message: `job not found: ${jobId || operationId}`,
          },
        });
        return;
      }
      if (operationId) {
        rememberRunnerWsTtsOperationJob(operationId, job);
      }
      attachRunnerWsTtsJob(job, sinceSeq);
      sendRunnerWsEnvelope(ws, {
        channel: "tts",
        op: "attached",
        operationId: operationId || undefined,
        streamId: job.jobId,
        seq: sinceSeq,
        payload: {
          type: "attached",
          jobId: job.jobId,
          status: job.status,
          sinceSeq,
        },
      });
      return;
    }

    if (message.channel === "tts" && message.op === "detach") {
      const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
      const operationId = pickFirstNonEmptyString(message.operationId, payload?.operationId);
      let jobId = String(message.streamId || payload?.jobId || "").trim();
      let job = getLlmJobById(jobId);
      if (!job && operationId) {
        job = resolveRunnerWsTtsOperationJob(operationId);
        jobId = String(job?.jobId || "").trim();
      }
      if (job) {
        llmJobDetachSubscriber(job, ws);
        attachedTtsJobIds.delete(job.jobId);
      }
      sendRunnerWsEnvelope(ws, {
        channel: "tts",
        op: "detached",
        requestId: message.requestId || "",
        operationId: operationId || undefined,
        streamId: jobId,
        payload: {
          type: "detached",
          jobId,
        },
      });
      return;
    }

    if (message.channel === "tts" && message.op === "tool_approval_decision") {
      const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
      const requestId = String(payload?.requestId || message.requestId || "").trim();
      if (!requestId) return;
      const targetJobId = resolveRunnerWsTtsApprovalTargetJobId(message, payload, attachedTtsJobIds);
      if (!targetJobId) return;
      const job = getLlmJobById(targetJobId);
      if (!job) return;
      const pending = job.pendingApprovals.get(requestId) || null;
      const approved = Boolean(payload?.approved);
      const note = String(payload?.note || "").trim();
      const settled = settleJobPendingApproval(job, requestId, { approved, note }, false);
      if (approved && settled && pending?.approvalKey && pending?.sessionId) {
        rememberToolApprovalInSession(pending.sessionId, pending.approvalKey);
      }
      return;
    }

    if (message.channel === "tts" && message.op === "start") {
      const payload = message.payload && typeof message.payload === "object" ? message.payload : null;
      const operationId = pickFirstNonEmptyString(message.operationId, payload?.operationId);
      if (!payload) {
        sendRunnerWsEnvelope(
          ws,
          runnerWsErrorEnvelope("invalid_tts_start_payload", "payload must be a stream-tts start object", {
            requestId: message.requestId || "",
            operationId,
            sessionId: message.sessionId || "",
            streamId: message.streamId || "",
          })
        );
        return;
      }
      if (!operationId) {
        sendRunnerWsEnvelope(
          ws,
          runnerWsErrorEnvelope("runner_ws_tts_operation_id_required", "operationId is required for tts:start", {
            requestId: message.requestId || "",
            sessionId: message.sessionId || "",
            streamId: message.streamId || "",
          })
        );
        return;
      }
      try {
        let job = resolveRunnerWsTtsOperationJob(operationId);
        if (!job) {
          job = startLlmStreamJob(payload, {
            endpoint: RUNNER_WS_PATH,
            remoteAddress: remote,
            publicBaseUrl,
          });
          rememberRunnerWsTtsOperationJob(operationId, job);
        }
        sendRunnerWsEnvelope(ws, {
          channel: "tts",
          op: "job_started",
          requestId: message.requestId || "",
          operationId: operationId || undefined,
          streamId: job.jobId,
          sessionId: String(job.sessionId || ""),
          payload: {
            type: "job_started",
            jobId: job.jobId,
            status: job.status,
          },
        });
        attachRunnerWsTtsJob(job, Number(message.seq) || 0);
      } catch (err) {
        if (isApiError(err)) {
          sendRunnerWsEnvelope(ws, {
            channel: "tts",
            op: "error",
            requestId: message.requestId || "",
            operationId: operationId || undefined,
            sessionId: message.sessionId || "",
            streamId: message.streamId || "",
            payload: {
              type: "error",
              ...err.apiPayload,
            },
          });
          return;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        sendRunnerWsEnvelope(ws, {
          channel: "tts",
          op: "error",
          requestId: message.requestId || "",
          operationId: operationId || undefined,
          sessionId: message.sessionId || "",
          streamId: message.streamId || "",
          payload: {
            type: "error",
            error: "stream_tts_failed",
            message: rawMessage,
            detail: rawMessage,
          },
        });
      }
      return;
    }

    sendRunnerWsEnvelope(
      ws,
      runnerWsErrorEnvelope("channel_not_implemented", `${message.channel}:${message.op} is not implemented yet`, {
        channel: message.channel,
        op: message.op,
        requestId: message.requestId || "",
        operationId: message.operationId || "",
        sessionId: message.sessionId || "",
        threadId: message.threadId || "",
        streamId: message.streamId || "",
      })
    );
  });

  ws.on("error", (error) => {
    const message = error instanceof Error ? error.message : String(error || "runner_ws_error");
    detachRunnerWsFromAllRelays("runner_ws_error");
    agentConnection.detach();
    detachRunnerWsTtsJobs();
    runnerWsActiveClients.delete(ws);
    runnerWsClientInstanceIds.delete(ws);
    runnerWsEnvelopeClients.delete(ws);
    void appendCodexWsProxyDebug("runner_ws_error", {
      remote,
      endpoint: reqUrl.pathname,
      connectionId,
      message,
    });
  });

  ws.on("close", () => {
    voiceRequests.close();
    browserControlService.disconnect(ws);
    appControlService.disconnect(ws);
    agentConnection.detach();
    detachRunnerWsTtsJobs();
    runnerWsActiveClients.delete(ws);
    runnerWsClientInstanceIds.delete(ws);
    runnerWsEnvelopeClients.delete(ws);
    detachRunnerWsFromAllRelays("runner_ws_detached");
  });
});

wsServer.on("connection", (ws, req) => {
  sendWsJson(ws, { type: "ready" });
  const wsReqUrl = req ? parseRequestUrl(req) : { pathname: "/stream-tts" };
  const wsEndpoint = String(wsReqUrl?.pathname || "/stream-tts");
  const wsRemoteAddress = String(req?.socket?.remoteAddress || "");
  const wsPublicBaseUrl = resolvePublicBaseUrl(req, wsReqUrl);
  const connectionId = `stream_tts_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  trackRunnerWebSocket(req, ws, {
    connectionId,
    route: "stream-tts",
    endpoint: wsEndpoint,
  });

  let started = false;
  let attachedJobId = "";

  function resolveAttachedJob() {
    if (!attachedJobId) return null;
    return getLlmJobById(attachedJobId);
  }

  function attachJob(job, sinceSeq = 0) {
    if (!job) return false;
    const previous = resolveAttachedJob();
    if (previous && previous.jobId !== job.jobId) {
      llmJobDetachSubscriber(previous, ws);
    }
    attachedJobId = job.jobId;
    llmJobAttachSubscriber(job, ws, { sinceSeq });
    return true;
  }

  ws.on("close", () => {
    const attached = resolveAttachedJob();
    if (attached) {
      llmJobDetachSubscriber(attached, ws);
    }
  });

  ws.on("error", () => {
    const attached = resolveAttachedJob();
    if (attached) {
      llmJobDetachSubscriber(attached, ws);
    }
  });

  ws.on("message", (raw, isBinary) => {
    if (isBinary) return;
    let payload;
    try {
      payload = JSON.parse(String(raw || ""));
    } catch {
      sendWsJson(ws, {
        type: "error",
        error: "invalid_json",
        message: "first message must be valid JSON",
      });
      return;
    }

    const messageType = String(payload?.type || "");

    if (!started && messageType !== "start" && messageType !== "attach") {
      sendWsJson(ws, {
        type: "error",
        error: "invalid_message",
        message: "first message must be {\"type\":\"start\", ...} or {\"type\":\"attach\", ...}",
      });
      return;
    }

    if (messageType === "attach") {
      const jobId = String(payload?.jobId || "").trim();
      const sinceSeqRaw = Number(payload?.sinceSeq || 0);
      const sinceSeq = Number.isFinite(sinceSeqRaw) ? Math.max(0, Math.floor(sinceSeqRaw)) : 0;
      if (!jobId) {
        sendWsJson(ws, {
          type: "error",
          error: "job_id_required",
          message: "jobId is required",
        });
        return;
      }
      const job = getLlmJobById(jobId);
      if (!job) {
        sendWsJson(ws, {
          type: "error",
          error: "job_not_found",
          message: `job not found: ${jobId}`,
        });
        return;
      }
      started = true;
      attachJob(job, sinceSeq);
      sendWsJson(ws, {
        type: "attached",
        jobId: job.jobId,
        status: job.status,
        sinceSeq,
      });
      return;
    }

    if (messageType === "tool_approval_decision") {
      const requestId = String(payload?.requestId || "").trim();
      if (!requestId) return;
      const targetJobId = String(payload?.jobId || attachedJobId || "").trim();
      if (!targetJobId) return;
      const job = getLlmJobById(targetJobId);
      if (!job) return;
      const pending = job.pendingApprovals.get(requestId) || null;
      const approved = Boolean(payload?.approved);
      const note = String(payload?.note || "").trim();
      const settled = settleJobPendingApproval(job, requestId, { approved, note }, false);
      if (approved && settled && pending?.approvalKey && pending?.sessionId) {
        rememberToolApprovalInSession(pending.sessionId, pending.approvalKey);
      }
      if (RUNNER_LOG_REQUESTS) {
        console.log(
          `[approval] decision jobId=${targetJobId} requestId=${requestId} approved=${approved} settled=${settled} note=${JSON.stringify(note)}`
        );
      }
      return;
    }

    if (started) return;

    if (messageType !== "start") return;
    started = true;
    try {
      const job = startLlmStreamJob(payload, {
        endpoint: wsEndpoint,
        remoteAddress: wsRemoteAddress,
        publicBaseUrl: wsPublicBaseUrl,
      });
      attachJob(job, 0);
      sendWsJson(ws, {
        type: "job_started",
        jobId: job.jobId,
        status: job.status,
      });
    } catch (err) {
      if (isApiError(err)) {
        sendWsJson(ws, {
          type: "error",
          ...err.apiPayload,
        });
        return;
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      sendWsJson(ws, {
        type: "error",
        error: "stream_tts_failed",
        message: rawMessage,
        detail: rawMessage,
      });
    }
  });
});

const codexWsRelaysById = new Map();
const codexWsRelayIdByThreadId = new Map();
const codexWsRelayClientMode = new WeakMap();
let codexWsRelayCounter = 0;

function codexRelayNowMs() {
  return Date.now();
}

function createCodexWsRelayId() {
  codexWsRelayCounter += 1;
  return `relay_${codexRelayNowMs()}_${codexWsRelayCounter}`;
}

function safeWsSend(ws, data, options) {
  try {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(data, options);
    return true;
  } catch {
    return false;
  }
}

function safeWsClose(ws, code = 1000, reason = "closed") {
  const normalizedCode = Number.isFinite(Number(code)) ? Number(code) : 1000;
  const normalizedReason = String(reason || "closed");
  try {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(normalizedCode, normalizedReason);
    }
  } catch {}
}

function sendRelayControl(ws, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function isRunnerWsEnvelopeClient(ws) {
  return runnerWsEnvelopeClients.has(ws);
}

function isCodexRelayEnvelopeClient(ws) {
  return codexWsRelayClientMode.get(ws) === "runner-ws-envelope" || isRunnerWsEnvelopeClient(ws);
}

function parseCodexRelayJsonPayload(text) {
  try {
    return JSON.parse(String(text || ""));
  } catch {
    return String(text || "");
  }
}

function pickFirstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function sendCodexRelayControl(relay, ws, payload) {
  if (!isCodexRelayEnvelopeClient(ws)) {
    return sendRelayControl(ws, payload);
  }
  const type = String(payload?.type || "").trim();
  const relayId = String(payload?.relayId || relay?.relayId || "").trim();
  const threadId = String(payload?.threadId || relay?.threadId || "").trim();
  const requestId = String(payload?.requestId || "").trim();
  const operationId = String(payload?.operationId || "").trim();
  const sessionId = String(payload?.sessionId || "").trim();
  if (type === "runner_relay_seq") {
    return sendRunnerWsEnvelope(ws, {
      channel: "relay",
      op: "seq",
      threadId,
      seq: Number(payload?.seq || 0),
      payload: { relayId },
    });
  }
  if (type === "runner_relay_attached") {
    return sendRunnerWsEnvelope(ws, {
      channel: "relay",
      op: "attached",
      requestId: requestId || undefined,
      operationId: operationId || undefined,
      sessionId: sessionId || undefined,
      threadId,
      seq: Number(payload?.latestSeq || 0),
      payload: {
        relayId,
        latestSeq: Number(payload?.latestSeq || 0),
        replayAfterSeq: Number(payload?.replayAfterSeq || 0),
        replayed: Number(payload?.replayed || 0),
        turnCompleted: Boolean(payload?.turnCompleted),
        match: String(payload?.match || "thread"),
      },
    });
  }
  if (type === "runner_relay_resume_miss") {
    return sendRunnerWsEnvelope(ws, {
      channel: "relay",
      op: "resume_miss",
      requestId: requestId || undefined,
      operationId: operationId || undefined,
      sessionId: sessionId || undefined,
      threadId,
      seq: Number(payload?.resumeFromSeq || 0),
      payload: {
        resumeFromSeq: Number(payload?.resumeFromSeq || 0),
        reason: String(payload?.reason || ""),
      },
    });
  }
  if (type === "runner_relay_closed") {
    return sendRunnerWsEnvelope(ws, {
      channel: "relay",
      op: "closed",
      threadId,
      payload: {
        relayId,
        reason: String(payload?.reason || "relay_closed"),
      },
    });
  }
  return sendRunnerWsEnvelope(ws, {
    channel: "relay",
    op: type.replace(/^runner_relay_/, "") || "event",
    threadId,
    payload,
  });
}

function sendRunnerWsLlmRpcAck(relay, ws, params = {}) {
  if (!isRunnerWsEnvelopeClient(ws) || !relay) return false;
  const requestId = String(params.requestId || "").trim();
  const operationId = String(params.operationId || "").trim();
  if (!requestId) return false;
  const op = String(params.op || "").trim();
  if (!op) return false;
  const method = String(params.method || "").trim();
  const threadId = String(params.threadId || relay.threadId || "").trim();
  const state = String(params.state || "").trim();
  const id = (typeof params.id === "number" && Number.isFinite(params.id)) || typeof params.id === "string"
    ? params.id
    : undefined;
  const ackPayload = {
    relayId: relay.relayId,
    method,
    id,
    threadId,
    state,
  };
  return sendRunnerWsEnvelope(ws, {
    channel: "control",
    op,
    requestId,
    operationId: operationId || undefined,
    threadId: threadId || undefined,
    payload: ackPayload,
  });
}

function sendCodexRelayRpcToClient(relay, ws, text, seq, options = {}) {
  // seq is the client's replay watermark and must stay monotonic per operation. A
  // shared threadless relay has no replayable event log, and its messages interleave
  // with a dedicated relay's inside one operation — a seq from here would advance the
  // client watermark and make it silently drop the dedicated relay's responses.
  const replaySeq = relay.runnerWsSharedThreadless ? undefined : seq;
  if (!isCodexRelayEnvelopeClient(ws)) {
    const delivered = safeWsSend(ws, text, { binary: false });
    if (!delivered) return false;
    if (Number.isFinite(Number(replaySeq)) && Number(replaySeq) > 0) {
      sendCodexRelayControl(relay, ws, {
        type: "runner_relay_seq",
        relayId: relay.relayId,
        threadId: relay.threadId || "",
        seq: Number(replaySeq),
      });
    }
    return true;
  }
  const responseRpcMethod = String(options.responseRpcMethod || "").trim();
  const operationId = String(options.operationId || relay.runnerWsLlmOperationId || "").trim();
  const sessionId = String(options.sessionId || relay.runnerWsLlmSessionId || "").trim();
  const envelopePayload = parseCodexRelayJsonPayload(text);
  return sendRunnerWsEnvelope(ws, {
    channel: "llm",
    op: "rpc",
    operationId: operationId || undefined,
    sessionId: sessionId || undefined,
    threadId: relay.threadId || "",
    seq: Number.isFinite(Number(replaySeq)) ? Number(replaySeq) : undefined,
    payload: envelopePayload,
  });
}

const calendarRelayService = createCalendarRelayService({
  dispatchTool: dispatchCalendarTool,
  WebSocket,
  sendRelayControl,
  sendRunnerWsEnvelope,
  isEnvelopeClient: isCodexRelayEnvelopeClient,
  sendRpcToClient: sendCodexRelayRpcToClient,
});
const {
  rpcIdKey: codexRpcIdKey,
  dynamicItem: isCalendarDynamicItem,
  runnerInitiatedResponse: runnerInitiatedCalendarResponse,
  terminate: terminateCalendarRequest,
  terminateOwnerRequests: terminateCalendarOwnerRequests,
  cleanupRelayState: cleanupCalendarRelayState,
  handleUpstreamToolCall: handleCalendarUpstreamToolCall,
  handleClientResponse: handleCalendarClientResponse,
  handleClientTurnLifecycle: handleCalendarClientTurnLifecycle,
} = calendarRelayService;

function parseCodexRpcMeta(rawData, isBinary, parsedPayload) {
  if (isBinary) return null;
  try {
    const pickFirstString = (...values) => {
      for (const value of values) {
        if (typeof value !== "string") continue;
        const trimmed = value.trim();
        if (trimmed) return trimmed;
      }
      return "";
    };
    const pickFirstBoolean = (...values) => {
      for (const value of values) {
        if (typeof value === "boolean") return value;
      }
      return null;
    };
    const buildCompactDebug = (method, params) => {
      if (!params || typeof params !== "object") return "";
      const compactRelatedMethods = new Set([
        "thread/status/changed",
        "thread/compacted",
        "thread/tokenUsage/updated",
        "item/started",
        "item/completed",
        "turn/completed",
        "error",
      ]);
      if (!compactRelatedMethods.has(method)) return "";
      const status = pickFirstString(
        params.status,
        params.state,
        params.phase,
        params.thread?.status,
        params.thread?.state,
        params.thread?.phase,
        params.turn?.status,
        params.turn?.state,
        params.turn?.phase
      );
      const idle = pickFirstBoolean(
        params.idle,
        params.thread?.idle,
        params.turn?.idle,
        params.isIdle,
        params.thread?.isIdle,
        params.turn?.isIdle
      );
      const busy = pickFirstBoolean(
        params.busy,
        params.thread?.busy,
        params.turn?.busy
      );
      const itemId = pickFirstString(params.item?.id);
      const itemType = pickFirstString(params.item?.type);
      const note = pickFirstString(
        params.message,
        params.error?.message
      );
      const debug = {
        keys: Object.keys(params).slice(0, 12),
        status,
        idle,
        busy,
        itemId,
        itemType,
        note: note ? note.slice(0, 140) : "",
      };
      try {
        return JSON.stringify(debug);
      } catch {
        return "";
      }
    };
    const payload = parsedPayload || parseCodexRpcObject(rawData, isBinary);
    if (!payload) return null;
    const method = typeof payload?.method === "string" ? payload.method : "";
    const id = (typeof payload?.id === "number" && Number.isFinite(payload.id)) || typeof payload?.id === "string"
      ? payload.id
      : null;
    const hasError = !!payload?.error;
    const hasResult = Object.prototype.hasOwnProperty.call(payload || {}, "result");
    const errorCode = Number.isFinite(Number(payload?.error?.code))
      ? Number(payload.error.code)
      : null;
    const errorMessage = typeof payload?.error?.message === "string"
      ? payload.error.message.trim()
      : "";
    const params = payload?.params && typeof payload.params === "object" ? payload.params : null;
    const result = payload?.result && typeof payload.result === "object" ? payload.result : null;
    const threadId = pickFirstString(
      params?.threadId,
      params?.thread_id,
      params?.sessionId,
      params?.session_id,
      params?.thread?.id,
      params?.thread?.threadId,
      params?.thread?.thread_id,
      params?.turn?.threadId,
      params?.turn?.thread_id,
      params?.turn?.thread?.id,
      result?.threadId,
      result?.thread_id,
      result?.sessionId,
      result?.session_id,
      result?.thread?.id,
      result?.thread?.threadId,
      result?.thread?.thread_id,
      result?.turn?.threadId,
      result?.turn?.thread_id,
      result?.turn?.thread?.id
    );
    const statusRaw = params
      ? pickFirstString(
        params.status,
        params.state,
        params.phase,
        params.thread?.status,
        params.thread?.state,
        params.thread?.phase,
        params.turn?.status,
        params.turn?.state,
        params.turn?.phase
      )
      : "";
    const threadStatus = statusRaw ? statusRaw.toLowerCase() : "";
    const itemId = params ? pickFirstString(params.item?.id) : "";
    const itemType = params ? pickFirstString(params.item?.type) : "";
    const turnStartModel =
      method === "turn/start" && typeof params?.model === "string"
        ? String(params.model)
        : "";
    const turnStartEffort =
      method === "turn/start" && typeof params?.effort === "string"
        ? String(params.effort)
        : "";
    const compactDebug = method ? buildCompactDebug(method, params) : "";
    return {
      method: method || "",
      id,
      hasError,
      hasResult,
      errorCode,
      errorMessage,
      threadId,
      threadStatus,
      itemId,
      itemType,
      turnStartModel,
      turnStartEffort,
      compactDebug,
    };
  } catch {
    return null;
  }
}

function isTerminalTurnStatus(statusRaw) {
  const status = String(statusRaw || "").trim().toLowerCase();
  return (
    status === "completed" ||
    status === "failed" ||
    status === "error" ||
    status === "interrupted" ||
    status === "cancelled" ||
    status === "canceled" ||
    status === "aborted" ||
    status === "stopped"
  );
}

function releaseCodexRelayThreadMapping(relay) {
  const knownThreadId = String(relay?.threadId || "").trim();
  if (!knownThreadId) return;
  const mapped = codexWsRelayIdByThreadId.get(knownThreadId);
  if (mapped === relay.relayId) {
    codexWsRelayIdByThreadId.delete(knownThreadId);
  }
}

function bindCodexRelayThreadMapping(relay, threadIdRaw, options = {}) {
  const nextThreadId = String(threadIdRaw || "").trim();
  if (!nextThreadId) return;
  const allowSwitch = Boolean(options.allowSwitch);
  if (relay.threadId === nextThreadId) return;
  if (relay.threadId && !allowSwitch) return;
  releaseCodexRelayThreadMapping(relay);
  relay.threadId = nextThreadId;
  codexWsRelayIdByThreadId.set(nextThreadId, relay.relayId);
}

function shouldBindRelayThreadFromUpstreamMethod(methodRaw) {
  const method = String(methodRaw || "").trim();
  if (!method) return false;
  if (method.startsWith("item/")) return true;
  if (method === "turn/started" || method === "turn/completed" || method === "turn/interrupted") return true;
  return false;
}

function isCodexRelayThreadMismatch(relayThreadIdRaw, eventThreadIdRaw) {
  const relayThreadId = String(relayThreadIdRaw || "").trim();
  const eventThreadId = String(eventThreadIdRaw || "").trim();
  return Boolean(relayThreadId && eventThreadId && relayThreadId !== eventThreadId);
}

function getCodexTurnStartedId(payload) {
  const params = payload?.params && typeof payload.params === "object" ? payload.params : {};
  return pickFirstNonEmptyString(
    params.turnId,
    params.turn_id,
    params.turn?.id,
    params.turn?.turnId
  );
}

function pickBestRelayForThread(threadIdRaw) {
  const threadId = String(threadIdRaw || "").trim();
  if (!threadId) return null;
  let best = null;
  for (const relay of Array.from(codexWsRelaysById.values())) {
    if (!relay || relay.closed) continue;
    if (String(relay.threadId || "").trim() !== threadId) continue;
    if (!best) {
      best = relay;
      continue;
    }
    const relayPendingApprovals = relay.pendingApprovalRequestIds instanceof Set
      ? relay.pendingApprovalRequestIds.size
      : 0;
    const bestPendingApprovals = best.pendingApprovalRequestIds instanceof Set
      ? best.pendingApprovalRequestIds.size
      : 0;
    if (relayPendingApprovals !== bestPendingApprovals) {
      if (relayPendingApprovals > bestPendingApprovals) best = relay;
      continue;
    }
    if (Boolean(relay.turnCompleted) !== Boolean(best.turnCompleted)) {
      if (!relay.turnCompleted) best = relay;
      continue;
    }
    if (Boolean(relay.upstreamOpen) !== Boolean(best.upstreamOpen)) {
      if (relay.upstreamOpen) best = relay;
      continue;
    }
    if (Number(relay.lastSeq) !== Number(best.lastSeq)) {
      if (Number(relay.lastSeq) > Number(best.lastSeq)) best = relay;
      continue;
    }
    if (Number(relay.updatedAtMs) !== Number(best.updatedAtMs)) {
      if (Number(relay.updatedAtMs) > Number(best.updatedAtMs)) best = relay;
      continue;
    }
    if (relay.clients.size !== best.clients.size) {
      if (relay.clients.size > best.clients.size) best = relay;
    }
  }
  return best;
}

function cleanupNoClientRelaysForThread(threadIdRaw, currentRelay, reason = "duplicate_thread_relay") {
  const threadId = String(threadIdRaw || "").trim();
  if (!threadId) return;
  const protectedRelay = Array.from(codexWsRelaysById.values()).find((relay) => (
    relay &&
    !relay.closed &&
    relay !== currentRelay &&
    String(relay.threadId || "").trim() === threadId &&
    relay.pendingApprovalRequestIds instanceof Set &&
    relay.pendingApprovalRequestIds.size > 0
  ));
  const currentHasPendingApproval = currentRelay?.pendingApprovalRequestIds instanceof Set
    && currentRelay.pendingApprovalRequestIds.size > 0;
  if (protectedRelay && currentRelay && !currentRelay.closed && !currentHasPendingApproval) {
    void appendCodexWsProxyDebug("duplicate_thread_relay_rejected", {
      relayId: currentRelay.relayId,
      canonicalRelayId: protectedRelay.relayId,
      threadId,
      reason,
    });
    cleanupCodexRelay(currentRelay, "session_busy");
    codexWsRelayIdByThreadId.set(threadId, protectedRelay.relayId);
    return;
  }
  if (protectedRelay && currentHasPendingApproval) {
    const canonical = pickBestRelayForThread(threadId);
    if (canonical) codexWsRelayIdByThreadId.set(threadId, canonical.relayId);
    return;
  }
  let activeRelay = null;
  for (const relay of Array.from(codexWsRelaysById.values())) {
    if (!relay || relay.closed || relay === currentRelay) continue;
    if (String(relay.threadId || "").trim() !== threadId) continue;
    if (relay.clients.size > 0) continue;
    if (relay.pendingApprovalRequestIds instanceof Set && relay.pendingApprovalRequestIds.size > 0) continue;
    if (relay.agentLease || relay.agentLeaseSettlement || (relay.turnStarted && !relay.turnCompleted)) {
      activeRelay ||= relay;
      continue;
    }
    void appendCodexWsProxyDebug("duplicate_thread_relay_cleanup", {
      relayId: relay.relayId,
      currentRelayId: currentRelay?.relayId || "",
      threadId,
      reason,
      turnStarted: Boolean(relay.turnStarted),
      turnCompleted: Boolean(relay.turnCompleted),
      upstreamOpen: Boolean(relay.upstreamOpen),
      lastSeq: Number(relay.lastSeq) || 0,
    });
    cleanupCodexRelay(relay, reason);
  }
  if (activeRelay) codexWsRelayIdByThreadId.set(threadId, activeRelay.relayId);
}

function isClientAttachedToAnyCodexRelay(clientWs) {
  if (!clientWs) return false;
  for (const relay of codexWsRelaysById.values()) {
    if (relay?.clients instanceof Set && relay.clients.has(clientWs)) return true;
  }
  return false;
}

function removeClientFromRelay(relay, clientWs) {
  if (!relay || !clientWs) return;
  terminateCalendarOwnerRequests(relay, clientWs);
  relay.clients.delete(clientWs);
  if (!isClientAttachedToAnyCodexRelay(clientWs)) {
    codexWsRelayClientMode.delete(clientWs);
  }
  relay.updatedAtMs = codexRelayNowMs();
}

function cleanupOrScheduleDetachedRelay(relay, reason = "client_detached") {
  if (!relay || relay.closed || relay.clients.size > 0) return;
  if (relay.pendingApprovalRequestIds instanceof Set && relay.pendingApprovalRequestIds.size > 0) {
    if (relay.cleanupTimer) {
      clearTimeout(relay.cleanupTimer);
      relay.cleanupTimer = null;
    }
    return;
  }
  if (!relay.turnStarted && !relay.turnCompleted) {
    if (runnerWsLlmRelayIdentities.has(relay)) {
      scheduleCodexRelayCleanup(relay, reason);
      return;
    }
    void appendCodexWsProxyDebug("pre_turn_relay_cleanup", {
      relayId: relay.relayId,
      reason,
      threadId: relay.threadId || "",
      upstreamOpen: Boolean(relay.upstreamOpen),
      lastSeq: Number(relay.lastSeq) || 0,
    });
    cleanupCodexRelay(relay, `${reason}_pre_turn`);
    return;
  }
  scheduleCodexRelayCleanup(relay, reason);
}

function cleanupCodexRelay(relay, reason = "cleanup") {
  if (!relay || relay.closed) return;
  relay.closed = true;
  runnerWsLlmRelayIdentities.release(relay);
  if (relay.cleanupTimer) {
    clearTimeout(relay.cleanupTimer);
    relay.cleanupTimer = null;
  }
  releaseCodexRelayThreadMapping(relay);
  codexWsRelaysById.delete(relay.relayId);
  releaseRawSessionChildrenIfDisconnected();
  for (const client of Array.from(relay.clients)) {
    sendCodexRelayControl(relay, client, {
      type: "runner_relay_closed",
      relayId: relay.relayId,
      threadId: relay.threadId || "",
      reason,
    });
    if (!isRunnerWsEnvelopeClient(client)) {
      safeWsClose(client, 1000, "relay_closed");
    }
  }
  relay.clients.clear();
  if (relay.requestIdByRpcId instanceof Map) {
    relay.requestIdByRpcId.clear();
  }
  if (relay.requestMethodByRpcId instanceof Map) {
    relay.requestMethodByRpcId.clear();
  }
  if (relay.requestMetaByRpcId instanceof Map) {
    relay.requestMetaByRpcId.clear();
  }
  if (relay.authLeasesByRpcId instanceof Map) {
    for (const release of relay.authLeasesByRpcId.values()) release();
    relay.authLeasesByRpcId.clear();
  }
  if (Array.isArray(relay.pendingInitializeReplies)) {
    relay.pendingInitializeReplies.length = 0;
  }
  cleanupCalendarRelayState(relay);
  safeWsClose(relay.upstreamWs, 1000, reason);
}

function scheduleCodexRelayCleanup(relay, reason) {
  if (!relay || relay.closed) return;
  if (relay.cleanupTimer) {
    clearTimeout(relay.cleanupTimer);
    relay.cleanupTimer = null;
  }
  if (relay.pendingApprovalRequestIds instanceof Set && relay.pendingApprovalRequestIds.size > 0) return;
  const ttlMs = relay.turnCompleted
    ? CODEX_WS_RELAY_COMPLETED_TTL_MS
    : CODEX_WS_RELAY_IDLE_TTL_MS;
  relay.cleanupTimer = setTimeout(() => {
    cleanupCodexRelay(relay, reason || "relay_ttl");
  }, ttlMs);
}

function parseRelayApprovalRequestEvent(rawData) {
  const raw = typeof rawData === "string" ? rawData : String(rawData ?? "");
  const text = raw.trim();
  if (!text || text.length > 200000) return null;
  try {
    const payload = JSON.parse(text);
    if (!payload || typeof payload !== "object") return null;
    const method = String(payload.method || "").trim();
    if (!method.endsWith("/requestApproval")) return null;
    const rpcIdRaw = Number(payload.id);
    const rpcId = Number.isInteger(rpcIdRaw) ? rpcIdRaw : null;
    return {
      method,
      rpcId,
    };
  } catch {
    return null;
  }
}

function shouldReplayCodexRelayEvent(relay, eventEntry) {
  const approvalMeta = parseRelayApprovalRequestEvent(eventEntry?.data);
  if (!approvalMeta) return true;
  if (!Number.isInteger(approvalMeta.rpcId)) return false;
  return relay?.pendingApprovalRequestIds instanceof Set
    && relay.pendingApprovalRequestIds.has(approvalMeta.rpcId);
}

function attachClientToCodexRelay(relay, clientWs, options = {}) {
  if (!relay || relay.closed || !clientWs) return 0;
  const replayAfterSeqRaw = Number(options.replayAfterSeq || 0);
  let replayAfterSeq = Number.isFinite(replayAfterSeqRaw)
    ? Math.max(0, Math.floor(replayAfterSeqRaw))
    : 0;
  if (replayAfterSeq === 0 && Number(relay.currentTurnStartSeq) > 0) {
    replayAfterSeq = Math.max(0, Math.floor(Number(relay.currentTurnStartSeq)) - 1);
  }
  const oldestRetainedSeq = Number(relay.eventLog[0]?.seq || 0);
  if (replayAfterSeq > 0 && oldestRetainedSeq > replayAfterSeq + 1) {
    const controlMetadata = options.controlMetadata || {};
    sendCodexRelayControl(relay, clientWs, {
      type: "runner_relay_resume_miss",
      threadId: relay.threadId || "",
      resumeFromSeq: replayAfterSeq,
      reason: "relay_event_history_gap",
      ...controlMetadata,
    });
    return 0;
  }
  if (relay.cleanupTimer) {
    clearTimeout(relay.cleanupTimer);
    relay.cleanupTimer = null;
  }
  if (options.envelopeMode) {
    codexWsRelayClientMode.set(clientWs, "runner-ws-envelope");
  } else {
    codexWsRelayClientMode.delete(clientWs);
  }
  relay.clients.add(clientWs);
  relay.updatedAtMs = codexRelayNowMs();
  let replayed = 0;
  if (relay.eventLog.length > 0) {
    for (const eventEntry of relay.eventLog) {
      if (eventEntry.seq <= replayAfterSeq) continue;
      if (!shouldReplayCodexRelayEvent(relay, eventEntry)) continue;
      if (!sendCodexRelayRpcToClient(relay, clientWs, eventEntry.data, eventEntry.seq, {
        responseRpcMethod: eventEntry.responseRpcMethod || "",
        operationId: eventEntry.operationId || "",
        sessionId: eventEntry.sessionId || "",
      })) break;
      replayed += 1;
    }
  }
  sendCodexRelayControl(relay, clientWs, {
    type: "runner_relay_attached",
    relayId: relay.relayId,
    threadId: relay.threadId || "",
    latestSeq: relay.lastSeq,
    replayAfterSeq,
    replayed,
    turnCompleted: relay.turnCompleted,
    ...(options.controlMetadata || {}),
  });
  return replayed;
}

function ensureCodexRelayCapacity() {
  const candidates = Array.from(codexWsRelaysById.values())
    .filter((relay) => (
      relay &&
      !relay.closed &&
      relay.clients.size === 0 &&
      (!(relay.pendingApprovalRequestIds instanceof Set) || relay.pendingApprovalRequestIds.size === 0)
    ))
    .sort((a, b) => a.updatedAtMs - b.updatedAtMs);
  for (const stale of candidates) {
    if (codexWsRelaysById.size < CODEX_WS_RELAY_MAX_ACTIVE) break;
    cleanupCodexRelay(stale, "relay_limit");
  }
  if (codexWsRelaysById.size >= CODEX_WS_RELAY_MAX_ACTIVE) {
    const error = new Error("Codex relay capacity is exhausted");
    error.code = "codex_relay_capacity";
    throw error;
  }
}

// Registers an upstream that has already passed synchronous admission. Production
// callers create relays through createCodexRelayWithUpstream so capacity is checked
// before a WebSocket is allocated.
function createCodexRelayContext(params) {
  const relayId = createCodexWsRelayId();
  const relay = {
    relayId,
    createdAtMs: codexRelayNowMs(),
    updatedAtMs: codexRelayNowMs(),
    endpoint: params.endpoint,
    remote: params.remote,
    upstreamUrl: params.upstreamUrl,
    upstreamWs: params.upstreamWs,
    upstreamOpen: false,
    pendingToUpstream: [],
    clientForwardQueue: Promise.resolve(),
    clients: new Set(),
    threadId: "",
    threadCwd: "",
    startedNewThreadId: "",
    nativeRelationship: null,
    turnStatus: "",
    turnStarted: false,
    turnCompleted: false,
    currentTurnId: "",
    currentTurnStartSeq: 0,
    lastAgentMessageText: "",
    pendingApprovalRequestIds: new Set(),
    agentLease: null,
    agentBindingReconciliation: null,
    requestIdByRpcId: new Map(),
    requestMethodByRpcId: new Map(),
    requestMetaByRpcId: new Map(),
    authLeasesByRpcId: new Map(),
    runnerWsLlmOperationId: "",
    runnerWsLlmSessionId: "",
    runnerWsSharedThreadless: false,
    upstreamInitializeResultSeen: false,
    upstreamInitializeResult: null,
    upstreamInitializeRequested: false,
    pendingInitializeReplies: [],
    upstreamInitializedNotificationForwarded: false,
    lastSeq: 0,
    eventLog: [],
    calendarOwner: null,
    calendarRequests: new Map(),
    calendarClosedRpcIds: new Set(),
    cleanupTimer: null,
    closed: false,
  };
  codexWsRelaysById.set(relayId, relay);
  return relay;
}

function parseCodexRpcObject(rawData, isBinary, maxChars = 200000) {
  if (isBinary) return null;
  const text = Buffer.isBuffer(rawData)
    ? rawData.toString("utf8")
    : String(rawData ?? "");
  if (!text || text.length > maxChars) return null;
  try {
    const payload = JSON.parse(text);
    return payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

// Skiaボード状態の変更を全WSクライアントへ通知する。受信側は GET /skia-board で再取得する
// (イベントに全データは載せない。既存の「通知→再取得」パターンと同じ)。
function broadcastSkiaBoardUpdated(payload) {
  if (typeof runnerWsActiveClients === "undefined") return false;
  let sent = 0;
  for (const client of Array.from(runnerWsActiveClients)) {
    if (sendRunnerWsEnvelope(client, {
      channel: "control",
      op: "skia_board_updated",
      payload,
    })) {
      sent += 1;
    }
  }
  return sent > 0;
}

function broadcastSessionChildrenChanged(parentSessionRef) {
  runnerRestart.changed();
  for (const client of runnerWsActiveClients) sendRunnerWsEnvelope(client, {
    channel: "control", op: "session_children_changed", payload: { parentSessionRef },
  });
}

const observeRawSessionChildren = createCodexSessionChildrenObserver({
  ...rawSessionChildren,
  onChanged: broadcastSessionChildrenChanged,
  resolveSession: async (threadId) => {
    const entry = selectCliSessionIndexEntryBySessionId(threadId) || await findCliSessionIndexEntryBySessionId(threadId);
    return entry?.parentSessionId ? { parentSessionRef: { backendId: "codex", nativeSessionId: entry.parentSessionId } } : null;
  },
});

// All raw relays observe the same upstream. A disconnected relay can stay
// registered for subscribers, but cannot receive child completion events.
function releaseRawSessionChildrenIfDisconnected() {
  for (const relay of codexWsRelaysById.values()) if (relay.upstreamOpen) return;
  rawSessionChildren.pending.clear();
  rawSessionChildren.children.clear();
  runnerRestart.changed();
}

function broadcastActiveSessionsChanged() {
  runnerRestart.changed();
  widgetRefreshNotifier.changed();
  if (typeof runnerWsActiveClients === "undefined") return;
  for (const client of Array.from(runnerWsActiveClients)) {
    try { sendRunnerWsEnvelope(client, { channel: "control", op: "sessions_active_changed" }); }
    catch (error) { console.warn(`[agent] active session broadcast failed: ${errorMessage(error)}`); }
  }
}

function broadcastRunnerWsTurnCompletedNotification(relay, payload) {
  if (!payload?.threadId) return false;
  if (typeof runnerWsActiveClients === "undefined") return false;
  let sent = 0;
  for (const client of Array.from(runnerWsActiveClients)) {
    if (sendRunnerWsEnvelope(client, {
      channel: "llm",
      op: "turn_completed_notification",
      sessionId: payload.sessionId || payload.threadId,
      threadId: payload.threadId,
      payload,
    })) {
      sent += 1;
    }
  }
  void appendCodexWsProxyDebug("llm_turn_completed_notification", {
    relayId: relay?.relayId || "",
    threadId: payload.threadId,
    previewChars: String(payload.previewText || "").length,
    sent,
  });
  return sent > 0;
}

function observeCodexRelayCompletionNotification(relay, rpcPayload, meta) {
  if (!relay || !rpcPayload || typeof rpcPayload !== "object") return;
  const method = String(rpcPayload.method || meta?.method || "").trim();
  const params = rpcPayload.params && typeof rpcPayload.params === "object"
    ? rpcPayload.params
    : {};
  if (!codexTurnEventMatches(params, {
    threadId: relay.threadId,
    turnId: relay.currentTurnId,
  })) return;
  if (method === "turn/started") {
    relay.lastAgentMessageText = "";
    return;
  }
  if (method === "item/agentMessage/delta") {
    const delta = String(params.delta || "");
    if (delta) relay.lastAgentMessageText = `${relay.lastAgentMessageText || ""}${delta}`;
    return;
  }
  if (method === "item/completed") {
    const item = params.item && typeof params.item === "object" ? params.item : null;
    if (String(item?.type || "").trim() !== "agentMessage") return;
    const text = extractCodexAgentMessageText(item);
    if (text) relay.lastAgentMessageText = text;
    return;
  }
  if (method !== "turn/completed") return;
  if (params.turn?.status && !["completed", "complete", "succeeded", "success"].includes(String(params.turn.status).toLowerCase())) return;
  const threadId = pickFirstNonEmptyString(
    meta?.threadId,
    params.threadId,
    params.thread_id,
    params.sessionId,
    params.session_id,
    params.thread?.id,
    params.thread?.threadId,
    relay.threadId
  );
  void turnCompletionNotifier.notifyTurnCompleted({
    backendId: "codex",
    sessionId: threadId,
    threadId,
    turnId: getCodexTurnStartedId(rpcPayload) || "",
    agentMessageText: relay.lastAgentMessageText,
    directory: relay.threadCwd,
    origin: "relay",
  });
}

function handleCodexRelayUpstreamMessage(relay, data, isBinary, params = {}) {
  if (!relay || relay.closed) return;
  const remote = String(params.remote || relay.remote || "unknown");
  const endpoint = String(params.endpoint || relay.endpoint || RUNNER_WS_PATH);
  relay.updatedAtMs = codexRelayNowMs();
  // A 25 MiB image expands to about 34 MiB in native JSON. Parse that bounded
  // frame once before metadata, replay, or client delivery; an unparsed frame
  // must never bypass the media projection.
  const frameBytes = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data || ""));
  const nativePayload = !isBinary && frameBytes <= CODEX_WS_MAX_PAYLOAD_BYTES
    ? parseCodexRpcObject(data, false, CODEX_WS_MAX_PAYLOAD_BYTES) : null;
  if (!nativePayload) {
    void appendCodexWsProxyDebug("upstream_frame_omitted", { relayId: relay.relayId, frameBytes, isBinary: Boolean(isBinary) });
    relay.upstreamWs?.close(frameBytes > CODEX_WS_MAX_PAYLOAD_BYTES ? 1009 : 1002, "Invalid Codex JSON-RPC frame");
    return;
  }
  const meta = parseCodexRpcMeta(null, false, nativePayload);
  let rpcPayload = nativePayload;
  if (rpcPayload?.method) void observeRawSessionChildren(rpcPayload.method, rpcPayload.params).catch(() => {});
  if (relay.usageAccount && rpcPayload?.method) observeCodexUsageNotification(relay.usageAccount, rpcPayload.method, rpcPayload.params);
  if (meta?.method === "account/chatgptAuthTokens/refresh" && meta.id !== null) {
    void (async () => {
      let response;
      try {
        const result = await codexAuthRuntime.handleRefresh(rpcPayload);
        response = { jsonrpc: "2.0", id: meta.id, result };
      } catch {
        response = {
          jsonrpc: "2.0",
          id: meta.id,
          error: { code: -32603, message: "Codex auth refresh failed" },
        };
      }
      if (relay.upstreamWs?.readyState === WebSocket.OPEN) relay.upstreamWs.send(JSON.stringify(response));
    })();
    return;
  }
  const metaThreadId = String(meta?.threadId || "").trim();
  const relayThreadId = String(relay.threadId || "").trim();
  if (isCodexRelayThreadMismatch(relayThreadId, metaThreadId)) {
    void appendCodexWsProxyDebug("upstream_to_client_rpc_ignored_thread_mismatch", {
      relayId: relay.relayId,
      remote,
      endpoint,
      method: meta?.method || "",
      threadId: metaThreadId,
      relayThreadId,
    });
    return;
  }
  for (const item of codexMediaItems(nativePayload).slice(-8)) {
    if (["in_progress", "inProgress", "running"].includes(item.status)) continue;
    void agentRuntime.media?.importItem(item, {
      sessionId: nativePayload?.params?.threadId || nativePayload?.result?.thread?.id || relay.threadId,
      turnId: item.mediaTurnId || nativePayload?.params?.turnId || relay.currentTurnId || "",
      cwd: relay.threadCwd || "",
    }).catch(() => console.warn("[codex-media] Generated image could not be retained"));
  }
  rpcPayload = projectCodexMediaForLegacy(nativePayload);
  if (nativePayload && !rpcPayload) return;
  if (rpcPayload) data = JSON.stringify(rpcPayload);
  if (handleCalendarUpstreamToolCall(relay, rpcPayload, data)) return;
  // The legacy relay has no question UI. Settle in the Runner instead of leaving Codex waiting.
  if (rpcPayload?.method === "item/tool/requestUserInput" &&
    (typeof rpcPayload.id === "string" || typeof rpcPayload.id === "number")) {
    if (relay.upstreamWs?.readyState === WebSocket.OPEN) {
      relay.upstreamWs.send(JSON.stringify({ jsonrpc: "2.0", id: rpcPayload.id, result: { answers: {} } }));
    }
    return;
  }
  if (!meta && !isBinary) {
    const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data ?? "");
    if (text) {
      const trimmed = text.trim();
      const maybeJson = trimmed.startsWith("{") || trimmed.startsWith("[");
      void appendCodexWsProxyDebug("upstream_to_client_rpc_unparsed", {
        relayId: relay.relayId,
        remote,
        endpoint,
        textChars: text.length,
        maybeJson,
        head: text.slice(0, 160),
      });
    }
  }
  const responseRpcId = !meta?.method && (meta?.hasResult || meta?.hasError) ? meta.id : null;
  const responseRpcKey = codexRpcIdKey(responseRpcId);
  const responseLease = responseRpcKey && relay.authLeasesByRpcId instanceof Map
    ? relay.authLeasesByRpcId.get(responseRpcKey)
    : null;
  const responseRequestId = (
    responseRpcKey &&
    relay.requestIdByRpcId instanceof Map
  ) ? String(relay.requestIdByRpcId.get(responseRpcKey) || "").trim() : "";
  const responseRpcMethod = (
    responseRpcKey &&
    relay.requestMethodByRpcId instanceof Map
  ) ? String(relay.requestMethodByRpcId.get(responseRpcKey) || "").trim() : "";
  const responseMeta = (
    responseRpcKey &&
    relay.requestMetaByRpcId instanceof Map
  ) ? (relay.requestMetaByRpcId.get(responseRpcKey) || {}) : {};
  if (responseRpcMethod === "turn/start" && (meta?.hasResult || meta?.hasError)) {
    responseMeta.responseReceived = true;
  }
  if (
    responseRequestId &&
    responseRpcKey &&
    relay.requestIdByRpcId instanceof Map &&
    (Boolean(meta?.hasResult) || Boolean(meta?.hasError))
  ) {
    relay.requestIdByRpcId.delete(responseRpcKey);
  }
  if (responseLease && (Boolean(meta?.hasResult) || Boolean(meta?.hasError)) && (responseRpcMethod !== "turn/start" || meta?.hasError)) {
    releaseCodexRelayRpcLease(relay, responseRpcKey);
  }
  if (meta?.method === "turn/started") {
    const turnId = String(rpcPayload?.params?.turn?.id || rpcPayload?.params?.turnId || "").trim();
    if (relay.calendarOwner && turnId) relay.calendarOwner.turnId = turnId;
  }
  if (
    responseRpcKey &&
    relay.requestMethodByRpcId instanceof Map &&
    (Boolean(meta?.hasResult) || Boolean(meta?.hasError)) &&
    responseRpcMethod !== "turn/start"
  ) {
    relay.requestMethodByRpcId.delete(responseRpcKey);
  }
  if (
    responseRpcKey &&
    relay.requestMetaByRpcId instanceof Map &&
    (Boolean(meta?.hasResult) || Boolean(meta?.hasError)) &&
    responseRpcMethod !== "turn/start"
  ) {
    relay.requestMetaByRpcId.delete(responseRpcKey);
  }
  if (
    responseRpcMethod === "initialize" &&
    responseRpcKey &&
    meta?.hasResult &&
    !meta?.hasError &&
    rpcPayload &&
    Object.prototype.hasOwnProperty.call(rpcPayload, "result")
  ) {
    relay.upstreamInitializeResultSeen = true;
    relay.upstreamInitializeResult = rpcPayload.result ?? null;
  }
  // Answer initializes parked while the first initialize was in flight (a second
  // initialize on the same upstream connection fails with "Already initialized").
  // On an error result the next client initialize is forwarded upstream again;
  // re-arming must not depend on whether anything is parked, or a solo failed
  // initialize would leave the shared relay parking forever.
  if (
    responseRpcMethod === "initialize" &&
    (Boolean(meta?.hasResult) || Boolean(meta?.hasError))
  ) {
    const errorPayload = meta?.hasError
      ? (rpcPayload?.error ?? { code: -32603, message: "initialize failed" })
      : null;
    if (errorPayload) relay.upstreamInitializeRequested = false;
    const parked = Array.isArray(relay.pendingInitializeReplies)
      ? relay.pendingInitializeReplies.splice(0, relay.pendingInitializeReplies.length)
      : [];
    for (const entry of parked) {
      const responseText = JSON.stringify({
        jsonrpc: "2.0",
        id: entry.id,
        ...(errorPayload ? { error: errorPayload } : { result: relay.upstreamInitializeResult }),
      });
      for (const subscriber of Array.from(relay.clients)) {
        sendCodexRelayRpcToClient(relay, subscriber, responseText, undefined, {
          responseRpcMethod: "initialize",
          operationId: entry.operationId,
          sessionId: entry.sessionId,
        });
        if (entry.requestId) {
          sendRunnerWsLlmRpcAck(relay, subscriber, {
            op: "llm_rpc_upstream_response",
            requestId: entry.requestId,
            operationId: entry.operationId,
            method: "initialize",
            id: entry.id,
            threadId: entry.threadId || relay.threadId || "",
            state: errorPayload ? "error" : "result",
          });
        }
      }
    }
  }
  if (
    (responseRpcMethod === "thread/start" || responseRpcMethod === "thread/resume") &&
    responseRpcId !== null &&
    meta?.hasResult &&
    !meta?.hasError
  ) {
    const resolvedThreadId = pickFirstNonEmptyString(metaThreadId, responseMeta.threadId);
    if (resolvedThreadId) {
      bindCodexRelayThreadMapping(relay, resolvedThreadId, { allowSwitch: true });
      if (responseRpcMethod === "thread/start") relay.startedNewThreadId = resolvedThreadId;
      else if (relay.startedNewThreadId !== resolvedThreadId) relay.startedNewThreadId = "";
      const thread = rpcPayload?.result?.thread;
      const relationship = parseLlmSessionRelationship(thread);
      const source = thread?.source;
      const sourceKind = String(typeof source === "string" ? source : thread?.thread_source || "").toLowerCase();
      const knownMainSource = ["cli", "vscode", "appserver", "exec"].includes(sourceKind)
        || (source && typeof source === "object" && ["cli", "vscode", "appServer", "exec"].some((key) => Object.hasOwn(source, key)));
      if (thread && (relationship.isSubagent || knownMainSource || sourceKind.startsWith("subagent"))) {
        relay.nativeRelationship = { threadId: resolvedThreadId,
          isSubagent: relationship.isSubagent || sourceKind.startsWith("subagent") };
      } else if (relay.nativeRelationship?.threadId !== resolvedThreadId) relay.nativeRelationship = null;
      cleanupNoClientRelaysForThread(resolvedThreadId, relay, `upstream_${responseRpcMethod}`);
    }
    // The native result is authoritative. A shared relay may still carry another
    // session's cwd while thread/resume is in flight, so never bind from relay state.
    const resultCwd = typeof rpcPayload?.result?.thread?.cwd === "string"
      ? rpcPayload.result.thread.cwd.trim()
      : "";
    if (resultCwd) relay.threadCwd = resultCwd;
    if (resolvedThreadId && resultCwd) {
      const previousReconciliation = relay.agentBindingReconciliation;
      const leaseSettlement = relay.agentLeaseSettlement;
      relay.agentBindingReconciliation = (async () => {
        if (previousReconciliation) await previousReconciliation;
        if (leaseSettlement) await leaseSettlement;
        try {
          await codexRawSessionOwnership.bind(relay, resolvedThreadId, resultCwd, { reconcileCwd: true });
          return { error: null };
        } catch (error) {
          console.warn(`[codex-ws-proxy] failed to bind raw session: ${errorMessage(error)}`);
          return { error };
        }
      })();
    }
  }
  if (responseRpcMethod === "turn/start" && meta?.hasError && !responseMeta.terminal) {
    codexRawSessionOwnership.settle(relay, "released", "turn");
  }
  if (
    responseRpcMethod === "turn/start" &&
    meta?.hasResult &&
    !meta?.hasError
  ) {
    const startedTurnId = getCodexTurnEventIdentity(rpcPayload?.result).turnId;
    if (startedTurnId && (!responseMeta.turnId || responseMeta.turnId === startedTurnId)) {
      responseMeta.turnId = startedTurnId;
      if (!responseMeta.terminal && relay.currentTurnId !== startedTurnId) {
        relay.currentTurnId = startedTurnId;
        relay.turnStarted = true;
        relay.turnCompleted = false;
      }
    }
  }
  if (
    responseRpcMethod === "turn/start" &&
    responseMeta.terminal &&
    (meta?.hasResult || meta?.hasError)
  ) releaseCodexRelayRpcLease(relay, responseRpcKey);
  const calendarDynamicItem = isCalendarDynamicItem(rpcPayload);
  if (meta && (meta.method || meta.id !== null)) {
    if (meta.threadId && shouldBindRelayThreadFromUpstreamMethod(meta.method)) {
      bindCodexRelayThreadMapping(relay, meta.threadId);
    }
    if (meta.method === "turn/started" && meta.threadId === relay.threadId) {
      const startedTurnId = getCodexTurnStartedId(rpcPayload);
      const pendingTurnStarts = [...relay.authLeasesByRpcId.keys()].filter(
        (rpcId) => relay.requestMethodByRpcId.get(rpcId) === "turn/start" && !relay.requestMetaByRpcId.get(rpcId)?.turnId
      );
      if (startedTurnId && pendingTurnStarts.length === 1) {
        relay.requestMetaByRpcId.get(pendingTurnStarts[0]).turnId = startedTurnId;
        relay.currentTurnId = startedTurnId;
      }
    }
    if (meta.method && meta.method.endsWith("/requestApproval")) {
      const approvalRpcId = Number(meta.id);
      if (Number.isInteger(approvalRpcId)) {
        const isNewApprovalRequest = !relay.pendingApprovalRequestIds.has(approvalRpcId);
        relay.pendingApprovalRequestIds.add(approvalRpcId);
        if (relay.cleanupTimer) {
          clearTimeout(relay.cleanupTimer);
          relay.cleanupTimer = null;
        }
        // Fire exactly once per (relay, rpcId): only on first sighting of this approval id,
        // never on a replayed/duplicate upstream message for the same request.
        if (isNewApprovalRequest) {
          void approvalPushService.sendRawApprovalRequest(relay, approvalRpcId, meta.method, rpcPayload?.params).catch((err) => {
            console.warn(
              `[push] approval push failed relayId=${relay.relayId} rpcId=${approvalRpcId}: ${errorMessage(err)}`
            );
          });
        }
      }
    }
    const ownsCurrentTurn = codexTurnEventMatches(rpcPayload?.params, {
      threadId: relay.threadId,
      turnId: relay.currentTurnId,
    });
    if (meta.method === "turn/completed" && ownsCurrentTurn) {
      relay.turnStatus = String(meta.threadStatus || "");
      if (isTerminalTurnStatus(meta.threadStatus) || !meta.threadStatus) {
        relay.turnCompleted = true;
        codexRawSessionOwnership.settle(relay, "released", "turn");
        releaseCodexRelayTurnLease(relay, relay.currentTurnId);
      }
    } else if (meta.method === "turn/interrupted" && ownsCurrentTurn) {
      relay.turnCompleted = true;
      codexRawSessionOwnership.settle(relay, "released", "turn");
      releaseCodexRelayTurnLease(relay, relay.currentTurnId);
    } else if (meta.method === "turn/started" && ownsCurrentTurn) {
      relay.turnStarted = true;
      relay.turnCompleted = false;
      relay.currentTurnStartSeq = relay.lastSeq + 1;
    } else if (meta.threadStatus && ownsCurrentTurn) {
      relay.turnStatus = String(meta.threadStatus || "");
      if (isTerminalTurnStatus(meta.threadStatus)) {
        relay.turnCompleted = true;
      }
    }
    observeCodexCompactUpstreamRpc(relay, meta, responseRpcMethod);
    if (!calendarDynamicItem) {
      void appendCodexWsProxyDebug("upstream_to_client_rpc", {
        relayId: relay.relayId,
        remote,
        endpoint,
        requestId: responseRequestId,
        method: meta.method || "",
        id: meta.id,
        hasError: meta.hasError,
        hasResult: meta.hasResult,
        errorCode: meta.errorCode,
        errorMessage: meta.errorMessage || "",
        threadId: meta.threadId || relay.threadId || "",
        threadStatus: meta.threadStatus || "",
        itemId: meta.itemId || "",
        itemType: meta.itemType || "",
        compactDebug: meta.compactDebug || "",
      });
    }
  }
  let outgoingTexts = [];
  if (!isBinary) {
    const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data ?? "");
    const method = String(rpcPayload?.method || "").trim();
    const turnScoped = method.startsWith("item/") || method.startsWith("turn/");
    const ownsCurrentTurn = codexTurnEventMatches(rpcPayload?.params, {
      threadId: relay.threadId,
      turnId: relay.currentTurnId,
    });
    outgoingTexts = turnScoped && relay.currentTurnId && !ownsCurrentTurn
      ? []
      : [text];
  }
  if (!isBinary) {
    const subscribers = Array.from(relay.clients);
    for (const text of outgoingTexts) {
      if (!text) continue;
      const outgoingPayload = parseCodexRpcObject(text, false) || rpcPayload;
      observeCodexRelayCompletionNotification(relay, outgoingPayload, meta);
      const operationId = String(responseMeta.operationId || relay.runnerWsLlmOperationId || "").trim();
      const sessionId = String(responseMeta.sessionId || relay.runnerWsLlmSessionId || "").trim();
      relay.lastSeq += 1;
      const calendarItem = isCalendarDynamicItem(outgoingPayload);
      // Shared threadless relays are never resumed/replayed, so skipping their event
      // log keeps large thread/list responses from accumulating for the connection's
      // lifetime.
      if (!calendarItem && !relay.runnerWsSharedThreadless) {
        relay.eventLog.push({
          seq: relay.lastSeq,
          atMs: codexRelayNowMs(),
          data: text,
          responseRpcMethod,
          operationId,
          sessionId,
        });
        if (relay.eventLog.length > CODEX_WS_RELAY_EVENT_MAX) {
          relay.eventLog.splice(0, relay.eventLog.length - CODEX_WS_RELAY_EVENT_MAX);
        }
      }
      const recipients = calendarItem && relay.calendarOwner?.ws
        ? [relay.calendarOwner.ws]
        : subscribers;
      for (const subscriber of recipients) {
        sendCodexRelayRpcToClient(relay, subscriber, text, relay.lastSeq, {
          responseRpcMethod,
          operationId,
          sessionId,
        });
        if (responseRequestId) {
          sendRunnerWsLlmRpcAck(relay, subscriber, {
            op: "llm_rpc_upstream_response",
            requestId: responseRequestId,
            operationId: responseMeta.operationId || "",
            method: meta?.method || "",
            id: responseRpcId,
            threadId: meta?.threadId || relay.threadId || "",
            state: meta?.hasError ? "error" : "result",
          });
        }
      }
    }
    return;
  }
  observeCodexRelayCompletionNotification(relay, rpcPayload, meta);
  for (const subscriber of Array.from(relay.clients)) {
    if (!isCodexRelayEnvelopeClient(subscriber)) {
      safeWsSend(subscriber, data, { binary: isBinary });
    }
  }
}

function releaseCodexRelayTurnLease(relay, turnId) {
  if (!relay?.authLeasesByRpcId) return;
  for (const rpcId of relay.authLeasesByRpcId.keys()) {
    if (relay.requestMethodByRpcId.get(rpcId) === "turn/start" && relay.requestMetaByRpcId.get(rpcId)?.turnId === turnId) {
      relay.requestMetaByRpcId.get(rpcId).terminal = true;
      if (relay.requestMetaByRpcId.get(rpcId)?.responseReceived) {
        releaseCodexRelayRpcLease(relay, rpcId);
      } else {
        relay.authLeasesByRpcId.get(rpcId)();
        relay.authLeasesByRpcId.delete(rpcId);
      }
    }
  }
}

function releaseCodexRelayRpcLease(relay, rpcId) {
  if (!rpcId) return;
  const release = relay.authLeasesByRpcId?.get(rpcId);
  if (release) release();
  relay.authLeasesByRpcId?.delete(rpcId);
  relay.requestMethodByRpcId?.delete(rpcId);
  relay.requestMetaByRpcId?.delete(rpcId);
  relay.requestIdByRpcId?.delete(rpcId);
}

function attachCodexRelayUpstreamHandlers(relay, params = {}) {
  if (!relay?.upstreamWs) return;
  const upstreamWs = relay.upstreamWs;
  const remote = String(params.remote || relay.remote || "unknown");
  const endpoint = String(params.endpoint || relay.endpoint || RUNNER_WS_PATH);
  const upstreamUrl = String(params.upstreamUrl || relay.upstreamUrl || CODEX_WS_PROXY_UPSTREAM_URL);
  upstreamWs.on("open", () => {
    if (relay.closed) return;
    relay.upstreamOpen = true;
    relay.updatedAtMs = codexRelayNowMs();
    void appendCodexWsProxyDebug("upstream_ws_opened", {
      relayId: relay.relayId,
      remote,
      endpoint,
      upstreamUrl,
      pendingMessages: relay.pendingToUpstream.length,
    });
    if (relay.pendingToUpstream.length > 0) {
      for (const item of relay.pendingToUpstream.splice(0, relay.pendingToUpstream.length)) {
        if (relay.upstreamWs.readyState !== WebSocket.OPEN) break;
        relay.upstreamWs.send(item.data, { binary: Boolean(item.isBinary) });
      }
    }
  });

  upstreamWs.on("message", (data, isBinary) => {
    handleCodexRelayUpstreamMessage(relay, data, isBinary, {
      remote,
      endpoint,
    });
  });

  upstreamWs.on("close", (code, reasonBuf) => {
    const reason = Buffer.isBuffer(reasonBuf)
      ? reasonBuf.toString("utf8")
      : String(reasonBuf || "");
    relay.upstreamOpen = false;
    releaseRawSessionChildrenIfDisconnected();
    for (const rpcId of relay.authLeasesByRpcId.keys()) releaseCodexRelayRpcLease(relay, rpcId);
    if (relay.agentLease) codexRawSessionOwnership.settle(relay, "recovering");
    relay.updatedAtMs = codexRelayNowMs();
    if (RUNNER_LOG_REQUESTS) {
      console.log(
        `[codex-ws-proxy] upstream closed code=${Number(code)} reason=${reason || "-"} relay=${relay.relayId}`
      );
    }
    void appendCodexWsProxyDebug("upstream_ws_closed", {
      relayId: relay.relayId,
      remote,
      code: Number(code),
      reason: reason || "-",
      endpoint,
      upstreamUrl,
      threadId: relay.threadId || "",
    });
    for (const subscriber of Array.from(relay.clients)) {
      if (isRunnerWsEnvelopeClient(subscriber)) {
        sendCodexRelayControl(relay, subscriber, {
          type: "runner_relay_closed",
          relayId: relay.relayId,
          threadId: relay.threadId || "",
          reason: reason || "upstream_closed",
        });
      } else {
        safeWsClose(subscriber, Number(code) || 1000, reason || "upstream_closed");
      }
    }
    if (relay.clients.size === 0) {
      cleanupCodexRelay(relay, "upstream_closed_no_clients");
    } else {
      relay.turnCompleted = true;
      scheduleCodexRelayCleanup(relay, "upstream_closed");
    }
  });

  upstreamWs.on("error", (error) => {
    const message = error instanceof Error ? error.message : String(error || "upstream_error");
    if (relay.agentLease) codexRawSessionOwnership.settle(relay, "recovering");
    if (RUNNER_LOG_REQUESTS) {
      console.warn(`[codex-ws-proxy] upstream error: ${message} relay=${relay.relayId}`);
    }
    void appendCodexWsProxyDebug("upstream_ws_error", {
      relayId: relay.relayId,
      remote,
      message,
      endpoint,
      upstreamUrl,
      threadId: relay.threadId || "",
    });
    relay.turnCompleted = true;
    scheduleCodexRelayCleanup(relay, "upstream_error");
    for (const subscriber of Array.from(relay.clients)) {
      if (isRunnerWsEnvelopeClient(subscriber)) {
        sendCodexRelayControl(relay, subscriber, {
          type: "runner_relay_closed",
          relayId: relay.relayId,
          threadId: relay.threadId || "",
          reason: "upstream_error",
        });
      } else {
        safeWsClose(subscriber, 1011, "upstream_error");
      }
    }
  });
}

function createCodexRelayWithUpstream(params = {}) {
  const endpoint = String(params.endpoint || RUNNER_WS_PATH);
  const remote = String(params.remote || "unknown");
  const upstreamUrl = String(params.upstreamUrl || CODEX_WS_PROXY_UPSTREAM_URL);
  const protocols = Array.isArray(params.protocols) ? params.protocols : [];
  const upstreamHeaders = {};
  if (CODEX_WS_PROXY_UPSTREAM_TOKEN) {
    upstreamHeaders.authorization = `Bearer ${CODEX_WS_PROXY_UPSTREAM_TOKEN}`;
  }
  ensureCodexRelayCapacity();
  const upstreamWs = new WebSocket(upstreamUrl, protocols, {
    headers: upstreamHeaders,
    maxPayload: CODEX_WS_MAX_PAYLOAD_BYTES,
  });
  const relay = createCodexRelayContext({
    endpoint,
    remote,
    upstreamUrl,
    upstreamWs,
  });
  attachCodexRelayUpstreamHandlers(relay, {
    remote,
    endpoint,
    upstreamUrl,
  });
  return relay;
}

// Only the RPCs that begin/own an app-server conversation may (re)bind the relay's
// notification identity (runnerWsLlmOperationId/SessionId). Read-style RPCs riding an
// existing relay (thread/read during panel hydration, approval responses, turn/interrupt)
// get their responses tagged per-request via requestMetaByRpcId, so they must not steal
// the identity that upstream notifications (deltas, turn/completed) are tagged with —
// otherwise the in-flight turn's client filter drops every later notification.
function isCodexRelayIdentityBindingMethod(method) {
  return method === "initialize" || isCodexTurnOwningMethod(method);
}

function trackCodexRelayClientForward(relay, task) {
  const queued = Promise.resolve(task);
  const tail = queued.catch(() => {});
  relay.clientForwardBusy = true;
  relay.clientForwardQueue = tail;
  void tail.finally(() => {
    if (relay.clientForwardQueue === tail) relay.clientForwardBusy = false;
  });
  return queued;
}

function forwardCodexRelayClientData(relay, data, isBinary, params = {}) {
  if (!relay || relay.closed) return;
  if (params.clientForwardQueued !== true) {
    const forwardQueued = () => forwardCodexRelayClientData(relay, data, isBinary, {
      ...params,
      clientForwardQueued: true,
    });
    if (relay.clientForwardBusy) {
      const queued = (relay.clientForwardQueue || Promise.resolve()).then(forwardQueued);
      return trackCodexRelayClientForward(relay, queued);
    }
    const forwarded = forwardQueued();
    if (forwarded && typeof forwarded.then === "function") {
      return trackCodexRelayClientForward(relay, forwarded);
    }
    return forwarded;
  }
  const remote = String(params.remote || relay.remote || "unknown");
  const endpoint = String(params.endpoint || relay.endpoint || RUNNER_WS_PATH);
  const requestId = String(params.requestId || "").trim();
  const requestOperationId = String(params.operationId || "").trim();
  const requestSessionId = String(params.sessionId || "").trim();
  const requestThreadId = String(params.threadId || "").trim();
  const requestTurnId = String(params.turnId || "").trim();
  const requestClientWs = params.clientWs || null;
  let answeredApproval = false;
  relay.updatedAtMs = codexRelayNowMs();
  const meta = parseCodexRpcMeta(data, isBinary);
  const rpcPayload = parseCodexRpcObject(data, isBinary);
  const clientRequestRpcKey = meta?.method && meta.id !== null ? codexRpcIdKey(meta.id) : null;
  if (clientRequestRpcKey && meta.method !== "initialize" && params.authLeaseAcquired !== true) {
    if (relay.authLeasesByRpcId?.has(clientRequestRpcKey) || relay.requestMethodByRpcId?.has(clientRequestRpcKey)) {
      if (requestClientWs) sendCodexRelayRpcToClient(relay, requestClientWs, JSON.stringify({ jsonrpc: "2.0", id: meta.id, error: { code: -32600, message: "Codex RPC id already in flight" } }));
      return;
    }
    let lease;
    try { lease = codexAuthService.acquireLease(); } catch {
      if (meta.id !== null && requestClientWs) sendCodexRelayRpcToClient(relay, requestClientWs, JSON.stringify({ jsonrpc: "2.0", id: meta.id, error: { code: -32001, message: "Codex auth gate unavailable" } }));
      return;
    }
    relay.usageAccount = captureCodexUsageAccount();
    if (relay.authLeasesByRpcId instanceof Map) relay.authLeasesByRpcId.set(clientRequestRpcKey, lease);
    else lease();
    params = { ...params, authLeaseAcquired: true };
  }
  if (
    meta?.method === "thread/start" ||
    meta?.method === "thread/resume" ||
    meta?.method === "turn/start"
  ) {
    const requestCwd = typeof rpcPayload?.params?.cwd === "string" ? rpcPayload.params.cwd.trim() : "";
    if (meta.method === "thread/start" || meta.method === "thread/resume") relay.threadCwd = requestCwd;
    else if (requestCwd) relay.threadCwd = requestCwd;
  }
  const admission = codexRawSessionOwnership.intercept(
    relay, rpcPayload, meta?.method, params,
    (admittedParams) => forwardCodexRelayClientData(relay, data, isBinary, admittedParams),
  );
  if (admission) {
    return admission.then((forwarded) => {
      if (forwarded === false) releaseCodexRelayRpcLease(relay, clientRequestRpcKey);
      return forwarded;
    });
  }
  if (handleCalendarClientResponse(relay, rpcPayload, data, isBinary, {
    ws: requestClientWs,
    operationId: requestOperationId,
    sessionId: requestSessionId,
    threadId: requestThreadId,
    turnId: requestTurnId,
  })) return;
  const shouldLogForwardState = (method) => isCodexRelayIdentityBindingMethod(method);
  const logForwardState = (state) => {
    if (!meta || (!meta.method && meta.id === null)) return;
    if (!shouldLogForwardState(meta.method)) return;
    void appendCodexWsProxyDebug("client_to_upstream_rpc_forward_state", {
      relayId: relay.relayId,
      remote,
      endpoint,
      requestId,
      method: meta.method || "",
      id: meta.id,
      threadId: meta.threadId || relay.threadId || "",
      state,
      upstreamOpen: Boolean(relay.upstreamOpen),
      upstreamReadyState: Number(relay.upstreamWs?.readyState),
      pendingMessages: Array.isArray(relay.pendingToUpstream) ? relay.pendingToUpstream.length : 0,
    });
  };
  if (
    meta?.method === "initialize" &&
    Number.isInteger(meta.id) &&
    relay.upstreamInitializeResultSeen
  ) {
    const responseText = JSON.stringify({
      jsonrpc: "2.0",
      id: rpcPayload?.id ?? meta.id,
      result: relay.upstreamInitializeResult,
    });
    logForwardState("answered_from_initialize_cache");
    for (const subscriber of Array.from(relay.clients)) {
      sendCodexRelayRpcToClient(relay, subscriber, responseText, undefined, {
        responseRpcMethod: "initialize",
        operationId: requestOperationId,
        sessionId: requestSessionId,
      });
      if (requestId) {
        sendRunnerWsLlmRpcAck(relay, subscriber, {
          op: "llm_rpc_upstream_response",
          requestId,
          operationId: requestOperationId,
          method: "initialize",
          id: meta.id,
          threadId: requestThreadId || relay.threadId || "",
          state: "result",
        });
      }
    }
    return;
  }
  if (
    meta?.method === "initialize" &&
    Number.isInteger(meta.id) &&
    relay.runnerWsSharedThreadless &&
    relay.upstreamInitializeRequested
  ) {
    // First initialize is still in flight: forwarding another one would fail with
    // "Already initialized", so park this one and answer it from the first response
    // (see handleCodexRelayUpstreamMessage).
    relay.pendingInitializeReplies.push({
      id: rpcPayload?.id ?? meta.id,
      requestId,
      operationId: requestOperationId,
      sessionId: requestSessionId,
      threadId: requestThreadId,
    });
    logForwardState("parked_waiting_initialize_result");
    return;
  }
  if (meta?.method === "initialized" && relay.upstreamInitializedNotificationForwarded) {
    void appendCodexWsProxyDebug("client_to_upstream_rpc_forward_state", {
      relayId: relay.relayId,
      remote,
      endpoint,
      requestId,
      method: meta.method || "",
      id: meta.id,
      threadId: meta.threadId || relay.threadId || "",
      state: "dropped_duplicate_initialized",
      upstreamOpen: Boolean(relay.upstreamOpen),
      upstreamReadyState: Number(relay.upstreamWs?.readyState),
      pendingMessages: Array.isArray(relay.pendingToUpstream) ? relay.pendingToUpstream.length : 0,
    });
    return;
  }
  if (meta && (meta.method || meta.id !== null)) {
    // Bound here (after the cached-initialize early return above) so an initialize
    // answered from the relay cache never rebinds ownership away from a live turn.
    if (requestOperationId && requestSessionId && isCodexRelayIdentityBindingMethod(meta.method)) {
      relay.runnerWsLlmOperationId = requestOperationId;
      relay.runnerWsLlmSessionId = requestSessionId;
    }
    if (requestId && clientRequestRpcKey && relay.requestIdByRpcId instanceof Map) {
      relay.requestIdByRpcId.set(clientRequestRpcKey, requestId);
    }
    if (clientRequestRpcKey && relay.requestMethodByRpcId instanceof Map) {
      relay.requestMethodByRpcId.set(clientRequestRpcKey, String(meta.method || "").trim());
    }
    if (clientRequestRpcKey && relay.requestMetaByRpcId instanceof Map) {
      relay.requestMetaByRpcId.set(clientRequestRpcKey, {
        operationId: requestOperationId,
        sessionId: requestSessionId,
        threadId: requestThreadId,
      });
    }
    if (meta.threadId) {
      const allowSwitch = (
        meta.method === "thread/resume" ||
        meta.method === "turn/start" ||
        meta.method === "thread/start"
      );
      if (allowSwitch) {
        bindCodexRelayThreadMapping(relay, meta.threadId, { allowSwitch: true });
        cleanupNoClientRelaysForThread(meta.threadId, relay, `client_${meta.method}`);
      } else if (!relay.threadId && meta.method && meta.method !== "thread/read") {
        bindCodexRelayThreadMapping(relay, meta.threadId);
      }
    }
    answeredApproval = !meta.method && Number.isInteger(meta.id)
      ? relay.pendingApprovalRequestIds.delete(Number(meta.id))
      : false;
    handleCalendarClientTurnLifecycle(relay, meta, {
      ws: requestClientWs,
      operationId: requestOperationId,
      sessionId: requestSessionId,
      threadId: requestThreadId,
    });
    observeCodexCompactClientRpc(relay, meta);
    void appendCodexWsProxyDebug("client_to_upstream_rpc", {
      relayId: relay.relayId,
      remote,
      endpoint,
      requestId,
      method: meta.method || "",
      id: meta.id,
      hasError: meta.hasError,
      hasResult: meta.hasResult,
      errorCode: meta.errorCode,
      errorMessage: meta.errorMessage || "",
      threadId: meta.threadId || relay.threadId || "",
      threadStatus: meta.threadStatus || "",
      itemId: meta.itemId || "",
      itemType: meta.itemType || "",
      turnStartModel: meta.turnStartModel || "",
      turnStartEffort: meta.turnStartEffort || "",
      compactDebug: meta.compactDebug || "",
    });
  }
  if (!relay.upstreamOpen) {
    logForwardState("queued_waiting_upstream_open");
    if (meta?.method === "initialize" && Number.isInteger(meta.id)) {
      relay.upstreamInitializeRequested = true;
    }
    if (meta?.method === "initialized") {
      relay.upstreamInitializedNotificationForwarded = true;
    }
    relay.pendingToUpstream.push({ data, isBinary });
    if (answeredApproval && relay.pendingApprovalRequestIds.size === 0) {
      cleanupOrScheduleDetachedRelay(relay, "approval_answered");
    }
    return;
  }
  if (relay.upstreamWs.readyState !== WebSocket.OPEN) {
    if (answeredApproval) relay.pendingApprovalRequestIds.add(Number(meta.id));
    logForwardState("dropped_upstream_not_open");
    releaseCodexRelayRpcLease(relay, clientRequestRpcKey);
    return;
  }
  logForwardState("sent_to_upstream");
  if (meta?.method === "initialize" && Number.isInteger(meta.id)) {
    relay.upstreamInitializeRequested = true;
  }
  if (meta?.method === "initialized") {
    relay.upstreamInitializedNotificationForwarded = true;
  }
  try {
    relay.upstreamWs.send(data, { binary: isBinary });
  } catch (error) {
    releaseCodexRelayRpcLease(relay, clientRequestRpcKey);
    throw error;
  }
  if (answeredApproval && relay.pendingApprovalRequestIds.size === 0) {
    cleanupOrScheduleDetachedRelay(relay, "approval_answered");
  }
}

const runnerWebSocketOptions = {
  authenticate: (req) => runnerLoginHttp.authenticate(req),
  attachSocket: (ws, context) => runnerLoginService.attachSocket(ws, context),
  runnerWsPath: RUNNER_WS_PATH,
  runnerWsServer,
  streamTtsWsServer: wsServer,
  streamSttWsServer,
  appendDebug: appendCodexWsProxyDebug,
  logRequests: RUNNER_LOG_REQUESTS,
};
installRunnerWebSocketUpgradeHandler({ ...runnerWebSocketOptions, server });

async function initializeLlmFileRuntime() {
  try {
    const root = await resolveToolRoot("");
    console.log(
      `[llm-files] root=${root.relativeRoot}`
    );
  } catch (err) {
    console.warn(
      `[llm-files] initialization warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function initializeLlmRequestLogRuntime() {
  if (!LLM_REQUEST_LOG_ENABLED) return;
  try {
    await llmRequestLogWriter.initialize();
    console.log(
      `[llm-request-log] session=${path.relative(WORKSPACE_ROOT, llmRequestLogWriter.path)} maxFiles=${llmRequestLogWriter.maxFiles}`
    );
  } catch (err) {
    console.warn(
      `[llm-request-log] initialization warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function initializeClientAppLogRuntime() {
  try {
    await clientAppLogWriter.initialize();
    console.log(
      `[client-app-log] file=${path.relative(WORKSPACE_ROOT, clientAppLogWriter.path)} maxFiles=${clientAppLogWriter.maxFiles} sessionDiagDetail=${CLIENT_APP_LOG_SESSION_DIAG_DETAIL_ENABLED ? "on" : "off"}`
    );
  } catch (err) {
    console.warn(
      `[client-app-log] initialization warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function initializeAcpSessionStoreRuntime() {
  if (!SESSION_ROOT_BINDING_ENABLED) return;
  try {
    const stats = await getAcpSessionStoreStats();
    console.log(
      `[session-store] file=${path.relative(WORKSPACE_ROOT, ACP_SESSION_STORE_PATH)} sessions=${stats.sessions} directories=${stats.directories}`
    );
  } catch (err) {
    console.warn(
      `[session-store] initialization warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function initializeCliSessionIndexRuntime() {
  try {
    const stats = await getCliSessionIndexStats();
    console.log(
      `[cli-session-index] file=${path.relative(WORKSPACE_ROOT, CLI_SESSION_INDEX_PATH)} entries=${stats.entries} sessionsDir=${CODEX_CLI_SESSIONS_DIR}`
    );
  } catch (err) {
    console.warn(
      `[cli-session-index] initialization warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function initializeTtsMediaRuntime() {
  try {
    await ensureTtsMediaDir();
    const files = await fs.readdir(TTS_MEDIA_DIR).catch(() => []);
    for (const name of files) {
      const filePath = path.join(TTS_MEDIA_DIR, name);
      try {
        await fs.unlink(filePath);
      } catch {}
    }
    ensureTtsMediaSweepTimer();
    console.log(
      `[tts-media] dir=${path.relative(WORKSPACE_ROOT, TTS_MEDIA_DIR)} ttlMs=${TTS_MEDIA_TTL_MS} maxEntries=${TTS_MEDIA_MAX_ENTRIES}`
    );
  } catch (err) {
    console.warn(
      `[tts-media] initialization warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function initializeCodexWsDebugRuntime() {
  try {
    await codexWsProxyDebugLogWriter.initialize();
    console.log(
      `[codex-ws-debug] file=${path.relative(WORKSPACE_ROOT, codexWsProxyDebugLogWriter.path)} bufferMax=${CODEX_WS_PROXY_DEBUG_BUFFER_MAX} maxFiles=${codexWsProxyDebugLogWriter.maxFiles}`
    );
  } catch (err) {
    console.warn(
      `[codex-ws-debug] initialization warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

if (!RUNNER_SKIP_SERVER_START) {
  let stopRequested = false;
  let localHttpsServer = null;
  let shutdown = null;
  const shutdownRuntime = () => {
    if (shutdown) return shutdown;
    stopRequested = true;
    runnerRestart.close();
    browserControlService.close();
    callerIdHttpHandler.close();
    server.close(); localHttpsServer?.close();
    server.closeAllConnections(); localHttpsServer?.closeAllConnections();
    codexScheduleService.stop(); codexAuthService.markUnready();
    const authenticationShutdown = runnerLoginService.close().finally(() => controlListener?.close());
    const agentsShutdown = legacyOrchestratorRuntime.shutdown()
      .then(() => codexAuthService.shutdown())
      .catch(() => {})
      .finally(() => releaseCodexAuthOwnerLock())
      .finally(() => agentRuntime.close());
    shutdown = Promise.allSettled([authenticationShutdown, agentsShutdown]).then(() => {});
    return shutdown;
  };
  const stopAgentsForSignal = (signal) => { void shutdownRuntime().finally(() => process.kill(process.pid, signal)); };
  process.once("SIGTERM", () => stopAgentsForSignal("SIGTERM"));
  process.once("SIGINT", () => stopAgentsForSignal("SIGINT"));
  void (async () => {
    let localTlsConfig;
    try {
      localTlsConfig = resolveLocalRunnerTlsConfig();
      if (localTlsConfig) {
        localHttpsServer = https.createServer(loadLocalRunnerTls(localTlsConfig), runnerLoginHttp.wrap(handleRunnerRequest));
        installRunnerWebSocketUpgradeHandler({ ...runnerWebSocketOptions, server: localHttpsServer });
      }
    } catch (error) {
      console.error(`[local-tls] startup stopped: ${errorMessage(error)}`);
      process.exitCode = 1;
      await shutdownRuntime();
      return;
    }
    try {
      await googleCloudService.initialize();
      await googleCloudUsageLedger.initialize();
    } catch {
      console.error("[google-cloud] credential or usage storage validation failed; runner startup stopped");
      process.exitCode = 1;
      await shutdownRuntime();
      return;
    }
    void initializeLlmRequestLogRuntime();
    void initializeClientAppLogRuntime();
    void initializeLlmFileRuntime();
    void initializeAcpSessionStoreRuntime();
    void initializeCliSessionIndexRuntime();
    void initializeTtsMediaRuntime();
    void initializeCodexWsDebugRuntime();
    try {
      codexAuthOwnerLockRelease = await codexAuthService.acquireOwnerLock();
      if (stopRequested) {
        await releaseCodexAuthOwnerLock();
        return;
      }
      await codexAuthRuntime.initialize();
    } catch {
      codexAuthService.markUnready();
      console.warn("[codex-auth] initialization unavailable; auth management is unready");
    }
    await removeLegacyLocationStore({
      defaultPath: path.resolve(WORKSPACE_ROOT, "private_runner/logs/location_schedules.json"),
      configuredPath: LEGACY_LOCATION_SCHEDULE_STORE_PATH,
      protectedPaths: [
        CODEX_SCHEDULE_DEFINITIONS_PATH,
        CODEX_SCHEDULE_RUNTIME_PATH,
        PUSH_DEVICE_STORE_PATH,
        CLIENT_STATE_STORE_PATH,
        SKIA_BOARD_STORE_PATH,
        ALARM_STORE_PATH,
      ],
    }).catch((error) => {
      console.warn(`[location-schedule] cleanup failed: ${errorMessage(error)}`);
    });
    await codexScheduleService.start().catch((error) => {
      console.warn(`[codex-schedule] initialization failed: ${errorMessage(error)}`);
    });
    if (stopRequested) {
      await releaseCodexAuthOwnerLock();
      return;
    }
    const listenerError = (error) => {
      if (stopRequested) return;
      console.error(`[runner] listener failed: ${error.code || "unknown"}; stopping both listeners`);
      stopAgentsForSignal("SIGTERM");
    };
    server.on("error", listenerError);
    if (localHttpsServer) {
      localHttpsServer.on("error", listenerError);
      localHttpsServer.listen(localTlsConfig.port, "0.0.0.0", () => {
        console.log(`private runner LAN listening on ${localTlsConfig.url}`);
      });
    }
    try {
      const logs = await fs.realpath(path.resolve("private_runner/logs"));
      const stat = await fs.stat(logs);
      if (stat.uid !== process.getuid()) throw new Error("runner_control_directory_owner");
      await fs.chmod(logs, 0o700);
      controlListener = await startRunnerControlListener({ directory: logs, socketPath: process.env.RUNNER_CONTROL_SOCKET,
        handler: runnerLoginHttp.wrap(handleRunnerRequest, { local: true }),
        installWebSocket: (controlServer) => installRunnerWebSocketUpgradeHandler({ ...runnerWebSocketOptions, server: controlServer,
          authenticate: (req) => runnerLoginHttp.authenticate(req, true) }),
      });
      controlListener.server.on("error", listenerError);
    } catch { console.error("[runner-login] control listener unavailable; stopping"); stopAgentsForSignal("SIGTERM"); return; }
    server.listen(PORT, HOST, () => {
      console.log(
        `private runner server listening on http://${HOST}:${PORT} (mode=${
          RUNNER_MOCK ? "mock" : OPENAI_CODEX_PROVIDER
        })`
      );
    });
  })();
}

export const __TESTING__ = {
  maintainRuntimeStorage, mediaService, clientAppLogWriter, llmRequestLogWriter, codexWsProxyDebugLogWriter,
  appendLlmRequestLog, appendCodexWsProxyDebug,
  server,
  macosSttLog,
  HOST,
  handleRunnerRequest: authenticatedRunnerRequest,
  handleBusinessRequest: handleRunnerRequest,
  createAuthenticatedHandler: (service) => createRunnerLoginHttp({ service }).wrap(handleRunnerRequest),
  runnerLoginService,
  resolvePublicBaseUrl,
  codexAuthService,
  codexAuthRuntime,
  codexUsageService,
  createCodexRpcClient,
  RUNNER_TOKEN,
  buildCodexStatusFromWham,
  pushDeviceStore,
  apnsClient,
  pushSummarizer,
  codexScheduleService,
  skiaBoardService,
  skiaBoardIngest,
  turnCompletionNotifier,
  derivePushDirectoryTitle,
  codexWsRelaysById,
  rawSessionChildren,
  CODEX_WS_RELAY_MAX_ACTIVE,
  startScheduledCodexTurn,
  scheduledVoiceApprovals,
  attachClientToCodexRelay,
  forwardCodexRelayClientData,
  parseCodexRpcMeta,
  codexRpcIdKey,
  terminateCalendarRequest,
  removeClientFromRelay,
  runnerInitiatedCalendarResponse,
  shouldReplayCodexRelayEvent,
  isCodexRelayThreadMismatch,
  handleCodexRelayUpstreamMessage,
  attachCodexRelayUpstreamHandlers,
  cleanupOrScheduleDetachedRelay,
  cleanupCodexRelay,
  cleanupNoClientRelaysForThread,
  ensureCodexRelayCapacity,
  createCodexRelayContext,
  pickBestRelayForThread,
  runnerWsServer,
  runnerRestart,
  voiceContextService,
  consultationService,
  broadcastConsultationChanged,
  broadcastConsultationProgress,
  broadcastConsultationSpeech,
  iCloudCalendarService,
  googleCloudService,
  broadcastVoiceChecklistChanged,
  listLlmDirectories,
  resolveToolRoot,
  resolveCanonicalDirectoryIdentity,
  resolveCliSessionEntryExecutionCwd,
  WORKSPACE_ROOT,
  resolvePathWithinToolRoot,
  resolveWorkspaceShellScriptTarget,
  startWorkspaceShellScript,
  listWorkspaceShellScriptJobs,
  resolveClientFilePath,
  getClientMediaMimeType,
  buildInlineContentDisposition,
  runListDirTool,
  runFindFilesTool,
  runSearchTextTool,
  runReadFileTool,
  runReadFileRangeTool,
  runApplyPatchTool,
  runTestsTool,
  runCommandSandboxedTool,
  runGitDiffTool,
  extractYouTubeVideoIdsFromToolResult,
  parseHttpBearerToken: runnerBearerToken,
  runCodexStream,
  executeLlmFileToolCall,
  appendAppConversationToCliRollout,
  listLlmSessions,
  listLlmSessionMessages,
  parseRunnerWsEnvelope,
  runnerWsErrorEnvelope,
  countRunnerWsConnectionsForClient,
  runnerWsLlmRelayKeyCandidates,
  resolveRunnerWsLlmRelayKey,
  runnerWsLlmRelayIdentities,
  resolveRunnerWsTtsApprovalTargetJobId,
  rememberRunnerWsTtsOperationJob,
  resolveRunnerWsTtsOperationJob,
  sweepRunnerWsTtsOperationJobs,
  startLlmStreamJob,
  sanitizeTtsInputText,
  createVoiceTurnSpeech,
  fetchTtsWithTimeout,
  STREAM_TTS_MAX_CHARS,
  TTS_FETCH_TIMEOUT_MS,
};
