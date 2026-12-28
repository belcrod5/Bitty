// Skiaボードの自動カード追加(ingest)。書き手をランナー1箇所に集約し、
// 複数デバイスの二重追加・位置衝突を構造的に無くす(設計書 Step 4)。
//
// - 主トリガ: ターン完了通知(relay / スケジュール実行 / agent run の3経路が収束する
//   turnCompletionNotifier の broadcast コールバック)
// - 補完トリガ: GET /skia-board 時のスイープ(ランナーを経由せずホスト上のCLIから
//   直接作られたセッションを拾う。ファイル監視は導入しない)
// - 自動追加の対象はドロワーに現在登録されているディレクトリのみ

export function createSkiaBoardIngest({
  boardService,
  getRegisteredDirectoryPaths,
  listAgentSessionsForDirectories,
  resolveDirectory,
  now = () => new Date(),
  minSweepIntervalMs = 30_000,
} = {}) {
  let lastSweepAtMs = 0;
  let sweepInFlight = null;
  let lastWarnMessage = "";

  // 起動直後のバックエンド未readyなど、ターン完了ごとに同じ警告を繰り返さない。
  function warnOnce(message, error) {
    const key = `${message}: ${String(error?.message || error || "")}`;
    if (key === lastWarnMessage) return;
    lastWarnMessage = key;
    if (error === undefined) console.warn(`[skia-board] ${message}`);
    else console.warn(`[skia-board] ${message}`, error);
  }

  // 空パスが既定のLLMルートへ解決されないよう、登録先と完了通知の両方で先に除く。
  async function canonicalDirectory(value) {
    const path = typeof value === "string" ? value.trim() : "";
    return path ? String(await resolveDirectory(path) || "").trim() : "";
  }

  async function getIngestDirectories() {
    const directories = new Set();
    for (const path of await getRegisteredDirectoryPaths()) {
      try {
        const directory = await canonicalDirectory(path);
        if (directory) directories.add(directory);
      } catch {
        // 解決できない登録先があっても他のディレクトリは取り込む。
      }
    }
    return [...directories];
  }

  function updatedAtMs(value) {
    const time = Date.parse(String(value || ""));
    return Number.isFinite(time) ? time : 0;
  }

  async function collectCandidates(directories) {
    const snapshot = await listAgentSessionsForDirectories(directories, { includeSubagents: false });
    // 一部Backend失敗時は一覧の取り込みを見送る。基準時刻を進めると、復旧した
    // Backendの未取り込みセッションが恒久的にスキップされるため。
    if (snapshot?.partial === true) {
      const failedBackendIds = Array.isArray(snapshot.failedBackendIds) ? snapshot.failedBackendIds : [];
      warnOnce(
        `ingest skipped: session snapshot is partial (failed backends: ${failedBackendIds.join(", ") || "unknown"})`,
      );
      return [];
    }
    const groups = Array.isArray(snapshot?.groups) ? snapshot.groups : [];
    const candidates = [];
    for (const group of groups) {
      for (const session of group.sessionsById.values()) {
        candidates.push({
          sessionId: session.sessionId,
          backendId: session.backendId,
          directory: session.directory,
          updatedAt: session.updatedAt,
        });
      }
    }
    // 新しい順に並べる(空ボード初期化時に先頭6件を採用する既存ロジックに合わせる)。
    // updatedAtはISO文字列前提だが、欠損・不正値でも順序が壊れないよう数値比較する。
    candidates.sort((a, b) => updatedAtMs(b.updatedAt) - updatedAtMs(a.updatedAt));
    return candidates;
  }

  async function ingestDirectoriesNow(directories, completedSession) {
    if (directories.length === 0) return null;
    const candidates = await collectCandidates(directories).catch((error) => {
      warnOnce("session listing failed", error);
      return [];
    });
    if (!candidates.length && !completedSession) return null;
    return boardService.ingestSessions(candidates, completedSession);
  }

  // 補完スイープ。セッション一覧のフルスキャンを伴うため最小間隔でスロットルし、
  // 多重呼び出しは実行中の1本に合流させる。
  function sweep({ force = false } = {}) {
    if (sweepInFlight) return sweepInFlight;
    const nowMs = now().getTime();
    if (!force && nowMs - lastSweepAtMs < minSweepIntervalMs) return Promise.resolve(null);
    lastSweepAtMs = nowMs;
    sweepInFlight = (async () => {
      try {
        const directories = await getIngestDirectories();
        return await ingestDirectoriesNow(directories);
      } catch (error) {
        warnOnce("ingest sweep failed", error);
        return null;
      } finally {
        sweepInFlight = null;
      }
    })();
    return sweepInFlight;
  }

  // 一覧は全登録先から取り込み、完了したセッションだけは一覧の反映を待たずに補う。
  async function onTurnCompleted(payload) {
    try {
      const directory = await canonicalDirectory(payload?.directory);
      if (!directory) return null;
      const registered = await getIngestDirectories();
      if (!registered.includes(directory)) return null;
      const sessionId = String(payload.sessionId || "").trim();
      const completedSession = sessionId ? { sessionId, directory, backendId: payload.backendId } : null;
      return await ingestDirectoriesNow(registered, completedSession);
    } catch (error) {
      warnOnce("turn-completed ingest failed", error);
      return null;
    }
  }

  return { sweep, onTurnCompleted, getIngestDirectories };
}
