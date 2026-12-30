import assert from "node:assert/strict";
import { execFile as execute, execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createRunnerLoginHttp, RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
import { createRunnerRestart } from "../src/runner-restart.mjs";

const execFile = promisify(execute);
const cli = path.resolve("skills/bitty-restart/scripts/bitty-restart.mjs");

async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(process.platform === "darwin" ? "/tmp" : os.tmpdir(), "restart-")));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "main");
  const logs = path.join(root, "private_runner/logs");
  const worktree = path.join(dir, "bitty-worktree/feature one");
  await fs.mkdir(logs, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
  git("init", "-q");
  await fs.copyFile("private_runner/restart-keep-token.sh", path.join(root, "private_runner/restart-keep-token.sh"));
  await fs.writeFile(path.join(root, "private_runner/run-local.sh"), `#!/bin/bash
set -eu
[[ "$*" == "restart --mode full" && "$RUN_LOCAL_RUNNER_TOKEN" == fixture-token ]]
[[ "$RUN_LOCAL_RESTART_DETACHED" == 0 && "$RUN_LOCAL_FOREGROUND" == 1 ]]
[[ -z "\${BITTY_RUNNER_APP:-}\${BITTY_RUNNER_PREVIOUS:-}" ]]
sleep 0.15
echo ready >> private_runner/logs/ready
`, { mode: 0o755 });
  git("add", "private_runner");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "--no-gpg-sign", "-qm", "fixture");
  git("worktree", "add", "--detach", "-q", worktree);
  await fs.symlink(logs, path.join(worktree, "private_runner/logs"));
  await fs.writeFile(path.join(logs, "runner-token"), "fixture-token", { mode: 0o600 });
  return { root, worktree, logs };
}

test("idle restart rechecks active work and keeps admission closed during a slow handoff", async t => {
  const { root, worktree } = await fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = ms => t.mock.timers.tick(ms);
  let busy = true;
  const restart = createRunnerRestart({ root, busy: () => busy });
  assert.equal(restart.control("POST", worktree).state, "waiting");
  assert.equal(restart.control("POST", "current").error, "restart_already_scheduled");
  tick(60_000);
  busy = false;
  restart.changed();
  tick(9_999);
  const finish = restart.beginOperation();
  tick(60_000);
  assert.equal(restart.control("GET").state, "waiting");
  finish();
  busy = true; // A new session appeared before its UI notification.
  tick(10_000);
  assert.equal(restart.control("GET").state, "waiting");
  busy = false;
  restart.changed();
  tick(9_999);
  restart.changed();
  assert.equal(restart.control("POST", worktree).state, "waiting");
  tick(1);
  assert.equal(restart.control("GET").state, "starting");
  assert.throws(() => restart.beginOperation(), { code: "backend_unavailable", retryable: true });
  assert.equal(restart.control("DELETE").error, "restart_in_progress");
  tick(600_000);
  assert.equal(restart.control("GET").state, "starting");
  assert.equal(restart.control("POST", "main").error, "restart_already_scheduled");
  assert.throws(() => restart.beginOperation(), { code: "backend_unavailable" });
  await delay(350);
  assert.equal(restart.control("GET").state, "starting");
});

test("a failed launcher releases admission and permits a new request", async t => {
  const { root } = await fixture(t);
  await fs.writeFile(path.join(root, "private_runner/run-local.sh"), "#!/bin/bash\nexit 1\n");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const restart = createRunnerRestart({ root, busy: () => false });
  restart.control("POST", "current");
  t.mock.timers.tick(10_000);
  for (let i = 0; i < 100 && restart.starting; i++) await delay(30);
  assert.equal(restart.control("GET").state, "failed");
  assert.equal(restart.unreadFailure().stage, "handoff");
  restart.beginOperation()();
  assert.equal(restart.control("POST", "main").state, "waiting");
  restart.close();
});

async function installFailureReporter(worktree) {
  for (const file of ["tools/notify-operation.mjs", "src/runner-restart.mjs", "src/agent/agent-protocol.mjs"]) {
    const target = path.join(worktree, "private_runner", file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join("private_runner", file), target);
  }
}

test("missing token before worktree bootstrap does not create a private logs directory", async t => {
  const { worktree } = await fixture(t);
  await installFailureReporter(worktree);
  const logs = path.join(worktree, "private_runner/logs");
  await fs.unlink(logs);
  await assert.rejects(execFile("bash", ["private_runner/restart-keep-token.sh"], {
    cwd: worktree, env: { PATH: process.env.PATH, HOME: worktree },
  }), { code: 1, stderr: /runner token file is not readable/ });
  await assert.rejects(fs.lstat(logs), { code: "ENOENT" });
});

test("offline restart failure survives recovery across worktrees and only the matching ack consumes it", async t => {
  const { root, worktree, logs } = await fixture(t);
  await installFailureReporter(worktree);
  const report = stage => execFile(process.execPath,
    [path.join(worktree, "private_runner/tools/notify-operation.mjs"), "runner-failure", stage]);
  const recover = () => createRunnerRestart({ root, busy: () => false });
  const file = path.join(logs, "runner-restart-failure.json");
  await fs.writeFile(file, "incomplete");
  assert.equal(recover().unreadFailure(), undefined);
  await report("codex");
  const first = recover().unreadFailure();
  assert.equal(first.stage, "codex");
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await report("runner");
  await report("unsafe");
  const current = recover();
  current.acknowledgeFailure(first.id);
  const next = current.unreadFailure();
  assert.equal(next.stage, "runner");
  assert.notEqual(next.id, first.id);
  assert.deepEqual(Object.keys(next), ["id", "at", "stage"]);
  assert.deepEqual(recover().unreadFailure(), next);
  const runtime = await isolatedRuntime(logs);
  t.mock.method(runtime.codexWsProxyDebugLogWriter, "append", async () => ({ droppedLines: 0 }));
  t.mock.method(runtime.runnerRestart, "unreadFailure", current.unreadFailure);
  t.mock.method(runtime.runnerRestart, "acknowledgeFailure", current.acknowledgeFailure);
  for (const authenticated of [false, true]) {
    const sent = [];
    const socket = new EventEmitter();
    socket.readyState = 1;
    socket.send = data => sent.push(JSON.parse(data));
    runtime.runnerWsServer.emit("connection", socket, {
      url: "/runner-ws", headers: { host: "127.0.0.1" }, socket: { remoteAddress: "test" },
      [RUNNER_AUTHENTICATION]: authenticated ? { sessionId: "fixture" } : undefined,
    });
    assert.deepEqual(sent.find(event => event.op === "ready").payload.restartFailure, authenticated ? next : undefined);
    assert.deepEqual(recover().unreadFailure(), next);
    socket.emit("message", JSON.stringify({ channel: "control", op: "restart_failure_ack", payload: { id: next.id } }), false);
    socket.emit("close");
    assert.deepEqual(recover().unreadFailure(), authenticated ? undefined : next);
  }
});

test("checkout selection, cancellation, replacement of a script and shutdown fail safely", async t => {
  const { root, worktree } = await fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const restart = createRunnerRestart({ root: worktree, busy: () => false });
  assert.equal(restart.control("POST", "/tmp").error, "invalid_restart_target");
  assert.equal(restart.control("POST", "main").target, root);
  assert.equal(restart.control("DELETE").state, "none");
  t.mock.timers.tick(20_000);
  assert.equal(restart.control("GET").state, "none");
  assert.equal(restart.control("POST", "current").target, worktree);
  const script = path.join(worktree, "private_runner/restart-keep-token.sh");
  await fs.unlink(script);
  await fs.symlink("/bin/false", script);
  t.mock.timers.tick(10_000);
  assert.equal(restart.control("GET").state, "failed");
  assert.equal(restart.control("POST", "current").error, "invalid_restart_target");
  assert.equal(restart.control("POST", root).state, "waiting");
  restart.close();
  t.mock.timers.tick(20_000);
  assert.equal(restart.control("GET").error, "runner_stopping");
});

test("the detached token-preserving successor reaches ready after the launching process exits", async t => {
  const { root, worktree, logs } = await fixture(t);
  const moduleUrl = new URL("../src/runner-restart.mjs", import.meta.url).href;
  const source = `
    import { mock } from "node:test";
    import { createRunnerRestart } from ${JSON.stringify(moduleUrl)};
    mock.timers.enable({ apis: ["setTimeout"] });
    const restart = createRunnerRestart({ root: process.cwd(), busy: () => false });
    restart.control("POST", process.argv[1]);
    mock.timers.tick(10_000);
    process.exit(restart.starting ? 0 : 1);
  `;
  await execFile(process.execPath, ["--input-type=module", "-e", source, worktree], {
    cwd: root, env: { PATH: process.env.PATH, BITTY_RUNNER_APP: "1", BITTY_RUNNER_PREVIOUS: "123" },
  });
  const ready = path.join(logs, "ready");
  for (let i = 0; i < 100 && !await fs.stat(ready).catch(() => null); i++) await delay(30);
  assert.equal(await fs.readFile(ready, "utf8"), "ready\n");
});

async function isolatedRuntime(logs) {
  process.env.RUNNER_SKIP_SERVER_START = "1";
  process.env.BITTY_MEDIA_DIRECTORY = path.join(logs, "media");
  process.env.CODEX_CLI_SESSIONS_DIR = path.join(logs, "sessions");
  process.env.CLI_SESSION_INDEX_PATH = path.join(logs, "index.json");
  process.env.ACP_SESSION_STORE_PATH = path.join(logs, "acp.json");
  process.env.CODEX_WS_PROXY_DEBUG_LOG_DIR = path.join(logs, "debug");
  return (await import(`../src/server-runtime.mjs?restart=${encodeURIComponent(logs)}`)).__TESTING__;
}

test("restart CLI uses the owner socket and network session authentication cannot access the route", async t => {
  const { root, logs } = await fixture(t);
  const runtime = await isolatedRuntime(logs);
  const login = createRunnerLoginHttp({ service: {
    authenticate(token, { local }) {
      if (token === "session") return { sessionId: "device" };
      if (local && token === "fixture-token") return { local: true };
      throw Object.assign(new Error("unauthorized"), { status: 401 });
    },
  } });
  const socket = path.join(logs, "runner-control.sock");
  const server = http.createServer(login.wrap(runtime.handleBusinessRequest, { local: true }));
  const network = http.createServer(login.wrap(runtime.handleBusinessRequest));
  await new Promise(resolve => server.listen(socket, resolve));
  t.after(() => server.close());
  await new Promise(resolve => network.listen(0, "127.0.0.1", resolve));
  t.after(() => network.close());
  const url = `http://127.0.0.1:${network.address().port}/runner/restart`;
  for (const method of ["GET", "POST", "DELETE"]) {
    assert.equal((await fetch(url, { method, headers: { authorization: "Bearer session" } })).status, 404);
    assert.equal((await fetch(url, { method, headers: { authorization: "Bearer fixture-token" } })).status, 401);
  }
  const run = (...args) => execFile(process.execPath, [cli, ...args], {
    env: { PATH: process.env.PATH, BITTY_REPO_ROOT: root, RUNNER_CONTROL_SOCKET: socket },
  });
  assert.equal(JSON.parse((await run("status")).stdout).state, "none");
  assert.equal(JSON.parse((await run("cancel")).stdout).state, "none");
  await assert.rejects(run("schedule", root), { stderr: /invalid_restart_target/ });
  await assert.rejects(run("schedule", "relative"), { stderr: /schedule/ });
  await fs.chmod(path.join(logs, "runner-token"), 0o644);
  await assert.rejects(run("status"), { stderr: /control unavailable/ });
});

test("only the last raw upstream retiring clears child activity and invalidates pending lookups", async t => {
  const { logs } = await fixture(t);
  const runtime = await isolatedRuntime(logs);
  t.mock.method(runtime.codexWsProxyDebugLogWriter, "append", async () => ({ droppedLines: 0 }));
  const { children, pending } = runtime.rawSessionChildren;
  const open = () => {
    const relay = runtime.createCodexRelayContext({ upstreamWs: new EventEmitter() });
    runtime.attachCodexRelayUpstreamHandlers(relay);
    relay.upstreamWs.emit("open");
    t.after(() => runtime.cleanupCodexRelay(relay));
    return relay;
  };
  const first = open(), last = open();
  const spawnChild = relay => relay.upstreamWs.emit("message", JSON.stringify({
    method: "thread/started", params: { thread: { id: "child", parentThreadId: "parent", status: { type: "pendingInit" } } },
  }), false);
  spawnChild(first);
  first.upstreamWs.emit("close", 1006);
  assert.equal(children.get("child").status, "pendingInit");
  last.upstreamWs.emit("message", JSON.stringify({
    method: "thread/status/changed", params: { threadId: "unresolved", status: { type: "active" } },
  }), false);
  const lookup = pending.get("unresolved");
  assert.ok(lookup);
  last.clients.add({ readyState: 3, close() {} });
  last.upstreamWs.emit("close", 1006);
  assert.equal(last.closed, false, "subscribers still retain the disconnected relay");
  assert.equal(children.size, 0);
  assert.equal(pending.size, 0);
  await lookup;
  const replacement = open();
  spawnChild(replacement);
  runtime.cleanupCodexRelay(last);
  assert.equal(children.size, 1);
  runtime.cleanupCodexRelay(replacement);
  assert.equal(children.size, 0);
});
