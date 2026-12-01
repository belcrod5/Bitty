import type { MediaSend } from "../../agent/media";
import { createContext, useContext, type ReactNode } from "react";
import type {
  ConversationMessage,
  SessionExecutionFact,
} from "../types/appTypes";
import type {
  DirectoryPickerEntry,
  LlmSessionSource,
} from "../hooks/useLlmSessionExplorer";
import type {
  DirectoryMarkerColor,
  DirectorySessionSyncReason,
  DirectorySessionSyncState,
  DirectorySessionTreeState,
  RegisteredDirectoryEntry,
} from "../types/directorySessions";

export type ConversationContextValue = {
  conversationMessages: ConversationMessage[];
  llmSessionRestoreLoading: boolean;
  selectedSessionExecutionFact: SessionExecutionFact | null;
  selectedThreadStatusType: string;
  selectedSessionWaitingApproval: boolean;
  waitingApprovalResumeLoading: boolean;
  waitingApprovalResumeStatusText: string;
  directorySelectOpen: boolean;
  selectedDirectoryLabel: string;
  directoryExplorerPathLabel: string;
  directoryExplorerHasParent: boolean;
  directoryExplorerLoading: boolean;
  directoryExplorerError: string;
  directoryExplorerEntries: DirectoryPickerEntry[];
  llmSessionRestoreError: string;
  registeredDirectories: RegisteredDirectoryEntry[];
  directorySessionsById: Record<string, DirectorySessionTreeState>;
  directorySessionSync: DirectorySessionSyncState;
  sessionTitleOverridesById: Record<string, string>;
  sessionNotesById: Record<string, string>;
  saveSessionNote: (backendId: string, sessionId: string, note: string, expectedNote: string, scopeId: string) => Promise<void>;
  sessionMarkerColorsById: Record<string, DirectoryMarkerColor>;
  selectedLlmSessionId: string;
  selectedLlmSessionMaterialized: boolean;
  hasSelectedDirectory: boolean;
  selectedDirectoryDisplayName: string;
  selectedSessionMarkerColor: DirectoryMarkerColor;
  selectedSessionTitle: string;
  selectedDirectoryPath: string;
  reply: string;
  transcript: string;
  systemPrompt: string;
  canSend: boolean;
  replyLoading: boolean;
  startNewSession: (params?: { directory?: string }) => void;
  setDirectorySelectOpen: (open: boolean) => void;
  goDirectoryParent: () => void;
  goDirectoryRoot: () => void;
  selectCurrentDirectory: () => void;
  openDirectoryEntry: (path: string) => void;
  formatSessionUpdatedAt: (updatedAt: string) => string;
  ensureRegisteredDirectorySessions: (reason: DirectorySessionSyncReason) => Promise<void>;
  refreshRegisteredDirectorySessions: (reason: DirectorySessionSyncReason) => Promise<void>;
  loadSessionChildren: (
    sessionId: string,
    directory: string
  ) => Promise<void>;
  watchSessionChildren: (
    sessionIds: string[],
    directory: string
  ) => () => void;
  openSessionHistoryEntry: (params: {
    backendId: string;
    sessionId: string;
    source: LlmSessionSource;
    directory: string;
  }) => void;
  markSessionRead: (
    sessionId: string,
    source: LlmSessionSource,
    directory: string,
    backendId: string
  ) => void;
  markSelectedSessionUnread: () => void;
  reloadSelectedSession: () => void;
  resumeWaitingApprovalSession: () => void;
  renameSelectedDirectory: (nextDisplayName: string) => void;
  renameSelectedSessionTitle: (nextTitle: string) => void;
  selectSelectedSessionMarkerColor: (nextMarkerColor: DirectoryMarkerColor) => void;
  removeSelectedDirectory: () => void;
  renameDirectoryForPath: (directoryPath: string, nextDisplayName: string) => void;
  renameSessionTitleForSession: (sessionId: string, nextTitle: string, backendId?: string) => void;
  selectSessionMarkerColorForSession: (sessionId: string, nextMarkerColor: DirectoryMarkerColor, backendId?: string) => void;
  removeDirectoryForPath: (directoryPath: string) => void;
  markSessionReadManually: (params: {
    backendId: string;
    sessionId: string;
    source: LlmSessionSource;
    directory: string;
  }) => void;
  markSessionUnread: (params: {
    backendId: string;
    sessionId: string;
    source: LlmSessionSource;
    directory: string;
  }) => void;
  showChatBottomToast: (role: "user" | "assistant", rawText: string) => void;
  setTranscript: (value: string) => void;
  setSystemPrompt: (value: string) => void;
  sendReplyRequest: () => void;
  sendReplyTranscript: (transcript?: string, options?: { onAccepted?: () => void; onNativeAccepted?: () => void; media?: MediaSend }) => Promise<void>;
  sendReplyRequestForPanelWithTranscript: (panelId: string, transcript: string) => Promise<void>;
  sendReplyTranscriptForPanel: (
    panelId: string,
    transcript?: string,
    options?: { onAccepted?: () => void; onNativeAccepted?: () => void; media?: MediaSend }
  ) => Promise<void>;
  cancelReplyRequestForPanel: (panelId: string, threadId: string) => void;
  cancelCodexQueuedTurnForMessage: (params: {
    queuedTurnId: string;
    messageId: string;
    panelId?: string;
  }) => Promise<void>;
  logSessionDiag: (
    event: string,
    payload?: Record<string, unknown>,
    options?: { throttleMs?: number; throttleKey?: string; detailed?: boolean }
  ) => void;
};

const ConversationContext = createContext<ConversationContextValue | null>(null);

type ConversationProviderProps = {
  value: ConversationContextValue;
  children: ReactNode;
};

export function ConversationProvider({ value, children }: ConversationProviderProps) {
  return <ConversationContext.Provider value={value}>{children}</ConversationContext.Provider>;
}

export function useConversation() {
  const context = useContext(ConversationContext);
  if (!context) {
    throw new Error("useConversation must be used within ConversationProvider");
  }
  return context;
}
