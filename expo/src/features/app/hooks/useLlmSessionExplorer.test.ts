import { renderHook } from "@testing-library/react-native";
import { listCodexAppServerThreads, listCodexAppServerThreadsBatch, readCodexAppServerThread } from "../../codex/codexAppServerClient";
import { readAgentHistory } from "../../agent/client";
import { buildLlmSessionHistoryEntry, useLlmSessionExplorer } from "./useLlmSessionExplorer";

jest.mock("../../codex/codexAppServerClient", () => ({
  listCodexAppServerThreads: jest.fn(),
  listCodexAppServerThreadsBatch: jest.fn(),
  readCodexAppServerThread: jest.fn(),
}));
jest.mock("../../agent/client", () => ({
  ALL_BACKENDS_SCOPE: "all",
  readAgentHistory: jest.fn(),
}));

const mockListingManager = {} as NonNullable<Parameters<typeof useLlmSessionExplorer>[0]["runnerWebSocketManager"]>;
const mockListCodexAppServerThreads = jest.mocked(listCodexAppServerThreads);
const mockReadCodexAppServerThread = jest.mocked(readCodexAppServerThread);
const mockReadAgentHistory = jest.mocked(readAgentHistory);

function renderExplorerHook(overrides: {
  codexWsUrl?: string;
  onSessionDiagLog?: (event: string, payload?: Record<string, unknown>) => void;
  runnerToken?: string;
  getRunnerHttpAuth?: () => Promise<{ baseUrl: string; token: string }>;
  runnerWebSocketManager?: never;
} = {}) {
  return renderHook(() => useLlmSessionExplorer({
    codexWsUrl: overrides.codexWsUrl ?? "ws://127.0.0.1:8788/runner-ws",
    runnerToken: overrides.runnerToken ?? "runner-token",
    auxServerBaseUrl: () => "http://runner.test",
    getRunnerHttpAuth: overrides.getRunnerHttpAuth
      ?? (async () => ({ baseUrl: "http://runner.test", token: "runner-token" })),
    normalizedLlmDirectoryForRequest: () => "/workspace",
    defaultLlmDirectory: "/workspace",
    nearUnlimitedTimeoutMs: 60_000,
    rawFallbackBackendId: "codex",
    runnerWebSocketManager: overrides.runnerWebSocketManager ?? mockListingManager,
    onSessionDiagLog: overrides.onSessionDiagLog,
  }));
}

test("marks a session with credentials resolved after render", async () => {
  const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      sessionId: "thread-1",
      directory: "/workspace",
      source: "all",
      lastReadAt: "2026-07-29T02:00:00.000Z",
      updated: true,
      acpUpdated: false,
      cliUpdated: true,
    }),
  } as unknown as Response);
  const { result } = await renderExplorerHook({
    runnerToken: "",
    getRunnerHttpAuth: async () => ({
      baseUrl: "http://live-runner.test",
      token: "live-token",
    }),
  });

  await result.current.markRunnerSessionRead("thread-1", {
    backendId: "claude",
    directory: "/workspace",
  });

  expect(fetchMock).toHaveBeenCalledWith(
    "http://live-runner.test/sessions/read",
    expect.objectContaining({
      headers: expect.objectContaining({
        authorization: "Bearer live-token",
      }),
    })
  );
  const request = fetchMock.mock.calls[0][1];
  expect(JSON.parse(String(request?.body))).toMatchObject({
    backendId: "claude",
    sessionId: "thread-1",
  });
  fetchMock.mockRestore();
});

test("marks a canonical directory with one scoped request", async () => {
  const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      scope: "directory",
      status: "full",
      directory: "/canonical/workspace",
      source: "all",
      lastReadAt: "2026-08-10T02:00:00.000Z",
      selectedCount: 205,
      foundCount: 205,
      updatedCount: 201,
      stores: {
        acp: { status: "success", selectedCount: 5, foundCount: 5, updatedCount: 4 },
        cli: { status: "success", selectedCount: 205, foundCount: 205, updatedCount: 201 },
      },
    }),
  } as unknown as Response);
  const { result } = await renderExplorerHook();

  const response = await result.current.markRunnerDirectoryRead("/workspace");
  expect(response).toMatchObject({ status: "full", directory: "/canonical/workspace", selectedCount: 205 });
  const request = fetchMock.mock.calls[0]?.[1];
  expect(JSON.parse(String(request?.body))).toEqual({
    scope: "directory",
    directory: "/workspace",
    source: "all",
  });
  fetchMock.mockRestore();
});

test("fetchLatestSessionForDirectory returns the entry identity, not just the id", async () => {
  mockListCodexAppServerThreads.mockResolvedValue({
    data: [{
      backendId: "claude",
      threadId: "claude-session-1",
      parentThreadId: "",
      agentRole: "",
      agentDisplayName: "",
      preview: "hello",
      modelProvider: "claude",
      modelRef: "sonnet",
      sourceKind: "appServer",
      cwd: "/workspace",
      createdAt: "",
      updatedAt: "2026-08-22T00:00:00.000Z",
      contextUsedPct: null,
    }],
    nextCursor: "",
    backwardsCursor: "",
  } as never);
  const { result } = await renderExplorerHook();

  const latest = await result.current.fetchLatestSessionForDirectory("/workspace");

  expect(latest).toEqual({ sessionId: "claude-session-1", backendId: "claude" });
  expect(mockListCodexAppServerThreads).toHaveBeenCalledWith(expect.objectContaining({
    backendId: "all",
    cwd: "/workspace",
    limit: 1,
  }));
  mockListCodexAppServerThreads.mockReset();
});

describe("fetchRunnerSessionMessages", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockReadCodexAppServerThread.mockReset();
    mockReadAgentHistory.mockReset();
  });

  it("reads a saved Codex entry with its own backend even while Claude is globally selected", async () => {
    mockReadAgentHistory.mockResolvedValue({
      sessionRef: { backendId: "codex", nativeSessionId: "thread-1" },
      canonicalCwd: "/native/workspace",
      items: [{ id: "item-1", role: "assistant", content: [{ type: "text", text: "saved" }], outputTokens: 8,
        questions: [{ title: "Which?", options: ["A", "B"] }] }],
      serviceTier: "fast",
    });
    const { result } = await renderExplorerHook({
      runnerWebSocketManager: {} as never,
    });

    const restored = await result.current.fetchRunnerSessionMessages("thread-1", "/workspace", {
      backendId: "codex",
    });

    expect(mockReadAgentHistory).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      backendId: "codex",
      nativeSessionId: "thread-1",
    }));
    expect(restored.messages[0].questions).toEqual([{ title: "Which?", options: ["A", "B"] }]);
    expect(restored).toMatchObject({
      backendId: "codex",
      cwd: "/native/workspace",
      modelRef: "",
      messages: [{ outputTokens: 8 }],
      serviceTier: "fast",
    });
  });

  it.each([
    { backendId: "codex", nativeSessionId: "other" },
    { backendId: "claude", nativeSessionId: "thread-1" },
  ])("rejects an Agent history page for another session reference %j", async (sessionRef) => {
    mockReadAgentHistory.mockResolvedValue({ sessionRef, items: [] });
    const { result } = await renderExplorerHook();
    await expect(result.current.fetchRunnerSessionMessages("thread-1", "/workspace", {
      backendId: "codex", sinceCursor: "previous",
    })).rejects.toMatchObject({ code: "restored_session_mismatch" });
  });

  it("keeps inheritance and command state from Codex history", async () => {
    mockReadAgentHistory.mockResolvedValue({
      sessionRef: { backendId: "codex", nativeSessionId: "thread-1" },
      items: [
        { id: "parent", role: "assistant", inheritedFromParent: true,
          content: [{ type: "tool", inputSummary: "ls", status: "failed", exitCode: 2 }] },
        { id: "child", role: "assistant", content: [{ type: "tool", inputSummary: "pwd", status: "running" }] },
      ],
    });
    const { result } = await renderExplorerHook();
    const history = await result.current.fetchRunnerSessionMessages("thread-1", "/workspace");
    expect(history.messages).toMatchObject([
      { itemId: "parent", inheritedFromParent: true, commandExecution: { command: "ls", status: "failed", exitCode: 2 } },
      { itemId: "child", commandExecution: { command: "pwd", status: "running" } },
    ]);
  });

  it("restores provider-neutral active-run state instead of forcing the session idle", async () => {
    mockReadAgentHistory.mockResolvedValue({
      sessionRef: { backendId: "claude", nativeSessionId: "thread-1" },
      canonicalCwd: "/native/workspace",
      items: [{ id: "item-1", role: "assistant", content: [{ type: "text", text: "partial" }] }],
      activeRun: {
        runId: "run-1",
        state: "running",
        startedAt: "2026-08-23T00:00:00.000Z",
        updatedAt: "2026-08-23T00:00:01.000Z",
        waitingForAction: false,
      },
    });
    const { result } = await renderExplorerHook({ runnerWebSocketManager: {} as never });

    const restored = await result.current.fetchRunnerSessionMessages("thread-1", "/workspace", {
      backendId: "claude",
    });

    expect(restored).toMatchObject({
      backendId: "claude",
      sourceKind: "agent",
      threadStatusType: "active",
      hasRunningTurn: true,
      runningTurn: {
        status: "running",
        startedAt: "2026-08-23T00:00:00.000Z",
        updatedAt: "2026-08-23T00:00:01.000Z",
      },
    });
  });

  it("maps neutral history itemType to the collapsed internal-context kind", async () => {
    mockReadAgentHistory.mockResolvedValue({
      sessionRef: { backendId: "claude", nativeSessionId: "thread-1" },
      canonicalCwd: "/native/workspace",
      items: [
        { id: "ctx-1", role: "user", itemType: "internal_context", content: [{ type: "text", text: "<recommended_plugins>list</recommended_plugins>" }] },
        { id: "ctx-2", role: "assistant", itemType: "unclassified_context", content: [{ type: "text", text: "goal body" }] },
        { id: "side-1", role: "assistant", itemType: "sidechain", content: [{ type: "text", text: "subagent" }] },
        { id: "msg-1", role: "user", content: [{ type: "text", text: "hello" }] },
      ],
    });
    const { result } = await renderExplorerHook({
      runnerWebSocketManager: {} as never,
    });

    const restored = await result.current.fetchRunnerSessionMessages("thread-1", "/workspace", {
      backendId: "claude",
    });

    expect(restored.messages.map((message) => ({ itemId: message.itemId, kind: message.kind }))).toEqual([
      { itemId: "ctx-1", kind: "internal_context" },
      { itemId: "ctx-2", kind: "unclassified_context" },
      { itemId: "side-1", kind: "sidechain" },
      { itemId: "msg-1", kind: undefined },
    ]);
  });

  it("loads saved history from the bounded runner page API", async () => {
    const command = { role: "assistant", content: "", at: "then", itemId: "cmd",
      commandExecution: { command: "pwd", status: "running", exitCode: null } };
    const photo = { role: "user", content: "", at: "now", itemId: "photo",
      images: [{ type: "image", mediaId: "photo-1", mimeType: "image/png", byteSize: 123, width: 16, height: 24, status: "ready", revision: 1 }] };
    mockReadCodexAppServerThread.mockResolvedValue({
      threadId: "thread-1",
      preview: "",
      modelProvider: "openai",
      sourceKind: "cli",
      cwd: "/workspace",
      createdAt: "",
      updatedAt: "",
      messages: [],
      contextUsedPct: null,
      sessionState: "idle",
      threadStatusType: "idle",
      waitingOnApproval: false,
      latestTurnStatus: "",
      hasRunningTurn: false,
      runningTurn: null,
    });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        found: true,
        source: "cli",
        messages: [
          { role: "assistant", content: "goal body", at: "before", itemId: "goal-1", kind: "unclassified_context" },
          command,
          photo,
          { role: "assistant", content: "latest", at: "now", itemId: "msg-1" },
        ],
        olderCursor: "opaque-1",
      }),
    } as unknown as Response);
    const { result } = await renderExplorerHook();

    const restored = await result.current.fetchRunnerSessionMessages("thread-1", "/workspace");

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/session-messages");
    expect(url.searchParams.get("limit")).toBeNull();
    expect(url.searchParams.get("cursor")).toBeNull();
    expect(restored.messages).toEqual([
      {
        role: "assistant",
        content: "goal body",
        at: "before",
        kind: "unclassified_context",
        itemId: "goal-1",
        inheritedFromParent: undefined,
        commandExecution: undefined,
      },
      command,
      photo,
      { role: "assistant", content: "latest", at: "now", itemId: "msg-1", inheritedFromParent: undefined, commandExecution: undefined },
    ]);
    expect(restored.olderCursor).toBe("opaque-1");
  });

  it("returns the runner page promptly and preserves App Server metadata that arrives later", async () => {
    let resolveLive!: (value: any) => void;
    mockReadCodexAppServerThread.mockImplementation(() => new Promise((resolve) => {
      resolveLive = resolve;
    }));
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        found: true,
        source: "cli",
        messages: [{ role: "assistant", content: "latest", at: "now", itemId: "msg-1" }],
        olderCursor: null,
      }),
    } as unknown as Response);
    const { result } = await renderExplorerHook();

    const restored = await result.current.fetchRunnerSessionMessages("thread-1", "/workspace");

    expect(restored.messages).toHaveLength(1);
    expect(mockReadCodexAppServerThread).toHaveBeenCalledTimes(1);
    expect(restored.liveStatePromise).toBeDefined();

    resolveLive({
      threadId: "thread-1",
      threadStatusType: "active",
      hasRunningTurn: true,
      runningTurn: {
        status: "running",
        summary: "working",
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:01.000Z",
      },
    });
    await expect(restored.liveStatePromise).resolves.toEqual({
      threadId: "thread-1",
      threadStatusType: "active",
      hasRunningTurn: true,
      runningTurn: {
        status: "running",
        summary: "working",
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:01.000Z",
      },
    });
  });

  it("passes an older cursor only to runner and skips App Server history", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ found: true, messages: [], olderCursor: null }),
    } as unknown as Response);
    const { result } = await renderExplorerHook();

    await result.current.fetchRunnerSessionMessages("thread-1", "/workspace", { cursor: "opaque-1" });

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("cursor")).toBe("opaque-1");
    expect(mockReadCodexAppServerThread).not.toHaveBeenCalled();
  });

  it("requests a forward delta with sinceCursor and surfaces latestCursor/moreAfter/replacesItemId", async () => {
    mockReadCodexAppServerThread.mockResolvedValue(null as never);
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        found: true,
        source: "cli",
        messages: [
          { role: "assistant", content: "resolved pair", at: "now", itemId: "item-2", replacesItemId: "item-1" },
        ],
        olderCursor: null,
        latestCursor: "latest-2",
        moreAfter: true,
      }),
    } as unknown as Response);
    const { result } = await renderExplorerHook();

    const restored = await result.current.fetchRunnerSessionMessages("thread-1", "/workspace", {
      sinceCursor: "latest-1",
      skipLiveState: true,
    });

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("sinceCursor")).toBe("latest-1");
    expect(url.searchParams.get("cursor")).toBeNull();
    expect(restored.messages[0]?.replacesItemId).toBe("item-1");
    expect(restored.latestCursor).toBe("latest-2");
    expect(restored.moreAfter).toBe(true);
    // skipLiveState指定時はApp ServerへのライブRPCを発行しない(moreAfter連鎖用)。
    expect(mockReadCodexAppServerThread).not.toHaveBeenCalled();
  });

  it("does not retry a failed sinceCursor request without directory and keeps the error code", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: false,
      status: 409,
      text: async () => JSON.stringify({ error: "stale_history_cursor", message: "stale" }),
    } as unknown as Response);
    const { result } = await renderExplorerHook();

    await expect(result.current.fetchRunnerSessionMessages("thread-1", "/workspace", {
      sinceCursor: "latest-1",
      skipLiveState: true,
    })).rejects.toMatchObject({ code: "stale_history_cursor" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("fetchRunnerSessionContextUsedPct", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockReadAgentHistory.mockReset();
  });

  it("prefers the backend-neutral history contextUsage when a backendId is known", async () => {
    mockReadAgentHistory.mockResolvedValue({
      sessionRef: { backendId: "claude", nativeSessionId: "thread-1" },
      items: [],
      contextUsage: { usedPct: 7, totalTokens: 14000, contextWindowTokens: 200000 },
    });
    const fetchMock = jest.spyOn(global, "fetch");
    const { result } = await renderExplorerHook({
      runnerWebSocketManager: {} as never,
    });

    const usedPct = await result.current.fetchRunnerSessionContextUsedPct("thread-1", "/workspace", {
      backendId: "claude",
    });

    expect(usedPct).toBe(7);
    expect(mockReadAgentHistory).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      backendId: "claude",
      nativeSessionId: "thread-1",
    }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to the legacy snapshot endpoint when the neutral history has no contextUsage", async () => {
    mockReadAgentHistory.mockResolvedValue({
      sessionRef: { backendId: "codex", nativeSessionId: "thread-1" },
      items: [],
    });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        found: true,
        contextUsage: { usedPct: 42 },
      }),
    } as unknown as Response);
    const { result } = await renderExplorerHook({
      runnerWebSocketManager: {} as never,
    });

    const usedPct = await result.current.fetchRunnerSessionContextUsedPct("thread-1", "/workspace", {
      backendId: "codex",
    });

    expect(usedPct).toBe(42);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe("fetchSessionHistory runner snapshot failures", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockListCodexAppServerThreads.mockReset();
  });

  it("posts exactly the listed session ids to the bounded summary endpoint", async () => {
    mockListCodexAppServerThreads.mockResolvedValue({
      data: ["session-1", "session-2"].map((threadId) => ({
        threadId,
        parentThreadId: "",
        agentRole: "",
        agentDisplayName: "",
        preview: threadId,
        modelProvider: "",
        sourceKind: "cli",
        cwd: "/workspace",
        createdAt: "2026-07-17T00:00:00Z",
        updatedAt: "2026-07-17T00:00:00Z",
        contextUsedPct: null,
      })),
      nextCursor: "",
      backwardsCursor: "",
    });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        sessions: [{
          sessionId: "session-2",
          contextUsage: { usedPct: 10 },
          modelRef: "snapshot-model",
          reasoningEffort: "high",
          lastReadAt: "2026-10-26T01:00:00.000Z",
        }],
        missingSessionIds: ["session-1"],
      }),
    } as unknown as Response);
    const { result } = await renderExplorerHook();

    const history = await result.current.fetchSessionHistory("/workspace");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://runner.test/session-summaries",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          authorization: "Bearer runner-token",
          "content-type": "application/json",
        }),
        body: JSON.stringify({
          directory: "/workspace",
          sessionIds: ["session-1", "session-2"],
          backendId: "codex",
          includeFirstUserMessage: false,
        }),
      })
    );
    expect(history.entries[1].contextUsedPct).toBe(10);
    expect(history.entries[1]).toMatchObject({
      modelRef: "snapshot-model", reasoningEffort: "high", lastReadAt: "2026-10-26T01:00:00.000Z",
      firstUserMessage: "session-2",
    });
  });

  it("logs a failed snapshot fetch and keeps contextUsedPct null instead of 0", async () => {
    mockListCodexAppServerThreads.mockResolvedValue({
      data: [{
        threadId: "session-1",
        parentThreadId: "",
        agentRole: "",
        agentDisplayName: "",
        preview: "hello",
        modelProvider: "",
        sourceKind: "cli",
        cwd: "/workspace",
        createdAt: "2026-07-17T00:00:00Z",
        updatedAt: "2026-07-17T00:00:00Z",
        contextUsedPct: null,
      }],
      nextCursor: "",
      backwardsCursor: "",
    });
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: "unauthorized" }),
    } as unknown as Response);
    const onSessionDiagLog = jest.fn();
    const { result } = await renderExplorerHook({ onSessionDiagLog });

    const history = await result.current.fetchSessionHistory("/workspace");

    expect(onSessionDiagLog).toHaveBeenCalledWith(
      "runner_session_snapshot_map_failed",
      expect.objectContaining({
        directory: "/workspace",
        message: "unauthorized",
        elapsedMs: expect.any(Number),
      })
    );
    expect(history.entries).toHaveLength(1);
    expect(history.entries[0].contextUsedPct).toBeNull();
  });

  it("requests every subagent source kind through paginated directory history", async () => {
    mockListCodexAppServerThreads.mockResolvedValue({
      data: [{
        threadId: "child-1",
        parentThreadId: "parent-1",
        agentRole: "",
        agentDisplayName: "",
        preview: "child",
        modelProvider: "",
        sourceKind: "subAgent",
        cwd: "/workspace",
        createdAt: "2026-07-17T00:00:00Z",
        updatedAt: "2026-07-17T00:00:00Z",
        contextUsedPct: null,
      }],
      nextCursor: "next-page",
      backwardsCursor: "",
    });
    const { result } = await renderExplorerHook();

    const history = await result.current.fetchSessionHistory("/workspace", {
      cursor: "current-page",
      includeRunnerSnapshots: false,
      includeSubagents: true,
    });

    expect(mockListCodexAppServerThreads).toHaveBeenCalledWith(expect.objectContaining({
      cwd: "/workspace",
      cursor: "current-page",
      sourceKinds: [
        "cli",
        "vscode",
        "appServer",
        "exec",
        "subAgent",
        "subAgentReview",
        "subAgentCompact",
        "subAgentThreadSpawn",
        "subAgentOther",
      ],
    }));
    expect(history.entries[0]).toMatchObject({
      sessionId: "child-1",
      parentSessionId: "parent-1",
      source: "subagent",
    });
    expect(history.nextCursor).toBe("next-page");
  });

  it("defaults the directory history scope to all backends and keeps mixed entries with partial errors", async () => {
    mockListCodexAppServerThreads.mockResolvedValue({
      data: [
        {
          backendId: "claude",
          threadId: "session-claude",
          parentThreadId: "",
          agentRole: "",
          agentDisplayName: "",
          preview: "claude hello",
          modelProvider: "claude",
          modelRef: "sonnet",
          sourceKind: "appServer",
          cwd: "/workspace",
          createdAt: "2026-08-21T00:00:00Z",
          updatedAt: "2026-08-22T00:00:00Z",
          contextUsedPct: null,
        },
        {
          backendId: "codex",
          threadId: "session-codex",
          parentThreadId: "",
          agentRole: "",
          agentDisplayName: "",
          preview: "codex hello",
          modelProvider: "codex",
          modelRef: "gpt-5.6-sol",
          sourceKind: "appServer",
          cwd: "/workspace",
          createdAt: "2026-08-21T00:00:00Z",
          updatedAt: "2026-08-21T00:00:00Z",
          contextUsedPct: null,
        },
      ],
      nextCursor: "",
      backwardsCursor: "",
      partialErrors: [{ backendId: "other", code: "backend_unavailable", message: "down" }],
    });
    const { result } = await renderExplorerHook();

    const history = await result.current.fetchSessionHistory("/workspace", {
      includeRunnerSnapshots: false,
    });

    expect(mockListCodexAppServerThreads).toHaveBeenCalledWith(expect.objectContaining({ backendId: "all" }));
    expect(history.entries.map((entry) => ({ backendId: entry.backendId, sessionId: entry.sessionId }))).toEqual([
      { backendId: "claude", sessionId: "session-claude" },
      { backendId: "codex", sessionId: "session-codex" },
    ]);
  });

  it("preserves a Claude session backend and model from the backend catalog entry", async () => {
    mockListCodexAppServerThreads.mockResolvedValue({
      data: [{
        backendId: "claude",
        threadId: "session-claude",
        parentThreadId: "",
        agentRole: "",
        agentDisplayName: "",
        preview: "hello",
        modelProvider: "claude",
        modelRef: "sonnet",
        sourceKind: "appServer",
        cwd: "/workspace",
        createdAt: "2026-08-21T00:00:00Z",
        updatedAt: "2026-08-21T00:00:00Z",
        contextUsedPct: null,
      }],
      nextCursor: "",
      backwardsCursor: "",
    });
    const { result } = await renderExplorerHook({ codexWsUrl: "" });

    const history = await result.current.fetchSessionHistory("/workspace", {
      backendId: "claude",
      includeRunnerSnapshots: false,
    });

    expect(mockListCodexAppServerThreads).toHaveBeenCalledWith(expect.objectContaining({ backendId: "claude" }));
    expect(history.entries[0]).toMatchObject({
      backendId: "claude",
      sessionId: "session-claude",
      modelRef: "sonnet",
    });
  });
});

describe("buildLlmSessionHistoryEntry", () => {
  it("uses the thread cwd instead of the parent discovery scope", () => {
    const entry = buildLlmSessionHistoryEntry({
      threadId: "session-1",
      cwd: "/workspace/bitty/subagent-worktree",
    } as never, ".", new Map());

    expect(entry.directory).toBe("/workspace/bitty/subagent-worktree");
    expect(entry.cwd).toBe("/workspace/bitty/subagent-worktree");
  });

  it("falls back to the discovery scope when cwd is unavailable", () => {
    const entry = buildLlmSessionHistoryEntry({
      threadId: "session-1",
      cwd: "",
    } as never, "/workspace/bitty", new Map());

    expect(entry.directory).toBe("/workspace/bitty");
  });

  it("keeps a null contextUsedPct null instead of rounding it to 0", () => {
    const entry = buildLlmSessionHistoryEntry({
      threadId: "session-1",
      cwd: "/workspace/bitty",
      contextUsedPct: null,
    } as never, "/workspace/bitty", new Map());

    expect(entry.contextUsedPct).toBeNull();
  });

  it("prefers the runner snapshot value over the thread list value", () => {
    const entry = buildLlmSessionHistoryEntry({
      threadId: "session-1",
      cwd: "/workspace/bitty",
      contextUsedPct: 10,
    } as never, "/workspace/bitty", new Map([[
      JSON.stringify(["codex", "session-1"]),
      { contextUsedPct: 41.6, modelRef: "", reasoningEffort: "", latestToolLabel: "", lastReadAt: "" },
    ]]));

    expect(entry.contextUsedPct).toBe(42);
  });

  it("uses provider-neutral list settings when no legacy snapshot exists", () => {
    const entry = buildLlmSessionHistoryEntry({
      threadId: "session-1",
      cwd: "/workspace/bitty",
      modelRef: "sonnet",
      reasoningEffort: "high",
    } as never, "/workspace/bitty", new Map());

    expect(entry.modelRef).toBe("sonnet");
    expect(entry.reasoningEffort).toBe("high");
  });

  it("prefers backend-aware provider-neutral read state over a legacy snapshot", () => {
    const entry = buildLlmSessionHistoryEntry({
      threadId: "session-1",
      cwd: "/workspace/bitty",
      lastReadAt: "2026-08-24T03:00:00.000Z",
    } as never, "/workspace/bitty", new Map([[
      JSON.stringify(["codex", "session-1"]),
      { contextUsedPct: null, modelRef: "", reasoningEffort: "", latestToolLabel: "", lastReadAt: "2026-08-23T03:00:00.000Z" },
    ]]));

    expect(entry.lastReadAt).toBe("2026-08-24T03:00:00.000Z");
  });
});

test("paginates one directory subagent sequence, deduplicates it, and groups every parent", async () => {
  const firstPage = Array.from({ length: 50 }, (_, index) => ({
    threadId: `child-a-${index}`,
    parentThreadId: "parent-a",
    sourceKind: "subAgent",
    cwd: "/workspace",
    threadStatusType: "active",
  }));
  mockListCodexAppServerThreads
    .mockResolvedValueOnce({
      data: firstPage as never,
      nextCursor: "page-2",
      backwardsCursor: "",
    })
    .mockResolvedValueOnce({
      data: [
        firstPage[0],
        { threadId: "child-b", parentThreadId: "parent-b", sourceKind: "subAgent", cwd: "/workspace", threadStatusType: "idle" },
      ] as never,
      nextCursor: "",
      backwardsCursor: "",
    });
  const { result } = await renderExplorerHook();

  const grouped = await result.current.fetchSessionChildrenHistory(
    ["parent-a", "parent-b"],
    "/workspace",
    { includeRunnerSnapshots: false }
  );

  expect(mockListCodexAppServerThreads).toHaveBeenCalledTimes(2);
  expect(mockListCodexAppServerThreads.mock.calls[0][0]).toEqual(expect.objectContaining({
    parentSessionIds: ["parent-a", "parent-b"],
  }));
  expect(mockListCodexAppServerThreads.mock.calls[1][0]).toEqual(expect.objectContaining({ cursor: "page-2" }));
  expect(grouped["parent-a"]).toHaveLength(50);
  expect(grouped["parent-a"][0]).toEqual(
    expect.objectContaining({ sessionId: "child-a-0", threadStatusType: "active" })
  );
  expect(grouped["parent-b"]).toEqual([
    expect.objectContaining({ sessionId: "child-b", threadStatusType: "idle" }),
  ]);
});

test("child completion logs only measured list response bytes and marks fallback incomplete", async () => {
  const onSessionDiagLog = jest.fn();
  mockListCodexAppServerThreads
    .mockImplementationOnce(async (options) => {
      options.onListResponseBytes?.(123);
      return { data: [], nextCursor: "next", backwardsCursor: "" };
    })
    .mockResolvedValueOnce({ data: [], nextCursor: "", backwardsCursor: "" });
  const { result } = await renderExplorerHook({ onSessionDiagLog });
  await result.current.fetchSessionChildrenHistory(["parent"], "/workspace", { includeRunnerSnapshots: false });
  expect(onSessionDiagLog).toHaveBeenCalledWith("session_child_history_fetch_done", expect.objectContaining({
    pageCount: 2,
    sessionsListReceivedBytes: null,
    sessionsListMeasuredPages: 1,
    sessionsListObservedBytes: 123,
    sessionsListByteCoverage: "incomplete",
  }));

  onSessionDiagLog.mockClear();
  mockListCodexAppServerThreads
    .mockImplementationOnce(async (options) => {
      options.onListResponseBytes?.(123);
      return { data: [], nextCursor: "next", backwardsCursor: "" };
    })
    .mockImplementationOnce(async (options) => {
      options.onListResponseBytes?.(456);
      return { data: [], nextCursor: "", backwardsCursor: "" };
    });
  await result.current.fetchSessionChildrenHistory(["parent"], "/workspace", { includeRunnerSnapshots: false });
  expect(onSessionDiagLog).toHaveBeenCalledWith("session_child_history_fetch_done", expect.objectContaining({
    pageCount: 2,
    sessionsListReceivedBytes: 579,
    sessionsListMeasuredPages: 2,
    sessionsListByteCoverage: "complete",
  }));

  onSessionDiagLog.mockClear();
  mockListCodexAppServerThreads.mockResolvedValueOnce({ data: [], nextCursor: "", backwardsCursor: "" });
  await result.current.fetchSessionChildrenHistory(["parent"], "/workspace", { includeRunnerSnapshots: false });
  expect(onSessionDiagLog).toHaveBeenCalledWith("session_child_history_fetch_done", expect.objectContaining({
    pageCount: 1,
    sessionsListReceivedBytes: null,
    sessionsListMeasuredPages: 0,
    sessionsListByteCoverage: "incomplete",
  }));
});

test("child list failure logs incomplete measured bytes and preserves rejection", async () => {
  const onSessionDiagLog = jest.fn();
  mockListCodexAppServerThreads
    .mockImplementationOnce(async (options) => {
      options.onListResponseBytes?.(111);
      return { data: [], nextCursor: "next", backwardsCursor: "" };
    })
    .mockRejectedValueOnce(new Error("page failed"));
  const { result } = await renderExplorerHook({ onSessionDiagLog });
  await expect(result.current.fetchSessionChildrenHistory(["parent"], "/workspace", {
    includeRunnerSnapshots: false,
  })).rejects.toThrow("page failed");
  expect(onSessionDiagLog).toHaveBeenCalledWith("session_child_history_fetch_error", expect.objectContaining({
    pageCount: 1,
    sessionsListReceivedBytes: null,
    sessionsListMeasuredPages: 1,
    sessionsListObservedBytes: 111,
    sessionsListByteCoverage: "incomplete",
  }));
});

test("hydrates all 122 children from two summary batches without losing fields", async () => {
  const children = Array.from({ length: 122 }, (_, index) => ({
    threadId: `child-${index}`, parentThreadId: "parent", sourceKind: "subAgent",
    cwd: "/workspace", preview: `preview-${index}`, contextUsedPct: null,
  }));
  mockListCodexAppServerThreads.mockResolvedValue({ data: children as never, nextCursor: "", backwardsCursor: "" });
  const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
    const { sessionIds } = JSON.parse(String(init?.body));
    return { ok: true, status: 200, text: async () => JSON.stringify({ sessions: sessionIds.map((sessionId: string) => ({
      sessionId, contextUsage: { usedPct: 42 }, modelRef: "gpt-6", reasoningEffort: "high",
      lastReadAt: "2026-10-01T00:00:00.000Z", latestToolLabel: "read_file",
    })) }) } as Response;
  });
  const onSessionDiagLog = jest.fn();
  const { result } = await renderExplorerHook({ onSessionDiagLog });
  const grouped = await result.current.fetchSessionChildrenHistory(["parent"], "/workspace");
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).sessionIds.length)).toEqual([100, 22]);
  expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).includeFirstUserMessage)).toEqual([false, false]);
  expect(grouped.parent).toHaveLength(122);
  expect(grouped.parent.every((entry, index) => (
    entry.sessionId === `child-${index}` && entry.contextUsedPct === 42
    && entry.modelRef === "gpt-6" && entry.reasoningEffort === "high"
    && entry.lastReadAt === "2026-10-01T00:00:00.000Z"
  ))).toBe(true);
  expect(grouped.parent[121]).toMatchObject({
    sessionId: "child-121", contextUsedPct: 42, modelRef: "gpt-6",
    reasoningEffort: "high", lastReadAt: "2026-10-01T00:00:00.000Z",
  });
  expect(onSessionDiagLog).toHaveBeenCalledWith("session_child_history_fetch_done", expect.objectContaining({
    directChildCount: 122, runnerSnapshotCount: 122,
  }));
  fetchMock.mockRestore();
});

describe("reuses successful native summaries from session listings", () => {
  const summary = { contextUsage: { usedPct: 42 }, modelRef: "native-model", reasoningEffort: "high", lastReadAt: "2026-10-26T02:00:00.000Z" };
  const row = (threadId: string, metadata?: typeof summary | { contextUsage: null; modelRef: string; reasoningEffort: string; lastReadAt: string }) => ({
    backendId: "codex", threadId, parentThreadId: "", sourceKind: "cli", cwd: "/workspace",
    preview: threadId, contextUsedPct: null, modelRef: "selected-model", reasoningEffort: "low", lastReadAt: "",
    ...(metadata ? { summary: metadata } : {}),
  });
  afterEach(() => {
    jest.restoreAllMocks();
    mockListCodexAppServerThreads.mockReset();
  });

  it("skips HTTP for complete summaries including null usage and reuses their native model and ACP read time", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("must not fetch"));
    const getRunnerHttpAuth = jest.fn(async () => { throw new Error("must not resolve HTTP auth"); });
    mockListCodexAppServerThreads.mockResolvedValue({ data: [
      { ...row("shared"), sourceKind: "appServer" }, row("shared", summary), row("unknown", { ...summary, contextUsage: null }),
    ] as never, nextCursor: "", backwardsCursor: "" });
    const onSessionDiagLog = jest.fn();
    const { result } = await renderExplorerHook({ getRunnerHttpAuth, onSessionDiagLog });
    const first = await result.current.fetchSessionHistory("/workspace");
    expect(first.entries).toHaveLength(2);
    expect(first.entries[0]).toMatchObject({
      sessionId: "shared", modelRef: "native-model", reasoningEffort: "high", contextUsedPct: 42, lastReadAt: summary.lastReadAt,
    });
    expect(first.entries[1].contextUsedPct).toBeNull();
    expect(onSessionDiagLog).toHaveBeenCalledWith("session_history_fetch_done", expect.objectContaining({
      runnerSnapshotRequestedCount: 0, runnerSnapshotCount: 2, listElapsedMs: expect.any(Number), runnerSnapshotElapsedMs: expect.any(Number),
    }));
    mockListCodexAppServerThreads.mockResolvedValueOnce({ data: [row("shared", { ...summary, modelRef: "fresh-model", contextUsage: { usedPct: 63 } })] as never, nextCursor: "", backwardsCursor: "" });
    const fresh = await result.current.fetchSessionHistory("/workspace");
    expect(fresh.entries[0]).toMatchObject({ modelRef: "fresh-model", contextUsedPct: 63 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getRunnerHttpAuth).not.toHaveBeenCalled();
  });

  it("requests HTTP only for ACP and provider rows without reusable metadata", async () => {
    mockListCodexAppServerThreads.mockResolvedValue({ data: [
      row("modern", summary), row("old"), { ...row("acp"), sourceKind: "appServer" },
      { ...row("claude"), backendId: "claude" },
    ] as never, nextCursor: "", backwardsCursor: "" });
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
      const { sessionIds } = JSON.parse(String(init?.body));
      return { ok: true, status: 200, text: async () => JSON.stringify({ sessions: sessionIds.map((sessionId: string) => ({
        sessionId, ...summary, modelRef: "retried-model", contextUsage: { usedPct: 71 },
      })) }) } as Response;
    });
    const onSessionDiagLog = jest.fn();
    const { result } = await renderExplorerHook({ onSessionDiagLog });
    const history = await result.current.fetchSessionHistory("/workspace");
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { directory: "/workspace", sessionIds: ["old", "acp"], backendId: "codex", includeFirstUserMessage: false },
      { directory: "/workspace", sessionIds: ["claude"], backendId: "claude", includeFirstUserMessage: false },
    ]);
    expect(history.entries[0].modelRef).toBe("native-model");
    expect(history.entries.slice(1).every((entry) => entry.modelRef === "retried-model" && entry.contextUsedPct === 71)).toBe(true);
    expect(onSessionDiagLog).toHaveBeenCalledWith("session_history_fetch_done", expect.objectContaining({ runnerSnapshotRequestedCount: 3 }));
  });

  it.each(["HTTP", "auth"])("keeps embedded native summaries when fallback %s fails", async (failure) => {
    mockListCodexAppServerThreads.mockResolvedValue({ data: [row("modern", summary), row("old")] as never, nextCursor: "", backwardsCursor: "" });
    const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("fallback unavailable"));
    const onSessionDiagLog = jest.fn();
    const getRunnerHttpAuth = async () => {
      if (failure === "auth") throw new Error("auth unavailable");
      return { baseUrl: "http://runner.test", token: "runner-token" };
    };
    const { result } = await renderExplorerHook({ getRunnerHttpAuth, onSessionDiagLog });
    const history = await result.current.fetchSessionHistory("/workspace");
    expect(history.entries[0]).toMatchObject({ modelRef: "native-model", contextUsedPct: 42 });
    expect(history.entries[1]).toMatchObject({ modelRef: "selected-model", contextUsedPct: null });
    expect(fetchMock).toHaveBeenCalledTimes(failure === "auth" ? 0 : 1);
    expect(onSessionDiagLog).toHaveBeenCalledWith("runner_session_snapshot_map_failed", expect.objectContaining({ directory: "/workspace" }));
  });

  it("keeps includeRunnerSnapshots:false behavior without using the embedded summary", async () => {
    mockListCodexAppServerThreads.mockResolvedValue({ data: [row("modern", summary)] as never, nextCursor: "", backwardsCursor: "" });
    const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("must not fetch"));
    const { result } = await renderExplorerHook();
    const history = await result.current.fetchSessionHistory("/workspace", { includeRunnerSnapshots: false });
    expect(history.entries[0]).toMatchObject({ modelRef: "selected-model", reasoningEffort: "low", contextUsedPct: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reuses direct children's summaries and records zero HTTP requests", async () => {
    mockListCodexAppServerThreads.mockResolvedValue({ data: [
      { ...row("child", summary), parentThreadId: "parent" },
    ] as never, nextCursor: "", backwardsCursor: "" });
    const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("must not fetch"));
    const onSessionDiagLog = jest.fn();
    const { result } = await renderExplorerHook({ onSessionDiagLog });
    const children = await result.current.fetchSessionChildrenHistory(["parent"], "/workspace");
    expect(children.parent[0]).toMatchObject({ modelRef: "native-model", contextUsedPct: 42 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onSessionDiagLog).toHaveBeenCalledWith("session_child_history_fetch_done", expect.objectContaining({
      runnerSnapshotRequestedCount: 0, listElapsedMs: expect.any(Number), runnerSnapshotElapsedMs: expect.any(Number),
    }));
  });
});

test("a failed second summary batch is logged and no partial snapshots are used", async () => {
  const children = Array.from({ length: 101 }, (_, index) => ({
    threadId: `child-${index}`, parentThreadId: "parent", sourceKind: "subAgent",
    cwd: "/workspace", contextUsedPct: null,
  }));
  mockListCodexAppServerThreads.mockResolvedValue({ data: children as never, nextCursor: "", backwardsCursor: "" });
  let requests = 0;
  const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
    requests += 1;
    const { sessionIds } = JSON.parse(String(init?.body));
    return requests === 1
      ? { ok: true, status: 200, text: async () => JSON.stringify({ sessions: sessionIds.map((sessionId: string) => ({ sessionId, contextUsage: { usedPct: 42 } })) }) } as Response
      : { ok: false, status: 500, text: async () => JSON.stringify({ error: "second_batch_failed" }) } as Response;
  });
  const onSessionDiagLog = jest.fn();
  const { result } = await renderExplorerHook({ onSessionDiagLog });
  const grouped = await result.current.fetchSessionChildrenHistory(["parent"], "/workspace");
  expect(grouped.parent).toHaveLength(101);
  expect(grouped.parent.every((entry) => entry.contextUsedPct === null)).toBe(true);
  expect(onSessionDiagLog).toHaveBeenCalledWith("runner_session_snapshot_map_failed", expect.objectContaining({
    message: "second_batch_failed",
  }));
  expect(onSessionDiagLog).toHaveBeenCalledWith("session_child_history_fetch_done", expect.objectContaining({
    directChildCount: 101, runnerSnapshotCount: 0,
  }));
  fetchMock.mockRestore();
});

test("summary metadata remains scoped when different backends reuse native IDs", async () => {
  mockListCodexAppServerThreads.mockResolvedValue({
    data: [
      { threadId: "shared", backendId: "codex", cwd: "/workspace" },
      { threadId: "shared", backendId: "claude", cwd: "/workspace" },
    ],
  } as never);
  const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
    const { backendId } = JSON.parse(String(init?.body));
    return {
      ok: true, status: 200, text: async () => JSON.stringify({ sessions: [
        { sessionId: "shared", modelRef: backendId === "codex" ? "gpt-test" : "sonnet" },
      ] }),
    } as Response;
  });
  try {
    const { result } = await renderExplorerHook();
    const history = await result.current.fetchSessionHistory("/workspace");
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).backendId)).toEqual(["codex", "claude"]);
    expect(history.entries.map((entry) => [entry.backendId, entry.modelRef])).toEqual([
      ["codex", "gpt-test"], ["claude", "sonnet"],
    ]);
  } finally { fetchMock.mockRestore(); }
});

describe('batch history enrichment and connection isolation', () => {
  const historyRow = { backendId: 'codex', threadId: 'one', sourceKind: 'cli', cwd: '/workspace', preview: 'one' };
  const page = { data: [historyRow] as never,
    nextCursor: 'next', backwardsCursor: '' };
  afterEach(() => { jest.restoreAllMocks(); jest.mocked(listCodexAppServerThreadsBatch).mockReset(); });

  it('reuses batch native summaries and carries partial backend information without HTTP', async () => {
    const summary = { contextUsage: { usedPct: 12 }, modelRef: 'fresh', reasoningEffort: 'high', lastReadAt: '2026-10-27T00:00:00Z' };
    jest.mocked(listCodexAppServerThreadsBatch).mockResolvedValue([{ cwd: '/workspace', result: {
      ...page, data: [{ ...historyRow, summary }] as never, partialErrors: [{ backendId: 'claude', message: 'unavailable' }],
    } }, { cwd: '/bad', error: new Error('bad directory') }]);
    const fetch = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('must not fetch'));
    const { result } = await renderExplorerHook();
    const groups = await result.current.fetchSessionHistoryBatch(['/workspace', '/bad'], { limit: 5 });
    expect(groups[0].result).toMatchObject({ nextCursor: 'next', partialErrors: [{ backendId: 'claude' }],
      entries: [{ sessionId: 'one', modelRef: 'fresh', contextUsedPct: 12, lastReadAt: summary.lastReadAt }] });
    expect(groups[1].error?.message).toBe('bad directory');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['scalar', 'batch', 'children'])('rejects %s rows when credentials change while HTTP summary is pending', async (mode) => {
    mockListCodexAppServerThreads.mockResolvedValue(mode === 'children' ? { ...page, data: [{ ...historyRow, parentThreadId: 'parent', sourceKind: 'subAgent' }] as never } : page);
    jest.mocked(listCodexAppServerThreadsBatch).mockResolvedValue([{ cwd: '/workspace', result: page }]);
    let resolveHttp!: (response: Response) => void;
    const fetch = jest.spyOn(global, 'fetch').mockImplementation(() => new Promise((resolve) => { resolveHttp = resolve; }));
    const { result, rerender } = await renderHook(({ token }: { token: string }) => useLlmSessionExplorer({
      codexWsUrl: 'ws://runner', runnerToken: token, auxServerBaseUrl: () => 'http://runner',
      getRunnerHttpAuth: async () => ({ baseUrl: 'http://runner', token }), normalizedLlmDirectoryForRequest: () => '/workspace',
      defaultLlmDirectory: '/workspace', nearUnlimitedTimeoutMs: 60000, rawFallbackBackendId: 'codex',
      runnerWebSocketManager: mockListingManager,
    }), { initialProps: { token: 'old' } });
    const pending = mode === 'batch'
      ? result.current.fetchSessionHistoryBatch(['/workspace'], { limit: 5 })
      : mode === 'children' ? result.current.fetchSessionChildrenHistory(['parent'], '/workspace')
      : result.current.fetchSessionHistory('/workspace');
    const rejected = expect(pending).rejects.toThrow('connection changed');
    for (let step = 0; step < 6 && !fetch.mock.calls.length; step++) await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    await rerender({ token: 'new' });
    resolveHttp({ ok: true, status: 200, text: async () => JSON.stringify({ sessions: [{ sessionId: 'one', modelRef: 'old' }] }) } as Response);
    await rejected;
  });
});

test("complete provider summaries preserve displayed fields while eliminating redundant HTTP enrichment", async () => {
  jest.useRealTimers();
  const summary = { contextUsage: null, modelRef: "selected", reasoningEffort: "high", lastReadAt: "2026-10-27T02:00:00Z" };
  const groups = ["/fixture-a", "/fixture-b"].map((cwd, index) => ({ cwd, result: {
    data: [0, 1].map((row) => ({ backendId: "claude", threadId: `fixture-${index}-${row}`, sourceKind: "cli", cwd,
      preview: "fixture", modelRef: summary.modelRef, reasoningEffort: summary.reasoningEffort, lastReadAt: summary.lastReadAt })),
    nextCursor: "", backwardsCursor: "",
  } }));
  const fetch = jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    await new Promise((resolve) => setTimeout(resolve, 80));
    return { ok: true, status: 200, text: async () => JSON.stringify({ sessions: body.sessionIds.map((sessionId: string) => ({ sessionId, ...summary })) }) } as Response;
  });
  const onSessionDiagLog = jest.fn();
  try {
    const { result } = await renderExplorerHook({ onSessionDiagLog, getRunnerHttpAuth: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { baseUrl: "http://runner.test", token: "runner-token" };
    } });
    const rounds: Array<{ mode: string; elapsedMs: number; httpRequests: number }> = [];
    let expected: unknown;
    for (let round = 0; round < 3; round++) {
      for (const mode of round % 2 ? ["inline", "legacy"] : ["legacy", "inline"]) {
        jest.mocked(listCodexAppServerThreadsBatch).mockResolvedValue(groups.map((group) => ({ ...group, result: { ...group.result,
          data: group.result.data.map((row) => ({ ...row, ...(mode === "inline" ? { summary } : {}) })) as never } })));
        fetch.mockClear();
        onSessionDiagLog.mockClear();
        const startedAt = Date.now();
        const rows = await result.current.fetchSessionHistoryBatch(groups.map((group) => group.cwd), { limit: 5 });
        rounds.push({ mode, elapsedMs: Date.now() - startedAt, httpRequests: fetch.mock.calls.length });
        if (!expected) expected = rows;
        expect(rows).toEqual(expected);
        expect(fetch).toHaveBeenCalledTimes(mode === "legacy" ? 2 : 0);
        const aggregate = onSessionDiagLog.mock.calls.filter(([event]) => event === "session_history_batch_done");
        expect(aggregate).toHaveLength(1);
        expect(aggregate[0][1]).toMatchObject({ targetCount: 2, successfulGroupCount: 2, rowCount: 4,
          summaryHttpRequestCount: mode === "legacy" ? 2 : 0, summaryHttpFailedRequestCount: 0 });
        if (mode === "legacy") expect(aggregate[0][1].summaryAuthWaitSumMs).toBeGreaterThan(0);
        else expect(aggregate[0][1].summaryAuthWaitSumMs).toBe(0);
        expect(JSON.stringify(aggregate)).not.toMatch(/fixture-|selected|2026-10/);
      }
    }
    console.info("inline_summary_fixture_results", JSON.stringify({ injectedAuthDelayMs: 10, injectedFetchDelayMs: 80, rounds }));
    onSessionDiagLog.mockImplementation(() => { throw new Error("diagnostic failed"); });
    await expect(result.current.fetchSessionHistoryBatch(groups.map((group) => group.cwd), { limit: 5 })).resolves.toEqual(expected);
  } finally { fetch.mockRestore(); }
});
