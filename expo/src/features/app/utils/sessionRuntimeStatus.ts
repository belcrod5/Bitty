import type { ConversationMessage } from "../types/appTypes";
import type { CodexCommandExecutionInfo } from "../../codex/client/types";
import { codexItemMessageId } from "./codexItemMessageId";
import { extractCommandText, extractUserMessageText } from "../../codex/client/helpers";

export function isCommandExecutionMessage(
  message: { commandExecution?: CodexCommandExecutionInfo } | null | undefined
): boolean {
  return !!message?.commandExecution;
}

export function findLatestAssistantMessageIndex(
  messages: readonly { role: string; commandExecution?: CodexCommandExecutionInfo }[]
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "assistant") continue;
    if (isCommandExecutionMessage(message)) continue;
    return index;
  }
  return -1;
}

export function settleRunningCommandExecution(
  commandExecution: CodexCommandExecutionInfo,
  settledLlmStatus: string
): CodexCommandExecutionInfo {
  if (commandExecution.status !== "running") return commandExecution;
  return {
    ...commandExecution,
    status: settledLlmStatus === "error" ? "failed" : "completed",
  };
}

// The Runner accepts only the latest question. A later user message closes it even after a reload.
export function selectableQuestionMessage(
  messages: readonly ConversationMessage[],
  pending?: { threadId: string; itemId: string },
): ConversationMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === "user") return;
    if (!message.questions?.length || message.inheritedFromParent) continue;
    if (pending && message.itemId !== pending.itemId && message.id !== codexItemMessageId(pending.threadId, pending.itemId)) return;
    return message;
  }
}

export function appendQuestionReply<T extends { id: string }>(
  messages: T[],
  threadId: string,
  item: { id?: string },
  buildMessage: (role: "user", content: string, extra: { itemId: string }) => T,
): T[] {
  const itemId = String(item.id || "").trim();
  const text = extractUserMessageText(item);
  if (!threadId || !itemId || !text) return messages;
  const id = codexItemMessageId(threadId, itemId);
  if (messages.some((message) => message.id === id)) return messages;
  return [...messages, { ...buildMessage("user", text, { itemId }), id }];
}

export function upsertCommandExecutionMessage<T extends {
  id: string;
  commandExecution?: CodexCommandExecutionInfo;
}>(
  messages: readonly T[],
  itemRaw: unknown,
  phase: "started" | "completed",
  messageId: string,
  buildMessage: (commandExecution: CodexCommandExecutionInfo) => T,
): T[] {
  const item = itemRaw && typeof itemRaw === "object" ? itemRaw as Record<string, unknown> : {};
  const existing = messages.find((message) => String(message.id || "") === messageId);
  const command = extractCommandText(item.command) || existing?.commandExecution?.command || "";
  if (!messageId || !command) return [...messages];
  const rawStatus = String(item.status || "").trim().toLowerCase();
  const rawExitCode = item.exitCode ?? item.exit_code;
  const exitCode = rawExitCode === null || rawExitCode === undefined
    ? null
    : Number(rawExitCode);
  const commandExecution: CodexCommandExecutionInfo = {
    command,
    status: phase === "started"
      ? "running"
      : (["failed", "declined", "cancelled", "canceled"].includes(rawStatus) ||
        (Number.isFinite(exitCode) && exitCode !== 0) ? "failed" : "completed"),
    exitCode: Number.isFinite(exitCode) ? exitCode : null,
  };
  const nextMessage = existing
    ? { ...existing, commandExecution }
    : { ...buildMessage(commandExecution), id: messageId };
  if (!existing) return [...messages, nextMessage];
  return messages.map((message) => String(message.id || "") === messageId ? nextMessage : message);
}

export function parseIsoTimestampMs(raw: unknown): number | null {
  const text = String(raw || "").trim();
  if (!text) return null;
  const ms = new Date(text).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function summarizeExecutionReasonFromStatus(
  hasRunningTurn: boolean,
  hasPendingAssistant: boolean,
  restoredInFlight: boolean,
  runningTurnSummary: string,
  runningTurnStatus: string,
  latestToolLabel?: string,
): { reasonLabel: string; reasonDetail: string } {
  if (restoredInFlight) {
    return {
      reasonLabel: "実行中",
      reasonDetail: "復帰処理中",
    };
  }
  if (runningTurnSummary) {
    const detailParts = [
      latestToolLabel ? `実行中: ${latestToolLabel}` : "",
      runningTurnStatus ? `status=${runningTurnStatus}` : "",
    ].filter(Boolean);
    return {
      reasonLabel: runningTurnSummary,
      reasonDetail: detailParts.length > 0 ? detailParts.join(" / ") : runningTurnSummary,
    };
  }
  if (hasPendingAssistant) {
    return {
      reasonLabel: "応答待ち",
      reasonDetail: "assistant未到着",
    };
  }
  if (hasRunningTurn) {
    return {
      reasonLabel: "実行中",
      reasonDetail: runningTurnStatus ? `status=${runningTurnStatus}` : "turn継続中",
    };
  }
  return {
    reasonLabel: "実行中",
    reasonDetail: "",
  };
}

export function summarizeStalePendingAssistantReason() {
  return {
    reasonLabel: "状態不明",
    reasonDetail: "assistant未到着（長時間更新なし）",
  };
}

export function inferLatestToolLabelFromAssistantMessages(messages: ConversationMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const item = messages[i];
    if (item.role !== "assistant") continue;
    const content = String(item.content || "").trim();
    const toolMatch = content.match(/^tool\s*:\s*(.+)$/i);
    if (toolMatch) {
      const label = String(toolMatch[1] || "").trim().split(/\s+/)[0] || "";
      if (label) return label;
    }
    const toolCompactMatch = content.match(/^tool:([^\s]+)/i);
    if (toolCompactMatch) {
      const label = String(toolCompactMatch[1] || "").trim();
      if (label) return label;
    }
  }
  return "";
}

export function hasPendingAssistantReplyInConversation(messagesRaw: unknown) {
  const messages = Array.isArray(messagesRaw) ? messagesRaw : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const item = messages[i] as ConversationMessage;
    if (!item || typeof item !== "object") continue;
    if (isCommandExecutionMessage(item)) continue;
    return item.role === "user";
  }
  return false;
}
