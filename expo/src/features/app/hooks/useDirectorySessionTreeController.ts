import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import type {
  DirectoryLoadOutcome,
  DirectorySessionSyncReason,
  DirectorySessionSyncState,
  DirectorySessionTreeState,
  RegisteredDirectoryEntry,
  SessionChildTreeState,
} from "../types/directorySessions";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import type { LlmSessionHistoryBatchGroup, LlmSessionHistoryResult } from "./useLlmSessionExplorer";
import { IDLE_DIRECTORY_SESSION_SYNC } from "../types/directorySessions";
import { findDirectoryForSessionTree } from "../utils/sessionHistoryContext";
import type { UnreadSessionCountSnapshot } from "../utils/sessionUnreadState";
import { subscribeSessionChildrenChanges } from "../../agent/client";

type FetchSessionHistoryOptions = {
  limit: number;
  cursor?: string;
  includeRunnerSnapshots?: boolean;
};

export type DirectoryTargetTransition =
  | { kind: "same_identity"; fromId: string; toId: string; fromPath: string; toPath: string }
  | { kind: "replace"; directoryId: string; fromPath: string; toPath: string }
  | { kind: "remove"; directoryId: string; fromPath: string };

type UseDirectorySessionTreeControllerArgs = {
  directorySessionsById: Record<string, DirectorySessionTreeState>;
  setDirectorySessionsById: Dispatch<SetStateAction<Record<string, DirectorySessionTreeState>>>;
  setExpandedDirectoryIds: Dispatch<SetStateAction<string[]>>;
  fetchSessionHistory: (
    directoryPath: string,
    options?: FetchSessionHistoryOptions
  ) => Promise<LlmSessionHistoryResult>;
  fetchSessionHistoryBatch: (directories: string[], options: FetchSessionHistoryOptions) => Promise<LlmSessionHistoryBatchGroup[]>;
  runnerWebSocketManager?: RunnerWebSocketManager;
  connectionScope?: string;
  fetchSessionChildrenHistory: (
    parentSessionIds: string[],
    directoryPath: string,
    options?: { limit?: number; includeRunnerSnapshots?: boolean }
  ) => Promise<Record<string, DirectorySessionTreeState["entries"]>>;
  emptyDirectorySessionTreeState: DirectorySessionTreeState;
  directorySessionPageSize: number;
  directorySessionPrefetchTtlMs: number;
  directorySessionPrefetchConcurrency: number;
  registeredDirectories: RegisteredDirectoryEntry[];
  // 永続設定(runner接続先・登録ディレクトリ)ロード完了前は同期サイクルを開始せず、
  // intentを保留してロード完了時にdrainする(起動直後のensureが空ターゲット・
  // 未認証状態で走って失敗確定するのを防ぐ)。既定trueで既存テスト・呼び出しに影響しない。
  bootstrapReady?: boolean;
};

type RegisteredSyncIntent = {
  mode: "ensure" | "refresh";
  reasons: Set<DirectorySessionSyncReason>;
  targetKey: string;
  targetRevision: number;
  targets: RegisteredDirectoryEntry[];
};

const EMPTY_SESSION_CHILD_TREE_STATE: SessionChildTreeState = {
  loading: false,
  loaded: false,
  error: "",
  entries: [],
};

function normalizeDirectoryPath(path: unknown) {
  return String(path || "").trim();
}

function buildTargetSnapshot(directories: RegisteredDirectoryEntry[]) {
  const targets = directories
    .map((directory) => ({
      ...directory,
      path: normalizeDirectoryPath(directory.path),
    }))
    .filter((directory) => directory.id && directory.path)
    .sort((a, b) => a.id.localeCompare(b.id) || a.path.localeCompare(b.path));
  return {
    targets,
    key: targets.map((directory) => `${directory.id}\u0000${directory.path}`).join("\u0001"),
  };
}

function hasUsableTree(state: DirectorySessionTreeState | undefined) {
  return Boolean(state?.loaded && Number(state.fetchedAtMs) > 0);
}

function applyReadOverrides(
  entries: DirectorySessionTreeState["entries"],
  lastReadAtBySessionId: Map<string, string>
) {
  if (lastReadAtBySessionId.size <= 0) return entries;
  return entries.map((entry) => {
    const directory = normalizeDirectoryPath(entry.directory);
    const lastReadAt = lastReadAtBySessionId.get(`\u0000session:${directory}:${entry.backendId}:${entry.sessionId}`)
      || lastReadAtBySessionId.get(`\u0000session::${entry.backendId}:${entry.sessionId}`)
      || lastReadAtBySessionId.get(`\u0000session:${directory}:${entry.sessionId}`)
      || lastReadAtBySessionId.get(entry.sessionId)
      || lastReadAtBySessionId.get(`\u0000directory:${normalizeDirectoryPath(entry.directory)}`);
    return !lastReadAt || lastReadAt === entry.lastReadAt ? entry : { ...entry, lastReadAt };
  });
}

function rewriteTreeDirectory(
  state: DirectorySessionTreeState,
  fromPath: string,
  toPath: string
) {
  const rewriteEntries = (entries: DirectorySessionTreeState["entries"]) => entries.map((entry) => (
    normalizeDirectoryPath(entry.directory) === fromPath ? { ...entry, directory: toPath } : entry
  ));
  return {
    ...state,
    loading: false,
    refreshing: false,
    loadingMore: false,
    entries: rewriteEntries(state.entries),
    childrenByParentId: Object.fromEntries(
      Object.entries(state.childrenByParentId).map(([parentId, child]) => [
        parentId,
        { ...child, loading: false, entries: rewriteEntries(child.entries) },
      ])
    ),
  };
}

export function useDirectorySessionTreeController({
  directorySessionsById,
  setDirectorySessionsById,
  setExpandedDirectoryIds,
  fetchSessionHistory,
  fetchSessionHistoryBatch,
  runnerWebSocketManager,
  connectionScope,
  fetchSessionChildrenHistory,
  emptyDirectorySessionTreeState,
  directorySessionPageSize,
  directorySessionPrefetchTtlMs,
  directorySessionPrefetchConcurrency,
  registeredDirectories,
  bootstrapReady = true,
}: UseDirectorySessionTreeControllerArgs) {
  const initialTargets = buildTargetSnapshot(registeredDirectories);
  const [directorySessionSync, setDirectorySessionSync] = useState<DirectorySessionSyncState>(
    IDLE_DIRECTORY_SESSION_SYNC
  );
  const fetchSessionHistoryRef = useRef(fetchSessionHistory);
  const fetchSessionChildrenHistoryRef = useRef(fetchSessionChildrenHistory);
  fetchSessionHistoryRef.current = fetchSessionHistory;
  fetchSessionChildrenHistoryRef.current = fetchSessionChildrenHistory;
  const directorySessionsByIdRef = useRef(directorySessionsById);
  const registeredDirectoriesRef = useRef(initialTargets.targets);
  const scopeRef = useRef({ runnerWebSocketManager, connectionScope });
  if (scopeRef.current.runnerWebSocketManager !== runnerWebSocketManager || scopeRef.current.connectionScope !== connectionScope) {
    scopeRef.current = { runnerWebSocketManager, connectionScope };
  }
  const readConnection = useCallback(() => {
    const snapshot = runnerWebSocketManager?.getSnapshot();
    return snapshot ? JSON.stringify([snapshot.connectionState, snapshot.generation, snapshot.connectionId, snapshot.url]) : "";
  }, [runnerWebSocketManager]);
  const subscribeConnection = useCallback((listener: () => void) => (
    runnerWebSocketManager?.subscribeSnapshot(listener) || (() => {})
  ), [runnerWebSocketManager]);
  const connection = useSyncExternalStore(subscribeConnection, readConnection, readConnection);
  const canSync = bootstrapReady && (!runnerWebSocketManager || runnerWebSocketManager.getSnapshot().connectionState === "ready");
  const bootstrapReadyRef = useRef(canSync);
  bootstrapReadyRef.current = canSync;
  const fetchSessionHistoryBatchRef = useRef(fetchSessionHistoryBatch);
  fetchSessionHistoryBatchRef.current = fetchSessionHistoryBatch;
  const registeredTargetKeyRef = useRef(initialTargets.key);
  const registeredDirectoryPathByIdRef = useRef(
    new Map(initialTargets.targets.map((directory) => [directory.id, directory.path]))
  );
  const targetRevisionRef = useRef(0);
  const generationByDirectoryIdRef = useRef(new Map<string, number>());
  const supersededReasonByDirectoryIdRef = useRef(
    new Map<string, "newer_request" | "path_changed" | "removed" | "identity_merged">()
  );
  const inFlightByKeyRef = useRef(new Map<string, Promise<DirectoryLoadOutcome>>());
  const refreshAfterActiveByKeyRef = useRef(new Map<string, Promise<DirectoryLoadOutcome>>());
  const inFlightChildByKeyRef = useRef(new Map<string, Promise<void>>());
  const childWatchesRef = useRef(new Map<symbol, { directoryPath: string; parentIds: string[] }>());
  const refreshAfterActiveChildByKeyRef = useRef(new Map<string, Promise<void>>());
  const dirtyChildRefreshKeysRef = useRef(new Set<string>());
  const readOverridesByActiveFetchRef = useRef(new Set<Map<string, string>>());
  const activeFetchCountRef = useRef(0);
  const waitingFetchesRef = useRef<Array<() => void>>([]);
  const queuedSyncIntentRef = useRef<RegisteredSyncIntent | null>(null);
  const activeSyncIntentRef = useRef<RegisteredSyncIntent | null>(null);
  const syncDrainPromiseRef = useRef<Promise<void> | null>(null);
  const nextCycleIdRef = useRef(0);
  const disposedRef = useRef(false);
  const enqueueRegisteredSyncRef = useRef<(
    mode: "ensure" | "refresh",
    reason: DirectorySessionSyncReason
  ) => Promise<void>>(async () => {});

  useEffect(() => {
    directorySessionsByIdRef.current = directorySessionsById;
  }, [directorySessionsById]);

  useEffect(() => () => {
    disposedRef.current = true;
  }, []);

  const commitTrees = useCallback((next: Record<string, DirectorySessionTreeState>) => {
    directorySessionsByIdRef.current = next;
    if (!disposedRef.current) setDirectorySessionsById(next);
  }, [setDirectorySessionsById]);

  const nextGeneration = useCallback((directoryId: string) => {
    const next = (generationByDirectoryIdRef.current.get(directoryId) || 0) + 1;
    generationByDirectoryIdRef.current.set(directoryId, next);
    return next;
  }, []);

  const applySessionLastReadAtByIdToDirectoryTrees = useCallback((
    lastReadAtBySessionId: Map<string, string>,
    directoryRaw?: string,
    backendIdRaw?: string,
  ) => {
    if (lastReadAtBySessionId.size <= 0) return;
    const directory = normalizeDirectoryPath(directoryRaw);
    const backendId = String(backendIdRaw || "").trim();
    for (const readOverrides of readOverridesByActiveFetchRef.current) {
      for (const [sessionId, lastReadAt] of lastReadAtBySessionId) {
        let overrideKey = sessionId;
        if (backendId) overrideKey = `\u0000session::${backendId}:${sessionId}`;
        if (directory) overrideKey = backendId
          ? `\u0000session:${directory}:${backendId}:${sessionId}`
          : `\u0000session:${directory}:${sessionId}`;
        readOverrides.set(overrideKey, lastReadAt);
      }
    }
    const currentTrees = directorySessionsByIdRef.current;
    let changed = false;
    const nextTrees = Object.fromEntries(
      Object.entries(currentTrees).map(([directoryId, state]) => {
        let entryChanged = false;
        const entries = state.entries.map((entry) => {
          if (directory && normalizeDirectoryPath(entry.directory) !== directory) return entry;
          if (backendId && entry.backendId !== backendId) return entry;
          const lastReadAt = lastReadAtBySessionId.get(entry.sessionId);
          if (!lastReadAt || lastReadAt === entry.lastReadAt) return entry;
          entryChanged = true;
          return { ...entry, lastReadAt };
        });
        let childChanged = false;
        const childrenByParentId = Object.fromEntries(
          Object.entries(state.childrenByParentId).map(([parentId, child]) => {
            let currentChildChanged = false;
            const childEntries = child.entries.map((entry) => {
              if (directory && normalizeDirectoryPath(entry.directory) !== directory) return entry;
              if (backendId && entry.backendId !== backendId) return entry;
              const lastReadAt = lastReadAtBySessionId.get(entry.sessionId);
              if (!lastReadAt || lastReadAt === entry.lastReadAt) return entry;
              currentChildChanged = true;
              return { ...entry, lastReadAt };
            });
            if (currentChildChanged) childChanged = true;
            return [
              parentId,
              currentChildChanged ? { ...child, entries: childEntries } : child,
            ];
          })
        );
        if (!entryChanged && !childChanged) return [directoryId, state];
        changed = true;
        return [directoryId, { ...state, entries, childrenByParentId }];
      })
    );
    if (changed) commitTrees(nextTrees);
  }, [commitTrees]);

  const applyDirectoryLastReadAtToDirectoryTrees = useCallback((
    directoryRaw: string,
    lastReadAt: string
  ) => {
    const directory = normalizeDirectoryPath(directoryRaw);
    if (!directory || !lastReadAt) return;
    const overrideKey = `\u0000directory:${directory}`;
    for (const readOverrides of readOverridesByActiveFetchRef.current) {
      readOverrides.set(overrideKey, lastReadAt);
    }
    const rewriteEntries = (entries: DirectorySessionTreeState["entries"]) => entries.map((entry) => (
      normalizeDirectoryPath(entry.directory) === directory && entry.lastReadAt !== lastReadAt
        ? { ...entry, lastReadAt }
        : entry
    ));
    const currentTrees = directorySessionsByIdRef.current;
    const nextTrees = Object.fromEntries(Object.entries(currentTrees).map(([directoryId, state]) => [
      directoryId,
      {
        ...state,
        entries: rewriteEntries(state.entries),
        childrenByParentId: Object.fromEntries(Object.entries(state.childrenByParentId).map(
          ([parentId, child]) => [parentId, { ...child, entries: rewriteEntries(child.entries) }]
        )),
      },
    ]));
    commitTrees(nextTrees);
  }, [commitTrees]);

  const acquireFetchSlot = useCallback(async () => {
    if (activeFetchCountRef.current < directorySessionPrefetchConcurrency) {
      activeFetchCountRef.current += 1;
    } else {
      await new Promise<void>((resolve) => waitingFetchesRef.current.push(resolve));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = waitingFetchesRef.current.shift();
      if (next) {
        next();
      } else {
        activeFetchCountRef.current = Math.max(0, activeFetchCountRef.current - 1);
      }
    };
  }, [directorySessionPrefetchConcurrency]);

  const currentSupersededOutcome = useCallback((
    directory: RegisteredDirectoryEntry,
    generation: number
  ): DirectoryLoadOutcome | null => {
    const path = normalizeDirectoryPath(directory.path);
    const registeredPath = registeredDirectoryPathByIdRef.current.get(directory.id);
    if (!registeredPath) {
      return {
        status: "superseded",
        directoryId: directory.id,
        directoryPath: path,
        reason: supersededReasonByDirectoryIdRef.current.get(directory.id) || "removed",
      };
    }
    if (registeredPath !== path) {
      return {
        status: "superseded",
        directoryId: directory.id,
        directoryPath: path,
        reason: "path_changed",
      };
    }
    if ((generationByDirectoryIdRef.current.get(directory.id) || 0) !== generation) {
      return {
        status: "superseded",
        directoryId: directory.id,
        directoryPath: path,
        reason: supersededReasonByDirectoryIdRef.current.get(directory.id) || "newer_request",
      };
    }
    return null;
  }, []);

  const loadFirstPage = useCallback((
    directory: RegisteredDirectoryEntry,
    mode: "ensure" | "refresh",
    reason: DirectorySessionSyncReason,
    cycleFetch?: (directory: string, options: FetchSessionHistoryOptions) => Promise<LlmSessionHistoryResult>
  ): Promise<DirectoryLoadOutcome> => {
    const directoryPath = normalizeDirectoryPath(directory.path);
    const key = `${directory.id}\u0000${directoryPath}`;
    const joined = inFlightByKeyRef.current.get(key);
    if (joined) {
      if (reason !== "session_completed" && reason !== "read_reconcile") return joined;
      const queued = refreshAfterActiveByKeyRef.current.get(key);
      if (queued) return queued;
      let refreshAfterActive!: Promise<DirectoryLoadOutcome>;
      refreshAfterActive = joined.then(() => {
        if (refreshAfterActiveByKeyRef.current.get(key) === refreshAfterActive) {
          refreshAfterActiveByKeyRef.current.delete(key);
        }
        return loadFirstPage(directory, "refresh", reason);
      }).finally(() => {
        if (refreshAfterActiveByKeyRef.current.get(key) === refreshAfterActive) {
          refreshAfterActiveByKeyRef.current.delete(key);
        }
      });
      refreshAfterActiveByKeyRef.current.set(key, refreshAfterActive);
      return refreshAfterActive;
    }

    const current = directorySessionsByIdRef.current[directory.id];
    if (
      mode === "ensure" &&
      hasUsableTree(current) &&
      !current?.error &&
      Date.now() - Number(current?.fetchedAtMs || 0) < directorySessionPrefetchTtlMs
    ) {
      return Promise.resolve({
        status: "skipped",
        directoryId: directory.id,
        directoryPath,
        reason: "fresh",
        hasUsableData: true,
      });
    }
    if (registeredDirectoryPathByIdRef.current.get(directory.id) !== directoryPath) {
      return Promise.resolve({
        status: "skipped",
        directoryId: directory.id,
        directoryPath,
        reason: "not_registered",
        hasUsableData: false,
      });
    }

    const requestScope = scopeRef.current;
    const requestConnection = requestScope.runnerWebSocketManager?.getSnapshot();
    const generation = nextGeneration(directory.id);
    supersededReasonByDirectoryIdRef.current.set(directory.id, "newer_request");
    const previous = current || emptyDirectorySessionTreeState;
    commitTrees({
      ...directorySessionsByIdRef.current,
      [directory.id]: {
        ...previous,
        loading: !hasUsableTree(previous),
        refreshing: hasUsableTree(previous),
        loadingMore: false,
        error: "",
      },
    });
    const readOverrides = new Map<string, string>();
    readOverridesByActiveFetchRef.current.add(readOverrides);

    let request!: Promise<DirectoryLoadOutcome>;
    request = (async (): Promise<DirectoryLoadOutcome> => {
      const releaseSlot = cycleFetch ? () => {} : await acquireFetchSlot();
      try {
        const beforeFetch = currentSupersededOutcome(directory, generation);
        if (beforeFetch) return beforeFetch;
        const result = await (cycleFetch || fetchSessionHistoryRef.current)(directoryPath, {
          limit: directorySessionPageSize,
          includeRunnerSnapshots: true,
        });
        const superseded = currentSupersededOutcome(directory, generation);
        if (superseded) return superseded;
        if (scopeRef.current !== requestScope) return { status: "superseded", directoryId: directory.id, directoryPath, reason: "newer_request" };
        const currentConnection = requestScope.runnerWebSocketManager?.getSnapshot();
        if (requestConnection?.connectionState === "ready" && currentConnection && (
          currentConnection.connectionState !== "ready" || currentConnection.generation !== requestConnection.generation
          || currentConnection.connectionId !== requestConnection.connectionId || currentConnection.url !== requestConnection.url
        )) throw new Error("Session list connection changed");
        const latest = directorySessionsByIdRef.current[directory.id] || previous;
        const errors = result.partialErrors || [];
        const failedBackends = new Set(errors.map((error) => String(error.backendId || "")));
        const received = new Set(result.entries.map((entry) => `${entry.backendId}:${entry.sessionId}`));
        const entries = errors.length > 0
          ? [...result.entries, ...latest.entries.filter((entry) => (
            (failedBackends.has("") || failedBackends.has(entry.backendId)) && !received.has(`${entry.backendId}:${entry.sessionId}`)
          ))]
          : result.entries;
        if (errors.length > 0) entries.sort((a, b) => (
          (new Date(String(b.updatedAt || "")).getTime() || 0) - (new Date(String(a.updatedAt || "")).getTime() || 0)
        ));
        const state: DirectorySessionTreeState = {
          ...latest,
          loading: false,
          refreshing: false,
          loadingMore: false,
          loaded: true,
          fetchedAtMs: Date.now(),
          error: errors.map((error) => error.message || error.code || "Session backend failed").join("; "),
          latestSessionId: result.latestSessionId,
          nextCursor: errors.length > 0 ? "" : result.nextCursor,
          hasMore: errors.length === 0 && Boolean(result.nextCursor),
          entries: applyReadOverrides(entries, readOverrides),
          childrenByParentId: latest.childrenByParentId || {},
        };
        commitTrees({ ...directorySessionsByIdRef.current, [directory.id]: state });
        return errors.length > 0
          ? { status: "failed", directoryId: directory.id, directoryPath, error: state.error, hasUsableData: true }
          : { status: "success", directoryId: directory.id, directoryPath, state };
      } catch (error) {
        if (scopeRef.current !== requestScope) return { status: "superseded", directoryId: directory.id, directoryPath, reason: "newer_request" };
        const superseded = currentSupersededOutcome(directory, generation);
        if (superseded) return superseded;
        const latest = directorySessionsByIdRef.current[directory.id] || previous;
        const nextState: DirectorySessionTreeState = {
          ...latest,
          loading: false,
          refreshing: false,
          loadingMore: false,
          error: error instanceof Error ? error.message : String(error),
        };
        commitTrees({ ...directorySessionsByIdRef.current, [directory.id]: nextState });
        return {
          status: "failed",
          directoryId: directory.id,
          directoryPath,
          error: nextState.error,
          hasUsableData: hasUsableTree(nextState),
        };
      } finally {
        releaseSlot();
        readOverridesByActiveFetchRef.current.delete(readOverrides);
        if (inFlightByKeyRef.current.get(key) === request) inFlightByKeyRef.current.delete(key);
      }
    })();
    inFlightByKeyRef.current.set(key, request);
    return request;
  }, [
    acquireFetchSlot,
    commitTrees,
    currentSupersededOutcome,
    directorySessionPageSize,
    directorySessionPrefetchTtlMs,
    emptyDirectorySessionTreeState,
    nextGeneration,
  ]);

  const ensureDirectorySessionTree = useCallback((
    directory: RegisteredDirectoryEntry,
    reason: DirectorySessionSyncReason
  ) => loadFirstPage(directory, "ensure", reason), [loadFirstPage]);

  const refreshDirectorySessionTree = useCallback((
    directory: RegisteredDirectoryEntry,
    reason: DirectorySessionSyncReason
  ) => loadFirstPage(directory, "refresh", reason), [loadFirstPage]);

  const refreshStaleDirectorySessions = useCallback((counts: UnreadSessionCountSnapshot["directoryCounts"]) => {
    const scope = scopeRef.current;
    const activity = new Map(counts.map(({ directory, latestUpdatedAt }) => [directory, latestUpdatedAt]));
    for (const target of registeredDirectoriesRef.current) {
      const refreshIfStale = () => {
        if (scope !== scopeRef.current || !bootstrapReadyRef.current) return;
        const tree = directorySessionsByIdRef.current[target.id];
        if (!tree?.loaded || tree.refreshing) return;
        const latestMs = Date.parse(activity.get(target.path) || activity.get(tree.entries[0]?.directory) || "");
        if (!Number.isFinite(latestMs) || tree.entries.some((entry) => Date.parse(entry.updatedAt) >= latestMs)) return;
        void refreshDirectorySessionTree(target, "session_completed");
      };
      // A live completion may already be fetching the same update.
      const pending = inFlightByKeyRef.current.get(`${target.id}\u0000${target.path}`);
      if (pending) void pending.then(refreshIfStale);
      else refreshIfStale();
    }
  }, [refreshDirectorySessionTree]);

  const loadMoreDirectorySessionTree = useCallback(async (
    directoryId: string,
    directoryPathRaw: string
  ) => {
    const directoryPath = normalizeDirectoryPath(directoryPathRaw);
    const current = directorySessionsByIdRef.current[directoryId];
    if (
      !current ||
      current.loading ||
      current.refreshing ||
      current.loadingMore ||
      !current.hasMore ||
      !current.nextCursor
    ) return;
    const requestScope = scopeRef.current;
    const generation = generationByDirectoryIdRef.current.get(directoryId) || 0;
    commitTrees({
      ...directorySessionsByIdRef.current,
      [directoryId]: { ...current, loadingMore: true, error: "" },
    });
    const readOverrides = new Map<string, string>();
    readOverridesByActiveFetchRef.current.add(readOverrides);
    try {
      const result = await fetchSessionHistoryRef.current(directoryPath, {
        limit: directorySessionPageSize,
        cursor: current.nextCursor,
      });
      if (
        scopeRef.current !== requestScope ||
        (generationByDirectoryIdRef.current.get(directoryId) || 0) !== generation ||
        registeredDirectoryPathByIdRef.current.get(directoryId) !== directoryPath
      ) return;
      const latest = directorySessionsByIdRef.current[directoryId] || current;
      const existingIds = new Set(latest.entries.map((entry) => entry.sessionId));
      const appended = applyReadOverrides(result.entries, readOverrides)
        .filter((entry) => !existingIds.has(entry.sessionId));
      // all-backends合成のページはBackendごとに時間範囲が異なる(例: 1ページ目の
      // claude末尾が8/7でも2ページ目のcodex先頭は8/21)。単純連結だと新しい
      // セッションが古いものの下に出るため、表示順は常にupdatedAtで並べ直す。
      const mergedEntries = [...latest.entries, ...appended].sort((a, b) => (
        (new Date(String(b.updatedAt || "")).getTime() || 0)
        - (new Date(String(a.updatedAt || "")).getTime() || 0)
      ));
      commitTrees({
        ...directorySessionsByIdRef.current,
        [directoryId]: {
          ...latest,
          loadingMore: false,
          fetchedAtMs: Date.now(),
          error: (result.partialErrors || []).map((error) => error.message || error.code || "Session backend failed").join("; "),
          nextCursor: result.partialErrors?.length ? "" : result.nextCursor,
          hasMore: !result.partialErrors?.length && Boolean(result.nextCursor),
          entries: mergedEntries,
        },
      });
    } catch (error) {
      const latest = directorySessionsByIdRef.current[directoryId];
      if (
        !latest || scopeRef.current !== requestScope ||
        (generationByDirectoryIdRef.current.get(directoryId) || 0) !== generation
      ) return;
      commitTrees({
        ...directorySessionsByIdRef.current,
        [directoryId]: {
          ...latest,
          loadingMore: false,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    } finally {
      readOverridesByActiveFetchRef.current.delete(readOverrides);
    }
  }, [commitTrees, directorySessionPageSize]);

  const loadSessionChildTrees = useCallback((
    directoryId: string,
    directoryPathRaw: string,
    parentSessionIdsRaw: string[]
  ): Promise<void> => {
    const directoryPath = normalizeDirectoryPath(directoryPathRaw);
    const parentIds = Array.from(new Set(
      parentSessionIdsRaw.map((value) => String(value || "").trim()).filter(Boolean)
    ));
    const requestScope = scopeRef.current;
    const current = directorySessionsByIdRef.current[directoryId] || emptyDirectorySessionTreeState;
    if (parentIds.length <= 0 || registeredDirectoryPathByIdRef.current.get(directoryId) !== directoryPath) return Promise.resolve();
    const joined = parentIds.flatMap((parentId) => {
      const request = inFlightChildByKeyRef.current.get(`${directoryId}\u0000${parentId}`);
      return request ? [request] : [];
    });
    const pendingParentIds = parentIds.filter((parentId) => (
      !inFlightChildByKeyRef.current.has(`${directoryId}\u0000${parentId}`)
    ));
    if (pendingParentIds.length <= 0) return Promise.all(joined).then(() => undefined);
    const nextChildren = { ...current.childrenByParentId };
    for (const parentId of pendingParentIds) {
      nextChildren[parentId] = {
        ...(current.childrenByParentId[parentId] || EMPTY_SESSION_CHILD_TREE_STATE),
        loading: true,
        error: "",
      };
    }
    commitTrees({
      ...directorySessionsByIdRef.current,
      [directoryId]: {
        ...current,
        childrenByParentId: nextChildren,
      },
    });
    const readOverrides = new Map<string, string>();
    readOverridesByActiveFetchRef.current.add(readOverrides);
    let request!: Promise<void>;
    request = (async () => {
      try {
        const entriesByParentId = await fetchSessionChildrenHistoryRef.current(pendingParentIds, directoryPath, {
          limit: 50,
          includeRunnerSnapshots: true,
        });
        if (scopeRef.current !== requestScope || registeredDirectoryPathByIdRef.current.get(directoryId) !== directoryPath) return;
        const latest = directorySessionsByIdRef.current[directoryId];
        if (!latest) return;
        const loadedChildren = { ...latest.childrenByParentId };
        for (const parentId of pendingParentIds) {
          loadedChildren[parentId] = {
            loading: false,
            loaded: true,
            error: "",
            entries: applyReadOverrides(entriesByParentId[parentId] || [], readOverrides),
          };
        }
        commitTrees({
          ...directorySessionsByIdRef.current,
          [directoryId]: {
            ...latest,
            childrenByParentId: loadedChildren,
          },
        });
      } catch (error) {
        const latest = directorySessionsByIdRef.current[directoryId];
        if (
          !latest || scopeRef.current !== requestScope ||
          registeredDirectoryPathByIdRef.current.get(directoryId) !== directoryPath
        ) return;
        const failedChildren = { ...latest.childrenByParentId };
        for (const parentId of pendingParentIds) {
          failedChildren[parentId] = {
            ...(latest.childrenByParentId[parentId] || EMPTY_SESSION_CHILD_TREE_STATE),
            loading: false,
            loaded: true,
            error: error instanceof Error ? error.message : String(error),
          };
        }
        commitTrees({
          ...directorySessionsByIdRef.current,
          [directoryId]: {
            ...latest,
            childrenByParentId: failedChildren,
          },
        });
      } finally {
        readOverridesByActiveFetchRef.current.delete(readOverrides);
        for (const parentId of pendingParentIds) {
          const key = `${directoryId}\u0000${parentId}`;
          if (inFlightChildByKeyRef.current.get(key) === request) {
            inFlightChildByKeyRef.current.delete(key);
          }
        }
      }
    })();
    for (const parentId of pendingParentIds) {
      inFlightChildByKeyRef.current.set(`${directoryId}\u0000${parentId}`, request);
    }
    return Promise.all([...joined, request]).then(() => undefined);
  }, [commitTrees, emptyDirectorySessionTreeState]);

  const loadSessionChildTreesForSessions = useCallback((
    parentSessionIdsRaw: string[],
    directoryPathRaw: string
  ): Promise<void> => {
    const parentIds = Array.from(new Set(
      parentSessionIdsRaw.map((value) => String(value || "").trim()).filter(Boolean)
    ));
    if (parentIds.length <= 0) return Promise.resolve();
    // 表示側(ChatSessionSubagentList)と同じ解決規則で、childrenByParentIdの
    // 読み書き先ディレクトリを揃える。
    const directory = findDirectoryForSessionTree(
      registeredDirectoriesRef.current,
      directorySessionsByIdRef.current,
      parentIds,
      normalizeDirectoryPath(directoryPathRaw),
    );
    if (!directory) return Promise.resolve();
    return loadSessionChildTrees(directory.id, directory.path, parentIds);
  }, [loadSessionChildTrees]);

  const watchedChildTargets = useCallback(() => {
    const targets = new Map<string, { directoryPath: string; parentIds: Set<string> }>();
    for (const watch of childWatchesRef.current.values()) {
      const directory = findDirectoryForSessionTree(registeredDirectoriesRef.current, directorySessionsByIdRef.current,
        watch.parentIds, watch.directoryPath);
      if (!directory) continue;
      const target = targets.get(directory.id) || { directoryPath: directory.path, parentIds: new Set<string>() };
      watch.parentIds.forEach((id) => target.parentIds.add(id));
      targets.set(directory.id, target);
    }
    return targets;
  }, []);

  const refreshSessionChildTreesAtBoundary = useCallback((
    sessionIdRaw: string | null,
    relationship: "parent_changed" | "child_completed",
    backendId?: string,
  ): Promise<void> => {
    const sessionId = String(sessionIdRaw || "").trim();
    if (sessionIdRaw !== null && !sessionId) return Promise.resolve();
    const requestScope = scopeRef.current;
    const targets: Array<{ directoryId: string; directoryPath: string; parentId: string }> = [];
    for (const [directoryId, { directoryPath, parentIds }] of watchedChildTargets()) {
      const state = directorySessionsByIdRef.current[directoryId];
      for (const parentId of parentIds) {
        const childState = state?.childrenByParentId[parentId];
        const parents = state?.entries.filter((entry) => entry.sessionId === parentId) || [];
        if (backendId && parents.length > 0 && !parents.some((entry) => entry.backendId === backendId)) continue;
        const matches = relationship === "parent_changed"
          ? sessionIdRaw === null || parentId === sessionId
          : childState?.entries.some((entry) => entry.sessionId === sessionId);
        if (matches) targets.push({ directoryId, directoryPath, parentId });
      }
    }
    const idleParentsByDirectory = new Map<string, { path: string; parents: string[] }>();
    const pending = targets.filter(({ directoryId, directoryPath, parentId }) => {
      const key = `${directoryId}\u0000${parentId}`;
      if (inFlightChildByKeyRef.current.has(key) || refreshAfterActiveChildByKeyRef.current.has(key)) return true;
      const group = idleParentsByDirectory.get(directoryId) || { path: directoryPath, parents: [] };
      group.parents.push(parentId);
      idleParentsByDirectory.set(directoryId, group);
      return false;
    });
    const requests = Array.from(idleParentsByDirectory, ([directoryId, group]) => (
      loadSessionChildTrees(directoryId, group.path, group.parents.sort())
    ));
    return Promise.all([...requests, ...pending.map(({ directoryId, directoryPath, parentId }) => {
      const key = `${directoryId}\u0000${parentId}`;
      const queued = refreshAfterActiveChildByKeyRef.current.get(key);
      if (queued) {
        dirtyChildRefreshKeysRef.current.add(key);
        return queued;
      }
      const active = inFlightChildByKeyRef.current.get(key);
      if (!active) return loadSessionChildTrees(directoryId, directoryPath, [parentId]);
      dirtyChildRefreshKeysRef.current.add(key);
      let refreshAfterActive!: Promise<void>;
      refreshAfterActive = (async () => {
        await active;
        while (scopeRef.current === requestScope && dirtyChildRefreshKeysRef.current.delete(key)) {
          if (!watchedChildTargets().get(directoryId)?.parentIds.has(parentId)) break;
          await loadSessionChildTrees(directoryId, directoryPath, [parentId]);
        }
      })().finally(() => {
        if (refreshAfterActiveChildByKeyRef.current.get(key) === refreshAfterActive) {
          refreshAfterActiveChildByKeyRef.current.delete(key);
          dirtyChildRefreshKeysRef.current.delete(key);
        }
      });
      refreshAfterActiveChildByKeyRef.current.set(key, refreshAfterActive);
      return refreshAfterActive;
    })]).then(() => undefined);
  }, [loadSessionChildTrees, watchedChildTargets]);

  const watchSessionChildTreesForSessions = useCallback((parentIdsRaw: string[], directoryPath: string) => {
    const parentIds = [...new Set(parentIdsRaw.map((id) => String(id || "").trim()).filter(Boolean))];
    if (!parentIds.length) return () => {};
    const token = Symbol();
    childWatchesRef.current.set(token, { directoryPath: normalizeDirectoryPath(directoryPath), parentIds });
    const directory = findDirectoryForSessionTree(registeredDirectoriesRef.current, directorySessionsByIdRef.current,
      parentIds, normalizeDirectoryPath(directoryPath));
    if (directory && bootstrapReadyRef.current) {
      if (parentIds.some((id) => inFlightChildByKeyRef.current.has(`${directory.id}\u0000${id}`))) {
        void refreshSessionChildTreesAtBoundary(null, "parent_changed");
      } else void loadSessionChildTrees(directory.id, directory.path, parentIds);
    }
    return () => { childWatchesRef.current.delete(token); };
  }, [loadSessionChildTrees, refreshSessionChildTreesAtBoundary]);

  const reconcileDirectorySessionTree = useCallback((
    directoryRaw: string,
    requestedDirectoryRaw?: string
  ) => {
    const directoryPaths = new Set([
      normalizeDirectoryPath(directoryRaw),
      normalizeDirectoryPath(requestedDirectoryRaw),
    ].filter(Boolean));
    const target = registeredDirectoriesRef.current.find((directory) => (
      directoryPaths.has(normalizeDirectoryPath(directory.path))
      || directorySessionsByIdRef.current[directory.id]?.entries.some(
        (entry) => directoryPaths.has(normalizeDirectoryPath(entry.directory))
      )
    ));
    if (!target) {
      return Promise.resolve<DirectoryLoadOutcome>({
        status: "skipped",
        directoryId: "",
        directoryPath: normalizeDirectoryPath(directoryRaw),
        reason: "not_registered",
        hasUsableData: false,
      });
    }
    const requestScope = scopeRef.current;
    nextGeneration(target.id);
    supersededReasonByDirectoryIdRef.current.set(target.id, "newer_request");
    const currentTrees = directorySessionsByIdRef.current;
    commitTrees({
      ...currentTrees,
      [target.id]: { ...emptyDirectorySessionTreeState, childrenByParentId: {} },
    });
    return refreshDirectorySessionTree(target, "read_reconcile").then(async (outcome) => {
      if (scopeRef.current === requestScope && bootstrapReadyRef.current) {
        await refreshSessionChildTreesAtBoundary(null, "parent_changed");
      }
      return outcome;
    });
  }, [
    commitTrees,
    emptyDirectorySessionTreeState,
    nextGeneration,
    refreshDirectorySessionTree,
    refreshSessionChildTreesAtBoundary,
  ]);

  useEffect(() => {
    if (!runnerWebSocketManager) return;
    return subscribeSessionChildrenChanges(runnerWebSocketManager, (sessionId, relationship, backendId) => {
      if (bootstrapReadyRef.current) void refreshSessionChildTreesAtBoundary(sessionId, relationship, backendId);
    });
  }, [runnerWebSocketManager, refreshSessionChildTreesAtBoundary]);

  const runSyncCycle = useCallback(async (intent: RegisteredSyncIntent) => {
    const cycleId = ++nextCycleIdRef.current;
    activeSyncIntentRef.current = intent;
    const initialTrees = directorySessionsByIdRef.current;
    const phase = intent.targets.some((target) => !hasUsableTree(initialTrees[target.id]))
      ? "loading"
      : "refreshing";
    const startedAtMs = Date.now();
    const initial: DirectorySessionSyncState = {
      ...IDLE_DIRECTORY_SESSION_SYNC,
      cycleId,
      targetRevision: intent.targetRevision,
      requestedMode: intent.mode,
      phase,
      totalCount: intent.targets.length,
      pendingCount: intent.targets.length,
      progress: intent.targets.length <= 0 ? 1 : 0,
      startedAtMs,
    };
    setDirectorySessionSync(initial);
    if (intent.targets.length <= 0) {
      setDirectorySessionSync({ ...initial, phase: "complete", completedAtMs: Date.now() });
      return;
    }
    const runTarget = async (target: RegisteredDirectoryEntry, cycleFetch?: Parameters<typeof loadFirstPage>[3]) => {
      setDirectorySessionSync((current) => current.cycleId !== cycleId ? current : {
        ...current,
        pendingCount: current.pendingCount - 1,
        activeCount: current.activeCount + 1,
      });
      const outcome = await loadFirstPage(target, intent.mode, Array.from(intent.reasons)[0] || "drawer_open", cycleFetch);
      setDirectorySessionSync((current) => {
        if (current.cycleId !== cycleId) return current;
        const succeededCount = current.succeededCount + (outcome.status === "success" ? 1 : 0);
        const skippedCount = current.skippedCount + (outcome.status === "skipped" ? 1 : 0);
        const failedCount = current.failedCount + (outcome.status === "failed" ? 1 : 0);
        const supersededCount = current.supersededCount + (outcome.status === "superseded" ? 1 : 0);
        const completedCount = succeededCount + skippedCount + failedCount + supersededCount;
        return {
          ...current,
          activeCount: current.activeCount - 1,
          succeededCount,
          skippedCount,
          failedCount,
          supersededCount,
          completedCount,
          progress: completedCount / current.totalCount,
        };
      });
    };
    const batchFetch = fetchSessionHistoryBatchRef.current;
    const pending = new Map<string, { resolve: (result: LlmSessionHistoryResult) => void; reject: (error: Error) => void }[]>();
    const collect: NonNullable<Parameters<typeof loadFirstPage>[3]> = (directory) => new Promise((resolve, reject) => {
      const waiting = pending.get(directory) || [];
      waiting.push({ resolve, reject });
      pending.set(directory, waiting);
    });
    // Start the existing load boundary before sending: generations, read overrides and joins remain shared.
    const work = intent.targets.map((target) => runTarget(target, collect));
    if (pending.size > 0) {
      try {
        const groups = await batchFetch([...pending.keys()], { limit: directorySessionPageSize, includeRunnerSnapshots: true });
        for (const [directory, waiting] of pending) {
          const group = groups.find((entry) => entry.cwd === directory);
          for (const waiter of waiting) {
            if (group?.result) waiter.resolve(group.result);
            else waiter.reject(group?.error || new Error("Session batch result missing"));
          }
        }
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        for (const waiting of pending.values()) for (const waiter of waiting) waiter.reject(failure);
      }
    }
    await Promise.all(work);
    setDirectorySessionSync((current) => {
      if (current.cycleId !== cycleId) return current;
      const usableCountAfterCycle = intent.targets.filter((target) => (
        registeredDirectoryPathByIdRef.current.get(target.id) === target.path &&
        hasUsableTree(directorySessionsByIdRef.current[target.id])
      )).length;
      const terminalPhase = current.failedCount <= 0
        ? "complete"
        : usableCountAfterCycle > 0
          ? "partial_error"
          : "error";
      return {
        ...current,
        phase: terminalPhase,
        pendingCount: 0,
        activeCount: 0,
        usableCountAfterCycle,
        progress: 1,
        completedAtMs: Date.now(),
      };
    });
  }, [directorySessionPageSize, loadFirstPage]);

  const startSyncDrain = useCallback(() => {
    // ブートストラップ前はintentを保留したまま開始しない(bootstrapReadyのeffectがdrainする)。
    if (!bootstrapReadyRef.current) return Promise.resolve();
    if (syncDrainPromiseRef.current) return syncDrainPromiseRef.current;
    let drain: Promise<void>;
    const drainScope = scopeRef.current;
    drain = (async () => {
      while (queuedSyncIntentRef.current && bootstrapReadyRef.current && scopeRef.current === drainScope) {
        const intent = queuedSyncIntentRef.current;
        queuedSyncIntentRef.current = null;
        // ターゲットは実行時点の登録ディレクトリで再構築する(保留中にロードされた
        // ディレクトリ・enqueue後の変更を取り込む)。
        const ordered = buildTargetSnapshot(registeredDirectoriesRef.current);
        await runSyncCycle({
          ...intent,
          targetKey: ordered.key,
          targetRevision: targetRevisionRef.current,
          targets: ordered.targets,
        });
      }
    })().finally(() => {
      if (syncDrainPromiseRef.current === drain) {
        activeSyncIntentRef.current = null;
        syncDrainPromiseRef.current = null;
      }
      if (queuedSyncIntentRef.current) void startSyncDrain();
    });
    syncDrainPromiseRef.current = drain;
    return drain;
  }, [runSyncCycle]);

  const enqueueRegisteredSync = useCallback((
    mode: "ensure" | "refresh",
    reason: DirectorySessionSyncReason
  ) => {
    const targetSnapshot = buildTargetSnapshot(registeredDirectoriesRef.current);
    const active = activeSyncIntentRef.current;
    if (
      active &&
      active.targetKey === targetSnapshot.key &&
      (active.mode === "refresh" || mode === "ensure") &&
      !queuedSyncIntentRef.current
    ) {
      active.reasons.add(reason);
      return syncDrainPromiseRef.current || Promise.resolve();
    }
    const queued = queuedSyncIntentRef.current;
    queuedSyncIntentRef.current = {
      mode: queued?.mode === "refresh" || mode === "refresh" ? "refresh" : "ensure",
      reasons: new Set([...(queued?.reasons || []), reason]),
      targetKey: targetSnapshot.key,
      targetRevision: targetRevisionRef.current,
      targets: targetSnapshot.targets,
    };
    return startSyncDrain();
  }, [startSyncDrain]);
  enqueueRegisteredSyncRef.current = enqueueRegisteredSync;

  // ブートストラップ完了時、保留中のintentをdrainする(起動前に積まれたscreen_mount等の
  // ensureがロード後の登録ディレクトリで追随する)。
  useEffect(() => {
    if (!canSync) return;
    if (queuedSyncIntentRef.current) void startSyncDrain();
  }, [canSync, connection, startSyncDrain]);

  const ensureRegisteredDirectorySessions = useCallback((
    reason: DirectorySessionSyncReason
  ) => enqueueRegisteredSync("ensure", reason), [enqueueRegisteredSync]);

  const refreshRegisteredDirectorySessions = useCallback((
    reason: DirectorySessionSyncReason
  ) => enqueueRegisteredSync("refresh", reason), [enqueueRegisteredSync]);

  const prepareDirectorySessionTargetChange = useCallback((params: {
    nextRegisteredDirectories: RegisteredDirectoryEntry[];
    transitions: DirectoryTargetTransition[];
  }) => {
    const targetSnapshot = buildTargetSnapshot(params.nextRegisteredDirectories);
    let nextTrees = { ...directorySessionsByIdRef.current };
    for (const transition of params.transitions) {
      if (transition.kind === "same_identity") {
        const fromState = nextTrees[transition.fromId];
        const toState = nextTrees[transition.toId];
        if (!toState && fromState) {
          nextTrees[transition.toId] = rewriteTreeDirectory(
            fromState,
            normalizeDirectoryPath(transition.fromPath),
            normalizeDirectoryPath(transition.toPath)
          );
        } else if (toState) {
          nextTrees[transition.toId] = rewriteTreeDirectory(
            toState,
            normalizeDirectoryPath(transition.fromPath),
            normalizeDirectoryPath(transition.toPath)
          );
        }
        if (transition.fromId !== transition.toId) delete nextTrees[transition.fromId];
        supersededReasonByDirectoryIdRef.current.set(transition.fromId, "identity_merged");
        supersededReasonByDirectoryIdRef.current.set(transition.toId, "identity_merged");
        nextGeneration(transition.fromId);
        nextGeneration(transition.toId);
      } else {
        const directoryId = transition.directoryId;
        delete nextTrees[directoryId];
        supersededReasonByDirectoryIdRef.current.set(
          directoryId,
          transition.kind === "remove" ? "removed" : "path_changed"
        );
        nextGeneration(directoryId);
      }
    }
    registeredDirectoriesRef.current = targetSnapshot.targets;
    registeredTargetKeyRef.current = targetSnapshot.key;
    registeredDirectoryPathByIdRef.current = new Map(
      targetSnapshot.targets.map((directory) => [directory.id, directory.path])
    );
    targetRevisionRef.current += 1;
    commitTrees(nextTrees);
    void enqueueRegisteredSyncRef.current("ensure", "registered_targets_changed");
  }, [commitTrees, nextGeneration]);

  useEffect(() => {
    const nextSnapshot = buildTargetSnapshot(registeredDirectories);
    if (nextSnapshot.key === registeredTargetKeyRef.current) return;
    const previousById = new Map(
      registeredDirectoriesRef.current.map((directory) => [directory.id, directory])
    );
    const nextById = new Map(nextSnapshot.targets.map((directory) => [directory.id, directory]));
    const transitions: DirectoryTargetTransition[] = [];
    for (const previous of previousById.values()) {
      const next = nextById.get(previous.id);
      if (!next) {
        transitions.push({ kind: "remove", directoryId: previous.id, fromPath: previous.path });
      } else if (next.path !== previous.path) {
        transitions.push({
          kind: "replace",
          directoryId: previous.id,
          fromPath: previous.path,
          toPath: next.path,
        });
      }
    }
    prepareDirectorySessionTargetChange({
      nextRegisteredDirectories: nextSnapshot.targets,
      transitions,
    });
  }, [prepareDirectorySessionTargetChange, registeredDirectories]);

  const appliedScopeRef = useRef(scopeRef.current);
  useEffect(() => {
    if (appliedScopeRef.current === scopeRef.current) return;
    appliedScopeRef.current = scopeRef.current;
    for (const directoryId of generationByDirectoryIdRef.current.keys()) nextGeneration(directoryId);
    inFlightByKeyRef.current.clear();
    refreshAfterActiveByKeyRef.current.clear();
    inFlightChildByKeyRef.current.clear();
    refreshAfterActiveChildByKeyRef.current.clear();
    dirtyChildRefreshKeysRef.current.clear();
    activeSyncIntentRef.current = null;
    syncDrainPromiseRef.current = null;
    queuedSyncIntentRef.current = null;
    setDirectorySessionSync({ ...IDLE_DIRECTORY_SESSION_SYNC, cycleId: ++nextCycleIdRef.current });
    commitTrees({});
    void enqueueRegisteredSyncRef.current("refresh", "auth_recovery");
  }, [runnerWebSocketManager, connectionScope, commitTrees, nextGeneration]);

  useEffect(() => {
    if (!canSync) return;
    // Watches are raw demand intents; late settings/directories are resolved
    // here without making child-cache commits trigger another network fetch.
    void refreshSessionChildTreesAtBoundary(null, "parent_changed");
  }, [canSync, connection, connectionScope, initialTargets.key, refreshSessionChildTreesAtBoundary, runnerWebSocketManager]);

  const toggleDirectoryExpanded = useCallback((directoryId: string) => {
    setExpandedDirectoryIds((current) => current.includes(directoryId)
      ? current.filter((id) => id !== directoryId)
      : [...current, directoryId]);
  }, [setExpandedDirectoryIds]);

  return {
    directorySessionSync,
    ensureDirectorySessionTree,
    ensureRegisteredDirectorySessions,
    applyDirectoryLastReadAtToDirectoryTrees,
    applySessionLastReadAtByIdToDirectoryTrees,
    loadMoreDirectorySessionTree,
    loadSessionChildTreesForSessions,
    watchSessionChildTreesForSessions,
    refreshSessionChildTreesAtBoundary,
    prepareDirectorySessionTargetChange,
    reconcileDirectorySessionTree,
    refreshStaleDirectorySessions,
    refreshDirectorySessionTree,
    refreshRegisteredDirectorySessions,
    toggleDirectoryExpanded,
  };
}
