import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { promises as fs } from "node:fs";
import { execFile as callback } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execFile = promisify(callback);
const script = fileURLToPath(new URL("../../skills/bitty-browser-control/scripts/bitty-browser-control.mjs", import.meta.url));
const id = "ed7136da-8e5a-492d-b7ef-7e8eab59188d";
async function fixture(t, handle, directory = null) {
  directory ||= await fs.realpath(await fs.mkdtemp("/tmp/bitty-control-cli-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const tokenPath = path.join(directory, "token"); await fs.writeFile(tokenPath, "local-cli-test-token", { mode: 0o600 });
  const socketPath = path.join(directory, "runner.sock");
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer local-cli-test-token");
    let text = ""; for await (const chunk of req) text += chunk;
    await handle(req, res, text ? JSON.parse(text) : null);
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return (...args) => execFile(process.execPath, [script, ...args], { cwd: directory,
    env: { ...process.env, BITTY_REPO_ROOT: directory, BITTY_RUNNER_TOKEN_FILE: tokenPath, RUNNER_CONTROL_SOCKET: socketPath, BITTY_RUNNER_URL: "https://must-not-use.example" } });
}

test("desktop request and replace require explicit scope and never perform browser discovery", async (t) => {
  const bodies = [];
  const run = await fixture(t, (req, res, body) => {
    assert.equal(req.method, "POST"); assert.equal(req.url, "/browser-control/requests");
    bodies.push(body);
    res.end(JSON.stringify({ requestId: body.requestId, status: "pending", extra: "PRIVATE" }));
  });
  for (const command of ["request", "replace"]) {
    const result = await run(command, "--desktop", "--context", "ctx_current", "--label", "Macを操作");
    assert.deepEqual(bodies.at(-1).target, { kind: "desktop", label: "Macを操作" });
    assert.equal(bodies.at(-1).replace, command === "replace" ? true : undefined);
    assert.equal(result.stdout.includes("PRIVATE"), false);
  }
  for (const args of [
    ["--origin", "https://example.com"], ["--cdp-url", "ws://127.0.0.1:9222/devtools/page/TAB"],
    ["--browser-id", id, "--target-id", "TAB"], ["--profile-id", id], ["--desktop"], ["true"],
  ]) await assert.rejects(run("request", "--desktop", "--context", "ctx_current", "--label", "Mac", ...args));
  await assert.rejects(run("request", "--context", "ctx_current", "--label", "Mac"));
  await assert.rejects(run("discover", "--desktop", "--origin", "https://example.com"));
  assert.equal(bodies.length, 2);
});

test("desktop failure statuses return only fixed setup codes", async (t) => {
  let failureCode = "desktop_permission_required";
  const run = await fixture(t, (_req, res) => res.end(JSON.stringify({ requestId: id, status: "failed", failureCode, message: "PRIVATE" })));
  assert.deepEqual(JSON.parse((await run("status", "--request", id)).stdout), { requestId: id, status: "failed", failureCode });
  failureCode = "desktop_app_update_required";
  assert.deepEqual(JSON.parse((await run("status", "--request", id)).stdout), { requestId: id, status: "failed", failureCode });
  failureCode = "desktop_display_unavailable";
  assert.deepEqual(JSON.parse((await run("status", "--request", id)).stdout), { requestId: id, status: "failed", failureCode });
  failureCode = "PRIVATE_ERROR";
  assert.deepEqual(JSON.parse((await run("status", "--request", id)).stdout), { requestId: id, status: "failed" });
});

test("status recovery is read-only; raw backend errors and invalid IDs cannot leak", async (t) => {
  let requests = 0;
  const run = await fixture(t, (req, res) => {
    requests++; assert.equal(req.method, "GET");
    if (requests === 1) res.end(JSON.stringify({ requestId: id, status: "control_status_unknown", inputStatusUnknown: true, extra: "PRIVATE" }));
    else if (requests === 2) { res.statusCode = 500; res.end(JSON.stringify({ message: "PRIVATE_BACKEND_ERROR" })); }
    else res.end(JSON.stringify({ requestId: "PRIVATE_FAKE_ID", status: "completed" }));
  });
  assert.deepEqual(JSON.parse((await run("status", "--request", id)).stdout), { requestId: id, status: "control_status_unknown", inputStatusUnknown: true });
  for (let n = 0; n < 2; n++) await assert.rejects(run("status", "--request", id), (error) => !error.stderr.includes("PRIVATE"));
  await assert.rejects(run("status", "--request", "../wrong"));
  await assert.rejects(run("request", "--value", "DO_NOT_ACCEPT_SECRETS"));
  assert.equal(requests, 3);
});

test("explicit replace and cancel carry only the current context and fixed panel metadata", async (t) => {
  const bodies = [];
  const run = await fixture(t, (req, res, body) => {
    assert.equal(req.method, "POST"); bodies.push(body);
    assert.equal(req.url, bodies.length === 1 ? "/browser-control/requests" : `/browser-control/requests/${id}/cancel`);
    res.end(JSON.stringify({ requestId: body.requestId, status: bodies.length === 1 ? "pending" : "cancelled", inputStatusUnknown: true, extra: "PRIVATE" }));
  });
  const replaced = await run("replace", "--desktop", "--context", "ctx_current", "--label", "Mac");
  assert.equal(bodies[0].replace, true);
  assert.deepEqual(Object.keys(bodies[0]).sort(), ["context", "replace", "requestId", "target"]);
  const cancelled = await run("cancel", "--context", "ctx_current", "--request", id);
  assert.deepEqual(bodies[1], { requestId: id, context: "ctx_current" });
  assert.deepEqual(JSON.parse(cancelled.stdout), { requestId: id, status: "cancelled", inputStatusUnknown: true });
  assert.equal((replaced.stdout + cancelled.stdout).includes("PRIVATE"), false);
  for (const args of [["cancel", "--request", id], ["cancel", "--context", "ctx_current", "--request", "../wrong"],
    ["cancel", "--context", "ctx_current", "--request", id, "--value", "PRIVATE"], ["replace", "--context", "ctx_current"]]) await assert.rejects(run(...args));
  assert.equal(bodies.length, 2);
});

test("request errors preserve only fixed actionable codes even before a card exists", async (t) => {
  let status = "desktop_control_busy";
  const run = await fixture(t, (_req, res) => { res.statusCode = 400; res.end(JSON.stringify({ status, message: "PRIVATE_ERROR", owner: "PRIVATE_OWNER" })); });
  for (const code of ["desktop_control_busy", "capacity_exceeded", "context_expired", "request_unavailable", "session_unresolved"]) {
    status = code;
    await assert.rejects(run("request", "--desktop", "--context", "ctx_current", "--label", "Mac"), (error) => error.stderr.startsWith(code + ":") && !error.stderr.includes("PRIVATE"));
  }
  status = "PRIVATE_UNKNOWN_ERROR";
  await assert.rejects(run("request", "--desktop", "--context", "ctx_current", "--label", "Mac"), (error) => error.stderr.startsWith("Mac control unavailable.") && !error.stderr.includes("PRIVATE"));
});


test("legacy discovery/profile commands and page flags are rejected without contacting Runner", async (t) => {
  let calls = 0;
  const run = await fixture(t, () => { calls++; });
  for (const args of [["browsers"], ["profiles"], ["set-profile", "--name", "Work", "--profile-id", id],
    ["discover", "--origin", "https://example.com"], ["request", "--context", "ctx_current", "--label", "Page", "--cdp-url", "ws://127.0.0.1:9222/devtools/page/TAB"]]) await assert.rejects(run(...args));
  assert.equal(calls, 0);
});
