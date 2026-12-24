import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createAlarmHttpHandler } from "../src/alarm-http.mjs";
import { createAlarmService, AlarmConflict, AlarmError } from "../src/alarm-service.mjs";
import { createRunnerLoginHttp } from "../src/runner-login-http.mjs";
import { requestControl } from "../../skills/bitty-session-orchestrator/scripts/runner-control.mjs";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "alarm-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storePath = path.join(root, "alarms.json");
  const changes = [];
  const options = { storePath, broadcast: revision => changes.push(revision) };
  const service = createAlarmService(options);
  const list = () => service("list");
  const change = async (action, input) => service("change", { baseRevision: (await list()).revision, action, ...input });
  const sync = async (states, commandResult) => service("sync", { baseRevision: (await list()).revision, states, commandResult });
  return { options, root, changes, service, list, change, sync };
}

test("authenticated Skill CLI and phone share settings, reject stale writes and hide credentials", async t => {
  const { root, options, changes } = await fixture(t);
  const socket = path.join(root, "runner.sock");
  const token = "owner-token";
  const login = createRunnerLoginHttp({ service: {
    authenticate(value) {
      if (value !== token) throw Object.assign(new Error("unauthorized"), { status: 401 });
      return { local: true, ownerSubjectId: "owner" };
    },
  } });
  const readJsonBody = async req => {
    let data = "";
    for await (const chunk of req) data += chunk;
    return JSON.parse(data);
  };
  const handler = createAlarmHttpHandler({ ...options, readJsonBody });
  const server = http.createServer(login.wrap((req, res) => handler(req, res, req.url), { local: true }));
  await new Promise(resolve => server.listen(socket, resolve));
  t.after(() => server.close());
  const tokenFile = path.join(root, "token");
  await fs.writeFile(tokenFile, token, { mode: 0o600 });
  const cli = (...args) => promisify(execFile)(process.execPath, [
    path.resolve(import.meta.dirname, "../../skills/bitty-alarms/scripts/bitty-alarms.mjs"), ...args,
  ], { env: { ...process.env, BITTY_REPO_ROOT: root, RUNNER_CONTROL_SOCKET: socket, BITTY_RUNNER_TOKEN_FILE: tokenFile } });
  assert.equal((await requestControl(socket, "/alarms")).status, 401);
  assert.equal((await requestControl(socket, "/alarms/sync", { method: "POST" })).status, 401);
  const { revision } = JSON.parse((await cli("list")).stdout);
  const input = JSON.stringify({ baseRevision: revision, action: "create", time: "06:30", weekdays: [6, 0, 6] });
  const first = await cli("change", input);
  assert.ok(!first.stdout.includes(token));
  const saved = JSON.parse(first.stdout);
  assert.equal(saved.applied, false);
  assert.ok(!saved.alarms);
  assert.deepEqual(JSON.parse((await cli("list")).stdout).alarms[0].weekdays, [0, 6]);
  await assert.rejects(cli("change", input), error => /revision_conflict/.test(error.stderr) && !error.stderr.includes(token));
  const headers = { authorization: "Bearer " + token };
  const confirmed = await requestControl(socket, "/alarms/sync", { method: "POST", headers,
    body: JSON.stringify({ baseRevision: saved.revision, states: { [saved.id]: "scheduled" } }) });
  assert.equal((await confirmed.json()).applied, true);
  assert.equal(JSON.parse((await cli("list")).stdout).applied, true);
  assert.deepEqual(changes, [saved.revision]);
  assert.equal((await requestControl(socket, "/alarms", { headers, method: "DELETE" })).status, 405);
  assert.equal((await requestControl(socket, "/alarms", { headers, method: "POST", body: "{" })).status, 400);
  await fs.chmod(tokenFile, 0o644);
  await assert.rejects(cli("list"), error => !error.stderr.includes(token));
});

test("school/holiday switch preserves preferences, shared alarms and reloads after restart", async t => {
  const { change, list, options } = await fixture(t);
  const school = (await change("create_group", { label: "登校" })).groups[0].id;
  const holiday = (await change("create_group", { label: "冬休み", enabled: false })).groups[1].id;
  await change("create", { time: "06:15", groupId: school, weekdays: [1, 2, 3, 4, 5], snoozeMinutes: null });
  await change("create", { time: "07:40", groupId: holiday });
  await change("create", { time: "06:30", groupId: holiday, enabled: false });
  await change("create", { time: "08:30" });
  const { alarms, armedAt } = await list();
  const shared = alarms[3].id;
  const switched = await change("switch_group", { fromGroupId: school, id: holiday });
  assert.deepEqual(switched.groups.map(item => item.enabled), [false, true]);
  assert.deepEqual(switched.alarms, alarms);
  assert.deepEqual(Object.keys(switched.armedAt), [alarms[1].id, shared]);
  assert.equal(switched.armedAt[shared], armedAt[shared]);
  await change("update_group", { id: holiday, enabled: false, label: "休み" });
  const removed = await change("delete_group", { id: holiday });
  assert.equal(removed.alarms[1].enabled, false);
  assert.equal(removed.alarms[1].groupId, null);
  const updated = await change("update", { id: shared, time: "08:40", snoozeMinutes: 15, sound: "voice-completed" });
  assert.equal(updated.alarms[3].snoozeMinutes, 15);
  assert.equal(updated.alarms[3].sound, "voice-completed");
  await change("delete", { id: shared });
  const restarted = await createAlarmService(options)("list");
  assert.deepEqual(restarted, JSON.parse(JSON.stringify(await list())));
  assert.equal(restarted.alarms.length, 3);
  assert.equal((await fs.stat(options.storePath)).mode & 0o777, 0o600);
});

test("sync disables dismissed one-shots, validates states and rejects stale stop/snooze acknowledgements", async t => {
  const { change, service, list, sync } = await fixture(t);
  const first = await change("create", { time: "07:30" });
  const id = first.alarms[0].id;
  await assert.rejects(sync({ foreign: "alerting" }), AlarmError);
  await assert.rejects(sync({ [id]: "invalid" }), AlarmError);
  await sync({ [id]: "alerting" });
  const pending = await change("snooze", { id });
  assert.equal(pending.command.action, "snooze");
  assert.equal(pending.applied, false);
  await assert.rejects(change("update", { id, time: "07:45" }), AlarmConflict);
  const missed = await sync({ [id]: "scheduled" }, "missed");
  assert.equal(missed.command.action, "snooze");
  assert.equal(missed.states[id], "alerting");
  await assert.rejects(service("sync", { baseRevision: first.revision, states: {} }), AlarmConflict);
  await assert.rejects(sync({ [id]: "countdown" }), AlarmError);
  assert.equal((await list()).command.action, "snooze");
  const acknowledged = await sync({ [id]: "countdown" }, "executed");
  assert.equal(acknowledged.commandResult, "executed");
  assert.equal(acknowledged.command, undefined);
  const stop = await change("stop", { id });
  assert.equal(stop.command.action, "stop");
  const done = await sync({}, "executed");
  assert.equal(done.alarms[0].enabled, false);
  assert.deepEqual(done.armedAt, {});
  await change("update", { id, weekdays: [1], enabled: true });
  await assert.rejects(sync({}), AlarmError);
});

test("concurrent mutations cannot replace each other and malformed operations preserve stored settings", async t => {
  const { list, change, service, options } = await fixture(t);
  const { revision } = await list();
  const result = await Promise.allSettled(["07:00", "07:30"].map(time =>
    service("change", { action: "create", time, baseRevision: revision })));
  assert.deepEqual(result.map(item => item.status), ["fulfilled", "rejected"]);
  assert.ok(result[1].reason instanceof AlarmConflict);
  const snapshot = await change("create_group", { label: "登校" });
  const id = snapshot.alarms[0].id;
  for (const input of [
    { action: "create", time: "25:00" }, { action: "create", time: "06:05", weekdays: [7] },
    { action: "create_group", label: "登校" }, { action: "update_group", id: snapshot.groups[0].id, time: "01:20" },
    { action: "update", id, groupId: "unknown" }, { action: "update", id, snoozeMinutes: 16 },
    { action: "update", id, sound: "invalid" }, { action: "snooze", id },
    { action: "stop", id }, { action: "delete", id: "missing" }, { action: "create", id, time: "06:00" },
  ]) await assert.rejects(service("change", { baseRevision: snapshot.revision, ...input }), AlarmError);
  assert.deepEqual(await list(), snapshot);
  await fs.writeFile(options.storePath, "corrupt");
  await assert.rejects(createAlarmService(options)("list"));
  assert.equal(await fs.readFile(options.storePath, "utf8"), "corrupt");
});
