import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useCodexSchedules } from "../../codexSchedules/CodexSchedulesContext";
import { useRunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketContext";
import { PendingUserInputSessionsContext, type PendingUserInput } from "./useRegisteredDirectoryActiveSessionCount";
import { useSessionChildCounts } from "./useSessionChildCounts";
import { useChatScreen } from "../contexts/ChatScreenContext";
import { useConversation } from "../contexts/ConversationContext";
import type { DirectoryMarkerColor } from "../types/directorySessions";
import { collectRegisteredDirectorySessions } from "../utils/registeredDirectorySessions";
import { fetchRunnerSessionSummaries } from "../utils/runnerSessionSummaries";
import { parseContextUsageUsedPct } from "../utils/formatting";
import {
  buildPanelHydrationRequestMark,
  decidePanelHydration,
  type PanelHydrationRequestMark,
} from "../utils/panelAssignmentHydration";
import {
  SKIA_BOARD_DEFAULT_TEXT_SCALE,
  skiaBoardCardDisplayName,
  skiaBoardCardId,
} from "../utils/skiaBoardState";
import { usePanelRuntimeController } from "../contexts/PanelRuntimeControllerContext";
import { usePanelRuntimeStore } from "../contexts/PanelRuntimeStoreContext";
import { useSkiaBoard } from "../contexts/SkiaBoardContext";
import type { LlmSessionHistoryEntry, LlmSessionSource } from "./useLlmSessionExplorer";
import { formatLlmSessionDisplayTitle, isLlmSessionUnread } from "../utils/llmSession";
import { sessionPreviewKey, type CachedSessionPreview } from "../utils/sessionMessagesCache";
import { runnerSessionValue, runnerSessionKey } from "../utils/runnerClientState";
import type { SessionActivity } from "../utils/statusIcons";

// パネルIDはセッションごとに固定(インデックス割当だと並び替えで担当が入れ替わり、
// 全パネルの再hydrateを誘発するため)。
export function skiaMiniChatPanelId(sessionId: string) {
  return `skia_mini_preview_${sessionId}`;
}

export type SkiaMiniChatSession = {
  kind: "session";
  backendId: string;
  cardId: string;
  panelId: string;
  sessionId: string;
  directory: string;
  source: LlmSessionSource;
  title: string;
  directoryName: string;
  lastMessageContent: string;
  updatedAtLabel: string;
  unread: boolean;
  needsAttention?: boolean;
  isResponding: boolean;
  pendingInput?: PendingUserInput;
  hasScheduledExecution: boolean;
  activityTrail: Array<{ kind: SessionActivity; active: boolean }>;
  subagentLoading: boolean;
  subagentRunningCount?: number;
  subagentTotalCount?: number;
  markerColor: DirectoryMarkerColor;
  col: number;
  row: number;
};

export type SkiaMiniBoardFile = {
  kind: "file";
  cardId: string;
  rootDir: string;
  path: string;
  name: string;
  displayNameOverride?: string;
  imagePath?: string;
  unavailable?: boolean;
  col: number;
  row: number;
};

export type SkiaMiniBoardDirectory = {
  kind: "directory";
  cardId: string;
  directory: string;
  name: string;
  displayNameOverride?: string;
  imagePath?: string;
  col: number;
  row: number;
};

export type SkiaMiniBoardItem =
  | SkiaMiniChatSession
  | SkiaMiniBoardFile
  | SkiaMiniBoardDirectory;

export function formatSkiaMiniChatUpdatedAt(raw: unknown, nowMs = Date.now()) {
  const updatedAtMs = new Date(String(raw || "")).getTime();
  if (!Number.isFinite(updatedAtMs)) return "-";
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000));
  // 秒表示はラベルが毎秒変わり、カードの再レンダリング(Picture再生成)を毎秒
  // 引き起こすため分単位に丸める(tickも60秒間隔)。
  if (elapsedSeconds < 60) return "1分未満";
  const elapsedMinutes = Math.floor(elapsedSeconds / 60);
  if (elapsedMinutes < 60) return `${elapsedMinutes}分前`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours}時間前`;
  return `${Math.floor(elapsedHours / 24)}日前`;
}

// tickによる再構築時、内容が同一のカードは同じオブジェクトを使い回すための比較。
// activityTrail(毎回新しい配列)だけ内容比較し、他のフィールドは浅い比較で足りる。
function sameBoardSession(a: SkiaMiniChatSession, b: SkiaMiniChatSession) {
  return (Object.keys(a) as Array<keyof SkiaMiniChatSession>).every((key) => (
    key === "activityTrail"
      ? a.activityTrail.length === b.activityTrail.length
        && a.activityTrail.every((activity, index) => (
          activity.kind === b.activityTrail[index].kind
          && activity.active === b.activityTrail[index].active
        ))
      : a[key] === b[key]
  ));
}

export function useSkiaMiniChatSessions() {
  const pendingUserInput = useContext(PendingUserInputSessionsContext);
  const { scheduledThreadIds } = useCodexSchedules();
  const {
    registeredDirectories,
    directorySessionsById,
    directorySessionSync,
    sessionTitleOverridesById,
    sessionMarkerColorsById,
    ensureRegisteredDirectorySessions,
  } = useConversation();
  const { clearPanelSnapshot, hydratePanelFromSessionHistory, sessionPreviews } = usePanelRuntimeController();
  const {
    state: boardState,
    moveCard: moveBoardCard,
    moveItems: moveBoardItems,
    removeDirectory: removeBoardDirectory,
    removeFile: removeBoardFile,
    hasFile: hasBoardFile,
    updateCardAppearance: updateBoardCardAppearance,
    tidyCards,
    setCardTextScale: setBoardCardTextScale,
    addSection: addBoardSection,
    updateSection: updateBoardSection,
    removeSection: removeBoardSection,
  } = useSkiaBoard();
  const clearPanelSnapshotRef = useRef(clearPanelSnapshot);
  const hydratePanelFromSessionHistoryRef = useRef(hydratePanelFromSessionHistory);
  // 同一マウント内で発行済みのhydrate要求(進行中含む)のパネル別記録。
  const lastRequestedHydrationByPanelRef = useRef<Record<string, PanelHydrationRequestMark>>({});
  // 直近まで割当があったパネルの記録。割当が外れたパネルのsnapshotだけを破棄する。
  const assignedPanelIdsRef = useRef<Set<string>>(new Set());
  const hydrationGenerationRef = useRef(0);
  const hydrationQueue = useRef<Array<() => Promise<void>>>([]);
  const activeWorkers = useRef(0);
  const [hydratingPanelCount, setHydratingPanelCount] = useState(0);
  const [panelHydrationErrorCount, setPanelHydrationErrorCount] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    void ensureRegisteredDirectorySessions("screen_mount");
    // ラベルは分単位なので60秒間隔で十分。1秒tickは毎秒の全体再レンダリングで
    // ボードを周期的にガクつかせていた。
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => {
      hydrationGenerationRef.current += 1;
      hydrationQueue.current = [];
      clearInterval(timer);
      // previewパネルの全クリアは廃止(再入場時の全量再取得の原因)。
      // snapshotは共有ストアに保持し、再入場時はdecidePanelHydrationの
      // 条件付き再検証で変化したパネルだけ再取得する。
    };
  }, [ensureRegisteredDirectorySessions]);

  const sessionCandidates = useMemo(() => (
    collectRegisteredDirectorySessions(registeredDirectories, directorySessionsById)
  ), [
    directorySessionsById,
    registeredDirectories,
  ]);

  // ドロワーの取得ウィンドウ外のセッションカードは、カードが持つ出所情報
  // (directory/backendId)を使ってランナーのサマリAPIから直接表示情報を取得する。
  // これにより「配置済みなのに読み込みウィンドウ外で非表示」が構造的に消える(設計書 Step 3)。
  const { runnerUrl, runnerToken } = useChatScreen();
  // 認証済みの履歴索引から表示だけを復元する。割当や最新取得には使用しない。
  const [previews, setPreviews] = useState<{
    owner: typeof sessionPreviews;
    byId: Map<string, CachedSessionPreview>;
  }>();
  useEffect(() => {
    if (!sessionPreviews) {
      setPreviews(undefined);
      return;
    }
    let active = true;
    void sessionPreviews.read().then((rows) => {
      if (active) setPreviews({
        owner: sessionPreviews,
        byId: new Map(rows.map((row) => [runnerSessionKey(row.backendId, row.sessionId), row])),
      });
    }).catch(() => {});
    return () => { active = false; };
  }, [sessionPreviews]);
  const [missingSessions, setMissingSessions] = useState(new Set<string>());
  const missingSummaryKey = useMemo(() => {
    const byOrigin = new Map<string, { directory: string; backendId: string; sessionIds: string[] }>();
    const pendingOrigins = new Set<string>();
    for (const card of boardState?.cards || []) {
      if (card.kind !== "session" || sessionCandidates.some((candidate) => (
        candidate.sessionId === card.sessionId && (!card.backendId || candidate.backendId === card.backendId)
      ))) continue;
      const directory = String(card.directory || "").trim();
      // 出所情報の無い旧カードは従来どおりウィンドウ外では非表示(位置は保持)。
      if (!directory) continue;
      const backendId = card.backendId || "codex";
      const origin = JSON.stringify([directory, backendId]);
      const registered = registeredDirectories.find((entry) => String(entry.path || "").trim() === directory);
      const tree = registered ? directorySessionsById[registered.id] : undefined;
      if (registered && (!tree || tree.loading || tree.refreshing || (!tree.loaded && !tree.error))) {
        pendingOrigins.add(origin);
        continue;
      }
      const group = byOrigin.get(origin) || { directory, backendId, sessionIds: [] };
      group.sessionIds.push(card.sessionId);
      byOrigin.set(origin, group);
    }
    return JSON.stringify([
      Array.from(byOrigin.values(), ({ directory, backendId, sessionIds }) => [directory, backendId, sessionIds.sort()])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      [...pendingOrigins].sort(),
    ]);
  }, [boardState, sessionCandidates, registeredDirectories, directorySessionsById]);

  type SummaryCandidate = LlmSessionHistoryEntry & {
    directory: string;
    cwd: string;
    directoryDisplayName: string;
  };
  const [summaryCandidates, setSummaryCandidates] = useState<SummaryCandidate[]>([]);
  const summaryScopeRef = useRef("");
  const summaryFetchGenerationRef = useRef(0);
  const summaryFetchInFlightKeyRef = useRef("");
  useEffect(() => {
    const scope = JSON.stringify([runnerUrl, runnerToken]);
    if (summaryScopeRef.current !== scope) {
      summaryScopeRef.current = scope;
      setSummaryCandidates([]);
      setMissingSessions(new Set());
    }
    const requestKey = JSON.stringify([scope, missingSummaryKey]);
    // A sync cycle can finish while the same request is in flight. Keep that response valid.
    if (summaryFetchInFlightKeyRef.current === requestKey) return;
    const generation = ++summaryFetchGenerationRef.current;
    summaryFetchInFlightKeyRef.current = "";
    const [groups, pendingOrigins] = JSON.parse(missingSummaryKey) as [Array<[string, string, string[]]>, string[]];
    if (groups.length <= 0) {
      setSummaryCandidates((current) => {
        const retained = current.filter((candidate) => pendingOrigins.includes(JSON.stringify([candidate.directory, candidate.backendId])));
        return retained.length === current.length ? current : retained;
      });
      return;
    }
    if (!runnerUrl.trim() || !runnerToken.trim()) return;
    summaryFetchInFlightKeyRef.current = requestKey;
    const directoryNames = new Map(registeredDirectories.map((directory) => [
      String(directory.path || "").trim(),
      String(directory.displayName || "").trim(),
    ]));
    void (async () => {
      try {
        const collected: SummaryCandidate[] = [];
        const missing = new Set<string>();
        const retainedOrigins = new Set(pendingOrigins);
        // Pending and failed origins keep their previous summaries; only successful reads replace them.
        for (const [directory, backendId, sessionIds] of groups) {
          if (summaryFetchGenerationRef.current !== generation) return;
          let summaries;
          try {
            summaries = await fetchRunnerSessionSummaries(
              { baseUrl: runnerUrl, token: runnerToken },
              { directory, backendId, sessionIds },
              15_000,
            );
          } catch (error) {
            retainedOrigins.add(JSON.stringify([directory, backendId]));
            console.warn(
              `[skia_board] failed to fetch session summaries for ${directory}`,
              error
            );
            continue;
          }
          const found = new Set(summaries.map((row) => row.sessionId));
          for (const id of sessionIds) {
            if (!found.has(id)) missing.add(sessionPreviewKey({ directory, backendId, sessionId: id }));
          }
          for (const summary of summaries) {
            collected.push({
              backendId,
              sessionId: summary.sessionId,
              parentSessionId: summary.parentSessionId,
              directory,
              updatedAt: summary.updatedAt,
              lastReadAt: summary.lastReadAt,
              source: (summary.source || "unknown") as LlmSessionSource,
              cwd: summary.cwd || directory,
              firstUserMessage: summary.firstUserMessage,
              agentRole: "",
              agentDisplayName: "",
              contextUsedPct: parseContextUsageUsedPct(summary.contextUsage),
              modelRef: summary.modelRef,
              reasoningEffort: summary.reasoningEffort,
              directoryDisplayName: directoryNames.get(directory)
                || directory.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop()
                || directory,
            });
          }
        }
        if (summaryFetchGenerationRef.current !== generation) return;
        if (missing.size) setMissingSessions((current) => new Set([...current, ...missing]));
        setSummaryCandidates((current) => [
          ...current.filter((candidate) => retainedOrigins.has(JSON.stringify([candidate.directory, candidate.backendId]))),
          ...collected,
        ]);
      } catch (error) {
        console.warn("[skia_board] failed to fetch session summaries for board cards", error);
      } finally {
        if (summaryFetchGenerationRef.current === generation) {
          summaryFetchInFlightKeyRef.current = "";
        }
      }
    })();
    // cycleId: ドロワー同期の各サイクル完了時にサマリの鮮度(未読・updatedAt)を追随させる。
  }, [directorySessionSync.cycleId, missingSummaryKey, registeredDirectories, runnerToken, runnerUrl]);

  // ボード搭載カードのうち、候補(ウィンドウ内セッション、またはサマリ取得済み)が
  // 存在するものを表示・hydrate対象にする。どちらにも無いカードは位置だけ保持する。
  const assignedSessions = useMemo(() => {
    return (boardState?.cards || []).flatMap((card) => {
      if (card.kind !== "session") return [];
      const matchesCard = (candidate: SummaryCandidate) => candidate.sessionId === card.sessionId
        && (!card.backendId || candidate.backendId === card.backendId);
      const candidate = sessionCandidates.find(matchesCard) ?? summaryCandidates.find(matchesCard);
      if (!candidate) return [];
      return [{
        card,
        candidate,
        panelId: skiaMiniChatPanelId(card.sessionId),
        display: {
          sessionId: candidate.sessionId,
          backendId: candidate.backendId,
          directory: candidate.directory,
          directoryName: candidate.directoryDisplayName,
          updatedAt: candidate.updatedAt,
          unread: isLlmSessionUnread(candidate),
          title: formatLlmSessionDisplayTitle(
            runnerSessionValue(sessionTitleOverridesById, candidate.backendId, candidate.sessionId)
            || candidate.agentDisplayName
            || candidate.firstUserMessage
            || candidate.sessionId
          ),
        },
      }];
    });
  }, [boardState, sessionCandidates, sessionTitleOverridesById, summaryCandidates]);

  useEffect(() => {
    if (!sessionPreviews || previews?.owner !== sessionPreviews) return;
    sessionPreviews.update(assignedSessions.map(({ display }) => display), missingSessions);
  }, [assignedSessions, missingSessions, previews, sessionPreviews]);

  const { getPreview, revision: runtimeRevision } = usePanelRuntimeStore(
    assignedSessions.map(({ panelId }) => panelId)
  );
  const getPreviewRef = useRef(getPreview);
  useEffect(() => {
    clearPanelSnapshotRef.current = clearPanelSnapshot;
    hydratePanelFromSessionHistoryRef.current = hydratePanelFromSessionHistory;
    getPreviewRef.current = getPreview;
  }, [clearPanelSnapshot, getPreview, hydratePanelFromSessionHistory]);

  const childCounts = useSessionChildCounts(useRunnerWebSocketManager(), JSON.stringify([runnerUrl, runnerToken]),
    assignedSessions.map(({ candidate }) => ({ backendId: candidate.backendId, nativeSessionId: candidate.sessionId })));

  useEffect(() => {
    hydrationQueue.current = [];
    const generation = hydrationGenerationRef.current + 1;
    hydrationGenerationRef.current = generation;
    // 割当が外れたパネルだけsnapshotを破棄する(スナップショットのリーク防止)。
    const nextAssignedPanelIds = new Set(assignedSessions.map(({ panelId }) => panelId));
    for (const panelId of assignedPanelIdsRef.current) {
      if (nextAssignedPanelIds.has(panelId)) continue;
      delete lastRequestedHydrationByPanelRef.current[panelId];
      if (!String(getPreviewRef.current(panelId).selectedSessionId || "").trim()) continue;
      clearPanelSnapshotRef.current(panelId);
    }
    assignedPanelIdsRef.current = nextAssignedPanelIds;
    if (assignedSessions.length <= 0) {
      setHydratingPanelCount(0);
      setPanelHydrationErrorCount(0);
      return;
    }
    // パネル単位で「割当変化 or updatedAt前進」だけをhydrate対象にする。
    // ライブ応答中や鮮度十分なsnapshotを持つパネルは再取得しない。
    const needsHistory = ({ candidate, panelId }: typeof assignedSessions[number]) => decidePanelHydration({
      panelId,
      candidate,
      lastRequested: lastRequestedHydrationByPanelRef.current[panelId] || null,
      snapshot: getPreviewRef.current(panelId),
    }).action === "hydrate";
    const hydrateTargets = assignedSessions.filter(needsHistory);
    if (hydrateTargets.length <= 0) {
      setHydratingPanelCount(0);
      return;
    }
    setHydratingPanelCount(hydrateTargets.length);
    setPanelHydrationErrorCount(0);
    // Keep background previews from filling the history queue ahead of a foreground popup.
    hydrationQueue.current = hydrateTargets.map((target) => async () => {
      const { candidate, panelId, display } = target;
      try {
        if (!needsHistory(target)) return; // A queued session may have started streaming.
        lastRequestedHydrationByPanelRef.current[panelId] = buildPanelHydrationRequestMark(panelId, candidate);
        const result = await hydratePanelFromSessionHistoryRef.current({
          panelId,
          backendId: candidate.backendId,
          sessionId: candidate.sessionId,
          directory: candidate.directory,
          source: candidate.source,
          directoryDisplayName: candidate.directoryDisplayName,
          title: display.title,
          previewOnly: true,
          updatedAt: candidate.updatedAt,
          modelRef: candidate.modelRef,
          reasoningEffort: candidate.reasoningEffort,
          contextUsedPct: candidate.contextUsedPct,
        });
        if (hydrationGenerationRef.current !== generation) return;
        if (result === "failed") {
          clearPanelSnapshotRef.current(panelId);
          setPanelHydrationErrorCount((count) => count + 1);
        }
      } catch {
        if (hydrationGenerationRef.current !== generation) return;
        clearPanelSnapshotRef.current(panelId);
        setPanelHydrationErrorCount((count) => count + 1);
      } finally {
        if (hydrationGenerationRef.current === generation) {
          setHydratingPanelCount((count) => Math.max(0, count - 1));
        }
      }
    });
    const run = async () => {
      activeWorkers.current++;
      try {
        while (hydrationQueue.current.length) await hydrationQueue.current.shift()!();
      } finally {
        activeWorkers.current--;
      }
    };
    while (activeWorkers.current < 5 && hydrationQueue.current.length) void run();
  }, [assignedSessions]);

  // 再構築時、内容が変わっていないカードは前回のオブジェクト(と配列)を使い回す。
  // itemのidentityが保たれることで、React.memoされたカードの再レンダリングと
  // Picture再生成が「内容が実際に変わったカードだけ」に限定される。
  const sessionReuseRef = useRef<{ byCardId: Map<string, SkiaMiniChatSession>; list: SkiaMiniChatSession[] }>({
    byCardId: new Map(),
    list: [],
  });
  const sessions = useMemo<SkiaMiniChatSession[]>(() => {
    const previous = sessionReuseRef.current;
    const nextByCardId = new Map<string, SkiaMiniChatSession>();
    const assignments = new Map(assignedSessions.map((assignment) => [assignment.card, assignment]));
    const list = (boardState?.cards || []).flatMap((card) => {
      if (card.kind !== "session") return [];
      const assignment = assignments.get(card);
      const sessionKey = runnerSessionKey(assignment?.candidate.backendId || card.backendId, card.sessionId);
      const saved = previews?.owner === sessionPreviews ? previews?.byId.get(sessionKey) : undefined;
      const preview = saved && saved.directory === card.directory && !missingSessions.has(sessionPreviewKey(saved)) ? saved : undefined;
      const candidate = assignment?.display ?? preview;
      if (!candidate) return [];
      const panelId = skiaMiniChatPanelId(card.sessionId);
      const snapshot = getPreview(panelId);
      const count = childCounts.counts.get(sessionKey);
      const holdsSession = !!assignment && snapshot.selectedSessionId === candidate.sessionId;
      const isResponding = holdsSession && snapshot.isResponding;
      const runtimeActivityTrail = holdsSession ? snapshot.runtimeActivityTrail || [] : [];
      const pendingInput = pendingUserInput?.get(sessionKey);
      const built: SkiaMiniChatSession = {
        kind: "session",
        backendId: candidate.backendId,
        cardId: skiaBoardCardId(card),
        panelId,
        sessionId: candidate.sessionId,
        directory: candidate.directory,
        source: assignment?.candidate.source ?? "unknown",
        title: candidate.title,
        directoryName: candidate.directoryName,
        lastMessageContent: holdsSession && (snapshot.lastMessageContent || !snapshot.isHydrating)
          ? String(snapshot.lastMessageContent || "メッセージなし").replace(/\s+/g, " ").trim()
          : preview?.lastMessageContent || "",
        updatedAtLabel: formatSkiaMiniChatUpdatedAt(candidate.updatedAt, nowMs),
        unread: candidate.unread,
        needsAttention: Boolean(card.attentionId) || pendingInput === "blocking",
        isResponding,
        pendingInput,
        hasScheduledExecution: candidate.backendId === "codex" && scheduledThreadIds.has(candidate.sessionId),
        activityTrail: runtimeActivityTrail.map((kind, index) => ({
          kind,
          active: isResponding && index === runtimeActivityTrail.length - 1,
        })),
        subagentLoading: !count && childCounts.loading,
        subagentRunningCount: count?.runningCount,
        subagentTotalCount: count?.totalCount,
        markerColor: runnerSessionValue(sessionMarkerColorsById, candidate.backendId, candidate.sessionId) || "none",
        col: card.col,
        row: card.row,
      };
      const cached = previous.byCardId.get(built.cardId);
      const reused = cached && sameBoardSession(cached, built) ? cached : built;
      nextByCardId.set(built.cardId, reused);
      return reused;
    });
    const sameList = previous.list.length === list.length
      && list.every((session, index) => session === previous.list[index]);
    const result = sameList ? previous.list : list;
    sessionReuseRef.current = { byCardId: nextByCardId, list: result };
    return result;
  }, [
    assignedSessions,
    boardState,
    missingSessions,
    previews,
    sessionPreviews,
    childCounts,
    pendingUserInput,
    getPreview,
    runtimeRevision,
    nowMs,
    sessionMarkerColorsById,
    scheduledThreadIds,
  ]);

  // file/directoryカードも、元のboardStateカードが同一参照なら同じitemを使い回す。
  const boardItemReuseRef = useRef(new Map<
    string,
    { source: unknown; name: string; item: SkiaMiniBoardItem }
  >());
  const items = useMemo<SkiaMiniBoardItem[]>(() => {
    const sessionsByCardId = new Map(sessions.map((session) => [session.cardId, session]));
    const previous = boardItemReuseRef.current;
    const next = new Map<string, { source: unknown; name: string; item: SkiaMiniBoardItem }>();
    const list = (boardState?.cards || []).flatMap((card) => {
      const cardId = skiaBoardCardId(card);
      if (card.kind === "session") {
        const item = sessionsByCardId.get(cardId);
        return item ? [item] : [];
      }
      const name = skiaBoardCardDisplayName(card, registeredDirectories);
      const cached = previous.get(cardId);
      const item: SkiaMiniBoardItem = cached && cached.source === card && cached.name === name
        ? cached.item
        : { ...card, cardId, name };
      next.set(cardId, { source: card, name, item });
      return [item];
    });
    boardItemReuseRef.current = next;
    return list;
  }, [boardState, registeredDirectories, sessions]);
  const tidyBoard = useCallback(() => {
    tidyCards(items.map((item) => item.cardId));
  }, [items, tidyCards]);

  return {
    directorySync: directorySessionSync,
    hydratingPanelCount,
    panelHydrationErrorCount,
    sessions,
    items,
    sections: boardState?.sections || [],
    links: boardState?.links,
    cardTextScale: boardState?.cardTextScale ?? SKIA_BOARD_DEFAULT_TEXT_SCALE,
    setBoardCardTextScale,
    moveBoardCard,
    moveBoardItems,
    addBoardSection,
    updateBoardSection,
    removeBoardSection,
    removeBoardDirectory,
    removeBoardFile,
    hasBoardFile,
    updateBoardCardAppearance,
    tidyBoard,
  };
}
