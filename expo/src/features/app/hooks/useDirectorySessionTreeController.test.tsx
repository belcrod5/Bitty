import { useState, useEffect } from "react";
import { act, renderHook } from "@testing-library/react-native";
import type { DirectorySessionTreeState } from "../components/AppDrawer";
import type { LlmSessionHistoryBatchGroup, LlmSessionHistoryEntry } from "./useLlmSessionExplorer";
import { useDirectorySessionTreeController } from "./useDirectorySessionTreeController";

function session(lastReadAt = "", sessionId = "session-1"): LlmSessionHistoryEntry {
  return {
    backendId: "codex",
    sessionId,
    parentSessionId: "",
    directory: "/workspace",
    updatedAt: "2026-07-29T01:00:00.000Z",
    lastReadAt,
    source: "cli",
    cwd: "/workspace",
    firstUserMessage: "session",
    agentRole: "",
    agentDisplayName: "",
    contextUsedPct: null,
    modelRef: "",
    reasoningEffort: "",
  };
}

const emptyState: DirectorySessionTreeState = {
  loading: false,
  refreshing: false,
  loadingMore: false,
  loaded: false,
  fetchedAtMs: 0,
  error: "",
  latestSessionId: "",
  nextCursor: "",
  hasMore: false,
  entries: [],
  childrenByParentId: {},
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

const workspaceDirectory = {
  id: "workspace",
  path: "/workspace",
  displayName: "Workspace",
  markerColor: "none" as const,
};

// Existing per-directory response fixtures describe the groups returned by one batch.
function batchGroups(fetchPage: jest.Mock) {
  return async (directories: string[], options: { limit: number; includeRunnerSnapshots?: boolean }) => Promise.all(
    directories.map(async (cwd): Promise<LlmSessionHistoryBatchGroup> => {
      try { return { cwd, result: await fetchPage(cwd, options) }; }
      catch (error) { return { cwd, error: error instanceof Error ? error : new Error(String(error)) }; }
    })
  );
}

function useTestController(params: {
  registeredDirectories?: typeof workspaceDirectory[];
  initialTrees?: Record<string, DirectorySessionTreeState>;
  concurrency?: number;
  fetchSessionHistory: jest.Mock;
  fetchSessionChildrenHistory?: jest.Mock;
  fetchSessionHistoryBatch?: jest.Mock;
  runnerWebSocketManager?: Parameters<typeof useDirectorySessionTreeController>[0]["runnerWebSocketManager"];
  connectionScope?: string;
  watchedParents?: Array<{ parents: string[]; directory: string }>;
}) {
  const [directorySessionsById, setDirectorySessionsById] = useState<
    Record<string, DirectorySessionTreeState>
  >(params.initialTrees || {});
  const controller = useDirectorySessionTreeController({
    directorySessionsById,
    setDirectorySessionsById,
    setExpandedDirectoryIds: jest.fn(),
    fetchSessionHistory: params.fetchSessionHistory,
    fetchSessionHistoryBatch: params.fetchSessionHistoryBatch || batchGroups(params.fetchSessionHistory),
    runnerWebSocketManager: params.runnerWebSocketManager,
    connectionScope: params.connectionScope,
    fetchSessionChildrenHistory: params.fetchSessionChildrenHistory || jest.fn(async () => ({})),
    emptyDirectorySessionTreeState: emptyState,
    directorySessionPageSize: 5,
    directorySessionPrefetchTtlMs: 60_000,
    directorySessionPrefetchConcurrency: params.concurrency || 2,
    registeredDirectories: params.registeredDirectories || [workspaceDirectory],
  });
  const watchKey = JSON.stringify(params.watchedParents || []);
  useEffect(() => {
    const releases = (JSON.parse(watchKey) as Array<{ parents: string[]; directory: string }>)
      .map((target) => controller.watchSessionChildTreesForSessions(target.parents, target.directory));
    return () => releases.forEach((release) => release());
  }, [watchKey, controller.watchSessionChildTreesForSessions]);
  return { controller, directorySessionsById };
}

test("applies a session read timestamp only to the matching provider identity", async () => {
  const codex = session("", "shared");
  const claude = { ...codex, backendId: "claude" };
  const { result } = await renderHook(() => useTestController({
    initialTrees: {
      workspace: { ...emptyState, loaded: true, entries: [codex, claude] },
    },
    fetchSessionHistory: jest.fn(),
  }));

  await act(async () => {
    result.current.controller.applySessionLastReadAtByIdToDirectoryTrees(
      new Map([["shared", "2026-08-24T02:00:00.000Z"]]),
      "/workspace",
      "claude",
    );
    await Promise.resolve();
  });

  expect(result.current.directorySessionsById.workspace.entries.map((entry) => ({
    backendId: entry.backendId,
    lastReadAt: entry.lastReadAt,
  }))).toEqual([
    { backendId: "codex", lastReadAt: "" },
    { backendId: "claude", lastReadAt: "2026-08-24T02:00:00.000Z" },
  ]);
});

test("does not let a stale directory fetch overwrite a read mutation made while loading", async () => {
  const fetchResult = deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>();
  const { result } = await renderHook(() => {
    const [directorySessionsById, setDirectorySessionsById] = useState<
      Record<string, DirectorySessionTreeState>
    >({
      workspace: {
        ...emptyState,
        loaded: true,
        entries: [session()],
      },
    });
    const controller = useDirectorySessionTreeController({
      directorySessionsById,
      setDirectorySessionsById,
      setExpandedDirectoryIds: jest.fn(),
      fetchSessionHistory: jest.fn(() => fetchResult.promise),
      fetchSessionHistoryBatch: batchGroups(jest.fn(() => fetchResult.promise)),
      fetchSessionChildrenHistory: jest.fn(async () => ({})),
      emptyDirectorySessionTreeState: emptyState,
      directorySessionPageSize: 5,
      directorySessionPrefetchTtlMs: 1,
      directorySessionPrefetchConcurrency: 1,
      registeredDirectories: [{
        id: "workspace",
        path: "/workspace",
        displayName: "Workspace",
        markerColor: "none",
      }],
    });
    return {
      controller,
      directorySessionsById,
      markRead: () => {
        controller.applySessionLastReadAtByIdToDirectoryTrees(new Map([[
          "session-1",
          "2026-07-29T02:00:00.000Z",
        ]]));
      },
    };
  });

  let loading!: Promise<unknown>;
  await act(async () => {
    loading = result.current.controller.refreshDirectorySessionTree({
      id: "workspace",
      path: "/workspace",
      displayName: "Workspace",
      markerColor: "none",
    }, "manual_refresh");
    await Promise.resolve();
  });
  await act(async () => {
    result.current.markRead();
  });
  await act(async () => {
    fetchResult.resolve({
      latestSessionId: "session-1",
      nextCursor: "",
      entries: [session()],
    });
    await loading;
  });

  expect(result.current.directorySessionsById.workspace.entries[0].lastReadAt)
    .toBe("2026-07-29T02:00:00.000Z");
});

test("applies a read completed while an unknown load-more page is in flight", async () => {
  const fetchResult = deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>();
  const { result } = await renderHook(() => {
    const [directorySessionsById, setDirectorySessionsById] = useState<
      Record<string, DirectorySessionTreeState>
    >({
      workspace: {
        ...emptyState,
        loaded: true,
        nextCursor: "page-2",
        hasMore: true,
        entries: [session("", "page-1")],
      },
    });
    const controller = useDirectorySessionTreeController({
      directorySessionsById,
      setDirectorySessionsById,
      setExpandedDirectoryIds: jest.fn(),
      fetchSessionHistory: jest.fn(() => fetchResult.promise),
      fetchSessionHistoryBatch: batchGroups(jest.fn(() => fetchResult.promise)),
      fetchSessionChildrenHistory: jest.fn(async () => ({})),
      emptyDirectorySessionTreeState: emptyState,
      directorySessionPageSize: 5,
      directorySessionPrefetchTtlMs: 1,
      directorySessionPrefetchConcurrency: 1,
      registeredDirectories: [{
        id: "workspace",
        path: "/workspace",
        displayName: "Workspace",
        markerColor: "none",
      }],
    });
    return { controller, directorySessionsById };
  });

  let loading!: Promise<void>;
  await act(async () => {
    loading = result.current.controller.loadMoreDirectorySessionTree(
      "workspace",
      "/workspace"
    );
    await Promise.resolve();
  });
  expect(result.current.directorySessionsById.workspace.loadingMore).toBe(true);
  await act(async () => {
    result.current.controller.applySessionLastReadAtByIdToDirectoryTrees(new Map([[
      "page-2",
      "2026-07-29T02:00:00.000Z",
    ]]));
  });
  await act(async () => {
    fetchResult.resolve({
      latestSessionId: "page-1",
      nextCursor: "",
      entries: [session("", "page-2")],
    });
    await loading;
  });

  expect(result.current.directorySessionsById.workspace.loadingMore).toBe(false);
  expect(result.current.directorySessionsById.workspace.entries.map((entry) => entry.sessionId))
    .toEqual(["page-1", "page-2"]);
  expect(result.current.directorySessionsById.workspace.entries[1]).toEqual(
    expect.objectContaining({
      sessionId: "page-2",
      lastReadAt: "2026-07-29T02:00:00.000Z",
    })
  );
});

test("load-more re-sorts merged entries by updatedAt across composite page boundaries", async () => {
  // all-backends合成では1ページ目のBackendごとの末尾時刻が揃わないため、
  // 2ページ目に1ページ目より新しいセッションが来る(連結だけだと古い項目の下に出る)
  const page1New = { ...session("", "codex-new"), updatedAt: "2026-08-22T00:00:00.000Z" };
  const page1Old = { ...session("", "claude-old"), updatedAt: "2026-08-07T00:00:00.000Z", backendId: "claude" };
  const page2Mid = { ...session("", "codex-mid"), updatedAt: "2026-08-21T00:00:00.000Z" };
  const { result } = await renderHook(() => {
    const [directorySessionsById, setDirectorySessionsById] = useState<
      Record<string, DirectorySessionTreeState>
    >({
      workspace: {
        ...emptyState,
        loaded: true,
        nextCursor: "page-2",
        hasMore: true,
        entries: [page1New, page1Old],
      },
    });
    const controller = useDirectorySessionTreeController({
      directorySessionsById,
      setDirectorySessionsById,
      setExpandedDirectoryIds: jest.fn(),
      fetchSessionHistory: jest.fn(async () => ({
        latestSessionId: "codex-mid",
        nextCursor: "",
        entries: [page2Mid],
      })),
      fetchSessionHistoryBatch: batchGroups(jest.fn(async () => ({
        latestSessionId: "codex-mid",
        nextCursor: "",
        entries: [page2Mid],
      }))),
      fetchSessionChildrenHistory: jest.fn(async () => ({})),
      emptyDirectorySessionTreeState: emptyState,
      directorySessionPageSize: 5,
      directorySessionPrefetchTtlMs: 1,
      directorySessionPrefetchConcurrency: 1,
      registeredDirectories: [workspaceDirectory],
    });
    return { controller, directorySessionsById };
  });

  await act(async () => {
    await result.current.controller.loadMoreDirectorySessionTree("workspace", "/workspace");
  });

  expect(result.current.directorySessionsById.workspace.entries.map((entry) => entry.sessionId))
    .toEqual(["codex-new", "codex-mid", "claude-old"]);
});

test("does not let a stale child fetch overwrite a read completed while loading", async () => {
  const childResult = deferred<LlmSessionHistoryEntry[]>();
  const parent = session("", "parent");
  const { result } = await renderHook(() => {
    const [directorySessionsById, setDirectorySessionsById] = useState<
      Record<string, DirectorySessionTreeState>
    >({
      workspace: {
        ...emptyState,
        loaded: true,
        entries: [parent],
      },
    });
    const controller = useDirectorySessionTreeController({
      directorySessionsById,
      setDirectorySessionsById,
      setExpandedDirectoryIds: jest.fn(),
      fetchSessionHistory: jest.fn(),
      fetchSessionHistoryBatch: batchGroups(jest.fn()),
      fetchSessionChildrenHistory: jest.fn(async (parentIds: string[]) => ({
        [parentIds[0]]: await childResult.promise,
      })),
      emptyDirectorySessionTreeState: emptyState,
      directorySessionPageSize: 5,
      directorySessionPrefetchTtlMs: 1,
      directorySessionPrefetchConcurrency: 1,
      registeredDirectories: [{
        id: "workspace",
        path: "/workspace",
        displayName: "Workspace",
        markerColor: "none",
      }],
    });
    return { controller, directorySessionsById };
  });

  let loading!: Promise<void>;
  await act(async () => {
    loading = result.current.controller.loadSessionChildTreesForSessions(["parent"], "/workspace");
    await Promise.resolve();
  });
  expect(
    result.current.directorySessionsById.workspace.childrenByParentId.parent.loading
  ).toBe(true);
  await act(async () => {
    result.current.controller.applySessionLastReadAtByIdToDirectoryTrees(new Map([[
      "child",
      "2026-07-29T02:00:00.000Z",
    ]]));
  });
  await act(async () => {
    childResult.resolve([{
      ...session("", "child"),
      parentSessionId: "parent",
      source: "subagent",
    }]);
    await loading;
  });

  expect(
    result.current.directorySessionsById.workspace.childrenByParentId.parent.loaded
  ).toBe(true);
  expect(
    result.current.directorySessionsById.workspace.childrenByParentId.parent.entries[0]
  ).toEqual(expect.objectContaining({
    sessionId: "child",
    lastReadAt: "2026-07-29T02:00:00.000Z",
  }));
});

test("defers a pre-bootstrap ensure and drains it with the directories loaded later", async () => {
  const fetchSessionHistory = jest.fn(async () => ({
    latestSessionId: "session-1",
    nextCursor: "",
    entries: [session()],
  }));
  const { result, rerender } = await renderHook((props: {
    bootstrapReady: boolean;
    registeredDirectories: typeof workspaceDirectory[];
  }) => {
    const [directorySessionsById, setDirectorySessionsById] = useState<
      Record<string, DirectorySessionTreeState>
    >({});
    const controller = useDirectorySessionTreeController({
      directorySessionsById,
      setDirectorySessionsById,
      setExpandedDirectoryIds: jest.fn(),
      fetchSessionHistory,
      fetchSessionHistoryBatch: batchGroups(fetchSessionHistory),
      fetchSessionChildrenHistory: jest.fn(async () => ({})),
      emptyDirectorySessionTreeState: emptyState,
      directorySessionPageSize: 5,
      directorySessionPrefetchTtlMs: 60_000,
      directorySessionPrefetchConcurrency: 2,
      registeredDirectories: props.registeredDirectories,
      bootstrapReady: props.bootstrapReady,
    });
    return { controller };
  }, {
    initialProps: {
      bootstrapReady: false,
      registeredDirectories: [] as typeof workspaceDirectory[],
    },
  });

  // 設定ロード前のensureは同期サイクルを開始しない(空ターゲット・未認証で失敗確定させない)。
  await act(async () => {
    void result.current.controller.ensureRegisteredDirectorySessions("screen_mount");
    await Promise.resolve();
  });
  expect(fetchSessionHistory).not.toHaveBeenCalled();
  expect(result.current.controller.directorySessionSync.phase).toBe("idle");

  // 設定ロード完了(登録ディレクトリ+bootstrapReadyが同じcommitで入る)で
  // 保留intentがロード後のターゲットでdrainされる。
  await rerender({ bootstrapReady: true, registeredDirectories: [workspaceDirectory] });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(fetchSessionHistory).toHaveBeenCalledTimes(1);
  expect(fetchSessionHistory).toHaveBeenCalledWith("/workspace", expect.objectContaining({ limit: 5 }));
  expect(result.current.controller.directorySessionSync).toMatchObject({
    phase: "complete",
    succeededCount: 1,
  });
});

test("a failed directory fetch is retried by the next ensure instead of being pinned", async () => {
  const fetchSessionHistory = jest.fn()
    .mockRejectedValueOnce(new Error("runner_ws_inactive"))
    .mockResolvedValue({
      latestSessionId: "session-1",
      nextCursor: "",
      entries: [session()],
    });
  const { result } = await renderHook(() => useTestController({ fetchSessionHistory }));

  await act(async () => {
    await result.current.controller.ensureRegisteredDirectorySessions("screen_mount");
  });
  expect(result.current.controller.directorySessionSync).toMatchObject({
    phase: "error",
    failedCount: 1,
  });

  // 失敗ツリーはTTL固定されないため、次のensure契機で失敗分だけ再取得される。
  await act(async () => {
    await result.current.controller.ensureRegisteredDirectorySessions("auth_recovery");
  });
  expect(fetchSessionHistory).toHaveBeenCalledTimes(2);
  expect(result.current.controller.directorySessionSync).toMatchObject({
    phase: "complete",
    succeededCount: 1,
  });
});

test("joins duplicate registered ensure requests into one fetch cycle", async () => {
  const fetchResult = deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>();
  const fetchSessionHistory = jest.fn(() => fetchResult.promise);
  const { result } = await renderHook(() => useTestController({ fetchSessionHistory }));

  let first!: Promise<void>;
  let second!: Promise<void>;
  await act(async () => {
    first = result.current.controller.ensureRegisteredDirectorySessions("drawer_open");
    second = result.current.controller.ensureRegisteredDirectorySessions("screen_mount");
    await Promise.resolve();
  });

  expect(fetchSessionHistory).toHaveBeenCalledTimes(1);
  fetchResult.resolve({
    latestSessionId: "session-1",
    nextCursor: "",
    entries: [session()],
  });
  await act(async () => {
    await Promise.all([first, second]);
  });

  expect(result.current.controller.directorySessionSync).toMatchObject({
    phase: "complete",
    totalCount: 1,
    succeededCount: 1,
    completedCount: 1,
  });
});

test("keeps shared sync actions stable while using the latest fetch implementation", async () => {
  const firstFetch = jest.fn();
  const latestFetch = jest.fn(async () => ({
    latestSessionId: "session-1",
    nextCursor: "",
    entries: [session()],
  }));
  const { result, rerender } = await renderHook<
    ReturnType<typeof useTestController>,
    { fetchSessionHistory: jest.Mock }
  >(
    ({ fetchSessionHistory }) => useTestController({ fetchSessionHistory }),
    { initialProps: { fetchSessionHistory: firstFetch } }
  );
  const initialEnsure = result.current.controller.ensureRegisteredDirectorySessions;

  await rerender({ fetchSessionHistory: latestFetch });

  expect(result.current.controller.ensureRegisteredDirectorySessions).toBe(initialEnsure);
  await act(async () => {
    await result.current.controller.ensureRegisteredDirectorySessions("screen_mount");
  });
  expect(firstFetch).not.toHaveBeenCalled();
  expect(latestFetch).toHaveBeenCalledTimes(1);
});

test("sends every registered target through one batch without invoking scalar fetch", async () => {
  const directories = ["one", "two", "three"].map((id) => ({
    id, path: `/${id}`, displayName: id, markerColor: "none" as const,
  }));
  const fetchSessionHistory = jest.fn();
  const pending = deferred<LlmSessionHistoryBatchGroup[]>();
  const batch = jest.fn(() => pending.promise);
  const { result } = await renderHook(() => useTestController({
    concurrency: 2, fetchSessionHistory, fetchSessionHistoryBatch: batch, registeredDirectories: directories,
  }));
  let sync!: Promise<void>;
  await act(async () => { sync = result.current.controller.ensureRegisteredDirectorySessions("drawer_open"); });
  expect(batch).toHaveBeenCalledTimes(1);
  expect(batch.mock.calls[0]).toEqual([["/one", "/three", "/two"], { limit: 5, includeRunnerSnapshots: true }]);
  expect(fetchSessionHistory).not.toHaveBeenCalled();
  await act(async () => {
    pending.resolve(directories.map(({ path: cwd }) => ({ cwd, result: { latestSessionId: "", nextCursor: "", entries: [] } })));
    await sync;
  });
  expect(result.current.controller.directorySessionSync).toMatchObject({ phase: "complete", totalCount: 3, completedCount: 3 });
});

test("ensure retries a failed refresh even when preserved data is still fresh", async () => {
  const fetchSessionHistory = jest.fn()
    .mockRejectedValueOnce(new Error("runner offline"))
    .mockResolvedValue({
      latestSessionId: "session-1",
      nextCursor: "",
      entries: [session()],
    });
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory,
    initialTrees: {
      workspace: {
        ...emptyState,
        loaded: true,
        fetchedAtMs: Date.now(),
        entries: [session()],
      },
    },
  }));

  await act(async () => {
    await result.current.controller.refreshRegisteredDirectorySessions("manual_refresh");
  });

  expect(result.current.directorySessionsById.workspace.entries).toHaveLength(1);
  expect(result.current.directorySessionsById.workspace).toMatchObject({
    loading: false,
    refreshing: false,
    error: "runner offline",
  });
  expect(result.current.controller.directorySessionSync).toMatchObject({
    phase: "partial_error",
    failedCount: 1,
    usableCountAfterCycle: 1,
    progress: 1,
  });

  await act(async () => {
    await result.current.controller.ensureRegisteredDirectorySessions("auth_recovery");
  });

  expect(fetchSessionHistory).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.error).toBe("");
  expect(result.current.controller.directorySessionSync).toMatchObject({
    phase: "complete",
    succeededCount: 1,
  });
});

test("queues a refresh requested during an active ensure cycle", async () => {
  const requests: ReturnType<typeof deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>>[] = [];
  const fetchSessionHistory = jest.fn(() => {
    const request = deferred<{
      latestSessionId: string;
      nextCursor: string;
      entries: LlmSessionHistoryEntry[];
    }>();
    requests.push(request);
    return request.promise;
  });
  const { result } = await renderHook(() => useTestController({ fetchSessionHistory }));

  let ensure!: Promise<void>;
  let refresh!: Promise<void>;
  await act(async () => {
    ensure = result.current.controller.ensureRegisteredDirectorySessions("drawer_open");
    refresh = result.current.controller.refreshRegisteredDirectorySessions("manual_refresh");
    await Promise.resolve();
  });
  expect(fetchSessionHistory).toHaveBeenCalledTimes(1);

  requests[0].resolve({
    latestSessionId: "session-1",
    nextCursor: "",
    entries: [session()],
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(fetchSessionHistory).toHaveBeenCalledTimes(2);

  requests[1].resolve({
    latestSessionId: "session-1",
    nextCursor: "",
    entries: [session()],
  });
  await act(async () => {
    await Promise.all([ensure, refresh]);
  });
  expect(result.current.controller.directorySessionSync).toMatchObject({
    cycleId: 2,
    requestedMode: "refresh",
    phase: "complete",
  });
});

test.each([1, 5])("recovers a missed reply with %i cached sessions without counting unread rows", async (size) => {
  const read = session("2026-07-29T01:01:00.000Z");
  const reply = { ...read, updatedAt: "2026-07-29T01:02:00.000Z" };
  const older = Array.from({ length: size - 1 }, (_, i) => session("", `old-${i}`));
  // On the full page another session was read while offline, so the total stays unchanged.
  const entries = [reply, ...older.map((entry, i) => i === 0 ? { ...entry, lastReadAt: reply.updatedAt } : entry)];
  const fetchSessionHistory = jest.fn(async () => ({
    latestSessionId: reply.sessionId, nextCursor: "", entries,
  }));
  const cached = { ...emptyState, loaded: true, fetchedAtMs: Date.now() };
  const { result } = await renderHook(() => useTestController({
    registeredDirectories: [workspaceDirectory, { ...workspaceDirectory, id: "other", path: "/other" }],
    initialTrees: {
      workspace: { ...cached, entries: [read, ...older] },
      other: { ...cached, entries: [reply, ...older], hasMore: true, nextCursor: "more" },
    },
    fetchSessionHistory,
  }));
  const counts = [
    { directory: "/workspace", unreadCount: size === 1 ? 1 : older.length, latestUpdatedAt: reply.updatedAt },
    { directory: "/other", unreadCount: 12, latestUpdatedAt: reply.updatedAt },
  ];
  await act(async () => { result.current.controller.refreshStaleDirectorySessions(counts); });
  expect(result.current.directorySessionsById.workspace.entries).toEqual(entries);
  await act(async () => { result.current.controller.refreshStaleDirectorySessions(counts); });
  expect(fetchSessionHistory).toHaveBeenCalledTimes(1);
});

test.each([true, false])("rechecks activity after a pending list request (already current: %s)", async (current) => {
  const reply = { ...session(), updatedAt: "2026-07-29T01:02:00.000Z" };
  const page = { latestSessionId: reply.sessionId, nextCursor: "", entries: [reply] };
  const pending = deferred<typeof page>();
  const fetchSessionHistory = jest.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(page);
  const { result } = await renderHook(() => useTestController({ fetchSessionHistory }));

  await act(async () => {
    const refresh = result.current.controller.refreshDirectorySessionTree(workspaceDirectory, "session_completed");
    result.current.controller.refreshStaleDirectorySessions([
      { directory: "/workspace", unreadCount: 1, latestUpdatedAt: reply.updatedAt },
    ]);
    pending.resolve(current ? page : { ...page, entries: [session()] });
    await refresh;
  });
  expect(fetchSessionHistory).toHaveBeenCalledTimes(current ? 1 : 2);
  expect(result.current.directorySessionsById.workspace.entries).toEqual([reply]);
});

test("reruns a completed-session refresh after an active directory fetch", async () => {
  const requests: ReturnType<typeof deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>>[] = [];
  const fetchSessionHistory = jest.fn(() => {
    const request = deferred<{
      latestSessionId: string;
      nextCursor: string;
      entries: LlmSessionHistoryEntry[];
    }>();
    requests.push(request);
    return request.promise;
  });
  const { result } = await renderHook(() => useTestController({ fetchSessionHistory }));

  let active!: Promise<unknown>;
  let completionRefresh!: Promise<unknown>;
  let duplicateCompletionRefresh!: Promise<unknown>;
  await act(async () => {
    active = result.current.controller.ensureDirectorySessionTree(
      workspaceDirectory,
      "drawer_open"
    );
    completionRefresh = result.current.controller.refreshDirectorySessionTree(
      workspaceDirectory,
      "session_completed"
    );
    duplicateCompletionRefresh = result.current.controller.refreshDirectorySessionTree(
      workspaceDirectory,
      "session_completed"
    );
    await Promise.resolve();
  });
  expect(fetchSessionHistory).toHaveBeenCalledTimes(1);

  requests[0].resolve({
    latestSessionId: "session-1",
    nextCursor: "",
    entries: [session()],
  });
  await act(async () => {
    await active;
    await Promise.resolve();
  });
  expect(fetchSessionHistory).toHaveBeenCalledTimes(2);

  requests[1].resolve({
    latestSessionId: "session-2",
    nextCursor: "",
    entries: [session("", "session-2"), session()],
  });
  await act(async () => {
    await Promise.all([completionRefresh, duplicateCompletionRefresh]);
  });

  expect(result.current.directorySessionsById.workspace).toMatchObject({
    latestSessionId: "session-2",
    entries: [
      expect.objectContaining({ sessionId: "session-2" }),
      expect.objectContaining({ sessionId: "session-1" }),
    ],
  });
});

test("moves and rewrites a usable tree when directory identity is canonicalized", async () => {
  const relativeDirectory = {
    id: "relative",
    path: ".",
    displayName: "Workspace",
    markerColor: "none" as const,
  };
  const canonicalDirectory = {
    ...relativeDirectory,
    id: "canonical",
    path: "/workspace",
  };
  const fetchSessionHistory = jest.fn();
  const { result } = await renderHook(() => {
    const [registeredDirectories, setRegisteredDirectories] = useState([relativeDirectory]);
    const value = useTestController({
      fetchSessionHistory,
      registeredDirectories,
      initialTrees: {
      relative: {
        ...emptyState,
        refreshing: true,
        loaded: true,
        fetchedAtMs: Date.now(),
        entries: [{ ...session(), directory: "." }],
        childrenByParentId: {
          "session-1": {
            loading: true,
            loaded: false,
            error: "",
            entries: [],
          },
        },
      },
      },
    });
    return {
      ...value,
      canonicalize: () => {
        value.controller.prepareDirectorySessionTargetChange({
          nextRegisteredDirectories: [canonicalDirectory],
          transitions: [{
            kind: "same_identity",
            fromId: "relative",
            toId: "canonical",
            fromPath: ".",
            toPath: "/workspace",
          }],
        });
        setRegisteredDirectories([canonicalDirectory]);
      },
    };
  });

  await act(async () => {
    result.current.canonicalize();
    await Promise.resolve();
  });

  expect(result.current.directorySessionsById.relative).toBeUndefined();
  expect(result.current.directorySessionsById.canonical.entries[0]).toMatchObject({
    sessionId: "session-1",
    directory: "/workspace",
  });
  expect(result.current.directorySessionsById.canonical.refreshing).toBe(false);
  expect(
    result.current.directorySessionsById.canonical.childrenByParentId["session-1"].loading
  ).toBe(false);
  expect(fetchSessionHistory).not.toHaveBeenCalled();
});

test("keeps stable registered order without a working-directory priority", async () => {
  const directories = ["a", "b", "z"].map((id) => ({
    id,
    path: `/${id}`,
    displayName: id,
    markerColor: "none" as const,
  }));
  const selectedFetch = deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>();
  const fetchSessionHistory = jest.fn((path: string) => (
    path === "/z"
      ? selectedFetch.promise
      : Promise.resolve({ latestSessionId: "", nextCursor: "", entries: [] })
  ));
  const { result } = await renderHook(() => useTestController({
    concurrency: 1,
    fetchSessionHistory,
    registeredDirectories: directories,
  }));

  let sync!: Promise<void>;
  await act(async () => {
    sync = result.current.controller.ensureRegisteredDirectorySessions("drawer_open");
    await Promise.resolve();
  });
  expect(fetchSessionHistory.mock.calls[0]?.[0]).toBe("/a");

  selectedFetch.resolve({ latestSessionId: "", nextCursor: "", entries: [] });
  await act(async () => {
    await sync;
  });
});

test("hands a released fetch slot to its waiter before admitting a new caller", async () => {
  const directories = ["one", "two", "three", "four"].map((id) => ({
    id,
    path: `/${id}`,
    displayName: id,
    markerColor: "none" as const,
  }));
  const pendingByPath = new Map(directories.map((directory) => [
    directory.path,
    deferred<{
      latestSessionId: string;
      nextCursor: string;
      entries: LlmSessionHistoryEntry[];
    }>(),
  ]));
  let active = 0;
  let maxActive = 0;
  const fetchSessionHistory = jest.fn(async (path: string) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    const value = await pendingByPath.get(path)!.promise;
    active -= 1;
    return value;
  });
  const { result } = await renderHook(() => useTestController({
    concurrency: 2,
    fetchSessionHistory,
    registeredDirectories: directories,
  }));
  const refresh = (index: number) => result.current.controller.refreshDirectorySessionTree(
    directories[index],
    "manual_refresh"
  );

  let first!: Promise<unknown>;
  let second!: Promise<unknown>;
  let third!: Promise<unknown>;
  let fourth!: Promise<unknown>;
  await act(async () => {
    first = refresh(0);
    second = refresh(1);
    third = refresh(2);
    await Promise.resolve();
  });
  expect(active).toBe(2);

  await act(async () => {
    pendingByPath.get("/one")!.resolve({
      latestSessionId: "",
      nextCursor: "",
      entries: [],
    });
    queueMicrotask(() => {
      fourth = refresh(3);
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(maxActive).toBe(2);

  for (const path of ["/two", "/three", "/four"]) {
    pendingByPath.get(path)!.resolve({
      latestSessionId: "",
      nextCursor: "",
      entries: [],
    });
  }
  await act(async () => {
    await Promise.all([first, second, third, fourth]);
  });
  expect(maxActive).toBe(2);
});

test("keeps and applies a child load across an unrelated first-page generation change", async () => {
  const childFetch = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const firstPageFetch = deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>();
  const fetchSessionChildrenHistory = jest.fn()
    .mockImplementationOnce(() => childFetch.promise);
  const fetchSessionHistory = jest.fn(() => firstPageFetch.promise);
  const parent = session("", "parent");
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory,
    fetchSessionChildrenHistory,
    initialTrees: {
      workspace: {
        ...emptyState,
        loaded: true,
        fetchedAtMs: 1,
        entries: [parent],
      },
    },
  }));

  let childLoading!: Promise<void>;
  let refresh!: Promise<unknown>;
  await act(async () => {
    childLoading = result.current.controller.loadSessionChildTreesForSessions(["parent"], "/workspace");
    await Promise.resolve();
    refresh = result.current.controller.refreshDirectorySessionTree(
      workspaceDirectory,
      "manual_refresh"
    );
    await Promise.resolve();
  });
  expect(
    result.current.directorySessionsById.workspace.childrenByParentId.parent.loading
  ).toBe(true);

  firstPageFetch.resolve({
    latestSessionId: "parent",
    nextCursor: "",
    entries: [parent],
  });
  childFetch.resolve({ parent: [{
    ...session("", "child"),
    parentSessionId: "parent",
    source: "subagent",
  }] });
  await act(async () => {
    await Promise.all([childLoading, refresh]);
  });
  expect(fetchSessionChildrenHistory).toHaveBeenCalledTimes(1);
  expect(
    result.current.directorySessionsById.workspace.childrenByParentId.parent.entries[0].sessionId
  ).toBe("child");
});

test("discards a child load after its registered directory path changes", async () => {
  const childFetch = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const movedDirectory = { ...workspaceDirectory, path: "/moved" };
  const { result } = await renderHook(() => {
    const [registeredDirectories, setRegisteredDirectories] = useState([workspaceDirectory]);
    const value = useTestController({
      registeredDirectories,
      fetchSessionHistory: jest.fn(() => new Promise(() => {})),
      fetchSessionChildrenHistory: jest.fn(() => childFetch.promise),
      initialTrees: {
        workspace: {
          ...emptyState,
          loaded: true,
          entries: [session("", "parent")],
        },
      },
    });
    return {
      ...value,
      move: () => {
        value.controller.prepareDirectorySessionTargetChange({
          nextRegisteredDirectories: [movedDirectory],
          transitions: [{
            kind: "replace",
            directoryId: "workspace",
            fromPath: "/workspace",
            toPath: "/moved",
          }],
        });
        setRegisteredDirectories([movedDirectory]);
      },
    };
  });

  let loading!: Promise<void>;
  await act(async () => {
    loading = result.current.controller.loadSessionChildTreesForSessions(['parent'], '/workspace');
    await Promise.resolve();
    result.current.move();
    childFetch.resolve({ parent: [{
      ...session("", "stale-child"),
      parentSessionId: "parent",
      source: "subagent",
    }] });
    await loading;
  });

  expect(result.current.directorySessionsById.workspace?.childrenByParentId.parent).toBeUndefined();
});

test("loads multiple parent child trees with one grouped request", async () => {
  const fetchSessionChildrenHistory = jest.fn(async (parentIds: string[]) => Object.fromEntries(
    parentIds.map((parentId) => [parentId, [{
      ...session("", `child-${parentId}`),
      parentSessionId: parentId,
      source: "subagent" as const,
    }]])
  ));
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory: jest.fn(),
    fetchSessionChildrenHistory,
    initialTrees: {
      workspace: {
        ...emptyState,
        loaded: true,
        entries: [session("", "parent-a"), session("", "parent-b")],
      },
    },
  }));

  await act(async () => {
    await result.current.controller.loadSessionChildTreesForSessions(
      ["parent-a", "parent-b"],
      "/workspace"
    );
  });

  expect(fetchSessionChildrenHistory).toHaveBeenCalledTimes(1);
  expect(fetchSessionChildrenHistory.mock.calls[0][0]).toEqual(["parent-a", "parent-b"]);
  expect(result.current.directorySessionsById.workspace.childrenByParentId["parent-a"].entries[0].sessionId)
    .toBe("child-parent-a");
  expect(result.current.directorySessionsById.workspace.childrenByParentId["parent-b"].entries[0].sessionId)
    .toBe("child-parent-b");
});

test("refreshes a cached parent on child completion and coalesces duplicate boundaries", async () => {
  const firstRefresh = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const child = {
    ...session("", "child"),
    parentSessionId: "parent",
    source: "subagent" as const,
    threadStatusType: "active" as const,
  };
  const fetchSessionChildrenHistory = jest.fn()
    .mockImplementationOnce(() => firstRefresh.promise)
    .mockResolvedValueOnce({ parent: [{ ...child, threadStatusType: "idle" }] });
  const { result } = await renderHook(() => useTestController({
    watchedParents: [{ parents: ["parent"], directory: "/workspace" }],
    fetchSessionHistory: jest.fn(),
    fetchSessionChildrenHistory,
    initialTrees: {
      workspace: {
        ...emptyState,
        loaded: true,
        entries: [session("", "parent")],
        childrenByParentId: {
          parent: { loading: false, loaded: true, error: "", entries: [child] },
        },
      },
    },
  }));

  let first!: Promise<void>;
  let duplicate!: Promise<void>;
  await act(async () => {
    first = result.current.controller.refreshSessionChildTreesAtBoundary("child", "child_completed");
    duplicate = result.current.controller.refreshSessionChildTreesAtBoundary("child", "child_completed");
    void result.current.controller.refreshSessionChildTreesAtBoundary("child", "child_completed");
    await Promise.resolve();
  });
  expect(fetchSessionChildrenHistory).toHaveBeenCalledTimes(1);

  await act(async () => {
    firstRefresh.resolve({ parent: [child] });
    await Promise.all([first, duplicate]);
  });

  expect(fetchSessionChildrenHistory).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.childrenByParentId.parent.entries[0].threadStatusType)
    .toBe("idle");
});

test("runs one final child refresh after a boundary arrives during the queued refresh", async () => {
  const initialRefresh = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const trailingRefresh = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const child = {
    ...session("", "child"),
    parentSessionId: "parent",
    source: "subagent" as const,
  };
  const fetchSessionChildrenHistory = jest.fn()
    .mockImplementationOnce(() => initialRefresh.promise)
    .mockImplementationOnce(() => trailingRefresh.promise)
    .mockResolvedValueOnce({ parent: [{ ...child, threadStatusType: "idle" }] });
  const { result } = await renderHook(() => useTestController({
    watchedParents: [{ parents: ["parent"], directory: "/workspace" }],
    fetchSessionHistory: jest.fn(),
    fetchSessionChildrenHistory,
    initialTrees: {
      workspace: {
        ...emptyState,
        loaded: true,
        entries: [session("", "parent")],
        childrenByParentId: {
          parent: { loading: false, loaded: true, error: "", entries: [child] },
        },
      },
    },
  }));

  let first!: Promise<void>;
  let queued!: Promise<void>;
  await act(async () => {
    first = result.current.controller.refreshSessionChildTreesAtBoundary("child", "child_completed");
    queued = result.current.controller.refreshSessionChildTreesAtBoundary("child", "child_completed");
    await Promise.resolve();
  });
  initialRefresh.resolve({ parent: [child] });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(fetchSessionChildrenHistory).toHaveBeenCalledTimes(2);

  await act(async () => {
    void result.current.controller.refreshSessionChildTreesAtBoundary("child", "child_completed");
    trailingRefresh.resolve({ parent: [child] });
    await Promise.all([first, queued]);
  });
  expect(fetchSessionChildrenHistory).toHaveBeenCalledTimes(3);
});

test("keeps a read mutation when another directory fetch completes in the same batch", async () => {
  const directories = [{
    ...workspaceDirectory,
    id: "first",
    path: "/first",
  }, {
    ...workspaceDirectory,
    id: "second",
    path: "/second",
  }];
  const secondFetch = deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>();
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory: jest.fn(() => secondFetch.promise),
    registeredDirectories: directories,
    initialTrees: {
      first: {
        ...emptyState,
        loaded: true,
        fetchedAtMs: 1,
        entries: [{ ...session("", "read-target"), directory: "/first" }],
      },
      second: {
        ...emptyState,
        loaded: true,
        fetchedAtMs: 1,
        entries: [{ ...session("", "other"), directory: "/second" }],
      },
    },
  }));

  let refresh!: Promise<unknown>;
  await act(async () => {
    refresh = result.current.controller.refreshDirectorySessionTree(
      directories[1],
      "manual_refresh"
    );
    await Promise.resolve();
    result.current.controller.applySessionLastReadAtByIdToDirectoryTrees(new Map([[
      "read-target",
      "2026-07-29T02:00:00.000Z",
    ]]));
    secondFetch.resolve({
      latestSessionId: "other",
      nextCursor: "",
      entries: [{ ...session("", "other"), directory: "/second" }],
    });
    await refresh;
  });

  expect(result.current.directorySessionsById.first.entries[0].lastReadAt)
    .toBe("2026-07-29T02:00:00.000Z");
});

test("applies canonical directory read state to loaded and in-flight tree entries", async () => {
  const pending = deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>();
  const canonicalSession = { ...session("", "canonical"), directory: "/workspace" };
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory: jest.fn(() => pending.promise),
    initialTrees: {
      workspace: {
        ...emptyState,
        loaded: true,
        fetchedAtMs: 1,
        entries: [canonicalSession],
        childrenByParentId: {
          canonical: {
            loading: false,
            loaded: true,
            error: "",
            entries: [{ ...session("", "child"), directory: "/workspace" }],
          },
        },
      },
    },
  }));
  let refresh!: Promise<unknown>;
  await act(async () => {
    refresh = result.current.controller.refreshDirectorySessionTree(
      workspaceDirectory,
      "manual_refresh"
    );
    await Promise.resolve();
    result.current.controller.applyDirectoryLastReadAtToDirectoryTrees(
      "/workspace",
      "2026-07-29T02:00:00.000Z"
    );
    pending.resolve({ latestSessionId: "canonical", nextCursor: "", entries: [canonicalSession] });
    await refresh;
  });
  expect(result.current.directorySessionsById.workspace.entries[0].lastReadAt)
    .toBe("2026-07-29T02:00:00.000Z");
});

test("scopes a singular read mutation by canonical directory when session ids are reused", async () => {
  const directories = ["first", "second"].map((id) => ({
    id,
    path: `/${id}`,
    displayName: id,
    markerColor: "none" as const,
  }));
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory: jest.fn(),
    registeredDirectories: directories,
    initialTrees: {
      first: {
        ...emptyState,
        loaded: true,
        entries: [{ ...session("", "shared"), directory: "/first" }],
      },
      second: {
        ...emptyState,
        loaded: true,
        entries: [{ ...session("", "shared"), directory: "/second" }],
      },
    },
  }));

  await act(async () => {
    result.current.controller.applySessionLastReadAtByIdToDirectoryTrees(
      new Map([["shared", "2026-07-29T02:00:00.000Z"]]),
      "/first"
    );
  });

  expect(result.current.directorySessionsById.first.entries[0].lastReadAt)
    .toBe("2026-07-29T02:00:00.000Z");
  expect(result.current.directorySessionsById.second.entries[0].lastReadAt).toBe("");
});

test("reconciles an unloaded alias tree after the directory response is canonicalized", async () => {
  const aliasDirectory = { ...workspaceDirectory, path: "/workspace-alias" };
  const fetchSessionHistory = jest.fn(async () => ({
    latestSessionId: "",
    nextCursor: "",
    entries: [],
  }));
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory,
    registeredDirectories: [aliasDirectory],
  }));

  await act(async () => {
    await result.current.controller.reconcileDirectorySessionTree(
      "/workspace",
      "/workspace-alias"
    );
  });

  expect(fetchSessionHistory).toHaveBeenCalledWith("/workspace-alias", {
    limit: 5,
    includeRunnerSnapshots: true,
  });
});

test("directory read reconciliation discards loaded children and replaces roots authoritatively", async () => {
  const authoritative = { ...session("2026-07-29T03:00:00.000Z", "authoritative") };
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory: jest.fn(async () => ({
      latestSessionId: "authoritative",
      nextCursor: "next-page",
      entries: [authoritative],
    })),
    initialTrees: {
      workspace: {
        ...emptyState,
        loaded: true,
        entries: [session("", "stale-root")],
        childrenByParentId: {
          "stale-root": {
            loading: false,
            loaded: true,
            error: "",
            entries: [{ ...session("", "stale-child"), parentSessionId: "stale-root" }],
          },
        },
      },
    },
  }));

  let outcome!: Awaited<ReturnType<typeof result.current.controller.reconcileDirectorySessionTree>>;
  await act(async () => {
    outcome = await result.current.controller.reconcileDirectorySessionTree("/workspace");
  });

  expect(outcome.status).toBe("success");
  expect(result.current.directorySessionsById.workspace.entries).toEqual([authoritative]);
  expect(result.current.directorySessionsById.workspace.childrenByParentId).toEqual({});
  expect(result.current.directorySessionsById.workspace.nextCursor).toBe("next-page");
});

test("directory read reconciliation returns failure and leaves no stale roots or children", async () => {
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory: jest.fn(async () => { throw new Error("network down"); }),
    initialTrees: {
      workspace: {
        ...emptyState,
        loaded: true,
        entries: [session("", "stale-root")],
        childrenByParentId: {
          "stale-root": {
            loading: false,
            loaded: true,
            error: "",
            entries: [{ ...session("", "stale-child"), parentSessionId: "stale-root" }],
          },
        },
      },
    },
  }));

  let outcome!: Awaited<ReturnType<typeof result.current.controller.reconcileDirectorySessionTree>>;
  await act(async () => {
    outcome = await result.current.controller.reconcileDirectorySessionTree("/workspace");
  });

  expect(outcome.status).toBe("failed");
  expect(result.current.directorySessionsById.workspace.entries).toEqual([]);
  expect(result.current.directorySessionsById.workspace.childrenByParentId).toEqual({});
  expect(result.current.directorySessionsById.workspace.error).toBe("network down");
});

test("directory read reconciliation propagates superseded identity changes", async () => {
  const pending = deferred<{
    latestSessionId: string;
    nextCursor: string;
    entries: LlmSessionHistoryEntry[];
  }>();
  const movedDirectory = { ...workspaceDirectory, path: "/moved" };
  const { result } = await renderHook(() => {
    const [registeredDirectories, setRegisteredDirectories] = useState([workspaceDirectory]);
    const value = useTestController({
      fetchSessionHistory: jest.fn(() => pending.promise),
      registeredDirectories,
      initialTrees: {
        workspace: { ...emptyState, loaded: true, entries: [session()] },
      },
    });
    return {
      ...value,
      move: () => {
        value.controller.prepareDirectorySessionTargetChange({
          nextRegisteredDirectories: [movedDirectory],
          transitions: [{
            kind: "replace",
            directoryId: "workspace",
            fromPath: "/workspace",
            toPath: "/moved",
          }],
        });
        setRegisteredDirectories([movedDirectory]);
      },
    };
  });

  let reconciliation!: ReturnType<typeof result.current.controller.reconcileDirectorySessionTree>;
  await act(async () => {
    reconciliation = result.current.controller.reconcileDirectorySessionTree("/workspace");
    await Promise.resolve();
    result.current.move();
    pending.resolve({ latestSessionId: "", nextCursor: "", entries: [] });
  });
  await expect(reconciliation).resolves.toMatchObject({
    status: "superseded",
    reason: "path_changed",
  });
});

test("one cycle batches all 25 targets before the fetch slot and retains concurrent read changes", async () => {
  const directories = Array.from({ length: 25 }, (_, i) => ({ ...workspaceDirectory, id: `d${i}`, path: `/d${i}` }));
  const pending = deferred<LlmSessionHistoryBatchGroup[]>();
  const batch = jest.fn((_paths: string[]) => pending.promise);
  const scalar = jest.fn();
  const { result } = await renderHook(() => useTestController({
    registeredDirectories: directories, fetchSessionHistory: scalar, fetchSessionHistoryBatch: batch,
  }));
  let cycle!: Promise<void>;
  await act(async () => { cycle = result.current.controller.refreshRegisteredDirectorySessions("manual_refresh"); });
  expect(batch).toHaveBeenCalledTimes(1);
  expect(new Set(batch.mock.calls[0][0])).toEqual(new Set(directories.map((directory) => directory.path)));
  await act(async () => {
    result.current.controller.applyDirectoryLastReadAtToDirectoryTrees('/d0', '2026-10-28T00:00:00Z');
  });
  await act(async () => {
    pending.resolve(directories.map((directory) => ({ cwd: directory.path, result: {
      latestSessionId: 'session-1', nextCursor: '', entries: [{ ...session(), directory: directory.path, cwd: directory.path }],
    } })));
    await cycle;
  });
  expect(result.current.directorySessionsById.d0.entries[0].lastReadAt).toBe('2026-10-28T00:00:00Z');
  expect(result.current.controller.directorySessionSync).toMatchObject({ phase: 'complete', succeededCount: 25 });
  await act(async () => { await result.current.controller.ensureRegisteredDirectorySessions('drawer_open'); });
  expect(batch).toHaveBeenCalledTimes(1);
  expect(scalar).not.toHaveBeenCalled();
});

test("partial backend results keep only failed backend rows and remain retryable", async () => {
  const codex = { ...session('', 'codex-old'), updatedAt: '2026-10-28T00:00:00Z' };
  const claude = { ...session('', 'claude-old'), backendId: 'claude' };
  const fetch = jest.fn().mockResolvedValueOnce({ latestSessionId: '', nextCursor: 'partial', entries: [],
    partialErrors: [{ backendId: 'codex', message: 'codex unavailable' }] }).mockResolvedValueOnce({
    latestSessionId: 'recovered', nextCursor: '', entries: [session('', 'recovered')],
  });
  const { result } = await renderHook(() => useTestController({
    initialTrees: { workspace: { ...emptyState, loaded: true, fetchedAtMs: Date.now(), entries: [codex, claude] } },
    fetchSessionHistory: fetch,
  }));
  await act(async () => { await result.current.controller.refreshRegisteredDirectorySessions('manual_refresh'); });
  expect(result.current.directorySessionsById.workspace.entries).toEqual([codex]); // Successful Claude empty page deletes its old row.
  expect(result.current.controller.directorySessionSync.phase).toBe('partial_error');
  await act(async () => { await result.current.controller.loadMoreDirectorySessionTree('workspace', '/workspace'); });
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => { await result.current.controller.ensureRegisteredDirectorySessions('auth_recovery'); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.entries.map((entry) => entry.sessionId)).toEqual(['recovered']);
  expect(result.current.controller.directorySessionSync.phase).toBe('complete');
});


test("WS ready drains an intent queued while connecting", async () => {
  let snapshot = { connectionState: 'connecting', generation: 1, connectionId: 'one', url: 'ws://runner' };
  const listeners = new Set<() => void>();
  const manager = { subscribe: () => () => {}, getSnapshot: () => snapshot, subscribeSnapshot: (handler: () => void) => {
    listeners.add(handler); return () => { listeners.delete(handler); };
  } };
  const batch = jest.fn(async (paths: string[]) => paths.map((cwd) => ({ cwd, result: { latestSessionId: '', nextCursor: '', entries: [] } })));
  const { result } = await renderHook(() => useTestController({ fetchSessionHistory: jest.fn(),
    fetchSessionHistoryBatch: batch, runnerWebSocketManager: manager as never }));
  await act(async () => { await result.current.controller.ensureRegisteredDirectorySessions('screen_mount'); });
  expect(batch).not.toHaveBeenCalled();
  await act(async () => {
    snapshot = { ...snapshot, connectionState: 'ready' };
    listeners.forEach((listener) => listener());
  });
  expect(batch).toHaveBeenCalledTimes(1);
  expect(result.current.controller.directorySessionSync.phase).toBe('complete');
});

test("a new Runner scope clears old trees and does not wait for or commit the old pending cycle", async () => {
  const pending = deferred<LlmSessionHistoryBatchGroup[]>();
  const batch = jest.fn().mockImplementationOnce(() => pending.promise).mockResolvedValue([
    { cwd: '/workspace', result: { latestSessionId: 'new', nextCursor: '', entries: [session('', 'new')] } },
  ]);
  const { result, rerender } = await renderHook(({ scope }: { scope: string }) => useTestController({
    fetchSessionHistory: jest.fn(), fetchSessionHistoryBatch: batch, connectionScope: scope,
  }), { initialProps: { scope: 'old' } });
  let old!: Promise<void>;
  await act(async () => { old = result.current.controller.refreshRegisteredDirectorySessions('manual_refresh'); });
  await rerender({ scope: 'new' });
  expect(result.current.directorySessionsById.workspace.entries[0].sessionId).toBe('new');
  await act(async () => {
    pending.resolve([{ cwd: '/workspace', result: { latestSessionId: 'old', nextCursor: '', entries: [session('', 'old')] } }]);
    await old;
  });
  expect(batch).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.entries[0].sessionId).toBe('new');
  expect(result.current.controller.directorySessionSync.phase).toBe('complete');
});

test.each(['success', 'error'])('a previous Runner child %s cannot alter the new tree with the same path', async (outcome) => {
  let resolve!: (value: Record<string, LlmSessionHistoryEntry[]>) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<Record<string, LlmSessionHistoryEntry[]>>((done, fail) => { resolve = done; reject = fail; });
  const { result, rerender } = await renderHook(({ scope }: { scope: string }) => useTestController({
    connectionScope: scope, initialTrees: { workspace: { ...emptyState, loaded: true, entries: [session()] } },
    fetchSessionHistory: jest.fn(), fetchSessionChildrenHistory: jest.fn(() => pending),
    fetchSessionHistoryBatch: jest.fn(async () => [{ cwd: '/workspace', result: { latestSessionId: 'new', nextCursor: '', entries: [session('', 'new')] } }]),
  }), { initialProps: { scope: 'old' } });
  let child!: Promise<void>;
  await act(async () => { child = result.current.controller.loadSessionChildTreesForSessions(['parent'], '/workspace'); });
  await rerender({ scope: 'new' });
  await act(async () => {
    if (outcome === 'success') resolve({ parent: [session('', 'old-child')] });
    else reject(new Error('old failure'));
    await child;
  });
  expect(result.current.directorySessionsById.workspace.entries[0].sessionId).toBe('new');
  expect(result.current.directorySessionsById.workspace.childrenByParentId).toEqual({});
});

test('a normal load-more transport failure can retry the same cursor', async () => {
  const fetch = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    latestSessionId: '', nextCursor: '', entries: [session('', 'older')],
  });
  const { result } = await renderHook(() => useTestController({ fetchSessionHistory: fetch,
    initialTrees: { workspace: { ...emptyState, loaded: true, fetchedAtMs: Date.now(), hasMore: true, nextCursor: 'next' } },
  }));
  await act(async () => { await result.current.controller.loadMoreDirectorySessionTree('workspace', '/workspace'); });
  expect(result.current.directorySessionsById.workspace.error).toBe('offline');
  await act(async () => { await result.current.controller.loadMoreDirectorySessionTree('workspace', '/workspace'); });
  expect(fetch.mock.calls.map(([, options]) => options.cursor)).toEqual(['next', 'next']);
  expect(result.current.directorySessionsById.workspace.entries[0].sessionId).toBe('older');
  expect(result.current.directorySessionsById.workspace.error).toBe('');
});

test('partial older pages cannot clear freshness errors or continue before first-page recovery', async () => {
  const fetch = jest.fn().mockResolvedValueOnce({ latestSessionId: '', nextCursor: 'partial-next', entries: [],
    partialErrors: [{ backendId: 'claude', message: 'temporarily unavailable' }] }).mockResolvedValueOnce({
    latestSessionId: 'fresh', nextCursor: '', entries: [session('', 'fresh')],
  });
  const { result } = await renderHook(() => useTestController({ fetchSessionHistory: fetch,
    initialTrees: { workspace: { ...emptyState, loaded: true, fetchedAtMs: Date.now(), hasMore: true, nextCursor: 'next' } },
  }));
  await act(async () => { await result.current.controller.loadMoreDirectorySessionTree('workspace', '/workspace'); });
  expect(result.current.directorySessionsById.workspace).toMatchObject({ nextCursor: '', hasMore: false, error: 'temporarily unavailable' });
  await act(async () => { await result.current.controller.loadMoreDirectorySessionTree('workspace', '/workspace'); });
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => { await result.current.controller.ensureRegisteredDirectorySessions('auth_recovery'); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][1].cursor).toBeUndefined();
  expect(result.current.directorySessionsById.workspace).toMatchObject({ nextCursor: '', hasMore: false, error: '' });
});

test('an old child queue cleanup cannot erase the new scope queue for the same parent', async () => {
  const oldChild = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const newChild = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const children = jest.fn().mockReturnValueOnce(oldChild.promise).mockReturnValueOnce(newChild.promise).mockResolvedValue({ parent: [] });
  const { result, rerender } = await renderHook(({ scope }: { scope: string }) => useTestController({
    watchedParents: [{ parents: ["parent"], directory: "/workspace" }],
    connectionScope: scope, initialTrees: { workspace: { ...emptyState, loaded: true, entries: [session('', 'parent')] } },
    fetchSessionHistory: jest.fn(), fetchSessionChildrenHistory: children,
    fetchSessionHistoryBatch: jest.fn(async () => [{ cwd: '/workspace', result: { latestSessionId: 'parent', nextCursor: '', entries: [session('', 'parent')] } }]),
  }), { initialProps: { scope: 'old' } });
  let oldActive!: Promise<void>;
  let oldQueue!: Promise<void>;
  await act(async () => {
    oldActive = result.current.controller.loadSessionChildTreesForSessions(['parent'], '/workspace');
    oldQueue = result.current.controller.refreshSessionChildTreesAtBoundary('parent', 'parent_changed');
  });
  await rerender({ scope: 'new' });
  let newActive!: Promise<void>;
  let newQueue!: Promise<void>;
  await act(async () => {
    newActive = result.current.controller.loadSessionChildTreesForSessions(['parent'], '/workspace');
    newQueue = result.current.controller.refreshSessionChildTreesAtBoundary('parent', 'parent_changed');
  });
  await act(async () => { oldChild.resolve({ parent: [] }); await Promise.all([oldActive, oldQueue]); });
  await act(async () => { newChild.resolve({ parent: [] }); await Promise.all([newActive, newQueue]); });
  expect(children).toHaveBeenCalledTimes(3); // New scope still performs its queued boundary refresh.
});

function childNotificationManager() {
  let snapshot = { connectionState: "connecting", generation: 0, connectionId: "", url: "ws://runner" };
  const listeners = new Set<() => void>();
  const handlers = new Map<string, (message: { channel: string; op: string; payload: unknown }) => void>();
  const manager = {
    getSnapshot: () => snapshot,
    subscribeSnapshot(handler: () => void) { listeners.add(handler); return () => { listeners.delete(handler); }; },
    subscribe(filter: { op?: string }, handler: (message: { channel: string; op: string; payload: unknown }) => void) {
      handlers.set(filter.op || "*", handler); return () => { handlers.delete(filter.op || "*"); };
    },
  };
  return {
    manager: manager as never,
    ready(generation: number) {
      snapshot = { ...snapshot, connectionState: "ready", generation, connectionId: String(generation) };
      listeners.forEach((listener) => listener());
    },
    disconnect() { snapshot = { ...snapshot, connectionState: "connecting" }; listeners.forEach((listener) => listener()); },
    changed(backendId: string, nativeSessionId: string) {
      handlers.get("*")?.({ channel: "control", op: "session_children_changed", payload: { parentSessionRef: { backendId, nativeSessionId } } });
    },
  };
}

test("child notifications refresh only the loaded parent with the matching backend identity", async () => {
  const source = childNotificationManager();
  const fetchChildren = jest.fn(async () => ({}));
  const { result } = await renderHook(() => useTestController({
    watchedParents: [{ parents: ["same"], directory: "/workspace" }, { parents: ["same"], directory: "/claude" }],
    fetchSessionHistory: jest.fn(), fetchSessionChildrenHistory: fetchChildren, runnerWebSocketManager: source.manager,
    registeredDirectories: [workspaceDirectory, { ...workspaceDirectory, id: "claude-dir", path: "/claude" }],
    initialTrees: {
      workspace: { ...emptyState, loaded: true, entries: [session("", "same")], childrenByParentId: { same: { loaded: true, loading: false, error: "", entries: [] } } },
      "claude-dir": { ...emptyState, loaded: true, entries: [{ ...session("", "same"), backendId: "claude" }], childrenByParentId: { same: { loaded: true, loading: false, error: "", entries: [] } } },
    },
  }));
  await act(async () => { source.ready(1); });
  fetchChildren.mockClear();
  await act(async () => { source.changed("codex", "same"); });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  expect(fetchChildren).toHaveBeenCalledWith(["same"], "/workspace", expect.any(Object));
  await act(async () => { source.changed("claude", "same"); });
  expect(fetchChildren).toHaveBeenCalledTimes(2);
  expect(fetchChildren).toHaveBeenLastCalledWith(["same"], "/claude", expect.any(Object));
  await act(async () => { source.changed("codex", "never-opened"); });
  expect(fetchChildren).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.childrenByParentId["never-opened"]).toBeUndefined();
});

test("reconnect waits for an older in-flight child request then fetches the new generation", async () => {
  const source = childNotificationManager();
  let rejectOld!: (reason: Error) => void;
  const old = new Promise<Record<string, LlmSessionHistoryEntry[]>>((_resolve, reject) => { rejectOld = reject; });
  const fetchChildren = jest.fn().mockImplementationOnce(() => old).mockResolvedValue({ parent: [session("", "fresh-child")] });
  const { result } = await renderHook(() => useTestController({
    watchedParents: [{ parents: ["parent"], directory: "/workspace" }],
    fetchSessionHistory: jest.fn(), fetchSessionChildrenHistory: fetchChildren, runnerWebSocketManager: source.manager,
    initialTrees: { workspace: { ...emptyState, loaded: true, entries: [session("", "parent")], childrenByParentId: { parent: { loaded: true, loading: false, error: "", entries: [] } } } },
  }));
  await act(async () => { source.ready(1); });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  await act(async () => { source.disconnect(); });
  await act(async () => { source.ready(2); });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  await act(async () => { rejectOld(new Error("old connection changed")); });
  expect(fetchChildren).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.childrenByParentId.parent.entries[0].sessionId).toBe("fresh-child");
  await act(async () => { source.ready(2); });
  expect(fetchChildren).toHaveBeenCalledTimes(2);
});

test("duplicate child notifications coalesce and retain the latest child snapshot", async () => {
  const source = childNotificationManager();
  const pending = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const fetchChildren = jest.fn().mockImplementationOnce(() => pending.promise)
    .mockResolvedValue({ parent: [session("", "completed-child")] });
  const { result } = await renderHook(() => useTestController({
    watchedParents: [{ parents: ["parent"], directory: "/workspace" }],
    fetchSessionHistory: jest.fn(), fetchSessionChildrenHistory: fetchChildren, runnerWebSocketManager: source.manager,
    initialTrees: { workspace: { ...emptyState, loaded: true, entries: [session("", "parent")], childrenByParentId: { parent: { loaded: true, loading: false, error: "", entries: [] } } } },
  }));
  await act(async () => { source.ready(1); });
  await act(async () => { for (let i = 0; i < 10; i++) source.changed("codex", "parent"); });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  await act(async () => { pending.resolve({ parent: [session("", "initial-child")] }); });
  expect(fetchChildren).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.childrenByParentId.parent.entries[0].sessionId).toBe("completed-child");
});

test("ready reconciles only watched detail lists and leaves cached closed lists untouched", async () => {
  const source = childNotificationManager();
  const fetchChildren = jest.fn(async (_parents: string[], _directory: string) => ({}));
  const child = { loaded: true, loading: false, error: "", entries: [] };
  await renderHook(() => useTestController({
    watchedParents: [{ parents: ["parent-0"], directory: "/workspace" }],
    fetchSessionHistory: jest.fn(), fetchSessionChildrenHistory: fetchChildren, runnerWebSocketManager: source.manager,
    registeredDirectories: [workspaceDirectory, { ...workspaceDirectory, id: "other", path: "/other" }],
    initialTrees: {
      workspace: { ...emptyState, loaded: true, childrenByParentId: Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`parent-${i}`, child])) },
      other: { ...emptyState, loaded: true, childrenByParentId: { another: child } },
    },
  }));
  await act(async () => { source.ready(1); });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  expect(fetchChildren.mock.calls[0][0]).toEqual(["parent-0"]);
  await act(async () => { source.disconnect(); source.ready(2); });
  expect(fetchChildren).toHaveBeenCalledTimes(2);
});

test("closed cached detail lists do not refresh on reconnect, reopen is fresh, and closing cancels queued work", async () => {
  const source = childNotificationManager();
  const first = deferred<Record<string, LlmSessionHistoryEntry[]>>();
  const fetchChildren = jest.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ parent: [session("", "fresh")] });
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory: jest.fn(), fetchSessionChildrenHistory: fetchChildren, runnerWebSocketManager: source.manager,
    initialTrees: { workspace: { ...emptyState, loaded: true, childrenByParentId: { parent: { loaded: true, loading: false, error: "", entries: [] } } } },
  }));
  await act(async () => { source.ready(1); });
  expect(fetchChildren).not.toHaveBeenCalled();
  let release = () => {};
  await act(async () => { release = result.current.controller.watchSessionChildTreesForSessions(["parent"], "/workspace"); });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  await act(async () => { source.changed("codex", "parent"); release(); first.resolve({ parent: [] }); });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  await act(async () => { source.disconnect(); source.ready(2); });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  await act(async () => { release = result.current.controller.watchSessionChildTreesForSessions(["parent"], "/workspace"); });
  expect(fetchChildren).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.childrenByParentId.parent.entries[0].sessionId).toBe("fresh");
  release();
});

test("an open child demand survives late registered directories and missing initial tree state", async () => {
  const source = childNotificationManager();
  const fetchChildren = jest.fn().mockResolvedValue({ parent: [] });
  const { result, rerender } = await renderHook(({ directories }: { directories: typeof workspaceDirectory[] }) => useTestController({
    registeredDirectories: directories, fetchSessionHistory: jest.fn().mockResolvedValue({ entries: [], nextCursor: "", latestSessionId: "" }),
    fetchSessionChildrenHistory: fetchChildren, runnerWebSocketManager: source.manager,
    watchedParents: [{ parents: ["parent"], directory: "/workspace" }],
  }), { initialProps: { directories: [] as typeof workspaceDirectory[] } });
  await act(async () => { source.ready(1); });
  expect(fetchChildren).not.toHaveBeenCalled();
  await rerender({ directories: [workspaceDirectory] });
  expect(fetchChildren).toHaveBeenCalledTimes(1);
  expect(result.current.directorySessionsById.workspace.childrenByParentId.parent.loaded).toBe(true);
});

test("reconciling a directory reloads the open child demand instead of leaving an empty cleared cache", async () => {
  const fetchChildren = jest.fn().mockResolvedValueOnce({ parent: [session("", "before")] })
    .mockResolvedValue({ parent: [session("", "after")] });
  const { result } = await renderHook(() => useTestController({
    fetchSessionHistory: jest.fn().mockResolvedValue({ entries: [session("", "parent")], nextCursor: "", latestSessionId: "parent" }),
    fetchSessionChildrenHistory: fetchChildren, watchedParents: [{ parents: ["parent"], directory: "/workspace" }],
    initialTrees: { workspace: { ...emptyState, loaded: true } },
  }));
  await act(async () => { await result.current.controller.reconcileDirectorySessionTree("/workspace"); });
  expect(fetchChildren).toHaveBeenCalledTimes(2);
  expect(result.current.directorySessionsById.workspace.childrenByParentId.parent.entries[0].sessionId).toBe("after");
});
