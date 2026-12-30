import { useCallback } from "react";
import type {
  ConversationMessage,
  ReplyRequestSessionSnapshot,
  SttMessageMeta,
} from "../types/appTypes";

type AppendSlashCommandResultOptions = {
  sttMeta?: SttMessageMeta;
  panelId?: string;
  sessionSnapshot?: ReplyRequestSessionSnapshot;
  contextUsedPct?: number | null;
};

const runningSlashCommandDetail = (commandText: string) => `slash command running: ${commandText}`;
const completedSlashCommandDetail = (commandText: string) => `slash command: ${commandText}`;
const slashCommandConversationId = (options?: AppendSlashCommandResultOptions) => (
  String(options?.panelId || "").trim()
);
const slashCommandSessionId = (options?: AppendSlashCommandResultOptions) => (
  options?.sessionSnapshot?.sessionId || options?.sessionSnapshot?.threadId
);
const slashCommandMessageOptions = (
  commandText: string,
  status: "model_processing" | "completed"
) => ({
  llmStatus: status === "model_processing" && commandText === "/compact" ? "completed" : status,
  llmStatusDetail: status === "model_processing"
    ? runningSlashCommandDetail(commandText)
    : completedSlashCommandDetail(commandText),
  llmElapsedMs: 0,
});

type UseSlashCommandResultAppenderArgs = {
  buildConversationMessage: (
    role: "user" | "assistant",
    content: string,
    options?: Partial<ConversationMessage>
  ) => ConversationMessage;
  getConversationMessages: (conversationId: string) => ConversationMessage[];
  getConversationMessagesBySessionId?: (sessionId: string) => ConversationMessage[];
  setConversationMessages: (
    conversationId: string,
    messages: ConversationMessage[],
    options?: { contextUsedPct?: number | null; isResponding?: boolean; sessionId?: string }
  ) => void;
};

export function useSlashCommandResultAppender({
  buildConversationMessage,
  getConversationMessages,
  getConversationMessagesBySessionId,
  setConversationMessages,
}: UseSlashCommandResultAppenderArgs) {
  const appendSlashCommandMessage = useCallback((
    commandText: string,
    assistantText: string,
    status: "model_processing" | "completed",
    options?: AppendSlashCommandResultOptions
  ) => {
    const conversationId = slashCommandConversationId(options);
    const sessionId = String(slashCommandSessionId(options) || "").trim();
    const sessionMessages = sessionId && getConversationMessagesBySessionId
      ? getConversationMessagesBySessionId(sessionId)
      : [];
    const currentMessages = sessionMessages.length > 0
      ? sessionMessages
      : getConversationMessages(conversationId);
    // A queued send can already be visible when the command finishes.
    let runningIndex = -1;
    for (let i = currentMessages.length - 1; i > 0; i -= 1) {
      const message = currentMessages[i];
      if (message.role !== "assistant") continue;
      if (message.llmStatusDetail === completedSlashCommandDetail(commandText)) break;
      if (message.llmStatusDetail === runningSlashCommandDetail(commandText)
        && currentMessages[i - 1].role === "user" && currentMessages[i - 1].content === commandText) {
        runningIndex = i;
        break;
      }
    }
    if (status === "model_processing" && runningIndex >= 0) {
      setConversationMessages(conversationId, currentMessages, { isResponding: true, sessionId });
      return;
    }
    const messages = [...currentMessages];
    if (runningIndex < 0) {
      messages.push(buildConversationMessage("user", commandText, { sttMeta: options?.sttMeta }));
    }
    const insertAt = runningIndex < 0 ? messages.length : runningIndex + 1;
    messages.splice(insertAt, 0, buildConversationMessage("assistant", assistantText, slashCommandMessageOptions(
      commandText,
      status
    )));
    setConversationMessages(conversationId, messages, {
      contextUsedPct: options?.contextUsedPct,
      isResponding: insertAt < currentMessages.length ? undefined : status === "model_processing",
      sessionId,
    });
  }, [
    buildConversationMessage,
    getConversationMessages,
    getConversationMessagesBySessionId,
    setConversationMessages,
  ]);

  const appendSlashCommandResult = useCallback((
    commandText: string,
    assistantText: string,
    options?: AppendSlashCommandResultOptions
  ) => {
    appendSlashCommandMessage(commandText, assistantText, "completed", options);
  }, [appendSlashCommandMessage]);

  const appendSlashCommandProgress = useCallback((
    commandText: string,
    assistantText: string,
    options?: AppendSlashCommandResultOptions
  ) => {
    appendSlashCommandMessage(commandText, assistantText, "model_processing", options);
  }, [appendSlashCommandMessage]);

  return {
    appendSlashCommandResult,
    appendSlashCommandProgress,
  };
}
