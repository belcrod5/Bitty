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
    return {
      candidates,
      partial: snapshot?.partial === true,
      failedBackendIds: Array.isArray(snapshot?.failedBackendIds) ? snapshot.failedBackendIds : [],
    };
  }

  async function ingestDirectoriesNow(directories) {
    if (directories.length === 0) return null;
    const { candidates, partial, failedBackendIds } = await collectCandidates(directories);
    // 一部Backendだけ失敗した不完全スナップショットで取り込むと、生き残った
    // Backendの最大updatedAtまでウォーターマークが前進し、失敗中Backendの
    // 未取込セッションが復旧後も「updatedAt > ウォーターマーク」を満たせず
    // 恒久スキップされる。partial時はingest自体を見送り、次回(sweep /
    // ターン完了)の完全なスナップショットで取り込む。
    if (partial) {
      warnOnce(
        `ingest skipped: session snapshot is partial (failed backends: ${failedBackendIds.join(", ") || "unknown"})`,
      );
      return null;
    }
    if (candidates.length <= 0) return null;
    return boardService.ingestSessions(candidates);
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

  // ターン完了。該当ディレクトリがingest対象なら取り込み直す。単発candidateではなく
  // 一覧の引き直しにすることで、updatedAtの正確さと取りこぼし補完(自己修復)を両立する。
  // 常に登録ディレクトリ全件を対象にするのは、単一ディレクトリの候補だけで
  // ウォーターマークが前進すると、他ディレクトリの未取り込みセッションが
  // 「updatedAt > ウォーターマーク」条件から恒久的に外れてしまうため
  // (空ストアの初期化が単一ディレクトリの6件に偏る問題も同時に防ぐ)。
  // 一覧取得コストはCLIインデックスのフルスキャンが支配的で、ディレクトリ数に
  // ほぼ依存しないため、全件渡しでも追加コストは実質無い。
  async function onTurnCompleted(payload) {
    try {
      const directory = await canonicalDirectory(payload?.directory);
      if (!directory) return null;
      const registered = await getIngestDirectories();
      if (!registered.includes(directory)) return null;
      return await ingestDirectoriesNow(registered);
    } catch (error) {
      warnOnce("turn-completed ingest failed", error);
      return null;
    }
  }

  return { sweep, onTurnCompleted, getIngestDirectories };
}
