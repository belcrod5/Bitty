import { setTimeout as delay } from "node:timers/promises";
import { RUNNER_AUTHENTICATION } from "./runner-login-http.mjs";
import { validBrowserControlInput } from "./remote-control-input.mjs";
import { prepareDesktopControl, validateDesktopControlTarget, desktopFailures } from "./desktop-control.mjs";

const PENDING_TTL_MS = 24 * 60 * 60_000;
const failure = (code) => Object.assign(new Error(code), { code });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const terminal = new Set(["completed", "cancelled", "expired", "invalidated", "failed", "control_status_unknown"]);
const requestErrors = new Set(["context_expired", "capability_unsupported", "session_unresolved", "request_conflict", "request_unavailable", "capacity_exceeded", "desktop_control_busy"]);

export function createBrowserControlService({ appControl, sendEnvelope, onSessionControl, prepareDesktop = prepareDesktopControl, approvedTask, isSessionActive = () => true, now = Date.now, log } = {}) {
  // A trusted caller supplies one verified approval and a document-bound adapter.
  // Never accept grants over the wire or fall back to the ordinary Mac input path.
  if (approvedTask !== undefined) {
    if (!approvedTask || prepareDesktop === prepareDesktopControl || typeof prepareDesktop !== "function"
      || typeof approvedTask.requestId !== "string" || !uuid.test(approvedTask.requestId)
      || ![approvedTask.documentId, approvedTask.ownerSubjectId, approvedTask.sessionId].every((id) => typeof id === "string" && id)
      || !Number.isSafeInteger(approvedTask.expiresAt) || !Array.isArray(approvedTask.texts)
      || !approvedTask.texts.length || ![...approvedTask.texts].every((text) => validBrowserControlInput({ type: "text", text }))) throw failure("invalid_request");
    approvedTask = Object.freeze({ ...approvedTask, texts: Object.freeze([...approvedTask.texts]) });
  }
  let claimed = false;
  const entries = new Map(), devices = new Map();
  let ordering = 0, latestComputerStart = 0, stopping = Promise.resolve(true);
  const preparing = new Set();
  const computer = (entry) => entry.conversation?.kind === "computer";
  const reserved = (entry) => !terminal.has(entry.status) && (!computer(entry) || entry.run);
  const sameDevice = (entry, auth) => entry.subjectId === auth.ownerSubjectId && entry.deviceSessionId === auth.sessionId;
  function trackClose(closing) {
    const closed = Promise.resolve(closing).then(() => true, () => false);
    stopping = Promise.all([stopping, closed]).then((results) => results.every(Boolean));
  }
  const expired = (entry) => !isSessionActive(entry.deviceSessionId) || approvedTask && now() >= approvedTask.expiresAt;
  function ready(entry, ws) {
    if (expired(entry)) { finish(entry, "expired"); return false; }
    if (!appControl.browserConnectionReady(ws, entry)) {
      if (computer(entry)) finish(entry, "cancelled"); else detach(entry, true);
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
    try { log?.({ requestId: entry.id, phase, elapsedMs: Math.max(0, now() - (run?.startedAt ?? now())), ...(reason ? { reason } : {}),
      ...(terminal.has(phase) || phase === "interrupted" ? { framesSent: run?.framesSent || 0, renderAckCommands: run?.renderAckCommands || 0 } : {}) }); } catch {}
  }
  function markPending(entry) {
    entry.status = "pending";
    if (entry.conversation.kind !== "session") return;
    clearTimeout(entry.expiryTimer);
    // Expire abandoned cards even when no further browser requests trigger prune().
    const remaining = PENDING_TTL_MS - (now() - Date.parse(entry.createdAt));
    entry.expiryTimer = setTimeout(() => finish(entry, "expired"), remaining);
    entry.expiryTimer.unref?.();
  }
  function release(entry) {
    const run = entry.run; entry.run = null;
    if (run?.browser) {
      try { trackClose(run.browser.close()); } catch { trackClose(Promise.reject(failure("desktop_control_unavailable"))); }
    }
    run?.controller.abort();
  }
  function detach(entry, uncertain = false) {
    if (approvedTask) return finish(entry, "cancelled");
    const run = entry.run;
    if (uncertain && run?.sequence) entry.inputStatusUnknown = true;
    release(entry);
    if (terminal.has(entry.status)) return;
    markPending(entry);
    if (run) { try { sendEnvelope(run.ws, { channel: "control", op: "browser.control.resolved", payload: { ...result(entry), controlId: run.id } }); } catch {} }
  }
  function finish(entry, status, reason, socket) {
    if (terminal.has(entry.status)) return;
    const run = entry.run;
    const uncertain = approvedTask ? run?.inputPending : status === "cancelled" && run?.queued > 0 && run.sequence > 0;
    if (uncertain) entry.inputStatusUnknown = true;
    entry.status = status; entry.finishedAt = now(); diagnose(entry, status, reason, run); release(entry);
    clearTimeout(entry.expiryTimer);
    if (entry.conversation.kind === "session") onSessionControl?.(null);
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
      if (!terminal.has(entry.status) && (expired(entry) || !entry.run && now() - Date.parse(entry.createdAt) >= PENDING_TTL_MS)) finish(entry, "expired");
      if (entry.finishedAt && now() - entry.finishedAt >= 15 * 60_000) entries.delete(id);
    }
  }
  async function request(subjectId, body) {
    if (approvedTask) throw failure("request_unavailable");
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
    if (replaced && (!body.replace || !matchesContext(replaced, subjectId, context))) throw failure("desktop_control_busy");
    if (entries.size >= 128) throw failure("capacity_exceeded");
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
    if (approvedTask && (body.requestId !== approvedTask.requestId || auth.ownerSubjectId !== approvedTask.ownerSubjectId
      || auth.sessionId !== approvedTask.sessionId || now() >= approvedTask.expiresAt)) return denied;
    const order = ++ordering;
    const identity = { subjectId: auth.ownerSubjectId, deviceSessionId: auth.sessionId, conversation: { kind: "computer" } };
    const deadline = Date.now() + 5000;
    while (!appControl.browserConnectionReady(ws, identity)) {
      if (approvedTask || !isSessionActive(auth.sessionId) || Date.now() >= deadline) return denied;
      await delay(25);
    }
    if (!isSessionActive(auth.sessionId)) return denied;
    prune();
    const previous = entries.get(body.requestId);
    if (previous) return sameDevice(previous, auth) && computer(previous) ? card(previous) : denied;
    if (approvedTask && claimed) return denied;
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
    const entry = { ...identity, id: body.requestId, viewerWs: ws, requestOrder: order, inputStatusUnknown,
      target: { kind: "desktop", label: "Macのリモート操作" }, origin: "Mac全体", status: "pending", createdAt: new Date(now()).toISOString(), run: null };
    if (approvedTask) {
      claimed = true;
      entry.expiryTimer = setTimeout(() => finish(entry, "expired"), approvedTask.expiresAt - now());
      entry.expiryTimer.unref?.();
    }
    entries.set(entry.id, entry); devices.set(ws, auth); diagnose(entry, "prepared");
    sendEnvelope(ws, { channel: "control", op: "browser.control.request", payload: card(entry) });
    return card(entry);
  }
  async function start(entry, ws, controlId) {
    if (entry.run?.ws === ws && entry.run.id === controlId) return result(entry);
    if (approvedTask && (entry.opened || entry.viewerWs !== ws)) return { status: "request_unavailable" };
    const order = ++ordering, deadline = Date.now() + 5000;
    while (!appControl.browserConnectionReady(ws, entry)) {
      if (approvedTask) { finish(entry, "cancelled"); return result(entry); }
      if (terminal.has(entry.status) || !isSessionActive(entry.deviceSessionId)) { if (!terminal.has(entry.status)) finish(entry, "expired"); return result(entry); }
      if (Date.now() >= deadline) return { status: "request_unavailable" };
      await delay(25);
    }
    if (terminal.has(entry.status) || computer(entry) && order < latestComputerStart) return result(entry);
    if (!isSessionActive(entry.deviceSessionId)) { finish(entry, "expired"); return result(entry); }
    const takeover = computer(entry) && !entry.opened;
    const competing = () => [...entries.values()].filter((other) => other !== entry && reserved(other));
    const blocked = () => competing().some((other) => !takeover
      || other.subjectId !== entry.subjectId || other.deviceSessionId !== entry.deviceSessionId);
    if (blocked()) { entry.failureCode = "desktop_control_busy"; finish(entry, "failed"); return result(entry); }
    if (computer(entry)) { latestComputerStart = order; entry.opened = true; }
    if (entry.run) detach(entry, true);
    if (takeover) for (const other of entries.values()) if (other !== entry && !terminal.has(other.status)
      && other.subjectId === entry.subjectId && other.deviceSessionId === entry.deviceSessionId) {
      finish(other, "cancelled"); entry.inputStatusUnknown ||= other.inputStatusUnknown === true;
    }
    const previous = Promise.all([...preparing]);
    let transitioned;
    const preparation = new Promise((resolve) => { transitioned = resolve; });
    preparing.add(preparation);
    const run = { id: controlId, ws, controller: new AbortController(), browser: null, queue: Promise.resolve(), queued: 0,
      sequence: 0, framesSent: 0, renderAckCommands: 0, startedAt: now() };
    if (!approvedTask) clearTimeout(entry.expiryTimer);
    entry.run = run; entry.viewerWs = ws; entry.status = "starting"; diagnose(entry, "start");
    try {
      await previous;
      const stopped = stopping, safelyStopped = await stopped;
      if (stopping === stopped) stopping = Promise.resolve(true);
      if (!safelyStopped) throw failure("desktop_control_unavailable");
      if (entry.run !== run || computer(entry) && order !== latestComputerStart || !ready(entry, ws)) return result(entry);
      if (blocked()) throw failure("desktop_control_busy");
      run.browser = await prepareDesktop(entry.target, { signal: run.controller.signal, approvedTask,
        onInvalidated: (reason) => { if (entry.run === run) {
          diagnose(entry, "interrupted", ["connection_closed", "command_timeout", "frame_timeout", "render_ack_timeout"].includes(reason) ? reason : "connection_closed");
          finish(entry, "control_status_unknown");
        } },
        onFrame: (frame) => { if (send(entry, run, "browser.control.frame", frame)) {
          run.framesSent++; if (!run.firstFrameSent) { run.firstFrameSent = true; diagnose(entry, "frame_sent"); }
        } },
        onViewInvalidated: () => approvedTask ? finish(entry, "invalidated") : send(entry, run, "browser.control.view_invalidated", {}),
        onFocus: (focus) => send(entry, run, "browser.control.focus", focus),
      });
      if (entry.run !== run) { await run.browser.close(); return result(entry); }
      if (!ready(entry, ws)) return result(entry);
      if (approvedTask && run.browser.documentId !== approvedTask.documentId) throw failure("desktop_control_unavailable");
      await run.browser.start();
      if (entry.run === run) entry.status = "active";
    } catch (error) { if (error?.stopUnconfirmed && run.browser) trackClose(Promise.reject(error));
      if (entry.run === run) {
        entry.failureCode = desktopFailures.has(error?.code) ? error.code : "desktop_control_unavailable";
        finish(entry, "failed", entry.failureCode);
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
    if (!approvedTask && action === "finish" && keys === "action,requestId" && !entry.run) { finish(entry, "completed"); return Promise.resolve(result(entry)); }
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
      const ack = run.browser?.ack(payload.frameId).catch(() => { if (entry.run === run) finish(entry, "control_status_unknown"); });
      if (approvedTask && ack) return ack.then(() => result(entry));
      return Promise.resolve(result(entry));
    }
    // Keep the checked values stable until the queue actually dispatches them.
    const { frameId } = payload;
    const input = approvedTask ? { ...payload.input } : payload.input;
    if (action === "input") {
      if (keys !== "action,controlId,frameId,input,requestId,sequence" || !Number.isSafeInteger(frameId) || frameId < 1 || !validBrowserControlInput(input)
        || !Number.isSafeInteger(payload.sequence) || payload.sequence !== run.sequence + 1) return Promise.resolve({ status: "invalid_command" });
      if (approvedTask && (entry.status !== "active" || input.type !== "text" || !input.focusRevision
        || input.text !== approvedTask.texts[run.sequence])) return Promise.resolve({ status: "invalid_command" });
    } else if (action !== "finish" || keys !== "action,controlId,requestId"
      || approvedTask && run.sequence !== approvedTask.texts.length) return Promise.resolve({ status: "invalid_command" });
    if (run.queued >= 32) { detach(entry, true); return Promise.resolve(result(entry)); }
    if (action === "input") run.sequence = payload.sequence;
    run.queued++;
    const work = run.queue.then(async () => {
      if (entry.run !== run || !ready(entry, ws)) return result(entry);
      try {
        if (action === "finish") {
          if (approvedTask) {
            const browser = run.browser;
            run.browser = null;
            await browser.close();
          }
          finish(entry, "completed");
        } else if (entry.status === "active") {
          if (approvedTask && run.browser.documentId !== approvedTask.documentId) throw failure("stale_focus");
          run.inputPending = true;
          await run.browser.input(input, frameId);
          run.inputPending = false;
        }
      } catch (error) {
        if (entry.run !== run) return result(entry);
        if (["stale_frame", "stale_focus"].includes(error?.code) && action === "input") {
          run.inputPending = false;
          if (approvedTask) finish(entry, "invalidated");
          return { ...result(entry), inputStatus: "not_applied" };
        }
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
    disconnect(ws) {
      devices.delete(ws);
      for (const entry of entries.values()) {
        if (approvedTask && entry.viewerWs === ws) finish(entry, "cancelled");
        else if (entry.run?.ws === ws) detach(entry, true);
      }
    },
    refreshConnection(ws) { for (const entry of entries.values()) if ((entry.run?.ws === ws || computer(entry) && entry.viewerWs === ws) && !terminal.has(entry.status)) ready(entry, ws); },
    close() {
      if (approvedTask) claimed = true;
      for (const entry of entries.values()) finish(entry, "cancelled");
      entries.clear(); devices.clear();
    },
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
