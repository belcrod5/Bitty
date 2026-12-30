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
  git("init", "-q", "-b", "main");
  await fs.mkdir(path.join(root, "private_runner/src"));
  await fs.copyFile("private_runner/src/main-build.mjs", path.join(root, "private_runner/src/main-build.mjs"));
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
  return { root, worktree, logs, git };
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
  for (const file of ["tools/notify-operation.mjs", "src/runner-restart.mjs", "src/main-build.mjs", "src/agent/agent-protocol.mjs"]) {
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
  assert.equal((await fetch(new URL("/runner/build", url), {
    method: "POST", headers: { authorization: "Bearer session" }, body: JSON.stringify({ platform: "ios" }),
  })).status, 404);
  const restart = createRunnerRestart({ root, busy: () => true });
  t.mock.method(runtime.runnerRestart, "build", restart.build);
  assert.equal(JSON.parse((await run("build", "ios")).stdout).restart, false);
  const both = JSON.parse((await run("build", "both", "--restart")).stdout);
  assert.deepEqual(both.builds, ["ios", "macos"]);
  assert.equal(both.restart, true);
  await assert.rejects(run("build", "macos", "--unknown"), { stderr: /schedule/ });
  await assert.rejects(run("build", root), { stderr: /schedule/ });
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

async function waitFor(condition) {
  for (let i = 0; i < 200; i++) {
    if (await condition()) return;
    await delay(25);
  }
  assert.fail("timed out waiting for build");
}

async function buildFixture(t) {
  const { root, logs, worktree, git } = await fixture(t);
  const calls = path.join(logs, "calls");
  const hold = path.join(logs, "hold");
  const commit = async (file, value = "changed") => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), value);
    git("add", file);
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "--no-gpg-sign", "-qm", file);
  };
  for (const dir of ["scripts/ios", "scripts/macos", "expo/ios/Bitty.xcworkspace",
    "expo/ios/build/oneshot-derived-data/Build/Products/Release-iphoneos/Bitty.app", "bin"]) {
    await fs.mkdir(path.join(root, dir), { recursive: true });
  }
  await fs.copyFile("scripts/ios/build-expo-ios-device.sh", path.join(root, "scripts/ios/build-expo-ios-device.sh"));
  await fs.writeFile(path.join(root, ".env.ios.local"), "IOS_DEVICE_ID=fixture\n");
  const stub = async (name, body) => fs.writeFile(path.join(root, name), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });
  await stub("scripts/ios/prepare-keychain.sh", "exit 0");
  await stub("bin/npx", "exit 0");
  await stub("bin/codesign", "echo aps-environment");
  await stub("bin/xcodebuild", 'echo ios >> private_runner/logs/calls; while test -f private_runner/logs/hold; do sleep 0.02; done');
  await stub("bin/xcrun", "echo install >> private_runner/logs/calls");
  await stub("scripts/macos/build-expo-macos.sh", "echo macos >> private_runner/logs/calls; while test -f private_runner/logs/hold-mac; do sleep 0.02; done");
  const oldPath = process.env.PATH;
  process.env.PATH = path.join(root, "bin") + ":" + oldPath;
  t.after(() => { process.env.PATH = oldPath; });
  git("add", "scripts");
  await commit("expo/App.tsx", "initial");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent = [];
  const runner = createRunnerRestart({
    root: worktree, busy: () => false, notify: (operation, stage) => sent.push([operation, stage]),
  });
  const status = () => runner.control("GET");
  const readCalls = () => fs.readFile(calls, "utf8").catch(() => "");
  return { root, logs, hold, runner, sent, commit, readCalls, status, git };
}

test("parallel agents merge approved main operations, wait again for sessions and never install stale iOS", async t => {
  const { logs, hold, runner, sent, commit, readCalls, status } = await buildFixture(t);
  await fs.writeFile(hold, "");
  assert.equal(runner.control("POST", "main").state, "waiting");
  assert.equal(runner.build("ios").restart, true);
  assert.equal(runner.control("POST", "current").error, "restart_already_scheduled");
  t.mock.timers.tick(10_000);
  await waitFor(async () => await readCalls() === "ios\n");
  assert.equal(status().state, "building");
  assert.equal(runner.control("DELETE").error, "build_in_progress");
  const finish = runner.beginOperation();
  assert.deepEqual(runner.build("both").builds, ["ios", "macos"]);
  await commit("expo/App.tsx");
  await fs.unlink(hold);
  await waitFor(() => status().state === "waiting");
  t.mock.timers.tick(60_000);
  finish();
  t.mock.timers.tick(9999);
  assert.equal(await readCalls(), "ios\n");
  assert.deepEqual(sent, []);
  t.mock.timers.tick(1);
  await waitFor(() => runner.starting);
  assert.equal(runner.build("ios").error, "restart_in_progress");
  assert.equal(await readCalls(), "ios\nios\ninstall\nmacos\n");
  assert.deepEqual(sent, [["ios-build", undefined], ["macos-build", undefined]]);
  await waitFor(async () => await fs.stat(path.join(logs, "ready")).catch(() => false));
  assert.equal(await fs.readFile(path.join(logs, "ready"), "utf8"), "ready\n");
});

test("duplicate build-only requests ignore docs and server commits and do not restart", async t => {
  const { hold, runner, sent, commit, readCalls, status } = await buildFixture(t);
  await fs.writeFile(hold, "");
  assert.equal(runner.build("ios").restart, false);
  t.mock.timers.tick(10_000);
  await waitFor(async () => await readCalls() === "ios\n");
  await commit("docs/guide.md");
  await commit("expo/macos/AppDelegate.mm");
  await commit("private_runner/src/example.mjs");
  assert.deepEqual(runner.build("ios").builds, ["ios"]);
  await fs.unlink(hold);
  await waitFor(() => status().state === "none");
  assert.equal(await readCalls(), "ios\ninstall\n");
  assert.deepEqual(sent, [["ios-build", undefined]]);
});

test("unapproved operations, changed main branches and build failures stop before restart", async t => {
  const { root, runner, sent, readCalls, status, git } = await buildFixture(t);
  assert.equal(runner.build("../ios").error, "invalid_build_request");
  assert.equal(runner.build("ios", "false").error, "invalid_build_request");
  runner.build("both", true);
  assert.equal(runner.control("DELETE").state, "none");
  t.mock.timers.tick(10_000);
  assert.equal(await readCalls(), "");
  await fs.writeFile(path.join(root, "bin/xcrun"), "#!/bin/bash\nexit 37\n");
  runner.build("ios", true);
  t.mock.timers.tick(10_000);
  await waitFor(() => status().state === "failed");
  assert.deepEqual(sent, [["ios-build-failed", "install"]]);
  assert.equal(status().failed, "ios");
  assert.equal(status().stage, "install");
  t.mock.timers.tick(60_000);
  assert.equal(await readCalls(), "ios\n");
  runner.build("macos", true);
  git("switch", "-c", "different");
  t.mock.timers.tick(10_000);
  assert.equal(status().state, "failed");
  assert.equal(runner.build("macos").error, "invalid_restart_target");
  assert.equal(await readCalls(), "ios\n");
});

test("a shared change during the second build refreshes both versions before notifying once", async t => {
  const { logs, runner, sent, commit, readCalls, status } = await buildFixture(t);
  const hold = path.join(logs, "hold-mac");
  await fs.writeFile(hold, "");
  runner.build("both");
  t.mock.timers.tick(10_000);
  await waitFor(async () => (await readCalls()).endsWith("macos\n"));
  assert.deepEqual(sent, []);
  await commit("expo/App.tsx", "newer");
  await fs.unlink(hold);
  await waitFor(() => status().state === "none");
  assert.equal(await readCalls(), "ios\ninstall\nmacos\nios\ninstall\nmacos\n");
  assert.deepEqual(sent, [["ios-build", undefined], ["macos-build", undefined]]);
});

test("an old main checkout cannot accidentally receive build-and-restart requests", async t => {
  const { root, worktree } = await fixture(t);
  await fs.unlink(path.join(root, "private_runner/src/main-build.mjs"));
  const runner = createRunnerRestart({ root: worktree, busy: () => true });
  assert.equal(runner.build("ios", true).error, "invalid_restart_target");
  assert.equal(runner.control("GET").state, "none");
});

test("scheduled builds reject a replaced script at execution, without a restart", async t => {
  const { root, runner, sent, status, readCalls } = await buildFixture(t);
  runner.build("ios", true);
  const script = path.join(root, "scripts/ios/build-expo-ios-device.sh");
  await fs.unlink(script);
  await fs.symlink("../macos/build-expo-macos.sh", script);
  t.mock.timers.tick(10_000);
  assert.equal(status().state, "failed");
  assert.deepEqual(sent, [["ios-build-failed", "prepare"]]);
  assert.equal(await readCalls(), "");
});
