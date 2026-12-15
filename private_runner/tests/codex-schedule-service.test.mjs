import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createAgentService } from "../src/agent/agent-service.mjs";
import { createScheduledCodexTurnStarter } from "../src/codex-scheduled-turn.mjs";
import { operationStore, sessionStore } from "./agent-service-fixtures.mjs";

import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
import { createCodexScheduleHttpHandler } from "../src/codex-schedule-http.mjs";
import {
  CODEX_SCHEDULE_DEFINITIONS_MAX_BYTES,
  CODEX_SCHEDULE_RUNTIME_MAX_BYTES,
  CodexScheduleIdempotencyConflictError,
  CodexScheduleNotFoundError,
  CodexScheduleRevisionConflictError,
  CodexScheduleStoreUnavailableError,
  codexScheduleDefinitionHash,
  createCodexScheduleService,
} from "../src/codex-schedule-service.mjs";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

function clock(initial = "2026-08-13T00:00:00.000Z") {
  let current = new Date(initial);
  return {
    now: () => new Date(current),
    set: (value) => { current = new Date(value); },
  };
}

function definition(overrides = {}) {
  return {
    id: ID_A,
    name: "Daily check",
    enabled: true,
    startLocal: "2026-08-14T09:00:00",
    timeZone: "Asia/Tokyo",
    rrule: "FREQ=DAILY",
    cwd: process.cwd(),
    modelRef: "openai-codex/gpt-5.6",
    reasoningEffort: "high",
    prompt: "Check the project",
    ...overrides,
  };
}

function parseCodexOptions(modelRef, reasoningEffort) {
  const normalized = String(modelRef).includes("/")
    ? String(modelRef)
    : `openai-codex/${modelRef}`;
  return {
    modelInfo: { modelRef: normalized, model: normalized.split("/")[1] },
    reasoningEffort,
  };
}

async function makeHarness(options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "codex-schedule-test-"));
  const definitionsPath = path.join(directory, "codex_schedules.json");
  const runtimePath = path.join(directory, "codex_schedule_runtime.json");
  const currentClock = options.clock || clock();
  if (options.initialSchedules) {
    const schedules = options.initialSchedules.map((item) => {
      const { cwd, modelRef, reasoningEffort, prompt, ...rest } = item;
      return { ...rest, action: item.action || { kind: "llm", cwd, modelRef, reasoningEffort, prompt, threadId: null } };
    });
    await fs.writeFile(definitionsPath, JSON.stringify({ version: 2, revision: 0, schedules, updatedAt: currentClock.now().toISOString() }));
  }
  if (options.initialRuntime) await fs.writeFile(runtimePath, JSON.stringify(options.initialRuntime));
  const timers = [];
  const service = createCodexScheduleService({
    definitionsPath,
    runtimePath,
    parseCodexOptions: options.parseCodexOptions || parseCodexOptions,
    validateCwd: options.validateCwd || (async (cwd) => {
      if (!(await fs.stat(cwd)).isDirectory()) throw new Error("not a directory");
    }),
    validateSessionCwd: options.validateSessionCwd,
    validateShellScript: options.validateShellScript || (async () => {}),
    startScheduledCodexTurn: options.startScheduledCodexTurn || (async () => ({
      threadId: "thread-1",
      turnId: "turn-1",
    })),
    startShellScript: options.startShellScript || (async () => ({ jobId: "script-job-1" })),
    voiceContextService: options.voiceContextService,
    onVoiceApproval: options.onVoiceApproval,
    validateLlmOptions: options.validateLlmOptions,
    onExecutionFailed: options.onExecutionFailed,
    now: currentClock.now,
    scheduleTimer: options.scheduleTimer || ((callback, delay) => {
      const timer = { callback, delay, cleared: false, unref() {} };
      timers.push(timer);
      return timer;
    }),
    clearTimer: options.clearTimer || ((timer) => { timer.cleared = true; }),
    fileSystem: options.fileSystem,
  });
  if (options.initialSchedules) await service.snapshot();
  return { directory, definitionsPath, runtimePath, currentClock, timers, service };
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

async function waitFor(predicate) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition was not reached");
}

test("missing stores initialize empty while corrupt or orphaned stores fail closed", async (t) => {
  const empty = await makeHarness();
  t.after(() => fs.rm(empty.directory, { recursive: true, force: true }));
  assert.deepEqual(await empty.service.snapshot(), { revision: 0, schedules: [] });
  assert.equal((await readJson(empty.definitionsPath)).revision, 0);
  assert.equal((await readJson(empty.runtimePath)).definitionsRevision, 0);

  for (const kind of ["definitions", "runtime", "orphaned-runtime"]) {
    const harness = await makeHarness();
    t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
    if (kind === "definitions") {
      await fs.writeFile(harness.definitionsPath, "{broken", "utf8");
    } else if (kind === "runtime") {
      await fs.writeFile(harness.definitionsPath, JSON.stringify({
        version: 1, revision: 0, schedules: [], updatedAt: harness.currentClock.now().toISOString(),
      }));
      await fs.writeFile(harness.runtimePath, "{broken", "utf8");
    } else {
      await fs.writeFile(harness.runtimePath, JSON.stringify({
        version: 1, definitionsRevision: 0, runtimes: {}, updatedAt: harness.currentClock.now().toISOString(),
      }));
    }
    await assert.rejects(harness.service.snapshot(), CodexScheduleStoreUnavailableError);
    await assert.rejects(harness.service.replaceSchedules({ baseRevision: 0, schedules: [] }),
      CodexScheduleStoreUnavailableError);
  }
});

test("replacement is atomic, serialized, and preserves action-only next occurrence", async (t) => {
  const renameTargets = [];
  const fileSystem = {
    ...fs,
    rename: async (source, target) => {
      renameTargets.push(target);
      await fs.rename(source, target);
    },
  };
  const harness = await makeHarness({ fileSystem });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.snapshot();
  renameTargets.length = 0;

  const created = await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
  assert.equal(created.revision, 1);
  assert.equal(created.schedules[0].action.threadId, null);
  assert.equal(created.schedules[0].nextOccurrenceAt, "2026-08-14T00:00:00.000Z");
  assert.deepEqual(renameTargets, [harness.definitionsPath, harness.runtimePath]);

  const actionEdit = definition({ name: "Renamed", prompt: "A new action" });
  const edited = await harness.service.replaceSchedules({ baseRevision: 1, schedules: [actionEdit] });
  assert.equal(edited.schedules[0].nextOccurrenceAt, created.schedules[0].nextOccurrenceAt);
  assert.equal(edited.schedules[0].lastDispatch, null);

  const staleSave = harness.service.replaceSchedules({ baseRevision: 2, schedules: [] });
  const competingSave = harness.service.replaceSchedules({ baseRevision: 2, schedules: [actionEdit] });
  assert.equal((await staleSave).revision, 3);
  await assert.rejects(competingSave, (error) =>
    error instanceof CodexScheduleRevisionConflictError && error.revision === 3);
  assert.deepEqual(await harness.service.snapshot(), { revision: 3, schedules: [] });
  assert.equal(harness.service.timerArmed, false);
});

test("item create, patch, and delete share revision and preserve idempotent retries", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const input = { ...definition(), id: undefined };
  delete input.id;

  const created = await harness.service.createSchedule({ baseRevision: 0, schedule: input }, ID_A);
  assert.equal(created.created, true);
  assert.equal(created.revision, 1);
  assert.equal(created.schedule.id, ID_A);
  await harness.service.snapshot();
  const timerCountAfterCreate = harness.timers.length;

  const retried = await harness.service.createSchedule({ baseRevision: 0, schedule: input }, ID_A);
  assert.equal(retried.created, false);
  assert.equal(retried.revision, 1);
  await harness.service.snapshot();
  assert.equal(harness.timers.length, timerCountAfterCreate);
  await assert.rejects(
    harness.service.createSchedule({
      baseRevision: 1,
      schedule: { ...input, name: "Different" },
    }, ID_A),
    CodexScheduleIdempotencyConflictError,
  );

  const updated = await harness.service.patchSchedule(ID_A, {
    baseRevision: 1,
    patch: { prompt: "Updated action", threadId: "thread-existing" },
  });
  assert.equal(updated.updated, true);
  assert.equal(updated.revision, 2);
  assert.equal(updated.schedule.action.threadId, "thread-existing");
  assert.equal(updated.schedule.nextOccurrenceAt, created.schedule.nextOccurrenceAt);
  await harness.service.snapshot();
  const timerCountAfterPatch = harness.timers.length;

  const noOp = await harness.service.patchSchedule(ID_A, {
    baseRevision: 0,
    patch: { prompt: "Updated action" },
  });
  assert.equal(noOp.updated, false);
  assert.equal(noOp.revision, 2);
  await harness.service.snapshot();
  assert.equal(harness.timers.length, timerCountAfterPatch);
  await assert.rejects(
    harness.service.patchSchedule(ID_A, { baseRevision: 0, patch: { enabled: false } }),
    CodexScheduleRevisionConflictError,
  );

  const deleted = await harness.service.deleteSchedule(ID_A, { baseRevision: 2 });
  assert.deepEqual(deleted, { deleted: true, id: ID_A, revision: 3 });
  assert.deepEqual(await harness.service.snapshot(), { revision: 3, schedules: [] });
  await assert.rejects(
    harness.service.deleteSchedule(ID_A, { baseRevision: 3 }),
    CodexScheduleNotFoundError,
  );
  await assert.rejects(
    harness.service.createSchedule({ baseRevision: 0, schedule: input }, ID_A),
    CodexScheduleRevisionConflictError,
  );
});

test("item mutations are strict and competing revisions serialize", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const withoutId = ({ id: _id, ...schedule }) => schedule;
  await assert.rejects(
    harness.service.createSchedule({
      baseRevision: 0,
      schedule: { ...withoutId(definition()), unknown: true },
    }, ID_A),
    /not supported/,
  );
  await harness.service.createSchedule({ baseRevision: 0, schedule: withoutId(definition()) }, ID_A);
  await assert.rejects(
    harness.service.patchSchedule(ID_A, { baseRevision: 1, patch: {} }),
    /must not be empty/,
  );
  await assert.rejects(
    harness.service.patchSchedule(ID_A, { baseRevision: 1, patch: { id: ID_B } }),
    /not supported/,
  );
  await assert.rejects(
    harness.service.patchSchedule(ID_A, { baseRevision: 1, patch: { threadId: "invalid thread" } }),
    /threadId is invalid/,
  );

  const patch = harness.service.patchSchedule(ID_A, {
    baseRevision: 1,
    patch: { name: "Winner" },
  });
  const create = harness.service.createSchedule({
    baseRevision: 1,
    schedule: withoutId(definition({ name: "Second" })),
  }, ID_B);
  assert.equal((await patch).revision, 2);
  await assert.rejects(create, CodexScheduleRevisionConflictError);
});

test("oversized normalized candidates stay validation failures without latching the store", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.snapshot();
  const schedules = Array.from({ length: 100 }, (_, index) => definition({
    id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    name: `schedule ${index}`,
    prompt: "\u0000".repeat(24_000),
  }));
  await assert.rejects(
    harness.service.replaceSchedules({ baseRevision: 0, schedules }),
    (error) => !(error instanceof CodexScheduleStoreUnavailableError) && /size limit/.test(error.message),
  );
  assert.deepEqual(await harness.service.snapshot(), { revision: 0, schedules: [] });
  const saved = await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
  assert.equal(saved.revision, 1);
});

test("oversized POST and PATCH candidates leave files and service healthy", async (t) => {
  const largeSchedules = Array.from({ length: 99 }, (_, index) => definition({
    id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    name: `schedule ${index}`,
    prompt: "\u0000".repeat(14_000),
  }));

  const post = await makeHarness();
  t.after(() => fs.rm(post.directory, { recursive: true, force: true }));
  await post.service.replaceSchedules({ baseRevision: 0, schedules: largeSchedules });
  const postDefinitions = await fs.readFile(post.definitionsPath, "utf8");
  const postRuntime = await fs.readFile(post.runtimePath, "utf8");
  const largeCreate = { ...definition({ prompt: "\u0000".repeat(14_000) }) };
  delete largeCreate.id;
  await assert.rejects(
    post.service.createSchedule({ baseRevision: 1, schedule: largeCreate }, ID_A),
    (error) => !(error instanceof CodexScheduleStoreUnavailableError) && /size limit/.test(error.message),
  );
  assert.equal(await fs.readFile(post.definitionsPath, "utf8"), postDefinitions);
  assert.equal(await fs.readFile(post.runtimePath, "utf8"), postRuntime);
  assert.equal((await post.service.snapshot()).revision, 1);
  assert.equal((await post.service.patchSchedule(largeSchedules[0].id, {
    baseRevision: 1,
    patch: { name: "small edit" },
  })).revision, 2);

  const patch = await makeHarness();
  t.after(() => fs.rm(patch.directory, { recursive: true, force: true }));
  await patch.service.replaceSchedules({ baseRevision: 0, schedules: largeSchedules });
  await assert.rejects(
    patch.service.patchSchedule(largeSchedules[0].id, {
      baseRevision: 1,
      patch: { prompt: "\u0000".repeat(24_000) },
    }),
    (error) => !(error instanceof CodexScheduleStoreUnavailableError) && /size limit/.test(error.message),
  );
  assert.equal((await patch.service.snapshot()).revision, 1);
  const smallCreate = { ...definition({ name: "small create" }) };
  delete smallCreate.id;
  assert.equal((await patch.service.createSchedule({
    baseRevision: 1,
    schedule: smallCreate,
  }, ID_A)).revision, 2);
});

test("actual definition-store I/O failure still latches service unavailable", async (t) => {
  let failRename = false;
  const fileSystem = {
    ...fs,
    rename: async (source, target) => {
      if (failRename && target.endsWith("codex_schedules.json")) {
        const error = new Error("simulated rename failure");
        error.code = "EIO";
        throw error;
      }
      await fs.rename(source, target);
    },
  };
  const harness = await makeHarness({ fileSystem });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.snapshot();
  failRename = true;
  await assert.rejects(
    harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] }),
    CodexScheduleStoreUnavailableError,
  );
  await assert.rejects(harness.service.snapshot(), CodexScheduleStoreUnavailableError);
});

test("real HTTP handler maps oversized PUT, POST, and PATCH to 400 without poisoning GET", async (t) => {
  async function request(service, { method, pathname = "/codex-schedules", body, headers = {} }) {
    const responses = [];
    const handler = createCodexScheduleHttpHandler({
      service,
      readJsonBody: async (req) => req.body,
      json: (_res, status, payload) => responses.push({ status, payload }),
    });
    await handler({ method, body, headers, [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" } }, {}, pathname);
    return responses[0];
  }

  const largeSchedules = Array.from({ length: 99 }, (_, index) => definition({
    id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    name: `schedule ${index}`,
    prompt: "\u0000".repeat(14_000),
  }));
  const cases = [];

  const put = await makeHarness();
  t.after(() => fs.rm(put.directory, { recursive: true, force: true }));
  cases.push({
    harness: put,
    request: {
      method: "PUT",
      body: {
        baseRevision: 0,
        schedules: Array.from({ length: 100 }, (_, index) => definition({
          id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
          name: `schedule ${index}`,
          prompt: "\u0000".repeat(24_000),
        })),
      },
    },
    revision: 0,
  });

  const post = await makeHarness();
  t.after(() => fs.rm(post.directory, { recursive: true, force: true }));
  await post.service.replaceSchedules({ baseRevision: 0, schedules: largeSchedules });
  const largeCreate = { ...definition({ prompt: "\u0000".repeat(14_000) }) };
  delete largeCreate.id;
  cases.push({
    harness: post,
    request: {
      method: "POST",
      headers: { "idempotency-key": ID_A },
      body: { baseRevision: 1, schedule: largeCreate },
    },
    revision: 1,
  });

  const patch = await makeHarness();
  t.after(() => fs.rm(patch.directory, { recursive: true, force: true }));
  await patch.service.replaceSchedules({ baseRevision: 0, schedules: largeSchedules });
  cases.push({
    harness: patch,
    request: {
      method: "PATCH",
      pathname: `/codex-schedules/${largeSchedules[0].id}`,
      body: { baseRevision: 1, patch: { prompt: "\u0000".repeat(24_000) } },
    },
    revision: 1,
  });

  for (const item of cases) {
    const mutation = await request(item.harness.service, item.request);
    assert.equal(mutation.status, 400);
    assert.equal(mutation.payload.error, "invalid_codex_schedules");
    const get = await request(item.harness.service, { method: "GET" });
    assert.equal(get.status, 200);
    assert.equal(get.payload.revision, item.revision);
  }
});

test("trigger edits, disable, and re-enable always calculate strictly from save time", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
  harness.currentClock.set("2026-08-14T00:30:00.000Z");

  let snapshot = await harness.service.replaceSchedules({
    baseRevision: 1,
    schedules: [definition({ startLocal: "2026-08-14T10:00:00" })],
  });
  assert.equal(snapshot.schedules[0].nextOccurrenceAt, "2026-08-14T01:00:00.000Z");
  snapshot = await harness.service.replaceSchedules({
    baseRevision: 2,
    schedules: [definition({ enabled: false, startLocal: "2026-08-14T10:00:00" })],
  });
  assert.equal(snapshot.schedules[0].nextOccurrenceAt, null);
  harness.currentClock.set("2026-08-14T01:30:00.000Z");
  snapshot = await harness.service.replaceSchedules({
    baseRevision: 3,
    schedules: [definition({ startLocal: "2026-08-14T10:00:00" })],
  });
  assert.equal(snapshot.schedules[0].nextOccurrenceAt, "2026-08-15T01:00:00.000Z");
});

test("revision mismatch recovery rebuilds future runtime and keeps only matching dispatch", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const schedule = definition();
  const definitionHash = codexScheduleDefinitionHash(schedule);
  await fs.writeFile(harness.definitionsPath, `${JSON.stringify({
    version: 1,
    revision: 2,
    schedules: [schedule],
    updatedAt: "2026-08-12T00:00:00.000Z",
  })}\n`);
  await fs.writeFile(harness.runtimePath, `${JSON.stringify({
    version: 1,
    definitionsRevision: 1,
    runtimes: {
      [ID_A]: {
        definitionHash,
        nextOccurrenceAt: "2026-08-13T00:00:00.000Z",
        lastDispatch: {
          occurrenceAt: "2026-08-12T00:00:00.000Z",
          claimedAt: "2026-08-12T00:00:00.000Z",
          definitionHash,
          status: "fired",
          threadId: "thread-old",
          turnId: "turn-old",
          errorCode: "",
          errorMessage: "",
          updatedAt: "2026-08-12T00:00:00.000Z",
        },
      },
      "22222222-2222-4222-8222-222222222222": {
        definitionHash: "a".repeat(64), nextOccurrenceAt: null, lastDispatch: null,
      },
    },
    updatedAt: "2026-08-12T00:00:00.000Z",
  })}\n`);

  const snapshot = await harness.service.snapshot();
  assert.equal(snapshot.revision, 2);
  assert.equal(snapshot.schedules[0].action.threadId, null);
  assert.equal(snapshot.schedules[0].nextOccurrenceAt, "2026-08-14T00:00:00.000Z");
  assert.deepEqual(snapshot.schedules[0].lastDispatch.result, {
    kind: "llm", threadId: "thread-old", turnId: "turn-old",
  });
  const runtime = await readJson(harness.runtimePath);
  const definitions = await readJson(harness.definitionsPath);
  assert.equal(definitions.version, 2);
  assert.equal(definitions.schedules[0].action.kind, "llm");
  assert.equal(runtime.version, 2);
  assert.deepEqual(Object.keys(runtime.runtimes), [ID_A]);
  assert.equal(runtime.definitionsRevision, 2);
});

test("version 1 migration preserves a failed dispatch with only a thread ID", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const schedule = definition();
  const definitionHash = codexScheduleDefinitionHash(schedule);
  await fs.writeFile(harness.definitionsPath, `${JSON.stringify({
    version: 1,
    revision: 1,
    schedules: [schedule],
    updatedAt: "2026-08-12T00:00:00.000Z",
  })}\n`);
  await fs.writeFile(harness.runtimePath, `${JSON.stringify({
    version: 1,
    definitionsRevision: 1,
    runtimes: {
      [ID_A]: {
        definitionHash,
        nextOccurrenceAt: "2026-08-14T00:00:00.000Z",
        lastDispatch: {
          occurrenceAt: "2026-08-12T00:00:00.000Z",
          claimedAt: "2026-08-12T00:00:00.000Z",
          definitionHash,
          status: "failed",
          threadId: "thread-partial",
          turnId: null,
          errorCode: "upstream_failed",
          errorMessage: "turn start failed",
          updatedAt: "2026-08-12T00:00:00.000Z",
        },
      },
    },
    updatedAt: "2026-08-12T00:00:00.000Z",
  })}\n`);

  const dispatch = (await harness.service.snapshot()).schedules[0].lastDispatch;
  assert.deepEqual(dispatch.result, {
    kind: "llm", threadId: "thread-partial", turnId: null,
  });
  const storedRuntime = await readJson(harness.runtimePath);
  assert.equal(storedRuntime.version, 2);
  assert.deepEqual(storedRuntime.runtimes[ID_A].lastDispatch.result, dispatch.result);
});

test("a missing runtime rebuilds strictly future and does not catch up old one-time work", async (t) => {
  const harness = await makeHarness({ clock: clock("2026-08-15T00:00:00.000Z") });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await fs.writeFile(harness.definitionsPath, `${JSON.stringify({
    version: 1,
    revision: 4,
    schedules: [definition({ rrule: null })],
    updatedAt: "2026-08-14T00:00:00.000Z",
  })}\n`);
  const snapshot = await harness.service.snapshot();
  assert.equal(snapshot.revision, 4);
  assert.equal(snapshot.schedules[0].nextOccurrenceAt, null);
  assert.equal(snapshot.schedules[0].lastDispatch, null);
  assert.equal((await readJson(harness.runtimePath)).definitionsRevision, 4);
});

test("matching revisions with a stale definition hash fail closed", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
  const runtime = await readJson(harness.runtimePath);
  runtime.runtimes[ID_A].definitionHash = "a".repeat(64);
  await fs.writeFile(harness.runtimePath, `${JSON.stringify(runtime)}\n`);
  const restarted = createCodexScheduleService({
    definitionsPath: harness.definitionsPath,
    runtimePath: harness.runtimePath,
    parseCodexOptions,
    validateCwd: async () => {},
    startScheduledCodexTurn: async () => ({ threadId: "thread", turnId: "turn" }),
    now: harness.currentClock.now,
  });
  await assert.rejects(restarted.snapshot(), CodexScheduleStoreUnavailableError);
  const responses = [];
  const handler = createCodexScheduleHttpHandler({
    service: restarted,
    readJsonBody: async () => ({}),
    json: (_res, status, payload) => responses.push({ status, payload }),
  });
  await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" } }, {}, "/codex-schedules");
  assert.equal(responses[0].status, 503);
  assert.equal(responses[0].payload.error, "codex_schedule_store_unavailable");
});

test("startup catches up one-time once and recurring schedules at only the latest occurrence", async (t) => {
  const starts = [];
  const oneTime = await makeHarness({
    startScheduledCodexTurn: async (request) => {
      starts.push(request);
      const runtime = await readJson(oneTime.runtimePath);
      assert.equal(runtime.runtimes[ID_A].lastDispatch.status, "claimed");
      return { threadId: "thread-one", turnId: "turn-one" };
    },
  });
  t.after(() => fs.rm(oneTime.directory, { recursive: true, force: true }));
  await oneTime.service.replaceSchedules({
    baseRevision: 0,
    schedules: [definition({ rrule: null })],
  });
  oneTime.currentClock.set("2026-08-15T00:00:00.000Z");
  await oneTime.service.start();
  await oneTime.service.evaluate();
  assert.equal(starts.length, 1);
  let snapshot = await oneTime.service.snapshot();
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.schedules[0].nextOccurrenceAt, null);
  assert.equal(snapshot.schedules[0].lastDispatch.status, "fired");
  assert.equal(
    starts[0].clientOperationId,
    `codex_schedule:${ID_A}:2026-08-14T00:00:00.000Z`,
  );
  assert.equal(starts[0].threadId, "");

  const recurringStarts = [];
  const recurring = await makeHarness({
    clock: clock("2026-08-12T00:00:00.000Z"),
    startScheduledCodexTurn: async (request) => {
      recurringStarts.push(request);
      return { threadId: "thread-recurring", turnId: "turn-recurring" };
    },
  });
  t.after(() => fs.rm(recurring.directory, { recursive: true, force: true }));
  await recurring.service.replaceSchedules({
    baseRevision: 0,
    schedules: [definition({ threadId: "thread-existing" })],
  });
  recurring.currentClock.set("2026-08-17T12:00:00.000Z");
  await recurring.service.start();
  snapshot = await recurring.service.snapshot();
  assert.equal(recurringStarts.length, 1);
  assert.equal(recurringStarts[0].threadId, "thread-existing");
  assert.equal(
    recurringStarts[0].clientOperationId,
    `codex_schedule:${ID_A}:2026-08-17T00:00:00.000Z`,
  );
  assert.equal(snapshot.schedules[0].lastDispatch.occurrenceAt, "2026-08-17T00:00:00.000Z");
  assert.equal(snapshot.schedules[0].nextOccurrenceAt, "2026-08-18T00:00:00.000Z");
});

test("script actions validate and start the selected .comman inside their cwd without requiring Codex IDs", async (t) => {
  const validations = [];
  const starts = [];
  let codexStarts = 0;
  const harness = await makeHarness({
    validateShellScript: async (...args) => { validations.push(args); },
    startShellScript: async (...args) => {
      starts.push(args);
      return { jobId: "script-job-42" };
    },
    startScheduledCodexTurn: async () => {
      codexStarts += 1;
      return { threadId: "unexpected", turnId: "unexpected" };
    },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const scriptPath = path.join(harness.directory, "scheduled.comman");
  const schedule = {
    ...definition({ rrule: null }),
    action: { kind: "script", cwd: harness.directory, scriptPath },
  };
  for (const key of ["cwd", "modelRef", "reasoningEffort", "prompt", "threadId"]) delete schedule[key];
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [schedule] });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  const snapshot = await harness.service.snapshot();
  assert.equal(codexStarts, 0);
  assert.equal(starts.length, 1);
  assert.equal(typeof starts[0][1].onFailed, "function");
  const { onFailed, onSettled, ...scriptOptions } = starts[0][1];
  assert.equal(typeof onSettled, "function");
  assert.deepEqual([starts[0][0], scriptOptions], [scriptPath, { allowExternal: true, allowedRoot: harness.directory }]);
  assert.equal(validations.length, 2);
  assert.deepEqual(snapshot.schedules[0].lastDispatch.result, {
    kind: "script", jobId: "script-job-42",
  });
});

test("new-chat definitions retain their legacy hash while thread targets affect identity", () => {
  const legacy = definition();
  assert.equal(codexScheduleDefinitionHash(legacy), codexScheduleDefinitionHash({ ...legacy, threadId: null }));
  assert.notEqual(
    codexScheduleDefinitionHash(legacy),
    codexScheduleDefinitionHash({ ...legacy, threadId: "thread-existing" }),
  );
});

test("overlapping evaluation dispatches once and restart never retries a persisted claim", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const harness = await makeHarness({
    startScheduledCodexTurn: async () => {
      calls += 1;
      await gate;
      return { threadId: "thread", turnId: "turn" };
    },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition({ rrule: null })] });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  const first = harness.service.evaluate();
  const second = harness.service.evaluate();
  await waitFor(() => calls === 1);
  assert.equal(calls, 1);
  release();
  await Promise.all([first, second]);

  const runtime = await readJson(harness.runtimePath);
  runtime.runtimes[ID_A].lastDispatch.status = "claimed";
  runtime.runtimes[ID_A].lastDispatch.result = null;
  await fs.writeFile(harness.runtimePath, `${JSON.stringify(runtime)}\n`);
  const restarted = createCodexScheduleService({
    definitionsPath: harness.definitionsPath,
    runtimePath: harness.runtimePath,
    parseCodexOptions,
    validateCwd: async () => {},
    startScheduledCodexTurn: async () => { throw new Error("must not retry"); },
    now: harness.currentClock.now,
  });
  await restarted.start();
  const snapshot = await restarted.snapshot();
  assert.equal(snapshot.schedules[0].lastDispatch.status, "failed_uncertain_after_restart");
});

test("dispatch failures are clipped and definition data is not rewritten on fire", async (t) => {
  const harness = await makeHarness({
    startScheduledCodexTurn: async () => {
      const error = new Error("x".repeat(2_000));
      error.code = "upstream_failed";
      throw error;
    },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition({ rrule: null })] });
  const definitionsBefore = await fs.readFile(harness.definitionsPath, "utf8");
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  const snapshot = await harness.service.snapshot();
  assert.equal(snapshot.schedules[0].lastDispatch.status, "failed");
  assert.equal(snapshot.schedules[0].lastDispatch.errorMessage.length, 1_000);
  assert.equal(await fs.readFile(harness.definitionsPath, "utf8"), definitionsBefore);
});

test("five simultaneous schedules keep at most four turn starts in flight", async (t) => {
  const releases = [];
  let active = 0;
  let maximum = 0;
  let calls = 0;
  const harness = await makeHarness({
    startScheduledCodexTurn: async () => {
      calls += 1;
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => releases.push(resolve));
      active -= 1;
      return { threadId: `thread-${calls}`, turnId: `turn-${calls}` };
    },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const schedules = Array.from({ length: 5 }, (_, index) => definition({
    id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    name: `schedule ${index}`,
    rrule: null,
  }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  const evaluation = harness.service.evaluate();
  while (calls < 4) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(maximum, 4);
  assert.equal(calls, 4);
  releases.shift()();
  while (calls < 5) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(maximum, 4);
  for (const release of releases.splice(0)) release();
  await evaluation;
});

test("queued due work does not create a zero-delay timer loop while four starts are active", async (t) => {
  const releases = [];
  let calls = 0;
  const callbacks = [];
  const harness = await makeHarness({
    startScheduledCodexTurn: async () => {
      calls += 1;
      await new Promise((resolve) => releases.push(resolve));
      return { threadId: `thread-${calls}`, turnId: `turn-${calls}` };
    },
    scheduleTimer: (callback, delay) => {
      callbacks.push({ callback, delay, cleared: false, unref() {} });
      return callbacks.at(-1);
    },
    clearTimer: (timer) => { timer.cleared = true; },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const schedules = Array.from({ length: 5 }, (_, index) => definition({
    id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    name: `schedule ${index}`,
    rrule: null,
  }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  const evaluation = harness.service.evaluate();
  await waitFor(() => calls === 4);
  const armedAfterQueue = callbacks.filter((timer) => !timer.cleared);
  assert.equal(armedAfterQueue.length, 0);
  assert.equal(callbacks.some((timer) => timer.delay === 0 && !timer.cleared), false);
  releases.shift()();
  await waitFor(() => calls === 5);
  for (const release of releases.splice(0)) release();
  await evaluation;
  assert.equal(callbacks.some((timer) => timer.delay === 0 && !timer.cleared), false);
});

test("single timer uses a sixty-second wall-clock guard and clears after deletion", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
  assert.equal(harness.timers.at(-1).delay, 60_000);
  assert.equal(harness.service.timerArmed, true);
  const armed = harness.timers.at(-1);
  harness.currentClock.set("2026-08-14T00:01:00.000Z");
  armed.callback();
  await waitFor(async () => (await harness.service.snapshot()).schedules[0].lastDispatch?.status === "fired");
  await harness.service.replaceSchedules({ baseRevision: 1, schedules: [] });
  assert.equal(harness.service.timerArmed, false);
});

test("schema rejects invalid definitions and does not persist client runtime fields", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await assert.rejects(harness.service.replaceSchedules({
    baseRevision: 0,
    schedules: [definition({ reasoningEffort: "never" })],
  }), /reasoningEffort/);
  await assert.rejects(harness.service.replaceSchedules({
    baseRevision: 0,
    schedules: [definition({ startLocal: " 2026-08-14T09:00:00" })],
  }), /startLocal/);
  await assert.rejects(harness.service.replaceSchedules({
    baseRevision: 0,
    schedules: [definition({ rrule: null, startLocal: "2026-08-12T09:00:00" })],
  }), /future/);
  const saved = await harness.service.replaceSchedules({
    baseRevision: 0,
    schedules: [definition({ nextOccurrenceAt: "1999-01-01", lastDispatch: { status: "fired" } })],
  });
  assert.equal(saved.schedules[0].nextOccurrenceAt, "2026-08-14T00:00:00.000Z");
  const stored = await readJson(harness.definitionsPath);
  assert.equal("nextOccurrenceAt" in stored.schedules[0], false);
  assert.equal("lastDispatch" in stored.schedules[0], false);
});

test("schema accepts max and ultra reasoning efforts supported by turn execution", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  for (const [index, reasoningEffort] of ["max", "ultra"].entries()) {
    const saved = await harness.service.replaceSchedules({
      baseRevision: index,
      schedules: [definition({ reasoningEffort })],
    });
    assert.equal(saved.schedules[0].action.reasoningEffort, reasoningEffort);
  }
});

test("oversized definition and runtime stores fail closed", async (t) => {
  for (const [file, bytes] of [
    ["definitions", CODEX_SCHEDULE_DEFINITIONS_MAX_BYTES],
    ["runtime", CODEX_SCHEDULE_RUNTIME_MAX_BYTES],
  ]) {
    const harness = await makeHarness();
    t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
    if (file === "runtime") {
      await fs.writeFile(harness.definitionsPath, JSON.stringify({
        version: 1, revision: 0, schedules: [], updatedAt: harness.currentClock.now().toISOString(),
      }));
    }
    await fs.writeFile(
      file === "definitions" ? harness.definitionsPath : harness.runtimePath,
      Buffer.alloc(bytes + 1, 32),
    );
    await assert.rejects(harness.service.snapshot(), CodexScheduleStoreUnavailableError);
  }
});

test("ten thousand virtual fires keep one bounded runtime record", async () => {
  const files = new Map();
  const memoryFs = {
    async stat(filePath) {
      if (!files.has(filePath)) {
        const error = new Error("missing");
        error.code = "ENOENT";
        throw error;
      }
      return { size: Buffer.byteLength(files.get(filePath)) };
    },
    async readFile(filePath) { return files.get(filePath); },
    async mkdir() {},
    async writeFile(filePath, contents) { files.set(filePath, String(contents)); },
    async rename(source, target) {
      files.set(target, files.get(source));
      files.delete(source);
    },
    async unlink(filePath) { files.delete(filePath); },
  };
  const currentClock = clock("2025-12-31T00:00:00.000Z");
  const definitionsPath = "/memory/codex_schedules.json";
  const runtimePath = "/memory/codex_schedule_runtime.json";
  const service = createCodexScheduleService({
    definitionsPath,
    runtimePath,
    parseCodexOptions,
    validateCwd: async () => {},
    startScheduledCodexTurn: async () => ({ threadId: "thread", turnId: "turn" }),
    now: currentClock.now,
    scheduleTimer: () => ({ unref() {} }),
    clearTimer: () => {},
    fileSystem: memoryFs,
  });
  await service.replaceSchedules({
    baseRevision: 0,
    schedules: [definition({ startLocal: "2026-01-01T09:00:00", timeZone: "UTC" })],
  });
  const definitionsAfterSave = files.get(definitionsPath);
  for (let occurrence = 0; occurrence < 10_000; occurrence += 1) {
    const next = (await service.snapshot()).schedules[0].nextOccurrenceAt;
    currentClock.set(next);
    await service.evaluate();
  }
  const runtime = JSON.parse(files.get(runtimePath));
  assert.deepEqual(Object.keys(runtime.runtimes), [ID_A]);
  assert.equal(files.get(definitionsPath), definitionsAfterSave);
  assert.ok(Buffer.byteLength(files.get(runtimePath)) <= CODEX_SCHEDULE_RUNTIME_MAX_BYTES);
});


test("voice schedule schema validates IDs and rejects directory/model overrides without changing the store", async (t) => {
  const harness = await makeHarness();
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const { cwd: _cwd, modelRef: _model, reasoningEffort: _effort, prompt: _prompt, ...base } = definition();
  const action = { kind: "voice", orchestratorId: "main", prompt: "Check" };
  for (const patch of [{ orchestratorId: "bad-id" }, { prompt: "" }, { cwd: "/work" }, { modelRef: "override" }]) {
    await assert.rejects(harness.service.replaceSchedules({ baseRevision: 0,
      schedules: [{ ...base, action: { ...action, ...patch } }] }));
  }
  assert.equal((await harness.service.snapshot()).revision, 0);
  await assert.rejects(harness.service.replaceSchedules({ baseRevision: 0, schedules: [{ ...base, action }] }),
    { code: "orchestrator_schedule_api_required" });
  assert.notEqual(codexScheduleDefinitionHash({ ...base, action }),
    codexScheduleDefinitionHash({ ...base, action: { ...action, orchestratorId: ID_B } }));
});

test("voice schedules preserve the native approval cancellation signal", async (t) => {
  const controller = new AbortController();
  const request = { method: "item/commandExecution/requestApproval", threadId: "child", turnId: "child-turn" };
  let forwarded;
  const harness = await makeHarness({
    initialSchedules: [definition({ action: { kind: "voice", orchestratorId: "main", prompt: "check" } })],
    voiceContextService: {
      open: async () => ({ logicalConversationId: ID_B }),
      start: async (_message, _notify, onApproval, hooks) => {
        assert.equal(await onApproval(request, controller.signal), "accept");
        hooks.onStarted();
      },
    },
    onVoiceApproval: async (operationId, orchestratorId, approval, signal) => {
      forwarded = { operationId, orchestratorId, approval, signal };
      return "accept";
    },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  const dispatch = (await harness.service.snapshot()).schedules[0].lastDispatch;
  assert.equal(dispatch.status, "fired");
  assert.equal(forwarded.operationId, dispatch.result.clientOperationId);
  assert.equal(forwarded.orchestratorId, "main");
  assert.equal(forwarded.approval, request);
  assert.equal(forwarded.signal, controller.signal);
});


test("saved voice references allow unrelated LLM edits and disabling a deleted target", async (t) => {
  const voice = definition({ id: ID_B, action: { kind: "voice", orchestratorId: ID_B, prompt: "Check" } });
  const harness = await makeHarness({ initialSchedules: [definition(), voice] });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const saved = await harness.service.snapshot();
  const definitions = saved.schedules.map(({ nextOccurrenceAt: _next, lastDispatch: _last, ...schedule }) => schedule);
  await harness.service.replaceSchedules({ baseRevision: 0,
    schedules: definitions.map((schedule) => schedule.id === ID_A ? { ...schedule, name: "Updated LLM" } : schedule) });
  await harness.service.patchSchedule(ID_B, { baseRevision: 1, patch: { enabled: false } });
  assert.equal((await harness.service.snapshot()).schedules[1].enabled, false);
  assert.equal((await harness.service.snapshot()).schedules[0].name, "Updated LLM");
});


test("schedule saves use the live Agent model/effort validator without changing stores on rejection", async (t) => {
  let catalog = [{ modelId: "gpt-5.6", effortOptions: ["high"] }];
  const agent = createAgentService({
    backends: [{
      backendId: "codex",
      getStatus: async () => ({ available: true, readiness: { ready: true },
        capabilities: { model: { select: true, effort: true, catalog } } }),
    }],
    operationStore: operationStore(), sessionStore: sessionStore(),
    workspaceAdmission: { assertAllowed: async () => {} },
    resolveCanonicalCwd: async (cwd) => cwd,
  });
  const harness = await makeHarness({ validateLlmOptions: async (action) => {
    const options = parseCodexOptions(action.modelRef, action.reasoningEffort);
    await agent.validateExecutionOptions({ backendId: "codex", model: options.modelInfo.model, effort: options.reasoningEffort });
  } });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const { id, ...input } = definition();
  await harness.service.createSchedule({ baseRevision: 0, schedule: input }, id);
  const before = await harness.service.snapshot();
  const stored = await fs.readFile(harness.definitionsPath, "utf8");
  for (const patch of [{ modelRef: "openai-codex/not-listed" }, { reasoningEffort: "ultra" }]) {
    for (const save of [
      () => harness.service.createSchedule({ baseRevision: 1, schedule: { ...input, ...patch } }, ID_B),
      () => harness.service.patchSchedule(id, { baseRevision: 1, patch }),
      () => harness.service.replaceSchedules({ baseRevision: 1, schedules: [definition(patch)] }),
    ]) {
      await assert.rejects(save(), (error) => error.code === "capability_unsupported");
      assert.deepEqual(await harness.service.snapshot(), before);
      assert.equal(await fs.readFile(harness.definitionsPath, "utf8"), stored);
    }
  }
  // A catalog change does not corrupt saved definitions; old schedules can be stopped.
  catalog = [{ modelId: "replacement", effortOptions: ["low"] }];
  assert.deepEqual(await harness.service.snapshot(), before);
  await harness.service.patchSchedule(id, { baseRevision: 1, patch: { enabled: false } });
  await assert.rejects(harness.service.patchSchedule(id, { baseRevision: 2, patch: { enabled: true } }),
    (error) => error.code === "capability_unsupported");
  await harness.service.replaceSchedules({ baseRevision: 2, schedules: [definition({ enabled: false })] });
});

test("existing-chat saves reject cwd mismatches atomically and dispatch rechecks the same contract", async (t) => {
  const sessions = sessionStore();
  const sessionRef = { backendId: "codex", nativeSessionId: "thread-existing" };
  let sessionCwd;
  let resolutions = 0;
  const agent = createAgentService({
    backends: [{
      backendId: "codex",
      getStatus: async () => ({ available: true, readiness: { ready: true }, capabilities: {
        model: { select: true, effort: true },
        action: { policyProfiles: [{ id: "codex-on-request" }] },
      } }),
      resolveSessionCwd: async (ref) => {
        resolutions += 1;
        if (ref.nativeSessionId !== sessionRef.nativeSessionId) {
          throw Object.assign(new Error("Session was not found"), { code: "session_not_found" });
        }
        return sessionCwd;
      },
      startTurn: async () => assert.fail("Saving and mismatched execution must never start a backend turn"),
    }],
    operationStore: operationStore(), sessionStore: sessions,
    workspaceAdmission: { assertAllowed: async () => {} },
    resolveCanonicalCwd: (cwd) => fs.realpath(cwd),
  });
  const harness = await makeHarness({
    validateSessionCwd: (action) => agent.resolveExecutionCwd({
      sessionRef: { backendId: "codex", nativeSessionId: action.threadId }, cwd: action.cwd,
    }),
    startScheduledCodexTurn: createScheduledCodexTurnStarter({ agentService: agent, subjectId: "owner" }),
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const parent = path.join(harness.directory, "家");
  const child = path.join(parent, "生活費調査_261024");
  const alias = path.join(harness.directory, "home-link");
  await fs.mkdir(child, { recursive: true });
  await fs.symlink(parent, alias);
  const canonicalParent = await fs.realpath(parent);
  const canonicalChild = await fs.realpath(child);
  sessionCwd = parent;
  // New-chat schedules have no session constraint.
  const { id, ...input } = definition({ cwd: child });
  await harness.service.createSchedule({ baseRevision: 0, schedule: input }, id);
  assert.equal(resolutions, 0);
  const before = await harness.service.snapshot();
  const storedDefinitions = await fs.readFile(harness.definitionsPath, "utf8");
  const storedRuntime = await fs.readFile(harness.runtimePath, "utf8");
  for (const patch of [
    { threadId: sessionRef.nativeSessionId },
    { threadId: sessionRef.nativeSessionId, enabled: false },
    { threadId: "missing-thread" },
  ]) {
    for (const save of [
      () => harness.service.createSchedule({ baseRevision: 1, schedule: { ...input, ...patch } }, ID_B),
      () => harness.service.patchSchedule(id, { baseRevision: 1, patch }),
      () => harness.service.replaceSchedules({ baseRevision: 1, schedules: [
        definition({ name: "Must not persist", cwd: child }),
        definition({ id: ID_B, cwd: child, ...patch }),
      ] }),
    ]) {
      await assert.rejects(save(), (error) => {
        if (patch.threadId === "missing-thread") return error.code === "session_not_found";
        assert.equal(error.code, "session_cwd_mismatch");
        assert.ok(error.message.includes(canonicalParent));
        assert.match(error.message, /Set cwd to/);
        assert.equal(error.message.includes(canonicalChild), false);
        return true;
      });
      assert.deepEqual(await harness.service.snapshot(), before);
      assert.equal(await fs.readFile(harness.definitionsPath, "utf8"), storedDefinitions);
      assert.equal(await fs.readFile(harness.runtimePath, "utf8"), storedRuntime);
    }
  }
  let response;
  const handler = createCodexScheduleHttpHandler({
    service: harness.service,
    readJsonBody: async () => ({ baseRevision: 1, patch: { threadId: sessionRef.nativeSessionId } }),
    json: (_res, status, payload) => { response = { status, payload }; },
  });
  await handler({ method: "PATCH", [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" } }, {}, `/codex-schedules/${id}`);
  assert.equal(response.status, 400);
  assert.equal(response.payload.error, "invalid_codex_schedules");
  assert.ok(response.payload.message.includes(canonicalParent));
  assert.match(response.payload.message, /Set cwd to/);
  // A symlink and dot segments identify the same workspace as the native cwd.
  const cwd = `${alias}/.`;
  await harness.service.patchSchedule(id, { baseRevision: 1, patch: { cwd, threadId: sessionRef.nativeSessionId } });
  await harness.service.createSchedule({ baseRevision: 2, schedule: { ...input, cwd, threadId: sessionRef.nativeSessionId, enabled: false } }, ID_B);
  await harness.service.replaceSchedules({ baseRevision: 3, schedules: [definition({ cwd, threadId: sessionRef.nativeSessionId })] });
  assert.equal(await sessions.getBinding(sessionRef), null);
  assert.equal(await sessions.getMode(sessionRef), null);
  // A session can change after saving: execution must still reject a mismatch.
  sessionCwd = child;
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  const dispatch = (await harness.service.snapshot()).schedules[0].lastDispatch;
  assert.equal(dispatch.status, "failed");
  assert.equal(dispatch.errorCode, "session_cwd_mismatch");
  assert.equal(await sessions.getBinding(sessionRef), null);
});

test("dispatch rejection and missing start IDs report one failure per occurrence", async (t) => {
  for (const starter of [
    async () => { throw Object.assign(new Error("model value is not supported"), { code: "capability_unsupported" }); },
    async () => ({}),
  ]) {
    const failures = [];
    const harness = await makeHarness({ startScheduledCodexTurn: starter, onExecutionFailed: (failure) => failures.push(failure) });
    t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
    await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
    harness.currentClock.set("2026-08-14T00:00:00.000Z");
    await harness.service.evaluate();
    await harness.service.evaluate();
    assert.equal(failures.length, 1);
    const dispatch = (await harness.service.snapshot()).schedules[0].lastDispatch;
    assert.equal(dispatch.status, "failed");
    assert.equal(failures[0].errorCode, dispatch.errorCode);
    assert.equal(failures[0].occurrenceAt, dispatch.occurrenceAt);
  }
});

test("LLM, script and voice failures after start update dispatch and notify exactly once", async (t) => {
  for (const kind of ["llm", "script", "voice"]) {
    const failures = [];
    let onFailed;
    const harness = await makeHarness({
      initialSchedules: kind === "voice" ? [definition({ action: { kind, orchestratorId: "main", prompt: "check" } })] : undefined,
      startScheduledCodexTurn: async (options) => { onFailed = options.onFailed; return { threadId: "thread-1", turnId: "turn-1" }; },
      startShellScript: async (_path, options) => { onFailed = options.onFailed; return { jobId: "job-1" }; },
      voiceContextService: {
        open: async () => ({ logicalConversationId: ID_B }),
        start: async (_request, _state, _approval, hooks) => { onFailed = hooks.onFailed; hooks.onStarted(); },
      },
      onExecutionFailed: (failure) => failures.push(failure),
    });
    t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
    const llm = { kind: "llm", cwd: process.cwd(), modelRef: "openai-codex/gpt-5.6", reasoningEffort: "high", prompt: "check", threadId: null };
    const action = kind === "llm" ? llm : kind === "script"
      ? { kind, cwd: process.cwd(), scriptPath: `${process.cwd()}/check.sh` }
      : { kind, orchestratorId: "main", prompt: "check" };
    const { cwd, modelRef, reasoningEffort, prompt, ...base } = definition();
    if (kind !== "voice") await harness.service.replaceSchedules({ baseRevision: 0, schedules: [{ ...base, action }] });
    harness.currentClock.set("2026-08-14T00:00:00.000Z");
    await harness.service.evaluate();
    const startedDispatch = (await harness.service.snapshot()).schedules[0].lastDispatch;
    assert.equal(startedDispatch.status, "fired");
    assert.equal(failures.length, 0);
    const error = Object.assign(new Error("backend disconnected"), { code: "backend_unavailable" });
    onFailed(error);
    onFailed(error);
    await waitFor(() => failures.length === 1);
    const failed = (await harness.service.snapshot()).schedules[0].lastDispatch;
    assert.equal(failed.status, "failed");
    assert.deepEqual(failed.result, startedDispatch.result);
    assert.equal(failed.errorCode, error.code);
    assert.equal(failures[0].schedule.action.kind, kind);
  }
});

test("late failure still notifies after a newer occurrence and notification errors do not block scheduling", async (t) => {
  const callbacks = [];
  const failures = [];
  const harness = await makeHarness({
    startScheduledCodexTurn: async (options) => { callbacks.push(options.onFailed); return { threadId: "thread-1", turnId: `turn-${callbacks.length}` }; },
    onExecutionFailed: (failure) => { failures.push(failure); throw new Error("APNs unavailable"); },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  harness.currentClock.set("2026-08-15T00:00:00.000Z");
  await harness.service.evaluate();
  callbacks[0](new Error("late failure"));
  await waitFor(() => failures.length === 1);
  assert.equal(failures[0].occurrenceAt, "2026-08-14T00:00:00.000Z");
  const latest = (await harness.service.snapshot()).schedules[0].lastDispatch;
  assert.equal(latest.status, "fired");
  assert.equal(latest.occurrenceAt, "2026-08-15T00:00:00.000Z");
  callbacks[1](new Error("latest failure"));
  await waitFor(() => failures.length === 2);
  assert.equal((await harness.service.snapshot()).schedules[0].lastDispatch.status, "failed");
});


test("a failure racing with start persistence retains IDs and cannot be overwritten by success", async (t) => {
  const failures = [];
  const harness = await makeHarness({
    startScheduledCodexTurn: async ({ onFailed }) => {
      const ids = { threadId: "thread-race", turnId: "turn-race" };
      onFailed(Object.assign(new Error("early native failure"), { code: "turn_failed" }), ids);
      return ids;
    },
    onExecutionFailed: (failure) => failures.push(failure),
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  await waitFor(() => failures.length === 1);
  const dispatch = (await harness.service.snapshot()).schedules[0].lastDispatch;
  assert.equal(dispatch.status, "failed");
  assert.deepEqual(dispatch.result, { kind: "llm", threadId: "thread-race", turnId: "turn-race" });
});

test("slow failure notification delivery does not hold dispatch concurrency slots", async (t) => {
  let release;
  const pendingNotification = new Promise((resolve) => { release = resolve; });
  const harness = await makeHarness({
    startScheduledCodexTurn: async () => { throw new Error("offline"); },
    onExecutionFailed: () => pendingNotification,
  });
  t.after(() => { release(); return fs.rm(harness.directory, { recursive: true, force: true }); });
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition()] });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  assert.equal((await harness.service.snapshot()).schedules[0].lastDispatch.status, "failed");
});


test("immediate script and voice failures retain their start IDs", async (t) => {
  const error = Object.assign(new Error("immediate failure"), { code: "turn_failed" });
  for (const kind of ["script", "voice"]) {
    const failures = [];
    const harness = await makeHarness({
      initialSchedules: kind === "voice" ? [definition({ action: { kind, orchestratorId: "main", prompt: "check" } })] : undefined,
      startShellScript: async (_path, { onFailed }) => {
        onFailed(error, { jobId: "job-immediate" });
        return { jobId: "job-immediate" };
      },
      voiceContextService: {
        open: async () => ({ logicalConversationId: ID_B }),
        start: async (_request, _state, _approval, hooks) => { hooks.onStarted(); hooks.onFailed(error); },
      },
      onExecutionFailed: (failure) => failures.push(failure),
    });
    t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
    const { cwd, modelRef, reasoningEffort, prompt, ...base } = definition();
    const action = kind === "script" ? { kind, cwd: process.cwd(), scriptPath: `${process.cwd()}/check.sh` }
      : { kind, orchestratorId: "main", prompt: "check" };
    if (kind !== "voice") await harness.service.replaceSchedules({ baseRevision: 0, schedules: [{ ...base, action }] });
    harness.currentClock.set("2026-08-14T00:00:00.000Z");
    await harness.service.evaluate();
    await waitFor(() => failures.length === 1);
    const dispatch = (await harness.service.snapshot()).schedules[0].lastDispatch;
    assert.equal(dispatch.status, "failed");
    assert.equal(dispatch.result.kind, kind);
    if (kind === "script") assert.equal(dispatch.result.jobId, "job-immediate");
    else assert.equal(dispatch.result.logicalConversationId, ID_B);
  }
});


test("thread summary excludes action bodies and follows runtime recurrence without a definition edit", async (t) => {
  const harness = await makeHarness();
  t.after(async () => { harness.service.stop(); await fs.rm(harness.directory, { recursive: true, force: true }); });
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [
    definition({ threadId: "existing", prompt: "PRIVATE".repeat(1000) }),
    definition({ id: ID_B, enabled: false, threadId: "disabled" }),
    definition({ id: "33333333-3333-4333-8333-333333333333" }),
  ] });
  const first = await harness.service.summary();
  assert.deepEqual(first, { scheduledThreads: [{ threadId: "existing", nextOccurrenceAt: "2026-08-14T00:00:00.000Z" }] });
  assert.equal(JSON.stringify(first).includes("PRIVATE"), false);
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate(); await harness.service.whenIdle();
  const next = await harness.service.summary();
  assert.equal(next.scheduledThreads[0].nextOccurrenceAt, "2026-08-15T00:00:00.000Z");
  assert.equal((await harness.service.snapshot()).revision, 1);
});


test("owner periodic configuration is a disabled singleton default and saves independently without losing other schedules", async (t) => {
  const owners = [{ id: "main", name: "😀".repeat(80) }, { id: ID_B, name: "Other" }];
  const f = await makeHarness({ voiceContextService: { list: async () => ({ orchestrators: owners }) } });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const initial = await f.service.getOrchestratorSchedule("main");
  assert.equal(initial.settings.enabled, false); assert.equal(initial.settings.trigger.minutes, 60);
  assert.deepEqual((await f.service.snapshot()).schedules, []);
  const draft = { ...initial.settings, prompt: "Propose one useful next step", systemInstruction: "Keep proposals short", trigger: { kind: "interval", minutes: 45 } };
  const disabled = await f.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings: draft });
  assert.equal(disabled.settings.enabled, false); assert.deepEqual(disabled.settings, draft);
  const id = (await f.service.snapshot()).schedules[0].id;
  const active = await f.service.saveOrchestratorSchedule("main", { baseRevision: disabled.revision, settings: { ...draft, enabled: true } });
  assert.ok(active.nextOccurrenceAt); assert.equal((await f.service.snapshot()).schedules[0].id, id);
  const other = await f.service.getOrchestratorSchedule(ID_B);
  await f.service.saveOrchestratorSchedule(ID_B, { baseRevision: other.revision, settings: { ...other.settings, prompt: "Other owner's prompt" } });
  assert.deepEqual((await f.service.getOrchestratorSchedule("main")).settings, active.settings);
  const before = await fs.readFile(f.definitionsPath, "utf8");
  await assert.rejects(f.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings: draft }), CodexScheduleRevisionConflictError);
  await assert.rejects(f.service.getOrchestratorSchedule(ID_A), { code: "orchestrator_not_found" });
  await assert.rejects(f.service.saveOrchestratorSchedule("main", { baseRevision: 3, settings: { ...draft, orchestratorId: ID_B } }), /not supported/);
  assert.equal(await fs.readFile(f.definitionsPath, "utf8"), before);
  const latest = await f.service.getOrchestratorSchedule("main");
  await f.service.saveOrchestratorSchedule("main", { baseRevision: latest.revision, settings: { ...latest.settings, enabled: false } });
  assert.equal((await f.service.snapshot()).schedules.length, 2);
  assert.equal((await f.service.getOrchestratorSchedule("main")).settings.prompt, draft.prompt);
});

test("owner save preserves calendar timing while consolidating legacy timers only on explicit save", async (t) => {
  const legacy = [definition({ id: ID_A, rrule: "FREQ=MONTHLY", action: { kind: "voice", orchestratorId: "main", prompt: "Monthly prompt" } }),
    definition({ id: ID_B, action: { kind: "voice", orchestratorId: "main", prompt: "Second prompt" } })];
  const f = await makeHarness({ initialSchedules: legacy, voiceContextService: { list: async () => ({ orchestrators: [{ id: "main", name: "Main" }] }) } });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const before = await f.service.snapshot();
  const config = await f.service.getOrchestratorSchedule("main");
  assert.equal(config.legacyEnabledCount, 1); assert.equal(config.settings.trigger.rrule, "FREQ=MONTHLY");
  const saved = await f.service.saveOrchestratorSchedule("main", { baseRevision: config.revision, settings: config.settings });
  const records = (await f.service.snapshot()).schedules;
  assert.equal(records.length, 2); assert.equal(records.filter((item) => item.enabled).length, 1);
  for (const item of before.schedules) assert.deepEqual(records.find((record) => record.id === item.id).action, item.action);
  assert.equal(saved.legacyScheduleCount, 1); assert.equal(saved.legacyEnabledCount, 0);
  assert.deepEqual(saved.settings.trigger, config.settings.trigger);
  await f.service.saveOrchestratorSchedule("main", { baseRevision: saved.revision, settings: { ...saved.settings, enabled: false } });
  const stopped = await f.service.getOrchestratorSchedule("main");
  assert.equal(stopped.settings.prompt, config.settings.prompt); assert.equal(stopped.settings.enabled, false);
  await assert.rejects(f.service.patchSchedule(ID_B, { baseRevision: stopped.revision, patch: { enabled: true } }),
    { code: "orchestrator_schedule_api_required" });
});


test("owner saves reuse existing IDs at capacity and reject new-owner ID collisions", async (t) => {
  const options = { voiceContextService: { list: async () => ({ orchestrators: [{ id: "main", name: "Main" }] }) } };
  const f = await makeHarness(options); t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const settings = (await f.service.getOrchestratorSchedule("main")).settings;
  await f.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings });
  const canonicalId = (await f.service.snapshot()).schedules[0].id;
  const collision = await makeHarness({ ...options, initialSchedules: [definition({ id: canonicalId })] });
  t.after(() => fs.rm(collision.directory, { recursive: true, force: true }));
  await collision.service.snapshot();
  const before = await fs.readFile(collision.definitionsPath, "utf8");
  await assert.rejects(collision.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings }), /already used/);
  assert.equal(await fs.readFile(collision.definitionsPath, "utf8"), before);
  const full = await makeHarness({ ...options, initialSchedules: Array.from({ length: 100 }, (_, index) => definition({
    id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    action: { kind: "voice", orchestratorId: "main", prompt: `Retain ${index}` } })) });
  t.after(() => fs.rm(full.directory, { recursive: true, force: true }));
  const original = await full.service.snapshot();
  const saved = await full.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings });
  const after = await full.service.snapshot();
  assert.equal(after.schedules.length, 100);
  assert.equal(after.schedules[0].id, original.schedules[0].id);
  assert.equal(saved.legacyScheduleCount, 99);
  assert.equal(after.schedules.filter(item => item.enabled).length, 0);
  for (const item of original.schedules.slice(1)) assert.deepEqual(after.schedules.find(next => next.id === item.id).action, item.action);
});


test("a definitively deleted owner stops all recurring timers without affecting other schedules or repeated notifications", async (t) => {
  const notifications = [];
  const f = await makeHarness({ initialSchedules: [
    definition({ id: ID_A, rrule: "FREQ=MINUTELY;INTERVAL=15", action: { kind: "voice", orchestratorId: ID_B, prompt: "Old one" } }),
    definition({ id: ID_B, rrule: "FREQ=MINUTELY;INTERVAL=30", action: { kind: "voice", orchestratorId: ID_B, prompt: "Old two" } }),
    definition({ id: "33333333-3333-4333-8333-333333333333", startLocal: "2026-08-15T09:00:00" }),
  ], voiceContextService: {
    open: async () => { throw Object.assign(new Error("Missing owner"), { code: "not_found" }); },
    list: async () => ({ orchestrators: [{ id: "main", name: "Main" }] }),
  }, onExecutionFailed: (value) => notifications.push(value) });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const before = (await f.service.snapshot()).schedules[2];
  f.currentClock.set("2026-08-14T00:00:00.000Z"); await f.service.evaluate();
  const snapshot = await f.service.snapshot();
  assert.ok(snapshot.schedules.slice(0, 2).every((item) => !item.enabled && item.nextOccurrenceAt === null));
  assert.equal(snapshot.schedules[0].lastDispatch.status, "skipped");
  assert.equal(snapshot.schedules[0].lastDispatch.errorCode, "orchestrator_removed");
  assert.deepEqual(snapshot.schedules[2], before); assert.deepEqual(notifications, []);
  f.currentClock.set("2026-08-14T01:00:00.000Z"); await f.service.evaluate();
  assert.deepEqual(await f.service.snapshot(), snapshot);
});

test("native or transient not_found failures never disable an existing owner's periodic timer", async (t) => {
  const failures = [];
  const f = await makeHarness({ initialSchedules: [definition({ rrule: "FREQ=MINUTELY;INTERVAL=15",
    action: { kind: "voice", orchestratorId: "main", prompt: "Retain" } })], voiceContextService: {
    open: async () => { throw Object.assign(new Error("Native resource missing"), { code: "not_found" }); },
    list: async () => ({ orchestrators: [{ id: "main", name: "Main" }] }),
  }, onExecutionFailed: (value) => failures.push(value) });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  await f.service.snapshot();
  f.currentClock.set("2026-08-14T00:00:00.000Z"); await f.service.evaluate();
  const saved = (await f.service.snapshot()).schedules[0];
  assert.equal(saved.enabled, true); assert.equal(saved.lastDispatch.status, "failed"); assert.equal(failures.length, 1);
});

test("calendar owner settings round-trip every supported recurrence without becoming an interval", async (t) => {
  for (const rrule of [null, "FREQ=DAILY", "FREQ=WEEKLY", "FREQ=MONTHLY", "FREQ=YEARLY"]) {
    const f = await makeHarness({ voiceContextService: { list: async () => ({ orchestrators: [{ id: "main" }] }) } });
    t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
    const trigger = { kind: "calendar", startLocal: "2026-08-14T09:00:00", timeZone: "Asia/Tokyo", rrule };
    const initial = (await f.service.getOrchestratorSchedule("main")).settings;
    const saved = await f.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings: { ...initial, enabled: true, trigger } });
    assert.deepEqual(saved.settings.trigger, trigger);
    assert.equal(saved.nextOccurrenceAt, "2026-08-14T00:00:00.000Z");
    const noOp = await f.service.saveOrchestratorSchedule("main", { baseRevision: saved.revision, settings: saved.settings });
    assert.equal(noOp.revision, saved.revision); assert.deepEqual(noOp, saved);
    const edited = await f.service.saveOrchestratorSchedule("main", { baseRevision: noOp.revision, settings: { ...noOp.settings, prompt: "Updated only prompt" } });
    assert.deepEqual(edited.settings.trigger, trigger); assert.equal(edited.nextOccurrenceAt, saved.nextOccurrenceAt);
    const disabled = await f.service.saveOrchestratorSchedule("main", { baseRevision: edited.revision, settings: { ...edited.settings, enabled: false } });
    assert.deepEqual(disabled.settings.trigger, trigger); assert.equal(disabled.nextOccurrenceAt, null);
    f.currentClock.set("2026-09-01T00:00:00.000Z");
    const laterEdit = await f.service.saveOrchestratorSchedule("main", { baseRevision: disabled.revision, settings: { ...disabled.settings, prompt: "Still disabled" } });
    assert.deepEqual(laterEdit.settings.trigger, trigger);
    if (rrule === null) await assert.rejects(f.service.saveOrchestratorSchedule("main", { baseRevision: laterEdit.revision, settings: { ...laterEdit.settings, enabled: true } }), /one-time start must be in the future/);
  }
});

test("owner trigger rejects mixed and malformed schedules atomically instead of defaulting to sixty minutes", async (t) => {
  const f = await makeHarness({ voiceContextService: { list: async () => ({ orchestrators: [{ id: "main" }] }) } });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const initial = await f.service.getOrchestratorSchedule("main");
  const before = await fs.readFile(f.definitionsPath, "utf8");
  const calendar = { kind: "calendar", startLocal: "2026-08-14T09:00:00", timeZone: "Asia/Tokyo", rrule: "FREQ=DAILY" };
  for (const trigger of [undefined, { kind: "interval", minutes: 60, ...calendar }, { kind: "interval", minutes: 60, time: "09:00" },
    { kind: "interval", minutes: 0 }, { kind: "interval", minutes: 10081 }, { kind: "interval", minutes: "60" },
    { ...calendar, minutes: 60 }, { ...calendar, rrule: "FREQ=MINUTELY;INTERVAL=60" },
    { ...calendar, timeZone: "bad/zone" }, { ...calendar, startLocal: "2026-02-30T09:00:00" }]) {
    await assert.rejects(f.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings: { ...initial.settings, trigger } }));
    assert.equal(await fs.readFile(f.definitionsPath, "utf8"), before);
  }
  await assert.rejects(f.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings: { ...initial.settings, intervalMinutes: 60 } }), /not supported/);
});

test("generic CRUD rejects duplicate or repurposed owner schedules while unchanged bulk snapshots remain supported", async (t) => {
  const f = await makeHarness({ voiceContextService: { list: async () => ({ orchestrators: [{ id: "main" }] }) } });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const initial = await f.service.getOrchestratorSchedule("main");
  await f.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings: initial.settings });
  const snapshot = await f.service.snapshot();
  const { nextOccurrenceAt, lastDispatch, ...voice } = snapshot.schedules[0];
  const { id, ...input } = voice;
  const llm = { kind: "llm", cwd: process.cwd(), modelRef: "openai-codex/gpt-5.6", reasoningEffort: "high", prompt: "Check", threadId: null };
  const before = await fs.readFile(f.definitionsPath, "utf8");
  for (const mutate of [
    () => f.service.createSchedule({ baseRevision: 1, schedule: input }, ID_B),
    () => f.service.patchSchedule(id, { baseRevision: 1, patch: { action: llm } }),
    () => f.service.replaceSchedules({ baseRevision: 1, schedules: [] }),
    () => f.service.replaceSchedules({ baseRevision: 1, schedules: [{ ...voice, action: llm }] }),
  ]) {
    await assert.rejects(mutate(), (error) => error.code === "orchestrator_schedule_api_required" && /update the existing/.test(error.message));
    assert.equal(await fs.readFile(f.definitionsPath, "utf8"), before);
  }
  await f.service.replaceSchedules({ baseRevision: 1, schedules: [voice, definition({ id: ID_B })] });
  await assert.rejects(f.service.patchSchedule(ID_B, { baseRevision: 2, patch: { action: voice.action } }), { code: "orchestrator_schedule_api_required" });
});

test("owner display and save use the same active legacy source including its interval anchor", async (t) => {
  const options = { voiceContextService: { list: async () => ({ orchestrators: [{ id: "main" }] }) } };
  const seed = await makeHarness(options); t.after(() => fs.rm(seed.directory, { recursive: true, force: true }));
  const initial = (await seed.service.getOrchestratorSchedule("main")).settings;
  await seed.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings: initial });
  const { nextOccurrenceAt, lastDispatch, ...canonical } = (await seed.service.snapshot()).schedules[0];
  const legacy = definition({ enabled: true, startLocal: "2026-08-13T00:15:00", timeZone: "UTC", rrule: "FREQ=MINUTELY;INTERVAL=60",
    action: { kind: "voice", orchestratorId: "main", prompt: "Active legacy prompt" } });
  const f = await makeHarness({ ...options, initialSchedules: [canonical, legacy] });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const read = await f.service.getOrchestratorSchedule("main");
  assert.equal(read.settings.prompt, legacy.action.prompt); assert.equal(read.nextOccurrenceAt, "2026-08-13T00:15:00.000Z");
  const saved = await f.service.saveOrchestratorSchedule("main", { baseRevision: read.revision, settings: read.settings });
  assert.equal(saved.settings.prompt, legacy.action.prompt); assert.equal(saved.nextOccurrenceAt, read.nextOccurrenceAt);
  assert.equal((await f.service.snapshot()).schedules[0].id, legacy.id);
  assert.equal((await f.service.snapshot()).schedules[0].startLocal, legacy.startLocal);
});

test("HTTP exposes the shared owner calendar contract and accepts compatible generic voice writes", async (t) => {
  const f = await makeHarness({ voiceContextService: { list: async () => ({ orchestrators: [{ id: "main" }] }) } });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const initial = await f.service.getOrchestratorSchedule("main");
  let body; let response;
  const handler = createCodexScheduleHttpHandler({ service: f.service,
    readJsonBody: async () => body, json: (_res, status, payload) => { response = { status, payload }; } });
  const auth = { [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" } };
  const trigger = { kind: "calendar", startLocal: "2026-08-14T09:00:00", timeZone: "Asia/Tokyo", rrule: "FREQ=DAILY" };
  body = { baseRevision: 0, settings: { ...initial.settings, enabled: true, trigger } };
  await handler({ ...auth, method: "PUT" }, {}, "/orchestrators/main/schedule");
  assert.equal(response.status, 200); assert.deepEqual(response.payload.settings.trigger, trigger);
  assert.equal(response.payload.nextOccurrenceAt, "2026-08-14T00:00:00.000Z");
  body = { baseRevision: 1, settings: { ...body.settings, trigger: { ...trigger, minutes: 60 } } };
  await handler({ ...auth, method: "PUT" }, {}, "/orchestrators/main/schedule");
  assert.equal(response.status, 400); assert.equal(response.payload.error, "invalid_codex_schedules");
  assert.match(response.payload.message, /minutes is not supported/);
  body = { baseRevision: 1, patch: { enabled: false } };
  const id = (await f.service.snapshot()).schedules[0].id;
  await handler({ ...auth, method: "PATCH" }, {}, `/codex-schedules/${id}`);
  assert.equal(response.status, 200);
  assert.equal(response.payload.schedule.id, id);
  assert.equal((await f.service.getOrchestratorSchedule("main")).settings.enabled, false);
});

test("legacy PATCH and owner PUT reuse the selected ID and keep disabled settings visible", async (t) => {
  const options = { voiceContextService: { list: async () => ({ orchestrators: [{ id: "main" }] }) } };
  const seed = await makeHarness(options); t.after(() => fs.rm(seed.directory, { recursive: true, force: true }));
  const initial = (await seed.service.getOrchestratorSchedule("main")).settings;
  await seed.service.saveOrchestratorSchedule("main", { baseRevision: 0, settings: initial });
  const { nextOccurrenceAt, lastDispatch, ...dormant } = (await seed.service.snapshot()).schedules[0];
  const active = definition({ action: { kind: "voice", orchestratorId: "main", prompt: "Active daily prompt" } });
  const f = await makeHarness({ ...options, initialSchedules: [dormant, active] });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const disabled = await f.service.patchSchedule(ID_A, { baseRevision: 0, patch: { enabled: false, prompt: "Edited while disabling" } });
  assert.equal(disabled.schedule.id, ID_A);
  const read = await f.service.getOrchestratorSchedule("main");
  assert.equal(read.settings.enabled, false); assert.equal(read.settings.prompt, "Edited while disabling");
  assert.deepEqual(read.settings.trigger, { kind: "calendar", startLocal: active.startLocal, timeZone: active.timeZone, rrule: active.rrule });
  assert.equal(read.legacyScheduleCount, 1);
  const saved = await f.service.saveOrchestratorSchedule("main", { baseRevision: read.revision, settings: { ...read.settings, enabled: true } });
  const snapshot = await f.service.snapshot();
  assert.equal(snapshot.schedules[0].id, ID_A); assert.equal(snapshot.schedules.length, 2);
  assert.deepEqual(snapshot.schedules.find(item => item.id === dormant.id).action, dormant.action);
  assert.equal(saved.settings.prompt, read.settings.prompt); assert.equal(saved.nextOccurrenceAt, "2026-08-14T00:00:00.000Z");
});

test("legacy creation is idempotent for a new owner and deleting it returns disabled defaults", async (t) => {
  const f = await makeHarness({ voiceContextService: { list: async () => ({ orchestrators: [{ id: "main" }] }) } });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const { id, cwd, modelRef, reasoningEffort, prompt, ...base } = definition();
  const input = { baseRevision: 0, schedule: { ...base, action: { kind: "voice", orchestratorId: "main", prompt: "New owner prompt" } } };
  const created = await f.service.createSchedule(input, ID_A);
  assert.equal(created.schedule.id, ID_A); assert.equal(created.created, true);
  const retried = await f.service.createSchedule(input, ID_A);
  assert.equal(retried.created, false); assert.equal(retried.revision, created.revision);
  const read = await f.service.getOrchestratorSchedule("main");
  const saved = await f.service.saveOrchestratorSchedule("main", { baseRevision: read.revision, settings: read.settings });
  assert.equal(saved.revision, read.revision); assert.equal((await f.service.snapshot()).schedules[0].id, ID_A);
  await f.service.deleteSchedule(ID_A, { baseRevision: saved.revision });
  assert.equal((await f.service.getOrchestratorSchedule("main")).settings.enabled, false);
  assert.equal((await f.service.snapshot()).schedules.length, 0);
});

test("enabling a removed owner fails atomically while disabling retained schedules remains possible", async (t) => {
  const f = await makeHarness({ initialSchedules: [definition({ enabled: false, action: { kind: "voice", orchestratorId: "main", prompt: "Retain" } })],
    voiceContextService: { list: async () => ({ orchestrators: [] }) } });
  t.after(() => fs.rm(f.directory, { recursive: true, force: true }));
  const before = await f.service.snapshot();
  await assert.rejects(f.service.patchSchedule(ID_A, { baseRevision: 0, patch: { enabled: true } }), { code: "orchestrator_not_found" });
  assert.deepEqual(await f.service.snapshot(), before);
  assert.equal((await f.service.patchSchedule(ID_A, { baseRevision: 0, patch: { enabled: false } })).updated, false);
});

test("legacy consumed one-time reservations release all 100 slots on load through the shared HTTP service", async (t) => {
  const schedules = Array.from({ length: 100 }, (_, index) => definition({
    id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    rrule: null,
    startLocal: "2026-08-01T09:00:00",
  }));
  const recordedAt = "2026-08-01T00:00:00.000Z";
  const harness = await makeHarness({
    initialSchedules: schedules,
    initialRuntime: {
      version: 2, definitionsRevision: 0, updatedAt: recordedAt,
      runtimes: Object.fromEntries(schedules.map((schedule) => {
        const definitionHash = codexScheduleDefinitionHash(schedule);
        return [schedule.id, { definitionHash, nextOccurrenceAt: null, lastDispatch: {
          occurrenceAt: recordedAt, claimedAt: recordedAt, definitionHash, status: "fired",
          result: { kind: "llm", threadId: `thread-${schedule.id}`, turnId: "turn-1" },
          errorCode: "", errorMessage: "", updatedAt: recordedAt,
        } }];
      })),
    },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const responses = [];
  const input = { ...definition(), id: undefined };
  delete input.id;
  const handler = createCodexScheduleHttpHandler({
    service: harness.service,
    readJsonBody: async () => ({ baseRevision: 1, schedule: input }),
    json: (_res, status, payload) => responses.push({ status, payload }),
  });
  const auth = { [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" } };
  await handler({ ...auth, method: "GET" }, {}, "/codex-schedules");
  assert.deepEqual(responses.pop(), { status: 200, payload: { ok: true, revision: 1, schedules: [] } });
  assert.deepEqual((await readJson(harness.runtimePath)).runtimes, {});
  assert.deepEqual((await readJson(harness.definitionsPath)).schedules, []);
  await handler({ ...auth, method: "POST", headers: { "idempotency-key": ID_A } }, {}, "/codex-schedules");
  const created = responses.pop();
  assert.equal(created.status, 201);
  assert.equal(created.payload.revision, 2);
  assert.equal(created.payload.schedule.id, ID_A);

  const active = await makeHarness({ initialSchedules: schedules.map((schedule) => ({ ...schedule, startLocal: "2026-08-14T09:00:00" })) });
  t.after(() => fs.rm(active.directory, { recursive: true, force: true }));
  await assert.rejects(active.service.createSchedule({ baseRevision: 0, schedule: input }, ID_A), /at most 100 entries/);
  assert.equal((await active.service.snapshot()).schedules.length, 100);
});

test("consumed one-time retention expires at seven days on the existing timer and preserves idempotent retries before expiry", async (t) => {
  let settle;
  const harness = await makeHarness({ startScheduledCodexTurn: async ({ onSettled }) => {
    settle = onSettled;
    return { threadId: "thread-1", turnId: "turn-1" };
  } });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  const input = { ...definition({ rrule: null }) };
  delete input.id;
  await harness.service.createSchedule({ baseRevision: 0, schedule: input }, ID_A);
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  settle();
  await harness.service.snapshot();
  assert.equal(harness.service.timerArmed, true);
  harness.currentClock.set("2026-08-20T23:59:59.999Z");
  assert.equal((await harness.service.createSchedule({ baseRevision: 0, schedule: input }, ID_A)).created, false);
  assert.equal((await harness.service.snapshot()).schedules.length, 1);
  const timer = harness.timers.at(-1);
  harness.currentClock.set("2026-08-21T00:00:00.000Z");
  timer.callback();
  await waitFor(async () => (await readJson(harness.definitionsPath)).revision === 2);
  assert.deepEqual(await harness.service.snapshot(), { revision: 2, schedules: [] });
  assert.equal(harness.service.timerArmed, false);
  assert.deepEqual((await readJson(harness.runtimePath)).runtimes, {});
  await harness.service.evaluate();
  assert.equal((await harness.service.snapshot()).revision, 2);
});

test("live one-time executions stay protected until settlement for every action kind and failures win over expiry", async (t) => {
  for (const kind of ["llm", "script", "voice"]) {
    for (const fails of [false, true]) {
      let callbacks;
      const action = kind === "llm"
        ? { kind, cwd: process.cwd(), modelRef: "openai-codex/gpt-5.6", reasoningEffort: "high", prompt: "check", threadId: null }
        : kind === "script" ? { kind, cwd: process.cwd(), scriptPath: `${process.cwd()}/check.sh` }
        : { kind, orchestratorId: "main", prompt: "check" };
      const { cwd, modelRef, reasoningEffort, prompt, ...base } = definition({ rrule: null });
      const harness = await makeHarness({
        initialSchedules: [{ ...base, action }],
        startScheduledCodexTurn: async (options) => { callbacks = options; return { threadId: "thread-1", turnId: "turn-1" }; },
        startShellScript: async (_path, options) => { callbacks = options; return { jobId: "job-1" }; },
        voiceContextService: {
          open: async () => ({ logicalConversationId: ID_B }),
          start: async (_request, _state, _approval, hooks) => { callbacks = hooks; hooks.onStarted(); },
        },
      });
      t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
      harness.currentClock.set("2026-08-14T00:00:00.000Z");
      await harness.service.evaluate();
      harness.currentClock.set("2026-08-22T00:00:00.000Z");
      assert.equal((await harness.service.snapshot()).schedules.length, 1, `${kind}: live`);
      if (fails) callbacks.onFailed(Object.assign(new Error("late failure"), { code: "late_failure" }));
      callbacks.onSettled();
      const ended = await harness.service.snapshot();
      if (fails) {
        assert.equal(ended.schedules[0].lastDispatch.status, "failed", kind);
        harness.currentClock.set("2026-09-22T00:00:00.000Z");
        assert.equal((await harness.service.snapshot()).schedules.length, 1);
      } else {
        assert.equal(ended.schedules.length, 0, kind);
        assert.equal(ended.revision, 1);
      }
    }
  }
});

test("expiry keeps failed, skipped, uncertain, unconsumed, recurring and edited reservations", async (t) => {
  const recordedAt = "2026-08-01T00:00:00.000Z";
  const cases = [
    { status: "failed" }, { status: "skipped" }, { status: "failed_uncertain_after_restart" },
    { status: "claimed" }, { status: "fired", rrule: "FREQ=DAILY" },
    { status: "fired", nextOccurrenceAt: "2026-08-14T00:00:00.000Z" },
    { status: "fired", edited: true }, { status: null, enabled: false },
  ];
  const schedules = cases.map((item, index) => definition({
    id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
    rrule: item.rrule || null,
    enabled: item.enabled ?? true,
    startLocal: item.status === null ? "2026-08-14T09:00:00" : "2026-08-01T09:00:00",
  }));
  const runtimes = Object.fromEntries(schedules.map((schedule, index) => {
    const item = cases[index];
    const definitionHash = codexScheduleDefinitionHash(schedule);
    return [schedule.id, { definitionHash, nextOccurrenceAt: item.nextOccurrenceAt || null,
      lastDispatch: item.status === null ? null : {
        occurrenceAt: recordedAt, claimedAt: recordedAt,
        definitionHash: item.edited ? "0".repeat(64) : definitionHash,
        status: item.status, result: item.status === "claimed" ? null : { kind: "llm", threadId: "thread-1", turnId: "turn-1" },
        errorCode: "", errorMessage: "", updatedAt: recordedAt,
      } }];
  }));
  const harness = await makeHarness({
    initialSchedules: schedules,
    initialRuntime: { version: 2, definitionsRevision: 0, updatedAt: recordedAt, runtimes },
  });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.start();
  const snapshot = await harness.service.snapshot();
  assert.equal(snapshot.schedules.length, cases.length);
  assert.equal(snapshot.revision, 0);
  assert.equal(snapshot.schedules[3].lastDispatch.status, "failed_uncertain_after_restart");
});

test("expired reservations participate in revision conflicts and cannot be resurrected by a stale full replacement", async (t) => {
  let settle;
  const harness = await makeHarness({ startScheduledCodexTurn: async ({ onSettled }) => {
    settle = onSettled;
    return { threadId: "thread-1", turnId: "turn-1" };
  } });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition({ rrule: null })] });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  settle();
  const stale = await harness.service.snapshot();
  harness.currentClock.set("2026-08-21T00:00:00.000Z");
  await assert.rejects(harness.service.replaceSchedules({ baseRevision: stale.revision, schedules: [definition({ rrule: null })] }),
    (error) => error instanceof CodexScheduleRevisionConflictError && error.revision === 2);
  const input = { ...definition({ startLocal: "2026-08-22T09:00:00" }) };
  delete input.id;
  const created = await harness.service.createSchedule({ baseRevision: 2, schedule: input }, ID_B);
  assert.equal(created.revision, 3);
  assert.deepEqual((await harness.service.snapshot()).schedules.map((item) => item.id), [ID_B]);
});

test("settlement from an older one-time generation cannot release the live guard of its rearmed schedule", async (t) => {
  const callbacks = [];
  const harness = await makeHarness({ startScheduledCodexTurn: async (options) => {
    callbacks.push(options);
    return { threadId: "thread-1", turnId: `turn-${callbacks.length}` };
  } });
  t.after(() => fs.rm(harness.directory, { recursive: true, force: true }));
  await harness.service.replaceSchedules({ baseRevision: 0, schedules: [definition({ rrule: null })] });
  harness.currentClock.set("2026-08-14T00:00:00.000Z");
  await harness.service.evaluate();
  await harness.service.patchSchedule(ID_A, { baseRevision: 1, patch: { startLocal: "2026-08-15T09:00:00" } });
  harness.currentClock.set("2026-08-15T00:00:00.000Z");
  await harness.service.evaluate();
  harness.currentClock.set("2026-08-23T00:00:00.000Z");
  callbacks[0].onSettled();
  assert.equal((await harness.service.snapshot()).schedules.length, 1);
  harness.service.stop();
  callbacks[1].onSettled();
  assert.deepEqual(await harness.service.snapshot(), { revision: 3, schedules: [] });
  assert.equal(harness.service.timerArmed, false);
});
