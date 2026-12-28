import assert from "node:assert/strict";
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createCallerIdHttpHandler } from "../src/caller-id.mjs";
import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
import { fakeClient } from "./helpers/structured-codex-client.mjs";

const on = { enabled: true };
const off = { enabled: false };
const settings = { model: "gpt-5.4-mini", effort: "low", systemPrompt: "{TEL} の発信元" };

async function fixture(t, { hold, enabled = true, missing = false } = {}) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.UTC(2026, 0, 1) });
  const dir = await mkdtemp(path.join(os.tmpdir(), "bitty-caller-history-"));
  const historyFile = path.join(dir, "calls.sqlite");
  const db = new DatabaseSync(historyFile);
  db.exec(`CREATE TABLE ZCALLRECORD (Z_PK INTEGER PRIMARY KEY, ZDATE REAL,
    ZADDRESS BLOB, ZORIGINATED INTEGER, ZSERVICE_PROVIDER TEXT)`);
  const insert = db.prepare("INSERT INTO ZCALLRECORD VALUES(NULL,?,?,?,?)");
  const pushes = [];
  const clients = [];
  const sessions = new Set(["one", "two"]);
  const checkpointFile = path.join(dir, "caller-subscriptions.json");
  const options = {
    history: {
      checkpointFile,
      historyFile: missing ? path.join(dir, "missing.sqlite") : historyFile,
      enabled,
      isSessionActive: id => sessions.has(id),
      pushDeviceStore: { listDevices: async () => [...sessions].map(id => ({ authSessionId: id, apnsToken: id })) },
      apnsClient: { sendToDevice: async (...args) => pushes.push(args) },
    },
    workspaceDirectory: dir,
    createClient: () => {
      const client = fakeClient({ name: "架空店舗" }, { tool: "webSearch", hold });
      clients.push(client);
      return client;
    },
    readJsonBody: async req => req.body,
    json: (res, status, payload) => Object.assign(res, { status, payload }),
  };
  let handler = createCallerIdHttpHandler(options);
  t.after(async () => {
    handler.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function post(body, sessionId = "one", route = "/caller-id/auto") {
    const response = {};
    const req = { method: "POST", body, [RUNNER_AUTHENTICATION]: { sessionId } };
    assert.equal(await handler(req, response, route), true);
    return response;
  }
  return {
    db, pushes, clients, sessions, post, dir, checkpointFile,
    restart(macEnabled = enabled) {
      handler.close();
      handler = createCallerIdHttpHandler({ ...options, history: { ...options.history, enabled: macEnabled } });
    },
    approve: (id, overrides, sessionId) => post({ ...settings, id, ...overrides }, sessionId, "/caller-id/auto/lookup"),
    calls: async sessionId => (await post(on, sessionId)).payload.calls,
    incoming(phone, offset = 1, from = 0, provider = "com.apple.Telephony") {
      insert.run((Date.now() - Date.UTC(2001, 0, 1)) / 1000 + offset, phone, from, provider);
    },
    tick: async (ms = 15_000) => { t.mock.timers.tick(ms); await setImmediate(); },
  };
}

test("auto requires both a live Runner session and Mac opt-in, never exposes SQLite errors", async t => {
  const { post } = await fixture(t, { enabled: false });
  for (const id of [null, "revoked"]) assert.equal((await post(on, id)).status, 401);
  assert.equal((await post({ enabled: "true" })).status, 400);
  assert.deepEqual(await post(on), { status: 503, payload: { error: "call_history_disabled" } });
  assert.deepEqual(await post(off), { status: 200, payload: { calls: [] } });
});

test("unknown schema is unsupported", async t => {
  const { db, post } = await fixture(t);
  db.exec("DROP TABLE ZCALLRECORD");
  assert.deepEqual((await post(on)).payload, { error: "call_history_unsupported" });
});

test("missing call database is not created by the reader", async t => {
  const { post, dir } = await fixture(t, { missing: true });
  assert.deepEqual((await post(on)).payload, { error: "call_history_unavailable" });
  await assert.rejects(access(path.join(dir, "missing.sqlite")), { code: "ENOENT" });
});

test("read denial reports only a permission code and recovers after access returns", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, async t => {
  const { dir, post, calls, incoming, tick, clients, pushes, restart } = await fixture(t);
  const file = path.join(dir, "calls.sqlite");
  const denied = { status: 503, payload: { error: "call_history_permission_denied" } };
  await chmod(file, 0o000);
  assert.deepEqual(await post(on), denied);
  await chmod(file, 0o600);
  assert.deepEqual(await calls(), []);
  incoming("09000000123");
  await tick();
  assert.equal((await calls()).length, 1);
  await chmod(file, 0o000);
  await tick();
  assert.deepEqual(await post(on), denied);
  assert.equal(clients.length, 0);
  assert.equal(pushes.length, 1);
  await chmod(file, 0o600);
  await tick();
  assert.equal((await calls()).length, 1);
  restart();
  await chmod(file, 0o000);
  assert.deepEqual(await post(on), denied);
  await chmod(file, 0o600);
  assert.equal((await calls()).length, 1);
});

test("filters stale, outgoing, third-party and foreign calls, isolates sessions and trusts only stored numbers", async t => {
  const { incoming, calls, tick, clients, pushes, approve } = await fixture(t);
  incoming("09000000111", 1);
  assert.deepEqual(await calls(), []);
  incoming("09000000222", -10);
  incoming("09000000333", 1, 1);
  incoming("09000000444", 1, 0, "com.apple.FaceTime");
  incoming("+12025550100");
  incoming("非通知");
  incoming("090-0000-0000", 2);
  incoming("03 0000 0000", 3);
  incoming(Buffer.from("+81 90 0000 0000"), 4);
  await tick();
  const list = await calls();
  assert.deepEqual(list.map(c => c.phone), ["0300000000", "09000000000"]);
  assert.ok(list.every(c => c.state === "new"));
  assert.equal(clients.length, 0);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0][0], "one");
  assert.deepEqual(pushes[0][1], { aps: { "content-available": 1 }, bittyCallerRefresh: 1 });
  assert.equal(pushes[0][2].authSessionId, "one");
  assert.equal(pushes[0][2].pushType, "background");
  assert.deepEqual(await calls("two"), []);
  const id = list[0].id;
  assert.equal((await approve(id, {}, "two")).status, 404);
  assert.equal((await approve(id, { systemPrompt: "no number" })).status, 400);
  assert.equal((await approve(id, { phone: "09000000555" })).status, 200);
  await approve(id);
  assert.equal((await calls())[0].state, "pending");
  await t.waitFor(() => assert.equal(pushes.length, 2));
  const turn = clients[0].calls.find(item => item.method === "turn/start");
  assert.equal(turn.params.input[0].text, "0300000000");
  assert.equal(clients.length, 1);
  assert.deepEqual((await calls())[0], { ...list[0], state: "done", name: "架空店舗" });
  await tick();
  assert.deepEqual(pushes.map(([token]) => token), ["one", "one"]);
});

test("only a later call gives a skipped or completed number a fresh id for device approval", async t => {
  const { incoming, calls, tick, clients, pushes, approve } = await fixture(t);
  const phone = "09000000001";
  await calls();
  incoming(phone, 3);
  await tick();
  const [skipped] = await calls();
  incoming("+81 90 0000 0001", -14); // older call synced late
  incoming(phone, -12); // duplicate of the first call
  await tick();
  assert.deepEqual(await calls(), [skipped]);
  assert.equal(pushes.length, 1);

  incoming("+81 90 0000 0001");
  await tick();
  const [next] = await calls();
  assert.notEqual(next.id, skipped.id);
  assert.equal((await approve(skipped.id)).status, 404);
  await approve(next.id);
  await t.waitFor(() => assert.equal(pushes.length, 3));
  await tick();
  assert.deepEqual(await calls(), [{ id: next.id, phone, state: "done", name: "架空店舗" }]);

  incoming(phone);
  await tick();
  const [repeat] = await calls();
  assert.notEqual(repeat.id, next.id);
  assert.deepEqual(await calls(), [{ id: repeat.id, phone, state: "new" }]);
  assert.equal(pushes.length, 4);
  assert.equal(clients.length, 1);
  await approve(repeat.id);
  await t.waitFor(() => assert.equal(pushes.length, 5));
  assert.equal(clients.length, 2);
});

test("repeat calls share a pending lookup and only a subsequent call can retry a failure", async t => {
  const { incoming, calls, tick, clients, pushes, approve, restart } = await fixture(t, { hold: true });
  const phone = "09000000001";
  await calls();
  incoming(phone);
  await tick();
  const [{ id }] = await calls();
  await approve(id);
  incoming(phone);
  await tick();
  assert.deepEqual(await calls(), [{ id, phone, state: "pending" }]);
  assert.equal(pushes.length, 1);
  await t.waitFor(() => assert.ok(clients[0]?.calls.some(c => c.method === "turn/start")));
  clients[0].close();
  await t.waitFor(() => assert.equal(pushes.length, 2));
  await tick();
  // The result covers the repeat too, so the phone must remember the latest ID after restart.
  const [failed] = await calls();
  assert.notEqual(failed.id, id);
  assert.deepEqual(failed, { id: failed.id, phone, state: "failed" });
  assert.equal((await approve(id)).status, 200);
  assert.equal((await approve(failed.id)).status, 200);
  assert.equal((await approve(undefined)).status, 404);
  restart();
  assert.equal((await calls())[0].id, failed.id);
  incoming(phone);
  await tick();
  const [retry] = await calls();
  assert.notEqual(retry.id, failed.id);
  assert.equal(retry.state, "new");
  assert.equal(clients.length, 1);
});

test("restart catches late sync and calls before reconnect only for the same opted-in device", async t => {
  const { incoming, calls, tick, clients, pushes, approve, restart, checkpointFile } = await fixture(t);
  incoming("09000000001", 2); // already stored with a future timestamp
  await calls();
  incoming("09000000002");
  await tick();
  const [original] = await calls();
  await approve(original.id);
  await t.waitFor(() => assert.equal(pushes.length, 2));
  assert.equal((await calls())[0].state, "done");
  restart();
  incoming("09000000003");
  await tick();
  assert.equal(pushes.length, 2);
  assert.deepEqual(await calls("two"), []);
  const resumed = await calls();
  assert.deepEqual(resumed.map(c => c.phone), ["09000000002", "09000000003"]);
  assert.equal(resumed[0].id, original.id); // iOS drops handled IDs absent from the first reply
  incoming("09000000004", -31); // before consent
  incoming("09000000005", -25); // arrived after reconnect, called before restart
  await tick();
  assert.deepEqual((await calls()).map(c => c.phone), ["09000000002", "09000000005", "09000000003"]);
  assert.deepEqual(await calls("two"), []);
  assert.equal(clients.length, 1);
  const saved = await readFile(checkpointFile, "utf8");
  assert.doesNotMatch(saved, /09000000|架空店舗|"one"|"two"/);
  incoming(original.phone);
  await tick();
  assert.notEqual((await calls()).find(c => c.phone === original.phone).id, original.id);
});

test("off before reconnect, an expired checkpoint and malformed data never backfill calls", async t => {
  const { incoming, calls, post, tick, restart, checkpointFile } = await fixture(t);
  await calls();
  restart();
  await post(off);
  incoming("09000000001");
  await tick();
  restart();
  assert.deepEqual(await calls(), []);
  restart();
  await tick(86_400_000);
  incoming("09000000002");
  await tick();
  assert.deepEqual(await calls(), []);
  restart();
  await writeFile(checkpointFile, "{");
  incoming("09000000003");
  await tick();
  restart();
  assert.deepEqual(await calls(), []);
  await tick();
  assert.deepEqual(await calls(), []);
});

test("starting with Mac integration disabled discards every opt-in even without device polls", async t => {
  const { incoming, calls, tick, restart } = await fixture(t);
  await calls("one");
  await calls("two");
  restart(false);
  incoming("09000000001");
  await tick();
  restart();
  assert.deepEqual(await calls("one"), []);
  assert.deepEqual(await calls("two"), []);
  incoming("09000000002", -10); // synced late but called while disabled
  await tick();
  assert.deepEqual(await calls("one"), []);
  assert.deepEqual(await calls("two"), []);
});

test("an inaccessible checkpoint cannot prevent startup with Mac integration disabled", async t => {
  const { restart, checkpointFile } = await fixture(t);
  await mkdir(checkpointFile);
  const warn = t.mock.method(console, "warn", () => {});
  assert.doesNotThrow(() => restart(false));
  assert.equal(warn.mock.callCount(), 1);
});

test("a failed off write stops polling and remains retryable before re-enabling", async t => {
  const { incoming, calls, post, tick, restart, checkpointFile, pushes } = await fixture(t);
  await calls();
  await rm(checkpointFile);
  await mkdir(checkpointFile); // prevent atomic replacement
  assert.deepEqual(await post(off), { status: 503, payload: { error: "call_history_unavailable" } });
  incoming("09000000001");
  await tick();
  assert.equal(pushes.length, 0);
  await rm(checkpointFile, { recursive: true });
  assert.equal((await post(off)).status, 200);
  assert.deepEqual(JSON.parse(await readFile(checkpointFile, "utf8")), {});
  restart();
  assert.deepEqual(await calls(), []);
});

test("disable aborts active work, drops queued jobs and restarts with a fresh watermark", async t => {
  const { incoming, calls, tick, clients, pushes, approve, post } = await fixture(t, { hold: true });
  await calls();
  incoming("09000000001");
  incoming("09000000002");
  await tick();
  for (const { id } of await calls()) await approve(id);
  await t.waitFor(() => assert.ok(clients[0]?.calls.some(c => c.method === "turn/start")));
  assert.equal(clients.length, 1);
  await post(off);
  await tick();
  assert.ok(clients[0].closeCount > 0);
  assert.equal(clients.length, 1);
  assert.equal(pushes.length, 1);
  assert.deepEqual(await calls(), []);
  await tick();
  assert.deepEqual(await calls(), []);
});

test("inactive or expired sessions cannot retain or fetch prior incoming calls", async t => {
  const { incoming, calls, tick, sessions, pushes } = await fixture(t);
  await calls();
  sessions.delete("one");
  incoming("09000000123");
  await tick();
  sessions.add("one");
  assert.deepEqual(await calls(), []);
  await tick(86_400_000);
  incoming("09000000234");
  await tick();
  assert.deepEqual(await calls(), []);
  assert.equal(pushes.length, 0);
});

test("bounded list and hourly approval budget cap automatic searches", async t => {
  const { incoming, calls, tick, approve } = await fixture(t, { hold: true });
  await calls();
  for (let n = 0; n < 40; n++) incoming(String(9000000000 + n).padStart(11, "0"));
  await tick();
  const list = await calls();
  assert.equal(list.length, 32);
  for (const { id } of list) await approve(id);
  const approved = await calls();
  assert.equal(approved.filter(c => c.state === "pending").length, 12);
  assert.equal(approved.filter(c => c.state === "failed").length, 20);
});
