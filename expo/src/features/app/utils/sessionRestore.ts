import type {
  ConversationMessage,
  HistoryEntry,
  LlmSessionMessage,
} from "../types/appTypes";
import type { RunnerSessionMessagesResult } from "../hooks/useLlmSessionExplorer";
import { parseLlmSessionMessageRole } from "./llmSession";
import { isCommandExecutionMessage } from "./sessionRuntimeStatus";
import { codexItemMessageId } from "./codexItemMessageId";
import { normalizeModelRef, parseModelRef, parseReasoningEffort, type ReasoningEffort } from "./settingsParsers";

type ModelOptionLike = {
  modelId: string;
  backendId?: string;
  label: string;
};

type BuildRestoredSessionStateArgs = {
  restored: RunnerSessionMessagesResult;
  modelOptions: readonly ModelOptionLike[];
  modelRef: string;
  reasoningEffort: ReasoningEffort;
  prevEffectiveSessionId: string;
  nextSessionId: string;
};

type AdoptRestoredSessionDirectoryArgs = {
  directory: string;
  resolvedSessionId: string;
  nextSessionId: string;
  llmSessionDirectoryRef: { current: string };
  setReplyDebug: (updater: (prev: string) => string) => void;
  rememberKnownCodexThreadId: (threadIdRaw: unknown) => void;
};

export type RestoredSessionState = {
  nextBackendId: string;
  restoredMessages: LlmSessionMessage[];
  nextConversation: ConversationMessage[];
  nextHistory: HistoryEntry[];
  effectiveContextUsedPct: number | null;
  nextModelRef: string;
  nextReasoningEffort: ReasoningEffort;
  modelChanged: boolean;
  thinkChanged: boolean;
  sessionSwitchToastText: string;
};

function isCompactSlashAssistantMessage(message: ConversationMessage | undefined) {
  if (message?.role !== "assistant") return false;
  const detail = message.llmStatusDetail?.trim();
  return detail === "slash command running: /compact" || detail === "slash command: /compact";
}

export function mergeLocalCompactSlashMessages(
  restoredConversation: ConversationMessage[],
  localConversation: ConversationMessage[]
) {
  const firstCompact = localConversation.findIndex(isCompactSlashAssistantMessage);
  if (firstCompact < 0) return restoredConversation;

  const merged = [...restoredConversation];
  const restoredById = new Map(restoredConversation.map((row, index) => [row.id, index]));
  let position = merged.length;
  let nextSend = position;
  for (let i = localConversation.length - 1; i >= firstCompact; i -= 1) {
    const message = localConversation[i];
    // Without persistent IDs or timestamps, match repeated sends from the end.
    if (message.role === "user") {
      for (let j = nextSend - 1; j >= 0; j -= 1) {
        if (merged[j].role === "user" && merged[j].content.trim() === message.content.trim()) {
          nextSend = j;
          break;
        }
      }
      continue;
    }
    if (!isCompactSlashAssistantMessage(message)) continue;

    // Completion may be later than the queued turn. Insert the whole command
    // at its start, without reordering any of the Runner's messages.
    const end = i + 1;
    while (isCompactSlashAssistantMessage(localConversation[i - 1])) i -= 1;
    const command = localConversation[i - 1];
    if (command?.role !== "user" || command.content.trim() !== "/compact") continue;
    i -= 1;
    const existing = merged.findIndex((row, index) => index < position && (
      row.id === command.id || (row.role === "user" && row.content.trim() === "/compact" && row.at === command.at)
    ));
    if (existing >= 0) {
      position = existing;
      nextSend = position;
      continue;
    }
    // Adjacent IDs survive refreshes even when identical prompts have been
    // added or are still missing. Local sends can also acquire new server IDs.
    const nextIndex = restoredById.get(localConversation[end]?.id);
    const previousIndex = restoredById.get(localConversation[i - 1]?.id);
    if (nextIndex !== undefined) {
      position = nextIndex;
    } else if (previousIndex !== undefined) {
      position = previousIndex + 1;
    } else {
      const startedAt = Date.parse(command.at || "");
      const later = merged.findIndex((row, index) => index < position && Date.parse(row.at || "") > startedAt);
      if (later >= 0) position = later;
      const matchedEarlier = Date.parse(merged[nextSend]?.at || "") < startedAt;
      if (!matchedEarlier) position = Math.min(position, nextSend);
    }
    merged.splice(position, 0, ...localConversation.slice(i, end));
    nextSend = position;
  }
  return merged;
}

export function clampContextUsedPct(raw: unknown): number | null {
  // Number(null) and Number("") are 0, so guard "no value" explicitly:
  // an unfetched context usage must stay null instead of becoming 0%.
  if (raw === null || raw === undefined || raw === "") return null;
  if (!Number.isFinite(Number(raw))) return null;
  return Math.max(0, Math.min(100, Math.round(Number(raw))));
}

export function buildRestoredSessionState({
  restored,
  modelOptions,
  modelRef,
  reasoningEffort,
  prevEffectiveSessionId,
  nextSessionId,
}: BuildRestoredSessionStateArgs): RestoredSessionState {
  const restoredMessages: LlmSessionMessage[] = [];
  const nextConversation: ConversationMessage[] = [];
  const seenIds = new Set<string>();
  for (const [index, item] of restored.messages.entries()) {
    const role = parseLlmSessionMessageRole(item.role);
    const content = String(item.content || "").trim();
    if (!role || (!content && !item.commandExecution && !item.images?.length)) continue;
    const message = {
      role,
      content,
      at: String(item.at || "").trim(),
      ...(item.outputTokens !== undefined ? { outputTokens: item.outputTokens } : {}),
      ...(item.commandExecution ? { commandExecution: item.commandExecution } : {}),
    };
    // Image-only rows belong in the conversation without consuming the pending transcript.
    if (content || item.commandExecution) restoredMessages.push(message);
    const stableId = item.itemId ? codexItemMessageId(nextSessionId, item.itemId) : "";
    const id = stableId && !seenIds.has(stableId)
      ? stableId
      : `restored-${nextSessionId}-${index}-${role}`;
    seenIds.add(id);
    nextConversation.push({
      ...message,
      id,
      itemId: item.itemId,
      ...(item.images?.length ? { images: item.images } : {}),
      ...(item.mediaIdentity ? { mediaIdentity: item.mediaIdentity, mediaSnapshotRevision: item.mediaSnapshotRevision } : {}),
      ...(item.kind ? { kind: item.kind } : {}),
      inheritedFromParent: item.inheritedFromParent === true || undefined,
      ...(item.questions?.length ? { questions: item.questions } : {}),
    });
  }
  const nextHistory = buildHistoryFromSessionMessages(restoredMessages);
  const effectiveContextUsedPct = clampContextUsedPct(restored.contextUsedPct);
  const nextBackendId = String(restored.backendId || "codex").trim() || "codex";
  const nextModelRef = restored.modelRef
    ? parseModelRef(restored.modelRef, modelOptions, modelRef)
    : modelRef;
  const nextReasoningEffort = restored.reasoningEffort
    ? parseReasoningEffort(restored.reasoningEffort, reasoningEffort)
    : reasoningEffort;
  const modelChanged = nextModelRef !== modelRef;
  const thinkChanged = nextReasoningEffort !== reasoningEffort;
  let sessionSwitchToastText = "";
  if (prevEffectiveSessionId && prevEffectiveSessionId !== nextSessionId && (modelChanged || thinkChanged)) {
    sessionSwitchToastText = (
      `${modelLabelForToast(modelRef, modelOptions)} ${reasoningEffort} → ` +
      `${modelLabelForToast(nextModelRef, modelOptions, nextBackendId)} ${nextReasoningEffort}`
    );
  }
  return {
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
  };
}

export function adoptRestoredSessionDirectory({
  directory,
  resolvedSessionId,
  nextSessionId,
  llmSessionDirectoryRef,
  setReplyDebug,
  rememberKnownCodexThreadId,
}: AdoptRestoredSessionDirectoryArgs) {
  llmSessionDirectoryRef.current = directory;
  setReplyDebug((prev) => (
    prev
      ? `${prev} | session_restore_directory_adopted directory=${directory} session=${resolvedSessionId}`
      : `session_restore_directory_adopted directory=${directory} session=${resolvedSessionId}`
  ));
  rememberKnownCodexThreadId(nextSessionId);
  rememberKnownCodexThreadId(resolvedSessionId);
}

export function buildHistoryFromSessionMessages(messages: LlmSessionMessage[]) {
  const nextHistoryChronological: HistoryEntry[] = [];
  let latestUserText = "";
  for (const message of messages) {
    if (isCommandExecutionMessage(message)) continue;
    if (message.role === "user") {
      latestUserText = String(message.content || "").trim();
      continue;
    }
    if (message.role !== "assistant") continue;
    const createdDate = new Date(String(message.at || "").trim());
    nextHistoryChronological.push({
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      createdAt: Number.isFinite(createdDate.getTime())
        ? createdDate.toLocaleTimeString()
        : new Date().toLocaleTimeString(),
      transcript: latestUserText,
      reply: String(message.content || "").trim(),
    });
    latestUserText = "";
  }
  return nextHistoryChronological.reverse();
}

export function modelLabelForToast(modelRefRaw: unknown, modelOptions: readonly ModelOptionLike[], backendIdRaw?: unknown) {
  const normalized = normalizeModelRef(modelRefRaw);
  const backendId = String(backendIdRaw || "").trim();
  if (!normalized) return "(default)";
  const matched = modelOptions.find((item) => item.modelId === normalized && (!backendId || item.backendId === backendId));
  return matched?.label || normalized;
}
