const mockFiles = new Map<string, string>();
let mockWriteError: Error | null = null;

jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  getInfoAsync: jest.fn(async (path: string) => ({ exists: mockFiles.has(path) })),
  readAsStringAsync: jest.fn(async (path: string) => {
    const value = mockFiles.get(path);
    if (typeof value === "undefined") throw new Error(`missing: ${path}`);
    return value;
  }),
  writeAsStringAsync: jest.fn(async (path: string, value: string) => {
    if (mockWriteError) {
      const error = mockWriteError;
      mockWriteError = null;
      throw error;
    }
    mockFiles.set(path, value);
  }),
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    const value = mockFiles.get(from);
    mockFiles.delete(to);
    if (typeof value !== "undefined") mockFiles.set(to, value);
    mockFiles.delete(from);
  }),
  deleteAsync: jest.fn(async (path: string) => {
    if (path.endsWith("/")) {
      for (const key of [...mockFiles.keys()]) {
        if (key.startsWith(path)) mockFiles.delete(key);
      }
      return;
    }
    mockFiles.delete(path);
  }),
  makeDirectoryAsync: jest.fn(async () => {}),
  readDirectoryAsync: jest.fn(async (path: string) => {
    const prefix = path.endsWith("/") ? path : `${path}/`;
    const names = new Set<string>();
    for (const key of mockFiles.keys()) {
      if (!key.startsWith(prefix)) continue;
      names.add(key.slice(prefix.length).split("/")[0]);
    }
    return [...names];
  }),
}));

import type {
  RunnerSessionMessage,
  RunnerSessionMessagesResult,
} from "./useLlmSessionExplorer";
import { act, renderHook } from "@testing-library/react-native";
import * as Crypto from "expo-crypto";
import { createSessionMessagesCacheController, useSessionMessagesCacheController } from "./useSessionMessagesCacheController";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import { usePanelHydrationGuard } from "./usePanelHydrationGuard";
import { requestChatMedia } from "../utils/chatMedia";

jest.mock("../utils/chatMedia", () => ({ requestChatMedia: jest.fn() }));
jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "sha256" },
  digestStringAsync: async (_algorithm: string, input: string) => input,
}));
import { parseSessionCacheFile, sessionPreviewKey } from "../utils/sessionMessagesCache";

const CACHE_DIR = "file:///cache/session-messages-cache/";
const SESSION_ID = "0198a2b4-1111-7ccc-8ddd-eeeeffff0000";

function row(itemId: string, content: string, overrides: Partial<RunnerSessionMessage> = {}): RunnerSessionMessage {
  return {
    role: "assistant",
    content,
    at: "2026-08-07T00:00:00.000Z",
    itemId,
    ...overrides,
  };
}

function makeResult(overrides: Partial<RunnerSessionMessagesResult> = {}): RunnerSessionMessagesResult {
  return {
    threadId: SESSION_ID,
    sourceKind: "cli",
    cwd: "/workspace",
    updatedAt: "2026-08-07T00:00:00.000Z",
    modelRef: "gpt-5",
    reasoningEffort: "medium",
    latestToolLabel: "",
    messages: [],
    contextUsedPct: 10,
    threadStatusType: "idle",
    hasRunningTurn: false,
    runningTurn: null,
    olderCursor: null,
    latestCursor: "cursor-1",
    ...overrides,
  };
}

function makeCodedError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

function makeController(
  fetchSessionMessages: jest.Mock,
  overrides: Partial<Parameters<typeof createSessionMessagesCacheController>[0]> = {},
) {
  return createSessionMessagesCacheController({
    fetchSessionMessages: fetchSessionMessages as never,
    writeDebounceMs: 0,
    ...overrides,
  });
}

beforeEach(() => {
  mockFiles.clear();
  mockWriteError = null;
  jest.clearAllMocks();
});

describe("fetchRunnerSessionMessagesCached", () => {
  it("fetches the full history on a miss, then only the delta on the next access", async () => {
    const fullResult = makeResult({
      messages: [row("a", "first"), row("b", "second")],
      latestCursor: "cursor-1",
      olderCursor: "older-1",
    });
    const deltaResult = makeResult({
      messages: [row("c", "third")],
      latestCursor: "cursor-2",
      olderCursor: null,
      moreAfter: false,
      contextUsedPct: 55,
      updatedAt: "2026-08-07T01:00:00.000Z",
    });
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(fullResult)
      .mockResolvedValueOnce(deltaResult);
    const controller = makeController(fetchMock);

    const first = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    expect(first).toBe(fullResult);
    expect(fetchMock).toHaveBeenNthCalledWith(1, SESSION_ID, "/workspace");

    const second = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    expect(fetchMock).toHaveBeenNthCalledWith(2, SESSION_ID, "/workspace", { sinceCursor: "cursor-1" });
    expect(second.messages.map((item) => item.itemId)).toEqual(["a", "b", "c"]);
    // メタは毎回サーバー応答の値を使う(キャッシュから出さない)。
    expect(second.contextUsedPct).toBe(55);
    expect(second.updatedAt).toBe("2026-08-07T01:00:00.000Z");
    // olderページング用カーソルは全文取得時のものを維持する。
    expect(second.olderCursor).toBe("older-1");
    expect(second.latestCursor).toBe("cursor-2");
    expect(second.moreAfter).toBe(false);
  });

  it("retains the preview rows on an empty delta while refreshing server metadata", async () => {
    const fetch = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "first")], latestCursor: "cursor-1" }))
      .mockResolvedValueOnce(makeResult({ messages: [], latestCursor: "cursor-2", contextUsedPct: 53 }))
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "updated")], latestCursor: "cursor-3" }));
    const controller = makeController(fetch);
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID);
    const onCached = jest.fn();
    const verified = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, undefined, { onCached });
    expect(verified.messages).toBe(onCached.mock.calls[0][0]);
    expect(verified.contextUsedPct).toBe(53);
    const changed = await controller.fetchRunnerSessionMessagesCached(SESSION_ID);
    expect(fetch).toHaveBeenLastCalledWith(SESSION_ID, undefined, { sinceCursor: "cursor-2" });
    expect(changed.messages[0].content).toBe("updated");
    expect(verified.messages[0].content).toBe("first");
  });

  it("keeps inherited rows, images and a live answer across a delta and cached reopen", async () => {
    const inherited = row("parent", "親の発言", { inheritedFromParent: true });
    const running = row("command", "", { commandExecution: { command: "ls", status: "running", exitCode: null } });
    const image = row("photo", "", {
      role: "user",
      images: [{ type: "image", mediaId: "photo-1", mimeType: "image/png", byteSize: 123, width: 16, height: 24, status: "ready", revision: 1 }],
      mediaIdentity: { storeId: "store", subjectId: "owner" },
      mediaSnapshotRevision: 7,
    });
    const question = row("question", "Which?", { questions: [{ title: "Which?", options: ["A", "B"] }] });
    const answer = row("msg_answer", "Which?: B", { role: "user" });
    const followup = row("followup", "Done", { outputTokens: 23 });
    const original = [inherited, running, image, question];
    const expected = [...original, answer, followup];
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: original }))
      .mockResolvedValueOnce(makeResult({ messages: [answer, followup], latestCursor: "cursor-2" }))
      .mockResolvedValueOnce(makeResult({ latestCursor: "cursor-2" }));
    const controller = makeController(fetchMock);
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID);
    const refreshed = await controller.fetchRunnerSessionMessagesCached(SESSION_ID);
    await controller.flushPendingWrites();
    const restarted = makeController(fetchMock);
    const onCached = jest.fn();
    const reopened = await restarted.fetchRunnerSessionMessagesCached(SESSION_ID, undefined, { onCached });
    await restarted.flushPendingWrites();
    expect(refreshed.messages).toEqual(expected);
    expect(onCached).toHaveBeenCalledWith(expected);
    expect(reopened.messages).toEqual(expected);
  });

  it("passes older paging requests through without touching the cache", async () => {
    const pageResult = makeResult({ messages: [row("z", "older")] });
    const fetchMock = jest.fn().mockResolvedValue(pageResult);
    const controller = makeController(fetchMock);

    const page = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", { cursor: "older-1" });

    expect(page).toBe(pageResult);
    expect(fetchMock).toHaveBeenCalledWith(SESSION_ID, "/workspace", { cursor: "older-1" });
  });

  it("keeps same-id sessions from different backends in separate cache entries", async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("codex", "codex")], latestCursor: "codex-1" }))
      .mockResolvedValueOnce(makeResult({ messages: [row("claude", "claude")], latestCursor: "claude-1" }));
    const controller = makeController(fetchMock);

    const codex = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
      backendId: "codex",
    });
    const claude = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
      backendId: "claude",
    });

    expect(codex.messages[0]?.content).toBe("codex");
    expect(claude.messages[0]?.content).toBe("claude");
    expect(fetchMock).toHaveBeenNthCalledWith(1, SESSION_ID, "/workspace", { backendId: "codex" });
    expect(fetchMock).toHaveBeenNthCalledWith(2, SESSION_ID, "/workspace", { backendId: "claude" });
  });

  it("applies replacement rows (itemId match and replacesItemId) from the delta", async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({
        messages: [
          row("a", "boundary", { commandExecution: { command: "ls", status: "running", exitCode: null } }),
          row("b", "assistant"),
        ],
        latestCursor: "cursor-1",
      }))
      .mockResolvedValueOnce(makeResult({
        messages: [
          row("a", "boundary", { commandExecution: { command: "ls", status: "completed", exitCode: 0 } }),
          row("b2", "assistant resolved", { replacesItemId: "b" }),
          row("c", "new"),
        ],
        latestCursor: "cursor-2",
        moreAfter: false,
      }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    const second = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(second.messages.map((item) => item.itemId)).toEqual(["a", "b2", "c"]);
    expect(second.messages[0]?.commandExecution?.status).toBe("completed");
    expect(second.messages[1]?.replacesItemId).toBeUndefined();
  });

  it("chains moreAfter pages without live-state RPCs and merges every page", async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "first")], latestCursor: "cursor-1" }))
      .mockResolvedValueOnce(makeResult({ messages: [row("b", "second")], latestCursor: "cursor-2", moreAfter: true }))
      .mockResolvedValueOnce(makeResult({ messages: [row("c", "third")], latestCursor: "cursor-3", moreAfter: false }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    const second = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(fetchMock).toHaveBeenNthCalledWith(2, SESSION_ID, "/workspace", { sinceCursor: "cursor-1" });
    expect(fetchMock).toHaveBeenNthCalledWith(3, SESSION_ID, "/workspace", {
      sinceCursor: "cursor-2",
      skipLiveState: true,
    });
    expect(second.messages.map((item) => item.itemId)).toEqual(["a", "b", "c"]);
    expect(second.latestCursor).toBe("cursor-3");
  });

  it("rejects a different session on a later delta page before publishing or persisting it", async () => {
    const recovered = makeResult({ messages: [row("correct", "Current session")], latestCursor: "good" });
    const fetch = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "first")] }))
      .mockResolvedValueOnce(makeResult({ messages: [row("b", "second")], latestCursor: "cursor-2", moreAfter: true }))
      .mockResolvedValueOnce(makeResult({ threadId: "other", messages: [row("wrong", "Other session")] }))
      .mockResolvedValueOnce(recovered);
    const controller = makeController(fetch);
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID);
    expect(await controller.fetchRunnerSessionMessagesCached(SESSION_ID)).toBe(recovered);
    await controller.flushPendingWrites();
    const file = mockFiles.get(`${CACHE_DIR}${SESSION_ID}.jsonl`);
    expect(parseSessionCacheFile(file!, SESSION_ID)?.rows).toEqual(recovered.messages);
  });

  it("falls back to a full fetch when the moreAfter chain exceeds the limit", async () => {
    const overflowDelta = makeResult({ messages: [row("x", "page")], latestCursor: "cursor-next", moreAfter: true });
    const recoveredFull = makeResult({ messages: [row("f", "full")], latestCursor: "cursor-full" });
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "first")], latestCursor: "cursor-1" }))
      .mockResolvedValueOnce(overflowDelta)
      .mockResolvedValueOnce(overflowDelta)
      .mockResolvedValueOnce(recoveredFull);
    const controller = makeController(fetchMock, { maxDeltaChains: 1 });

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    const second = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(second).toBe(recoveredFull);
    // 上限1連鎖: sinceCursor 2回のあと全文取得(第4引数なし)へ。
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock).toHaveBeenNthCalledWith(4, SESSION_ID, "/workspace");

    // 全文結果でキャッシュが上書きされている(次回は新カーソルで差分)。
    fetchMock.mockResolvedValueOnce(makeResult({ messages: [], latestCursor: "cursor-full", moreAfter: false }));
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    expect(fetchMock).toHaveBeenNthCalledWith(5, SESSION_ID, "/workspace", { sinceCursor: "cursor-full" });
  });

  it("discards the cache on 409 and recovers with a full fetch", async () => {
    const recoveredFull = makeResult({ messages: [row("f", "full")], latestCursor: "cursor-full" });
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "first")], latestCursor: "cursor-1" }))
      .mockRejectedValueOnce(makeCodedError("stale_history_cursor", "stale"))
      .mockResolvedValueOnce(recoveredFull);
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller.flushPendingWrites();
    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl`)).toBe(true);

    const second = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(second).toBe(recoveredFull);
    await controller.flushPendingWrites();
    // 破棄→全文再取得の結果で保存し直されている。
    const persisted = parseSessionCacheFile(mockFiles.get(`${CACHE_DIR}${SESSION_ID}.jsonl`) || "", SESSION_ID);
    expect(persisted?.latestCursor).toBe("cursor-full");
    expect(persisted?.rows.map((item) => item.itemId)).toEqual(["f"]);
  });

  it("keeps the cache and retries the delta after a network error", async () => {
    const recoveredFull = makeResult({ messages: [row("f", "full")], latestCursor: "cursor-full" });
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "first")], latestCursor: "cursor-1" }))
      .mockRejectedValueOnce(new Error("request timeout (12000ms)"))
      .mockResolvedValueOnce(recoveredFull);
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    const second = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(second).toBe(recoveredFull);
    expect(fetchMock).toHaveBeenNthCalledWith(2, SESSION_ID, "/workspace", { sinceCursor: "cursor-1" });
    expect(fetchMock).toHaveBeenNthCalledWith(3, SESSION_ID, "/workspace");
  });

  it("propagates the error when both the delta and the full fallback fail", async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "first")], latestCursor: "cursor-1" }))
      .mockRejectedValueOnce(new Error("network down"))
      .mockRejectedValueOnce(new Error("still down"));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await expect(controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace"))
      .rejects.toThrow("still down");

    // ネットワークエラーではキャッシュを破棄しない: 次回も差分から試す。
    fetchMock.mockResolvedValueOnce(makeResult({ messages: [], latestCursor: "cursor-1", moreAfter: false }));
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    expect(fetchMock).toHaveBeenLastCalledWith(SESSION_ID, "/workspace", { sinceCursor: "cursor-1" });
  });

  it("does not cache responses from servers without latestCursor (legacy behavior)", async () => {
    const fetchMock = jest.fn().mockResolvedValue(makeResult({
      messages: [row("a", "first")],
      latestCursor: null,
    }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    // 2回とも全量取得(sinceCursorなし)。
    expect(fetchMock).toHaveBeenNthCalledWith(1, SESSION_ID, "/workspace");
    expect(fetchMock).toHaveBeenNthCalledWith(2, SESSION_ID, "/workspace");
    await controller.flushPendingWrites();
    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl`)).toBe(false);
  });

  it("does not cache a full result whose restored session id mismatches", async () => {
    const fetchMock = jest.fn().mockResolvedValue(makeResult({
      threadId: "some-other-session",
      messages: [row("a", "first")],
      latestCursor: "cursor-1",
    }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(fetchMock).toHaveBeenNthCalledWith(2, SESSION_ID, "/workspace");
  });

  it("uses live state from the first delta response and metadata from the last", async () => {
    const liveStatePromise = Promise.resolve(null);
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages: [row("a", "first")], latestCursor: "cursor-1" }))
      .mockResolvedValueOnce(makeResult({
        messages: [row("b", "tool: Read file.ts")],
        latestCursor: "cursor-2",
        moreAfter: true,
        hasRunningTurn: true,
        threadStatusType: "active",
        runningTurn: { status: "running", summary: "working", startedAt: "s", updatedAt: "u" },
        liveStatePromise,
      }))
      .mockResolvedValueOnce(makeResult({
        messages: [row("c", "done")],
        latestCursor: "cursor-3",
        moreAfter: false,
        hasRunningTurn: false,
        contextUsedPct: 77,
      }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    const second = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(second.hasRunningTurn).toBe(true);
    expect(second.threadStatusType).toBe("active");
    expect(second.liveStatePromise).toBe(liveStatePromise);
    expect(second.contextUsedPct).toBe(77);
    expect(second.latestToolLabel).toBe("Read");
  });
});

describe("persistence", () => {
  it("hydrates the cache from disk in a fresh controller instance", async () => {
    const fetchMock1 = jest.fn().mockResolvedValueOnce(makeResult({
      messages: [row("a", "first"), row("b", "second")],
      latestCursor: "cursor-1",
      olderCursor: "older-1",
    }));
    const controller1 = makeController(fetchMock1);
    await controller1.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller1.flushPendingWrites();

    const fetchMock2 = jest.fn().mockResolvedValueOnce(makeResult({
      messages: [row("c", "third")],
      latestCursor: "cursor-2",
      moreAfter: false,
    }));
    const controller2 = makeController(fetchMock2);
    const restored = await controller2.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(fetchMock2).toHaveBeenCalledWith(SESSION_ID, "/workspace", { sinceCursor: "cursor-1" });
    expect(restored.messages.map((item) => item.itemId)).toEqual(["a", "b", "c"]);
    expect(restored.olderCursor).toBe("older-1");
  });

  it.each([5, 6])("previews v%i without clearing it on failure, then resumes deltas after a verified refresh", async (v) => {
    const path = `${CACHE_DIR}${SESSION_ID}.jsonl`;
    const oldRow = row("parent", "old");
    const oldFile = [JSON.stringify({ v, sessionId: SESSION_ID, latestCursor: "old" }), JSON.stringify(oldRow)].join("\n");
    mockFiles.set(path, oldFile);
    mockFiles.set(`${CACHE_DIR}index.json`, JSON.stringify({ version: 5, sessions: { [SESSION_ID]: { bytes: oldFile.length } } }));
    const fresh = makeResult({ messages: [{ ...oldRow, inheritedFromParent: true }], latestCursor: "new" });
    const fetch = jest.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce(makeResult({ latestCursor: "new" }));
    const controller = makeController(fetch);
    const onCached = jest.fn();
    await expect(controller.fetchRunnerSessionMessagesCached(SESSION_ID, undefined, { onCached })).rejects.toThrow("offline");
    await controller.flushPendingWrites();
    expect(onCached).toHaveBeenCalledWith([oldRow]);
    expect(mockFiles.get(path)).toBe(oldFile);
    expect(await controller.fetchRunnerSessionMessagesCached(SESSION_ID)).toBe(fresh);
    expect(fetch).toHaveBeenNthCalledWith(2, SESSION_ID, undefined);
    await controller.flushPendingWrites();
    const reopened = await makeController(fetch).fetchRunnerSessionMessagesCached(SESSION_ID);
    expect(fetch).toHaveBeenLastCalledWith(SESSION_ID, undefined, { sinceCursor: "new" });
    expect(reopened.messages).toEqual(fresh.messages);
  });

  it("wipes the cache directory when the index version mismatches", async () => {
    mockFiles.set(`${CACHE_DIR}index.json`, JSON.stringify({ version: 999, sessions: {
      [SESSION_ID]: { bytes: 10, lastAccessAtMs: 1, updatedAtMs: 1 },
    } }));
    mockFiles.set(`${CACHE_DIR}${SESSION_ID}.jsonl`, "stale contents");
    const fetchMock = jest.fn().mockResolvedValueOnce(makeResult({
      messages: [row("a", "first")],
      latestCursor: "cursor-1",
    }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    // version不一致→全破棄→ミス扱いの全文取得。
    expect(fetchMock).toHaveBeenCalledWith(SESSION_ID, "/workspace");
    expect(mockFiles.get(`${CACHE_DIR}${SESSION_ID}.jsonl`)).not.toBe("stale contents");
  });

  it.each(["invalid JSON", "missing last row"])("recovers from %s with one full fetch and no partial preview", async (damage) => {
    const path = `${CACHE_DIR}${SESSION_ID}.jsonl`;
    const messages = [row("a", "first"), row("b", "second")];
    const writer = makeController(jest.fn().mockResolvedValueOnce(makeResult({ messages })));
    await writer.fetchRunnerSessionMessagesCached(SESSION_ID);
    await writer.flushPendingWrites();
    const file = mockFiles.get(path)!;
    mockFiles.set(path, damage === "invalid JSON" ? "{broken" : file.slice(0, file.lastIndexOf("\n")));

    const fetch = jest.fn()
      .mockResolvedValueOnce(makeResult({ messages, latestCursor: "fresh" }))
      .mockResolvedValueOnce(makeResult({ messages: [row("c", "third")] }));
    const reader = makeController(fetch);
    const onCached = jest.fn();
    const restored = await reader.fetchRunnerSessionMessagesCached(SESSION_ID, undefined, { onCached });
    expect(onCached).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(SESSION_ID, undefined);
    expect(restored.messages).toEqual(messages);
    await reader.flushPendingWrites();

    const reopened = await makeController(fetch).fetchRunnerSessionMessagesCached(SESSION_ID);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(SESSION_ID, undefined, { sinceCursor: "fresh" });
    expect(reopened.messages).toEqual([...messages, row("c", "third")]);
  });

  it("trims oversized sessions on write and invalidates olderCursor", async () => {
    const bigRows = [row("a", "x".repeat(300)), row("b", "y".repeat(300)), row("c", "z".repeat(300))];
    const fetchMock = jest.fn().mockResolvedValueOnce(makeResult({
      messages: bigRows,
      latestCursor: "cursor-1",
      olderCursor: "older-1",
    }));
    const controller = makeController(fetchMock, { maxSessionBytes: 800 });

    const result = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    // 返却値はトリムしない(表示は全量)。
    expect(result.messages).toHaveLength(3);
    await controller.flushPendingWrites();

    const persisted = parseSessionCacheFile(mockFiles.get(`${CACHE_DIR}${SESSION_ID}.jsonl`) || "", SESSION_ID);
    expect(persisted?.rows.map((item) => item.itemId)).toEqual(["b", "c"]);
    expect(persisted?.olderCursor).toBeNull();
  });

  it("evicts least recently used sessions when the total cache exceeds the limit", async () => {
    const otherSessionId = "0198a2b4-2222-7ccc-8ddd-eeeeffff0000";
    let clock = 1_000;
    const fullFor = (threadId: string) => makeResult({
      threadId,
      messages: [row("a", "x".repeat(400))],
      latestCursor: "cursor-1",
    });
    const fetchMock = jest.fn().mockImplementation(async (sessionId: string) => fullFor(sessionId));
    const controller = makeController(fetchMock, {
      maxTotalBytes: 600,
      now: () => (clock += 1),
    });

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller.flushPendingWrites();
    await controller.fetchRunnerSessionMessagesCached(otherSessionId, "/workspace");
    await controller.flushPendingWrites();

    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl`)).toBe(false);
    expect(mockFiles.has(`${CACHE_DIR}${otherSessionId}.jsonl`)).toBe(true);
    const index = JSON.parse(mockFiles.get(`${CACHE_DIR}index.json`) || "{}");
    expect(Object.keys(index.sessions || {})).toEqual([otherSessionId]);
  });

  it("cleans up orphan session files missing from the index at startup", async () => {
    mockFiles.set(`${CACHE_DIR}index.json`, JSON.stringify({ version: 1, sessions: {} }));
    mockFiles.set(`${CACHE_DIR}orphan-session.jsonl`, "leftover");
    const fetchMock = jest.fn().mockResolvedValueOnce(makeResult({
      messages: [row("a", "first")],
      latestCursor: "cursor-1",
    }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller.flushPendingWrites();

    expect(mockFiles.has(`${CACHE_DIR}orphan-session.jsonl`)).toBe(false);
  });

  it("cleans up orphan .pending files left by interrupted writes at startup", async () => {
    mockFiles.set(`${CACHE_DIR}index.json`, JSON.stringify({ version: 1, sessions: {} }));
    mockFiles.set(`${CACHE_DIR}${SESSION_ID}.jsonl.pending`, "partial write");
    mockFiles.set(`${CACHE_DIR}index.json.pending`, "partial index");
    const fetchMock = jest.fn().mockResolvedValueOnce(makeResult({
      messages: [row("a", "first")],
      latestCursor: "cursor-1",
    }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl.pending`)).toBe(false);
    expect(mockFiles.has(`${CACHE_DIR}index.json.pending`)).toBe(false);
  });

  it("restores pending writes after a flush failure so a later flush persists them", async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(makeResult({
      messages: [row("a", "first")],
      latestCursor: "cursor-1",
    }));
    const controller = makeController(fetchMock);
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    mockWriteError = new Error("disk full");
    await controller.flushPendingWrites();
    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl`)).toBe(false);

    await controller.flushPendingWrites();
    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl`)).toBe(true);
    const persisted = parseSessionCacheFile(mockFiles.get(`${CACHE_DIR}${SESSION_ID}.jsonl`) || "", SESSION_ID);
    expect(persisted?.rows.map((item) => item.itemId)).toEqual(["a"]);
  });
});

describe("trimmed sessions", () => {
  const bigRows = [row("a", "x".repeat(300)), row("b", "y".repeat(300)), row("c", "z".repeat(300))];

  it("refetches the full history on the next open to restore olderCursor, then resumes deltas", async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({
        messages: bigRows,
        latestCursor: "cursor-1",
        olderCursor: "older-1",
      }))
      .mockResolvedValueOnce(makeResult({
        messages: [row("s", "small")],
        latestCursor: "cursor-2",
        olderCursor: "older-2",
      }))
      .mockResolvedValueOnce(makeResult({
        messages: [],
        latestCursor: "cursor-2",
        moreAfter: false,
      }));
    const controller = makeController(fetchMock, { maxSessionBytes: 800 });

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    // トリム済みエントリは次のオープンで全文取得に切り替え、olderCursorを取り直す。
    const second = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    expect(fetchMock).toHaveBeenNthCalledWith(2, SESSION_ID, "/workspace");
    expect(second.olderCursor).toBe("older-2");

    // 全文結果が上限内ならtrimmed解除され、以降は差分に戻る。
    const third = await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    expect(fetchMock).toHaveBeenNthCalledWith(3, SESSION_ID, "/workspace", { sinceCursor: "cursor-2" });
    expect(third.olderCursor).toBe("older-2");
  });

  it("persists the trimmed flag so a fresh controller also refetches in full", async () => {
    const fetchMock1 = jest.fn().mockResolvedValueOnce(makeResult({
      messages: bigRows,
      latestCursor: "cursor-1",
      olderCursor: "older-1",
    }));
    const controller1 = makeController(fetchMock1, { maxSessionBytes: 800 });
    await controller1.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller1.flushPendingWrites();

    const fetchMock2 = jest.fn().mockResolvedValueOnce(makeResult({
      messages: [row("s", "small")],
      latestCursor: "cursor-2",
      olderCursor: "older-2",
    }));
    const controller2 = makeController(fetchMock2, { maxSessionBytes: 800 });
    const restored = await controller2.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");

    expect(fetchMock2).toHaveBeenCalledWith(SESSION_ID, "/workspace");
    expect(restored.olderCursor).toBe("older-2");
  });
});

describe("empty sessions", () => {
  it("does not persist a session with zero rows", async () => {
    const fetchMock = jest.fn().mockResolvedValue(makeResult({
      messages: [],
      latestCursor: "cursor-1",
    }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller.flushPendingWrites();

    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl`)).toBe(false);
    const index = JSON.parse(mockFiles.get(`${CACHE_DIR}index.json`) || "{}");
    expect(Object.keys(index.sessions || {})).toEqual([]);

    // 2回目も全量取得のまま(sinceCursorなし)。
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    expect(fetchMock).toHaveBeenNthCalledWith(2, SESSION_ID, "/workspace");
  });

  it("drops an existing cache entry when the session becomes empty", async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(makeResult({
        messages: [row("a", "first")],
        latestCursor: "cursor-1",
      }))
      .mockRejectedValueOnce(new Error("request timeout (12000ms)"))
      .mockResolvedValueOnce(makeResult({
        messages: [],
        latestCursor: "cursor-2",
      }));
    const controller = makeController(fetchMock);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller.flushPendingWrites();
    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl`)).toBe(true);

    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await controller.flushPendingWrites();

    expect(mockFiles.has(`${CACHE_DIR}${SESSION_ID}.jsonl`)).toBe(false);
    fetchMock.mockResolvedValueOnce(makeResult({ messages: [row("n", "new")], latestCursor: "cursor-3" }));
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    expect(fetchMock).toHaveBeenLastCalledWith(SESSION_ID, "/workspace");
  });
});

describe("verified owner cache boundary", () => {
  it("discards an old owner request delayed in cache IO before it can fetch or publish", async () => {
    const seed = makeController(jest.fn().mockResolvedValue(makeResult({ messages: [row("seed", "old owner")], latestCursor: "seed" })), { cacheScope: "owner-a" });
    await seed.fetchRunnerSessionMessagesCached(SESSION_ID);
    await seed.flushPendingWrites();
    const fs = require("expo-file-system/legacy");
    const originalRead = fs.readAsStringAsync.getMockImplementation();
    let resume!: () => void;
    fs.readAsStringAsync.mockImplementationOnce(async (path: string) => {
      await new Promise<void>((resolve) => { resume = resolve; });
      return originalRead(path);
    });
    let current = true;
    const oldFetch = jest.fn(); const cached = jest.fn();
    const oldController = makeController(oldFetch, { cacheScope: "owner-a", isCurrent: () => current });
    const request = oldController.fetchRunnerSessionMessagesCached(SESSION_ID, undefined, { onCached: cached });
    while (!resume) await Promise.resolve();
    current = false; resume();
    await expect(request).rejects.toMatchObject({ code: "stale_cache_scope" });
    expect(oldFetch).not.toHaveBeenCalled(); expect(cached).not.toHaveBeenCalled();
    const nextFetch = jest.fn().mockResolvedValue(makeResult({ messages: [row("new", "new owner")], latestCursor: "new" }));
    const next = makeController(nextFetch, { cacheScope: "owner-b" });
    await next.fetchRunnerSessionMessagesCached(SESSION_ID); await next.flushPendingWrites();
    expect(mockFiles.get(`${CACHE_DIR}owner-a/${SESSION_ID}.jsonl`)).not.toContain("new owner");
    expect(mockFiles.get(`${CACHE_DIR}owner-b/${SESSION_ID}.jsonl`)).toContain("new owner");
  });

  it("keeps the tail in the owner index and updates title and unread without fetching history", async () => {
    const fetch = jest.fn().mockResolvedValueOnce(makeResult({
      messages: [row("a", "title"), row("b", "x".repeat(1024) + "tail"), row("c", "inherited", { inheritedFromParent: true })],
    })).mockResolvedValueOnce(makeResult());
    const controller = makeController(fetch, { cacheScope: "owner-a" });
    const preview = { sessionId: SESSION_ID, backendId: "claude", directory: "/workspace",
      directoryName: "Workspace", title: "old", unread: true, updatedAt: "2026-08-07" };
    await controller.sessionPreviews!.read();
    controller.sessionPreviews!.update([preview], new Set());
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", { backendId: "claude" });
    await controller.flushPendingWrites();
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", { backendId: "claude" });
    await controller.flushPendingWrites();
    expect(fetch).toHaveBeenLastCalledWith(SESSION_ID, "/workspace", { backendId: "claude", sinceCursor: "cursor-1" });
    controller.sessionPreviews!.update([{ ...preview, title: "new", unread: false }], new Set());
    await controller.flushPendingWrites();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(makeController(fetch, { cacheScope: null }).sessionPreviews).toBeUndefined();
    await expect(makeController(fetch, { cacheScope: "owner-b" }).sessionPreviews!.read()).resolves.toEqual([]);
    const reader = makeController(fetch, { cacheScope: "owner-a" });
    await expect(reader.sessionPreviews!.read()).resolves.toEqual([{
      ...preview, title: "new", unread: false, lastMessageContent: "x".repeat(176) + "tail",
    }]);
    const path = CACHE_DIR + "owner-a/index.json";
    const index = JSON.parse(mockFiles.get(path)!);
    index.sessions["claude--" + SESSION_ID].preview.sessionId = "other";
    mockFiles.set(path, JSON.stringify(index));
    await expect(makeController(fetch, { cacheScope: "owner-a" }).sessionPreviews!.read()).resolves.toEqual([]);
  });

  it("forgets confirmed missing previews across restarts only for the matching backend and path", async () => {
    const fetch = jest.fn().mockResolvedValue(makeResult({ messages: [row("a", "message")] }));
    const controller = makeController(fetch, { cacheScope: "owner" });
    const preview = { sessionId: SESSION_ID, backendId: "codex", directory: "/workspace",
      directoryName: "Workspace", title: "old", unread: false, updatedAt: "2026-08-07" };
    await controller.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    const cache = controller.sessionPreviews!;
    cache.update([preview], new Set());
    cache.update([], new Set([sessionPreviewKey({ ...preview, backendId: "claude" }),
      sessionPreviewKey({ ...preview, directory: "/other" })]));
    await expect(cache.read()).resolves.toHaveLength(1);
    cache.update([{ ...preview, directory: "/other" }], new Set());
    expect((await cache.read()).some((row) => row.directory === "/other")).toBe(false);
    cache.update([], new Set([sessionPreviewKey(preview)]));
    await controller.flushPendingWrites();
    await expect(makeController(fetch, { cacheScope: "owner" }).sessionPreviews!.read()).resolves.toEqual([]);
    expect(mockFiles.has(CACHE_DIR + "owner/" + SESSION_ID + ".jsonl")).toBe(true);
  });

  it("does not persist rows belonging to a different verified media owner", async () => {
    const fetch = jest.fn().mockResolvedValue(makeResult({ messages: [row("image", "", { mediaIdentity: { storeId: "store-b", subjectId: "b" } })] }));
    const controller = makeController(fetch, { cacheScope: "owner-a", mediaIdentity: { storeId: "store-a", subjectId: "a" } });
    await expect(controller.fetchRunnerSessionMessagesCached(SESSION_ID)).rejects.toMatchObject({ code: "media_scope_mismatch" });
    await controller.flushPendingWrites();
    expect(mockFiles.has(`${CACHE_DIR}owner-a/${SESSION_ID}.jsonl`)).toBe(false);
  });
});

describe("session history across Runner reconnection", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  }

  async function setup(fetchSessionMessages: jest.Mock) {
    const snapshot = { generation: 1, connectionScopeGeneration: 1 };
    let notify = () => {};
    const manager = {
      subscribeSnapshot: (listener: () => void) => { notify = listener; return () => {}; },
      getSnapshot: () => snapshot,
    } as unknown as RunnerWebSocketManager;
    const verify = deferred<{ storeId: string; subjectId: string }>();
    (requestChatMedia as jest.Mock).mockReturnValue(verify.promise);
    const hook = await renderHook((runnerToken: string) => ({
      ...usePanelHydrationGuard(),
      ...useSessionMessagesCacheController({ runnerUrl: "https://runner", runnerToken, manager, fetchSessionMessages }),
    }), { initialProps: "token" });
    return { ...hook, snapshot, verify, notify: () => notify() };
  }

  it("backs off failed history reads at 1, 2 and 4 seconds before offering manual retry", async () => {
    jest.useFakeTimers();
    const error = new TypeError("Network request failed");
    const fetch = jest.fn().mockRejectedValue(error);
    const { result } = await renderHook(() => ({
      ...usePanelHydrationGuard(), ...useSessionMessagesCacheController({ fetchSessionMessages: fetch }),
    }));
    const { isCurrent, waitForRetry } = result.current.beginPanelHydration("popup");
    const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/repo", {
      isCurrentHydration: isCurrent, waitForRetry,
    }).catch((reason) => reason);
    for (const [index, delay] of [1000, 2000, 4000].entries()) {
      await jest.advanceTimersByTimeAsync(delay - 1);
      expect(fetch).toHaveBeenCalledTimes(index + 1);
      await jest.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(index + 2);
    }
    await expect(request).resolves.toBe(error);
  });

  it.each(["dismiss", "replace", "abort", "ready"])("handles %s during a delayed history retry", async (action) => {
    jest.useFakeTimers();
    const error = Object.assign(new Error("gateway unavailable"), { status: 503 });
    const fetch = jest.fn().mockRejectedValueOnce(error).mockResolvedValue(makeResult());
    const { result } = await renderHook(() => ({
      ...usePanelHydrationGuard(), ...useSessionMessagesCacheController({ fetchSessionMessages: fetch }),
    }));
    const controller = new AbortController();
    const { isCurrent, isLatest, waitForRetry } = result.current.beginPanelHydration("popup", controller.signal);
    const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/repo", {
      isCurrentHydration: isCurrent, waitForRetry,
    }).catch((reason) => reason);
    await jest.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(1);
    if (action === "ready") result.current.resumePanelRetry("popup", 2);
    if (action === "dismiss") result.current.invalidatePanelHydration("popup");
    if (action === "replace") result.current.beginPanelHydration("popup");
    if (action === "abort") controller.abort();
    await expect(request).resolves.toEqual(action === "ready" ? makeResult() : error);
    expect(isLatest()).toBe(action === "ready" || action === "abort");
    await jest.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledTimes(action === "ready" ? 2 : 1);
  });

  it.each([
    new Error("session not found"),
    new Error("runner_ws_auth_failed"),
    new Error("runner_ws_not_ready: idle (runner_token_required)"),
    new Error("runner_ws_not_ready: idle (cloudflare_access_credentials_required)"),
    Object.assign(new Error("Network request failed"), { status: 403 }),
  ])("does not retry permanent failure %s", async (error) => {
    const fetch = jest.fn().mockRejectedValue(error);
    const { result } = await renderHook(() => useSessionMessagesCacheController({ fetchSessionMessages: fetch }));
    const waitForRetry = jest.fn();
    await expect(result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/repo", {
      isCurrentHydration: () => true, waitForRetry,
    })).rejects.toBe(error);
    expect(waitForRetry).not.toHaveBeenCalled();
  });

  it("does not retry a transient failure under a changed owner", async () => {
    const fetch = jest.fn().mockRejectedValue(new Error("runner_ws_disconnected"));
    const { result, verify, snapshot, rerender } = await setup(fetch);
    await act(async () => verify.resolve({ storeId: "store", subjectId: "A" }));
    const waiting = deferred<void>();
    const started = deferred<void>();
    const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/repo", {
      isCurrentHydration: () => true, waitForRetry: () => { started.resolve(); return waiting.promise; },
    });
    await started.promise;
    (requestChatMedia as jest.Mock).mockResolvedValue({ storeId: "store", subjectId: "B" });
    snapshot.generation++;
    await rerender("token");
    waiting.resolve();
    await expect(request).rejects.toMatchObject({ code: "stale_cache_scope" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("previews a verified popup cache during startup without a duplicate full history request", async () => {
    const owner = JSON.stringify(["store", "owner"]);
    const cachedRow = row("old", "last synchronized");
    const seed = makeController(jest.fn().mockResolvedValue(makeResult({ messages: [cachedRow] })), { cacheScope: owner });
    await seed.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await seed.flushPendingWrites();
    const delta = deferred<RunnerSessionMessagesResult>();
    const fetch = jest.fn().mockReturnValue(delta.promise);
    const { result, verify } = await setup(fetch);
    const onCached = jest.fn();
    const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
      backendId: "codex", isCurrentHydration: () => true, onCached,
    });
    expect(onCached).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => verify.resolve({ storeId: "store", subjectId: "owner" }));
    expect(onCached).toHaveBeenCalledWith([cachedRow]);
    expect(result.current.syncingHistory).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(SESSION_ID, "/workspace", { backendId: "codex", sinceCursor: "cursor-1" });
    const freshRow = row("new", "notification");
    await act(async () => {
      delta.resolve(makeResult({ messages: [freshRow], latestCursor: "cursor-2" }));
      await expect(request).resolves.toMatchObject({ messages: [cachedRow, freshRow] });
    });
    expect(result.current.syncingHistory).toBe(false);
  });

  it("tracks overlapping cache hits through full fallback and stops on failure", async () => {
    const first = deferred<RunnerSessionMessagesResult>();
    const second = deferred<RunnerSessionMessagesResult>();
    const fallback = deferred<RunnerSessionMessagesResult>();
    const fetch = jest.fn().mockResolvedValueOnce(makeResult({ messages: [row("old", "cached")] }))
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(fallback.promise);
    const { result } = await renderHook(() => useSessionMessagesCacheController({ fetchSessionMessages: fetch }));
    const read = () => result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await read();
    expect(result.current.syncingHistory).toBe(false);
    let firstRead!: ReturnType<typeof read>;
    let secondRead!: ReturnType<typeof read>;
    await act(async () => { firstRead = read(); secondRead = read(); });
    expect(result.current.syncingHistory).toBe(true);
    await act(async () => {
      first.resolve(makeResult());
      await firstRead;
    });
    expect(result.current.syncingHistory).toBe(true);
    await act(async () => { second.reject(new Error("delta failed")); });
    expect(result.current.syncingHistory).toBe(true);
    await act(async () => {
      fallback.reject(new Error("offline"));
      await expect(secondRead).rejects.toThrow("offline");
    });
    expect(result.current.syncingHistory).toBe(false);
  });

  it("keeps the indicator through retry but ignores a dismissed panel before the server replies", async () => {
    const retry = deferred<void>();
    const offline = new TypeError("Network request failed");
    const fetch = jest.fn().mockResolvedValueOnce(makeResult({ messages: [row("old", "cached")] }))
      .mockRejectedValue(offline);
    const { result, rerender } = await renderHook(() => useSessionMessagesCacheController({ fetchSessionMessages: fetch }));
    await result.current.fetchRunnerSessionMessagesCached(SESSION_ID);
    let current = true;
    let request!: Promise<RunnerSessionMessagesResult>;
    await act(async () => {
      request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
        isCurrentHydration: () => current, waitForRetry: () => retry.promise,
      });
    });
    expect(result.current.syncingHistory).toBe(true);
    current = false;
    await rerender(undefined);
    expect(result.current.syncingHistory).toBe(false);
    await act(async () => {
      retry.resolve();
      await expect(request).rejects.toBe(offline);
    });
  });

  it.each([
    { verified: true, reconnect: "B" },
    { verified: false, reconnect: "B" },
    { verified: true, reconnect: "timeout" },
    { verified: true, reconnect: "A" },
  ])("binds retries to the first verified owner (initially verified=$verified, reconnect=$reconnect)", async ({ verified, reconnect }) => {
    jest.useFakeTimers();
    const seed = makeController(jest.fn().mockResolvedValue(makeResult({ messages: [row("b", "owner B")] })),
      { cacheScope: JSON.stringify(["store", "B"]) });
    await seed.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace");
    await seed.flushPendingWrites();

    const pending = deferred<RunnerSessionMessagesResult>();
    const fetch = jest.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(makeResult());
    const { result, verify, snapshot, rerender } = await setup(fetch);
    const verifyA = () => verify.resolve({ storeId: "store", subjectId: "A" });
    if (verified) await act(async () => verifyA());
    const onCached = jest.fn();
    const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
      backendId: "codex", isCurrentHydration: () => true, onCached,
    }).catch((error) => error);
    if (!verified) await act(async () => verifyA());
    await jest.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    const next = deferred<{ storeId: string; subjectId: string }>();
    (requestChatMedia as jest.Mock).mockReturnValue(next.promise);
    snapshot.generation++;
    await rerender("token");
    await act(async () => pending.resolve(makeResult()));
    expect(fetch).toHaveBeenCalledTimes(1);
    if (reconnect === "timeout") await jest.advanceTimersByTimeAsync(310);
    else await act(async () => next.resolve({ storeId: "store", subjectId: reconnect }));
    expect(onCached).not.toHaveBeenCalled();
    if (reconnect === "A") {
      expect(fetch).toHaveBeenCalledTimes(2);
      await expect(request).resolves.toEqual(makeResult());
    } else {
      expect(fetch).toHaveBeenCalledTimes(1);
      await expect(request).resolves.toMatchObject({ code: "stale_cache_scope" });
    }
  });

  it.each(["same", "different", "timeout", "dismissed", "replaced", "credentials", "failed", "reconnected"])(
    "waits for a late owner check only for the current popup (%s)", async (outcome) => {
      jest.useFakeTimers();
      const first = deferred<RunnerSessionMessagesResult>();
      const fresh = makeResult({ messages: [row("new", "recovered")] });
      const fetch = jest.fn().mockReturnValueOnce(first.promise).mockResolvedValue(fresh);
      const { result, verify, snapshot, rerender } = await setup(fetch);
      const owner = { storeId: "store", subjectId: "A" };
      await act(async () => verify.resolve(owner));
      const popup = result.current.beginPanelHydration("popup");
      const waitForRetry = jest.fn(popup.waitForRetry);
      const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
        isCurrentHydration: popup.isCurrent, waitForRetry,
      }).catch((error) => error);
      await jest.advanceTimersByTimeAsync(0);
      const check = deferred<typeof owner>();
      (requestChatMedia as jest.Mock).mockReturnValue(check.promise);
      snapshot.generation++;
      await rerender("token");
      await act(async () => first.resolve(makeResult()));
      await jest.advanceTimersByTimeAsync(1740);
      result.current.resumePanelRetry("popup", snapshot.generation);
      await jest.advanceTimersByTimeAsync(560);
      expect(fetch).toHaveBeenCalledTimes(1);

      if (outcome === "dismissed") result.current.invalidatePanelHydration("popup");
      if (outcome === "replaced") result.current.beginPanelHydration("popup");
      if (outcome === "credentials") await rerender("other");
      if (outcome === "timeout") await jest.advanceTimersByTimeAsync(15_000);
      if (outcome === "reconnected") {
        const latest = deferred<typeof owner>();
        (requestChatMedia as jest.Mock).mockReturnValue(latest.promise);
        snapshot.generation++;
        await rerender("token");
        result.current.resumePanelRetry("popup", snapshot.generation);
        await act(async () => check.resolve(owner));
        expect(fetch).toHaveBeenCalledTimes(1);
        await act(async () => latest.resolve(owner));
      } else if (outcome === "failed") check.reject(new Error("offline"));
      else await act(async () => check.resolve(outcome === "different" ? { ...owner, subjectId: "B" } : owner));
      if (outcome === "same" || outcome === "reconnected") {
        await expect(request).resolves.toEqual(fresh);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(requestChatMedia).toHaveBeenCalledTimes(snapshot.generation);
        expect(waitForRetry).toHaveBeenCalledTimes(snapshot.generation - 1);
        popup.finish();
        expect(result.current.isPanelHydrationPending("popup", snapshot.generation)).toBe(true);
      } else {
        await expect(request).resolves.toMatchObject({ code: "stale_cache_scope" });
        expect(fetch).toHaveBeenCalledTimes(1);
      }
    },
  );

  it("does not start an uncached read while digesting a timely identity response", async () => {
    jest.useFakeTimers();
    const digest = deferred<string>();
    const hash = jest.spyOn(Crypto, "digestStringAsync").mockReturnValueOnce(digest.promise);
    try {
      const fetch = jest.fn().mockResolvedValue(makeResult());
      const { result, verify } = await setup(fetch);
      const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
        isCurrentHydration: () => true,
      });
      await jest.advanceTimersByTimeAsync(290);
      await act(async () => verify.resolve({ storeId: "store", subjectId: "A" }));
      await jest.advanceTimersByTimeAsync(100);
      expect(fetch).not.toHaveBeenCalled();
      await act(async () => digest.resolve("owner-A"));
      await expect(request).resolves.toEqual(makeResult());
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      hash.mockRestore();
    }
  });

  it("continues directly to the server when owner verification stalls", async () => {
    jest.useFakeTimers();
    try {
      const fetch = jest.fn().mockResolvedValue(makeResult());
      const { result } = await setup(fetch);
      const onCached = jest.fn();
      const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
        backendId: "codex", isCurrentHydration: () => true, onCached,
      });
      await jest.advanceTimersByTimeAsync(310);
      await request;
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(onCached).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  afterEach(() => { jest.useRealTimers(); });

  // Verification can also finish after the bounded wait, while a network read is running.
  it.each([true, false])("retries startup history after owner verification only for the current selection (current=%s)", async (current) => {
    jest.useFakeTimers();
    const pending = deferred<RunnerSessionMessagesResult>();
    const fresh = makeResult({ messages: [row("fresh", "latest")] });
    const fetch = jest.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(fresh);
    const { result, verify } = await setup(fetch);
    let selected = SESSION_ID;
    const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
      backendId: "codex", isCurrentHydration: () => selected === SESSION_ID,
    });
    await jest.advanceTimersByTimeAsync(310);
    if (!current) selected = "other";
    await act(async () => verify.resolve({ storeId: "store", subjectId: "owner" }));
    pending.resolve(makeResult());
    if (current) {
      await expect(request).resolves.toEqual(fresh);
      expect(fetch).toHaveBeenCalledTimes(2);
    } else {
      await expect(request).rejects.toMatchObject({ code: "stale_cache_scope" });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps the same popup request through socket generation and cache verification changes", async () => {
    jest.useFakeTimers();
    const first = deferred<RunnerSessionMessagesResult>();
    const reconnect = deferred<RunnerSessionMessagesResult>();
    const fresh = makeResult({ messages: [row("fresh", "latest")] });
    const fetch = jest.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(reconnect.promise).mockResolvedValue(fresh);
    const { result, rerender, snapshot, verify } = await setup(fetch);
    const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
      backendId: "claude", isCurrentHydration: () => true,
    });
    await jest.advanceTimersByTimeAsync(310);
    snapshot.generation++;
    await rerender("token");
    await jest.advanceTimersByTimeAsync(310);
    await act(async () => first.resolve(makeResult()));
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => verify.resolve({ storeId: "store", subjectId: "owner" }));
    reconnect.resolve(makeResult());
    await expect(request).resolves.toEqual(fresh);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenLastCalledWith(SESSION_ID, "/workspace", { backendId: "claude" });
  });

  it.each(["dismissed", "preview", "credentials", "scope"])("does not retry stale history after %s", async (reason) => {
    jest.useFakeTimers();
    const pending = deferred<RunnerSessionMessagesResult>();
    const fetch = jest.fn().mockReturnValue(pending.promise);
    const { result, rerender, snapshot, notify } = await setup(fetch);
    let selected = true;
    const request = result.current.fetchRunnerSessionMessagesCached(SESSION_ID, "/workspace", {
      isCurrentHydration: reason === "preview" ? undefined : () => selected,
    });
    await jest.advanceTimersByTimeAsync(310);
    selected = reason !== "dismissed";
    if (reason === "credentials") await rerender("different");
    else {
      if (reason === "scope") snapshot.connectionScopeGeneration++;
      else snapshot.generation++;
      await act(async () => notify());
    }
    pending.resolve(makeResult());
    await expect(request).rejects.toMatchObject({ code: "stale_cache_scope" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
