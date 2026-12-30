import { parseDirectoryMarkerColor } from "../types/directorySessions";
import type { PanelRuntimeSnapshot } from "../contexts/PanelRuntimeStoreContext";
import type { ConversationMessage } from "../types/appTypes";
import { deriveSessionExecutionStatusType } from "./sessionExecutionStatus";
import { normalizeModelRef } from "./settingsParsers";

export type PanelRuntimeSnapshotPatch = Partial<Omit<PanelRuntimeSnapshot, "conversationMessages">> & {
  conversationMessages?: ConversationMessage[];
};

export function normalizeRuntimePanelId(panelIdRaw: unknown) {
  const panelId = String(panelIdRaw || "").trim();
  return !panelId || panelId === "main" ? "" : panelId;
}

export function cloneConversationMessages(messages: ConversationMessage[]): ConversationMessage[] {
  return messages.map((message) => ({
    ...message,
    youtubeVideoIds: Array.isArray(message.youtubeVideoIds) ? [...message.youtubeVideoIds] : undefined,
    ttsWaveform: Array.isArray(message.ttsWaveform) ? [...message.ttsWaveform] : undefined,
    sttMeta: message.sttMeta ? { ...message.sttMeta } : undefined,
  }));
}

export function buildPanelRuntimeSnapshot(params: {
  panelId: string;
  base: PanelRuntimeSnapshot;
  patch?: PanelRuntimeSnapshotPatch;
  isCompactRunning: (sessionId: string) => boolean;
}): PanelRuntimeSnapshot {
  const { base, isCompactRunning } = params;
  const patch = params.patch || {};
  const contextUsedPctRaw = Object.prototype.hasOwnProperty.call(patch, "contextUsedPct")
    ? patch.contextUsedPct
    : base.contextUsedPct;
  const contextUsedPct = contextUsedPctRaw !== null && contextUsedPctRaw !== undefined && Number.isFinite(Number(contextUsedPctRaw))
    ? Math.max(0, Math.min(100, Math.round(Number(contextUsedPctRaw))))
    : null;
  const selectedSessionId = String(patch.selectedSessionId ?? base.selectedSessionId ?? "").trim();
  const isResponding = typeof patch.isResponding === "boolean" ? patch.isResponding : Boolean(base.isResponding);
  const inherited = patch.inheritedConversationMessages ?? base.inheritedConversationMessages ?? [];
  const messages = patch.conversationMessages ?? base.conversationMessages;
  // A shared runtime may already include the parent rows this panel renders separately.
  const inheritedIds = inherited.length ? new Set(inherited.map((message) => message.id)) : null;
  const snapshot: PanelRuntimeSnapshot = {
    panelId: normalizeRuntimePanelId(params.panelId),
    backendId: String(patch.backendId ?? base.backendId ?? "codex").trim() || "codex",
    selectedSessionId,
    sessionMaterialized: typeof patch.sessionMaterialized === "boolean"
      ? patch.sessionMaterialized
      : base.sessionMaterialized,
    selectedDirectoryPath: String(patch.selectedDirectoryPath ?? base.selectedDirectoryPath ?? "").trim(),
    selectedDirectoryDisplayName: String(patch.selectedDirectoryDisplayName ?? base.selectedDirectoryDisplayName ?? "").trim(),
    selectedSessionTitle: String(patch.selectedSessionTitle ?? base.selectedSessionTitle ?? "").trim(),
    selectedSessionUpdatedAt: String(patch.selectedSessionUpdatedAt ?? base.selectedSessionUpdatedAt ?? "").trim(),
    selectedSessionMarkerColor: parseDirectoryMarkerColor(patch.selectedSessionMarkerColor ?? base.selectedSessionMarkerColor),
    selectedThreadStatusType: deriveSessionExecutionStatusType({
      threadStatusType: patch.selectedThreadStatusType ?? base.selectedThreadStatusType,
      isResponding,
      isCompactRunning: isCompactRunning(selectedSessionId),
    }),
    modelRef: normalizeModelRef(patch.modelRef ?? base.modelRef),
    reasoningEffort: String(patch.reasoningEffort ?? base.reasoningEffort ?? "").trim(),
    serviceTier: String(patch.serviceTier ?? base.serviceTier ?? "").trim() || undefined,
    settingsRevision: patch.settingsRevision ?? base.settingsRevision,
    contextUsedPct,
    isResponding,
    historyVerified: patch.historyVerified ?? base.historyVerified,
    historyRetrying: patch.historyRetrying ?? base.historyRetrying,
    isHydrating: typeof patch.isHydrating === "boolean" ? patch.isHydrating : Boolean(base.isHydrating),
    inheritedConversationMessages: cloneConversationMessages(inherited),
    conversationMessages: cloneConversationMessages(
      inheritedIds
        ? messages.filter((message) => !message.inheritedFromParent || !inheritedIds.has(message.id))
        : messages
    ),
  };
  const runtimeStatus = String(patch.runtimeStatus ?? base.runtimeStatus ?? "").trim();
  const runtimeStatusDetail = String(patch.runtimeStatusDetail ?? base.runtimeStatusDetail ?? "").trim();
  const runtimeActivityTrail = Array.isArray(patch.runtimeActivityTrail)
    ? patch.runtimeActivityTrail
    : base.runtimeActivityTrail;
  if (runtimeStatus) snapshot.runtimeStatus = runtimeStatus;
  if (runtimeStatusDetail) snapshot.runtimeStatusDetail = runtimeStatusDetail;
  if (runtimeActivityTrail) snapshot.runtimeActivityTrail = [...runtimeActivityTrail];
  const requestStartedAtMs = Number(patch.requestStartedAtMs ?? base.requestStartedAtMs ?? 0);
  if (snapshot.isResponding && Number.isFinite(requestStartedAtMs) && requestStartedAtMs > 0) {
    snapshot.requestStartedAtMs = requestStartedAtMs;
  }
  const scrollOffsetY = patch.scrollOffsetY ?? base.scrollOffsetY;
  const scrollViewportHeight = patch.scrollViewportHeight ?? base.scrollViewportHeight;
  const scrollNearBottom = patch.scrollNearBottom ?? base.scrollNearBottom;
  const ttsPlaybackMessageId = patch.ttsPlaybackMessageId ?? base.ttsPlaybackMessageId;
  if (typeof scrollOffsetY === "number") snapshot.scrollOffsetY = scrollOffsetY;
  if (typeof scrollViewportHeight === "number") snapshot.scrollViewportHeight = scrollViewportHeight;
  if (typeof scrollNearBottom === "boolean") snapshot.scrollNearBottom = scrollNearBottom;
  if (typeof ttsPlaybackMessageId === "string") snapshot.ttsPlaybackMessageId = ttsPlaybackMessageId;
  return snapshot;
}
