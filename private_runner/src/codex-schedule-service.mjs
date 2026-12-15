import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { isShellScriptPath } from "./workspace-files.mjs";

import {
  codexScheduleOccurrenceAfter,
  codexScheduleOccurrenceAtOrBefore,
  normalizeCodexScheduleRrule,
  parseCodexScheduleStartLocal,
  validateCodexScheduleTimeZone,
} from "./codex-schedule-recurrence.mjs";

export const CODEX_SCHEDULE_DEFINITIONS_MAX_BYTES = 8 * 1024 * 1024;
export const CODEX_SCHEDULE_RUNTIME_MAX_BYTES = 512 * 1024;
export const CODEX_SCHEDULE_MAX_COUNT = 100;

const MAX_PROMPT_CHARS = 24_000;
const MAX_THREAD_ID_CHARS = 120;
const MAX_ERROR_CHARS = 1_000;
const MAX_TIMER_DELAY_MS = 60_000;
const CONSUMED_ONE_TIME_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_START_CONCURRENCY = 4;
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max", "ultra"]);
const DISPATCH_STATUSES = new Set([
  "claimed",
  "fired",
  "skipped",
  "failed",
  "failed_uncertain_after_restart",
]);
const DEFINITION_KEYS = new Set([
  "id", "name", "enabled", "startLocal", "timeZone", "rrule", "action",
]);
const LEGACY_DEFINITION_KEYS = new Set([
  "id", "name", "enabled", "startLocal", "timeZone", "rrule",
  "cwd", "modelRef", "reasoningEffort", "prompt", "threadId",
]);
const CREATE_DEFINITION_KEYS = new Set([
  "name", "enabled", "startLocal", "timeZone", "rrule", "action",
]);
const LEGACY_CREATE_DEFINITION_KEYS = new Set(
  [...LEGACY_DEFINITION_KEYS].filter((key) => key !== "id"),
);
const PATCH_DEFINITION_KEYS = new Set([...CREATE_DEFINITION_KEYS, ...LEGACY_CREATE_DEFINITION_KEYS]);

export const CODEX_SCHEDULE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class CodexScheduleStoreUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "CodexScheduleStoreUnavailableError";
    this.code = "CODEX_SCHEDULE_STORE_UNAVAILABLE";
  }
}

export class CodexScheduleRevisionConflictError extends Error {
  constructor(revision) {
    super("Codex schedule revision conflict");
    this.name = "CodexScheduleRevisionConflictError";
    this.code = "CODEX_SCHEDULE_REVISION_CONFLICT";
    this.revision = revision;
  }
}

export class CodexScheduleNotFoundError extends Error {
  constructor() {
    super("Codex schedule was not found");
    this.name = "CodexScheduleNotFoundError";
    this.code = "CODEX_SCHEDULE_NOT_FOUND";
  }
}

export class CodexScheduleIdempotencyConflictError extends Error {
  constructor(id, revision) {
    super("Idempotency key is already used by a different Codex schedule");
    this.name = "CodexScheduleIdempotencyConflictError";
    this.code = "CODEX_SCHEDULE_IDEMPOTENCY_CONFLICT";
    this.id = id;
    this.revision = revision;
  }
}

function errorMessage(error) {
  return String(error instanceof Error ? error.message : error || "unknown error");
}

function iso(date) {
  return new Date(date).toISOString();
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function onlyKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${label}.${key} is not supported`);
  }
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function requireString(value, label) {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}

function validIso(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function codexScheduleDefinitionHash(definition) {
  const action = definition.action || {
    kind: "llm",
    cwd: definition.cwd,
    modelRef: definition.modelRef,
    reasoningEffort: definition.reasoningEffort,
    prompt: definition.prompt,
    threadId: definition.threadId,
  };
  const canonical = {
    id: definition.id,
    enabled: definition.enabled,
    startLocal: definition.startLocal,
    timeZone: definition.timeZone,
    rrule: definition.rrule,
  };
  if (action.kind === "script") {
    canonical.action = { kind: "script", cwd: action.cwd, scriptPath: action.scriptPath };
  } else if (action.kind === "voice") {
    canonical.action = { kind: "voice", orchestratorId: action.orchestratorId, prompt: action.prompt,
      ...(action.systemInstruction ? { systemInstruction: action.systemInstruction } : {}) };
  } else {
    canonical.cwd = action.cwd;
    canonical.modelRef = action.modelRef;
    canonical.reasoningEffort = action.reasoningEffort;
    canonical.prompt = action.prompt;
    const threadId = String(action.threadId || "").trim();
    // Keep version 1 LLM hashes stable so existing runtime history remains attached.
    if (threadId) canonical.threadId = threadId;
  }
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function orchestratorScheduleId(orchestratorId) {
  const hash = createHash("sha256").update(`orchestrator-periodic:${orchestratorId}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function normalizeAction(value, index, parseCodexOptions, strictStoredFields, legacy) {
  const label = `schedules[${index}]`;
  if (legacy) {
    value = {
      kind: "llm",
      cwd: value.cwd,
      modelRef: value.modelRef,
      reasoningEffort: value.reasoningEffort,
      prompt: value.prompt,
      threadId: value.threadId,
    };
  } else {
    value = requireObject(value.action, `${label}.action`);
  }
  const kind = requireString(value.kind, `${label}.action.kind`).trim();
  if (kind === "voice") {
    onlyKeys(value, new Set(["kind", "orchestratorId", "prompt", "systemInstruction"]), `${label}.action`);
    const orchestratorId = requireString(value.orchestratorId, `${label}.action.orchestratorId`).trim();
    if (orchestratorId !== "main" && !CODEX_SCHEDULE_UUID_PATTERN.test(orchestratorId)) {
      throw new Error(`${label}.action.orchestratorId is invalid`);
    }
    const prompt = requireString(value.prompt, `${label}.action.prompt`).trim();
    if (!prompt || prompt.length > MAX_PROMPT_CHARS) throw new Error(`${label}.action.prompt is invalid`);
    if (value.systemInstruction !== undefined && (typeof value.systemInstruction !== "string"
      || value.systemInstruction.length > 4000)) throw new Error(`${label}.action.systemInstruction is invalid`);
    const systemInstruction = value.systemInstruction?.trim();
    return { kind, orchestratorId, prompt, ...(systemInstruction ? { systemInstruction } : {}) };
  }
  const cwd = requireString(value.cwd, `${label}.action.cwd`).trim();
  if (!cwd || cwd.length > 2048) throw new Error(`${label}.action.cwd is invalid`);
  if (kind === "script") {
    onlyKeys(value, new Set(["kind", "cwd", "scriptPath"]), `${label}.action`);
    const scriptPath = requireString(value.scriptPath, `${label}.action.scriptPath`).trim();
    if (!scriptPath || scriptPath.length > 2048 || !isShellScriptPath(scriptPath)) {
      throw new Error(`${label}.action.scriptPath is invalid`);
    }
    return { kind, cwd, scriptPath };
  }
  if (kind !== "llm") throw new Error(`${label}.action.kind is invalid`);
  onlyKeys(value, new Set(["kind", "cwd", "modelRef", "reasoningEffort", "prompt", "threadId"]), `${label}.action`);
  const prompt = requireString(value.prompt, `${label}.action.prompt`).trim();
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) throw new Error(`${label}.action.prompt is invalid`);
  const threadId = value.threadId === null || value.threadId === undefined
    ? null
    : requireString(value.threadId, `${label}.action.threadId`).trim();
  if (threadId !== null && (
    !threadId || threadId.length > MAX_THREAD_ID_CHARS || !/^[A-Za-z0-9._:-]+$/.test(threadId)
  )) {
    throw new Error(`${label}.action.threadId is invalid`);
  }
  const modelRef = requireString(value.modelRef, `${label}.action.modelRef`).trim();
  if (!modelRef) throw new Error(`${label}.action.modelRef is invalid`);
  const reasoningEffort = requireString(
    value.reasoningEffort,
    `${label}.action.reasoningEffort`,
  ).trim().toLowerCase();
  if (!EFFORTS.has(reasoningEffort)) throw new Error(`${label}.action.reasoningEffort is invalid`);
  let options;
  try {
    options = parseCodexOptions(modelRef, reasoningEffort);
  } catch (error) {
    throw new Error(`${label} Codex options are invalid: ${errorMessage(error)}`);
  }
  if (String(options?.reasoningEffort || "") !== reasoningEffort) {
    throw new Error(`${label}.action.reasoningEffort was not preserved`);
  }
  const normalizedModelRef = String(options?.modelInfo?.modelRef || "").trim();
  if (!normalizedModelRef) throw new Error(`${label}.action.modelRef is invalid`);
  if (strictStoredFields && normalizedModelRef !== modelRef) {
    throw new Error(`${label}.action.modelRef is not normalized`);
  }
  return { kind, cwd, modelRef: normalizedModelRef, reasoningEffort, prompt, threadId };
}

function normalizeDefinition(raw, index, parseCodexOptions, strictStoredFields = false, legacy = false) {
  const value = requireObject(raw, `schedules[${index}]`);
  const legacyShape = legacy || (!strictStoredFields && value.action === undefined);
  if (strictStoredFields || value.action?.kind === "voice") {
    onlyKeys(value, legacyShape ? LEGACY_DEFINITION_KEYS : DEFINITION_KEYS, `schedules[${index}]`);
  }
  const id = requireString(value.id, `schedules[${index}].id`).trim();
  if (!CODEX_SCHEDULE_UUID_PATTERN.test(id)) {
    throw new Error(`schedules[${index}].id is invalid`);
  }
  const name = requireString(value.name, `schedules[${index}].name`).trim();
  if (!name || name.length > 100) throw new Error(`schedules[${index}].name is invalid`);
  if (typeof value.enabled !== "boolean") throw new Error(`schedules[${index}].enabled is invalid`);
  const startLocal = parseCodexScheduleStartLocal(
    requireString(value.startLocal, `schedules[${index}].startLocal`),
  ).value;
  const timeZone = validateCodexScheduleTimeZone(
    requireString(value.timeZone, `schedules[${index}].timeZone`),
  );
  const rrule = normalizeCodexScheduleRrule(value.rrule);
  return {
    id,
    name,
    enabled: value.enabled,
    startLocal,
    timeZone,
    rrule,
    action: normalizeAction(value, index, parseCodexOptions, strictStoredFields, legacyShape),
  };
}

async function normalizeDefinitions(raw, {
  parseCodexOptions,
  validateAction,
  strictStoredFields = false,
  legacy = false,
}) {
  if (!Array.isArray(raw)) throw new Error("schedules must be an array");
  if (raw.length > CODEX_SCHEDULE_MAX_COUNT) throw new Error("schedules must contain at most 100 entries");
  const ids = new Set();
  const schedules = raw.map((value, index) => normalizeDefinition(
    value, index, parseCodexOptions, strictStoredFields, legacy,
  ));
  for (const schedule of schedules) {
    if (ids.has(schedule.id)) throw new Error(`duplicate schedule id: ${schedule.id}`);
    ids.add(schedule.id);
    if (validateAction) await validateAction(schedule);
  }
  return schedules;
}

function triggerChanged(left, right) {
  return !left || left.enabled !== right.enabled || left.startLocal !== right.startLocal ||
    left.timeZone !== right.timeZone || left.rrule !== right.rrule;
}

function validateDispatchResult(raw, label) {
  if (raw === null) return null;
  const value = requireObject(raw, label);
  if (value.kind === "llm") {
    onlyKeys(value, new Set(["kind", "threadId", "turnId"]), label);
    const nullableId = (input, idLabel) => input === null
      ? null
      : requireString(input, idLabel).trim();
    const threadId = nullableId(value.threadId, `${label}.threadId`);
    const turnId = nullableId(value.turnId, `${label}.turnId`);
    if ((threadId !== null && !threadId) || (turnId !== null && !turnId) || (!threadId && !turnId)) {
      throw new Error(`${label} must contain at least one LLM ID`);
    }
    return { kind: "llm", threadId, turnId };
  }
  if (value.kind === "script") {
    onlyKeys(value, new Set(["kind", "jobId"]), label);
    const jobId = requireString(value.jobId, `${label}.jobId`).trim();
    if (!jobId) throw new Error(`${label}.jobId is invalid`);
    return { kind: "script", jobId };
  }
  if (value.kind === "voice") {
    onlyKeys(value, new Set(["kind", "orchestratorId", "logicalConversationId", "clientOperationId"]), label);
    const orchestratorId = requireString(value.orchestratorId, `${label}.orchestratorId`).trim();
    const logicalConversationId = requireString(value.logicalConversationId, `${label}.logicalConversationId`).trim();
    const clientOperationId = requireString(value.clientOperationId, `${label}.clientOperationId`).trim();
    if ((orchestratorId !== "main" && !CODEX_SCHEDULE_UUID_PATTERN.test(orchestratorId)) ||
      !CODEX_SCHEDULE_UUID_PATTERN.test(logicalConversationId) || !CODEX_SCHEDULE_UUID_PATTERN.test(clientOperationId)) {
      throw new Error(`${label} voice IDs are invalid`);
    }
    return { kind: "voice", orchestratorId, logicalConversationId, clientOperationId };
  }
  throw new Error(`${label}.kind is invalid`);
}

function validateLastDispatch(raw, label, legacy = false) {
  if (raw === null) return null;
  const value = requireObject(raw, label);
  onlyKeys(value, legacy
    ? new Set([
      "occurrenceAt", "claimedAt", "definitionHash", "status", "threadId", "turnId",
      "errorCode", "errorMessage", "updatedAt",
    ])
    : new Set([
      "occurrenceAt", "claimedAt", "definitionHash", "status", "result",
      "errorCode", "errorMessage", "updatedAt",
    ]), label);
  if (!validIso(value.occurrenceAt) || !validIso(value.claimedAt) || !validIso(value.updatedAt)) {
    throw new Error(`${label} timestamps are invalid`);
  }
  if (!/^[a-f0-9]{64}$/.test(String(value.definitionHash || ""))) {
    throw new Error(`${label}.definitionHash is invalid`);
  }
  if (!DISPATCH_STATUSES.has(value.status)) throw new Error(`${label}.status is invalid`);
  const result = legacy
    ? (value.threadId || value.turnId
      ? validateDispatchResult({ kind: "llm", threadId: value.threadId, turnId: value.turnId }, `${label}.result`)
      : null)
    : validateDispatchResult(value.result, `${label}.result`);
  if (value.status === "fired" && !result) throw new Error(`${label} fired result is required`);
  if (value.status === "fired" && result?.kind === "llm" && (!result.threadId || !result.turnId)) {
    throw new Error(`${label} fired LLM IDs are required`);
  }
  if (value.status === "claimed" && result !== null) throw new Error(`${label} claimed result must be null`);
  if (typeof value.errorCode !== "string" || value.errorCode.length > 200) throw new Error(`${label}.errorCode is invalid`);
  if (typeof value.errorMessage !== "string" || value.errorMessage.length > MAX_ERROR_CHARS) {
    throw new Error(`${label}.errorMessage is invalid`);
  }
  return {
    occurrenceAt: value.occurrenceAt,
    claimedAt: value.claimedAt,
    definitionHash: value.definitionHash,
    status: value.status,
    result,
    errorCode: value.errorCode,
    errorMessage: value.errorMessage,
    updatedAt: value.updatedAt,
  };
}

function validateRuntime(raw, definitions, allowDefinitionMismatch = false) {
  const root = requireObject(raw, "runtime store");
  onlyKeys(root, new Set(["version", "definitionsRevision", "runtimes", "updatedAt"]), "runtime store");
  if (![1, 2].includes(root.version) || !Number.isInteger(root.definitionsRevision) || root.definitionsRevision < 0) {
    throw new Error("runtime store header is invalid");
  }
  if (!validIso(root.updatedAt)) throw new Error("runtime store updatedAt is invalid");
  const runtimes = requireObject(root.runtimes, "runtime store.runtimes");
  const definitionIds = new Set(definitions.map((definition) => definition.id));
  const definitionsById = new Map(definitions.map((definition) => [definition.id, definition]));
  const runtimeIds = Object.keys(runtimes);
  if (!allowDefinitionMismatch && (
    runtimeIds.length !== definitionIds.size || runtimeIds.some((id) => !definitionIds.has(id))
  )) {
    throw new Error("runtime schedules do not match definitions");
  }
  for (const id of runtimeIds) {
    const label = `runtimes.${id}`;
    const value = requireObject(runtimes[id], label);
    onlyKeys(value, new Set(["definitionHash", "nextOccurrenceAt", "lastDispatch"]), label);
    if (!/^[a-f0-9]{64}$/.test(String(value.definitionHash || ""))) throw new Error(`${label}.definitionHash is invalid`);
    if (!allowDefinitionMismatch &&
      value.definitionHash !== codexScheduleDefinitionHash(definitionsById.get(id))) {
      throw new Error(`${label}.definitionHash does not match its definition`);
    }
    if (value.nextOccurrenceAt !== null && !validIso(value.nextOccurrenceAt)) {
      throw new Error(`${label}.nextOccurrenceAt is invalid`);
    }
    value.lastDispatch = validateLastDispatch(value.lastDispatch, `${label}.lastDispatch`, root.version === 1);
  }
  return { ...clone(root), version: 2 };
}

function buildSnapshot(definitions, runtimeStore) {
  return {
    revision: runtimeStore.definitionsRevision,
    schedules: definitions.map((definition) => ({
      ...clone(definition),
      nextOccurrenceAt: runtimeStore.runtimes[definition.id]?.nextOccurrenceAt ?? null,
      lastDispatch: clone(runtimeStore.runtimes[definition.id]?.lastDispatch ?? null),
    })),
  };
}

export function createCodexScheduleService({
  definitionsPath,
  runtimePath,
  parseCodexOptions,
  validateCwd,
  validateSessionCwd,
  validateLlmOptions,
  onExecutionFailed,
  validateShellScript,
  startScheduledCodexTurn,
  startShellScript,
  voiceContextService,
  onVoiceApproval,
  now = () => new Date(),
  scheduleTimer = (callback, delay) => setTimeout(callback, delay),
  clearTimer = (timer) => clearTimeout(timer),
  fileSystem = fs,
}) {
  let loaded = false;
  let unavailable = null;
  let definitionsStore = null;
  let runtimeStore = null;
  let mutationQueue = Promise.resolve();
  const manualRuns = new Map();
  let manualStopped = false;
  let timer = null;
  const queuedIds = [];
  const queuedIdSet = new Set();
  let activeStarts = 0;
  const idleWaiters = new Set();
  const activeOneTimeDispatches = new Map();

  async function validateActionTarget(schedule) {
    const action = schedule.action;
    // Deleted targets remain editable and fail only when dispatched.
    if (action.kind === "voice") return;
    await validateCwd(action.cwd);
    if (action.kind === "llm" && action.threadId && validateSessionCwd) {
      await validateSessionCwd(action);
    }
    if (action.kind === "llm" && validateLlmOptions) {
      const previous = definitionsStore.schedules.find((item) => item.id === schedule.id);
      // Existing unsupported models can still be disabled without changing their action.
      if (schedule.enabled || !previous || JSON.stringify(previous.action) !== JSON.stringify(action)) {
        await validateLlmOptions(action);
      }
    }
    if (action.kind === "script") {
      await validateShellScript(action.scriptPath, {
        allowExternal: true,
        allowedRoot: action.cwd,
      });
    }
  }

  function storeError(context, error) {
    const failure = error instanceof CodexScheduleStoreUnavailableError
      ? error
      : new CodexScheduleStoreUnavailableError(`${context}: ${errorMessage(error)}`);
    unavailable = failure;
    return failure;
  }

  async function readStore(filePath, maxBytes) {
    const stat = await fileSystem.stat(filePath);
    if (stat.size > maxBytes) throw new Error(`${path.basename(filePath)} exceeds its size limit`);
    return JSON.parse(await fileSystem.readFile(filePath, "utf8"));
  }

  function encoded(value, maxBytes, label) {
    const text = `${JSON.stringify(value, null, 2)}\n`;
    if (Buffer.byteLength(text) > maxBytes) throw new Error(`${label} exceeds its size limit`);
    return text;
  }

  async function writeTemporary(filePath, text) {
    await fileSystem.mkdir(path.dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    await fileSystem.writeFile(temporaryPath, text, "utf8");
    return temporaryPath;
  }

  async function persistRuntime(nextRuntime = runtimeStore) {
    nextRuntime.updatedAt = iso(now());
    let temporaryPath;
    try {
      temporaryPath = await writeTemporary(
        runtimePath,
        encoded(nextRuntime, CODEX_SCHEDULE_RUNTIME_MAX_BYTES, "runtime store"),
      );
      await fileSystem.rename(temporaryPath, runtimePath);
      temporaryPath = null;
    } catch (error) {
      if (temporaryPath) await fileSystem.unlink(temporaryPath).catch(() => {});
      throw storeError("failed to persist Codex schedule runtime", error);
    }
  }

  async function persistBoth(definitionsText, runtimeText) {
    let definitionsTemporaryPath;
    let runtimeTemporaryPath;
    try {
      definitionsTemporaryPath = await writeTemporary(definitionsPath, definitionsText);
      runtimeTemporaryPath = await writeTemporary(runtimePath, runtimeText);
      await fileSystem.rename(definitionsTemporaryPath, definitionsPath);
      definitionsTemporaryPath = null;
      await fileSystem.rename(runtimeTemporaryPath, runtimePath);
      runtimeTemporaryPath = null;
    } catch (error) {
      for (const temporaryPath of [definitionsTemporaryPath, runtimeTemporaryPath]) {
        if (temporaryPath) await fileSystem.unlink(temporaryPath).catch(() => {});
      }
      throw storeError("failed to persist Codex schedules", error);
    }
  }

  function rebuildRuntime(definitions, revision, at, previous = null) {
    const runtimes = {};
    for (const definition of definitions) {
      const definitionHash = codexScheduleDefinitionHash(definition);
      const previousRuntime = previous?.runtimes?.[definition.id];
      const preservedDispatch = previousRuntime?.definitionHash === definitionHash &&
        previousRuntime?.lastDispatch?.definitionHash === definitionHash
        ? clone(previousRuntime.lastDispatch)
        : null;
      runtimes[definition.id] = {
        definitionHash,
        nextOccurrenceAt: definition.enabled
          ? codexScheduleOccurrenceAfter(definition, at, false)
          : null,
        lastDispatch: preservedDispatch,
      };
    }
    return { version: 2, definitionsRevision: revision, runtimes, updatedAt: iso(at) };
  }

  async function load() {
    if (unavailable) throw unavailable;
    if (loaded) return;
    let definitionsRaw;
    let runtimeRaw;
    let definitionsMissing = false;
    let runtimeMissing = false;
    try {
      try {
        definitionsRaw = await readStore(definitionsPath, CODEX_SCHEDULE_DEFINITIONS_MAX_BYTES);
      } catch (error) {
        if (error?.code === "ENOENT") definitionsMissing = true;
        else throw error;
      }
      try {
        runtimeRaw = await readStore(runtimePath, CODEX_SCHEDULE_RUNTIME_MAX_BYTES);
      } catch (error) {
        if (error?.code === "ENOENT") runtimeMissing = true;
        else throw error;
      }
      if (definitionsMissing && !runtimeMissing) throw new Error("definitions store is missing while runtime exists");
      if (definitionsMissing && runtimeMissing) {
        const at = now();
        definitionsStore = { version: 2, revision: 0, schedules: [], updatedAt: iso(at) };
        runtimeStore = { version: 2, definitionsRevision: 0, runtimes: {}, updatedAt: iso(at) };
        const definitionsText = encoded(
          definitionsStore,
          CODEX_SCHEDULE_DEFINITIONS_MAX_BYTES,
          "definitions store",
        );
        const runtimeText = encoded(runtimeStore, CODEX_SCHEDULE_RUNTIME_MAX_BYTES, "runtime store");
        await persistBoth(definitionsText, runtimeText);
        loaded = true;
        return;
      }

      const root = requireObject(definitionsRaw, "definitions store");
      onlyKeys(root, new Set(["version", "revision", "schedules", "updatedAt"]), "definitions store");
      if (![1, 2].includes(root.version) || !Number.isInteger(root.revision) || root.revision < 0 || !validIso(root.updatedAt)) {
        throw new Error("definitions store header is invalid");
      }
      const schedules = await normalizeDefinitions(root.schedules, {
        parseCodexOptions,
        strictStoredFields: true,
        legacy: root.version === 1,
      });
      definitionsStore = { ...clone(root), version: 2, schedules };
      if (runtimeMissing) {
        runtimeStore = rebuildRuntime(schedules, root.revision, now());
        if (root.version === 2) await persistRuntime(runtimeStore);
      } else {
        const parsedRuntime = validateRuntime(
          runtimeRaw,
          schedules,
          runtimeRaw?.definitionsRevision !== root.revision,
        );
        if (parsedRuntime.definitionsRevision !== root.revision) {
          runtimeStore = rebuildRuntime(schedules, root.revision, now(), parsedRuntime);
          await persistRuntime(runtimeStore);
        } else {
          runtimeStore = parsedRuntime;
        }
      }
      if (root.version === 1 || runtimeRaw?.version === 1) {
        const updatedAt = iso(now());
        definitionsStore.updatedAt = updatedAt;
        runtimeStore.updatedAt = updatedAt;
        await persistBoth(
          encoded(definitionsStore, CODEX_SCHEDULE_DEFINITIONS_MAX_BYTES, "definitions store"),
          encoded(runtimeStore, CODEX_SCHEDULE_RUNTIME_MAX_BYTES, "runtime store"),
        );
      }
      loaded = true;
    } catch (error) {
      throw storeError("failed to load Codex schedules", error);
    }
  }

  function serialize(operation) {
    const result = mutationQueue.then(async () => {
      await load();
      if (unavailable) throw unavailable;
      await pruneConsumedSchedules();
      return operation();
    });
    mutationQueue = result.catch(() => {});
    return result;
  }

  function notifyIdle() {
    if (queuedIds.length > 0 || activeStarts > 0) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  }

  function whenIdle() {
    if (queuedIds.length === 0 && activeStarts === 0) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.add(resolve));
  }

  function clearArmedTimer() {
    if (!timer) return;
    clearTimer(timer);
    timer = null;
  }

  function consumedScheduleExpiresAt(definition) {
    const runtime = runtimeStore.runtimes[definition.id];
    const dispatch = runtime?.lastDispatch;
    if (definition.rrule !== null || runtime?.nextOccurrenceAt !== null || dispatch?.status !== "fired"
      || dispatch.definitionHash !== runtime.definitionHash) return null;
    const active = activeOneTimeDispatches.get(definition.id);
    if (active?.definitionHash === dispatch.definitionHash && active.occurrenceAt === dispatch.occurrenceAt) return null;
    // This expires the consumed reservation, not the session/job or its execution history.
    return Date.parse(dispatch.updatedAt) + CONSUMED_ONE_TIME_RETENTION_MS;
  }

  async function pruneConsumedSchedules() {
    const at = now();
    const schedules = definitionsStore.schedules.filter((definition) => {
      const expiresAt = consumedScheduleExpiresAt(definition);
      return expiresAt === null || expiresAt > at.getTime();
    });
    if (schedules.length !== definitionsStore.schedules.length) await commitNormalizedDefinitions(schedules, at);
  }

  function armTimer() {
    clearArmedTimer();
    if (!loaded || unavailable || manualStopped) return;
    let earliest = Infinity;
    const nowMs = now().getTime();
    for (const definition of definitionsStore.schedules) {
      earliest = Math.min(earliest, consumedScheduleExpiresAt(definition) ?? Infinity);
      if (!definition.enabled) continue;
      const nextMs = Date.parse(runtimeStore.runtimes[definition.id]?.nextOccurrenceAt || "");
      if (queuedIdSet.has(definition.id) && nextMs <= nowMs) continue;
      if (Number.isFinite(nextMs)) earliest = Math.min(earliest, nextMs);
    }
    if (!Number.isFinite(earliest)) return;
    const delay = Math.max(0, Math.min(MAX_TIMER_DELAY_MS, earliest - nowMs));
    timer = scheduleTimer(() => {
      timer = null;
      void evaluate().catch(() => {});
    }, delay);
    timer?.unref?.();
  }

  async function claimSchedule(id) {
    return serialize(async () => {
      const definition = definitionsStore.schedules.find((item) => item.id === id);
      const runtime = runtimeStore.runtimes[id];
      const at = now();
      if (!definition?.enabled || !runtime?.nextOccurrenceAt) return null;
      if (Date.parse(runtime.nextOccurrenceAt) > at.getTime()) return null;
      const occurrenceAt = definition.rrule
        ? codexScheduleOccurrenceAtOrBefore(definition, at)
        : runtime.nextOccurrenceAt;
      if (!occurrenceAt || Date.parse(occurrenceAt) < Date.parse(runtime.nextOccurrenceAt)) return null;
      const definitionHash = codexScheduleDefinitionHash(definition);
      runtime.definitionHash = definitionHash;
      runtime.nextOccurrenceAt = definition.rrule
        ? codexScheduleOccurrenceAfter(definition, at, false)
        : null;
      runtime.lastDispatch = {
        occurrenceAt,
        claimedAt: iso(at),
        definitionHash,
        status: "claimed",
        result: null,
        errorCode: "",
        errorMessage: "",
        updatedAt: iso(at),
      };
      await persistRuntime();
      return { definition: clone(definition), occurrenceAt, definitionHash };
    });
  }

  async function finishDispatch(claim, result, failure, skipped = false) {
    return await serialize(async () => {
      const runtime = runtimeStore.runtimes[claim.definition.id];
      const dispatch = runtime?.lastDispatch;
      if (!dispatch || dispatch.occurrenceAt !== claim.occurrenceAt ||
        dispatch.definitionHash !== claim.definitionHash ||
        (dispatch.status !== "claimed" && !(failure && dispatch.status === "fired"))) return;
      if (failure) {
        dispatch.status = skipped ? "skipped" : "failed";
        dispatch.errorCode = String(failure.code || "schedule_dispatch_failed").slice(0, 200);
        dispatch.errorMessage = errorMessage(failure).slice(0, MAX_ERROR_CHARS);
        // A native failure can race with recording the successful start.
        if (!dispatch.result && result?.threadId && result?.turnId && claim.definition.action.kind === "llm") {
          dispatch.result = { kind: "llm", threadId: result.threadId, turnId: result.turnId };
        } else if (!dispatch.result && result?.jobId && claim.definition.action.kind === "script") {
          dispatch.result = { kind: "script", jobId: result.jobId };
        } else if (!dispatch.result && result?.logicalConversationId && claim.definition.action.kind === "voice") {
          dispatch.result = { kind: "voice", orchestratorId: result.orchestratorId,
            logicalConversationId: result.logicalConversationId, clientOperationId: result.clientOperationId };
        }
      } else {
        if (claim.definition.action.kind === "voice") {
          const { orchestratorId, logicalConversationId, clientOperationId } = result || {};
          if (!orchestratorId || !logicalConversationId || !clientOperationId) {
            dispatch.status = "failed";
            dispatch.errorCode = "voice_start_ids_missing";
            dispatch.errorMessage = "Voice turn start did not return conversation and operation IDs";
          } else {
            dispatch.status = "fired";
            dispatch.result = { kind: "voice", orchestratorId, logicalConversationId, clientOperationId };
            dispatch.errorCode = "";
            dispatch.errorMessage = "";
          }
        } else if (claim.definition.action.kind === "script") {
          const jobId = String(result?.jobId || "").trim();
          if (!jobId) {
            dispatch.status = "failed";
            dispatch.errorCode = "script_start_job_id_missing";
            dispatch.errorMessage = "Script start did not return a job ID";
          } else {
            dispatch.status = "fired";
            dispatch.result = { kind: "script", jobId };
            dispatch.errorCode = "";
            dispatch.errorMessage = "";
          }
        } else {
          const threadId = String(result?.threadId || "").trim();
          const turnId = String(result?.turnId || "").trim();
          if (!threadId || !turnId) {
            dispatch.status = "failed";
            dispatch.errorCode = "codex_start_ids_missing";
            dispatch.errorMessage = "Codex turn start did not return thread and turn IDs";
          } else {
            dispatch.status = "fired";
            dispatch.result = { kind: "llm", threadId, turnId };
            dispatch.errorCode = "";
            dispatch.errorMessage = "";
          }
        }
      }
      dispatch.updatedAt = iso(now());
      await persistRuntime();
      return clone(dispatch);
    });
  }

  function startScheduledVoiceTurn(action, opened, clientOperationId, notify, hooks) {
    return voiceContextService.start({ operationId: clientOperationId, payload: {
      orchestratorId: action.orchestratorId, backendId: "codex",
      logicalConversationId: opened.logicalConversationId, clientOperationId,
      input: { blocks: [{ type: "text", text: action.prompt }] },
      ...(action.systemInstruction ? { additionalInstructions: action.systemInstruction } : {}),
    } }, notify, (request, signal) => onVoiceApproval(clientOperationId, action.orchestratorId, request, signal),
    { ...hooks, source: "scheduled" });
  }

  async function runQueued(id) {
    let claim = null;
    let result = null;
    let failure = null;
    let failureReported = false;
    const reportFailure = async (error) => {
      if (!claim || failureReported) return;
      failureReported = true;
      try {
        await finishDispatch(claim, result, error);
      } finally {
        const warnNotificationError = (notificationError) => {
          console.warn(`[schedule] failure notification failed: ${errorMessage(notificationError)}`);
        };
        try {
          Promise.resolve(onExecutionFailed?.({
            schedule: claim.definition,
            occurrenceAt: claim.occurrenceAt,
            result,
            errorCode: String(error?.code || "schedule_dispatch_failed").slice(0, 200),
            errorMessage: errorMessage(error).slice(0, MAX_ERROR_CHARS),
          })).catch(warnNotificationError);
        } catch (notificationError) {
          warnNotificationError(notificationError);
        }
      }
    };
    const onSettled = () => {
      if (claim?.definition.rrule !== null) return;
      void serialize(async () => {
        if (activeOneTimeDispatches.get(id) === claim) activeOneTimeDispatches.delete(id);
        await pruneConsumedSchedules();
        armTimer();
      }).catch((error) => {
        console.warn(`[schedule] recording settled execution failed: ${errorMessage(error)}`);
      });
    };
    const onFailed = (error, failedResult) => {
      if (failedResult) result = failedResult;
      void reportFailure(error).catch((failureError) => {
        console.warn(`[schedule] recording execution failure failed: ${errorMessage(failureError)}`);
      });
    };
    try {
      claim = await claimSchedule(id);
      if (!claim) return;
      if (claim.definition.rrule === null) activeOneTimeDispatches.set(id, claim);
      const action = claim.definition.action;
      if (action.kind !== "voice") {
        try { await validateCwd(action.cwd); }
        catch (error) { throw Object.assign(new Error(errorMessage(error)), { code: "cwd_unavailable" }); }
      }
      if (action.kind === "voice") {
        let opened;
        try { opened = await voiceContextService.open(action.orchestratorId); }
        catch (error) {
          if (error?.code !== "not_found") throw error;
          // Only a definitive owner-registry absence disables its timers. Native/store failures do not.
          const { orchestrators } = await voiceContextService.list();
          if (orchestrators.some((item) => item.id === action.orchestratorId)) throw error;
          await serialize(async () => {
            const next = definitionsStore.schedules.map((item) => item.action.kind === "voice"
              && item.action.orchestratorId === action.orchestratorId && item.enabled ? { ...item, enabled: false } : item);
            if (next.some((item, index) => item !== definitionsStore.schedules[index])) await commitNormalizedDefinitions(next, now());
          });
          throw Object.assign(new Error("Deleted orchestrator schedules were disabled; their settings are retained"), { code: "orchestrator_removed" });
        }
        const clientOperationId = randomUUID();
        const voiceResult = { orchestratorId: action.orchestratorId,
          logicalConversationId: opened.logicalConversationId, clientOperationId };
        await new Promise((resolve, reject) => {
          let started = false;
          void startScheduledVoiceTurn(action, opened, clientOperationId, (state) => {
            if (!started) reject(Object.assign(new Error("Voice turn ended before it started"), { code: state.code || "turn_failed" }));
          }, {
            onStarted: () => { result = voiceResult; started = true; resolve(); },
            onFailed: (error) => { if (started) onFailed(error); else reject(error); },
            onSettled: () => {
              if (!started) reject(new Error("Voice turn ended before it started"));
              onSettled();
            },
          }).then((state) => {
            if (!started && state?.status === "confirmation_required") {
              reject(Object.assign(new Error("Voice reset confirmation is awaiting a decision"), { code: "voice_context_reset_required" }));
            }
          }).catch(reject);
        });
      } else if (action.kind === "script") {
        await validateShellScript(action.scriptPath, {
          allowExternal: true,
          allowedRoot: action.cwd,
        });
        result = await startShellScript(action.scriptPath, {
          onFailed,
          onSettled,
          allowExternal: true,
          allowedRoot: action.cwd,
        });
      } else {
        let options;
        try {
          options = parseCodexOptions(action.modelRef, action.reasoningEffort);
        } catch (error) {
          const failure = new Error(errorMessage(error));
          failure.code = "codex_options_invalid";
          throw failure;
        }
        if (String(options?.reasoningEffort || "") !== action.reasoningEffort) {
          const error = new Error("reasoning effort is no longer available");
          error.code = "codex_options_invalid";
          throw error;
        }
        result = await startScheduledCodexTurn({
          inputText: action.prompt,
          cwd: action.cwd,
          model: options.modelInfo.model,
          effort: action.reasoningEffort,
          threadId: action.threadId || "",
          clientOperationId: `codex_schedule:${claim.definition.id}:${claim.occurrenceAt}`,
          onFailed,
          onSettled,
        });
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error(errorMessage(error));
    }
    if (!claim) return;
    if (failure) onSettled();
    if (failure && claim.definition.action.kind === "voice"
      && ["session_busy", "voice_context_reset_required", "orchestrator_removed"].includes(failure.code)) {
      await finishDispatch(claim, null, failure, true);
    } else if (failure) await reportFailure(failure);
    else {
      const dispatch = await finishDispatch(claim, result, null);
      if (dispatch?.status === "failed") {
        await reportFailure(Object.assign(new Error(dispatch.errorMessage), { code: dispatch.errorCode }));
      }
    }
  }

  function pump() {
    while (activeStarts < MAX_START_CONCURRENCY && queuedIds.length > 0) {
      const id = queuedIds.shift();
      activeStarts += 1;
      void runQueued(id).catch(() => {}).finally(() => {
        queuedIdSet.delete(id);
        activeStarts -= 1;
        pump();
        notifyIdle();
        armTimer();
      });
    }
    notifyIdle();
  }

  async function evaluate() {
    const dueIds = await serialize(async () => {
      const atMs = now().getTime();
      return definitionsStore.schedules
        .filter((definition) => definition.enabled &&
          Date.parse(runtimeStore.runtimes[definition.id]?.nextOccurrenceAt || "") <= atMs)
        .map((definition) => definition.id);
    });
    for (const id of dueIds) {
      if (queuedIdSet.has(id)) continue;
      queuedIdSet.add(id);
      queuedIds.push(id);
    }
    pump();
    armTimer();
    await whenIdle();
  }

  async function snapshot() {
    return serialize(async () => buildSnapshot(definitionsStore.schedules, runtimeStore));
  }

  async function summary() {
    return serialize(async () => ({ scheduledThreads: definitionsStore.schedules.flatMap((definition) => {
      const nextOccurrenceAt = runtimeStore.runtimes[definition.id]?.nextOccurrenceAt;
      return definition.enabled && definition.action.kind === "llm" && definition.action.threadId && nextOccurrenceAt
        ? [{ threadId: definition.action.threadId, nextOccurrenceAt }] : [];
    }) }));
  }

  async function requireOrchestrator(id) {
    if (id !== "main" && !CODEX_SCHEDULE_UUID_PATTERN.test(id)) throw new Error("Invalid orchestrator ID");
    const owner = (await voiceContextService.list()).orchestrators.find((item) => item.id === id);
    if (!owner) throw Object.assign(new Error("Orchestrator was not found"), { code: "orchestrator_not_found" });
    return owner;
  }

  function orchestratorRecords(id) {
    const records = definitionsStore.schedules.filter((item) => item.action.kind === "voice" && item.action.orchestratorId === id);
    const active = records.filter((item) => item.enabled).sort((left, right) =>
      (runtimeStore.runtimes[left.id]?.nextOccurrenceAt || "~").localeCompare(runtimeStore.runtimes[right.id]?.nextOccurrenceAt || "~"));
    const source = active[0] || records[0];
    return { records, legacy: records.filter((item) => item !== source), source };
  }

  function orchestratorSnapshot(id) {
    const { legacy, source, records } = orchestratorRecords(id);
    const interval = source?.rrule?.match(/^FREQ=MINUTELY;INTERVAL=(\d+)$/);
    const runtime = source && runtimeStore.runtimes[source.id];
    const trigger = !source || interval ? { kind: "interval", minutes: interval ? Number(interval[1]) : 60 }
      : { kind: "calendar", startLocal: source.startLocal, timeZone: source.timeZone, rrule: source.rrule };
    return { orchestratorId: id, revision: definitionsStore.revision,
      settings: { enabled: records.some((item) => item.enabled), trigger,
        prompt: source?.action.prompt || "学習した内容と最近の会話から、今やると役立つことを考えて提案してください。",
        systemInstruction: source?.action.systemInstruction || "" },
      nextOccurrenceAt: source?.enabled ? runtime?.nextOccurrenceAt || null : null,
      lastDispatch: clone(runtime?.lastDispatch || null),
      legacyScheduleCount: legacy.length, legacyEnabledCount: legacy.filter((item) => item.enabled).length };
  }

  function requireOwnerScheduleApi() {
    throw Object.assign(new Error("Use list and update the existing orchestrator schedule by its ID, or use orchestrator-get / orchestrator-set (--help). Bulk changes and changing an execution target are not supported."),
      { code: "orchestrator_schedule_api_required" });
  }

  async function commitOrchestratorDefinition(definition, at) {
    const next = definitionsStore.schedules.map((item) => {
      if (item.id === definition.id) return definition;
      return item.action.kind === "voice" && item.action.orchestratorId === definition.action.orchestratorId && item.enabled
        ? { ...item, enabled: false } : item;
    });
    const first = next.findIndex((item) => item.action.kind === "voice" && item.action.orchestratorId === definition.action.orchestratorId);
    const edited = next.findIndex((item) => item.id === definition.id);
    if (edited < 0) next.push(definition);
    else if (first !== edited) { next.splice(edited, 1); next.splice(first, 0, definition); }
    return JSON.stringify(next) === JSON.stringify(definitionsStore.schedules)
      ? buildSnapshot(definitionsStore.schedules, runtimeStore) : commitNormalizedDefinitions(next, at);
  }

  async function getOrchestratorSchedule(id) {
    return serialize(async () => { await requireOrchestrator(id); return orchestratorSnapshot(id); });
  }

  function manualState(entry, state) {
    if (state.status === "confirmation_required") {
      manualFailure(entry, { code: "voice_context_reset_required", message: "Voice reset confirmation is awaiting a user decision" });
      return;
    }
    const status = state.status === "preflight_failed" ? "failed" : state.status;
    if (status === "accepted" && !["queued", "accepted"].includes(entry.result.status)) return;
    if (status === "running" && !["queued", "accepted", "running"].includes(entry.result.status)) return;
    if (status === "started" && !["queued", "accepted", "running", "started"].includes(entry.result.status)) return;
    entry.result = { ...entry.result, status,
      ...(state.logicalConversationId ? { logicalConversationId: state.logicalConversationId } : {}),
      ...(typeof state.text === "string" ? { text: state.text } : {}),
      ...(state.code ? { errorCode: state.code } : {}) };
  }

  function manualFailure(entry, error) {
    entry.result = { ...entry.result,
      status: ["session_busy", "voice_context_reset_required"].includes(error.code) ? "skipped" : "failed",
      errorCode: String(error.code || "schedule_dispatch_failed").slice(0, 200),
      errorMessage: errorMessage(error).slice(0, MAX_ERROR_CHARS) };
  }

  async function refreshManualRun(entry) {
    const opened = await voiceContextService.open(entry.result.orchestratorId);
    const state = await voiceContextService.status(entry.result.orchestratorId, opened.logicalConversationId, entry.result.requestId);
    if (state.source !== "scheduled") throw Object.assign(new Error("Request ID belongs to a user turn"), { code: "operation_conflict" });
    manualState(entry, state);
    return clone(entry.result);
  }

  async function dispatchManualRun(entry) {
    if (manualStopped || entry.result.status !== "queued" || manualRuns.get(entry.result.orchestratorId) !== entry) return clone(entry.result);
    try {
      await requireOrchestrator(entry.result.orchestratorId);
      const opened = await voiceContextService.open(entry.result.orchestratorId);
      entry.result.logicalConversationId = opened.logicalConversationId;
      if (manualStopped || entry.result.status !== "queued" || manualRuns.get(entry.result.orchestratorId) !== entry) return clone(entry.result);
      const state = await startScheduledVoiceTurn(entry.definition.action, opened, entry.result.requestId,
        (state) => manualState(entry, state), {
          onAccepted: () => manualState(entry, { status: "accepted" }),
          onStarted: () => manualState(entry, { status: "started" }),
          onFailed: (error) => manualFailure(entry, error),
          onSettled: () => { void refreshManualRun(entry).catch((error) => manualFailure(entry, error)); },
        });
      manualState(entry, state);
    } catch (error) { manualFailure(entry, error); if (error.code === "operation_conflict") throw error; }
    return clone(entry.result);
  }

  async function runOrchestratorSchedule(id, payload) {
    const entry = await serialize(async () => {
      await requireOrchestrator(id);
      const body = requireObject(payload, "request");
      onlyKeys(body, new Set(["baseRevision", "requestId"]), "request");
      if (!Number.isInteger(body.baseRevision) || body.baseRevision < 0) throw new Error("Invalid baseRevision");
      if (typeof body.requestId !== "string" || !CODEX_SCHEDULE_UUID_PATTERN.test(body.requestId)) throw new Error("requestId must be a UUID");
      const previous = manualRuns.get(id);
      if (previous?.result.requestId === body.requestId) {
        if (previous.requestedRevision !== body.baseRevision) throw Object.assign(new Error("Request ID was already used with a different revision"), { code: "operation_conflict" });
        if (previous.result.errorCode === "operation_conflict") throw Object.assign(new Error("Request ID belongs to another operation"), { code: "operation_conflict" });
        return { replay: previous };
      }
      if (previous && ["queued", "accepted", "running", "started"].includes(previous.result.status)) {
        throw Object.assign(new Error("An immediate run is already pending; check its status first"), { code: "orchestrator_run_pending" });
      }
      if (manualStopped) throw Object.assign(new Error("Scheduler is stopped"), { code: "orchestrator_run_stopped" });
      if (body.baseRevision !== definitionsStore.revision) throw new CodexScheduleRevisionConflictError(definitionsStore.revision);
      const { source } = orchestratorRecords(id);
      if (!source) throw Object.assign(new Error("Save the orchestrator schedule before running it"), { code: "orchestrator_schedule_not_configured" });
      for (const [owner, run] of manualRuns) {
        if (!["queued", "accepted", "running", "started"].includes(run.result.status) && !definitionsStore.schedules.some((item) =>
          item.action.kind === "voice" && item.action.orchestratorId === owner)) manualRuns.delete(owner);
      }
      const next = { definition: clone(source), requestedRevision: body.baseRevision, result: { orchestratorId: id, requestId: body.requestId,
        clientOperationId: body.requestId, scheduleId: source.id, configurationRevision: definitionsStore.revision,
        status: "queued" } };
      manualRuns.set(id, next);
      return next;
    });
    if (entry.replay) {
      if (["accepted", "running", "started"].includes(entry.replay.result.status)) {
        return refreshManualRun(entry.replay).catch(() => clone(entry.replay.result));
      }
      return clone(entry.replay.result);
    }
    try {
      const opened = await voiceContextService.open(id);
      try {
        const state = await voiceContextService.status(id, opened.logicalConversationId, entry.result.requestId);
        if (state.source !== "scheduled") throw Object.assign(new Error("Request ID belongs to a user turn"), { code: "operation_conflict" });
        entry.result = { orchestratorId: id, requestId: entry.result.requestId, clientOperationId: entry.result.requestId,
          status: "queued", recovered: true };
        manualState(entry, state);
        return clone(entry.result);
      } catch (error) { if (error.code !== "not_found") throw error; }
      const queued = await voiceContextService.afterCurrentTurn(id,
        () => dispatchManualRun(entry).catch((error) => manualFailure(entry, error)));
      if (queued && entry.result.status === "queued") entry.result.queueReason = "current_turn";
      return queued ? clone(entry.result) : await dispatchManualRun(entry);
    } catch (error) {
      manualFailure(entry, error);
      if (error.code === "operation_conflict") throw error;
      return clone(entry.result);
    }
  }

  async function getOrchestratorScheduleRun(id, requestId) {
    if (!CODEX_SCHEDULE_UUID_PATTERN.test(String(requestId || ""))) throw new Error("requestId must be a UUID");
    await serialize(async () => { await requireOrchestrator(id); });
    const entry = manualRuns.get(id);
    if (entry?.result.requestId === requestId) {
      if (["accepted", "running", "started"].includes(entry.result.status)) return refreshManualRun(entry);
      return clone(entry.result);
    }
    const recovered = { result: { orchestratorId: id, requestId, clientOperationId: requestId, status: "queued", recovered: true } };
    try { return await refreshManualRun(recovered); }
    catch (error) {
      if (error.code === "not_found") throw Object.assign(new Error("Run is unknown or was queued before a Runner restart; it was not retried automatically"),
        { code: "orchestrator_run_not_found" });
      throw error;
    }
  }

  async function saveOrchestratorSchedule(id, payload) {
    const result = await serialize(async () => {
      await requireOrchestrator(id);
      const body = requireObject(payload, "request");
      onlyKeys(body, new Set(["baseRevision", "settings"]), "request");
      if (!Number.isInteger(body.baseRevision) || body.baseRevision < 0) throw new Error("Invalid baseRevision");
      if (body.baseRevision !== definitionsStore.revision) throw new CodexScheduleRevisionConflictError(definitionsStore.revision);
      const settings = requireObject(body.settings, "settings");
      onlyKeys(settings, new Set(["enabled", "trigger", "prompt", "systemInstruction"]), "settings");
      if (typeof settings.enabled !== "boolean") throw new Error("settings.enabled must be a boolean");
      const trigger = requireObject(settings.trigger, "settings.trigger");
      if (trigger.kind === "interval") {
        onlyKeys(trigger, new Set(["kind", "minutes"]), "settings.trigger");
        if (!Number.isInteger(trigger.minutes) || trigger.minutes < 1 || trigger.minutes > 10080) {
          throw new Error("settings.trigger.minutes must be an integer from 1 to 10080");
        }
      } else if (trigger.kind === "calendar") {
        onlyKeys(trigger, new Set(["kind", "startLocal", "timeZone", "rrule"]), "settings.trigger");
        parseCodexScheduleStartLocal(trigger.startLocal);
        validateCodexScheduleTimeZone(trigger.timeZone);
        if (normalizeCodexScheduleRrule(trigger.rrule)?.startsWith("FREQ=MINUTELY;")) {
          throw new Error("calendar trigger cannot use an interval rrule; use kind=interval with minutes");
        }
      } else throw new Error("settings.trigger.kind must be interval or calendar");
      if (typeof settings.systemInstruction !== "string" || settings.systemInstruction.length > 4000) throw new Error("Invalid periodic instructions");
      const { source } = orchestratorRecords(id);
      const scheduleId = source?.id || orchestratorScheduleId(id);
      const collision = definitionsStore.schedules.find((item) => item.id === scheduleId);
      if (collision && (collision.action.kind !== "voice" || collision.action.orchestratorId !== id)) {
        throw new Error("Periodic schedule ID is already used by another schedule");
      }
      if (!source && definitionsStore.schedules.length >= CODEX_SCHEDULE_MAX_COUNT) {
        throw new Error("スケジュールは100件までです。既存設定は変更されていません。");
      }
      const rrule = trigger.kind === "interval" ? `FREQ=MINUTELY;INTERVAL=${trigger.minutes}` : trigger.rrule;
      const at = now();
      const keepAnchor = source?.rrule === rrule;
      const definition = normalizeDefinition({ id: scheduleId, name: source?.name || "オーケストレーターの定期実行",
        enabled: settings.enabled, rrule,
        startLocal: trigger.kind === "calendar" ? trigger.startLocal : keepAnchor ? source.startLocal
          : new Date(Math.ceil((at.getTime() + trigger.minutes * 60_000) / 60_000) * 60_000).toISOString().slice(0, 19),
        timeZone: trigger.kind === "calendar" ? trigger.timeZone : keepAnchor ? source.timeZone : "UTC",
        action: { kind: "voice", orchestratorId: id, prompt: settings.prompt, systemInstruction: settings.systemInstruction } },
        0, parseCodexOptions);
      await commitOrchestratorDefinition(definition, at);
      return orchestratorSnapshot(id);
    });
    armTimer();
    return result;
  }

  async function commitNormalizedDefinitions(schedules, at) {
    const previousDefinitions = new Map(
      definitionsStore.schedules.map((definition) => [definition.id, definition]),
    );
    const runtimes = {};
    for (const definition of schedules) {
      const previousDefinition = previousDefinitions.get(definition.id);
      const previousRuntime = runtimeStore.runtimes[definition.id];
      const changedTrigger = triggerChanged(previousDefinition, definition);
      let nextOccurrenceAt = previousRuntime?.nextOccurrenceAt ?? null;
      if (changedTrigger) {
        nextOccurrenceAt = definition.enabled
          ? codexScheduleOccurrenceAfter(definition, at, false)
          : null;
        if (definition.rrule === null && definition.enabled && !nextOccurrenceAt) {
          throw new Error(`schedule ${definition.id} one-time start must be in the future`);
        }
      }
      runtimes[definition.id] = {
        definitionHash: codexScheduleDefinitionHash(definition),
        nextOccurrenceAt: definition.enabled ? nextOccurrenceAt : null,
        lastDispatch: clone(previousRuntime?.lastDispatch ?? null),
      };
    }
    const updatedAt = iso(at);
    const nextRevision = definitionsStore.revision + 1;
    const nextDefinitions = {
      version: 2,
      revision: nextRevision,
      schedules,
      updatedAt,
    };
    const nextRuntime = {
      version: 2,
      definitionsRevision: nextRevision,
      runtimes,
      updatedAt,
    };
    const definitionsText = encoded(
      nextDefinitions,
      CODEX_SCHEDULE_DEFINITIONS_MAX_BYTES,
      "definitions store",
    );
    const runtimeText = encoded(nextRuntime, CODEX_SCHEDULE_RUNTIME_MAX_BYTES, "runtime store");
    await persistBoth(definitionsText, runtimeText);
    definitionsStore = nextDefinitions;
    runtimeStore = nextRuntime;
    return buildSnapshot(schedules, nextRuntime);
  }

  async function replaceSchedules(payload) {
    const result = await serialize(async () => {
      const body = requireObject(payload, "request");
      if (!Number.isInteger(body.baseRevision) || body.baseRevision < 0) {
        throw new Error("baseRevision must be a non-negative integer");
      }
      if (body.baseRevision !== definitionsStore.revision) {
        throw new CodexScheduleRevisionConflictError(definitionsStore.revision);
      }
      const schedules = await normalizeDefinitions(body.schedules, {
        parseCodexOptions,
        validateAction: validateActionTarget,
      });
      const voices = (items) => items.filter((item) => item.action.kind === "voice").sort((a, b) => a.id.localeCompare(b.id));
      if (JSON.stringify(voices(schedules)) !== JSON.stringify(voices(definitionsStore.schedules))) requireOwnerScheduleApi();
      return commitNormalizedDefinitions(schedules, now());
    });
    armTimer();
    void evaluate().catch(() => {});
    return result;
  }

  async function createSchedule(payload, idempotencyKey) {
    let committed = false;
    const result = await serialize(async () => {
      const body = requireObject(payload, "request");
      onlyKeys(body, new Set(["baseRevision", "schedule"]), "request");
      if (!Number.isInteger(body.baseRevision) || body.baseRevision < 0) {
        throw new Error("baseRevision must be a non-negative integer");
      }
      if (!CODEX_SCHEDULE_UUID_PATTERN.test(String(idempotencyKey || ""))) {
        throw new Error("idempotency key is invalid");
      }
      const input = requireObject(body.schedule, "schedule");
      onlyKeys(input, input.action === undefined ? LEGACY_CREATE_DEFINITION_KEYS : CREATE_DEFINITION_KEYS, "schedule");
      const schedule = normalizeDefinition(
        { ...input, id: idempotencyKey },
        0,
        parseCodexOptions,
        true,
        input.action === undefined,
      );
      const existing = definitionsStore.schedules.find((item) => item.id === idempotencyKey);
      if (existing) {
        if (JSON.stringify(existing) === JSON.stringify(schedule)) {
          const snapshot = buildSnapshot(definitionsStore.schedules, runtimeStore);
          return {
            created: false,
            revision: snapshot.revision,
            schedule: snapshot.schedules.find((item) => item.id === idempotencyKey),
          };
        }
        throw new CodexScheduleIdempotencyConflictError(idempotencyKey, definitionsStore.revision);
      }
      if (body.baseRevision !== definitionsStore.revision) {
        throw new CodexScheduleRevisionConflictError(definitionsStore.revision);
      }
      if (definitionsStore.schedules.length >= CODEX_SCHEDULE_MAX_COUNT) {
        throw new Error("schedules must contain at most 100 entries");
      }
      if (schedule.action.kind === "voice") {
        if (orchestratorRecords(schedule.action.orchestratorId).records.length) requireOwnerScheduleApi();
        await requireOrchestrator(schedule.action.orchestratorId);
      }
      await validateActionTarget(schedule);
      const snapshot = schedule.action.kind === "voice" ? await commitOrchestratorDefinition(schedule, now())
        : await commitNormalizedDefinitions([...definitionsStore.schedules, schedule], now());
      committed = true;
      return {
        created: true,
        revision: snapshot.revision,
        schedule: snapshot.schedules.find((item) => item.id === idempotencyKey),
      };
    });
    if (committed) {
      armTimer();
      void evaluate().catch(() => {});
    }
    return result;
  }

  async function patchSchedule(id, payload) {
    let committed = false;
    const result = await serialize(async () => {
      if (!CODEX_SCHEDULE_UUID_PATTERN.test(String(id || ""))) {
        throw new Error("schedule id is invalid");
      }
      const body = requireObject(payload, "request");
      onlyKeys(body, new Set(["baseRevision", "patch"]), "request");
      if (!Number.isInteger(body.baseRevision) || body.baseRevision < 0) {
        throw new Error("baseRevision must be a non-negative integer");
      }
      const patch = requireObject(body.patch, "patch");
      onlyKeys(patch, PATCH_DEFINITION_KEYS, "patch");
      const patchKeys = Object.keys(patch);
      if (patchKeys.length === 0) throw new Error("patch must not be empty");
      const index = definitionsStore.schedules.findIndex((schedule) => schedule.id === id);
      if (index < 0) throw new CodexScheduleNotFoundError();
      const current = definitionsStore.schedules[index];
      const legacyActionPatch = Object.fromEntries(
        ["cwd", "modelRef", "reasoningEffort", "prompt", "threadId"]
          .filter((key) => Object.hasOwn(patch, key))
          .map((key) => [key, patch[key]]),
      );
      if (patch.action !== undefined && Object.keys(legacyActionPatch).length > 0) {
        throw new Error("patch must use either action or legacy LLM fields");
      }
      if (Object.keys(legacyActionPatch).length > 0 && current.action.kind !== "llm" &&
        (current.action.kind !== "voice" || Object.keys(legacyActionPatch).some((key) => key !== "prompt"))) {
        throw new Error("Only prompt can patch an orchestrator action; directory/model/thread fields are LLM-only");
      }
      const normalizedPatch = { ...patch };
      for (const key of Object.keys(legacyActionPatch)) delete normalizedPatch[key];
      if (Object.keys(legacyActionPatch).length > 0) {
        normalizedPatch.action = { ...current.action, ...legacyActionPatch };
      }
      const schedule = normalizeDefinition({ ...current, ...normalizedPatch }, index, parseCodexOptions, true);
      if ((current.action.kind === "voice" || schedule.action.kind === "voice") &&
        (current.action.kind !== schedule.action.kind || current.action.orchestratorId !== schedule.action.orchestratorId)) requireOwnerScheduleApi();
      const owner = schedule.action.kind === "voice" ? orchestratorRecords(schedule.action.orchestratorId) : null;
      if (owner && owner.source?.id !== id) requireOwnerScheduleApi();
      if (Object.keys(normalizedPatch).every((key) => JSON.stringify(current[key]) === JSON.stringify(schedule[key])) &&
        !owner?.records.some((item) => item.id !== id && item.enabled)) {
        const snapshot = buildSnapshot(definitionsStore.schedules, runtimeStore);
        return {
          updated: false,
          revision: snapshot.revision,
          schedule: snapshot.schedules.find((item) => item.id === id),
        };
      }
      if (body.baseRevision !== definitionsStore.revision) {
        throw new CodexScheduleRevisionConflictError(definitionsStore.revision);
      }
      if (schedule.action.kind === "voice" && schedule.enabled) await requireOrchestrator(schedule.action.orchestratorId);
      await validateActionTarget(schedule);
      const schedules = [...definitionsStore.schedules];
      schedules[index] = schedule;
      const snapshot = schedule.action.kind === "voice" ? await commitOrchestratorDefinition(schedule, now())
        : await commitNormalizedDefinitions(schedules, now());
      committed = true;
      return {
        updated: true,
        revision: snapshot.revision,
        schedule: snapshot.schedules.find((item) => item.id === id),
      };
    });
    if (committed) {
      armTimer();
      void evaluate().catch(() => {});
    }
    return result;
  }

  async function deleteSchedule(id, payload) {
    const result = await serialize(async () => {
      if (!CODEX_SCHEDULE_UUID_PATTERN.test(String(id || ""))) {
        throw new Error("schedule id is invalid");
      }
      const body = requireObject(payload, "request");
      onlyKeys(body, new Set(["baseRevision"]), "request");
      if (!Number.isInteger(body.baseRevision) || body.baseRevision < 0) {
        throw new Error("baseRevision must be a non-negative integer");
      }
      const index = definitionsStore.schedules.findIndex((schedule) => schedule.id === id);
      if (index < 0) throw new CodexScheduleNotFoundError();
      if (body.baseRevision !== definitionsStore.revision) {
        throw new CodexScheduleRevisionConflictError(definitionsStore.revision);
      }
      const schedules = definitionsStore.schedules.filter((schedule) => schedule.id !== id);
      const snapshot = await commitNormalizedDefinitions(schedules, now());
      return { deleted: true, id, revision: snapshot.revision };
    });
    armTimer();
    void evaluate().catch(() => {});
    return result;
  }

  async function start() {
    manualStopped = false;
    await serialize(async () => {
      let changed = false;
      for (const runtime of Object.values(runtimeStore.runtimes)) {
        if (runtime.lastDispatch?.status !== "claimed") continue;
        runtime.lastDispatch.status = "failed_uncertain_after_restart";
        runtime.lastDispatch.errorCode = "runner_restarted_after_claim";
        runtime.lastDispatch.errorMessage = "Runner restarted after claim; not retried to avoid duplicate side effects";
        runtime.lastDispatch.updatedAt = iso(now());
        changed = true;
      }
      if (changed) await persistRuntime();
    });
    await evaluate();
    armTimer();
  }

  function stop() {
    manualStopped = true;
    for (const entry of manualRuns.values()) if (entry.result.status === "queued") {
      entry.result = { ...entry.result, status: "unknown", errorCode: "scheduler_stopped",
        errorMessage: "Queued run was not started and will not be retried automatically" };
    }
    clearArmedTimer();
  }

  return {
    start,
    stop,
    evaluate,
    replaceSchedules,
    createSchedule,
    patchSchedule,
    deleteSchedule,
    snapshot,
    summary,
    getOrchestratorSchedule,
    saveOrchestratorSchedule,
    runOrchestratorSchedule,
    getOrchestratorScheduleRun,
    whenIdle,
    get activeStartCount() { return activeStarts; },
    get timerArmed() { return Boolean(timer); },
  };
}
