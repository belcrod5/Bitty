import { constants, promises as fs } from "node:fs";
import path from "node:path";

export const RUNTIME_LOG_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const RUNTIME_LOG_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
export const RUNTIME_LOG_MAX_AGE_MS = 30 * 86400000;
const MAX_PENDING_BYTES = RUNTIME_LOG_MAX_FILE_BYTES;
const MAX_PENDING_BATCHES = 128;

const unsafeLog = () => Object.assign(new Error("Runtime log must be an owned regular file"), { code: "unsafe_log_file" });
const regularLog = (stat) => stat.isFile() && stat.nlink === 1
  && (typeof process.getuid !== "function" || stat.uid === process.getuid());
const lstat = (file) => fs.lstat(file).catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return null;
});

// The queue serializes writes, rotation, and idle retention for one category.
export function createRuntimeLogWriter({ directory, stamp, maxFiles: configuredMaxFiles = 10, sessionStartedAt }) {
  const count = Number(configuredMaxFiles);
  const maxFiles = Number.isFinite(count) && count >= 1 ? Math.floor(count) : 10;
  let sequence = 0;
  let currentPath = path.join(directory, `${stamp}.jsonl`);
  let initialized = false;
  let root;
  let queue = Promise.resolve();
  let pendingBytes = 0;
  let pendingBatches = 0;

  async function validateDirectory() {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafeLog();
    const resolved = await fs.realpath(directory);
    if (root && root !== resolved) throw unsafeLog();
    root = resolved;
  }

  async function unusedPath() {
    while (await lstat(currentPath)) currentPath = path.join(directory, `${stamp}_${++sequence}.jsonl`);
  }

  async function pruneFiles(reservedBytes = 0, creating = false) {
    await validateDirectory();
    const files = [];
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const filePath = path.join(directory, entry.name);
      const stat = await lstat(filePath);
      if (!stat || !regularLog(stat)) continue;
      files.push({ filePath, size: stat.size, mtime: stat.mtimeMs });
    }
    files.sort((a, b) => a.mtime - b.mtime || a.filePath.localeCompare(b.filePath));
    let totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    let fileCount = files.length;
    const expiresBefore = Date.now() - RUNTIME_LOG_MAX_AGE_MS;
    for (const file of files) {
      const expired = file.mtime < expiresBefore;
      if (file.filePath === currentPath && !creating && !expired) continue;
      if (!expired && file.size <= RUNTIME_LOG_MAX_FILE_BYTES && fileCount + Number(creating) <= maxFiles
        && totalBytes + reservedBytes <= RUNTIME_LOG_MAX_TOTAL_BYTES) continue;
      await fs.unlink(file.filePath).catch((error) => { if (error.code !== "ENOENT") throw error; });
      totalBytes -= file.size;
      fileCount -= 1;
    }
  }

  async function appendChunk(chunk) {
    const bytes = Buffer.byteLength(chunk);
    await validateDirectory();
    let stat = await lstat(currentPath);
    if (stat && !regularLog(stat)) throw unsafeLog();
    if (stat && stat.size + bytes > RUNTIME_LOG_MAX_FILE_BYTES) {
      await unusedPath();
      stat = null;
    }
    await pruneFiles(bytes, !stat);
    let handle;
    try {
      handle = await fs.open(currentPath, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT
        | constants.O_NOFOLLOW | constants.O_NONBLOCK | (!stat ? constants.O_EXCL : 0), 0o600);
      const opened = await handle.stat();
      if (!regularLog(opened) || opened.size + bytes > RUNTIME_LOG_MAX_FILE_BYTES) throw unsafeLog();
      await handle.writeFile(chunk, "utf8");
    } finally { await handle?.close(); }
  }

  async function initialize() {
    if (initialized) return;
    await validateDirectory();
    await unusedPath();
    await pruneFiles();
    if (sessionStartedAt) await appendChunk(`${JSON.stringify({ type: "session_started", timestamp: sessionStartedAt.toISOString(),
      startedAt: sessionStartedAt.toISOString(), sessionFile: path.basename(currentPath), pid: process.pid })}\n`);
    initialized = true;
  }

  function enqueue(action) {
    const result = queue.then(action);
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    get path() { return currentPath; },
    maxFiles,
    initialize: () => enqueue(initialize),
    prune: () => enqueue(() => pruneFiles()),
    append(lines) {
      let droppedLines = 0;
      let acceptedBytes = 0;
      const accepted = [];
      // Diagnostic pressure must drop logs rather than retain an unbounded
      // backlog of message payloads while disk writes are slow.
      for (const line of lines) {
        const bytes = Buffer.byteLength(line) + 1;
        if (bytes > RUNTIME_LOG_MAX_FILE_BYTES || pendingBatches >= MAX_PENDING_BATCHES
          || pendingBytes + acceptedBytes + bytes > MAX_PENDING_BYTES) { droppedLines += 1; continue; }
        accepted.push(line);
        acceptedBytes += bytes;
      }
      if (!accepted.length) return Promise.resolve({ droppedLines });
      pendingBytes += acceptedBytes;
      pendingBatches += 1;
      return enqueue(async () => {
        try {
          await initialize();
          let chunk = "";
          let chunkBytes = 0;
          for (const line of accepted) {
            const next = `${line}\n`;
            const bytes = Buffer.byteLength(next);
            if (chunkBytes + bytes > RUNTIME_LOG_MAX_FILE_BYTES) {
              await appendChunk(chunk);
              chunk = "";
              chunkBytes = 0;
            }
            chunk += next;
            chunkBytes += bytes;
          }
          if (chunk) await appendChunk(chunk);
          return { droppedLines };
        } finally { pendingBytes -= acceptedBytes; pendingBatches -= 1; }
      });
    },
  };
}

// Shell redirections use O_APPEND. Keep their inode so live stdout/stderr writers
// continue at the beginning after truncation instead of filling a renamed file.
export async function truncateRuntimeLogFiles(files) {
  const failures = [];
  for (const file of new Set(files)) {
    let handle;
    try {
      handle = await fs.open(file, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!regularLog(stat)) throw unsafeLog();
      if (stat.size > RUNTIME_LOG_MAX_FILE_BYTES || stat.mtimeMs < Date.now() - RUNTIME_LOG_MAX_AGE_MS) await handle.truncate(0);
    } catch (error) { if (error.code !== "ENOENT") failures.push(error.code || "log_retention_failed"); }
    finally {
      try { await handle?.close(); }
      catch (error) { failures.push(error.code || "log_retention_failed"); }
    }
  }
  return failures;
}
