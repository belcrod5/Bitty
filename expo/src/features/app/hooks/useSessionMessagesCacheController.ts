import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import * as FileSystem from "expo-file-system/legacy";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Crypto from "expo-crypto";
import { requestChatMedia } from "../utils/chatMedia";
import type { MediaIdentity } from "../../agent/media";
import { parseOptionalSessionId } from "../utils/llmSession";
import {
  createEmptySessionCacheIndex,
  isCacheSafeSessionId,
  isValidSessionPreview,
  sessionMessageCacheKey,
  sessionPreviewKey,
  mergeSessionMessageRows,
  parseSessionCacheFile,
  parseSessionCacheIndex,
  selectSessionCacheEvictions,
  serializeSessionCacheFile,
  serializeSessionCacheIndex,
  SESSION_MESSAGES_CACHE_DIR_NAME,
  SESSION_MESSAGES_CACHE_INDEX_FILE_NAME,
  SESSION_MESSAGES_CACHE_MAX_DELTA_CHAIN,
  SESSION_MESSAGES_CACHE_MAX_SESSION_BYTES,
  SESSION_MESSAGES_CACHE_MAX_TOTAL_BYTES,
  SESSION_MESSAGES_CACHE_WRITE_DEBOUNCE_MS,
  trimSessionRows,
  type CachedSessionMessages,
  type CachedSessionPreview,
  type SessionCacheIndex,
} from "../utils/sessionMessagesCache";
import {
  inferLatestToolLabelFromSessionMessages,
  type RunnerSessionMessage,
  type RunnerSessionMessagesResult,
} from "./useLlmSessionExplorer";

// /session-messages のメモリ+ファイル2層キャッシュ。全文フェッチをラップし、キャッシュが
// あるときは sinceCursor 差分だけ取得してローカルの行にマージする。
// - 保存するのは生の RunnerSessionMessage 行のみ(ConversationMessage は保存しない)。
// - メタ(contextUsage/runningTurn/updatedAt/modelRef 等)はキャッシュから出さず、毎回
//   サーバー応答の値を使う。キャッシュヒットでもサーバー往復は必ず1回以上行うので、
//   既存の freshness 判定・reconcile はフェッチ層の外でそのまま機能する。
// - 差分経路の失敗(409・ネットワークエラー・moreAfter連鎖上限超過)はすべて全文取得へ
//   フォールバックし、それも失敗した場合のみ従来どおりエラーを投げる。

export type FetchRunnerSessionMessagesFn = (
  sessionIdRaw: unknown,
  directoryRaw?: unknown,
  options?: { backendId?: string; cursor?: string; sinceCursor?: string; skipLiveState?: boolean },
) => Promise<RunnerSessionMessagesResult>;

type SessionDiagLogFn = (event: string, payload?: Record<string, unknown>) => void;

export type SessionMessagesCacheControllerDeps = {
  cacheScope?: string | null;
  isCurrent?: () => boolean;
  mediaIdentity?: MediaIdentity;
  fetchSessionMessages: FetchRunnerSessionMessagesFn;
  onSessionDiagLog?: SessionDiagLogFn;
  now?: () => number;
  // テスト用オーバーライド。プロダクションは sessionMessagesCache.ts の定数を使う。
  maxSessionBytes?: number;
  maxTotalBytes?: number;
  maxDeltaChains?: number;
  writeDebounceMs?: number;
};

type HistoryReadOptions = {
  backendId?: string;
  cursor?: string;
  onCached?: (rows: RunnerSessionMessage[]) => void;
  isCurrentHydration?: () => boolean;
  waitForRetry?: (delayMs: number, ownerCheck?: Promise<void>) => Promise<void>;
};

type PreviewMetadata = Omit<CachedSessionPreview, "lastMessageContent">;

export type SessionMessagesCacheController = {
  sessionPreviews?: {
    read: () => Promise<CachedSessionPreview[]>;
    update: (rows: PreviewMetadata[], missing: ReadonlySet<string>) => void;
  };
  fetchRunnerSessionMessagesCached: (
    sessionIdRaw: unknown,
    directoryRaw?: unknown,
    options?: HistoryReadOptions,
  ) => Promise<RunnerSessionMessagesResult>;
  // デバウンス中の書き込みを即時反映する(テスト・診断用)。
  flushPendingWrites: () => Promise<void>;
};

type MemoryEntry = CachedSessionMessages & {
  updatedAtMs: number;
  bytes: number;
};

const DISCARD_ERROR_CODES = new Set([
  "stale_history_cursor",
  "invalid_history_cursor",
  "conflicting_history_cursor",
  "restored_session_mismatch",
]);

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    return String((error as { code?: unknown }).code || "").trim();
  }
  return "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const HISTORY_RETRY_DELAYS_MS = [1000, 2000, 4000];

function isTransientHistoryError(error: unknown) {
  if (error instanceof Error && "status" in error) {
    return [408, 429, 500, 502, 503, 504].includes(Number(error.status));
  }
  const message = errorMessage(error);
  if (/runner_ws_auth_failed|runner_ws_url_required|runner_token_required|cloudflare_access_credentials_required/.test(message)) return false;
  return /^(Network request failed|Failed to fetch|request timeout|Agent connection changed)\b/i.test(message)
    || /^runner_ws_(disconnected|not_ready|request_timeout|connect_failed|closed_before_ready|send_failed)\b/.test(message);
}

function makeCodedError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

export function createSessionMessagesCacheController(
  deps: SessionMessagesCacheControllerDeps,
): SessionMessagesCacheController {
  const assertCurrent = () => {
    if (deps.isCurrent && !deps.isCurrent()) throw makeCodedError("stale_cache_scope", "Runner connection changed");
  };
  const fetchScoped: FetchRunnerSessionMessagesFn = async (...args) => {
    assertCurrent();
    let result: RunnerSessionMessagesResult;
    try {
      result = await deps.fetchSessionMessages(...args);
    } finally {
      assertCurrent();
    }
    if (deps.mediaIdentity && result.messages.some((row) => row.mediaIdentity
      && (row.mediaIdentity.storeId !== deps.mediaIdentity!.storeId || row.mediaIdentity.subjectId !== deps.mediaIdentity!.subjectId))) {
      throw makeCodedError("media_scope_mismatch", "History belongs to another Runner owner");
    }
    return result;
  };
  const now = deps.now ?? Date.now;
  const maxSessionBytes = deps.maxSessionBytes ?? SESSION_MESSAGES_CACHE_MAX_SESSION_BYTES;
  const maxTotalBytes = deps.maxTotalBytes ?? SESSION_MESSAGES_CACHE_MAX_TOTAL_BYTES;
  const maxDeltaChains = deps.maxDeltaChains ?? SESSION_MESSAGES_CACHE_MAX_DELTA_CHAIN;
  const writeDebounceMs = deps.writeDebounceMs ?? SESSION_MESSAGES_CACHE_WRITE_DEBOUNCE_MS;

  const entries = new Map<string, MemoryEntry>();
  let index: SessionCacheIndex | null = null;
  const previewMetadata = new Map<string, PreviewMetadata>();
  let indexDirty = false;
  let indexLoadPromise: Promise<void> | null = null;
  // 全ファイルIOを直列化するキュー(persistedSettingsFile.ts と同じパターン)。
  let ioQueue: Promise<unknown> = Promise.resolve();
  const pendingWrites = new Set<string>();
  let writeTimer: ReturnType<typeof setTimeout> | null = null;

  const diag: SessionDiagLogFn = (event, payload = {}) => {
    try {
      deps.onSessionDiagLog?.(event, payload);
    } catch {}
  };

  function cacheDirPath(): string | null {
    const base = FileSystem.cacheDirectory;
    if (!base) return null;
    return `${base}${SESSION_MESSAGES_CACHE_DIR_NAME}/${deps.cacheScope ? `${deps.cacheScope}/` : ""}`;
  }

  function enqueueIo<T>(op: () => Promise<T>): Promise<T> {
    const run = ioQueue.then(op);
    ioQueue = run.catch(() => {});
    return run;
  }

  async function writeIndexFile(dir: string) {
    if (!index) return;
    const path = `${dir}${SESSION_MESSAGES_CACHE_INDEX_FILE_NAME}`;
    const pendingPath = `${path}.pending`;
    await FileSystem.writeAsStringAsync(pendingPath, serializeSessionCacheIndex(index));
    await FileSystem.moveAsync({ from: pendingPath, to: path });
  }

  async function deleteSessionFile(dir: string, sessionId: string) {
    try {
      await FileSystem.deleteAsync(`${dir}${sessionId}.jsonl`, { idempotent: true });
    } catch {}
  }

  // 起動時(初回アクセス時)は index.json だけ読む。version不一致・破損はディレクトリごと
  // 破棄してやり直す。あわせて全体上限のLRU pruneと孤児ファイル掃除を行う。
  function ensureIndexLoaded(): Promise<void> {
    if (!indexLoadPromise) {
      indexLoadPromise = enqueueIo(async () => {
        const dir = cacheDirPath();
        if (!dir) {
          index = createEmptySessionCacheIndex();
          return;
        }
        try {
          await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
        } catch {}
        const indexPath = `${dir}${SESSION_MESSAGES_CACHE_INDEX_FILE_NAME}`;
        let loaded: SessionCacheIndex | null = null;
        let hadIndexFile = false;
        try {
          const info = await FileSystem.getInfoAsync(indexPath);
          if (info.exists) {
            hadIndexFile = true;
            loaded = parseSessionCacheIndex(await FileSystem.readAsStringAsync(indexPath));
          }
        } catch {
          loaded = null;
        }
        if (hadIndexFile && !loaded) {
          // version不一致 or 破損: キャッシュ全体を破棄。
          diag("session_messages_cache_reset", { reason: "index_version_mismatch" });
          try {
            await FileSystem.deleteAsync(dir, { idempotent: true });
            await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
          } catch {}
        }
        index = loaded ?? createEmptySessionCacheIndex();
        const evictions = selectSessionCacheEvictions(index, maxTotalBytes);
        for (const sessionId of evictions) {
          delete index.sessions[sessionId];
          await deleteSessionFile(dir, sessionId);
        }
        try {
          const names = await FileSystem.readDirectoryAsync(dir);
          for (const name of names) {
            // 書き込み途中にkillされた .pending は常にゴミ(pending→moveの2段書き込みで、
            // moveまで完了したファイルだけが有効)なので無条件に削除する。
            if (name.endsWith(".pending")) {
              try {
                await FileSystem.deleteAsync(`${dir}${name}`, { idempotent: true });
              } catch {}
              continue;
            }
            if (!name.endsWith(".jsonl")) continue;
            const sessionId = name.slice(0, -".jsonl".length);
            if (!index.sessions[sessionId]) {
              try {
                await FileSystem.deleteAsync(`${dir}${name}`, { idempotent: true });
              } catch {}
            }
          }
        } catch {}
        if (evictions.length > 0) {
          diag("session_messages_cache_pruned", { evictedCount: evictions.length, phase: "startup" });
          await writeIndexFile(dir);
        }
      }).catch((error) => {
        index = index ?? createEmptySessionCacheIndex();
        diag("session_messages_cache_index_load_failed", { message: errorMessage(error) });
      });
    }
    return indexLoadPromise;
  }

  function scheduleFlush() {
    if (writeTimer) return;
    writeTimer = setTimeout(() => {
      writeTimer = null;
      void flushPendingWrites();
    }, writeDebounceMs);
  }

  async function flushPendingWrites(): Promise<void> {
    if (writeTimer) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    await ensureIndexLoaded();
    if (deps.isCurrent && !deps.isCurrent()) return;
    const dir = cacheDirPath();
    const sessionIds = [...pendingWrites];
    pendingWrites.clear();
    const wasDirty = indexDirty;
    indexDirty = false;
    if (!dir || !index || (sessionIds.length <= 0 && !wasDirty)) return;
    await enqueueIo(async () => {
      if (deps.isCurrent && !deps.isCurrent()) return;
      for (const sessionId of sessionIds) {
        const entry = entries.get(sessionId);
        if (!entry) continue;
        const path = `${dir}${sessionId}.jsonl`;
        const pendingPath = `${path}.pending`;
        await FileSystem.writeAsStringAsync(
          pendingPath,
          serializeSessionCacheFile(sessionId, entry, entry.updatedAtMs),
        );
        await FileSystem.moveAsync({ from: pendingPath, to: path });
      }
      const evictions = selectSessionCacheEvictions(index!, maxTotalBytes, sessionIds);
      for (const sessionId of evictions) {
        delete index!.sessions[sessionId];
        entries.delete(sessionId);
        await deleteSessionFile(dir, sessionId);
      }
      if (evictions.length > 0) {
        diag("session_messages_cache_pruned", { evictedCount: evictions.length, phase: "write" });
      }
      await writeIndexFile(dir);
    }).catch((error) => {
      // 失敗した書き込みは失わず戻す(次のupdateEntry/touch起点のflushで再試行される)。
      // ここでscheduleFlushはしない: 恒常的なIO障害でのリトライループを避ける。
      for (const sessionId of sessionIds) {
        if (entries.has(sessionId)) pendingWrites.add(sessionId);
      }
      indexDirty = indexDirty || wasDirty;
      diag("session_messages_cache_write_failed", { message: errorMessage(error) });
    });
  }

  function touchAccess(sessionId: string) {
    if (!index) return;
    const current = index.sessions[sessionId];
    if (!current) return;
    index.sessions[sessionId] = { ...current, lastAccessAtMs: now() };
    indexDirty = true;
    scheduleFlush();
  }

  async function loadEntry(sessionId: string): Promise<MemoryEntry | null> {
    await ensureIndexLoaded();
    const memory = entries.get(sessionId);
    if (memory) {
      touchAccess(sessionId);
      return memory;
    }
    if (!index?.sessions[sessionId]) return null;
    const dir = cacheDirPath();
    if (!dir) return null;
    const parsed = await enqueueIo(async () => {
      const path = `${dir}${sessionId}.jsonl`;
      const info = await FileSystem.getInfoAsync(path);
      if (!info.exists) return null;
      return parseSessionCacheFile(await FileSystem.readAsStringAsync(path), sessionId);
    }).catch(() => null);
    if (!parsed) {
      await discardEntry(sessionId, "cache_file_invalid");
      return null;
    }
    const indexEntry = index.sessions[sessionId];
    const entry: MemoryEntry = {
      ...parsed,
      updatedAtMs: indexEntry?.updatedAtMs || 0,
      bytes: indexEntry?.bytes || 0,
    };
    entries.set(sessionId, entry);
    updatePreview(sessionId, true);
    touchAccess(sessionId);
    return entry;
  }

  function updateEntry(
    sessionId: string,
    rows: RunnerSessionMessage[],
    latestCursor: string,
    olderCursor: string | null,
  ) {
    const trimResult = trimSessionRows(rows, maxSessionBytes);
    const nowMs = now();
    const entry: MemoryEntry = {
      rows: trimResult.rows,
      latestCursor,
      // 古い行を破棄したらキャッシュ最古行とカーソル位置がずれるため olderCursor は無効化。
      olderCursor: trimResult.trimmed ? null : olderCursor,
      trimmed: trimResult.trimmed,
      updatedAtMs: nowMs,
      bytes: trimResult.bytes,
    };
    entries.set(sessionId, entry);
    if (index) {
      index.sessions[sessionId] = {
        preview: index.sessions[sessionId]?.preview,
        bytes: entry.bytes,
        lastAccessAtMs: nowMs,
        updatedAtMs: nowMs,
      };
    }
    updatePreview(sessionId, true);
    pendingWrites.add(sessionId);
    indexDirty = true;
    scheduleFlush();
    if (trimResult.trimmed) {
      diag("session_messages_cache_trimmed", { sessionId, bytes: entry.bytes, rowCount: entry.rows.length });
    }
  }

  async function discardEntry(sessionId: string, reason: string) {
    entries.delete(sessionId);
    pendingWrites.delete(sessionId);
    if (index?.sessions[sessionId]) {
      delete index.sessions[sessionId];
      indexDirty = true;
      scheduleFlush();
    }
    diag("session_messages_cache_discarded", { sessionId, reason });
    const dir = cacheDirPath();
    if (!dir) return;
    await enqueueIo(async () => {
      await deleteSessionFile(dir, sessionId);
    }).catch(() => {});
  }

  function assertRestoredSessionMatches(sessionId: string, result: RunnerSessionMessagesResult) {
    const restoredSessionId = parseOptionalSessionId(result.threadId);
    if (restoredSessionId && restoredSessionId !== sessionId) {
      throw makeCodedError(
        "restored_session_mismatch",
        `restored session mismatch: requested=${sessionId} received=${restoredSessionId}`,
      );
    }
  }

  // キャッシュミス時・差分フォールバック時の全文取得。latestCursor が返る(=差分対応
  // サーバー)場合のみ結果をキャッシュへ保存する。
  async function fetchFullAndStore(
    cacheKey: string,
    sessionId: string,
    directoryRaw: unknown,
    reason: string,
    backendId?: string,
  ): Promise<RunnerSessionMessagesResult> {
    const result = backendId
      ? await fetchScoped(sessionId, directoryRaw, { backendId })
      : await fetchScoped(sessionId, directoryRaw);
    const restoredSessionId = parseOptionalSessionId(result.threadId);
    if (restoredSessionId && restoredSessionId !== sessionId) {
      // 呼び出し元(hydratePanelFromSessionHistory)が従来どおりmismatchを処理する。
      // ここではキャッシュだけ確実に消しておく。
      await discardEntry(cacheKey, "restored_session_mismatch");
      return result;
    }
    const latestCursor = String(result.latestCursor || "").trim();
    if (!latestCursor) {
      // 旧サーバー(latestCursor無し): キャッシュを更新せず全量挙動のまま。
      diag("session_messages_cache_store_skipped", { sessionId, reason: "missing_latest_cursor" });
      return result;
    }
    if (result.messages.length <= 0) {
      // 空セッションは保存しない(0行ファイルはロード時に必ず破棄されるため、書き込み→
      // 破棄のチャーンになるだけ)。既存エントリが残っていれば空になったので消す。
      if (entries.has(cacheKey) || index?.sessions[cacheKey]) {
        await discardEntry(cacheKey, "empty_session");
      }
      return result;
    }
    updateEntry(cacheKey, result.messages, latestCursor, result.olderCursor);
    diag("session_messages_cache_stored", {
      sessionId,
      reason,
      rowCount: result.messages.length,
    });
    return result;
  }

  async function fetchDeltaAndMerge(
    cacheKey: string,
    sessionId: string,
    directoryRaw: unknown,
    entry: MemoryEntry,
    backendId?: string,
  ): Promise<RunnerSessionMessagesResult> {
    const first = await fetchScoped(sessionId, directoryRaw, {
      ...(backendId ? { backendId } : {}),
      sinceCursor: entry.latestCursor,
    });
    assertRestoredSessionMatches(sessionId, first);
    let mergedRows = mergeSessionMessageRows(entry.rows, first.messages);
    let deltaRowCount = first.messages.length;
    let last = first;
    let chains = 0;
    while (last.moreAfter === true) {
      const nextSinceCursor = String(last.latestCursor || "").trim();
      if (!nextSinceCursor || chains >= maxDeltaChains) {
        throw makeCodedError(
          "delta_chain_overflow",
          `delta chain exceeded ${maxDeltaChains} pages`,
        );
      }
      chains += 1;
      // 連鎖ページはメッセージ本文だけ必要なので、live状態のRPCは初回のみに抑える。
      last = await fetchScoped(sessionId, directoryRaw, {
        ...(backendId ? { backendId } : {}),
        sinceCursor: nextSinceCursor,
        skipLiveState: true,
      });
      assertRestoredSessionMatches(sessionId, last);
      mergedRows = mergeSessionMessageRows(mergedRows, last.messages);
      deltaRowCount += last.messages.length;
    }
    const finalLatestCursor = String(last.latestCursor || "").trim();
    if (!finalLatestCursor) {
      // 差分応答は必ず latestCursor を返す契約。欠けたら全文取得へフォールバック。
      throw makeCodedError("missing_latest_cursor", "delta response missing latestCursor");
    }
    if (deltaRowCount > 0 || finalLatestCursor !== entry.latestCursor) {
      updateEntry(cacheKey, mergedRows, finalLatestCursor, entry.olderCursor);
    } else {
      touchAccess(cacheKey);
    }
    diag("session_messages_cache_hit", {
      sessionId,
      cachedRowCount: entry.rows.length,
      deltaRowCount,
      chains,
    });
    // メタ(contextUsage/modelRef/updatedAt等)は最後のサーバー応答、live系(runningTurn等)は
    // 初回応答の値を使う。messages はキャッシュとの結合結果(表示用にはトリム前を返す)。
    return {
      ...last,
      threadId: first.threadId || sessionId,
      threadStatusType: first.threadStatusType,
      hasRunningTurn: first.hasRunningTurn,
      runningTurn: first.runningTurn,
      ...(first.liveStatePromise ? { liveStatePromise: first.liveStatePromise } : {}),
      messages: mergedRows,
      latestToolLabel: inferLatestToolLabelFromSessionMessages({ messages: mergedRows })
        || last.latestToolLabel,
      olderCursor: entry.olderCursor,
      moreAfter: false,
    };
  }

  async function fetchRunnerSessionMessagesCached(
    sessionIdRaw: unknown,
    directoryRaw?: unknown,
    options?: HistoryReadOptions,
  ): Promise<RunnerSessionMessagesResult> {
    if (deps.cacheScope === null) return fetchScoped(sessionIdRaw, directoryRaw, options);
    assertCurrent();
    const sessionId = parseOptionalSessionId(sessionIdRaw);
    const backendId = String(options?.backendId || "").trim() || undefined;
    const cacheBackendId = backendId || "codex";
    const cacheKey = sessionMessageCacheKey(cacheBackendId, sessionId);
    const cursor = String(options?.cursor || "").trim();
    // olderページング(cursor指定)とキャッシュ不能なIDは素通しで従来どおりサーバーへ。
    if (!sessionId || cursor || !isCacheSafeSessionId(cacheKey)) {
      return fetchScoped(sessionIdRaw, directoryRaw, options);
    }
    let entry: MemoryEntry | null = null;
    try {
      entry = await loadEntry(cacheKey);
    } catch {
      entry = null;
    }
    if (!entry || !entry.latestCursor || entry.rows.length <= 0) {
      diag("session_messages_cache_miss", { sessionId });
      return fetchFullAndStore(cacheKey, sessionId, directoryRaw, "cache_miss", backendId);
    }
    assertCurrent();
    options?.onCached?.(entry.rows);
    if (entry.trimmed || entry.legacy) {
      const reason = entry.legacy ? "legacy_refresh" : "trimmed_refresh";
      diag(`session_messages_cache_${reason}`, { sessionId });
      return fetchFullAndStore(cacheKey, sessionId, directoryRaw, reason, backendId);
    }
    try {
      return await fetchDeltaAndMerge(cacheKey, sessionId, directoryRaw, entry, backendId);
    } catch (error) {
      const code = errorCode(error);
      if (DISCARD_ERROR_CODES.has(code)) {
        await discardEntry(cacheKey, code);
      }
      diag("session_messages_cache_delta_fallback", {
        sessionId,
        code,
        message: errorMessage(error),
      });
      // 409・ネットワークエラー・連鎖上限超過はすべて全文取得へ。ここで失敗したら
      // そのままthrowし、呼び出し元の既存エラー処理(パネルのエラー表示等)に任せる。
      return fetchFullAndStore(cacheKey, sessionId, directoryRaw, `delta_failed_${code || "unknown"}`, backendId);
    }
  }

  // The board owns titles and read state. The history cache owns message excerpts.
  // Either can arrive first, and a title/read change does not require a history fetch.
  function updatePreview(key: string, historyChanged = false) {
    const entry = index?.sessions[key];
    const hints = previewMetadata.get(key) ?? entry?.preview;
    if (!entry || !hints) return;
    if (entry.preview && sessionPreviewKey(entry.preview) !== sessionPreviewKey(hints)) return;
    let lastMessageContent = entry.preview?.lastMessageContent ?? "";
    const rows = entries.get(key)?.rows;
    if (rows && (historyChanged || !entry.preview)) {
      let last = rows.length - 1;
      while (last >= 0 && rows[last].inheritedFromParent) last--;
      lastMessageContent = rows[last]?.content.replace(/\s+/g, " ").trim().slice(-180).replace(/^[\uDC00-\uDFFF]/, "") || "";
    }
    const preview = { ...hints, lastMessageContent };
    if (!isValidSessionPreview(key, preview) || JSON.stringify(entry.preview) === JSON.stringify(preview)) return;
    entry.preview = preview;
    indexDirty = true;
  }

  const sessionPreviews = {
    async read() {
      await ensureIndexLoaded();
      assertCurrent();
      return Object.values(index?.sessions ?? {}).flatMap((entry) => entry.preview ? [entry.preview] : []);
    },
    update(rows: PreviewMetadata[], missing: ReadonlySet<string>) {
      if (!index || (deps.isCurrent && !deps.isCurrent())) return;
      previewMetadata.clear();
      if (missing.size) {
        for (const entry of Object.values(index.sessions)) {
          if (entry.preview && missing.has(sessionPreviewKey(entry.preview))) {
            delete entry.preview;
            indexDirty = true;
          }
        }
      }
      for (const row of rows) {
        const key = sessionMessageCacheKey(row.backendId, row.sessionId);
        previewMetadata.set(key, row);
        updatePreview(key);
      }
      if (indexDirty) scheduleFlush();
    },
  };

  return {
    fetchRunnerSessionMessagesCached,
    flushPendingWrites,
    sessionPreviews: deps.cacheScope ? sessionPreviews : undefined,
  };
}

export function useSessionMessagesCacheController(options: {
  runnerUrl?: string; runnerToken?: string; manager?: RunnerWebSocketManager;
  fetchSessionMessages: FetchRunnerSessionMessagesFn;
  onSessionDiagLog?: SessionDiagLogFn;
}): SessionMessagesCacheController & { syncingHistory: boolean } {
  const generation = useSyncExternalStore(options.manager?.subscribeSnapshot || (() => () => {}), () => {
    const snapshot = options.manager?.getSnapshot?.();
    return `${snapshot?.connectionScopeGeneration ?? 0}:${snapshot?.generation ?? 0}`;
  });
  const [verified, setVerified] = useState<{ connection: string; scope: string; identity: MediaIdentity } | null>(null);
  const runner = JSON.stringify([options.runnerUrl, options.runnerToken, options.manager?.getSnapshot?.().connectionScopeGeneration]);
  const connection = JSON.stringify([options.runnerUrl, options.runnerToken, generation]);
  const cacheScope = options.runnerUrl === undefined ? undefined : verified?.connection === connection ? verified.scope : null;
  const verification = useRef<{ startup: Promise<void>; reconnect: Promise<void> } | null>(null);
  useLayoutEffect(() => {
    if (cacheScope !== null || !options.runnerUrl || !options.runnerToken) return;
    let disposed = false;
    let allowStartup!: () => void;
    let allowReconnect!: () => void;
    verification.current = {
      startup: new Promise<void>((resolve) => { allowStartup = resolve; }),
      reconnect: new Promise<void>((resolve) => { allowReconnect = resolve; }),
    };
    // 初回取得だけは300msでキャッシュを迂回できる。
    const startupTimer = setTimeout(allowStartup, 300);
    const finish = () => {
      clearTimeout(startupTimer);
      allowStartup();
      allowReconnect();
    };
    void requestChatMedia<MediaIdentity>({ runnerUrl: options.runnerUrl, runnerToken: options.runnerToken }, "")
      .then(async (identity) => {
        // Once the identity arrives, wait for its local digest and React commit.
        clearTimeout(startupTimer);
        if (!identity.storeId || !identity.subjectId) return finish();
        const scope = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify([identity.storeId, identity.subjectId]));
        if (!disposed) setVerified({ connection, scope, identity });
      }).catch(finish);
    return () => {
      disposed = true;
      verification.current = null;
      // Resume only after React has installed the verified controller (or replaced the connection).
      finish();
    };
  }, [connection, cacheScope]);
  const diagRef = useRef(options.onSessionDiagLog);
  diagRef.current = options.onSessionDiagLog;
  const active = useRef<{
    runner: string;
    connection: string;
    cacheScope: typeof cacheScope;
    controller: SessionMessagesCacheController;
  } | null>(null);
  if (!active.current || active.current.connection !== connection || active.current.cacheScope !== cacheScope) {
    const controller: SessionMessagesCacheController = createSessionMessagesCacheController({
      cacheScope,
      ...(verified?.connection === connection ? { mediaIdentity: verified.identity } : {}),
      isCurrent: () => active.current?.controller === controller,
      fetchSessionMessages: options.fetchSessionMessages,
      onSessionDiagLog: (event, payload) => diagRef.current?.(event, payload),
    });
    active.current = { runner, connection, cacheScope, controller };
  }
  const initial = active.current;
  const [syncs, setSyncs] = useState<Array<() => boolean>>([]);
  const fetchRunnerSessionMessagesCached = useCallback<SessionMessagesCacheController["fetchRunnerSessionMessagesCached"]>(
    async (sessionId, directory, options) => {
      // 同じ履歴を並行して開く場合も、再試行や全文取得を含む読み込みごとに追跡する。
      const isCurrent = () => active.current?.runner === initial.runner && (options?.isCurrentHydration?.() ?? true);
      let syncing = false;
      const readOptions: HistoryReadOptions = {
        ...options,
        onCached(rows) {
          if (!syncing && isCurrent()) {
            syncing = true;
            setSyncs((pending) => [...pending, isCurrent]);
          }
          options?.onCached?.(rows);
        },
      };
      let current = initial;
      let ownerScope = initial.cacheScope;
      // 復帰時はWS再接続と所有者の確認で順にキャッシュが切り替わる。
      // 古い結果は破棄し、まだ開こうとしているパネルだけ現行の接続で読み直す。
      let scopeChanges = 0;
      let retries = 0;
      try {
        for (;;) {
          try {
            const pending = verification.current;
            if (current.cacheScope === null && pending && readOptions.isCurrentHydration) {
              if (ownerScope && readOptions.waitForRetry) {
                // 再接続中のポップアップは実行中の所有者確認を待つ。上限は /media のタイムアウトに合わせる。
                await readOptions.waitForRetry(15_000, pending.reconnect);
              } else {
                await pending.startup;
              }
              if (!readOptions.isCurrentHydration()) throw makeCodedError("stale_cache_scope", "Panel dismissed");
              if (active.current?.connection !== current.connection) throw makeCodedError("stale_cache_scope", "Runner connection changed");
              current = active.current;
            }
            // A request can learn its owner after startup. Never retry it as another or unverified owner.
            ownerScope ??= current.cacheScope;
            if (ownerScope && current.cacheScope !== ownerScope) {
              throw makeCodedError("stale_cache_scope", current.cacheScope ? "History owner changed" : "History owner unverified");
            }
            return await current.controller.fetchRunnerSessionMessagesCached(sessionId, directory, readOptions);
          } catch (error) {
            if (!readOptions.isCurrentHydration?.()) throw error;
            if (errorCode(error) === "stale_cache_scope") {
              if (scopeChanges >= 2 || active.current === current) throw error;
              scopeChanges++;
            } else {
              const delay = HISTORY_RETRY_DELAYS_MS[retries];
              if (!delay || !readOptions.waitForRetry || !isTransientHistoryError(error)) throw error;
              await readOptions.waitForRetry(delay);
              if (!readOptions.isCurrentHydration()) throw error;
              retries++;
            }
            const next = active.current;
            if (!next || next.runner !== initial.runner) throw error;
            current = next;
          }
        }
      } finally {
        if (syncing) setSyncs((pending) => pending.filter((read) => read !== isCurrent));
      }
    }, [initial]);
  return {
    flushPendingWrites: initial.controller.flushPendingWrites,
    sessionPreviews: initial.controller.sessionPreviews,
    fetchRunnerSessionMessagesCached,
    syncingHistory: syncs.some((isCurrent) => isCurrent()),
  };
}
