import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { RUNTIME_LOG_MAX_FILE_BYTES as LIMIT } from "../src/runtime-log-writer.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-runtime-retention-"));
process.env.RUNNER_SKIP_SERVER_START = "1";
process.env.RUNNER_MOCK = "1";
process.env.RUNNER_TOKEN = "fixture-token";
for (const name of ["CODEX_HOME", "BITTY_MEDIA_DIRECTORY", "CODEX_AUTH_STORE_DIR", "BITTY_GOOGLE_AUTH_DIR", "CODEX_CLI_SESSIONS_DIR",
  "TTS_MEDIA_DIR", "LLM_REQUEST_LOG_DIR", "CLIENT_APP_LOG_DIR", "CODEX_WS_PROXY_DEBUG_LOG_DIR", "RUNNER_LOGIN_DIRECTORY",
  "ACP_SESSION_STORE_PATH", "CLI_SESSION_INDEX_PATH", "PUSH_DEVICE_STORE_PATH", "CLIENT_STATE_STORE_PATH", "SKIA_BOARD_STORE_PATH",
  "LLM_FILE_AUDIT_LOG_PATH", "RUN_LOCAL_LOG_FILE", "CLOUDFLARE_TUNNEL_LOG_FILE"]) process.env[name] = path.join(root, name);
const { __TESTING__: runtime } = await import("../src/server-runtime.mjs");
after(async () => { await runtime.mediaService.close(); await fs.rm(root, { recursive: true, force: true }); });

async function readRows(directory) {
  const rows = [];
  for (const name of await fs.readdir(directory)) {
    if (name.endsWith(".jsonl")) rows.push(...(await fs.readFile(path.join(directory, name), "utf8")).trim().split("\n").map(JSON.parse));
  }
  return rows;
}

test("actual Runner request and proxy adapters use the bounded writer and retain their log records", async () => {
  await Promise.all([runtime.appendLlmRequestLog({ type: "fixture_request", payload: "あいう" }),
    runtime.appendCodexWsProxyDebug("fixture_proxy", { marker: "fixture" })]);
  const requests = await readRows(process.env.LLM_REQUEST_LOG_DIR);
  assert.equal(requests[0].type, "session_started");
  assert.equal(requests.filter((row) => row.type === "session_started").length, 1);
  assert.equal(requests[1].type, "fixture_request");
  assert.equal(requests[1].payload, "あいう");
  const proxy = await readRows(process.env.CODEX_WS_PROXY_DEBUG_LOG_DIR);
  assert.equal(proxy[0].event, "fixture_proxy");
  assert.equal(proxy[0].payload.marker, "fixture");
  // Each real category uses the same per-append rotation, including a process
  // that never restarts. Existing writer tests stress its total/count budgets.
  const line = JSON.stringify({ marker: "x".repeat(LIMIT / 2) });
  for (const writer of [runtime.clientAppLogWriter, runtime.llmRequestLogWriter, runtime.codexWsProxyDebugLogWriter]) {
    const first = writer.path;
    await writer.append([line]);
    await writer.append([line]);
    assert.notEqual(writer.path, first);
    assert.ok((await fs.stat(writer.path)).size <= LIMIT);
  }
});

test("maintenance isolates stage failures, expires idle logs, and preserves native history and state", async (t) => {
  const expired = new Date(Date.now() - 31 * 86400000);
  for (const directory of [process.env.CLIENT_APP_LOG_DIR, process.env.LLM_REQUEST_LOG_DIR, process.env.CODEX_WS_PROXY_DEBUG_LOG_DIR]) {
    const old = path.join(directory, "expired.jsonl");
    await fs.writeFile(old, '{"old":true}\n');
    await fs.utimes(old, expired, expired);
  }
  await fs.mkdir(process.env.CODEX_HOME, { recursive: true });
  const history = path.join(process.env.CODEX_HOME, "history.jsonl");
  await fs.writeFile(history, "native history");
  await fs.writeFile(process.env.CLIENT_STATE_STORE_PATH, "client state");
  await fs.writeFile(process.env.LLM_FILE_AUDIT_LOG_PATH, "legacy diagnostic");
  await fs.utimes(process.env.LLM_FILE_AUDIT_LOG_PATH, expired, expired);
  await fs.writeFile(process.env.CLOUDFLARE_TUNNEL_LOG_FILE, "");
  const cloud = await fs.open(process.env.CLOUDFLARE_TUNNEL_LOG_FILE, "a");
  await cloud.truncate(LIMIT + 1); await cloud.close();
  await fs.symlink(process.env.CLIENT_STATE_STORE_PATH, process.env.RUN_LOCAL_LOG_FILE);
  const warnings = [], mediaCalls = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));
  t.mock.method(runtime.clientAppLogWriter, "prune", async () => { throw Object.assign(new Error("PRIVATE_LOG_PATH"), { code: "EACCES" }); });
  t.mock.method(runtime.mediaService, "recover", async (options) => {
    mediaCalls.push(["recover", options]); throw Object.assign(new Error("PRIVATE_MEDIA_PATH"), { code: "EIO" });
  });
  t.mock.method(runtime.mediaService, "collectGarbage", async (options) => { mediaCalls.push(["collectGarbage", options]); return { blocked: true }; });
  t.mock.method(runtime.mediaService, "collectGeneratedGarbage", async (options) => {
    mediaCalls.push(["collectGeneratedGarbage", options]); return { blocked: true, unsafe: 2 };
  });
  await runtime.maintainRuntimeStorage();
  assert.deepEqual(mediaCalls, [["recover", { limit: 4 }], ["collectGarbage", { limit: 64 }], ["collectGeneratedGarbage", { limit: 64 }]]);
  assert.equal(await fs.readFile(history, "utf8"), "native history");
  assert.equal(await fs.readFile(process.env.CLIENT_STATE_STORE_PATH, "utf8"), "client state");
  assert.ok((await fs.lstat(process.env.RUN_LOCAL_LOG_FILE)).isSymbolicLink());
  assert.equal((await fs.stat(process.env.CLOUDFLARE_TUNNEL_LOG_FILE)).size, 0);
  assert.equal((await fs.stat(process.env.LLM_FILE_AUDIT_LOG_PATH)).size, 0);
  assert.equal(await fs.readFile(path.join(process.env.CLIENT_APP_LOG_DIR, "expired.jsonl"), "utf8"), '{"old":true}\n');
  for (const directory of [process.env.LLM_REQUEST_LOG_DIR, process.env.CODEX_WS_PROXY_DEBUG_LOG_DIR]) {
    await assert.rejects(fs.stat(path.join(directory, "expired.jsonl")), { code: "ENOENT" });
  }
  assert.ok(warnings.some((message) => message.includes("client-app-log") && message.includes("EACCES")));
  assert.ok(warnings.some((message) => message.includes("stdout-log")));
  assert.ok(warnings.some((message) => message.includes("media-recovery") && message.includes("EIO")));
  assert.ok(warnings.some((message) => message.includes("media-retention remains over budget")));
  assert.ok(warnings.some((message) => message.includes("generated-retention remains over budget")));
  assert.ok(warnings.some((message) => message.includes("generated-retention retained changed or unknown files 2")));
  assert.ok(warnings.every((message) => !message.includes("PRIVATE_") && !message.includes(root)));
});


test("partial recovery failures are visible and do not stop either bounded collector", async (t) => {
  const warnings = [], calls = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));
  t.mock.method(runtime.mediaService, "recover", async () => ({ recovered: 1, failed: 2 }));
  t.mock.method(runtime.mediaService, "collectGarbage", async (options) => { calls.push(["managed", options]); return { blocked: false }; });
  t.mock.method(runtime.mediaService, "collectGeneratedGarbage", async (options) => { calls.push(["generated", options]); return { blocked: false, unsafe: 0 }; });
  await runtime.maintainRuntimeStorage();
  assert.ok(warnings.some((message) => message.includes("media-recovery incomplete 2")));
  assert.equal(warnings.some((message) => message.includes("over budget")), false);
  assert.deepEqual(calls, [["managed", { limit: 64 }], ["generated", { limit: 64 }]]);
});
