import test from "node:test";
import { createHash } from "node:crypto";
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

test("CLI requests a browser panel using non-secret metadata and returns only status through Unix socket", async (t) => {
  let body; let posts = 0; let reads = 0;
  const run = await fixture(t, (req, res, input) => {
    if (req.method === "POST") { posts++; body = input; assert.equal(req.url, "/browser-control/requests"); }
    else { reads++; assert.equal(req.url, `/browser-control/requests/${body.requestId}`); }
    res.end(JSON.stringify({ requestId: body.requestId, status: req.method === "POST" ? "pending" : "completed", unexpected: "PRIVATE_UNEXPECTED_FIELD" }));
  });
  const result = await run("request", "--context", "ctx_current", "--cdp-url", "ws://127.0.0.1:9222/devtools/page/TAB", "--origin", "https://example.com", "--label", "Password");
  assert.equal(posts, 1);
  assert.equal(reads, 0);
  assert.deepEqual(Object.keys(body).sort(), ["context", "requestId", "target"]);
  assert.deepEqual(body.target, { cdpUrl: "ws://127.0.0.1:9222/devtools/page/TAB", origin: "https://example.com", label: "Password" });
  const lines = result.stdout.trim().split("\n").map(JSON.parse);
  assert.deepEqual(lines.map((line) => line.status), ["requesting", "pending"]);
  assert.equal(result.stdout.includes("PRIVATE"), false);
});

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
  const replaced = await run("replace", "--context", "ctx_current", "--cdp-url", "ws://127.0.0.1:9222/devtools/page/TAB", "--origin", "https://example.com", "--label", "Login");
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

test("extension discovery returns bounded origin-filtered IDs and requests the same explicit page without exposing payload extras", async (t) => {
  const browserId = "ca06417e-159e-4929-a97d-17ca1c189e01"; let calls = 0;
  const run = await fixture(t, (req, res, body) => {
    calls++;
    if (calls === 1) {
      assert.equal(req.url, "/browser-control/targets?origin=https%3A%2F%2Fexample.com");
      res.end(JSON.stringify({ browserId, targets: [{ targetId: "PAGE", tabId: 12, origin: "https://example.com", url: "PRIVATE", title: "PRIVATE" }], private: "PRIVATE" }));
    } else if (calls === 2) {
      assert.deepEqual(body.target, { browserId, targetId: "PAGE", origin: "https://example.com", label: "Continue" });
      res.end(JSON.stringify({ requestId: body.requestId, status: "pending" }));
    } else { res.statusCode = 400; res.end(JSON.stringify({ status: "browser_extension_not_connected", private: "PRIVATE" })); }
  });
  const discovery = await run("discover", "--origin", "https://example.com");
  assert.deepEqual(JSON.parse(discovery.stdout), { browserId, targets: [{ targetId: "PAGE", tabId: 12, origin: "https://example.com" }] });
  const requested = await run("request", "--context", "ctx_current", "--browser-id", browserId, "--target-id", "PAGE", "--origin", "https://example.com", "--label", "Continue");
  assert.equal((discovery.stdout + requested.stdout).includes("PRIVATE"), false);
  await assert.rejects(run("discover", "--origin", "https://example.com"), (error) => error.stderr.includes("browser_extension_not_connected") && !error.stderr.includes("PRIVATE"));
  for (const args of [["request", "--context", "ctx_current", "--browser-id", browserId, "--origin", "https://example.com", "--label", "Continue"], ["discover", "--origin", "https://example.com", "--value", "PRIVATE"]]) await assert.rejects(run(...args));
  assert.equal(calls, 3);
});

test("exact observed URL discovery sends only its fingerprint, checks filter support and strips the echo", async (t) => {
  const browserId = "ca06417e-159e-4929-a97d-17ca1c189e01", url = "https://example.com/account?PRIVATE=1#private";
  const urlHash = createHash("sha256").update(url).digest("hex");
  let calls = 0;
  const run = await fixture(t, (req, res) => {
    calls++;
    assert.equal(req.url, `/browser-control/targets?origin=https%3A%2F%2Fexample.com&urlHash=${urlHash}`);
    assert.equal(req.url.includes("PRIVATE"), false);
    res.end(JSON.stringify({ browserId, targets: [{ targetId: "PAGE", tabId: 12, origin: "https://example.com" }],
      ...(calls === 1 ? { urlHash } : calls === 2 ? {} : { urlHash: "0".repeat(64) }) }));
  });
  const args = ["discover", "--origin", "https://example.com", "--url", url];
  assert.deepEqual(JSON.parse((await run(...args)).stdout), { browserId, targets: [{ targetId: "PAGE", tabId: 12, origin: "https://example.com" }] });
  for (let n = 0; n < 2; n++) await assert.rejects(run(...args), (error) => error.stderr.includes("browser_extension_update_required") && !error.stderr.includes("PRIVATE"));
  for (const invalid of ["https://other.example/account", "file:///private", "invalid"])
    await assert.rejects(run("discover", "--origin", "https://example.com", "--url", invalid));
  assert.equal(calls, 3);
});

test("CLI lists connection IDs only and explicit discovery rejects a different browser without fallback", async (t) => {
  const browserId = "ca06417e-159e-4929-a97d-17ca1c189e01"; let calls = 0;
  const run = await fixture(t, (req, res) => {
    calls++;
    if (calls === 1) {
      assert.equal(req.url, "/browser-control/browsers");
      res.end(JSON.stringify({ browsers: [{ browserId, private: "PRIVATE" }], extra: "PRIVATE" }));
    } else {
      assert.equal(req.url, `/browser-control/targets?origin=https%3A%2F%2Fexample.com&browserId=${browserId}`);
      res.end(JSON.stringify({ browserId: calls === 2 ? browserId : id, targets: [{ targetId: "PAGE", tabId: 1, origin: "https://example.com" }] }));
    }
  });
  assert.deepEqual(JSON.parse((await run("browsers")).stdout), { browsers: [{ browserId }] });
  const args = ["discover", "--origin", "https://example.com", "--browser-id", browserId];
  assert.equal(JSON.parse((await run(...args)).stdout).browserId, browserId);
  await assert.rejects(run(...args), (error) => error.stderr.includes("browser_extension_connection_changed"));
  for (const invalid of ["", "wrong", "../private"]) await assert.rejects(run("discover", "--origin", "https://example.com", "--browser-id", invalid));
  await assert.rejects(run("browsers", "--browser-id", browserId));
  assert.equal(calls, 3);
});

test("CLI reuses a fixed profile ID, validates its echo and returns fresh connection metadata", async (t) => {
  const profileId = "97ed42b9-1a81-41b1-a05f-214e8d13200a"; let calls = 0;
  const run = await fixture(t, (req, res) => {
    calls++;
    if (calls === 1) {
      assert.equal(req.url, "/browser-control/browsers");
      res.end(JSON.stringify({ browsers: [{ browserId: id, profileId, extra: "PRIVATE" }] }));
    } else {
      assert.equal(req.url, `/browser-control/targets?origin=https%3A%2F%2Fexample.com&profileId=${profileId}`);
      res.end(JSON.stringify({ browserId: id, ...(calls === 2 ? { profileId } : calls === 3 ? { profileId: id } : {}), targets: [], extra: "PRIVATE" }));
    }
  });
  assert.deepEqual(JSON.parse((await run("browsers")).stdout), { browsers: [{ browserId: id, profileId }] });
  const args = ["discover", "--origin", "https://example.com", "--profile-id", profileId];
  assert.deepEqual(JSON.parse((await run(...args)).stdout), { browserId: id, profileId, targets: [] });
  await assert.rejects(run(...args), (error) => error.stderr.includes("browser_extension_connection_changed"));
  await assert.rejects(run(...args), (error) => error.stderr.includes("browser_extension_update_required"));
  await assert.rejects(run(...args, "--browser-id", id));
  await assert.rejects(run("discover", "--origin", "https://example.com", "--profile-id", "wrong"));
  assert.equal(calls, 4);
});

test("saved profile names preserve mappings and resolve only their exact fixed ID", async (t) => {
  const directory = await fs.realpath(await fs.mkdtemp("/tmp/bitty-profile-names-")); let calls = 0;
  const profileId = "97ed42b9-1a81-41b1-a05f-214e8d13200a";
  const run = await fixture(t, (req, res) => {
    calls++;
    assert.equal(req.url, `/browser-control/targets?origin=https%3A%2F%2Fexample.com&profileId=${profileId}`);
    if (calls === 1) res.end(JSON.stringify({ browserId: id, profileId, targets: [] }));
    else { res.statusCode = 400; res.end(JSON.stringify({ status: "browser_extension_not_connected" })); }
  }, directory);
  const sharedLogs = path.join(directory, "shared-logs"); await fs.mkdir(sharedLogs); await fs.mkdir(path.join(directory, "private_runner"));
  await fs.symlink(sharedLogs, path.join(directory, "private_runner/logs"), "dir");
  assert.deepEqual(JSON.parse((await run("profiles")).stdout), { profiles: {} });
  await run("set-profile", "--name", "Personal", "--profile-id", id);
  await run("set-profile", "--name", "Work(D)", "--profile-id", profileId);
  await run("set-profile", "--name", "Personal", "--profile-id", profileId);
  assert.deepEqual(JSON.parse((await run("profiles")).stdout), { profiles: { Personal: profileId, "Work(D)": profileId } });
  const file = path.join(directory, "private_runner/logs/browser-control-profiles.json");
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await fs.readdir(path.dirname(file)), ["browser-control-profiles.json"], "atomic writes leave no temporary files");
  const args = ["discover", "--origin", "https://example.com", "--profile", "Work(D)"];
  assert.deepEqual(JSON.parse((await run(...args)).stdout), { browserId: id, profileId, targets: [] });
  await assert.rejects(run(...args), (error) => error.stderr.includes("browser_extension_not_connected"));
  await assert.rejects(run("discover", "--origin", "https://example.com", "--profile", "work(d)"), (error) => error.stderr.includes("browser_profile_not_configured"));
  await assert.rejects(run("discover", "--origin", "https://example.com", "--profile", "constructor"), (error) => error.stderr.includes("browser_profile_not_configured"));
  for (const selector of ["--profile-id", "--browser-id"]) await assert.rejects(run(...args, selector, id));
  for (const name of ["../other", "$(touch injected)", "__proto__", "name\nother"]) await assert.rejects(run("set-profile", "--name", name, "--profile-id", id));
  assert.equal(calls, 2, "invalid or unknown names never contact the Runner or select a fallback profile");
});

test("profile settings reject unsafe or malformed files without overwriting them", async (t) => {
  const directory = await fs.realpath(await fs.mkdtemp("/tmp/bitty-profile-settings-"));
  const run = await fixture(t, () => assert.fail("settings commands never contact the Runner"), directory);
  const file = path.join(directory, "private_runner/logs/browser-control-profiles.json");
  await fs.mkdir(path.dirname(file), { recursive: true });
  for (const contents of ["null", "[]", '{"Work":"not-a-uuid"}', '{"../invalid":"' + id + '"}', "invalid-json"]) {
    await fs.writeFile(file, contents, { mode: 0o600 });
    await assert.rejects(run("set-profile", "--name", "Work", "--profile-id", id), (error) => error.stderr.includes("browser_profile_config_invalid"));
    assert.equal(await fs.readFile(file, "utf8"), contents);
  }
  await fs.writeFile(file, "{}"); await fs.chmod(file, 0o644);
  await assert.rejects(run("profiles"), (error) => error.stderr.includes("browser_profile_config_invalid"));
  await fs.rm(file); const target = path.join(directory, "keep.json"); await fs.writeFile(target, "{}", { mode: 0o600 }); await fs.symlink(target, file);
  await assert.rejects(run("set-profile", "--name", "Work", "--profile-id", id), (error) => error.stderr.includes("browser_profile_config_invalid"));
  assert.equal(await fs.readFile(target, "utf8"), "{}");
});


test("request errors preserve only fixed actionable codes even before a card exists", async (t) => {
  let status = "desktop_control_busy";
  const run = await fixture(t, (_req, res) => { res.statusCode = 400; res.end(JSON.stringify({ status, message: "PRIVATE_ERROR", owner: "PRIVATE_OWNER" })); });
  for (const code of ["desktop_control_busy", "capacity_exceeded", "context_expired", "request_unavailable", "session_unresolved"]) {
    status = code;
    await assert.rejects(run("request", "--desktop", "--context", "ctx_current", "--label", "Mac"), (error) => error.stderr.startsWith(code + ":") && !error.stderr.includes("PRIVATE"));
  }
  status = "PRIVATE_UNKNOWN_ERROR";
  await assert.rejects(run("request", "--desktop", "--context", "ctx_current", "--label", "Mac"), (error) => error.stderr.startsWith("Browser control unavailable.") && !error.stderr.includes("PRIVATE"));
});
