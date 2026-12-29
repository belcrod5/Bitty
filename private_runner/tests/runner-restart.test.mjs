import assert from "node:assert/strict";
import { execFile as execute, execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createRunnerLoginHttp } from "../src/runner-login-http.mjs";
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

test("idle restart waits for all sessions and admissions, rechecks, and releases the gate on failure", async t => {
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
  tick(120_000);
  assert.equal(restart.control("GET").state, "failed");
  restart.beginOperation()();
  // Let the simulated successor finish before removing the temporary checkout.
  await delay(350);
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

test("restart CLI uses the owner socket and network session authentication cannot access the route", async t => {
  const { root, logs } = await fixture(t);
  process.env.RUNNER_SKIP_SERVER_START = "1";
  process.env.BITTY_MEDIA_DIRECTORY = path.join(logs, "media");
  const { __TESTING__: runtime } = await import("../src/server-runtime.mjs");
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
