import { listAlarms, prepareAlarm } from "../alarms/alarmService";
import { AlarmError } from "../alarms/alarmModel";
import * as Crypto from "expo-crypto";
import { AppState } from "react-native";
import {
  calendarError,
  CALENDAR_DYNAMIC_TOOLS_CONTRACT,
  CALENDAR_DYNAMIC_TOOLS_NAMESPACE,
  CALENDAR_READ_TOOL_NAMES,
  CALENDAR_TOOL_NAMES,
  type CalendarReadToolName,
  type CalendarToolName,
  type CalendarToolResult,
  type CalendarWriteToolName,
} from "./calendarToolSpecs";
import {
  createEvent,
  deleteEvent,
  getEvent,
  listCalendars,
  searchEvents,
  updateEvent,
  getCalendarPermission,
  requestCalendarPermission,
  prepareCalendarWrite,
} from "./calendarService";
import {
  receiveCalendarWrite,
  updateCalendarWrite,
} from "./calendarWriteLedger";

type RpcId = string | number;
export type CalendarToolCall = {
  appServerRequestId: RpcId;
  callId: string;
  threadId: string;
  turnId: string;
  namespace: string | null;
  tool: CalendarToolName | "alarm_list" | "alarm_change";
  arguments: unknown;
};

export type CalendarWriteConfirmation = {
  operation: CalendarWriteToolName;
  view: CalendarWriteConfirmationView;
  signal: AbortSignal;
} | {
  operation: "alarm_change";
  view: { title: string };
  signal: AbortSignal;
};

export type CalendarWriteConfirmationView = {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  timeZone: string | null;
  location: string | null;
  notes: string | null;
  calendarId: string;
  lastModifiedAt: string | null;
  recurring: boolean;
  allowsModifications: boolean;
};

export type CalendarToolHandlerOptions = {
  isForeground?: () => boolean;
  confirmWrite: (request: CalendarWriteConfirmation) => Promise<boolean>;
};

function isTool(value: unknown): value is CalendarToolCall["tool"] {
  return value === "alarm_list" || value === "alarm_change" || CALENDAR_TOOL_NAMES.some((name) => name === value);
}

function canonical(value: unknown): string | null {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : null;
  if (Array.isArray(value)) {
    const parts = value.map(canonical);
    return parts.some((part) => part === null) ? null : `[${parts.join(",")}]`;
  }
  if (!value || typeof value !== "object") return null;
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
  const parts: string[] = [];
  for (const [key, child] of entries) {
    const serialized = canonical(child);
    if (serialized === null) return null;
    parts.push(`${JSON.stringify(key)}:${serialized}`);
  }
  return `{${parts.join(",")}}`;
}

async function hash(value: string) {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value, { encoding: Crypto.CryptoEncoding.HEX });
}

function lengthPrefix(parts: string[]) {
  return parts.map((part) => `${new TextEncoder().encode(part).length}:${part}`).join("");
}

export async function parseCalendarToolCall(raw: unknown): Promise<CalendarToolCall | null> {
  const message = raw as Record<string, unknown>;
  const params = message?.params as Record<string, unknown>;
  if (!message || typeof message !== "object" || (typeof message.id !== "string" && typeof message.id !== "number")
    || message.method !== "item/tool/call" || !params || typeof params !== "object"
    || typeof params.callId !== "string" || typeof params.threadId !== "string" || typeof params.turnId !== "string"
    || (params.namespace !== null && typeof params.namespace !== "string") || !isTool(params.tool)) return null;
  return {
    appServerRequestId: message.id,
    callId: params.callId,
    threadId: params.threadId,
    turnId: params.turnId,
    namespace: params.namespace,
    tool: params.tool,
    arguments: params.arguments,
  };
}

export function calendarToolResponse(id: RpcId, result: CalendarToolResult<unknown>) {
  return {
    id,
    result: {
      success: true,
      contentItems: [{ type: "inputText", text: JSON.stringify(result) }],
    },
  };
}

export function calendarDynamicToolsIncompatible(phase: "thread_start" | "tool_call_parse" | "tool_response") {
  return {
    ok: false as const,
    error: {
      code: "codex_dynamic_tools_incompatible" as const,
      message: "Dynamic Tools互換性エラーです。phaseを確認し、Bittyのcalendar tool adapterを現行schemaへ更新してください。",
      retryable: false,
      expectedContract: CALENDAR_DYNAMIC_TOOLS_CONTRACT,
      phase,
    },
  };
}

async function executeRead(tool: CalendarReadToolName, argumentsValue: unknown) {
  if (tool === "calendar_list_calendars") return listCalendars();
  if (tool === "calendar_search_events") return searchEvents(argumentsValue);
  return getEvent(argumentsValue);
}

async function executeWrite(tool: CalendarWriteToolName, argumentsValue: unknown) {
  if (tool === "calendar_create_event") return createEvent(argumentsValue);
  if (tool === "calendar_update_event") return updateEvent(argumentsValue);
  return deleteEvent(argumentsValue);
}

function alarmFailure(failure: unknown) {
  const message = failure instanceof AlarmError ? failure.message : "アラームの操作に失敗しました。端末で設定を確認してください。";
  return { ok: false as const, error: { code: "alarm_failed" as const, message, retryable: false } };
}

async function prepareWrite(call: CalendarToolCall, signal: AbortSignal, foreground: () => boolean) {
  if (call.tool === "alarm_change") {
    try {
      const plan = prepareAlarm(await listAlarms(), call.arguments);
      return {
        ok: true as const,
        request: { operation: call.tool, view: { title: plan.summary }, signal } as const,
        execute: async () => {
          try {
            const data = await plan.execute(() => !signal.aborted && foreground());
            return { ok: true as const, data };
          } catch (failure) { return alarmFailure(failure); }
        },
      };
    } catch (failure) { return alarmFailure(failure); }
  }
  const operation = call.tool as CalendarWriteToolName;
  const prepared = await prepareCalendarWrite(operation, call.arguments);
  if (!prepared.ok) return prepared;
  return {
    ok: true as const,
    request: { operation, view: prepared.data, signal },
    execute: async () => {
      const permission = await getCalendarPermission();
      return permission.ok ? executeWrite(operation, call.arguments) : permission;
    },
  };
}

export function createCalendarToolHandler(options: CalendarToolHandlerOptions) {
  const inFlight = new Map<string, AbortController>();
  const foreground = () => options.isForeground?.() ?? AppState.currentState === "active";

  const cancel = (requestId: string) => {
    inFlight.get(requestId)?.abort();
  };
  const cancelAll = () => {
    for (const controller of inFlight.values()) controller.abort();
  };

  const handle = async (call: CalendarToolCall, signal?: AbortSignal): Promise<CalendarToolResult<unknown>> => {
    const isAlarm = call.tool === "alarm_change" || call.tool === "alarm_list";
    if (call.namespace !== (isAlarm ? "alarms" : CALENDAR_DYNAMIC_TOOLS_NAMESPACE)) return calendarError("invalid_arguments");
    if (isAlarm) {
      if (!foreground()) return calendarError("foreground_required");
      if (call.tool === "alarm_list") {
        try { return { ok: true, data: await listAlarms() }; }
        catch (failure) { return alarmFailure(failure); }
      }
    } else {
      const input = call.arguments as Record<string, unknown> | null;
      const ids = [input?.calendarId, input?.eventId, ...(Array.isArray(input?.calendarIds) ? input.calendarIds : [])];
      if (ids.some((id) => typeof id === "string" && id.startsWith("icloud:"))) return calendarError("calendar_not_found");
      let permission = await getCalendarPermission();
      if (!permission.ok) {
        if (!foreground()) return calendarError("foreground_required");
        permission = await requestCalendarPermission();
      }
      if (!permission.ok) return permission;
      if (CALENDAR_READ_TOOL_NAMES.some((name) => name === call.tool)) return executeRead(call.tool as CalendarReadToolName, call.arguments);
    }
    if (!foreground()) return calendarError("foreground_required");
    const serialized = canonical(call.arguments);
    if (serialized === null) return calendarError("invalid_arguments");
    const requestId = await hash(lengthPrefix([call.threadId, call.turnId, call.callId, call.tool]));
    const requestHash = await hash(serialized);
    const received = await receiveCalendarWrite(requestId, requestHash);
    if (received.kind === "conflict") return calendarError("request_conflict");
    if (received.kind === "terminal") return received.result;
    if (received.kind === "pending") return calendarError("request_cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort);
    if (signal?.aborted) abort();
    inFlight.set(requestId, controller);
    const timeout = setTimeout(() => controller.abort(), 120_000);
    try {
      const prepared = await prepareWrite(call, controller.signal, foreground);
      if (!prepared.ok) {
        await updateCalendarWrite(requestId, "failed", prepared);
        return prepared;
      }
      const accepted = await options.confirmWrite(prepared.request);
      if (!accepted || controller.signal.aborted) {
        const result = calendarError("request_cancelled");
        await updateCalendarWrite(requestId, "failed", result);
        return result;
      }
      if (!foreground()) {
        const result = calendarError("foreground_required");
        await updateCalendarWrite(requestId, "failed", result);
        return result;
      }
      await updateCalendarWrite(requestId, "executing");
      if (controller.signal.aborted || !foreground()) {
        const result = calendarError(controller.signal.aborted ? "request_cancelled" : "foreground_required");
        await updateCalendarWrite(requestId, "failed", result);
        return result;
      }
      const result = await prepared.execute();
      if (controller.signal.aborted) {
        const unknown = calendarError("result_unknown");
        await updateCalendarWrite(requestId, "result_unknown", unknown);
        return unknown;
      }
      await updateCalendarWrite(requestId, result.ok ? "succeeded" : "failed", result);
      return result;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      inFlight.delete(requestId);
    }
  };
  return { handle, cancel, cancelAll };
}
