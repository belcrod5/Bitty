import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createCodexAppServerClient } from "../src/codex-app-server-client.mjs";
import { createCodexBackend } from "../src/codex-turn-execution.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  assert.fail("isolated Codex/MCP did not reach the expected state");
}

test("managed sessions keep MCP state until idle release, then resume the conversation with a new MCP", {
  skip: process.env.RUN_CODEX_SESSION_LIFETIME_INTEGRATION !== "1", timeout: 30000,
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-session-lifetime-"));
  const codexHome = path.join(root, "codex-home");
  const eventsPath = path.join(root, "mcp-events.jsonl");
  await fs.mkdir(codexHome);
  await fs.writeFile(eventsPath, "");
  const events = async () => (await fs.readFile(eventsPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  const requests = [];
  let disconnectDuringRequest;
  const provider = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    if (disconnectDuringRequest) { disconnectDuringRequest(); response.destroy(); return; }
    const item = { id: `msg_${requests.length}`, type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "ISOLATED_MOCK_REPLY" }] };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item })}\n\n`);
    response.end(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: `response_${requests.length}`, object: "response", created_at: 1, model: "gpt-6-luna", status: "completed",
      output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    } })}\n\n`);
  });
  let child;
  let backend;
  const clients = [];
  t.after(async () => {
    await backend?.close();
    for (const entry of clients) entry.client.ws.terminate();
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([new Promise((resolve) => child.once("exit", resolve)), delay(2000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    const running = new Set();
    for (const { event, pid } of await events()) {
      if (event === "start") running.add(pid);
      if (event === "exit") running.delete(pid);
    }
    for (const pid of running) { try { process.kill(pid, "SIGTERM"); } catch {} }
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const portProbe = net.createServer();
  await new Promise((resolve) => portProbe.listen(0, "127.0.0.1", resolve));
  const port = portProbe.address().port;
  await new Promise((resolve) => portProbe.close(resolve));
  const config = [
    'model_provider="bitty_mock"', 'model="gpt-6-luna"', 'model_providers.bitty_mock.name="Bitty Mock"',
    `model_providers.bitty_mock.base_url="http://127.0.0.1:${provider.address().port}/v1"`,
    'model_providers.bitty_mock.wire_api="responses"', "model_providers.bitty_mock.requires_openai_auth=false",
    "model_providers.bitty_mock.request_max_retries=0", "model_providers.bitty_mock.stream_max_retries=0",
    "analytics.enabled=false", "feedback.enabled=false", "thread_unload_delay_secs=1",
    "features.mcp_lazy_stdio_startup=false", `mcp_servers.lifetime.command=${JSON.stringify(process.execPath)}`,
    `mcp_servers.lifetime.args=${JSON.stringify([fileURLToPath(new URL("./fixtures/codex-session-lifetime-mcp.cjs", import.meta.url)), eventsPath])}`,
  ];
  child = spawn("codex", ["app-server", "--listen", `ws://127.0.0.1:${port}`, ...config.flatMap((value) => ["-c", value])], {
    cwd: root, env: { PATH: process.env.PATH || "/usr/bin:/bin", HOME: root, CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, TMPDIR: root, NO_PROXY: "127.0.0.1,localhost",
      HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9" },
    stdio: ["ignore", "ignore", "ignore"],
  });
  let spawnError;
  child.on("error", (error) => { spawnError = error; });
  await until(() => {
    if (spawnError) throw spawnError;
    assert.equal(child.exitCode, null, "isolated App Server exited before listening");
    return new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1");
      socket.once("connect", () => { socket.destroy(); resolve(true); });
      socket.once("error", () => resolve(false));
    });
  });
  // Advance only the Runner's idle deadline. App Server unloading and MCP
  // shutdown run on real time, independently of the mock provider.
  const idleTimers = [];
  const schedule = setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, ms, ...args) => {
    const timer = schedule(callback, ms, ...args);
    if (ms === 30 * 60_000) idleTimers.push({ timer, callback });
    return timer;
  });
  const rpcCalls = [];
  backend = createCodexBackend({ resolveSessionCwd: async () => root, createClient(options) {
    const entry = { listeners: 0, handlers: 0, closed: false };
    const client = createCodexAppServerClient({ upstreamUrl: `ws://127.0.0.1:${port}`, turnCompletionTimeoutMs: 10000,
      onClose: () => { entry.closed = true; options.onClose(); } });
    const request = client.request;
    client.request = (method, params, timeout) => { rpcCalls.push(method); return request(method, params, timeout); };
    for (const [method, key] of [["addNotificationListener", "listeners"], ["addServerRequestHandler", "handlers"]]) {
      const add = client[method];
      client[method] = (listener) => { entry[key]++; const remove = add(listener); return () => { entry[key]--; remove(); }; };
    }
    entry.client = client;
    clients.push(entry);
    return client;
  } });
  let run = 0;
  async function turn(sessionRef) {
    let resolved = sessionRef;
    await backend.startTurn({ runId: `run_${++run}`, sessionRef, cwd: root, policyProfileId: "codex-never",
      input: { blocks: [{ type: "text", text: "ISOLATED_MOCK_INPUT" }] },
      resolveSession: (ref) => { resolved = ref; }, emit() {} });
    return resolved;
  }
  const firstSession = await turn();
  const firstPid = await until(async () => (await events()).find((event) => event.event === "start")?.pid);
  process.kill(firstPid, "SIGUSR1");
  await until(async () => (await events()).some((event) => event.event === "write"));
  await delay(2200);
  assert.equal((await events()).some((event) => event.pid === firstPid && event.event === "exit"), false);
  await turn(firstSession);
  assert.equal(clients.length, 1);
  assert.equal((await events()).filter((event) => event.event === "start").length, 1);
  process.kill(firstPid, "SIGUSR2");
  const retained = await until(async () => (await events()).find((event) => event.pid === firstPid && event.event === "read"));
  assert.equal(retained.marker, "retained state");
  await turn();
  const secondPid = await until(async () => (await events()).find((event) => event.event === "start" && event.pid !== firstPid)?.pid);
  process.kill(secondPid, "SIGUSR2");
  const separate = await until(async () => (await events()).find((event) => event.pid === secondPid && event.event === "read"));
  assert.equal(separate.marker, "");
  assert.equal(clients.length, 2);
  assert.equal(rpcCalls.filter((method) => method === "initialize").length, 2);
  assert.equal(clients.every((entry) => entry.listeners === 1 && entry.handlers === 0), true);
  const firstDeadline = idleTimers.at(-2);
  assert.equal(firstDeadline.timer.hasRef(), false);
  await firstDeadline.callback();
  await until(async () => (await events()).some((event) => event.pid === firstPid && event.event === "exit"));
  assert.equal(clients[0].closed, true);
  assert.equal(clients[1].closed, false);
  await turn(firstSession);
  const newPid = await until(async () => (await events()).find((event) =>
    event.event === "start" && event.pid !== firstPid && event.pid !== secondPid)?.pid);
  assert.equal(clients.length, 3);
  assert.equal(rpcCalls.filter((method) => method === "thread/start").length, 2);
  assert.equal(rpcCalls.filter((method) => method === "thread/resume").length, 2);
  assert.equal(requests.at(-1).input.filter((item) => item.role === "assistant" &&
    item.content.some((part) => part.text === "ISOLATED_MOCK_REPLY")).length, 2);
  process.kill(newPid, "SIGUSR2");
  const fresh = await until(async () => (await events()).find((event) => event.pid === newPid && event.event === "read"));
  assert.equal(fresh.marker, "");
  const startsBefore = rpcCalls.filter((method) => method === "turn/start").length;
  disconnectDuringRequest = () => clients[2].client.ws.terminate();
  await assert.rejects(turn(firstSession), /ended without completing|WebSocket closed/);
  assert.equal(rpcCalls.filter((method) => method === "turn/start").length, startsBefore + 1);
  await backend.close();
  assert.equal(clients.every((entry) => entry.closed), true);
  assert.equal(clients.every((entry) => entry.listeners === 0 && entry.handlers === 0), true);
  await until(async () => {
    const recorded = await events();
    return [firstPid, secondPid, newPid].every((pid) => recorded.some((event) => event.pid === pid && event.event === "exit"));
  });
});
