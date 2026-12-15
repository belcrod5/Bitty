import { isReasoningEffort, type ReasoningEffort } from "../app/utils/settingsParsers";
import { isShellScriptPath } from "../app/utils/runnerFileResources";

export type CodexScheduleReasoningEffort = ReasoningEffort;
export type CodexScheduleRrule = null | "FREQ=DAILY" | "FREQ=WEEKLY" | "FREQ=MONTHLY" | "FREQ=YEARLY" | `FREQ=MINUTELY;INTERVAL=${number}`;
export type CodexScheduleRepeat = "none" | "daily" | "weekly" | "monthly" | "yearly" | "interval";

type CodexScheduleBase = {
  id: string;
  name: string;
  enabled: boolean;
  startLocal: string;
  timeZone: string;
  rrule: CodexScheduleRrule;
};

export type CodexScheduleAction = {
  kind: "voice";
  orchestratorId: string;
  prompt: string;
  systemInstruction?: string;
} | {
  kind: "llm";
  cwd: string;
  modelRef: string;
  reasoningEffort: CodexScheduleReasoningEffort;
  prompt: string;
  threadId: string | null;
} | {
  kind: "script";
  cwd: string;
  scriptPath: string;
};

export type CodexScheduleDefinition = CodexScheduleBase & {
  action: CodexScheduleAction;
};

export type CodexScheduleDispatchResult = {
  kind: "voice";
  orchestratorId: string;
  logicalConversationId: string;
  clientOperationId: string;
} | {
  kind: "llm";
  threadId: string | null;
  turnId: string | null;
} | {
  kind: "script";
  jobId: string;
};

export type CodexScheduleDispatch = {
  occurrenceAt: string;
  claimedAt: string;
  definitionHash: string;
  status: "claimed" | "fired" | "skipped" | "failed" | "failed_uncertain_after_restart";
  result: CodexScheduleDispatchResult | null;
  errorCode: string;
  errorMessage: string;
  updatedAt: string;
};

export type CodexSchedule = CodexScheduleDefinition & {
  nextOccurrenceAt: string | null;
  lastDispatch: CodexScheduleDispatch | null;
};

export type CodexScheduleSummary = { scheduledThreads: { threadId: string; nextOccurrenceAt: string }[] };

export type CodexScheduleSnapshot = {
  revision: number;
  schedules: CodexSchedule[];
};

const RRULE_BY_REPEAT: Record<CodexScheduleRepeat, CodexScheduleRrule> = {
  interval: "FREQ=MINUTELY;INTERVAL=60",
  none: null,
  daily: "FREQ=DAILY",
  weekly: "FREQ=WEEKLY",
  monthly: "FREQ=MONTHLY",
  yearly: "FREQ=YEARLY",
};

export const CODEX_SCHEDULE_REPEAT_OPTIONS: readonly { value: CodexScheduleRepeat; label: string }[] = [
  { value: "none", label: "なし" },
  { value: "interval", label: "間隔指定" },
  { value: "daily", label: "毎日" },
  { value: "weekly", label: "毎週" },
  { value: "monthly", label: "毎月" },
  { value: "yearly", label: "毎年" },
];

export function codexScheduleRepeatToRrule(repeat: CodexScheduleRepeat): CodexScheduleRrule {
  return RRULE_BY_REPEAT[repeat];
}

export function codexScheduleRruleToRepeat(rrule: CodexScheduleRrule): CodexScheduleRepeat {
  if (rrule?.startsWith("FREQ=MINUTELY;")) return "interval";
  const match = CODEX_SCHEDULE_REPEAT_OPTIONS.find((option) => RRULE_BY_REPEAT[option.value] === rrule);
  if (!match) throw new Error("Unsupported schedule recurrence");
  return match.value;
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} is invalid`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string) {
  if (Object.keys(value).some((key) => !keys.includes(key))) throw new Error(`${label} contains an unknown field`);
}

function text(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || value !== value.trim() || !value || value.length > max) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

function iso(value: unknown, label: string) {
  if (typeof value !== "string" || new Date(value).toISOString() !== value) throw new Error(`${label} is invalid`);
  return value;
}

function startLocal(value: unknown) {
  if (typeof value !== "string" || value !== value.trim()) throw new Error("startLocal is invalid");
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00$/.exec(value);
  if (!match) throw new Error("startLocal is invalid");
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5])));
  if (date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() !== Number(match[2]) - 1 ||
    date.getUTCDate() !== Number(match[3]) || date.getUTCHours() !== Number(match[4]) || date.getUTCMinutes() !== Number(match[5])) {
    throw new Error("startLocal is invalid");
  }
  return value;
}

function parseDispatch(raw: unknown): CodexScheduleDispatch | null {
  if (raw === null) return null;
  const value = object(raw, "lastDispatch");
  exactKeys(value, ["occurrenceAt", "claimedAt", "definitionHash", "status", "result", "errorCode", "errorMessage", "updatedAt"], "lastDispatch");
  const statuses = ["claimed", "fired", "skipped", "failed", "failed_uncertain_after_restart"] as const;
  if (!statuses.includes(value.status as typeof statuses[number])) throw new Error("lastDispatch.status is invalid");
  const definitionHash = typeof value.definitionHash === "string" && /^[a-f0-9]{64}$/.test(value.definitionHash)
    ? value.definitionHash
    : (() => { throw new Error("lastDispatch.definitionHash is invalid"); })();
  let result: CodexScheduleDispatchResult | null = null;
  if (value.result !== null) {
    const rawResult = object(value.result, "lastDispatch.result");
    if (rawResult.kind === "llm") {
      exactKeys(rawResult, ["kind", "threadId", "turnId"], "lastDispatch.result");
      const nullableId = (input: unknown, label: string) => input === null ? null : text(input, label, 10_000);
      result = {
        kind: "llm",
        threadId: nullableId(rawResult.threadId, "lastDispatch.result.threadId"),
        turnId: nullableId(rawResult.turnId, "lastDispatch.result.turnId"),
      };
      if (!result.threadId && !result.turnId) throw new Error("lastDispatch.result must contain at least one LLM ID");
    } else if (rawResult.kind === "voice") {
      exactKeys(rawResult, ["kind", "orchestratorId", "logicalConversationId", "clientOperationId"], "lastDispatch.result");
      const orchestratorId = text(rawResult.orchestratorId, "lastDispatch.result.orchestratorId", 36);
      const logicalConversationId = text(rawResult.logicalConversationId, "lastDispatch.result.logicalConversationId", 36);
      const clientOperationId = text(rawResult.clientOperationId, "lastDispatch.result.clientOperationId", 36);
      if ((orchestratorId !== "main" && !isUuid(orchestratorId)) || !isUuid(logicalConversationId) || !isUuid(clientOperationId)) {
        throw new Error("lastDispatch.result voice IDs are invalid");
      }
      result = { kind: "voice", orchestratorId, logicalConversationId, clientOperationId };
    } else if (rawResult.kind === "script") {
      exactKeys(rawResult, ["kind", "jobId"], "lastDispatch.result");
      result = { kind: "script", jobId: text(rawResult.jobId, "lastDispatch.result.jobId", 10_000) };
    } else {
      throw new Error("lastDispatch.result.kind is invalid");
    }
  }
  if (value.status === "fired" && !result) throw new Error("lastDispatch fired result is required");
  if (value.status === "fired" && result?.kind === "llm" && (!result.threadId || !result.turnId)) {
    throw new Error("lastDispatch fired LLM IDs are required");
  }
  if (value.status === "claimed" && result !== null) throw new Error("lastDispatch claimed result must be null");
  return {
    occurrenceAt: iso(value.occurrenceAt, "lastDispatch.occurrenceAt"),
    claimedAt: iso(value.claimedAt, "lastDispatch.claimedAt"),
    definitionHash,
    status: value.status as CodexScheduleDispatch["status"],
    result,
    errorCode: typeof value.errorCode === "string" && value.errorCode.length <= 200 ? value.errorCode : (() => { throw new Error("lastDispatch.errorCode is invalid"); })(),
    errorMessage: typeof value.errorMessage === "string" && value.errorMessage.length <= 1_000 ? value.errorMessage : (() => { throw new Error("lastDispatch.errorMessage is invalid"); })(),
    updatedAt: iso(value.updatedAt, "lastDispatch.updatedAt"),
  };
}

export function parseCodexScheduleDefinition(raw: unknown): CodexScheduleDefinition {
  const value = object(raw, "schedule");
  const legacy = value.action === undefined;
  exactKeys(value, legacy
    ? ["id", "name", "enabled", "startLocal", "timeZone", "rrule", "cwd", "modelRef", "reasoningEffort", "prompt", "threadId"]
    : ["id", "name", "enabled", "startLocal", "timeZone", "rrule", "action"], "schedule");
  const id = text(value.id, "id", 36);
  if (!isUuid(id)) throw new Error("id is invalid");
  const rrules: CodexScheduleRrule[] = [null, "FREQ=DAILY", "FREQ=WEEKLY", "FREQ=MONTHLY", "FREQ=YEARLY"];
  const interval = typeof value.rrule === "string" && /^FREQ=MINUTELY;INTERVAL=([1-9]\d{0,4})$/.exec(value.rrule);
  if (!rrules.includes(value.rrule as CodexScheduleRrule) && !(interval && Number(interval[1]) <= 10080)) throw new Error("rrule is invalid");
  if (typeof value.enabled !== "boolean") throw new Error("enabled is invalid");
  const timeZone = text(value.timeZone, "timeZone", 100);
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format(new Date());
  } catch {
    throw new Error("timeZone is invalid");
  }
  const rawAction = legacy ? {
    kind: "llm",
    cwd: value.cwd,
    modelRef: value.modelRef,
    reasoningEffort: value.reasoningEffort,
    prompt: value.prompt,
    threadId: value.threadId,
  } : object(value.action, "action");
  let action: CodexScheduleAction;
  if (rawAction.kind === "voice") {
    exactKeys(rawAction, ["kind", "orchestratorId", "prompt", "systemInstruction"], "action");
    const orchestratorId = text(rawAction.orchestratorId, "action.orchestratorId", 36);
    if (orchestratorId !== "main" && !isUuid(orchestratorId)) throw new Error("action.orchestratorId is invalid");
    if (rawAction.systemInstruction !== undefined && (typeof rawAction.systemInstruction !== "string"
      || rawAction.systemInstruction !== rawAction.systemInstruction.trim() || rawAction.systemInstruction.length > 4000)) {
      throw new Error("action.systemInstruction is invalid");
    }
    action = { kind: "voice", orchestratorId, prompt: text(rawAction.prompt, "action.prompt", 24_000),
      ...(rawAction.systemInstruction ? { systemInstruction: rawAction.systemInstruction } : {}) };
  } else if (rawAction.kind === "script") {
    exactKeys(rawAction, ["kind", "cwd", "scriptPath"], "action");
    const scriptPath = text(rawAction.scriptPath, "action.scriptPath", 2_048);
    if (!isShellScriptPath(scriptPath)) throw new Error("action.scriptPath is invalid");
    action = { kind: "script", cwd: text(rawAction.cwd, "action.cwd", 2_048), scriptPath };
  } else if (rawAction.kind === "llm") {
    exactKeys(rawAction, ["kind", "cwd", "modelRef", "reasoningEffort", "prompt", "threadId"], "action");
    const reasoningEffort = rawAction.reasoningEffort;
    if (typeof reasoningEffort !== "string" || reasoningEffort !== reasoningEffort.trim().toLowerCase() || !isReasoningEffort(reasoningEffort)) {
      throw new Error("action.reasoningEffort is invalid");
    }
    const threadId = rawAction.threadId === null || rawAction.threadId === undefined
      ? null
      : text(rawAction.threadId, "action.threadId", 120);
    if (threadId !== null && !/^[A-Za-z0-9._:-]+$/.test(threadId)) throw new Error("action.threadId is invalid");
    action = {
      kind: "llm",
      cwd: text(rawAction.cwd, "action.cwd", 2_048),
      modelRef: text(rawAction.modelRef, "action.modelRef", 1_000),
      reasoningEffort,
      prompt: text(rawAction.prompt, "action.prompt", 24_000),
      threadId,
    };
  } else {
    throw new Error("action.kind is invalid");
  }
  return {
    id,
    name: text(value.name, "name", 100),
    enabled: value.enabled,
    startLocal: startLocal(value.startLocal),
    timeZone,
    rrule: value.rrule as CodexScheduleRrule,
    action,
  };
}

export function parseCodexScheduleSnapshot(raw: unknown): CodexScheduleSnapshot {
  const root = object(raw, "response");
  exactKeys(root, ["ok", "revision", "schedules"], "response");
  if (root.ok !== true || !Number.isInteger(root.revision) || Number(root.revision) < 0 || !Array.isArray(root.schedules)) {
    throw new Error("schedule response is invalid");
  }
  if (root.schedules.length > 100) throw new Error("too many schedules");
  const ids = new Set<string>();
  const schedules = root.schedules.map((rawSchedule) => {
    const value = object(rawSchedule, "schedule");
    const definition = parseCodexScheduleDefinition(Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== "nextOccurrenceAt" && key !== "lastDispatch"),
    ));
    exactKeys(value, [...Object.keys(definition), "nextOccurrenceAt", "lastDispatch"], "schedule");
    if (ids.has(definition.id)) throw new Error("duplicate schedule id");
    ids.add(definition.id);
    return {
      ...definition,
      nextOccurrenceAt: value.nextOccurrenceAt === null ? null : iso(value.nextOccurrenceAt, "nextOccurrenceAt"),
      lastDispatch: parseDispatch(value.lastDispatch),
    };
  });
  return { revision: Number(root.revision), schedules };
}

export function codexScheduleDefinitionOnly(schedule: CodexSchedule): CodexScheduleDefinition {
  const { nextOccurrenceAt: _next, lastDispatch: _last, ...definition } = schedule;
  return definition;
}

export function dateFromCodexScheduleStartLocal(value: string): Date {
  const parsed = startLocal(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00$/.exec(parsed)!;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
}

export function codexScheduleStartLocalFromDate(value: Date): string {
  const two = (part: number) => String(part).padStart(2, "0");
  return `${value.getFullYear()}-${two(value.getMonth() + 1)}-${two(value.getDate())}T${two(value.getHours())}:${two(value.getMinutes())}:00`;
}


export function codexScheduleSummary(snapshot: CodexScheduleSnapshot): CodexScheduleSummary {
  return { scheduledThreads: snapshot.schedules.flatMap((schedule) => schedule.enabled && schedule.action.kind === "llm"
    && schedule.action.threadId && schedule.nextOccurrenceAt
    ? [{ threadId: schedule.action.threadId, nextOccurrenceAt: schedule.nextOccurrenceAt }] : []) };
}


export type OrchestratorScheduleTrigger = { kind: "interval"; minutes: number } | {
  kind: "calendar"; startLocal: string; timeZone: string;
  rrule: Exclude<CodexScheduleRrule, `FREQ=MINUTELY;INTERVAL=${number}`>;
};
export type OrchestratorPeriodicSettings = { enabled: boolean; trigger: OrchestratorScheduleTrigger; prompt: string; systemInstruction: string };
export type OrchestratorScheduleSnapshot = {
  orchestratorId: string; revision: number; settings: OrchestratorPeriodicSettings;
  nextOccurrenceAt: string | null; lastDispatch: CodexScheduleDispatch | null;
  legacyScheduleCount: number; legacyEnabledCount: number;
};

export function parseOrchestratorScheduleSnapshot(raw: unknown, orchestratorId: string): OrchestratorScheduleSnapshot {
  const value = object(raw, "orchestrator schedule");
  const settings = object(value.settings, "periodic settings");
  exactKeys(settings, ["enabled", "trigger", "prompt", "systemInstruction"], "periodic settings");
  if (value.ok !== true || value.orchestratorId !== orchestratorId || !Number.isInteger(value.revision) || Number(value.revision) < 0
    || typeof settings.enabled !== "boolean"
    || typeof settings.prompt !== "string" || !settings.prompt.trim() || settings.prompt.length > 24000
    || typeof settings.systemInstruction !== "string" || settings.systemInstruction.length > 4000
    || !Number.isInteger(value.legacyScheduleCount) || Number(value.legacyScheduleCount) < 0
    || !Number.isInteger(value.legacyEnabledCount) || Number(value.legacyEnabledCount) < 0
    || Number(value.legacyEnabledCount) > Number(value.legacyScheduleCount)) throw new Error("定期実行設定の応答が不正です。");
  const rawTrigger = object(settings.trigger, "trigger");
  let trigger: OrchestratorScheduleTrigger;
  if (rawTrigger.kind === "interval") {
    exactKeys(rawTrigger, ["kind", "minutes"], "interval trigger");
    if (!Number.isInteger(rawTrigger.minutes) || Number(rawTrigger.minutes) < 1 || Number(rawTrigger.minutes) > 10080) throw new Error("実行間隔が不正です。");
    trigger = { kind: "interval", minutes: Number(rawTrigger.minutes) };
  } else if (rawTrigger.kind === "calendar") {
    exactKeys(rawTrigger, ["kind", "startLocal", "timeZone", "rrule"], "calendar trigger");
    const timeZone = text(rawTrigger.timeZone, "timeZone", 100);
    new Intl.DateTimeFormat("en", { timeZone }).format(new Date());
    if (![null, "FREQ=DAILY", "FREQ=WEEKLY", "FREQ=MONTHLY", "FREQ=YEARLY"].includes(rawTrigger.rrule as string | null)) throw new Error("繰り返しが不正です。");
    trigger = { kind: "calendar", startLocal: startLocal(rawTrigger.startLocal), timeZone,
      rrule: rawTrigger.rrule as Extract<OrchestratorScheduleTrigger, { kind: "calendar" }>["rrule"] };
  } else throw new Error("実行方式が不正です。");
  return { orchestratorId, revision: Number(value.revision), settings: { enabled: settings.enabled,
    trigger, prompt: settings.prompt, systemInstruction: settings.systemInstruction },
    nextOccurrenceAt: value.nextOccurrenceAt === null ? null : iso(value.nextOccurrenceAt, "nextOccurrenceAt"),
    lastDispatch: parseDispatch(value.lastDispatch), legacyScheduleCount: Number(value.legacyScheduleCount),
    legacyEnabledCount: Number(value.legacyEnabledCount) };
}
