import React, { type PropsWithChildren } from "react";
import { act, renderHook } from "@testing-library/react-native";
import type { DirectorySessionTreeState } from "../components/AppDrawer";
import { useConversation } from "../contexts/ConversationContext";
import { usePanelRuntimeController } from "../contexts/PanelRuntimeControllerContext";
import { PanelRuntimeStoreProvider, usePanelRuntimeStore } from "../contexts/PanelRuntimeStoreContext";
import { usePanelConversationWriteController } from "./usePanelConversationWriteController";
import type { PanelRuntimeEntry } from "./usePanelNewSessionController";
import {
  mutatePersistedSettings,
  readPersistedSettingsField,
} from "../utils/persistedSettingsFile";
import {
  fetchSkiaBoard,
  importSkiaBoard,
  postSkiaBoardOps,
} from "../utils/skiaBoardRunnerApi";
import { fetchRunnerSessionSummaries } from "../utils/runnerSessionSummaries";
import { applySkiaBoardOpsLocally } from "../utils/skiaBoardRunnerOps";
import type { LlmSessionHistoryEntry } from "./useLlmSessionExplorer";
import {
  formatSkiaMiniChatUpdatedAt,
  useSkiaMiniChatSessions,
} from "./useSkiaMiniChatSessions";
import { IDLE_DIRECTORY_SESSION_SYNC } from "../types/directorySessions";
import { SkiaBoardProvider, useSkiaBoard } from "../contexts/SkiaBoardContext";
import { buildPanelRuntimeSnapshot } from "../utils/panelRuntimeSnapshot";
import { useConversationRuntimeStoreController } from "./useConversationRuntimeStoreController";
import type { PanelRuntimePreview, PanelRuntimeSnapshot } from "../contexts/PanelRuntimeStoreContext";
import type { SkiaBoardCard, SkiaBoardState } from "../utils/skiaBoardState";

import { PendingUserInputSessionsContext, type PendingUserInput } from "./useRegisteredDirectoryActiveSessionCount";
import { useSessionChildCounts } from "./useSessionChildCounts";
jest.mock("./useSessionChildCounts", () => ({
  ...jest.requireActual("./useSessionChildCounts"),
  useSessionChildCounts: jest.fn(),
}));

let mockScheduledThreadIds = new Set<string>();
jest.mock("../../codexSchedules/CodexSchedulesContext", () => ({
  useCodexSchedules: () => ({ scheduledThreadIds: mockScheduledThreadIds }),
}));

jest.mock("../contexts/ConversationContext", () => ({
  useConversation: jest.fn(),
}));
jest.mock("../contexts/PanelRuntimeControllerContext", () => ({
  usePanelRuntimeController: jest.fn(),
}));
jest.mock("../contexts/PanelRuntimeStoreContext", () => ({
  ...jest.requireActual("../contexts/PanelRuntimeStoreContext"),
  usePanelRuntimeStore: jest.fn(),
}));
let mockRunnerAuth = { runnerUrl: "http://runner", runnerToken: "runner-token" };
jest.mock("../contexts/ChatScreenContext", () => ({
  useChatScreen: () => mockRunnerAuth,
}));
const mockWsEmitter: { handlers: Array<(message: { payload?: unknown }) => void> } = {
  handlers: [],
};
jest.mock("../../runnerWs/RunnerWebSocketContext", () => ({
  useRunnerWebSocketManager: () => ({
    subscribe: (_filter: unknown, handler: (message: { payload?: unknown }) => void) => {
      mockWsEmitter.handlers.push(handler);
      return () => {};
    },
    subscribeSnapshot: jest.fn(() => () => {}),
    getSnapshot: () => ({ connectionState: "idle", generation: 0, connected: false }),
  }),
}));
// 端末ローカル保存はファイルIOをモックし、フィールドの読み書きだけ検証する。
jest.mock("../utils/persistedSettingsFile", () => ({
  SKIA_BOARD_CARD_TEXT_SCALE_FIELD: "skiaBoardCardTextScale",
  SKIA_BOARD_RUNNER_CACHE_FIELD: "skiaBoardRunnerCache",
  readPersistedSettingsField: jest.fn(),
  mutatePersistedSettings: jest.fn(),
}));
// ランナーAPIはインメモリのフェイクランナーで置き換える(op適用は実ロジックを共有)。
jest.mock("../utils/skiaBoardRunnerApi", () => ({
  fetchSkiaBoard: jest.fn(),
  importSkiaBoard: jest.fn(),
  postSkiaBoardOps: jest.fn(),
}));
jest.mock("../utils/runnerSessionSummaries", () => ({ fetchRunnerSessionSummaries: jest.fn() }));

const mockUseConversation = jest.mocked(useConversation);
const mockUsePanelRuntimeController = jest.mocked(usePanelRuntimeController);
const mockUsePanelRuntimeStore = jest.mocked(usePanelRuntimeStore);
const mockReadPersistedSettingsField = jest.mocked(readPersistedSettingsField);
const mockMutatePersistedSettings = jest.mocked(mutatePersistedSettings);
const mockFetchSkiaBoard = jest.mocked(fetchSkiaBoard);
const mockImportSkiaBoard = jest.mocked(importSkiaBoard);
const mockPostSkiaBoardOps = jest.mocked(postSkiaBoardOps);
const mockFetchSkiaBoardSessionSummaries = jest.mocked(fetchRunnerSessionSummaries);
const workspaceDirectory = {
  id: "workspace",
  path: "/workspace",
  displayName: "Workspace",
  markerColor: "none" as const,
};

// mutatePersistedSettingsへ書かれた端末ローカル設定を取り出す。
let persistedFile: Record<string, unknown> = {};

// フェイクランナー: ボード正本とrevisionを持ち、opは実ロジックで適用する。
let runnerStore: { initialized: boolean; revision: number; board: SkiaBoardState | null };

function runnerSnapshot() {
  return {
    initialized: runnerStore.initialized,
    revision: runnerStore.revision,
    board: runnerStore.board,
  };
}

function boardOf(cards: SkiaBoardCard[], extra: Partial<SkiaBoardState> = {}): SkiaBoardState {
  return {
    cards,
    sections: [],
    excludedSessionIds: [],
    ingestedUpdatedAtMs: 0,
    cardTextScale: 1,
    ...extra,
  };
}

function seedRunnerBoard(cards: SkiaBoardCard[], extra: Partial<SkiaBoardState> = {}) {
  runnerStore = { initialized: true, revision: 1, board: boardOf(cards, extra) };
}

function sessionCard(sessionId: string, col: number, row: number): Extract<SkiaBoardCard, { kind: "session" }> {
  return { kind: "session", sessionId, col, row };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useSessionChildCounts).mockReturnValue({ counts: new Map(), loading: false } as ReturnType<typeof useSessionChildCounts>);
  mockScheduledThreadIds = new Set();
  mockRunnerAuth = { runnerUrl: "http://runner", runnerToken: "runner-token" };
  persistedFile = {};
  mockWsEmitter.handlers = [];
  runnerStore = { initialized: false, revision: 0, board: null };
  mockReadPersistedSettingsField.mockImplementation(async (field: string) => persistedFile[field]);
  mockMutatePersistedSettings.mockImplementation(async (mutate) => {
    persistedFile = mutate(persistedFile);
  });
  mockFetchSkiaBoard.mockImplementation(async () => runnerSnapshot());
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([]);
  mockImportSkiaBoard.mockImplementation(async (_auth, { board }) => {
    if (runnerStore.initialized) {
      return { status: "already_initialized", snapshot: runnerSnapshot() };
    }
    runnerStore = {
      initialized: true,
      revision: runnerStore.revision + 1,
      board: boardOf([], {}), // 下で全量置換
    };
    runnerStore.board = { ...boardOf([]), ...(board as SkiaBoardState) };
    return { status: "ok", snapshot: runnerSnapshot() };
  });
  mockPostSkiaBoardOps.mockImplementation(async (_auth, { baseRevision, ops }) => {
    if (!runnerStore.initialized) {
      return { status: "not_initialized", snapshot: runnerSnapshot() };
    }
    if (baseRevision !== runnerStore.revision) {
      return { status: "conflict", snapshot: runnerSnapshot() };
    }
    const next = applySkiaBoardOpsLocally(runnerStore.board as SkiaBoardState, ops as never);
    if (next !== runnerStore.board) {
      runnerStore = { ...runnerStore, revision: runnerStore.revision + 1, board: next };
    }
    return { status: "ok", snapshot: runnerSnapshot() };
  });
  mockUsePanelRuntimeController.mockReturnValue({
    clearPanelSnapshot: jest.fn(),
    hydratePanelFromSessionHistory: jest.fn().mockResolvedValue("applied"),
  } as unknown as ReturnType<typeof usePanelRuntimeController>);
  mockUsePanelRuntimeStore.mockReturnValue({
    getPreview: (panelId: string) => {
      const sessionId = panelId.replace("skia_mini_preview_", "");
      return {
        selectedSessionId: sessionId,
        lastMessageContent: `Last message ${sessionId.replace("session-", "")}`,
        messageCount: 1,
        isResponding: false,
      };
    },
    getKnownPanelIds: () => [],
  } as unknown as ReturnType<typeof usePanelRuntimeStore>);
});

function session(index: number): LlmSessionHistoryEntry {
  return {
    backendId: "codex",
    sessionId: `session-${index}`,
    parentSessionId: "",
    directory: "/workspace",
    updatedAt: `2026-06-${String(index).padStart(2, "0")}T00:00:00.000Z`,
    lastReadAt: "",
    source: "appserver",
    cwd: "/workspace",
    firstUserMessage: `Title ${index}`,
    agentRole: "",
    agentDisplayName: "",
    contextUsedPct: null,
    modelRef: "",
    reasoningEffort: "",
  };
}

function tree(entries: LlmSessionHistoryEntry[]): DirectorySessionTreeState {
  return {
    loading: false,
    refreshing: false,
    loadingMore: false,
    loaded: true,
    fetchedAtMs: 0,
    error: "",
    latestSessionId: "",
    nextCursor: "",
    hasMore: false,
    entries,
    childrenByParentId: {},
  };
}

function mockConversation(entries: LlmSessionHistoryEntry[], overrides: Record<string, unknown> = {}) {
  mockUseConversation.mockReturnValue({
    registeredDirectories: [workspaceDirectory],
    directorySessionsById: {
      workspace: tree(entries),
    },
    sessionTitleOverridesById: {},
    sessionMarkerColorsById: {},
    formatSessionUpdatedAt: (value: string) => value,
    directorySessionSync: IDLE_DIRECTORY_SESSION_SYNC,
    ensureRegisteredDirectorySessions: jest.fn().mockResolvedValue(undefined),
    loadSessionChildrenBatch: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as ReturnType<typeof useConversation>);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
  });
}

function BoardWrapper({ children }: PropsWithChildren) {
  return <SkiaBoardProvider>{children}</SkiaBoardProvider>;
}

describe("useSkiaMiniChatSessions", () => {
  it("keeps a new signal received during acknowledgement, without changing unread", async () => {
    const card = { ...sessionCard("session-1", 0, 0), backendId: "codex" };
    seedRunnerBoard([{ ...card, attentionId: "first" }]);
    mockConversation([{ ...session(1), lastReadAt: session(1).updatedAt }]);
    const { result } = await renderHook(() => ({
      panel: useSkiaMiniChatSessions().sessions[0],
      board: useSkiaBoard(),
    }), { wrapper: BoardWrapper });
    await flush();
    expect(result.current.panel).toMatchObject({ needsAttention: true, unread: false });
    await act(async () => result.current.board.acknowledgeAttention("claude", "session-1"));
    expect(mockPostSkiaBoardOps).not.toHaveBeenCalled();
    const pending = deferred<Awaited<ReturnType<typeof postSkiaBoardOps>>>();
    mockPostSkiaBoardOps.mockReturnValueOnce(pending.promise);
    await act(async () => result.current.board.acknowledgeAttention("codex", "session-1"));
    expect(result.current.panel.needsAttention).toBe(false);
    expect(mockPostSkiaBoardOps.mock.calls[0][1].ops).toEqual([{ type: "acknowledgeAttention", attentionId: "first" }]);
    runnerStore = { initialized: true, revision: 3, board: boardOf([{ ...card, attentionId: "second" }]) };
    await act(async () => {
      mockWsEmitter.handlers.forEach((handler) => handler({ payload: { revision: 3 } }));
      pending.resolve({ status: "ok", snapshot: { initialized: true, revision: 2, board: boardOf([card]) } });
    });
    await flush();
    expect(result.current.panel).toMatchObject({ needsAttention: true, unread: false });
    expect(result.current.board.state?.cards[0]).toMatchObject({ attentionId: "second" });
  });

  it("marks a read card before panel hydration, independent of unread state and backend collisions", async () => {
    seedRunnerBoard([sessionCard("session-1", 0, 0), sessionCard("session-2", 1, 0)]);
    mockConversation([{ ...session(1), lastReadAt: session(1).updatedAt }, session(2)]);
    let waiting = new Map<string, PendingUserInput>([
      ['["codex","session-1"]', "blocking"], ['["claude","session-2"]', "blocking"],
    ]);
    const wrapper = ({ children }: PropsWithChildren) => (
      <PendingUserInputSessionsContext.Provider value={waiting}><BoardWrapper>{children}</BoardWrapper></PendingUserInputSessionsContext.Provider>
    );
    const { result, rerender } = await renderHook(useSkiaMiniChatSessions, { wrapper });
    await flush();
    const before = result.current.sessions;
    expect(before).toMatchObject([{ pendingInput: "blocking", needsAttention: true, unread: false, isResponding: false },
      { pendingInput: undefined, needsAttention: false, unread: true }]);
    waiting = new Map([['["codex","session-1"]', "async"]]);
    await rerender({});
    expect(result.current.sessions[0]).toMatchObject({ pendingInput: "async", needsAttention: false, unread: false });
    waiting = new Map();
    await rerender({});
    expect(result.current.sessions[0]).toMatchObject({ pendingInput: undefined, needsAttention: false, unread: false });
    expect(result.current.sessions[1]).toBe(before[1]);
  });

  it("updates only the scheduled card and leaves other backends unmarked", async () => {
    seedRunnerBoard([{ ...sessionCard("session-1", 0, 0), backendId: "codex" },
      { ...sessionCard("session-2", 1, 0), backendId: "claude" }]);
    mockConversation([session(1), { ...session(2), backendId: "claude" }]);
    const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();
    const before = result.current.sessions;
    expect(before.map((item) => item.hasScheduledExecution)).toEqual([false, false]);
    mockScheduledThreadIds = new Set(["session-1", "session-2"]);
    await rerender({});
    expect(result.current.sessions.map((item) => item.hasScheduledExecution)).toEqual([true, false]);
    expect(result.current.sessions[1]).toBe(before[1]);
    mockScheduledThreadIds = new Set();
    await rerender({});
    expect(result.current.sessions[0].hasScheduledExecution).toBe(false);
  });

  it.each(["completed", "cancelled", "interrupted", "error"] as const)(
    "publishes %s from the shared runtime without replacing getters or waiting for a board tick",
    async (lifecycle) => {
      seedRunnerBoard([sessionCard("session-1", 0, 0)]);
      mockConversation([session(1)]);
      mockUsePanelRuntimeStore.mockImplementation(
        jest.requireActual("../contexts/PanelRuntimeStoreContext").usePanelRuntimeStore
      );
      let store!: ReturnType<typeof useConversationRuntimeStoreController>;
      let getter!: (panelId: string) => PanelRuntimePreview;
      function RuntimeWrapper({ children }: PropsWithChildren) {
        store = useConversationRuntimeStoreController();
        getter = React.useCallback((panelId: string) => {
          const runtime = store.getConversationRuntimePreview("session-1");
          return {
            panelId,
            selectedSessionId: "session-1",
            isResponding: runtime?.isResponding ?? false,
            runtimeActivityTrail: runtime?.activityTrail ?? [],
            lastMessageContent: runtime?.lastMessageContent ?? "",
            messageCount: runtime?.messageCount ?? 0,
            selectedSessionUpdatedAt: "",
          };

        }, []);
        const base = React.useMemo(() => ({ selectedSessionId: "session-1" } as PanelRuntimeSnapshot), []);
        const value = React.useMemo(() => ({
          getBaseSnapshot: () => base,
          getPreview: getter,
          getSnapshot: jest.fn(),
          getKnownPanelIds: () => ["skia_mini_preview_session-1"],
          subscribe: store.subscribeConversationRuntime,
          getRevision: store.getConversationRuntimeRevision,
        }), []);
        return <PanelRuntimeStoreProvider value={value}><BoardWrapper>{children}</BoardWrapper></PanelRuntimeStoreProvider>;
      }
      const { result, rerender } = await renderHook(useSkiaMiniChatSessions, { wrapper: RuntimeWrapper });
      await flush();
      const originalGetter = getter;
      const request = {
        requestId: "request-1", requestSeq: 1, sessionId: "session-1",
        sourcePanelId: "panel-1", lifecycle: "active" as const,
        status: "tool_running", statusDetail: "tool start: file_open", startedAtMs: 100,
      };
      await act(() => {
        store.upsertConversationRuntimeSnapshot({ sessionId: "session-1", request });
      });
      // A normal parent render can expose the running state even without notification.
      // The terminal transition below must reach the memo with no further render or tick.
      await rerender(undefined);
      expect(result.current.sessions[0]).toMatchObject({
        isResponding: true,
        activityTrail: [{ kind: "reading", active: true }],
      });
      await act(() => {
        store.upsertConversationRuntimeSnapshot({
          sessionId: "session-1",
          conversationMessages: [{ id: "response", role: "assistant", content: "Finished" }],
          request: { ...request, lifecycle, status: lifecycle, completedAtMs: 200 },
        });
      });
      expect(getter).toBe(originalGetter);
      expect(result.current.sessions[0]).toMatchObject({
        isResponding: false,
        lastMessageContent: "Finished",
        activityTrail: [{ kind: "reading", active: false }],
      });
    }
  );

  it("reads bounded previews without projecting or copying any of 24 full histories", async () => {
    const count = 24;
    seedRunnerBoard(Array.from({ length: count }, (_, i) => sessionCard(`session-${i + 1}`, i, 0)));
    mockConversation(Array.from({ length: count }, (_, i) => session(i + 1)));
    mockUsePanelRuntimeStore.mockImplementation(
      jest.requireActual("../contexts/PanelRuntimeStoreContext").usePanelRuntimeStore
    );
    let store!: ReturnType<typeof useConversationRuntimeStoreController>;
    let writeMessages!: ReturnType<typeof usePanelConversationWriteController>["setPanelConversationMessagesForCodex"];
    const bases = new Map(Array.from({ length: count }, (_, i) => {
      const panelId = `skia_mini_preview_session-${i + 1}`;
      return [panelId, buildPanelRuntimeSnapshot({
        panelId, base: {} as PanelRuntimeSnapshot,
        patch: { selectedSessionId: `session-${i + 1}`, conversationMessages: [] }, isCompactRunning: () => false,
      })];
    }));
    const projectSnapshot = jest.fn((panelId: string, base: PanelRuntimeSnapshot) => {
      const runtime = store.getConversationRuntimeSnapshot(base.selectedSessionId)!;
      return buildPanelRuntimeSnapshot({
        panelId, base, isCompactRunning: () => false,
        patch: {
          conversationMessages: runtime.conversationMessages,
          isResponding: runtime.isResponding,
          selectedThreadStatusType: runtime.selectedThreadStatusType,
          runtimeActivityTrail: runtime.activityTrail,
        },
      });
    });
    function RuntimeWrapper({ children }: PropsWithChildren) {
      store = useConversationRuntimeStoreController();
      const [entries, setEntries] = React.useState<Record<string, PanelRuntimeEntry>>(() => Object.fromEntries(
        [...bases].map(([panelId, snapshot]) => [panelId, { sessionId: snapshot.selectedSessionId, snapshot }])
      ));
      const seeded = React.useRef(false);
      if (!seeded.current) {
        seeded.current = true;
        for (let i = 1; i <= count; i += 1) {
          store.upsertConversationRuntimeSnapshot({
            sessionId: `session-${i}`,
            conversationMessages: Array.from({ length: 200 }, (_, j) => ({
              id: `message-${i}-${j}`, role: "assistant", content: `message ${j}`,
            })),
          });
        }
      }
      const value = React.useMemo(() => ({
        getBaseSnapshot: (panelId: string) => entries[panelId]?.snapshot,
        getSnapshot: (panelId: string) => projectSnapshot(panelId, entries[panelId].snapshot),
        getPreview: (panelId: string) => {
          const sessionId = entries[panelId].snapshot.selectedSessionId;
          const runtime = store.getConversationRuntimePreview(sessionId)!;
          return {
            selectedSessionId: sessionId, selectedSessionUpdatedAt: "",
            isResponding: runtime.isResponding, runtimeActivityTrail: runtime.activityTrail,
            lastMessageContent: runtime.lastMessageContent, messageCount: runtime.messageCount,
          };
        },
        getKnownPanelIds: () => [...bases.keys()],
        subscribe: store.subscribeConversationRuntime, getRevision: store.getConversationRuntimeRevision,
      }), [entries]);
      writeMessages = usePanelConversationWriteController({
        resolvePanelSnapshotForDisplay: value.getSnapshot,
        createPanelRuntimeSnapshot: (panelId, base, patch) => buildPanelRuntimeSnapshot({
          panelId, base, patch, isCompactRunning: () => false,
        }),
        getConversationRuntimeSnapshot: store.getConversationRuntimeSnapshot,
        upsertConversationRuntimeSnapshot: store.upsertConversationRuntimeSnapshot,
        setPanelRuntimeEntriesById: setEntries,
        getVisibleSessionId: () => "",
        setVisibleConversationMessages: () => {}, setVisibleReplyLoading: () => {},
        setVisibleThreadStatusType: () => {}, setVisibleContextUsedPct: () => {}, logSessionDiag: () => {},
      }).setPanelConversationMessagesForCodex;
      return <PanelRuntimeStoreProvider value={value}><BoardWrapper>{children}</BoardWrapper></PanelRuntimeStoreProvider>;
    }
    const { result } = await renderHook(useSkiaMiniChatSessions, { wrapper: RuntimeWrapper });
    await flush();
    expect(result.current.sessions).toHaveLength(count);
    const before = result.current.sessions;
    projectSnapshot.mockClear();
    await act(() => {
      store.upsertConversationRuntimeSnapshot({ sessionId: "unrelated", isResponding: true });
      store.upsertConversationRuntimeSnapshot({ sessionId: "session-1" });
    });
    expect(projectSnapshot).not.toHaveBeenCalled();
    expect(result.current.sessions).toBe(before);
    const request = {
      requestId: "request-1", requestSeq: 1, sessionId: "session-1", sourcePanelId: "panel-1",
      lifecycle: "active" as const, status: "model_processing", startedAtMs: 100,
    };
    await act(() => { store.upsertConversationRuntimeSnapshot({ sessionId: "session-1", request }); });
    expect(projectSnapshot).not.toHaveBeenCalled();
    expect(result.current.sessions[0].isResponding).toBe(true);
    expect(result.current.sessions.slice(1).every((item, i) => item === before[i + 1])).toBe(true);
    const executionRevision = store.getConversationRuntimeRevision("session-1");
    await act(() => {
      writeMessages("skia_mini_preview_session-1", [{ id: "body", role: "assistant", content: "panel update" }], {
        sessionId: "session-1", isResponding: true, contextUsedPct: 25,
      });
    });
    expect(store.getConversationRuntimeRevision("session-1")).toBe(executionRevision);
    expect(result.current.sessions[0].lastMessageContent).toBe("panel update");
    // The existing writer reads its target once; mini previews never project histories.
    expect(projectSnapshot).toHaveBeenCalledTimes(1);
    projectSnapshot.mockClear();
    await act(() => {
      store.upsertConversationRuntimeSnapshot({
        sessionId: "session-1", request: { ...request, lifecycle: "completed", status: "completed" },
      });
    });
    expect(projectSnapshot).not.toHaveBeenCalled();
    expect(result.current.sessions[0]).toMatchObject({
      isResponding: false, activityTrail: [{ kind: "thinking", active: false }],
    });
  });

  it("formats recent updates in minutes without a seconds label", () => {
    const now = new Date("2026-06-23T00:01:30.000Z").getTime();
    // 秒表示はラベルが毎秒変わりカードの再レンダリングを誘発するため分単位に丸める。
    expect(formatSkiaMiniChatUpdatedAt("2026-06-23T00:01:18.000Z", now)).toBe("1分未満");
    expect(formatSkiaMiniChatUpdatedAt("2026-06-23T00:00:00.000Z", now)).toBe("1分前");
    expect(formatSkiaMiniChatUpdatedAt("2026-06-22T23:00:00.000Z", now)).toBe("1時間前");
  });

  it("keeps item identity across minute ticks while card content is unchanged", async () => {
    jest.useFakeTimers();
    try {
      seedRunnerBoard([
        sessionCard("session-1", 0, 0),
        sessionCard("session-2", 1, 0),
        sessionCard("session-3", 0, 1),
      ]);
      mockConversation(Array.from({ length: 3 }, (_, index) => session(index + 1)));
      const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
      await flush();

      const itemsBefore = result.current.items;
      expect(itemsBefore.length).toBeGreaterThan(0);
      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });

      // ラベル(n日前)が変わらない限り、tickでitems(配列と要素)のidentityは保たれる。
      expect(result.current.items).toBe(itemsBefore);
    } finally {
      jest.useRealTimers();
    }
  });


  it("displays the runner board on first connect without touching import", async () => {
    // 正本はランナーのみ。端末ローカルの引き継ぎ(import)は行わない。
    seedRunnerBoard(
      [8, 7, 6, 5, 4, 3].map((index, position) => sessionCard(
        `session-${index}`,
        position % 2,
        Math.floor(position / 2)
      )),
      { ingestedUpdatedAtMs: new Date(session(8).updatedAt).getTime() }
    );
    const ensureRegisteredDirectorySessions = jest.fn().mockResolvedValue(undefined);
    mockConversation(
      Array.from({ length: 8 }, (_, index) => session(index + 1)),
      {
        sessionTitleOverridesById: { [JSON.stringify(["codex", "session-8"])]: "Pinned title" },
        sessionMarkerColorsById: { [JSON.stringify(["codex", "session-8"])]: "green" },
        ensureRegisteredDirectorySessions,
      }
    );

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(ensureRegisteredDirectorySessions).toHaveBeenCalledTimes(1);
    expect(mockImportSkiaBoard).not.toHaveBeenCalled();
    expect(result.current.directorySync.phase).toBe("idle");
    expect(result.current.sessions).toHaveLength(6);
    expect(result.current.sessions.map((item) => item.sessionId)).toEqual([
      "session-8",
      "session-7",
      "session-6",
      "session-5",
      "session-4",
      "session-3",
    ]);
    expect(result.current.sessions.map((item) => [item.col, item.row])).toEqual([
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [0, 2],
      [1, 2],
    ]);
    expect(result.current.sessions[0]).toMatchObject({
      panelId: "skia_mini_preview_session-8",
      title: "Pinned title",
      directory: "/workspace",
      source: "appserver",
      directoryName: "Workspace",
      lastMessageContent: "Last message 8",
      markerColor: "green",
      updatedAtLabel: expect.any(String),
    });
    // ランナー正本が読み取り専用キャッシュとして保存される。
    const cache = persistedFile.skiaBoardRunnerCache as { board: { cards: unknown[] } };
    expect(cache.board.cards).toHaveLength(6);
  });

  it("uses one bounded Unicode display title for hydration and the board card", async () => {
    const firstUserMessage = `  調査  ${"🙂".repeat(10_000)}  完了  `;
    const candidate = { ...session(1), firstUserMessage };
    const hydratePanelFromSessionHistory = jest.fn().mockResolvedValue("applied");
    mockUsePanelRuntimeController.mockReturnValue({
      clearPanelSnapshot: jest.fn(),
      hydratePanelFromSessionHistory,
    } as unknown as ReturnType<typeof usePanelRuntimeController>);
    seedRunnerBoard([sessionCard("session-1", 0, 0)]);
    mockConversation([candidate]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    const displayTitle = result.current.sessions[0].title;
    expect(Array.from(displayTitle)).toHaveLength(200);
    expect(displayTitle.endsWith("🙂…")).toBe(true);
    expect(hydratePanelFromSessionHistory).toHaveBeenCalledWith(expect.objectContaining({
      title: displayTitle,
    }));
    expect(candidate.firstUserMessage).toBe(firstUserMessage);
  });

  it("projects unread, activity, and cached subagent counts onto cards", async () => {
    const parent = { ...session(1), lastReadAt: "2026-05-01T00:00:00.000Z" };
    const childState = {
      loading: false,
      loaded: true,
      error: "",
      entries: [
        { ...session(2), sessionId: "child-running", parentSessionId: parent.sessionId, threadStatusType: "active" as const },
        { ...session(3), sessionId: "child-done", parentSessionId: parent.sessionId, threadStatusType: "idle" as const },
      ],
    };
    mockUsePanelRuntimeStore.mockReturnValue({
      getPreview: () => ({
        selectedSessionId: parent.sessionId,
        isResponding: true,
        runtimeStatus: "tool_running",
        runtimeStatusDetail: "tool start: web_search",
        runtimeActivityTrail: ["thinking", "reading", "web"],
        lastMessageContent: "searching", messageCount: 1,
      }),
      getKnownPanelIds: () => [],
    } as unknown as ReturnType<typeof usePanelRuntimeStore>);
    seedRunnerBoard([sessionCard(parent.sessionId, 0, 0)]);
    mockConversation([parent], {
      directorySessionsById: {
        workspace: {
          ...tree([parent]),
          childrenByParentId: { [parent.sessionId]: childState },
        },
      },
    });

    jest.mocked(useSessionChildCounts).mockReturnValue({ counts: new Map([[JSON.stringify(["codex", parent.sessionId]), {
      sessionRef: { backendId: "codex", nativeSessionId: parent.sessionId }, totalCount: 2, runningCount: 1,
    }]]), loading: false } as ReturnType<typeof useSessionChildCounts>);
    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(result.current.sessions[0]).toMatchObject({
      unread: true,
      activityTrail: [
        { kind: "thinking", active: false },
        { kind: "reading", active: false },
        { kind: "web", active: true },
      ],
      subagentLoading: false,
      subagentRunningCount: 1,
      subagentTotalCount: 2,
    });
  });

  it("prefers the shared post-message runtime thinking status over stale message activity", async () => {
    const parent = session(1);
    mockUsePanelRuntimeStore.mockReturnValue({
      getPreview: () => ({
        selectedSessionId: parent.sessionId,
        isResponding: true,
        runtimeStatus: "model_processing",
        runtimeStatusDetail: "agent message completed",
        runtimeActivityTrail: ["web", "thinking"],
        lastMessageContent: "intermediate answer", messageCount: 1,
      }),
      getKnownPanelIds: () => [],
    } as unknown as ReturnType<typeof usePanelRuntimeStore>);
    seedRunnerBoard([sessionCard(parent.sessionId, 0, 0)]);
    mockConversation([parent], {
      directorySessionsById: {
        workspace: {
          ...tree([parent]),
          childrenByParentId: {
            [parent.sessionId]: { loading: false, loaded: true, error: "", entries: [] },
          },
        },
      },
    });

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(result.current.sessions[0].activityTrail).toEqual([
      { kind: "web", active: false },
      { kind: "thinking", active: true },
    ]);
  });

  it("does not bind a prior panel assignment's running state to the current card", async () => {
    seedRunnerBoard([sessionCard("session-1", 0, 0)]);
    mockConversation([session(1)]);
    mockUsePanelRuntimeStore.mockReturnValue({
      getPreview: () => ({
        selectedSessionId: "prior-session", isResponding: true,
        runtimeActivityTrail: ["web"], lastMessageContent: "prior response", messageCount: 1,
      }), getKnownPanelIds: () => [],
    } as unknown as ReturnType<typeof usePanelRuntimeStore>);
    const { result } = await renderHook(useSkiaMiniChatSessions, { wrapper: BoardWrapper });
    await flush();
    expect(result.current.sessions[0]).toMatchObject({ isResponding: false, activityTrail: [], lastMessageContent: "" });
  });

  it("marks every retained activity as completed when the turn is idle", async () => {
    const parent = session(1);
    mockUsePanelRuntimeStore.mockReturnValue({
      getPreview: () => ({
        selectedSessionId: parent.sessionId,
        isResponding: false,
        runtimeActivityTrail: ["reading", "writing", "web", "thinking"],
        lastMessageContent: "", messageCount: 0,
      }),
      getKnownPanelIds: () => [],
    } as unknown as ReturnType<typeof usePanelRuntimeStore>);
    seedRunnerBoard([sessionCard(parent.sessionId, 0, 0)]);
    mockConversation([parent]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(result.current.sessions[0].activityTrail).toEqual([
      { kind: "reading", active: false },
      { kind: "writing", active: false },
      { kind: "web", active: false },
      { kind: "thinking", active: false },
    ]);
  });

  it("requests qualified counts without loading board child details", async () => {
    const loadSessionChildrenBatch = jest.fn().mockResolvedValue(undefined);
    seedRunnerBoard([
      sessionCard("session-2", 0, 0),
      sessionCard("session-1", 1, 0),
    ]);
    mockConversation([session(2), session(1)], { loadSessionChildrenBatch });

    await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(loadSessionChildrenBatch).not.toHaveBeenCalled();
    expect(useSessionChildCounts).toHaveBeenLastCalledWith(expect.anything(), expect.any(String), [
      { backendId: "codex", nativeSessionId: "session-2" }, { backendId: "codex", nativeSessionId: "session-1" },
    ]);
  });

  it("restores runner card positions instead of re-initializing", async () => {
    seedRunnerBoard([
      { kind: "session", sessionId: "session-2", col: 1.5, row: 2.25 },
      sessionCard("session-1", 0, 0),
    ]);
    mockConversation([session(2), session(1)]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(mockImportSkiaBoard).not.toHaveBeenCalled();
    expect(result.current.sessions.map((item) => [item.sessionId, item.col, item.row])).toEqual([
      ["session-2", 1.5, 2.25],
      ["session-1", 0, 0],
    ]);
  });

  it("derives a directory shortcut name from the runner board", async () => {
    // ボード正本は表示名を持たないため、表示名は都度導出される。
    seedRunnerBoard([{
      kind: "directory",
      directory: "/workspace/projects/bitty",
      col: 1.5,
      row: 2.25,
    }]);
    mockConversation([]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(result.current.items).toEqual([{
      kind: "directory",
      cardId: "directory:/workspace/projects/bitty",
      directory: "/workspace/projects/bitty",
      name: "bitty",
      col: 1.5,
      row: 2.25,
    }]);
  });

  it("adds, recognizes, and removes a directory through runner ops", async () => {
    mockConversation([]);
    const { result } = await renderHook(() => useSkiaBoard(), { wrapper: BoardWrapper });
    await flush();

    await act(async () => {
      result.current.addDirectory({ directory: "/workspace/projects/bitty", name: "Bitty" });
    });
    await flush();

    expect(result.current.hasDirectory("/workspace/projects/bitty")).toBe(true);
    // 未初期化ランナーへの最初の編集はimportとして初期化される。
    expect(runnerStore.initialized).toBe(true);
    expect(runnerStore.board?.cards).toEqual([{
      kind: "directory",
      directory: "/workspace/projects/bitty",
      col: 0,
      row: 0,
    }]);

    await act(async () => {
      result.current.removeDirectory("/workspace/projects/bitty");
    });
    await flush();

    expect(result.current.hasDirectory("/workspace/projects/bitty")).toBe(false);
    expect(runnerStore.board?.cards).toEqual([]);
  });

  it("loads the runner board even when local bootstrap reads fail", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockReadPersistedSettingsField.mockRejectedValue(new Error("read failed"));
    seedRunnerBoard([
      sessionCard("session-2", 0, 0),
      sessionCard("session-1", 1, 0),
    ]);
    mockConversation([session(2), session(1)]);

    const { result } = await renderHook(() => ({
      board: useSkiaBoard(),
      preview: useSkiaMiniChatSessions(),
    }), { wrapper: BoardWrapper });
    await flush();

    expect(result.current.board.loaded).toBe(true);
    expect(result.current.preview.sessions.map((item) => item.sessionId)).toEqual([
      "session-2",
      "session-1",
    ]);

    await act(async () => {
      result.current.board.removeSession("session-2");
    });
    await flush();
    expect(result.current.preview.sessions.map((item) => item.sessionId)).toEqual(["session-1"]);
    expect(runnerStore.board?.excludedSessionIds).toEqual(["session-2"]);
    warnSpy.mockRestore();
  });

  it("adds a session outside the drawer window with its explicit origin and displays it", async () => {
    seedRunnerBoard([]);
    mockConversation([]);
    const target = { sessionId: "session-99", backendId: "claude", directory: "/another-workspace" };
    mockFetchSkiaBoardSessionSummaries.mockResolvedValue([{
      ...session(99), directory: target.directory, cwd: target.directory, contextUsage: null,
    }]);
    const { result } = await renderHook(() => ({
      board: useSkiaBoard(), sessions: useSkiaMiniChatSessions().sessions,
    }), { wrapper: BoardWrapper });
    await flush();

    await act(async () => {
      result.current.board.addSession(target);
    });
    await flush();
    await flush();

    expect(mockPostSkiaBoardOps).toHaveBeenCalledWith(
      { runnerUrl: "http://runner", runnerToken: "runner-token" },
      { baseRevision: 1, ops: [{ type: "addCard", card: { kind: "session", ...target } }] },
    );
    expect(result.current.board.state?.cards).toEqual([expect.objectContaining({ kind: "session", ...target })]);
    expect(runnerStore.board?.cards).toEqual([expect.objectContaining({ kind: "session", ...target })]);
    expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledWith(
      { baseUrl: "http://runner", token: "runner-token" },
      { directory: target.directory, backendId: "claude", sessionIds: ["session-99"] },
      15_000,
    );
    expect(result.current.sessions).toEqual([expect.objectContaining({ ...target, title: "Title 99" })]);
  });

  it("resends queued ops after a network failure recovers", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    seedRunnerBoard([sessionCard("session-9", 0, 0)]);
    mockConversation([session(2), session(9)]);

    const { result } = await renderHook(() => useSkiaBoard(), { wrapper: BoardWrapper });
    await flush();

    mockPostSkiaBoardOps.mockRejectedValueOnce(new Error("network down"));
    await act(async () => {
      result.current.addSession({ sessionId: "session-2", backendId: "codex", directory: "/workspace" });
    });
    await flush();
    // 送信は失敗したが、楽観反映は維持され、ランナーは未変更。
    expect(result.current.hasSession("session-2")).toBe(true);
    expect(runnerStore.board?.cards.map((card) => (card.kind === "session" ? card.sessionId : ""))).toEqual(["session-9"]);

    // 次の操作で保留opごと再送される。
    await act(async () => {
      result.current.moveCard("session:session-9", 2, 2);
    });
    await flush();

    const cards = runnerStore.board?.cards || [];
    expect(cards.map((card) => (card.kind === "session" ? card.sessionId : ""))).toEqual([
      "session-9",
      "session-2",
    ]);
    expect(cards[0]).toMatchObject({ col: 2, row: 2 });
    // 手動追加カードには操作対象の出所情報が付く。
    expect(cards[1]).toMatchObject({ directory: "/workspace", backendId: "codex" });
    warnSpy.mockRestore();
  });

  it("keeps removed sessions excluded and applies the exclusion on the runner", async () => {
    seedRunnerBoard([
      sessionCard("session-2", 0, 0),
      sessionCard("session-1", 1, 0),
    ]);
    mockConversation([session(2), session(1)]);

    const { result } = await renderHook(() => ({ ...useSkiaMiniChatSessions(), board: useSkiaBoard() }), { wrapper: BoardWrapper });
    await flush();
    expect(result.current.sessions).toHaveLength(2);

    await act(async () => {
      result.current.board.removeSession("session-2");
    });
    await flush();

    expect(result.current.sessions.map((item) => item.sessionId)).toEqual(["session-1"]);
    expect(runnerStore.board?.excludedSessionIds).toEqual(["session-2"]);
    expect(runnerStore.board?.cards.map((card) => (card.kind === "session" ? card.sessionId : ""))).toEqual(["session-1"]);
  });

  it("applies moved and tidied card positions on the runner", async () => {
    seedRunnerBoard([
      sessionCard("session-2", 0, 0),
      sessionCard("session-1", 1, 0),
    ]);
    mockConversation([session(2), session(1)]);
    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    await act(async () => {
      result.current.moveBoardCard("session:session-2", 2.5, 3.5);
    });
    await flush();
    expect(runnerStore.board?.cards.find((card) => card.kind === "session" && card.sessionId === "session-2")).toMatchObject({
      col: 2.5,
      row: 3.5,
    });

    await act(async () => {
      result.current.tidyBoard();
    });
    await flush();
    expect(runnerStore.board?.cards.map((card) => [card.col, card.row])).toEqual([
      [0, 0],
      [1, 0],
    ]);
  });

  it("tidies visible cards without gaps and keeps hidden cards after them", async () => {
    seedRunnerBoard([
      { kind: "session", sessionId: "session-2", col: 3, row: 3 },
      { kind: "session", sessionId: "session-9", col: 4, row: 4 },
      { kind: "session", sessionId: "session-1", col: 5, row: 5 },
    ], { ingestedUpdatedAtMs: new Date(session(9).updatedAt).getTime() });
    mockConversation([session(2), session(1)]);
    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    await act(async () => {
      result.current.tidyBoard();
    });
    await flush();

    const cards = (runnerStore.board?.cards || []) as Array<{ sessionId?: string; col: number; row: number }>;
    expect(cards.map((card) => [card.sessionId, card.col, card.row])).toEqual([
      ["session-2", 0, 0],
      ["session-1", 1, 0],
      ["session-9", 0, 1],
    ]);
    expect(result.current.sessions.map((item) => [item.sessionId, item.col, item.row])).toEqual([
      ["session-2", 0, 0],
      ["session-1", 1, 0],
    ]);
  });

  it("persists card text scale as a device-local setting", async () => {
    seedRunnerBoard([sessionCard("session-1", 0, 0)]);
    mockConversation([session(1)]);
    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    await act(async () => {
      result.current.setBoardCardTextScale(1.1);
    });
    await flush();

    expect(result.current.cardTextScale).toBe(1.1);
    // 文字倍率はランナー共有ボードではなく端末ローカル設定として保存する。
    expect(persistedFile.skiaBoardCardTextScale).toBe(1.1);
    expect(runnerStore.board?.cardTextScale).toBe(1);
  });

  it("settles failed panel hydration separately from directory sync", async () => {
    const clearPanelSnapshot = jest.fn();
    mockUsePanelRuntimeController.mockReturnValue({
      clearPanelSnapshot,
      hydratePanelFromSessionHistory: jest.fn(async ({ sessionId }) => (
        sessionId === "session-1" ? "failed" : "applied"
      )),
    } as unknown as ReturnType<typeof usePanelRuntimeController>);
    seedRunnerBoard([
      sessionCard("session-2", 0, 0),
      sessionCard("session-1", 1, 0),
    ]);
    mockConversation([session(2), session(1)]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(result.current.hydratingPanelCount).toBe(0);
    expect(result.current.panelHydrationErrorCount).toBe(1);
    expect(clearPanelSnapshot).toHaveBeenCalledWith("skia_mini_preview_session-1");
    expect(result.current.directorySync.phase).toBe("idle");
  });

  it("skips hydration when the panel snapshot already holds the fresh session", async () => {
    const hydratePanelFromSessionHistory = jest.fn().mockResolvedValue("applied");
    mockUsePanelRuntimeController.mockReturnValue({
      clearPanelSnapshot: jest.fn(),
      hydratePanelFromSessionHistory,
    } as unknown as ReturnType<typeof usePanelRuntimeController>);
    mockUsePanelRuntimeStore.mockReturnValue({
      getPreview: (panelId: string) => (
        panelId === "skia_mini_preview_session-1"
          ? {
            selectedSessionId: "session-1",
            selectedSessionUpdatedAt: session(1).updatedAt,
            isResponding: false,
            isHydrating: false,
            lastMessageContent: "kept", messageCount: 1,
          }
          : { selectedSessionId: "", lastMessageContent: "", messageCount: 0 }
      ),
      getKnownPanelIds: () => [],
    } as unknown as ReturnType<typeof usePanelRuntimeStore>);
    seedRunnerBoard([sessionCard("session-1", 0, 0)]);
    mockConversation([session(1)]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(hydratePanelFromSessionHistory).not.toHaveBeenCalled();
    expect(result.current.hydratingPanelCount).toBe(0);
    expect(result.current.sessions[0].lastMessageContent).toBe("kept");
  });

  it("skips hydration while the assigned session is live-responding", async () => {
    const hydratePanelFromSessionHistory = jest.fn().mockResolvedValue("applied");
    mockUsePanelRuntimeController.mockReturnValue({
      clearPanelSnapshot: jest.fn(),
      hydratePanelFromSessionHistory,
    } as unknown as ReturnType<typeof usePanelRuntimeController>);
    mockUsePanelRuntimeStore.mockReturnValue({
      getPreview: (panelId: string) => (
        panelId === "skia_mini_preview_session-2"
          ? {
            selectedSessionId: "session-2",
            selectedSessionUpdatedAt: session(1).updatedAt,
            isResponding: true,
            isHydrating: false,
            lastMessageContent: "live", messageCount: 1,
          }
          : { selectedSessionId: "", lastMessageContent: "", messageCount: 0 }
      ),
      getKnownPanelIds: () => [],
    } as unknown as ReturnType<typeof usePanelRuntimeStore>);
    seedRunnerBoard([sessionCard("session-2", 0, 0)]);
    mockConversation([session(2)]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(hydratePanelFromSessionHistory).not.toHaveBeenCalled();
    expect(result.current.hydratingPanelCount).toBe(0);
  });

  it("shows out-of-window session cards via direct summaries", async () => {
    // ドロワーの取得ウィンドウ(candidates)に無いカードでも、カードの出所情報から
    // サマリを直接取得して表示する(5件ページング依存の解消)。
    seedRunnerBoard([
      sessionCard("session-1", 0, 0),
      { kind: "session", sessionId: "session-99", directory: "/workspace", backendId: "codex", col: 1, row: 0 },
    ]);
    mockFetchSkiaBoardSessionSummaries.mockResolvedValue([{
      sessionId: "session-99",
      directory: "/workspace",
      cwd: "/workspace",
      updatedAt: "2026-06-20T00:00:00.000Z",
      lastReadAt: "",
      source: "cli",
      firstUserMessage: "ウィンドウ外セッション",
      parentSessionId: "",
      contextUsage: { usedPct: 42.4 },
      modelRef: "codex-model",
      reasoningEffort: "medium",
    }]);
    mockConversation([session(1)]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();
    // サマリ取得→反映は次のeffectサイクルになるためもう一周流す。
    await flush();

    expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledWith(
      { baseUrl: "http://runner", token: "runner-token" },
      { directory: "/workspace", backendId: "codex", sessionIds: ["session-99"] },
      15_000,
    );
    const summarySession = result.current.sessions.find((item) => item.sessionId === "session-99");
    expect(summarySession).toMatchObject({
      title: "ウィンドウ外セッション",
      directory: "/workspace",
      directoryName: "Workspace",
      backendId: "codex",
      unread: true,
      col: 1,
      row: 0,
    });
    // ウィンドウ内のセッションも従来どおり表示される。
    expect(result.current.sessions.map((item) => item.sessionId).sort()).toEqual([
      "session-1",
      "session-99",
    ]);
  });

  it("requests summaries from the card backend", async () => {
    seedRunnerBoard([
      { kind: "session", sessionId: "session-77", directory: "/workspace", backendId: "claude", col: 0, row: 0 },
    ]);
    mockFetchSkiaBoardSessionSummaries.mockResolvedValue([{
      sessionId: "session-77",
      directory: "/workspace",
      cwd: "/workspace",
      updatedAt: "2026-06-20T00:00:00.000Z",
      lastReadAt: "2026-06-21T00:00:00.000Z",
      source: "cli",
      firstUserMessage: "別バックエンドのセッション",
      parentSessionId: "",
      contextUsage: null,
      modelRef: "",
      reasoningEffort: "",
    }]);
    mockConversation([]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();
    await flush();

    expect(mockFetchSkiaBoardSessionSummaries.mock.calls[0][1].backendId).toBe("claude");
    expect(result.current.sessions[0]).toMatchObject({
      sessionId: "session-77",
      backendId: "claude",
      unread: false,
    });
  });

  it("does not fetch summaries when every board card is inside the window", async () => {
    seedRunnerBoard([sessionCard("session-1", 0, 0)]);
    mockConversation([session(1)]);

    await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(mockFetchSkiaBoardSessionSummaries).not.toHaveBeenCalled();
  });

  it("keeps cards without origin info hidden outside the window", async () => {
    // 出所情報(directory)の無い旧カードは、従来どおり位置だけ保持して非表示。
    seedRunnerBoard([
      sessionCard("session-1", 0, 0),
      sessionCard("session-99", 1, 0),
    ]);
    mockConversation([session(1)]);

    const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
    await flush();

    expect(mockFetchSkiaBoardSessionSummaries).not.toHaveBeenCalled();
    expect(result.current.sessions.map((item) => item.sessionId)).toEqual(["session-1"]);
  });

  it("retries loading the runner board after a transient fetch failure", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    seedRunnerBoard([sessionCard("session-1", 0, 0)]);
    const workingFetch = mockFetchSkiaBoard.getMockImplementation()!;
    mockFetchSkiaBoard.mockRejectedValue(new Error("network down"));
    mockConversation([session(1)]);

    const { result } = await renderHook(() => useSkiaBoard(), { wrapper: BoardWrapper });
    await flush();

    // 取得が失敗する間はボード未ロード(キャッシュも無い)。
    expect(result.current.loaded).toBe(false);

    // ネットワーク復旧後のトリガ(WS通知)で再取得される(恒久スキップしない)。
    mockFetchSkiaBoard.mockImplementation(workingFetch);
    await act(async () => {
      mockWsEmitter.handlers.forEach((handler) => handler({ payload: { revision: 99 } }));
    });
    await flush();

    expect(result.current.loaded).toBe(true);
    expect(result.current.state?.cards).toHaveLength(1);
    warnSpy.mockRestore();
  });

  it("ignores a stale refresh snapshot that would roll back a confirmed edit", async () => {
    seedRunnerBoard([sessionCard("session-1", 0, 0)]);
    mockConversation([session(1)]);
    const { result } = await renderHook(() => useSkiaBoard(), { wrapper: BoardWrapper });
    await flush();

    // 遅いGETが古いスナップショットを返す状況を作る。
    const stale = deferred<ReturnType<typeof runnerSnapshot>>();
    const staleSnapshot = runnerSnapshot();
    mockFetchSkiaBoard.mockImplementationOnce(() => stale.promise as never);
    await act(async () => {
      mockWsEmitter.handlers.forEach((handler) => handler({ payload: { revision: 2 } }));
    });

    // GET保留中に編集が確定してrevisionが進む。
    await act(async () => {
      result.current.moveCard("session:session-1", 3, 3);
    });
    await flush();
    expect(runnerStore.revision).toBe(2);

    // 遅れて届いた古いスナップショットは表示もrevisionも巻き戻さない。
    await act(async () => {
      stale.resolve(staleSnapshot);
    });
    await flush();
    expect(result.current.state?.cards[0]).toMatchObject({ col: 3, row: 3 });

    // 次のopが古いbaseRevisionでconflictにならない。
    await act(async () => {
      result.current.moveCard("session:session-1", 4, 4);
    });
    await flush();
    expect(runnerStore.revision).toBe(3);
    expect(runnerStore.board?.cards[0]).toMatchObject({ col: 4, row: 4 });
  });

  it("ignores a failed hydration from an obsolete candidate generation", async () => {
    const oldHydration = deferred<"failed">();
    mockUsePanelRuntimeController.mockReturnValue({
      clearPanelSnapshot: jest.fn(),
      hydratePanelFromSessionHistory: jest.fn(({ sessionId }) => (
        sessionId === "session-1" ? oldHydration.promise : Promise.resolve("applied")
      )),
    } as unknown as ReturnType<typeof usePanelRuntimeController>);

    seedRunnerBoard([
      sessionCard("session-1", 0, 0),
      sessionCard("session-2", 1, 0),
    ]);
    mockConversation([session(1)]);
    const { result, rerender } = await renderHook(
      (_candidate: LlmSessionHistoryEntry) => useSkiaMiniChatSessions(),
      { initialProps: session(1), wrapper: BoardWrapper }
    );
    await flush();

    mockConversation([session(2)]);
    await rerender(session(2));
    await act(async () => {
      await Promise.resolve();
      oldHydration.resolve("failed");
      await Promise.resolve();
    });

    expect(result.current.hydratingPanelCount).toBe(0);
    expect(result.current.panelHydrationErrorCount).toBe(0);
    expect(result.current.sessions.map((item) => item.sessionId)).toContain("session-2");
  });
});

const archivedSummary = {
  sessionId: "archived", directory: "/workspace", cwd: "/workspace", updatedAt: "2026-06-20",
  lastReadAt: "", source: "cli", firstUserMessage: "Archived title", parentSessionId: "",
  contextUsage: null, modelRef: "", reasoningEffort: "",
};
const archivedCard: SkiaBoardCard = {
  kind: "session", sessionId: "archived", backendId: "codex", directory: "/workspace", col: 1, row: 2,
};

test("keeps an in-flight summary valid when a directory sync cycle completes", async () => {
  const pending = deferred<typeof archivedSummary[]>();
  seedRunnerBoard([archivedCard]);
  mockConversation([]);
  mockFetchSkiaBoardSessionSummaries.mockReturnValue(pending.promise);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  mockConversation([], { directorySessionSync: { ...IDLE_DIRECTORY_SESSION_SYNC, cycleId: 2 } });
  await rerender(undefined as never);
  await act(async () => pending.resolve([archivedSummary]));
  await flush();
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(1);
  expect(result.current.sessions.map((item) => item.sessionId)).toEqual(["archived"]);
});

test("keeps same-Runner data on failure and removes a successfully confirmed missing summary", async () => {
  seedRunnerBoard([archivedCard]);
  mockConversation([]);
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([archivedSummary]);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  expect(result.current.sessions).toHaveLength(1);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    mockFetchSkiaBoardSessionSummaries.mockRejectedValueOnce(new Error("offline"));
    mockConversation([], { directorySessionSync: { ...IDLE_DIRECTORY_SESSION_SYNC, cycleId: 2 } });
    await rerender(undefined as never);
    await flush();
    expect(result.current.sessions).toHaveLength(1);
    mockFetchSkiaBoardSessionSummaries.mockResolvedValueOnce([]);
    mockConversation([], { directorySessionSync: { ...IDLE_DIRECTORY_SESSION_SYNC, cycleId: 3 } });
    await rerender(undefined as never);
    await flush();
    expect(result.current.sessions).toHaveLength(0);
  } finally { warn.mockRestore(); }
});

test("does not retain another Runner's summaries when its replacement fails", async () => {
  seedRunnerBoard([archivedCard]);
  mockConversation([]);
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([archivedSummary]);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  expect(result.current.sessions).toHaveLength(1);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    mockRunnerAuth = { ...mockRunnerAuth, runnerToken: "other-runner" };
    mockFetchSkiaBoardSessionSummaries.mockRejectedValue(new Error("offline"));
    await rerender(undefined as never);
    await flush();
    expect(result.current.sessions).toHaveLength(0);
  } finally { warn.mockRestore(); }
});

test("resolves colliding native IDs using each card's backend", async () => {
  seedRunnerBoard([{ ...archivedCard, backendId: "claude" }]);
  mockConversation([{ ...session(1), sessionId: "archived" }]);
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([archivedSummary]);
  const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  expect(mockFetchSkiaBoardSessionSummaries.mock.calls[0][1].backendId).toBe("claude");
  expect(result.current.sessions[0].backendId).toBe("claude");
  expect(result.current.sessions[0].title).toBe("Archived title");
});

test("waits for a registered first page before resolving missing board cards", async () => {
  seedRunnerBoard([1, 2].map((n) => ({ kind: "session" as const, sessionId: `session-${n}`, backendId: "codex", directory: "/workspace", col: n, row: 0 })));
  mockConversation([], { directorySessionsById: { workspace: { ...tree([]), loaded: false, loading: true } },
    directorySessionSync: { ...IDLE_DIRECTORY_SESSION_SYNC, cycleId: 1, phase: "loading" } });
  mockFetchSkiaBoardSessionSummaries.mockImplementation(async (_auth, options) => options.sessionIds.map((sessionId) => ({ ...archivedSummary, sessionId, updatedAt: "2026-06-01", firstUserMessage: "fixture" })));
  const hydrate = jest.fn(async () => "applied" as const);
  mockUsePanelRuntimeController.mockReturnValue({ clearPanelSnapshot: jest.fn(), hydratePanelFromSessionHistory: hydrate } as never);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  expect(mockFetchSkiaBoardSessionSummaries).not.toHaveBeenCalled();
  expect(hydrate).not.toHaveBeenCalled();
  mockConversation([{ ...session(1), updatedAt: "2026-06-30T00:00:00Z" }], {
    directorySessionSync: { ...IDLE_DIRECTORY_SESSION_SYNC, cycleId: 1, phase: "complete" },
  });
  await rerender(undefined as never); await flush();
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(1);
  expect(mockFetchSkiaBoardSessionSummaries.mock.calls[0][1].sessionIds).toEqual(["session-2"]);
  expect(hydrate).toHaveBeenCalledTimes(2);
  expect(hydrate).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "session-1", updatedAt: "2026-06-30T00:00:00Z" }));
  console.info("pending_origin_after_fixture", JSON.stringify({ summaryRequests: mockFetchSkiaBoardSessionSummaries.mock.calls.length,
    requestedSummaryRows: mockFetchSkiaBoardSessionSummaries.mock.calls.reduce((n, call) => n + call[1].sessionIds.length, 0), hydrations: hydrate.mock.calls.length }));
});

test.each(["missing", "unstarted", "loading", "refreshing"])("defers a registered missing-card summary while its first page is %s", async (state) => {
  seedRunnerBoard([archivedCard]);
  const waiting = state === "missing" ? {} : { workspace: { ...tree([]), loaded: state === "refreshing",
    loading: state === "loading", refreshing: state === "refreshing" } };
  mockConversation([], { directorySessionsById: waiting });
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([archivedSummary]);
  await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper }); await flush();
  expect(mockFetchSkiaBoardSessionSummaries).not.toHaveBeenCalled();
});

test("resolves a nonregistered card origin while another origin's first page is pending", async () => {
  seedRunnerBoard([{ ...archivedCard, directory: "/outside" }]);
  mockConversation([], { directorySessionsById: {} });
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([{ ...archivedSummary, directory: "/outside", cwd: "/outside" }]);
  const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper }); await flush();
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(1);
  expect(mockFetchSkiaBoardSessionSummaries.mock.calls[0][1].directory).toBe("/outside");
  expect(result.current.sessions).toHaveLength(1);
});

test.each([false, true])("uses summary fallback after an origin terminates with an error (partial=%s)", async (partial) => {
  seedRunnerBoard([archivedCard]);
  mockConversation([], { directorySessionsById: { workspace: { ...tree([]), loaded: partial, error: "backend unavailable" } },
    directorySessionSync: { ...IDLE_DIRECTORY_SESSION_SYNC, phase: partial ? "partial_error" : "error" } });
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([archivedSummary]);
  const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper }); await flush();
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(1);
  expect(result.current.sessions).toHaveLength(1);
});

test("retains a pending origin while another origin refreshes and ignores read-only tree updates", async () => {
  const registeredDirectories = [workspaceDirectory];
  seedRunnerBoard([archivedCard, { ...archivedCard, sessionId: "outside", directory: "/outside", col: 2 }]);
  mockConversation([], { registeredDirectories });
  mockFetchSkiaBoardSessionSummaries.mockImplementation(async (_auth, options) => [{ ...archivedSummary,
    sessionId: options.sessionIds[0], directory: options.directory, cwd: options.directory }]);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper }); await flush();
  expect(result.current.sessions).toHaveLength(2);
  const waiting = { ...tree([]), refreshing: true };
  mockConversation([], { registeredDirectories, directorySessionsById: { workspace: waiting } });
  await rerender(undefined as never); await flush();
  expect(result.current.sessions).toHaveLength(2);
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(3);
  expect(mockFetchSkiaBoardSessionSummaries.mock.calls[2][1].directory).toBe("/outside");
  mockConversation([], { registeredDirectories, directorySessionsById: { workspace: { ...waiting, fetchedAtMs: 42 } } });
  await rerender(undefined as never); await flush();
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(3);
});

test("clears another Runner's retained summary even when this origin is pending", async () => {
  seedRunnerBoard([archivedCard]); mockConversation([]);
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([archivedSummary]);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper }); await flush();
  expect(result.current.sessions).toHaveLength(1);
  mockRunnerAuth = { ...mockRunnerAuth, runnerToken: "replacement-token" };
  mockConversation([], { directorySessionsById: {} });
  await rerender(undefined as never); await flush();
  expect(result.current.sessions).toHaveLength(0);
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(1);
});

test("does not apply a summary issued before its origin returned to pending", async () => {
  const pending = deferred<typeof archivedSummary[]>();
  const hydrate = jest.fn(async () => "applied" as const);
  mockUsePanelRuntimeController.mockReturnValue({ clearPanelSnapshot: jest.fn(), hydratePanelFromSessionHistory: hydrate } as never);
  seedRunnerBoard([archivedCard]); mockConversation([]);
  mockFetchSkiaBoardSessionSummaries.mockReturnValue(pending.promise);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper }); await flush();
  mockConversation([], { directorySessionsById: {} });
  await rerender(undefined as never); await flush();
  await act(async () => pending.resolve([archivedSummary])); await flush();
  expect(result.current.sessions).toHaveLength(0);
  mockConversation([{ ...session(1), sessionId: "archived", modelRef: "fresh-list-model" }]);
  await rerender(undefined as never); await flush();
  expect(hydrate).toHaveBeenCalledWith(expect.objectContaining({ modelRef: "fresh-list-model" }));
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(1);
});


test.each(["pending", "token"])("stops the remaining old-origin requests after a %s change", async (change) => {
  seedRunnerBoard([archivedCard, { ...archivedCard, sessionId: "outside", directory: "/zzz-outside", col: 2 }]);
  mockConversation([]);
  const old = deferred<typeof archivedSummary[]>();
  mockFetchSkiaBoardSessionSummaries.mockImplementation(async (_auth, options) => [{ ...archivedSummary,
    sessionId: options.sessionIds[0], directory: options.directory, cwd: options.directory }]);
  mockFetchSkiaBoardSessionSummaries.mockReturnValueOnce(old.promise);
  const { rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper }); await flush();
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(1);
  if (change === "pending") mockConversation([], { directorySessionsById: {} });
  else mockRunnerAuth = { ...mockRunnerAuth, runnerToken: "replacement-token" };
  await rerender(undefined as never); await flush();
  const issued = mockFetchSkiaBoardSessionSummaries.mock.calls.length;
  expect(issued).toBe(change === "pending" ? 2 : 3);
  await act(async () => old.resolve([archivedSummary])); await flush();
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(issued);
});

test("keeps a single origin's cached card while every missing origin is pending", async () => {
  seedRunnerBoard([archivedCard]); mockConversation([]);
  mockFetchSkiaBoardSessionSummaries.mockResolvedValue([archivedSummary]);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper }); await flush();
  expect(result.current.sessions).toHaveLength(1);
  mockConversation([], { directorySessionsById: { workspace: { ...tree([]), refreshing: true } },
    directorySessionSync: { ...IDLE_DIRECTORY_SESSION_SYNC, cycleId: 2, phase: "refreshing" } });
  await rerender(undefined as never); await flush();
  expect(result.current.sessions).toHaveLength(1);
  expect(result.current.sessions[0].title).toBe("Archived title");
  expect(mockFetchSkiaBoardSessionSummaries).toHaveBeenCalledTimes(1);
});

const previousPreview = {
  sessionId: "archived", backendId: "codex", directory: "/workspace", directoryName: "Workspace",
  title: "Saved title", updatedAt: "2026-06-01", unread: true, lastMessageContent: "Saved message",
};

test("restores previews without hydrating stale cards, then applies the latest list and history", async () => {
  const hydrate = jest.fn().mockResolvedValue("applied");
  const read = jest.fn().mockResolvedValue([previousPreview]);
  mockUsePanelRuntimeController.mockReturnValue({ clearPanelSnapshot: jest.fn(), hydratePanelFromSessionHistory: hydrate,
    sessionPreviews: { read, update: jest.fn() } } as never);
  let lastMessageContent = "";
  mockUsePanelRuntimeStore.mockReturnValue({ getPreview: () => ({
    selectedSessionId: "archived", lastMessageContent, isHydrating: !lastMessageContent,
  }) } as never);
  seedRunnerBoard([archivedCard]);
  mockConversation([], { directorySessionsById: {} });
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  expect(result.current.sessions).toMatchObject([{ title: "Saved title", unread: true, lastMessageContent: "Saved message" }]);
  expect(hydrate).not.toHaveBeenCalled();
  mockConversation([{ ...session(1), sessionId: "archived", lastReadAt: session(1).updatedAt }]);
  await rerender(undefined as never); await flush();
  expect(hydrate).toHaveBeenCalledTimes(1);
  expect(result.current.sessions).toMatchObject([{ title: "Title 1", unread: false, lastMessageContent: "Saved message" }]);
  lastMessageContent = "Fresh message";
  mockUsePanelRuntimeStore.mockReturnValue({ getPreview: () => ({
    selectedSessionId: "archived", lastMessageContent, isHydrating: false,
  }) } as never);
  await rerender(undefined as never);
  expect(result.current.sessions).toMatchObject([{ title: "Title 1", unread: false, lastMessageContent }]);
  expect(read).toHaveBeenCalledTimes(1);
});

test.each(["backend", "path", "owner", "absent"])("does not resurrect an old preview after a %s change", async (change) => {
  const read = deferred<typeof previousPreview[]>();
  const controller = { clearPanelSnapshot: jest.fn(), hydratePanelFromSessionHistory: jest.fn(), sessionPreviews: { read: () => read.promise, update: jest.fn() } };
  mockUsePanelRuntimeController.mockReturnValue(controller as never);
  seedRunnerBoard([archivedCard]);
  mockConversation([], change === "absent" ? {} : { directorySessionsById: {} });
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  if (change === "owner") {
    mockUsePanelRuntimeController.mockReturnValue({ ...controller, sessionPreviews: undefined } as never);
    await rerender(undefined as never);
  }
  await act(async () => read.resolve([{
    ...previousPreview, backendId: change === "backend" ? "claude" : "codex",
    directory: change === "path" ? "/other" : "/workspace",
  }]));
  await flush();
  expect(result.current.sessions).toEqual([]);
  expect(controller.hydratePanelFromSessionHistory).not.toHaveBeenCalled();
});

test("limits background history concurrency and finishes queued cards when the list changes", async () => {
  const entries = Array.from({ length: 8 }, (_, index) => session(index + 1));
  const first = deferred<"applied">();
  const hydrate = jest.fn(() => first.promise);
  mockUsePanelRuntimeController.mockReturnValue({ clearPanelSnapshot: jest.fn(), hydratePanelFromSessionHistory: hydrate } as never);
  seedRunnerBoard(entries.map(({ sessionId }, index) => sessionCard(sessionId, index, 0)));
  mockConversation(entries);
  const { result, rerender } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  expect(hydrate).toHaveBeenCalledTimes(5);
  mockConversation(entries.slice(0, 7));
  await rerender(undefined as never);
  expect(hydrate).toHaveBeenCalledTimes(5);
  mockUsePanelRuntimeStore.mockReturnValue({ getPreview: (panelId: string) => ({
    selectedSessionId: "session-6", isResponding: panelId.endsWith("session-6"),
  }) } as never);
  await rerender(undefined as never);
  await act(async () => first.resolve("applied")); await flush();
  expect(hydrate).toHaveBeenCalledTimes(6);
  expect(hydrate).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: "session-7" }));
  expect(result.current.hydratingPanelCount).toBe(0);
});


test("keeps a newer list and verified history when an old index resolves late", async () => {
  const delayed = deferred<typeof previousPreview[]>();
  const update = jest.fn();
  mockUsePanelRuntimeController.mockReturnValue({
    clearPanelSnapshot: jest.fn(), hydratePanelFromSessionHistory: jest.fn().mockResolvedValue("applied"),
    sessionPreviews: { read: () => delayed.promise, update },
  } as never);
  seedRunnerBoard([archivedCard]);
  mockConversation([{ ...session(1), sessionId: "archived", lastReadAt: session(1).updatedAt }]);
  const { result } = await renderHook(() => useSkiaMiniChatSessions(), { wrapper: BoardWrapper });
  await flush();
  const before = result.current.sessions[0];
  expect(before).toMatchObject({ unread: false, title: "Title 1", lastMessageContent: "Last message archived" });
  await act(async () => delayed.resolve([previousPreview]));
  expect(result.current.sessions[0]).toBe(before);
  expect(update).toHaveBeenCalledWith([expect.objectContaining({ unread: false, title: "Title 1" })], new Set());
});
