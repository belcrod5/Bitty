import type { PanelRuntimeSnapshot } from "../contexts/PanelRuntimeStoreContext";
import type { ConversationMessage } from "../types/appTypes";
import { mergeLocalCompactSlashMessages } from "./sessionRestore";
import { stripYouTubeTags } from "./youtube";

export const RUNTIME_CONVERSATION_FRESHNESS_GRACE_MS = 30_000;

type HydratedPanelRuntimeEntry = {
  sessionId?: string;
  snapshot: PanelRuntimeSnapshot;
};

export function applyPanelHydrationStart(params: {
  entries: Record<string, HydratedPanelRuntimeEntry>;
  panelId: string;
  backendId?: string;
  sessionId: string;
  emptySnapshot: PanelRuntimeSnapshot;
  directory: string;
  directoryDisplayName: string;
  titleHint: string;
  updatedAtHint: string;
  modelRefHint: string;
  reasoningEffortHint: string;
  contextUsedPctHint: number | null;
  // 対象セッションの共有conversation runtime storeが持つメッセージ数。パネル表示は
  // runtime storeのprojectionを優先するため、パネルsnapshotが空でもruntime側に会話が
  // あれば「表示中の会話がある」と判定する(下のisSilentRehydrate参照)。
  runtimeConversationMessageCount?: number;
}) {
  const current = params.entries[params.panelId];
  const currentSessionId = String(current?.snapshot.selectedSessionId || current?.sessionId || "").trim();
  const isSameSession = currentSessionId === params.sessionId
    && (!params.backendId || params.backendId === current?.snapshot.backendId);
  const base = isSameSession && current ? current.snapshot : params.emptySnapshot;
  const runtimeConversationMessageCount = Math.max(
    0,
    Math.floor(Number(params.runtimeConversationMessageCount) || 0)
  );
  // 同一セッションの再hydrate(resume-sync / FGフラップ / G2 / relay-loss / mini_board署名の
  // 全経路がここを通る)は background revalidate として扱い、isHydratingを立てずに既存の
  // 会話表示を保持したまま裏で取得する。isHydratingを立てるとポップアップのメッセージ
  // 一覧全体がスケルトンへ置換され(ChatScreenのshowMessagesSkeletonForView)、WSフラップの
  // たびに「画面リロード」に見えてしまう。会話が本当に空(初回hydrate相当)のとき、または
  // 別セッションへの切替時は従来どおりisHydratingを立ててスケルトンを出す。
  const isSilentRehydrate = isSameSession && !base.isHydrating && base.historyVerified !== false && (
    base.conversationMessages.length > 0 ||
    runtimeConversationMessageCount > 0
  );
  const snapshot: PanelRuntimeSnapshot = {
    ...base,
    backendId: String(params.backendId || base.backendId || "codex").trim() || "codex",
    selectedSessionId: params.sessionId,
    sessionMaterialized: true,
    selectedDirectoryPath: params.directory,
    selectedDirectoryDisplayName: params.directoryDisplayName,
    selectedSessionTitle: params.titleHint || base.selectedSessionTitle || "（ユーザーメッセージなし）",
    selectedSessionUpdatedAt: params.updatedAtHint || base.selectedSessionUpdatedAt,
    selectedThreadStatusType: isSameSession ? base.selectedThreadStatusType : "loading",
    modelRef: params.modelRefHint || base.modelRef,
    reasoningEffort: params.reasoningEffortHint || base.reasoningEffort,
    contextUsedPct: params.contextUsedPctHint ?? base.contextUsedPct,
    isResponding: isSameSession && base.isResponding,
    isHydrating: !isSilentRehydrate,
    historyRetrying: false,
    conversationMessages: isSameSession ? base.conversationMessages : [],
  };
  return {
    ...params.entries,
    [params.panelId]: { sessionId: params.sessionId, snapshot },
  };
}

export type RuntimeConversationFreshnessInput = {
  runtimeMessageCount: number;
  runtimeUpdatedAtMs: number;
  runtimeIsResponding: boolean;
  hasOwnedRequest: boolean;
  runtimeRequestStartedAtMs: number | null;
  requestStartedAtMsAtHydrationStart: number | null;
  requestCompletedAtMs: number | null;
  restoredHasRunningTurn: boolean;
  restoredUpdatedAtMs: number | null;
  restoredMessageCount: number;
  nowMs: number;
};

export function shouldPreserveRuntimeConversationOnHydrate(
  input: RuntimeConversationFreshnessInput
): boolean {
  const runtimeRequestChangedDuringHydration = (
    input.runtimeRequestStartedAtMs !== null &&
    input.runtimeRequestStartedAtMs !== input.requestStartedAtMsAtHydrationStart
  );
  if (runtimeRequestChangedDuringHydration) return true; // ハイドレーション中に新リクエスト開始 → 保持
  if (!input.restoredHasRunningTurn) {
    // サーバのterminalスナップショットが正。ただし送信直後は turn/start が
    // まだサーバへ届いていない可能性があるため、その間だけは置換しない。
    return (
      input.runtimeMessageCount > 0 &&
      input.runtimeIsResponding &&
      input.hasOwnedRequest &&
      input.runtimeRequestStartedAtMs !== null &&
      input.nowMs - input.runtimeRequestStartedAtMs <= RUNTIME_CONVERSATION_FRESHNESS_GRACE_MS
    );
  }
  if (input.runtimeMessageCount <= 0) return false; // (a) ランタイム空 → 従来どおり置換
  if (input.runtimeIsResponding) return true; // (b) サーバもライブターン進行中 → 保持
  const completedAtMs = input.requestCompletedAtMs || 0; // (c) このクライアントで完了直後 → 保持
  if (completedAtMs > 0 && input.nowMs - completedAtMs <= RUNTIME_CONVERSATION_FRESHNESS_GRACE_MS) {
    return true;
  }
  if (input.restoredUpdatedAtMs !== null && input.restoredUpdatedAtMs > 0) {
    return input.runtimeUpdatedAtMs >= input.restoredUpdatedAtMs; // (d) タイムスタンプ比較（同値は保持）
  }
  return input.runtimeMessageCount >= input.restoredMessageCount; // (e) 欠落時フォールバック
}

// TTS再生中(ロード中含む)にハイドレーションが走ると、共有runtime storeの会話が
// 復元ID(thread/read合成のitem-N)へ置換され、ライブID(raw Responses API id)を
// 指すTTSターゲットが全パネルで孤立する。そこでstoreへ書き込む復元会話の側で、
// 再生中メッセージに対応する復元メッセージ(role一致+両側stripYouTubeTags対称
// 正規化の本文一致、末尾優先)のidを再生中IDへ差し替えて維持する。これにより
// streamSegments・projection・同一セッションを表示する全パネルが無修正で生き続け、
// TTS終了後(再生中IDが空)の次のハイドレーションで自然に復元IDへ収束する。
export function preserveTtsPlaybackMessageOnRestore(params: {
  restoredConversation: ConversationMessage[];
  currentConversation: ConversationMessage[];
  ttsPlaybackMessageId: string;
}): ConversationMessage[] {
  const ttsPlaybackMessageId = String(params.ttsPlaybackMessageId || "").trim();
  if (!ttsPlaybackMessageId) return params.restoredConversation;
  if (params.restoredConversation.some((message) => message.id === ttsPlaybackMessageId)) {
    return params.restoredConversation;
  }
  const playbackMessage = params.currentConversation.find(
    (message) => message.id === ttsPlaybackMessageId
  );
  // ライブ側本文はstripYouTubeTags済み・復元側は生テキストなので、
  // 比較は必ず両側へ同じ正規化を適用して対称に行う。
  const normalizedPlaybackContent = playbackMessage && !playbackMessage.commandExecution
    ? stripYouTubeTags(playbackMessage.content)
    : "";
  if (!playbackMessage || !normalizedPlaybackContent) return params.restoredConversation;
  for (let index = params.restoredConversation.length - 1; index >= 0; index -= 1) {
    const candidate = params.restoredConversation[index];
    if (candidate.role !== playbackMessage.role || candidate.commandExecution) continue;
    if (stripYouTubeTags(candidate.content) !== normalizedPlaybackContent) continue;
    const next = [...params.restoredConversation];
    next[index] = {
      ...candidate,
      id: ttsPlaybackMessageId,
      ttsWaveform: Array.isArray(playbackMessage.ttsWaveform)
        ? [...playbackMessage.ttsWaveform]
        : candidate.ttsWaveform,
    };
    return next;
  }
  return params.restoredConversation;
}

// ID一致(codexItemMessageId / preserveTtsPlaybackMessageOnRestoreで維持されたID)の
// メッセージはpanel-localな表示メタデータ(ttsWaveform)を引き継ぎ、
// ttsPlaybackMessageId は復元後も存在するIDに限り残す。
function reconcileRestoredPanelConversation(params: {
  restoredConversation: ConversationMessage[];
  panelConversation: ConversationMessage[];
  ttsPlaybackMessageId: string;
}) {
  const panelMessagesById = new Map(
    params.panelConversation.map((message) => [message.id, message])
  );
  let ttsPlaybackMessageId = "";
  const conversationMessages = params.restoredConversation.map((restoredMessage) => {
    if (restoredMessage.id === params.ttsPlaybackMessageId) {
      ttsPlaybackMessageId = params.ttsPlaybackMessageId;
    }
    const panelMessage = panelMessagesById.get(restoredMessage.id);
    if (!panelMessage || !Array.isArray(panelMessage.ttsWaveform)) return restoredMessage;
    return { ...restoredMessage, ttsWaveform: [...panelMessage.ttsWaveform] };
  });
  return { conversationMessages, ttsPlaybackMessageId };
}

export function resolvePanelConversationAfterHydration(params: {
  hasOwnedRequest: boolean;
  runtime: {
    conversationMessages: ConversationMessage[];
    updatedAtMs: number;
    isResponding: boolean;
    requestStartedAtMs: number | null;
    requestCompletedAtMs: number | null;
    selectedThreadStatusType: string;
  } | null;
  requestStartedAtMsAtHydrationStart: number | null;
  restoredConversation: ConversationMessage[];
  restoredHasRunningTurn: boolean;
  restoredThreadStatusType: string;
  restoredUpdatedAtMs: number | null;
  restoredMessageCount: number;
  panelConversation: ConversationMessage[];
  ttsPlaybackMessageId: string;
  nowMs: number;
}) {
  const preserveRuntimeConversation = shouldPreserveRuntimeConversationOnHydrate({
    runtimeMessageCount: params.runtime?.conversationMessages.length ?? 0,
    runtimeUpdatedAtMs: params.runtime?.updatedAtMs ?? 0,
    runtimeIsResponding: params.runtime?.isResponding ?? false,
    hasOwnedRequest: params.hasOwnedRequest,
    runtimeRequestStartedAtMs: params.runtime?.requestStartedAtMs ?? null,
    requestStartedAtMsAtHydrationStart: params.requestStartedAtMsAtHydrationStart,
    requestCompletedAtMs: params.runtime?.requestCompletedAtMs ?? null,
    restoredHasRunningTurn: params.restoredHasRunningTurn,
    restoredUpdatedAtMs: params.restoredUpdatedAtMs,
    restoredMessageCount: params.restoredMessageCount,
    nowMs: params.nowMs,
  });
  if (preserveRuntimeConversation && params.runtime) {
    return {
      conversationMessages: params.runtime.conversationMessages,
      isResponding: params.runtime.isResponding,
      selectedThreadStatusType: params.runtime.selectedThreadStatusType,
      ttsPlaybackMessageId: params.ttsPlaybackMessageId,
      preserveRuntimeConversation,
    };
  }
  const reconciled = reconcileRestoredPanelConversation({
    restoredConversation: mergeLocalCompactSlashMessages(
      params.restoredConversation,
      params.runtime?.conversationMessages ?? params.panelConversation
    ),
    panelConversation: params.panelConversation,
    ttsPlaybackMessageId: params.ttsPlaybackMessageId,
  });
  return {
    ...reconciled,
    isResponding: params.restoredHasRunningTurn,
    selectedThreadStatusType: params.restoredThreadStatusType,
    preserveRuntimeConversation: false,
  };
}

export function applyPanelHydrationSnapshot(params: {
  entries: Record<string, HydratedPanelRuntimeEntry>;
  panelId: string;
  sessionId: string;
  snapshot: PanelRuntimeSnapshot;
  expectedRequestStartedAtMs: number | null;
  currentRequestStartedAtMs: number | null;
  expectedSettingsRevision?: number;
}) {
  const current = params.entries[params.panelId];
  const currentSessionId = String(current?.snapshot.selectedSessionId || current?.sessionId || "").trim();
  if (currentSessionId !== params.sessionId) {
    return params.entries;
  }
  if (params.currentRequestStartedAtMs !== params.expectedRequestStartedAtMs) {
    if (!current.snapshot.isHydrating) return params.entries;
    return {
      ...params.entries,
      [params.panelId]: {
        sessionId: current.sessionId,
        snapshot: { ...current.snapshot, isHydrating: false, historyRetrying: false },
      },
    };
  }
  return {
    ...params.entries,
    [params.panelId]: {
      sessionId: params.snapshot.selectedSessionId,
      snapshot: {
        ...params.snapshot,
        ...((current.snapshot.settingsRevision ?? 0) !== (params.expectedSettingsRevision ?? 0) ? {
          modelRef: current.snapshot.modelRef,
          reasoningEffort: current.snapshot.reasoningEffort,
          serviceTier: current.snapshot.serviceTier,
        } : {}),
        settingsRevision: current.snapshot.settingsRevision,
      },
    },
  };
}
