import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRuntimeLogWriter, RUNTIME_LOG_MAX_FILE_BYTES as LIMIT,
  RUNTIME_LOG_MAX_TOTAL_BYTES as TOTAL, truncateRuntimeLogFiles } from "../src/runtime-log-writer.mjs";

async function withDirectory(run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-client-log-"));
  try { await run(directory); }
  finally { await fs.rm(directory, { recursive: true, force: true }); }
}
async function sizes(directory) {
  return Promise.all((await fs.readdir(directory)).filter((name) => name.endsWith(".jsonl"))
    .map(async (name) => ({ name, size: (await fs.stat(path.join(directory, name))).size })));
}
const lineOfBytes = (bytes) => JSON.stringify({ value: "x".repeat(bytes - 13) });

test("retains previous startup logs and serializes concurrent append/rotation by UTF-8 bytes", () => withDirectory(async (directory) => {
  const oldPath = path.join(directory, "old.jsonl");
  await fs.writeFile(oldPath, '{"old":true}\n');
  const writer = createRuntimeLogWriter({ directory, stamp: "new", maxFiles: 10 });
  const first = JSON.stringify({ value: "あ".repeat(Math.floor(LIMIT / 9)) });
  await writer.append([first]);
  await Promise.all([writer.initialize(), writer.append([first]), writer.append([first]), writer.append(['{"last":true}'])]);
  assert.equal(await fs.readFile(oldPath, "utf8"), '{"old":true}\n');
  const files = await sizes(directory);
  assert.equal(files.length, 3);
  assert.ok(files.every((file) => file.size <= LIMIT));
  const rows = [];
  for (const filePath of [path.join(directory, "new.jsonl"), writer.path]) {
    rows.push(...(await fs.readFile(filePath, "utf8")).trim().split("\n").map(JSON.parse));
  }
  assert.equal(rows.length, 4);
  assert.equal(rows.at(-1).last, true);
}));

test("rotates accepted batches on complete JSONL lines and drops oversized individual lines", () => withDirectory(async (directory) => {
  const writer = createRuntimeLogWriter({ directory, stamp: "batch" });
  const line = lineOfBytes(LIMIT / 2 + 100);
  await writer.append([line]);
  assert.deepEqual(await writer.append(["x".repeat(LIMIT), line, '{"tail":true}']), { droppedLines: 1 });
  const files = await sizes(directory);
  assert.equal(files.length, 2);
  assert.ok(files.every((file) => file.size <= LIMIT));
  for (const file of files) for (const row of (await fs.readFile(path.join(directory, file.name), "utf8")).trim().split("\n")) JSON.parse(row);
}));

test("maxFiles=1 removes the previous active file on rotation and recovers after active deletion", () => withDirectory(async (directory) => {
  const writer = createRuntimeLogWriter({ directory, stamp: "one", maxFiles: 1 });
  await writer.append([lineOfBytes(LIMIT - 1)]);
  await writer.append(['{"after":true}']);
  assert.equal((await sizes(directory)).length, 1);
  assert.match(await fs.readFile(writer.path, "utf8"), /after/);
  await fs.unlink(writer.path);
  await writer.append(['{"recreated":true}']);
  assert.equal((await sizes(directory)).length, 1);
  assert.match(await fs.readFile(writer.path, "utf8"), /recreated/);
}));

test("initialization prunes preexisting large files and caps total bytes even with a large file count setting", () => withDirectory(async (directory) => {
  for (let index = 0; index < 12; index++) {
    const handle = await fs.open(path.join(directory, `old_${index}.jsonl`), "w");
    await handle.truncate(index === 0 ? LIMIT + 1 : LIMIT);
    await handle.close();
  }
  await fs.writeFile(path.join(directory, "keep.txt"), "untouched");
  const writer = createRuntimeLogWriter({ directory, stamp: "next", maxFiles: 1000 });
  await writer.initialize();
  assert.ok((await sizes(directory)).reduce((sum, file) => sum + file.size, 0) <= TOTAL);
  assert.ok((await sizes(directory)).every((file) => file.size <= LIMIT));
  await writer.append([lineOfBytes(LIMIT - 1)]);
  assert.ok((await sizes(directory)).reduce((sum, file) => sum + file.size, 0) <= TOTAL);
  assert.equal(await fs.readFile(path.join(directory, "keep.txt"), "utf8"), "untouched");
}));

test("invalid maxFiles values stay bounded and restart timestamp collisions never overwrite history", () => withDirectory(async (directory) => {
  for (const maxFiles of [NaN, Infinity, -Infinity, "invalid", 0, -1]) {
    assert.equal(createRuntimeLogWriter({ directory, stamp: "unused", maxFiles }).maxFiles, 10);
  }
  const first = createRuntimeLogWriter({ directory, stamp: "same", maxFiles: 2 });
  await first.append(['{"first":true}']);
  const second = createRuntimeLogWriter({ directory, stamp: "same", maxFiles: 2 });
  await second.append(['{"second":true}']);
  assert.notEqual(first.path, second.path);
  assert.match(await fs.readFile(first.path, "utf8"), /first/);
  assert.equal((await sizes(directory)).length, 2);
}));

test("failed appends do not poison the serialized queue", () => withDirectory(async (directory) => {
  const writer = createRuntimeLogWriter({ directory, stamp: "retry" });
  await writer.initialize();
  await fs.mkdir(writer.path);
  await assert.rejects(writer.append(['{"failed":true}']));
  await fs.rmdir(writer.path);
  await writer.append(['{"ok":true}']);
  assert.equal(await fs.readFile(writer.path, "utf8"), '{"ok":true}\n');
}));

test("long-running appends remain within count and total limits over repeated rotations", () => withDirectory(async (directory) => {
  for (const maxFiles of [10, 100]) {
    const destination = path.join(directory, String(maxFiles));
    const writer = createRuntimeLogWriter({ directory: destination, stamp: "continuous", maxFiles });
    const line = lineOfBytes(LIMIT - 1);
    for (let index = 0; index < 12; index++) {
      await writer.append([line]);
      const files = await sizes(destination);
      assert.ok(files.length <= maxFiles);
      assert.ok(files.every((file) => file.size <= LIMIT));
      assert.ok(files.reduce((sum, file) => sum + file.size, 0) <= TOTAL);
    }
    assert.equal((await sizes(destination)).length, 10);
    assert.equal((await sizes(destination)).some((file) => file.name === "continuous.jsonl"), false);
  }
}));

test("idle maintenance removes expired logs, including an idle current file, without deleting state", () => withDirectory(async (directory) => {
  const expired = new Date(Date.now() - 31 * 86400000);
  const old = path.join(directory, "old.jsonl");
  const recent = path.join(directory, "recent.jsonl");
  const state = path.join(directory, "state.json");
  const token = path.join(directory, "runner-token");
  const nested = path.join(directory, "native-sessions");
  await fs.mkdir(nested);
  await Promise.all([fs.writeFile(old, '{"old":true}\n'), fs.writeFile(recent, '{"recent":true}\n'),
    fs.writeFile(state, "state"), fs.writeFile(token, "token"), fs.writeFile(path.join(nested, "history.jsonl"), "history")]);
  const writer = createRuntimeLogWriter({ directory, stamp: "idle" });
  await writer.append(['{"active":true}']);
  await Promise.all([old, writer.path, state, token].map((file) => fs.utimes(file, expired, expired)));
  await writer.prune();
  assert.deepEqual((await sizes(directory)).map((file) => file.name), ["recent.jsonl"]);
  assert.equal(await fs.readFile(state, "utf8"), "state");
  assert.equal(await fs.readFile(token, "utf8"), "token");
  assert.equal(await fs.readFile(path.join(nested, "history.jsonl"), "utf8"), "history");
  await writer.append(['{"afterIdle":true}']);
  assert.match(await fs.readFile(writer.path, "utf8"), /afterIdle/);
}));

test("session_started is emitted once before concurrent writes and names the collision-free file", () => withDirectory(async (directory) => {
  await fs.writeFile(path.join(directory, "session.jsonl"), '{"previous":true}\n');
  const startedAt = new Date("2026-12-01T00:00:00Z");
  const writer = createRuntimeLogWriter({ directory, stamp: "session", sessionStartedAt: startedAt });
  await Promise.all([writer.initialize(), writer.append(['{"request":1}']), writer.initialize(), writer.append(['{"request":2}'])]);
  const rows = (await fs.readFile(writer.path, "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { type: "session_started", timestamp: startedAt.toISOString(), startedAt: startedAt.toISOString(),
    sessionFile: path.basename(writer.path), pid: process.pid });
  assert.equal(rows.filter((row) => row.type === "session_started").length, 1);
  assert.match(await fs.readFile(path.join(directory, "session.jsonl"), "utf8"), /previous/);
}));

test("writes and age pruning do not follow symlinks or modify hard-linked files", () => withDirectory(async (directory) => {
  const logs = path.join(directory, "logs");
  const external = path.join(directory, "state.json");
  await fs.mkdir(logs);
  await fs.writeFile(external, "must survive");
  await fs.symlink(external, path.join(logs, "link.jsonl"));
  await fs.link(external, path.join(logs, "hard.jsonl"));
  const expired = new Date(Date.now() - 31 * 86400000);
  await fs.utimes(external, expired, expired);
  const writer = createRuntimeLogWriter({ directory: logs, stamp: "safe" });
  await writer.initialize();
  await fs.symlink(external, writer.path);
  await assert.rejects(writer.append(['{"unsafe":true}']), { code: "unsafe_log_file" });
  await writer.prune();
  assert.equal(await fs.readFile(external, "utf8"), "must survive");
  assert.equal((await fs.lstat(path.join(logs, "link.jsonl"))).isSymbolicLink(), true);
  assert.equal(await fs.readFile(path.join(logs, "hard.jsonl"), "utf8"), "must survive");
  await fs.unlink(writer.path);
  await writer.append(['{"safe":true}']);
  assert.equal(await fs.readFile(writer.path, "utf8"), '{"safe":true}\n');
}));

test("an aliased or replaced category directory is rejected without writing through it", () => withDirectory(async (directory) => {
  const actual = path.join(directory, "actual");
  const alias = path.join(directory, "alias");
  await fs.mkdir(actual);
  await fs.symlink(actual, alias);
  await assert.rejects(createRuntimeLogWriter({ directory: alias, stamp: "unsafe" }).append(['{"unsafe":true}']), { code: "unsafe_log_file" });
  assert.deepEqual(await fs.readdir(actual), []);
  const logs = path.join(directory, "logs");
  const writer = createRuntimeLogWriter({ directory: logs, stamp: "safe" });
  await writer.initialize();
  await fs.rmdir(logs);
  await fs.symlink(actual, logs);
  await assert.rejects(writer.prune(), { code: "unsafe_log_file" });
  await assert.rejects(writer.append(['{"unsafe":true}']), { code: "unsafe_log_file" });
  assert.deepEqual(await fs.readdir(actual), []);
}));

test("stdout retention preserves its inode and existing O_APPEND writer after truncation", () => withDirectory(async (directory) => {
  const file = path.join(directory, "run-local.log");
  const writer = await fs.open(file, "a", 0o600);
  try {
    await writer.truncate(LIMIT + 1);
    const before = await writer.stat();
    assert.deepEqual(await truncateRuntimeLogFiles([file]), []);
    assert.equal((await fs.stat(file)).size, 0);
    await writer.write("after truncate\n");
    assert.equal((await fs.stat(file)).ino, before.ino);
    assert.equal(await fs.readFile(file, "utf8"), "after truncate\n");
  } finally { await writer.close(); }
}));

test("stdout retention isolates failures and never follows aliases or touches unlisted state", () => withDirectory(async (directory) => {
  const state = path.join(directory, "runner-token");
  const old = path.join(directory, "old.log");
  const current = path.join(directory, "current.log");
  const bad = path.join(directory, "directory.log");
  await fs.writeFile(state, "secret-state");
  await fs.writeFile(old, "old log");
  await fs.writeFile(current, "current log");
  await fs.mkdir(bad);
  const expired = new Date(Date.now() - 31 * 86400000);
  await fs.utimes(old, expired, expired);
  await fs.utimes(state, expired, expired);
  const alias = path.join(directory, "alias.log");
  const hard = path.join(directory, "hard.log");
  await fs.symlink(state, alias);
  await fs.link(state, hard);
  const failures = await truncateRuntimeLogFiles([alias, hard, bad, old, current, path.join(directory, "missing.log")]);
  assert.equal(failures.length, 3);
  assert.ok(failures.every((code) => /^[a-z_]+$/i.test(code)));
  assert.equal(await fs.readFile(old, "utf8"), "");
  assert.equal(await fs.readFile(current, "utf8"), "current log");
  assert.equal(await fs.readFile(state, "utf8"), "secret-state");
}));


test("a FIFO log path cannot stall all later maintenance", { skip: process.platform === "win32" }, () => withDirectory(async (directory) => {
  const fifo = path.join(directory, "run-local.log");
  await promisify(execFile)("mkfifo", [fifo]);
  const moduleUrl = new URL("../src/runtime-log-writer.mjs", import.meta.url).href;
  const code = `import { truncateRuntimeLogFiles } from ${JSON.stringify(moduleUrl)};
console.log(JSON.stringify(await truncateRuntimeLogFiles([process.argv[1]])));`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code, fifo], { timeout: 2000 });
  assert.deepEqual(JSON.parse(stdout), ["ENXIO"]);
}));

test("a regular log replaced with a FIFO between check and open cannot stall appends", { skip: process.platform === "win32" }, () => withDirectory(async (directory) => {
  const moduleUrl = new URL("../src/runtime-log-writer.mjs", import.meta.url).href;
  const code = `import { createRuntimeLogWriter } from ${JSON.stringify(moduleUrl)};
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
const writer = createRuntimeLogWriter({ directory: process.argv[1], stamp: 'race' });
await writer.append(['{"before":true}']);
const open = fs.open;
let replaced = false;
fs.open = async (file, ...args) => {
  if (file === writer.path && !replaced) {
    replaced = true;
    await fs.unlink(file);
    execFileSync('mkfifo', [file]);
  }
  return open(file, ...args);
};
try { await writer.append(['{"after":true}']); throw new Error('unexpected_success'); }
catch (error) { console.log(error.code); }
`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code, directory], { timeout: 2000 });
  assert.equal(stdout.trim(), "ENXIO");
}));


test("slow disk pressure bounds pending diagnostic bytes and batches without blocking dropped calls", async (t) => withDirectory(async (directory) => {
  for (const kind of ["bytes", "count"]) {
    const writer = createRuntimeLogWriter({ directory: path.join(directory, kind), stamp: "pressure" });
    let release, opened;
    const gate = new Promise((resolve) => { release = resolve; });
    const started = new Promise((resolve) => { opened = resolve; });
    const open = fs.open;
    let blocked = false;
    const intercepted = t.mock.method(fs, "open", async (file, ...args) => {
      if (file === writer.path && !blocked) { blocked = true; opened(); await gate; }
      return open(file, ...args);
    });
    const first = writer.append([kind === "bytes" ? lineOfBytes(LIMIT * 3 / 4) : "x"]);
    await started;
    const pending = [];
    try {
      const line = kind === "bytes" ? lineOfBytes(2 * 1024 * 1024) : "x";
      const count = kind === "bytes" ? 20 : 256;
      for (let index = 0; index < count; index++) pending.push(writer.append([line]));
      // This resolves while the first write is still deliberately held.
      assert.deepEqual(await pending.at(-1), { droppedLines: 1 });
      assert.deepEqual(await writer.append(["x".repeat(LIMIT)]), { droppedLines: 1 });
      release();
      const results = await Promise.all([first, ...pending]);
      const dropped = results.reduce((sum, item) => sum + item.droppedLines, 0);
      assert.equal(dropped, kind === "bytes" ? 19 : 129);
      await writer.append(['{"recovered":true}']);
      assert.match(await fs.readFile(writer.path, "utf8"), /recovered/);
    } finally { release(); await Promise.allSettled([first, ...pending]); intercepted.mock.restore(); }
  }
}));
