import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeAppControlTarget } from "./app-control-service.mjs";
import { RUNNER_AUTHENTICATION } from "./runner-login-http.mjs";
import { validBrowserControlInput } from "./remote-control-input.mjs";
import { prepareDesktopControl, validateDesktopControlTarget, desktopFailures } from "./desktop-control.mjs";

const PENDING_TTL_MS = 24 * 60 * 60_000;
const failure = (code) => Object.assign(new Error(code), { code });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const terminal = new Set(["completed", "cancelled", "expired", "invalidated", "failed", "control_status_unknown"]);
const requestErrors = new Set(["context_expired", "capability_unsupported", "session_unresolved", "request_conflict", "request_unavailable", "capacity_exceeded", "desktop_control_busy"]);

export function createBrowserControlService({ appControl, sendEnvelope, onSessionControl, prepareDesktop = prepareDesktopControl, isSessionActive = () => true, now = Date.now, log } = {}) {
  const entries = new Map(), devices = new Map();
  let ordering = 0, latestComputerStart = 0, stopping = Promise.resolve(true);
  const preparing = new Set();
  const computer = (entry) => entry.conversation?.kind === "computer";
  const reopenable = (entry) => !entry.development && !computer(entry) && ["completed", "failed", "expired", "control_status_unknown"].includes(entry.status);
  const reserved = (entry) => !terminal.has(entry.status) && (!computer(entry) || entry.run);
  const sameDevice = (entry, auth) => entry.subjectId === auth.ownerSubjectId && entry.deviceSessionId === auth.sessionId;
  function trackClose(closing) {
    const closed = Promise.resolve(closing).then(() => true, () => false);
    stopping = Promise.all([stopping, closed]).then((results) => results.every(Boolean));
  }
  function ready(entry, ws) {
    if (!isSessionActive(entry.deviceSessionId)) { finish(entry, "expired"); return false; }
    if (!appControl.browserConnectionReady(ws, entry)) {
      if (computer(entry)) finish(entry, "cancelled"); else pause(entry, true);
      return false;
    }
    return true;
  }
  const result = (entry) => ({ requestId: entry.id, status: entry.status, ...(entry.inputStatusUnknown ? { inputStatusUnknown: true } : {}), ...(entry.failureCode ? { failureCode: entry.failureCode } : {}) });
  const card = (entry) => ({ ...result(entry), target: entry.conversation, origin: entry.origin, label: entry.target.label, createdAt: entry.createdAt, scope: "desktop" });
  const owns = (entry, auth) => auth?.local === false && auth.ownerSubjectId === entry.subjectId && auth.sessionId === entry.deviceSessionId && isSessionActive(entry.deviceSessionId);
  const matchesContext = (entry, subjectId, context) => entry.subjectId === subjectId && entry.deviceSessionId === context.deviceSessionId
    && JSON.stringify(entry.conversation) === JSON.stringify(context.origin.target);
  function diagnose(entry, phase, reason, run = entry.run) {
    try {
      const at = now();
      log?.({ requestId: entry.id, phase, ...(entry.development ? { at } : {}), elapsedMs: Math.max(0, at - (run?.startedAt ?? at)), ...(reason ? { reason } : {}),
        ...(terminal.has(phase) || phase === "interrupted" ? { framesSent: run?.framesSent || 0, renderAckCommands: run?.renderAckCommands || 0 } : {}) });
    } catch {}
  }
  function markPending(entry) {
    entry.status = "pending";
    if (entry.conversation.kind !== "session") return;
    clearTimeout(entry.expiryTimer);
    // Expire abandoned cards even when no further browser requests trigger prune().
    const remaining = PENDING_TTL_MS - (now() - (entry.reopenedAt ?? Date.parse(entry.createdAt)));
    entry.expiryTimer = setTimeout(() => finish(entry, "expired"), remaining);
    entry.expiryTimer.unref?.();
  }
  function detach(entry) {
    const run = entry.run; entry.run = null;
    if (run) entry.lastControlId = run.id;
    if (!entry.development && !computer(entry)) delete entry.viewerWs;
    let closing;
    if (run?.browser) {
      try { closing = run.browser.close(); } catch { closing = Promise.reject(failure("desktop_control_unavailable")); }
      trackClose(closing);
    }
    run?.controller.abort();
    return closing;
  }
  function pause(entry, uncertain) {
    if (uncertain && entry.run?.sequence) entry.inputStatusUnknown = true;
    // Agent unlock approval is one-use. Manual cards can request a fresh viewer.
    return finish(entry, entry.development ? "cancelled" : "pending");
  }
  async function finish(entry, status, reason, socket) {
    if (terminal.has(entry.status) || entry.relocking) return entry.relocking;
    const run = entry.run;
    if (run?.sequence && (status === "cancelled" && run.queued > 0 || status === "control_status_unknown" && run.remotePIN)) entry.inputStatusUnknown = true;
    // Keep ownership until the helper confirms it re-locked the Mac. Stop
    // accepting input immediately, including while the stop ACK is pending.
    if (run?.remotePIN && run.pinSent) {
      entry.relocking = Promise.resolve(detach(entry)).then(() => true, () => false);
      const confirmed = await entry.relocking;
      delete entry.relocking;
      if (!confirmed) {
        status = "failed";
        entry.failureCode = "desktop_relock_unconfirmed";
      }
    }
    if (status === "pending") {
      if (entry.run) detach(entry);
      markPending(entry);
      if (run) { try { sendEnvelope(run.ws, { channel: "control", op: "browser.control.resolved", payload: { ...result(entry), controlId: run.id } }); } catch {} }
      return;
    }
    entry.status = status; entry.finishedAt = now(); diagnose(entry, status, reason, run);
    clearTimeout(entry.expiryTimer);
    if (entry.conversation.kind === "session") onSessionControl?.(null);
    if (entry.development) {
      const { resolve, reject } = entry.development;
      entries.delete(entry.id);
      let delivered = false;
      try { delivered = sendEnvelope(entry.viewerWs, { channel: "control", op: "browser.control.resolved", payload: result(entry) }) !== false; } catch {}
      if (status === "completed" && delivered) {
        // Transfer only the release operation. The agent never receives the viewer.
        entry.run = null;
        resolve({ async close(trigger) {
          diagnose(entry, "relock_requested", trigger, run);
          try { await run.browser.close(); }
          catch (error) {
            diagnose(entry, "relock_unconfirmed", trigger, run);
            throw error;
          }
          diagnose(entry, "relocked", trigger, run);
        } });
      } else {
        Promise.resolve(detach(entry)).then(() => reject(failure("request_unavailable")),
          () => reject(Object.assign(failure("desktop_control_unavailable"), { stopUnconfirmed: true })));
      }
      return;
    }
    if (entry.run) detach(entry);
    const payload = run?.remotePIN ? { ...result(entry), controlId: run.id } : result(entry);
    const sockets = new Set([socket, run?.ws, ...[...devices].filter(([, auth]) => owns(entry, auth)).map(([ws]) => ws)]);
    for (const ws of sockets) { if (ws) { try { sendEnvelope(ws, { channel: "control", op: "browser.control.resolved", payload }); } catch {} } }
  }
  function send(entry, run, op, payload) {
    if (entry.run !== run) return false;
    if (!ready(entry, run.ws)) return false;
    try {
      if ((run.ws.bufferedAmount || 0) > 2 * 1024 * 1024 || sendEnvelope(run.ws, { channel: "control", op, payload: { requestId: entry.id, controlId: run.id, ...payload } }) === false) {
        pause(entry, true); return false;
      }
      return true;
    } catch { pause(entry, true); return false; }
  }
  function prune() {
    for (const [id, entry] of entries) {
      const abandoned = !entry.run && now() - (entry.reopenedAt ?? Date.parse(entry.createdAt)) >= PENDING_TTL_MS;
      if (!terminal.has(entry.status) && (!isSessionActive(entry.deviceSessionId) || abandoned)) finish(entry, "expired");
      if (entry.finishedAt != null && now() - entry.finishedAt >= 15 * 60_000 &&
          (!reopenable(entry) || !isSessionActive(entry.deviceSessionId))) entries.delete(id);
    }
  }
  // Keep the original device/chat binding for a later tap without reserving the
  // Mac or blocking new cards when the bounded history fills up.
  function reserveSpace() {
    if (entries.size < 128) return true;
    const oldest = [...entries.values()].find(reopenable);
    if (!oldest) return false;
    entries.delete(oldest.id);
    return true;
  }
  // Only the approved turn can create this short-lived card. It has no HTTP request or replay form.
  async function prepareDevelopment({ origin, signal, onInvalidated }) {
    prune();
    if (!origin.valid() || signal.aborted || origin.conversation.kind !== "session" || !origin.conversation.sessionRef.nativeSessionId
      || [...entries.values()].some(reserved) || !reserveSpace()) throw failure("request_unavailable");
    const development = { ...Promise.withResolvers(), origin, onInvalidated };
    const entry = { id: randomUUID(), viewerWs: origin.ws, subjectId: origin.subjectId, deviceSessionId: origin.deviceSessionId,
      conversation: origin.conversation, development, status: "pending", createdAt: new Date(now()).toISOString(),
      origin: "Mac全体", target: { kind: "desktop", label: "BittyスマートカードのPINをiPhoneで入力してください。" } };
    entries.set(entry.id, entry);
    onSessionControl?.(entry.conversation.sessionRef);
    const cancel = () => finish(entry, "cancelled");
    signal.addEventListener("abort", cancel, { once: true });
    try {
      if (sendEnvelope(origin.ws, { channel: "control", op: "browser.control.request", payload: { ...card(entry), developmentUnlock: "pin" } }) === false) cancel();
    } catch { cancel(); }
    try { return await development.promise; }
    finally { signal.removeEventListener("abort", cancel); }
  }
  async function request(subjectId, body) {
    prune();
    if (!body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).some((key) => !["requestId", "context", "target", "replace"].includes(key))
      || body.replace !== undefined && body.replace !== true
      || !uuid.test(body.requestId) || typeof body.context !== "string" || !/^ctx_[a-f0-9-]{36}$/.test(body.context)) throw failure("invalid_request");
    const target = validateDesktopControlTarget(body.target);
    const canonical = JSON.stringify({ context: body.context, target, ...(body.replace ? { replace: true } : {}) });
    const previous = entries.get(body.requestId);
    if (previous) {
      if (previous.subjectId !== subjectId || previous.canonical !== canonical) throw failure("request_conflict");
      return result(previous);
    }
    const context = appControl.resolveBrowserContext(subjectId, body.context), conversation = context.origin.target;
    if (conversation.kind === "session" && !conversation.sessionRef.nativeSessionId) throw failure("session_unresolved");
    const replaced = [...entries.values()].find(reserved);
    if (replaced && (replaced.development || replaced.reopenedAt != null || replaced.relocking || replaced.run?.pinSent ||
        !body.replace || !matchesContext(replaced, subjectId, context))) throw failure("desktop_control_busy");
    if (!reserveSpace()) throw failure("capacity_exceeded");
    if (replaced) finish(replaced, "cancelled", undefined, context.ws);
    const entry = { id: body.requestId, subjectId, deviceSessionId: context.deviceSessionId, canonical, conversation, target,
      origin: "Mac全体", createdAt: new Date(now()).toISOString(), run: null, inputStatusUnknown: replaced?.inputStatusUnknown === true };
    entries.set(entry.id, entry);
    markPending(entry);
    if (conversation.kind === "session") onSessionControl?.(conversation.sessionRef);
    diagnose(entry, "prepared");
    // Card metadata is independent of a live browser or socket. A reconnect sync recovers missed delivery.
    const sockets = new Set([context.ws, ...[...devices].filter(([, auth]) => owns(entry, auth)).map(([ws]) => ws)]);
    for (const ws of sockets) { try { sendEnvelope(ws, { channel: "control", op: "browser.control.request", payload: card(entry) }); } catch {} }
    return result(entry);
  }
  function getResult(subjectId, id) {
    prune(); const entry = entries.get(id);
    return !entry || entry.development || entry.subjectId !== subjectId ? { requestId: id, status: "not_found" } : result(entry);
  }
  function cancel(subjectId, body) {
    prune();
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !["requestId", "context"].includes(key))
      || !uuid.test(body.requestId) || typeof body.context !== "string" || !/^ctx_[a-f0-9-]{36}$/.test(body.context)) throw failure("invalid_request");
    const context = appControl.resolveBrowserContext(subjectId, body.context), entry = entries.get(body.requestId);
    if (!entry || entry.development || entry.reopenedAt != null || !matchesContext(entry, subjectId, context)) throw failure("request_unavailable");
    finish(entry, "cancelled", undefined, context.ws);
    return result(entry);
  }
  async function desktopRequest(ws, body, auth) {
    const denied = { requestId: body?.requestId, status: "request_unavailable" };
    if (!body || Object.keys(body).sort().join(",") !== "requestId" || !uuid.test(body.requestId)) return { ...denied, status: "invalid_command" };
    if (auth?.local !== false || !auth.ownerSubjectId || !auth.sessionId || !isSessionActive(auth.sessionId)) return denied;
    const order = ++ordering;
    const identity = { subjectId: auth.ownerSubjectId, deviceSessionId: auth.sessionId, conversation: { kind: "computer" } };
    const deadline = Date.now() + 5000;
    while (!appControl.browserConnectionReady(ws, identity)) {
      if (!isSessionActive(auth.sessionId) || Date.now() >= deadline) return denied;
      await delay(25);
    }
    if (!isSessionActive(auth.sessionId)) return denied;
    prune();
    const previous = entries.get(body.requestId);
    if (previous) return sameDevice(previous, auth) && computer(previous) ? card(previous) : denied;
    if ([...entries.values()].some((entry) => reserved(entry) && !sameDevice(entry, auth))) return { ...denied, failureCode: "desktop_control_busy" };
    if ([...entries.values()].some((entry) => computer(entry) && sameDevice(entry, auth) && entry.requestOrder > order)) return denied;
    let inputStatusUnknown = false;
    for (const entry of entries.values()) if (computer(entry) && sameDevice(entry, auth) && !entry.run && !terminal.has(entry.status)) {
      finish(entry, "cancelled"); inputStatusUnknown ||= entry.inputStatusUnknown === true; entries.delete(entry.id);
    }
    if (entries.size >= 128) for (const [id, entry] of entries) {
      if (computer(entry) && sameDevice(entry, auth) && terminal.has(entry.status)) entries.delete(id);
      if (entries.size < 128) break;
    }
    if (!reserveSpace()) return { ...denied, status: "capacity_exceeded" };
    const entry = { ...identity, id: body.requestId, viewerWs: ws, requestOrder: order, inputStatusUnknown,
      target: { kind: "desktop", label: "Macのリモート操作" }, origin: "Mac全体", status: "pending", createdAt: new Date(now()).toISOString(), run: null };
    entries.set(entry.id, entry); devices.set(ws, auth); diagnose(entry, "prepared");
    sendEnvelope(ws, { channel: "control", op: "browser.control.request", payload: card(entry) });
    return card(entry);
  }
  async function start(entry, ws, controlId, remotePIN = false) {
    if (entry.development && (entry.run || !ready(entry, ws))) { finish(entry, "cancelled"); return result(entry); }
    if (entry.run?.ws === ws && entry.run.id === controlId) return result(entry);
    if (entry.relocking) await entry.relocking;
    const order = ++ordering, deadline = Date.now() + 5000;
    while (!appControl.browserConnectionReady(ws, entry)) {
      if (terminal.has(entry.status) || !isSessionActive(entry.deviceSessionId)) { if (!terminal.has(entry.status)) finish(entry, "expired"); return result(entry); }
      if (Date.now() >= deadline) return { status: "request_unavailable" };
      await delay(25);
    }
    if (terminal.has(entry.status) || computer(entry) && order < latestComputerStart) return result(entry);
    if (!isSessionActive(entry.deviceSessionId)) { finish(entry, "expired"); return result(entry); }
    if (entry.relocking || entry.run?.awaitingPIN || entry.run?.pinSent ||
        entry.run && entry.reopenedAt != null && !remotePIN) return { status: "request_unavailable" };
    const takeover = computer(entry) && !entry.opened;
    const competing = () => [...entries.values()].filter((other) => other !== entry && reserved(other));
    const blocked = () => competing().some((other) => !takeover
      || other.subjectId !== entry.subjectId || other.deviceSessionId !== entry.deviceSessionId);
    if (blocked()) { entry.failureCode = "desktop_control_busy"; finish(entry, "failed"); return result(entry); }
    if (computer(entry)) { latestComputerStart = order; entry.opened = true; }
    if (entry.run) pause(entry, true);
    if (takeover) for (const other of entries.values()) if (other !== entry && !terminal.has(other.status)
      && other.subjectId === entry.subjectId && other.deviceSessionId === entry.deviceSessionId) {
      finish(other, "cancelled"); entry.inputStatusUnknown ||= other.inputStatusUnknown === true;
    }
    const previous = Promise.all([...preparing]);
    let transitioned;
    const preparation = new Promise((resolve) => { transitioned = resolve; });
    preparing.add(preparation);
    const run = { id: controlId, ws, remotePIN, controller: new AbortController(), browser: null, queue: Promise.resolve(), queued: 0,
      sequence: 0, framesSent: 0, renderAckCommands: 0, startedAt: now() };
    clearTimeout(entry.expiryTimer);
    entry.run = run; entry.viewerWs = ws; entry.status = "starting"; diagnose(entry, "start");
    try {
      await previous;
      const stopped = stopping, safelyStopped = await stopped;
      if (stopping === stopped) stopping = Promise.resolve(true);
      if (!safelyStopped) throw failure("desktop_control_unavailable");
      if (entry.run !== run || computer(entry) && order !== latestComputerStart || !ready(entry, ws)) return result(entry);
      if (blocked()) throw failure("desktop_control_busy");
      run.browser = await prepareDesktop(entry.target, { signal: run.controller.signal, remotePIN,
        onDevelopmentReady: entry.development && (() => {
          if (entry.run !== run || !ready(entry, ws)) return;
          finish(entry, entry.status === "active" && run.pinSent ? "completed" : "failed");
        }),
        onInvalidated: (reason) => {
          if (entry.development && entry.status === "completed") return entry.development.onInvalidated();
          if (entry.run !== run) return;
          diagnose(entry, "interrupted", ["connection_closed", "command_timeout", "frame_timeout", "render_ack_timeout"].includes(reason) ? reason : "connection_closed");
          finish(entry, "control_status_unknown");
        },
        onFrame: (frame) => { if (send(entry, run, "browser.control.frame", frame)) {
          run.framesSent++; if (!run.firstFrameSent) { run.firstFrameSent = true; diagnose(entry, "frame_sent"); }
        } },
        onViewInvalidated: () => send(entry, run, "browser.control.view_invalidated", {}),
        onFocus: (focus) => send(entry, run, "browser.control.focus", focus),
      });
      if (entry.run !== run) { await run.browser.close(); return result(entry); }
      if (!ready(entry, ws)) return result(entry);
      const pinKey = await run.browser.start();
      if (entry.run === run && ready(entry, ws)) {
        entry.status = "active";
        if (entry.development || remotePIN && pinKey) {
          run.awaitingPIN = true;
          return { ...result(entry), pinKey };
        }
      }
    } catch (error) { if (error?.stopUnconfirmed && run.browser) trackClose(Promise.reject(error));
      if (entry.run === run) {
        entry.failureCode = (entry.development || remotePIN) && error?.code === "stale_focus" ? "desktop_pin_unavailable" :
          desktopFailures.has(error?.code) ? error.code : "desktop_control_unavailable";
        finish(entry, "failed", entry.failureCode);
      }
    } finally { preparing.delete(preparation); transitioned(); }
    return result(entry);
  }
  function command(ws, payload, auth) {
    prune();
    const entry = entries.get(payload?.requestId);
    const denied = { status: "request_unavailable" };
    if (!entry || !owns(entry, auth) || entry.development && entry.viewerWs !== ws) return Promise.resolve(denied);
    const keys = Object.keys(payload).sort().join(","), action = payload.action;
    if (action === "startRemote") {
      if (entry.development || computer(entry) && (entry.opened || entry.viewerWs !== ws) || typeof payload.controlId !== "string" || !uuid.test(payload.controlId) || payload.controlId === entry.lastControlId) return Promise.resolve(denied);
      if (terminal.has(entry.status)) {
        if (!reopenable(entry) || keys !== "action,controlId,requestId,target") return Promise.resolve(denied);
        let target;
        try { target = normalizeAppControlTarget(payload.target); } catch { return Promise.resolve(denied); }
        if (JSON.stringify(target) !== JSON.stringify(entry.conversation) || !appControl.browserConnectionReady(ws, entry)) return Promise.resolve(denied);
        if ([...entries.values()].some(reserved)) return Promise.resolve({ ...denied, failureCode: "desktop_control_busy" });
        entry.reopenedAt = now();
        delete entry.finishedAt;
        delete entry.failureCode;
        markPending(entry);
        if (entry.conversation.kind === "session") onSessionControl?.(entry.conversation.sessionRef);
      } else if (keys !== "action,controlId,requestId") return Promise.resolve(denied);
      return start(entry, ws, payload.controlId, true);
    }
    if (terminal.has(entry.status)) return Promise.resolve(denied);
    if (action === "cancel" && keys === "action,requestId") {
      if (entry.reopenedAt != null && entry.run) return Promise.resolve(denied);
      return finish(entry, "cancelled").then(() => result(entry));
    }
    if (action === "finish" && keys === "action,requestId" && !entry.run) { finish(entry, entry.development ? "cancelled" : "completed"); return Promise.resolve(result(entry)); }
    if (!uuid.test(payload.controlId)) return Promise.resolve({ status: "invalid_command" });
    if (action === "start" && keys === "action,controlId,requestId") {
      if (entry.reopenedAt != null && entry.lastControlId === payload.controlId) return Promise.resolve(denied);
      return start(entry, ws, payload.controlId);
    }
    const run = entry.run;
    if (!run || run.ws !== ws || run.id !== payload.controlId) return Promise.resolve({ status: "request_unavailable" });
    if (action === "cancel" && keys === "action,controlId,requestId" && !entry.development && !computer(entry)) {
      if (run.sequence) entry.inputStatusUnknown = true;
      return finish(entry, "failed").then(() => result(entry));
    }
    if (action === "pause" && keys === "action,controlId,requestId") return pause(entry, run.queued > 0).then(() => result(entry));
    if (!ready(entry, ws)) return Promise.resolve(result(entry));
    if (entry.development || run.awaitingPIN) {
      if (action === "finish") return finish(entry, entry.development ? "cancelled" : "completed").then(() => result(entry));
      if (action !== "submitPIN" || keys !== "action,controlId,requestId,sealed" || run.pinSent || entry.status !== "active"
        || typeof payload.sealed !== "string" || !/^[A-Za-z0-9+/]{116,160}={0,2}$/.test(payload.sealed)) {
        return Promise.resolve({ status: "invalid_command" });
      }
      run.pinSent = true;
      return run.browser.submitPIN(payload.sealed).then(() => {
        run.awaitingPIN = false;
      }).catch(() => {
        if (entry.run === run) return finish(entry, "control_status_unknown");
      }).then(() => result(entry));
    }
    if (action === "ack") {
      if (keys !== "action,controlId,frameId,requestId" || !Number.isSafeInteger(payload.frameId) || payload.frameId < 1) return Promise.resolve({ status: "invalid_command" });
      run.renderAckCommands++;
      if (run.firstFrameSent && !run.firstAck) { run.firstAck = true; diagnose(entry, "render_ack_received"); }
      void run.browser?.ack(payload.frameId).catch(() => { if (entry.run === run) finish(entry, "control_status_unknown"); });
      return Promise.resolve(result(entry));
    }
    if (action === "input") {
      if (keys !== "action,controlId,frameId,input,requestId,sequence" || !Number.isSafeInteger(payload.frameId) || payload.frameId < 1 || !validBrowserControlInput(payload.input)
        || !Number.isSafeInteger(payload.sequence) || payload.sequence !== run.sequence + 1) return Promise.resolve({ status: "invalid_command" });
    } else if (action !== "finish" || keys !== "action,controlId,requestId") return Promise.resolve({ status: "invalid_command" });
    if (run.queued >= 32) { pause(entry, true); return Promise.resolve(result(entry)); }
    if (action === "input") run.sequence = payload.sequence;
    run.queued++;
    const work = run.queue.then(async () => {
      if (entry.run !== run || !ready(entry, ws)) return result(entry);
      try {
        if (action === "finish") await finish(entry, "completed");
        else if (entry.status === "active") await run.browser.input(payload.input, payload.frameId);
        else return result(entry);
      } catch (error) {
        if (entry.run !== run) return result(entry);
        if (["stale_frame", "stale_focus"].includes(error?.code) && action === "input") return { ...result(entry), inputStatus: "not_applied" };
        finish(entry, "control_status_unknown");
      }
      return result(entry);
    }).finally(() => { run.queued--; });
    run.queue = work.catch(() => {}); return work;
  }
  return { request, getResult, cancel, prepareDevelopment,
    handleMessage(ws, message, auth) {
      if (message.channel !== "control" || !["browser.control.command", "browser.control.sync", "browser.control.desktop.request"].includes(message.op)) return false;
      if (message.op === "browser.control.desktop.request") {
        void desktopRequest(ws, message.payload, auth).then((payload) => {
          if (message.requestId) sendEnvelope(ws, { channel: "control", op: "browser.control.desktop.request.result", requestId: message.requestId, payload });
        }).catch(() => { if (message.requestId) sendEnvelope(ws, { channel: "control", op: "browser.control.desktop.request.result", requestId: message.requestId,
          payload: { requestId: message.payload?.requestId, status: "request_unavailable" } }); });
      } else if (message.op === "browser.control.sync") {
        prune();
        const valid = auth?.local === false && typeof auth.sessionId === "string" && typeof auth.ownerSubjectId === "string";
        if (valid) devices.set(ws, auth);
        sendEnvelope(ws, { channel: "control", op: "browser.control.sync.result", requestId: message.requestId || "",
          payload: { requests: valid ? [...entries.values()].filter((entry) => !entry.development && owns(entry, auth)).map(card) : [] } });
      } else void command(ws, message.payload, auth).then((payload) => {
        if (message.requestId) sendEnvelope(ws, { channel: "control", op: "browser.control.command.result", requestId: message.requestId, payload });
      }).catch(() => {});
      return true;
    },
    disconnect(ws) {
      devices.delete(ws);
      for (const entry of entries.values()) if (entry.run?.ws === ws || entry.development && entry.viewerWs === ws) pause(entry, true);
    },
    refreshConnection(ws) { for (const entry of entries.values()) if ((entry.run?.ws === ws || computer(entry) && entry.viewerWs === ws) && !terminal.has(entry.status)) ready(entry, ws); },
    close() { for (const entry of entries.values()) finish(entry, "cancelled"); entries.clear(); devices.clear(); },
  };
}

// The local agent can request/cancel takeover and read fixed status. User actions/images have no HTTP endpoint.
export function createBrowserControlHttp({ service, json, readJsonBody }) {
  return async (req, res, pathname) => {
    if (!pathname.startsWith("/browser-control/")) return false;
    if (!req[RUNNER_AUTHENTICATION]?.local) { json(res, 403, { status: "local_control_required" }); return true; }
    const subjectId = req[RUNNER_AUTHENTICATION].ownerSubjectId;
    try {
      if (req.method === "POST" && pathname === "/browser-control/requests") json(res, 200, await service.request(subjectId, await readJsonBody(req, 8192)));
      else if (req.method === "POST" && /^\/browser-control\/requests\/[a-f0-9-]{36}\/cancel$/.test(pathname)) {
        const body = await readJsonBody(req, 8192);
        if (body?.requestId !== pathname.split("/").at(-2)) throw failure("invalid_request");
        json(res, 200, service.cancel(subjectId, body));
      }
      else if (req.method === "GET" && /^\/browser-control\/requests\/[a-f0-9-]{36}$/.test(pathname)) json(res, 200, service.getResult(subjectId, pathname.split("/").at(-1)));
      else json(res, 404, { status: "not_found" });
    } catch (error) { json(res, 400, { status: requestErrors.has(error?.code) ? error.code : "browser_control_unavailable" }); }
    return true;
  };
}
