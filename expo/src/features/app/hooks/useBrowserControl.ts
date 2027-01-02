import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { randomUUID } from "expo-crypto";
import type { VoiceTarget } from "../../appControl/voiceControl";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";

export type BrowserControlStatus = "pending" | "starting" | "active" | "completed" | "cancelled" | "expired" | "invalidated" | "failed" | "control_status_unknown";
const desktopFailures = ["desktop_pin_unavailable", "desktop_relock_unconfirmed", "desktop_app_not_installed", "desktop_app_invalid", "desktop_app_update_required", "desktop_display_unavailable", "desktop_permission_required", "desktop_control_unavailable", "desktop_control_busy"] as const;
export type BrowserControlRequest = { requestId: string; target: VoiceTarget | { kind: "computer" }; scope: "desktop"; developmentUnlock?: "pin"; pinKey?: string; pinSent?: boolean; canReopen?: boolean; origin: string; label: string; createdAt: string; status: BrowserControlStatus; failureCode?: typeof desktopFailures[number]; inputNotApplied?: boolean; inputStatusUnknown?: boolean; viewState?: "loading" | "reconnecting" | "retry" };
export type BrowserControlFrame = { frameId: number; data: string; width: number; height: number };
export type BrowserControlFocus = { editable: boolean; multiline: boolean; kind: "text" | "password" | "email" | "number" | "tel" | "url" | "search"; focusRevision: string };
export type BrowserControlInput = { type: "text"; text: string; focusRevision?: string } | { type: "key"; key: string; focusRevision?: string }
  | { type: "down" | "move" | "up" | "contextmenu"; x: number; y: number } | { type: "scroll"; x: number; y: number; deltaX: number; deltaY: number };
const diagnosticPhases = ["start", "unlock_shown", "pin_ready", "frame_received", "frame_rendered", "frame_timeout", "render_failed", "command_failed", "recovery_suspended", "server_resolved", "scope_changed",
  "gesture_ready", "gesture_touch_begin", "pan_motion_started", "pan_finalized", "long_press_begin", "long_press_active", "long_press_end", "long_press_finalized",
  "contextmenu_requested", "contextmenu_rejected", "contextmenu_queued", "contextmenu_discarded", "contextmenu_sent", "contextmenu_acknowledged", "contextmenu_not_applied", "contextmenu_unknown", "contextmenu_failed"] as const;
const diagnosticReasons = ["development", "manual", "multitouch", "no_point", "outside", "no_gesture", "moved", "dragging", "inactive", "accepted", "no_request", "no_control", "loading", "no_viewer", "background", "disconnected", "queue_full", "control_changed", "view_invalidated", "suspended", "terminal", "request_failed", "not_applied", "unknown_status", "input_unknown", "no_display", "no_controller"] as const;
type BrowserControlDiagnosticReason = typeof diagnosticReasons[number];
type BrowserControlDiagnosticDetails = { reason?: BrowserControlDiagnosticReason; status?: BrowserControlStatus; success?: boolean; hadGesture?: boolean; ready?: boolean; inside?: boolean; hasPoint?: boolean; retry?: boolean; resuming?: boolean; state?: number; durationMs?: number; pointers?: number; sequence?: number; attempts?: number; generation?: number };
const terminal = new Set<BrowserControlStatus>(["completed", "cancelled", "expired", "invalidated", "failed", "control_status_unknown"]);

const reopenable = new Set<BrowserControlStatus>(["completed", "failed", "expired", "control_status_unknown"]);

function supportsRemotePIN(entry: BrowserControlRequest, manager: RunnerWebSocketManager) {
  return !entry.developmentUnlock && manager.getSnapshot().url.startsWith("wss://");
}

export function pendingDesktopUnlock(entry: BrowserControlRequest) {
  return entry.developmentUnlock === "pin" && !terminal.has(entry.status);
}

function unlocking(entry: BrowserControlRequest) {
  return !!(entry.developmentUnlock || entry.pinKey || entry.pinSent);
}

function parseCard(value: unknown): BrowserControlRequest | null {
  const entry = value as BrowserControlRequest | undefined;
  if (!entry || typeof entry.requestId !== "string" || !entry.target || typeof entry.label !== "string" || typeof entry.origin !== "string"
    || entry.scope !== "desktop"
    || !Number.isFinite(Date.parse(entry.createdAt)) || !["pending", "starting", "active", ...terminal].includes(entry.status)) return null;
  if (entry.developmentUnlock !== undefined && (entry.developmentUnlock !== "pin" || entry.status !== "pending"
    || entry.target.kind !== "session" || entry.target.sessionRef?.backendId !== "codex" || !entry.target.sessionRef.nativeSessionId)) return null;
  return { requestId: entry.requestId, target: entry.target.kind === "computer" ? { kind: "computer" } : entry.target, origin: entry.origin, label: entry.label, createdAt: entry.createdAt, status: entry.status,
    scope: "desktop", ...(entry.developmentUnlock ? { developmentUnlock: "pin" } : {}), ...(entry.failureCode && desktopFailures.includes(entry.failureCode) ? { failureCode: entry.failureCode } : {}),
    ...(entry.inputStatusUnknown === true ? { inputStatusUnknown: true } : {}) };
}

export function useBrowserControl(manager: RunnerWebSocketManager, onDiagnostic?: (event: string, payload: Record<string, unknown>) => void) {
  const [requests, setRequests] = useState<BrowserControlRequest[]>([]);
  const [typingRequestId, setTypingRequestId] = useState<string | null>(null);
  const entries = useRef(new Map<string, BrowserControlRequest>());
  // Private pixels, focus and input exist only in their mounted viewer and authenticated foreground scope.
  const viewers = useRef(new Map<string, { frame: (frame: BrowserControlFrame | null) => void; focus?: (focus: BrowserControlFocus | null) => void; invalidate?: () => void }>());
  const recoveries = useRef(new Map<string, { attempts: number; timer?: ReturnType<typeof setTimeout> }>());
  const startAgain = useRef<(requestId: string) => Promise<void>>(async () => {});
  const controls = useRef(new Map<string, string>());
  const commandGenerations = useRef(new Map<string, symbol>());
  const displays = useRef(new Map<string, { received: boolean; rendered: boolean; timer?: ReturnType<typeof setTimeout> }>());
  const diagnostic = useRef(onDiagnostic); diagnostic.current = onDiagnostic;
  const desktopIntent = useRef(0);
  const backgroundSince = useRef<number | null>(null);
  const diagnose = useCallback((requestId: string, phase: typeof diagnosticPhases[number], details: BrowserControlDiagnosticDetails = {}) => {
    try {
      if (!diagnosticPhases.includes(phase)) return;
      const payload: Record<string, unknown> = { requestId, phase };
      if (details.reason && diagnosticReasons.includes(details.reason)) payload.reason = details.reason;
      if (details.status && ["pending", "starting", "active", ...terminal].includes(details.status)) payload.status = details.status;
      for (const key of ["success", "hadGesture", "ready", "inside", "hasPoint", "retry", "resuming"] as const) if (typeof details[key] === "boolean") payload[key] = details[key];
      for (const [key, max] of [["state", 5], ["durationMs", 60000], ["pointers", 10], ["sequence", 1_000_000_000], ["attempts", 3], ["generation", 1_000_000_000]] as const) {
        const value = details[key]; if (typeof value === "number" && Number.isFinite(value)) payload[key] = Math.max(0, Math.min(max, Math.floor(value)));
      }
      diagnostic.current?.("browser_control", payload);
    } catch {}
  }, []);
  const clearDisplay = useCallback((requestId: string) => { clearTimeout(displays.current.get(requestId)?.timer); displays.current.delete(requestId); }, []);
  type QueuedInput = { input: BrowserControlInput; frameId: number };
  const queues = useRef(new Map<string, { tail: Promise<void>; pending: QueuedInput[]; running: boolean; pointerDown: boolean; sequence: number }>());
  const diagnoseDiscarded = useCallback((requestId: string, pending: readonly QueuedInput[], reason: BrowserControlDiagnosticReason) => {
    for (const next of pending) if (next.input.type === "contextmenu") diagnose(requestId, "contextmenu_discarded", { reason });
  }, [diagnose]);
  const update = useCallback((entry: BrowserControlRequest) => {
    if (terminal.has(entry.status)) {
      entry = { ...entry, pinKey: undefined, pinSent: entry.developmentUnlock && entry.pinSent,
        canReopen: entry.target.kind !== "computer" && reopenable.has(entry.status) && supportsRemotePIN(entry, manager) };
    }
    entries.current.set(entry.requestId, entry); setRequests([...entries.current.values()]);
    if (terminal.has(entry.status) || entry.status === "pending") {
      setTypingRequestId((current) => current === entry.requestId ? null : current);
      const viewer = viewers.current.get(entry.requestId);
      if (AppState.currentState !== "background" && entry.viewState && !terminal.has(entry.status) && viewer?.invalidate) viewer.invalidate(); else viewer?.frame(null);
      viewer?.focus?.(null);
    }
    if (terminal.has(entry.status)) {
      clearTimeout(recoveries.current.get(entry.requestId)?.timer); recoveries.current.delete(entry.requestId);
      clearDisplay(entry.requestId); controls.current.delete(entry.requestId); commandGenerations.current.delete(entry.requestId);
      const queue = queues.current.get(entry.requestId); if (queue) { diagnoseDiscarded(entry.requestId, queue.pending, "terminal"); queue.pending = []; } queues.current.delete(entry.requestId);
    }
  }, [clearDisplay, diagnoseDiscarded, manager]);
  const suspend = useCallback((requestId: string, uncertain = false, retry = true) => {
    const entry = entries.current.get(requestId); if (!entry || terminal.has(entry.status)) return;
    const controlId = controls.current.get(requestId), queue = queues.current.get(requestId);
    if (entry.developmentUnlock || (entry.target.kind === "computer" && (!retry || !recoveries.current.has(requestId)))) {
      diagnose(requestId, "recovery_suspended", { status: entry.status, retry, resuming: false, attempts: recoveries.current.get(requestId)?.attempts || 0 });
      update({ ...entry, status: "cancelled", viewState: undefined, inputStatusUnknown: entry.inputStatusUnknown || uncertain && (queue?.sequence || 0) > 0 });
      try { manager.send({ channel: "control", op: "browser.control.command", payload: { requestId, action: "cancel" } }); } catch {}
      return;
    }
    commandGenerations.current.delete(requestId);
    controls.current.delete(requestId); clearDisplay(requestId);
    if (queue) { diagnoseDiscarded(requestId, queue.pending, "suspended"); queue.pending = []; } queues.current.delete(requestId);
    const recovery = recoveries.current.get(requestId);
    const resume = retry && recovery && viewers.current.has(requestId) && AppState.currentState === "active";
    const retain = retry && recovery && viewers.current.has(requestId) && AppState.currentState !== "active";
    if (retain && AppState.currentState === "background") backgroundSince.current ??= Date.now();
    diagnose(requestId, "recovery_suspended", { status: entry.status, retry, resuming: !!resume && (recovery?.attempts || 0) < 3, attempts: recovery?.attempts || 0 });
    clearTimeout(recovery?.timer);
    if (recovery) recovery.timer = undefined;
    if (!resume && !retain) recoveries.current.delete(requestId);
    const viewState = resume || retain ? recovery.attempts < 3 ? "reconnecting" : "retry" : undefined;
    update({ ...entry, status: "pending", pinKey: undefined, pinSent: undefined, viewState, inputStatusUnknown: entry.inputStatusUnknown || uncertain && (queue?.sequence || 0) > 0 });
    if (resume && recovery.attempts < 3) {
      const delay = [500, 1500, 4000][recovery.attempts++];
      recovery.timer = setTimeout(() => { recovery.timer = undefined; void startAgain.current(requestId); }, delay);
    }
    if (controlId) { try { manager.send({ channel: "control", op: "browser.control.command", payload: { requestId, controlId, action: "pause" } }); } catch {} }
  }, [clearDisplay, diagnose, diagnoseDiscarded, manager, update]);
  const requestDesktop = useCallback(async () => {
    if (AppState.currentState !== "active") throw new Error("desktop_request_unavailable");
    const requestId = randomUUID(), scope = manager.getSnapshot().connectionScopeGeneration, intent = ++desktopIntent.current;
    let busy = false;
    try {
      await manager.connect();
      if (intent !== desktopIntent.current || scope !== manager.getSnapshot().connectionScopeGeneration || AppState.currentState !== "active") throw new Error("desktop_request_unavailable");
      const response = await manager.request({ channel: "control", op: "browser.control.desktop.request", payload: { requestId } }, { timeoutMs: 10_000 });
      const failure = response.payload as { status?: string; failureCode?: string };
      if (failure?.status === "request_unavailable" && failure.failureCode === "desktop_control_busy") {
        busy = true;
        throw new Error("desktop_control_busy");
      }
      const entry = parseCard(response.payload);
      if (!entry || entry.requestId !== requestId || entry.target.kind !== "computer"
        || intent !== desktopIntent.current || scope !== manager.getSnapshot().connectionScopeGeneration || AppState.currentState !== "active") throw new Error("desktop_request_unavailable");
      update(entry);
      return requestId;
    } catch {
      // A lost metadata reply must not leave a new reservation behind or retry an Open.
      try { manager.send({ channel: "control", op: "browser.control.command", payload: { requestId, action: "cancel" } }); } catch {}
      const current = entries.current.get(requestId);
      if (current) update({ ...current, status: "cancelled", viewState: undefined });
      throw new Error(busy ? "desktop_control_busy" : "desktop_request_unavailable");
    }
  }, [manager, update]);
  const failDisplay = useCallback((requestId: string, reason: "frame_timeout" | "render_failed") => {
    const current = entries.current.get(requestId);
    if (!current || terminal.has(current.status) || !viewers.current.has(requestId)) return;
    diagnose(requestId, reason);
    if (reason === "frame_timeout") { suspend(requestId, true); return; }
    const uncertain = (queues.current.get(requestId)?.sequence || 0) > 0;
    const controlId = current.target.kind !== "computer" && controls.current.get(requestId);
    try { manager.send({ channel: "control", op: "browser.control.command", payload: { requestId, action: "cancel", ...(controlId ? { controlId } : {}) } }); } catch {}
    update({ ...current, status: uncertain ? "control_status_unknown" : "failed" });
  }, [diagnose, manager, suspend, update]);
  const command = useCallback(async (requestId: string, action: "start" | "startRemote" | "pause" | "finish" | "cancel" | "submitPIN", sealed?: string) => {
    const entry = entries.current.get(requestId);
    if (!entry) return;
    // Only an explicit tap can request a PIN. Automatic recovery always uses plain start.
    const remote = action === "startRemote" && supportsRemotePIN(entry, manager);
    const starting = action === "start" || action === "startRemote";
    const reopening = remote && entry.canReopen;
    if (terminal.has(entry.status) && !reopening) return;
    if (action === "pause" || (unlocking(entry) && action === "cancel")) { suspend(requestId, queues.current.get(requestId)?.running, false); return; }
    if (action === "submitPIN") {
      if (entry.status !== "active" || !entry.pinKey || entry.pinSent || !controls.current.has(requestId)) return;
      if (!viewers.current.has(requestId) || AppState.currentState !== "active" || !manager.getSnapshot().connected
        || !manager.getSnapshot().url.startsWith("wss://") || typeof sealed !== "string" || !/^[A-Za-z0-9+/]{116,160}={0,2}$/.test(sealed)) {
        suspend(requestId, false, false); return;
      }
      // Consume before dispatch. Never enter the manual input queue or retry on a lost response.
      update({ ...entry, pinKey: undefined, pinSent: true });
    }
    if (starting && ((entry.status !== "pending" && !reopening) || !viewers.current.has(requestId) || AppState.currentState !== "active")) return;
    if (remote || action === "finish" || action === "cancel") {
      clearTimeout(recoveries.current.get(requestId)?.timer); recoveries.current.delete(requestId);
    }
    const generation = Symbol(); // Reopening reuses the request ID, never a command generation.
    commandGenerations.current.set(requestId, generation);
    if (starting) {
      if (!remote && !entry.developmentUnlock && (!recoveries.current.has(requestId) || entry.viewState === "retry")) recoveries.current.set(requestId, { attempts: 0 });
      update({ ...entry, status: "starting", canReopen: undefined, failureCode: undefined, viewState: entry.viewState === "retry" ? "reconnecting" : entry.viewState });
    }
    try {
      if (starting) {
        if (entry.developmentUnlock && !manager.getSnapshot().url.startsWith("wss://")) { suspend(requestId); return; }
        if (!entry.developmentUnlock) await manager.connect();
        if (commandGenerations.current.get(requestId) !== generation || !viewers.current.has(requestId) || AppState.currentState !== "active") return;
        controls.current.set(requestId, randomUUID()); queues.current.delete(requestId);
        clearDisplay(requestId);
        if (!entry.developmentUnlock) displays.current.set(requestId, { received: false, rendered: false });
        diagnose(requestId, "start");
      }
      if (action === "finish") await (queues.current.get(requestId)?.tail || Promise.resolve());
      if (commandGenerations.current.get(requestId) !== generation || terminal.has(entries.current.get(requestId)?.status as BrowserControlStatus)) return;
      const controlId = controls.current.get(requestId);
      if (starting && !controlId) { suspend(requestId); return; }
      const waitsForLock = remote || action === "submitPIN" || (entry.developmentUnlock && starting) || action === "finish";
      const response = await manager.request({ channel: "control", op: "browser.control.command", payload: {
        requestId, action: starting && !remote ? "start" : action,
        ...(reopening ? { target: entry.target } : {}),
        ...(action !== "cancel" && controlId ? { controlId } : {}),
        ...(action === "submitPIN" ? { sealed } : {}),
      } }, { timeoutMs: waitsForLock ? 25_000 : 10_000 });
      const payload = response.payload as { status?: BrowserControlStatus; pinKey?: string; inputStatusUnknown?: boolean; failureCode?: BrowserControlRequest["failureCode"] };
      const current = entries.current.get(requestId);
      if (commandGenerations.current.get(requestId) !== generation || !current || terminal.has(current.status)) return;
      const status = payload?.status;
      if (status === "pending") { suspend(requestId); return; }
      if (starting && status === "active" && (entry.developmentUnlock || payload.pinKey !== undefined)) {
        if ((!entry.developmentUnlock && !remote) || typeof payload.pinKey !== "string" || !/^[A-Za-z0-9+/]{87}=$/.test(payload.pinKey)
          || AppState.currentState !== "active" || !manager.getSnapshot().connected) { suspend(requestId, false, false); return; }
        update({ ...current, status, pinKey: payload.pinKey });
        return;
      }
      // Recovery is safe only after an explicit no-PIN start. A temporary unlock relocks on disconnect.
      if (remote && status === "active") recoveries.current.set(requestId, { attempts: 0 });
      update({ ...current, status: status && (terminal.has(status) || status === "active") ? status : "control_status_unknown",
        pinSent: current.developmentUnlock && current.pinSent,
        ...(payload?.failureCode && desktopFailures.includes(payload.failureCode) ? { failureCode: payload.failureCode } : {}),
        inputStatusUnknown: current.inputStatusUnknown || payload?.inputStatusUnknown === true });
      const display = displays.current.get(requestId);
      if ((starting || action === "submitPIN") && status === "active" && display && !display.received) display.timer = setTimeout(() => {
        if (commandGenerations.current.get(requestId) === generation && entries.current.get(requestId)?.status === "active") failDisplay(requestId, "frame_timeout");
      }, 15_000);
    } catch {
      if (commandGenerations.current.get(requestId) === generation && !terminal.has(entries.current.get(requestId)?.status as BrowserControlStatus)) {
        diagnose(requestId, "command_failed"); suspend(requestId, true);
      }
    }
  }, [clearDisplay, diagnose, failDisplay, manager, suspend, update]);
  startAgain.current = (requestId) => command(requestId, "start");
  const input = useCallback((requestId: string, input: BrowserControlInput, frameId: number) => {
    const entry = entries.current.get(requestId), controlId = controls.current.get(requestId);
    if (entry && unlocking(entry)) return;
    const rejection = !entry ? "no_request" : !controlId ? "no_control" : entry.status !== "active" ? "inactive" : entry.viewState ? "loading" : !viewers.current.has(requestId) ? "no_viewer" : AppState.currentState !== "active" ? "background" : !manager.getSnapshot().connected ? "disconnected" : null;
    if (rejection) { if (input.type === "contextmenu") diagnose(requestId, "contextmenu_rejected", { reason: rejection }); return; }
    let queue = queues.current.get(requestId);
    if (!queue) { queue = { tail: Promise.resolve(), pending: [], running: false, pointerDown: false, sequence: 0 }; queues.current.set(requestId, queue); }
    const last = queue.pending.at(-1);
    // Coalesce only pointer moves/wheels, preserving all down/up, text and key ordering.
    if (last?.input.type === "move" && input.type === "move") { last.input = input; last.frameId = frameId; }
    else if (last?.input.type === "scroll" && input.type === "scroll") {
      last.input = { ...input, deltaX: Math.max(-2000, Math.min(2000, last.input.deltaX + input.deltaX)), deltaY: Math.max(-2000, Math.min(2000, last.input.deltaY + input.deltaY)) }; last.frameId = frameId;
    } else {
      if (queue.pending.length >= 32) { if (input.type === "contextmenu") diagnose(requestId, "contextmenu_rejected", { reason: "queue_full" }); suspend(requestId, true); return; }
      queue.pending.push({ input, frameId });
      if (input.type === "contextmenu") diagnose(requestId, "contextmenu_queued");
    }
    const currentQueue = queue;
    if (!queue.running) {
      queue.running = true;
      queue.tail = (async () => {
        while (currentQueue.pending.length) {
          const next = currentQueue.pending.shift()!;
          const rejection = controls.current.get(requestId) !== controlId ? "control_changed" : entries.current.get(requestId)?.status !== "active" ? "inactive" : !viewers.current.has(requestId) ? "no_viewer" : AppState.currentState !== "active" ? "background" : null;
          if (rejection) {
            diagnoseDiscarded(requestId, [next, ...currentQueue.pending], rejection); currentQueue.pending = []; break;
          }
          if (next.input.type === "contextmenu") diagnose(requestId, "contextmenu_sent", { sequence: currentQueue.sequence + 1 });
          let response;
          try { response = await manager.request({ channel: "control", op: "browser.control.command", payload: { requestId, controlId, action: "input", frameId: next.frameId, sequence: ++currentQueue.sequence, input: next.input } }, { timeoutMs: 10_000 }); }
          catch (error) { if (next.input.type === "contextmenu") diagnose(requestId, "contextmenu_failed", { reason: "request_failed", sequence: currentQueue.sequence }); throw error; }
          if (controls.current.get(requestId) !== controlId) { if (next.input.type === "contextmenu") diagnose(requestId, "contextmenu_unknown", { reason: "control_changed", sequence: currentQueue.sequence }); return; }
          const { status, inputStatus, inputStatusUnknown } = response.payload as { status?: BrowserControlStatus; inputStatus?: string; inputStatusUnknown?: boolean };
          if (status === "active" && inputStatusUnknown !== true && inputStatus !== "not_applied") {
            if (next.input.type === "down") currentQueue.pointerDown = true;
            if (next.input.type === "up") currentQueue.pointerDown = false;
          }
          if (next.input.type === "contextmenu") {
            // Confirms a server reply, not native execution or an OS menu opening.
            if (inputStatus === "not_applied") diagnose(requestId, "contextmenu_not_applied", { reason: "not_applied", sequence: currentQueue.sequence });
            else if (status === "active" && inputStatusUnknown !== true && inputStatus == null) diagnose(requestId, "contextmenu_acknowledged", { sequence: currentQueue.sequence });
            else diagnose(requestId, "contextmenu_unknown", { reason: inputStatusUnknown === true ? "input_unknown" : "unknown_status", sequence: currentQueue.sequence });
          }
          const current = entries.current.get(requestId);
          if (current?.status === "active" && status === "active" && (next.input.type === "text" || next.input.type === "key")) update({ ...current, inputNotApplied: current.inputNotApplied && !!current.viewState || inputStatus === "not_applied" });
          if (current?.status === "active" && status !== "active") {
            if (status === "pending") suspend(requestId, true);
            else update({ ...current, status: status && terminal.has(status) ? status : "control_status_unknown", inputStatusUnknown: current.inputStatusUnknown || inputStatusUnknown === true });
            diagnoseDiscarded(requestId, currentQueue.pending, "inactive"); currentQueue.pending = [];
          }
        }
      })().catch(() => { if (controls.current.get(requestId) === controlId) suspend(requestId, true); })
        .finally(() => { currentQueue.running = false; });
    }
    return currentQueue.tail;
  }, [diagnose, diagnoseDiscarded, manager, suspend, update]);
  const ack = useCallback((requestId: string, frameId: number) => {
    const controlId = controls.current.get(requestId);
    if (!["active", "inactive"].includes(AppState.currentState) || !controlId || !viewers.current.has(requestId) || !["active", "starting"].includes(entries.current.get(requestId)?.status || "")) return;
    const entry = entries.current.get(requestId);
    if (entry?.viewState) update({ ...entry, viewState: undefined });
    const recovery = recoveries.current.get(requestId); if (recovery) recovery.attempts = 0;
    const display = displays.current.get(requestId);
    if (display && !display.rendered) { display.rendered = true; diagnose(requestId, "frame_rendered"); }
    try { manager.send({ channel: "control", op: "browser.control.command", payload: { requestId, controlId, action: "ack", frameId } }); } catch {}
  }, [diagnose, manager, update]);
  const watch = useCallback((requestId: string, frame: (frame: BrowserControlFrame | null) => void, focus?: (focus: BrowserControlFocus | null) => void, invalidate?: () => void) => {
    if (viewers.current.has(requestId)) return null;
    const viewer = { frame, focus, invalidate }; viewers.current.set(requestId, viewer);
    return () => { if (viewers.current.get(requestId) !== viewer) return; frame(null); focus?.(null); setTypingRequestId((current) => current === requestId ? null : current); viewers.current.delete(requestId); suspend(requestId, queues.current.get(requestId)?.running, false); };
  }, [suspend]);
  useEffect(() => {
    let scope = manager.getSnapshot().connectionScopeGeneration, socketGeneration = -1;
    let backgroundTimer: ReturnType<typeof setTimeout> | undefined;
    const releaseExpired = (entry: BrowserControlRequest) => {
      // Backgrounding already paused the viewer. Finish its reservation so the chat card can reopen.
      const action = entry.target.kind !== "computer" && supportsRemotePIN(entry, manager) ? "finish" : "cancel";
      try { manager.send({ channel: "control", op: "browser.control.command", payload: { requestId: entry.requestId, action } }); } catch {}
    };
    const expireBackground = () => {
      for (const entry of entries.current.values()) if (!terminal.has(entry.status) && viewers.current.has(entry.requestId)) {
        releaseExpired(entry);
        update({ ...entry, status: "expired", viewState: undefined });
      }
    };
    const sync = () => { if (AppState.currentState === "active" && manager.getSnapshot().connected) { try { manager.send({ channel: "control", op: "browser.control.sync", payload: {} }); } catch {} } };
    const currentRun = (payload: { requestId?: string; controlId?: string } | undefined) => payload?.requestId && payload.controlId && controls.current.get(payload.requestId) === payload.controlId ? entries.current.get(payload.requestId) : undefined;
    const receiveCard = (value: unknown, live: boolean) => {
      const entry = parseCard(value); if (!entry) return;
      const current = entries.current.get(entry.requestId);
      // Unlock is single-use and bound to the approving foreground socket, never to sync or recovery.
      if (current?.developmentUnlock || entry.developmentUnlock &&
          (!live || current || AppState.currentState !== "active" || !manager.getSnapshot().connected)) return;
      if (current && terminal.has(current.status) && !terminal.has(entry.status)) {
        if (current.status === "expired") releaseExpired(current);
        return;
      }
      // A sync snapshot can predate the user's tap. Only a control-specific reply ends a reopened run.
      if (current && ["starting", "active"].includes(current.status) && (!terminal.has(entry.status)
        || (!live && current.target.kind !== "computer" && reopenable.has(entry.status)))) return;
      // The previous Wi-Fi socket may still exist. Recover its card, never its private run.
      update({ ...entry, status: ["active", "starting"].includes(entry.status) ? "pending" : entry.status,
        inputStatusUnknown: current?.inputStatusUnknown || entry.inputStatusUnknown, viewState: !terminal.has(entry.status) ? current?.viewState : undefined });
    };
    const offRequest = manager.subscribe({ channel: "control", op: "browser.control.request" }, (message) => receiveCard(message.payload, true));
    const offSync = manager.subscribe({ channel: "control", op: "browser.control.sync.result" }, (message) => {
      const cards = (message.payload as { requests?: unknown[] })?.requests;
      if (Array.isArray(cards) && cards.length <= 128) cards.forEach((card) => receiveCard(card, false));
    });
    const offRegistered = manager.subscribe({ channel: "control", op: "app.control.register.result" }, sync);
    const offFrame = manager.subscribe({ channel: "control", op: "browser.control.frame" }, (message) => {
      const frame = message.payload as BrowserControlFrame & { requestId: string; controlId: string }, entry = currentRun(frame);
      if (!entry || entry.developmentUnlock || entry.pinKey || !["starting", "active"].includes(entry.status) || !["active", "inactive"].includes(AppState.currentState) || !viewers.current.has(entry.requestId)) return;
      if (!Number.isSafeInteger(frame.frameId) || frame.frameId < 1 || typeof frame.data !== "string" || frame.data.length > 2 * 1024 * 1024
        || ![frame.width, frame.height].every((n) => Number.isFinite(n) && n > 0 && n <= 32768)) { failDisplay(entry.requestId, "render_failed"); return; }
      const display = displays.current.get(entry.requestId);
      if (display && !display.received) { display.received = true; clearTimeout(display.timer); diagnose(entry.requestId, "frame_received"); }
      viewers.current.get(entry.requestId)?.frame({ frameId: frame.frameId, data: frame.data, width: frame.width, height: frame.height });
    });
    const offFocus = manager.subscribe({ channel: "control", op: "browser.control.focus" }, (message) => {
      const focus = message.payload as BrowserControlFocus & { requestId: string; controlId: string }, entry = currentRun(focus);
      if (!entry || entry.developmentUnlock || entry.pinKey || !["starting", "active"].includes(entry.status) || !["active", "inactive"].includes(AppState.currentState) || !viewers.current.has(entry.requestId)) return;
      if (typeof focus.editable !== "boolean" || typeof focus.multiline !== "boolean" || !["text", "password", "email", "number", "tel", "url", "search"].includes(focus.kind)
        || typeof focus.focusRevision !== "string" || !focus.focusRevision.length || focus.focusRevision.length > 128) return;
      viewers.current.get(entry.requestId)?.focus?.({ editable: focus.editable, multiline: focus.multiline, kind: focus.kind, focusRevision: focus.focusRevision });
      setTypingRequestId((current) => focus.editable ? entry.requestId : current === entry.requestId ? null : current);
    });
    const offViewInvalidated = manager.subscribe({ channel: "control", op: "browser.control.view_invalidated" }, (message) => {
      const entry = currentRun(message.payload as { requestId?: string; controlId?: string }); if (!entry) return;
      if (unlocking(entry)) { suspend(entry.requestId, true); return; }
      const queue = queues.current.get(entry.requestId);
      const droppedText = queue?.pending.some(({ input }) => input.type === "text" || input.type === "key");
      if (queue) { diagnoseDiscarded(entry.requestId, queue.pending, "view_invalidated"); queue.pending = []; }
      update({ ...entry, viewState: "loading", inputNotApplied: entry.inputNotApplied || droppedText });
      const viewer = viewers.current.get(entry.requestId);
      if (viewer?.invalidate) viewer.invalidate(); else viewer?.frame(null);
      viewer?.focus?.(null);
      setTypingRequestId((current) => current === entry.requestId ? null : current);
    });
    const offResolved = manager.subscribe({ channel: "control", op: "browser.control.resolved" }, (message) => {
      const result = message.payload as { requestId?: string; controlId?: string; status?: BrowserControlStatus; failureCode?: BrowserControlRequest["failureCode"] }, entry = entries.current.get(result?.requestId || "");
      if (!entry) return;
      // Relocking can finish after the viewer has already paused or closed.
      const lateRelock = result.failureCode === "desktop_relock_unconfirmed" && (entry.status === "pending" || terminal.has(entry.status));
      if (result.controlId && controls.current.get(entry.requestId) !== result.controlId && !lateRelock) return;
      if (result.controlId && result.status === "pending") { diagnose(entry.requestId, "server_resolved", { status: result.status }); suspend(entry.requestId, true); return; }
      if (result.status && terminal.has(result.status) && (!terminal.has(entry.status) || lateRelock)) {
        diagnose(entry.requestId, "server_resolved", { status: result.status });
        update({ ...entry, status: result.status, ...(result.failureCode && desktopFailures.includes(result.failureCode) ? { failureCode: result.failureCode } : {}) });
      }
    });
    const changed = () => {
      const snapshot = manager.getSnapshot();
      if (snapshot.connectionScopeGeneration !== scope) {
        ++desktopIntent.current;
        for (const entry of entries.current.values()) {
          if (!terminal.has(entry.status)) diagnose(entry.requestId, "scope_changed", { status: entry.status, generation: snapshot.connectionScopeGeneration });
          suspend(entry.requestId, true, false);
        }
        scope = snapshot.connectionScopeGeneration; entries.current.clear(); setRequests([]);
        clearTimeout(backgroundTimer); backgroundSince.current = null;
      }
      if (!snapshot.connected || snapshot.generation !== socketGeneration) {
        for (const entry of entries.current.values()) if (unlocking(entry)) suspend(entry.requestId, true);
      }
      if (!snapshot.connected) { for (const id of [...controls.current.keys()]) suspend(id, true); socketGeneration = -1; }
      else if (snapshot.generation !== socketGeneration) { socketGeneration = snapshot.generation; sync(); }
    };
    const offSnapshot = manager.subscribeSnapshot(changed);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        for (const entry of entries.current.values()) if (unlocking(entry)) suspend(entry.requestId, true);
      }
      if (state === "inactive") {
        for (const [id, queue] of queues.current) {
          if (queue.running || queue.pending.length || queue.pointerDown) suspend(id, true);
        }
      } else if (state === "background") {
        ++desktopIntent.current;
        backgroundSince.current ??= Date.now();
        for (const entry of entries.current.values()) if (!terminal.has(entry.status) && viewers.current.has(entry.requestId)) suspend(entry.requestId, true);
        clearTimeout(backgroundTimer);
        backgroundTimer = setTimeout(expireBackground, Math.max(0, 5 * 60_000 - (Date.now() - backgroundSince.current)));
      } else if (state === "active") {
        clearTimeout(backgroundTimer);
        if (backgroundSince.current !== null && Date.now() - backgroundSince.current >= 5 * 60_000) expireBackground();
        backgroundSince.current = null;
        sync();
        for (const [id, recovery] of recoveries.current) if (!recovery.timer && recovery.attempts < 3 && entries.current.get(id)?.status === "pending" && viewers.current.has(id)) void startAgain.current(id);
      }
    });
    changed();
    return () => {
      ++desktopIntent.current;
      clearTimeout(backgroundTimer); backgroundSince.current = null;
      for (const entry of entries.current.values()) suspend(entry.requestId, true, false);
      offRequest(); offSync(); offRegistered(); offFrame(); offFocus(); offViewInvalidated(); offResolved(); offSnapshot(); subscription.remove(); viewers.current.clear(); queues.current.clear();
    };
  }, [diagnose, diagnoseDiscarded, failDisplay, manager, suspend, update]);
  return { requests, typingRequestId, requestDesktop, command, input, ack, watch, failDisplay, diagnose };
}
