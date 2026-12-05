import { setTimeout as delay } from "node:timers/promises";
import { RUNNER_AUTHENTICATION } from "./runner-login-http.mjs";
import { prepareBrowserControl, validateBrowserControlTarget } from "./browser-control-cdp.mjs";
import { validBrowserControlInput } from "./remote-control-input.mjs";
import { prepareDesktopControl, validateDesktopControlTarget, desktopFailures } from "./desktop-control.mjs";

const failure = (code) => Object.assign(new Error(code), { code });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const terminal = new Set(["completed", "cancelled", "expired", "invalidated", "failed", "control_status_unknown"]);
const requestErrors = new Set(["context_expired", "capability_unsupported", "session_unresolved", "request_conflict", "request_unavailable", "capacity_exceeded", "desktop_control_busy"]);
const extensionErrors = new Set(["browser_extension_not_connected", "browser_extension_ambiguous", "browser_extension_connection_changed", "browser_extension_timeout", "browser_extension_update_required"]);

export function createBrowserControlService({ appControl, sendEnvelope, extension, prepare = prepareBrowserControl, prepareDesktop = prepareDesktopControl, isSessionActive = () => true, now = Date.now, log } = {}) {
  const entries = new Map(), devices = new Map();
  let ordering = 0, latestComputerStart = 0, recoveryRequired = false, stopping = Promise.resolve(true);
  const preparing = new Set();
  const computer = (entry) => entry.conversation?.kind === "computer";
  const reserved = (entry) => !terminal.has(entry.status) && (!computer(entry) || entry.run);
  const sameDevice = (entry, auth) => entry.subjectId === auth.ownerSubjectId && entry.deviceSessionId === auth.sessionId;
  function trackClose(closing) {
    const closed = Promise.resolve(closing).then(() => true, () => false);
    stopping = Promise.all([stopping, closed]).then((results) => results.every(Boolean));
  }
  function ready(entry, ws) {
    if (!isSessionActive(entry.deviceSessionId)) { finish(entry, "expired"); return false; }
    if (!appControl.browserConnectionReady(ws, entry)) {
      if (computer(entry)) finish(entry, "cancelled"); else detach(entry, true);
      return false;
    }
    return true;
  }
  const result = (entry) => ({ requestId: entry.id, status: entry.status, ...(entry.inputStatusUnknown ? { inputStatusUnknown: true } : {}), ...(entry.failureCode ? { failureCode: entry.failureCode } : {}) });
  const card = (entry) => ({ ...result(entry), target: entry.conversation, origin: entry.origin, label: entry.target.label, createdAt: entry.createdAt, ...(entry.target.kind === "desktop" ? { scope: "desktop" } : {}) });
  const owns = (entry, auth) => auth?.local === false && auth.ownerSubjectId === entry.subjectId && auth.sessionId === entry.deviceSessionId && isSessionActive(entry.deviceSessionId);
  const matchesContext = (entry, subjectId, context) => entry.subjectId === subjectId && entry.deviceSessionId === context.deviceSessionId
    && JSON.stringify(entry.conversation) === JSON.stringify(context.origin.target);
  function diagnose(entry, phase, reason, run = entry.run, command) {
    try { log?.({ requestId: entry.id, phase, elapsedMs: Math.max(0, now() - (run?.startedAt ?? now())), ...(reason ? { reason } : {}), ...(command ? { commandMethod: command.method, commandScope: command.scope } : {}),
      ...(terminal.has(phase) || phase === "interrupted" ? { framesSent: run?.framesSent || 0, renderAckCommands: run?.renderAckCommands || 0 } : {}) }); } catch {}
  }
  function detach(entry, uncertain = false) {
    const run = entry.run; entry.run = null;
    if (uncertain && run?.sequence) entry.inputStatusUnknown = true;
    if (run?.browser) {
      try { trackClose(run.browser.close()); } catch { trackClose(Promise.reject(failure("desktop_control_unavailable"))); }
    }
    run?.controller.abort();
    if (!terminal.has(entry.status)) entry.status = "pending";
    if (run && entry.status === "pending") { try { sendEnvelope(run.ws, { channel: "control", op: "browser.control.resolved", payload: { ...result(entry), controlId: run.id } }); } catch {} }
    return run;
  }
  function finish(entry, status, reason, socket) {
    if (terminal.has(entry.status)) return;
    const run = entry.run;
    if (status === "cancelled" && run?.queued > 0 && run.sequence > 0) entry.inputStatusUnknown = true;
    entry.status = status; entry.finishedAt = now(); diagnose(entry, status, reason, run); detach(entry);
    const sockets = new Set([socket, run?.ws, ...[...devices].filter(([, auth]) => owns(entry, auth)).map(([ws]) => ws)]);
    for (const ws of sockets) { if (ws) { try { sendEnvelope(ws, { channel: "control", op: "browser.control.resolved", payload: result(entry) }); } catch {} } }
  }
  function send(entry, run, op, payload) {
    if (entry.run !== run) return false;
    if (!ready(entry, run.ws)) return false;
    try {
      if ((run.ws.bufferedAmount || 0) > 2 * 1024 * 1024 || sendEnvelope(run.ws, { channel: "control", op, payload: { requestId: entry.id, controlId: run.id, ...payload } }) === false) {
        detach(entry, true); return false;
      }
      return true;
    } catch { detach(entry, true); return false; }
  }
  function prune() {
    for (const [id, entry] of entries) {
      if (!terminal.has(entry.status) && (!isSessionActive(entry.deviceSessionId) || !entry.run && now() - Date.parse(entry.createdAt) >= 24 * 60 * 60_000)) finish(entry, "expired");
      if (entry.finishedAt && now() - entry.finishedAt >= 15 * 60_000) entries.delete(id);
    }
  }
  async function request(subjectId, body) {
    prune();
    if (!body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).some((key) => !["requestId", "context", "target", "replace"].includes(key))
      || body.replace !== undefined && body.replace !== true
      || !uuid.test(body.requestId) || typeof body.context !== "string" || !/^ctx_[a-f0-9-]{36}$/.test(body.context)) throw failure("invalid_request");
    const target = body.target?.kind === "desktop" ? validateDesktopControlTarget(body.target) : validateBrowserControlTarget(body.target);
    const page = target.kind === "desktop" ? "desktop:main" : target.targetId || new URL(target.cdpUrl).pathname.split("/").at(-1);
    const canonical = JSON.stringify({ context: body.context, target, ...(body.replace ? { replace: true } : {}) });
    const previous = entries.get(body.requestId);
    if (previous) {
      if (previous.subjectId !== subjectId || previous.canonical !== canonical) throw failure("request_conflict");
      return result(previous);
    }
    const context = appControl.resolveBrowserContext(subjectId, body.context), conversation = context.origin.target;
    if (conversation.kind === "session" && !conversation.sessionRef.nativeSessionId) throw failure("session_unresolved");
    const active = [...entries.values()].filter(reserved);
    const replaced = active.find((entry) => entry.page === page);
    // A desktop reservation excludes page control too: the Mac has one shared cursor and focus.
    if (active.some((entry) => entry !== replaced && (target.kind === "desktop" || entry.target.kind === "desktop"))) throw failure("desktop_control_busy");
    if (replaced && (body.replace ? !matchesContext(replaced, subjectId, context) : target.kind === "desktop")) throw failure(target.kind === "desktop" ? "desktop_control_busy" : "request_unavailable");
    if (entries.size >= 128 || active.length - (replaced && body.replace ? 1 : 0) >= 8 || replaced && !body.replace) throw failure("capacity_exceeded");
    if (replaced) finish(replaced, "cancelled", undefined, context.ws);
    const entry = { id: body.requestId, subjectId, deviceSessionId: context.deviceSessionId, canonical, page, conversation, target,
      origin: target.kind === "desktop" ? "Mac全体" : replaced?.origin ?? target.origin, status: "pending", createdAt: new Date(now()).toISOString(), run: null, inputStatusUnknown: replaced?.inputStatusUnknown === true };
    entries.set(entry.id, entry); diagnose(entry, "prepared");
    // Card metadata is independent of a live browser or socket. A reconnect sync recovers missed delivery.
    const sockets = new Set([context.ws, ...[...devices].filter(([, auth]) => owns(entry, auth)).map(([ws]) => ws)]);
    for (const ws of sockets) { try { sendEnvelope(ws, { channel: "control", op: "browser.control.request", payload: card(entry) }); } catch {} }
    return result(entry);
  }
  function getResult(subjectId, id) {
    prune(); const entry = entries.get(id);
    return !entry || entry.subjectId !== subjectId ? { requestId: id, status: "not_found" } : result(entry);
  }
  function cancel(subjectId, body) {
    prune();
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !["requestId", "context"].includes(key))
      || !uuid.test(body.requestId) || typeof body.context !== "string" || !/^ctx_[a-f0-9-]{36}$/.test(body.context)) throw failure("invalid_request");
    const context = appControl.resolveBrowserContext(subjectId, body.context), entry = entries.get(body.requestId);
    if (!entry || !matchesContext(entry, subjectId, context)) throw failure("request_unavailable");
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
    if (entries.size >= 128) return { ...denied, status: "capacity_exceeded" };
    const entry = { ...identity, id: body.requestId, viewerWs: ws, requestOrder: order, page: "desktop:main", inputStatusUnknown,
      target: { kind: "desktop", label: "Macのリモート操作" }, origin: "Mac全体", status: "pending", createdAt: new Date(now()).toISOString(), run: null };
    entries.set(entry.id, entry); devices.set(ws, auth); diagnose(entry, "prepared");
    sendEnvelope(ws, { channel: "control", op: "browser.control.request", payload: card(entry) });
    return card(entry);
  }
  async function start(entry, ws, controlId) {
    if (entry.run?.ws === ws && entry.run.id === controlId) return result(entry);
    const order = ++ordering, deadline = Date.now() + 5000;
    while (!appControl.browserConnectionReady(ws, entry)) {
      if (terminal.has(entry.status) || !isSessionActive(entry.deviceSessionId)) { if (!terminal.has(entry.status)) finish(entry, "expired"); return result(entry); }
      if (Date.now() >= deadline) return { status: "request_unavailable" };
      await delay(25);
    }
    if (terminal.has(entry.status) || computer(entry) && order < latestComputerStart) return result(entry);
    if (!isSessionActive(entry.deviceSessionId)) { finish(entry, "expired"); return result(entry); }
    const takeover = computer(entry) && !entry.opened;
    const competing = () => [...entries.values()].filter((other) => other !== entry && reserved(other));
    const blocked = () => competing().some((other) => computer(entry)
      ? !takeover || other.subjectId !== entry.subjectId || other.deviceSessionId !== entry.deviceSessionId
      : entry.target.kind === "desktop" || other.target.kind === "desktop");
    if (blocked()) { entry.failureCode = "desktop_control_busy"; finish(entry, "failed"); return result(entry); }
    if (computer(entry)) { latestComputerStart = order; entry.opened = true; }
    if (entry.run) detach(entry, true);
    if (takeover) for (const other of entries.values()) if (other !== entry && !terminal.has(other.status)
      && other.subjectId === entry.subjectId && other.deviceSessionId === entry.deviceSessionId) {
      finish(other, "cancelled"); entry.inputStatusUnknown ||= other.inputStatusUnknown === true;
    }
    // Only a whole-Mac handoff waits for other prepares. Independent page controls remain parallel.
    const previous = computer(entry) ? Promise.all([...preparing]) : Promise.resolve();
    let transitioned;
    const preparation = new Promise((resolve) => { transitioned = resolve; });
    preparing.add(preparation);
    const run = { id: controlId, ws, controller: new AbortController(), browser: null, queue: Promise.resolve(), queued: 0,
      sequence: 0, framesSent: 0, renderAckCommands: 0, startedAt: now() };
    entry.run = run; entry.viewerWs = ws; entry.status = "starting"; diagnose(entry, "start");
    try {
      await previous;
      const stopped = stopping, safelyStopped = await stopped;
      if (stopping === stopped) stopping = Promise.resolve(true);
      if (!safelyStopped) { recoveryRequired = true; throw failure("desktop_control_unavailable"); }
      if (recoveryRequired && entry.target.kind !== "desktop") throw failure("desktop_control_unavailable");
      if (entry.run !== run || computer(entry) && order !== latestComputerStart || !ready(entry, ws)) return result(entry);
      if (blocked()) throw failure("desktop_control_busy");
      const desktop = entry.target.kind === "desktop";
      run.browser = await (desktop ? prepareDesktop : prepare)(desktop ? entry.target : { ...entry.target, origin: entry.origin }, { signal: run.controller.signal,
        connectExtension: (target) => extension.open(entry.subjectId, target),
        onInvalidated: (reason) => { if (entry.run === run) {
          diagnose(entry, "interrupted", ["connection_closed", "command_timeout", "frame_timeout", "render_ack_timeout"].includes(reason) ? reason : "connection_closed");
          if (desktop) finish(entry, "control_status_unknown");
          else detach(entry, true);
        } },
        onDiagnostic: (phase, command) => {
          if (entry.run !== run) return;
          if (["focus_enabled", "stream_started", "cdp_frame_received"].includes(phase)) diagnose(entry, phase);
          if (phase === "command_timeout" && ["page", "iframe"].includes(command?.scope) && typeof command?.method === "string" && /^(Page|Runtime|Input|Target|Emulation)\.[A-Za-z]+$/.test(command.method)) diagnose(entry, phase, undefined, run, command);
        },
        onFrame: (frame) => { if (send(entry, run, "browser.control.frame", frame)) {
          run.framesSent++; if (!run.firstFrameSent) { run.firstFrameSent = true; diagnose(entry, "frame_sent"); }
        } },
        onViewInvalidated: () => send(entry, run, "browser.control.view_invalidated", {}),
        onFocus: (focus) => send(entry, run, "browser.control.focus", focus),
        onOrigin: (origin) => { if (entry.run === run) { entry.origin = origin; send(entry, run, "browser.control.origin", { origin }); } },
      });
      if (entry.run !== run) { await run.browser.close(); return result(entry); }
      if (!ready(entry, ws)) return result(entry);
      if (desktop) recoveryRequired = false; // Native authenticate succeeded; the old owner is released.
      await run.browser.start();
      if (entry.run === run) entry.status = "active";
    } catch (error) { if (error?.stopUnconfirmed && run.browser) trackClose(Promise.reject(error));
      if (entry.run === run) {
        if (entry.target.kind === "desktop") entry.failureCode = desktopFailures.has(error?.code) ? error.code : "desktop_control_unavailable";
        finish(entry, "failed", extensionErrors.has(error?.code) ? error.code : entry.failureCode);
      }
    } finally { preparing.delete(preparation); transitioned(); }
    return result(entry);
  }
  function command(ws, payload, auth) {
    prune();
    const entry = entries.get(payload?.requestId);
    if (!entry || !owns(entry, auth) || terminal.has(entry.status)) return Promise.resolve({ status: "request_unavailable" });
    const keys = Object.keys(payload).sort().join(","), action = payload.action;
    if (action === "cancel" && keys === "action,requestId") { finish(entry, "cancelled"); return Promise.resolve(result(entry)); }
    if (action === "finish" && keys === "action,requestId" && !entry.run) { finish(entry, "completed"); return Promise.resolve(result(entry)); }
    if (!uuid.test(payload.controlId)) return Promise.resolve({ status: "invalid_command" });
    if (action === "start" && keys === "action,controlId,requestId") return start(entry, ws, payload.controlId);
    const run = entry.run;
    if (!run || run.ws !== ws || run.id !== payload.controlId) return Promise.resolve({ status: "request_unavailable" });
    if (action === "pause" && keys === "action,controlId,requestId") { detach(entry, run.queued > 0); return Promise.resolve(result(entry)); }
    if (!ready(entry, ws)) return Promise.resolve(result(entry));
    if (action === "ack") {
      if (keys !== "action,controlId,frameId,requestId" || !Number.isSafeInteger(payload.frameId) || payload.frameId < 1) return Promise.resolve({ status: "invalid_command" });
      run.renderAckCommands++;
      if (run.firstFrameSent && !run.firstAck) { run.firstAck = true; diagnose(entry, "render_ack_received"); }
      void run.browser?.ack(payload.frameId).catch(() => { if (entry.run === run) finish(entry, "control_status_unknown"); });
      return Promise.resolve(result(entry));
    }
    if (action === "input") {
      if (keys !== "action,controlId,frameId,input,requestId,sequence" || !Number.isSafeInteger(payload.frameId) || payload.frameId < 1 || !validBrowserControlInput(payload.input)
        || payload.input.type === "contextmenu" && entry.target.kind !== "desktop"
        || !Number.isSafeInteger(payload.sequence) || payload.sequence !== run.sequence + 1) return Promise.resolve({ status: "invalid_command" });
    } else if (action !== "finish" || keys !== "action,controlId,requestId") return Promise.resolve({ status: "invalid_command" });
    if (run.queued >= 32) { detach(entry, true); return Promise.resolve(result(entry)); }
    if (action === "input") run.sequence = payload.sequence;
    run.queued++;
    const work = run.queue.then(async () => {
      if (entry.run !== run || !ready(entry, ws)) return result(entry);
      try {
        if (action === "finish") finish(entry, "completed");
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
  return { request, getResult, cancel,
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
          payload: { requests: valid ? [...entries.values()].filter((entry) => owns(entry, auth)).map(card) : [] } });
      } else void command(ws, message.payload, auth).then((payload) => {
        if (message.requestId) sendEnvelope(ws, { channel: "control", op: "browser.control.command.result", requestId: message.requestId, payload });
      }).catch(() => {});
      return true;
    },
    disconnect(ws) { devices.delete(ws); for (const entry of entries.values()) if (entry.run?.ws === ws) detach(entry, true); },
    refreshConnection(ws) { for (const entry of entries.values()) if ((entry.run?.ws === ws || computer(entry) && entry.viewerWs === ws) && !terminal.has(entry.status)) ready(entry, ws); },
    close() { for (const entry of entries.values()) finish(entry, "cancelled"); entries.clear(); devices.clear(); },
  };
}

// The local agent can request/cancel takeover and read fixed status. User actions/images have no HTTP endpoint.
export function createBrowserControlHttp({ service, extension, json, readJsonBody }) {
  return async (req, res, pathname) => {
    if (!pathname.startsWith("/browser-control/")) return false;
    if (!req[RUNNER_AUTHENTICATION]?.local) { json(res, 403, { status: "local_control_required" }); return true; }
    const subjectId = req[RUNNER_AUTHENTICATION].ownerSubjectId;
    try {
      if (req.method === "GET" && pathname === "/browser-control/browsers") json(res, 200, extension.browsers(subjectId));
      else if (req.method === "GET" && pathname === "/browser-control/targets") {
        const url = new URL(req.url, "http://runner.local");
        json(res, 200, await extension.discover(subjectId, url.searchParams.get("origin"), url.searchParams.get("urlHash"), url.searchParams.get("browserId"), url.searchParams.get("profileId")));
      }
      else if (req.method === "POST" && pathname === "/browser-control/requests") json(res, 200, await service.request(subjectId, await readJsonBody(req, 8192)));
      else if (req.method === "POST" && /^\/browser-control\/requests\/[a-f0-9-]{36}\/cancel$/.test(pathname)) {
        const body = await readJsonBody(req, 8192);
        if (body?.requestId !== pathname.split("/").at(-2)) throw failure("invalid_request");
        json(res, 200, service.cancel(subjectId, body));
      }
      else if (req.method === "GET" && /^\/browser-control\/requests\/[a-f0-9-]{36}$/.test(pathname)) json(res, 200, service.getResult(subjectId, pathname.split("/").at(-1)));
      else json(res, 404, { status: "not_found" });
    } catch (error) { json(res, 400, { status: extensionErrors.has(error?.code) || requestErrors.has(error?.code) ? error.code : "browser_control_unavailable" }); }
    return true;
  };
}
