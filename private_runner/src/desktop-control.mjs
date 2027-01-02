import { promises as fs, constants } from "node:fs";
import { createConnection } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { validBrowserControlInput } from "./remote-control-input.mjs";

const execFileAsync = promisify(execFile);
const failure = (code = "desktop_control_unavailable") => Object.assign(new Error(code), { code });
export const desktopFailures = new Set(["desktop_app_not_installed", "desktop_app_invalid", "desktop_app_update_required", "desktop_display_unavailable", "desktop_control_busy", "desktop_permission_required", "desktop_control_unavailable"]);
const nativeErrors = new Set([...desktopFailures, "stale_frame", "stale_focus"]);

export function validateDesktopControlTarget(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.kind !== "desktop"
    || Object.keys(value).some((key) => !["kind", "label"].includes(key))
    || typeof value.label !== "string" || !value.label || value.label.length > 120 || /[\u0000-\u001f\u007f]/.test(value.label)) throw failure();
  return { kind: "desktop", label: value.label };
}

// This directory belongs to the signed app, not to a checkout or an agent session.
export async function readDesktopControlEndpoint(directory = `/private/tmp/bitty-desktop-${process.getuid()}`) {
  const folder = await fs.lstat(directory), socketPath = path.join(directory, "control.sock");
  if (!folder.isDirectory() || folder.isSymbolicLink() || folder.uid !== process.getuid() || (folder.mode & 0o777) !== 0o700) throw failure();
  const socket = await fs.lstat(socketPath);
  if (!socket.isSocket() || socket.uid !== process.getuid() || (socket.mode & 0o777) !== 0o600) throw failure();
  const file = await fs.open(path.join(directory, "session-token"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600 || info.size > 128) throw failure();
    const token = (await file.readFile("utf8")).trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw failure();
    return { socketPath, token };
  } finally { await file.close(); }
}

async function connectDesktopControl(signal) {
  if (process.platform !== "darwin") throw failure();
  const app = path.join(os.homedir(), "Applications/Bitty Desktop Control.app");
  try {
    const stat = await fs.lstat(app);
    if (!stat.isDirectory() || stat.isSymbolicLink() || ![0, process.getuid()].includes(stat.uid) || stat.mode & 0o022) throw failure("desktop_app_invalid");
  } catch (error) { throw failure(error.code === "ENOENT" ? "desktop_app_not_installed" : "desktop_app_invalid"); }
  signal?.throwIfAborted();
  try {
    await execFileAsync("/usr/bin/codesign", ["--verify", "--strict", "-R", '=identifier "com.bitty.private-runner.desktop-control" and anchor apple generic', app], { timeout: 5000, signal });
  } catch { throw failure("desktop_app_invalid"); }
  signal?.throwIfAborted();
  await execFileAsync("/usr/bin/open", ["-g", "-a", app], { timeout: 5000, signal }).catch(() => { throw failure(); });
  const deadline = Date.now() + 5000;
  while (true) {
    signal?.throwIfAborted();
    try {
      const endpoint = await readDesktopControlEndpoint();
      const socket = createConnection(endpoint.socketPath);
      await new Promise((resolve, reject) => {
        const abort = () => { socket.destroy(); reject(failure()); };
        const timer = setTimeout(abort, 1000);
        signal?.addEventListener("abort", abort, { once: true });
        const done = (error) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); socket.removeListener("error", failed); error ? reject(error) : resolve(); };
        const failed = (error) => done(error);
        socket.once("connect", () => done()); socket.once("error", failed);
      });
      return { socket, token: endpoint.token };
    } catch {
      if (signal?.aborted || Date.now() >= deadline) throw failure();
      await delay(100, undefined, { signal });
    }
  }
}

// Only the authenticated private viewer sees these frames. No capture or input endpoint is exposed to agents.
export async function prepareDesktopControl(target, { signal, onFrame, onViewInvalidated, onFocus, onInvalidated, onDevelopmentReady, connect = connectDesktopControl, development = false, remotePIN = false, timeoutMs = development || onDevelopmentReady || remotePIN ? 12000 : 5000 } = {}) {
  validateDesktopControlTarget(target);
  if (remotePIN && (development || onDevelopmentReady)) throw failure();
  const { socket, token } = await connect(signal);
  let stopped = false, active = false, relockRequired = false, sequence = 0, buffer = "", lastFrame = 0;
  const sessionId = randomUUID(), pending = new Map(), displayed = new Map();
  let closing, stopId, stopTimer, finishClose, handedOff = false, submitted = false;
  // ScreenCaptureKit can produce the first frame before startCapture returns.
  // Release it only after the helper confirms the viewer started.
  let viewing = !remotePIN, firstFrame, firstFocus, awaitingPIN = false;
  function openViewer() {
    viewing = true;
    if (firstFocus) onFocus?.(firstFocus);
    if (firstFrame && !stopped) onFrame?.(firstFrame);
    firstFocus = firstFrame = undefined;
  }
  function close(unexpected = false) {
    if (closing) return closing;
    stopped = true; active = false; displayed.clear(); firstFocus = firstFrame = undefined;
    signal?.removeEventListener("abort", abort);
    closing = new Promise((resolve, reject) => {
      finishClose = (confirmed) => {
        clearTimeout(stopTimer); finishClose = null;
        socket.destroy();
        if (confirmed) resolve();
        else reject(Object.assign(failure(), { stopUnconfirmed: true }));
      };
    });
    // Callers may close from event callbacks; handoff still awaits the original rejecting promise.
    void closing.catch(() => {});
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(failure()); }
    pending.clear();
    if (socket.destroyed) finishClose(false);
    else {
      stopId = ++sequence;
      stopTimer = setTimeout(() => finishClose?.(false), timeoutMs);
      socket.write(JSON.stringify({ id: stopId, method: "stop", sessionId }) + "\n", (error) => { if (error) finishClose?.(false); });
    }
    if (unexpected) onInvalidated?.("connection_closed");
    return closing;
  }
  const abort = () => { void close(); };
  const call = (method, fields = {}) => new Promise((resolve, reject) => {
    if (stopped || signal?.aborted || socket.destroyed) { reject(failure()); return; }
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(failure()); close(true); }, method === "submitRemotePIN" ? timeoutMs + 8000 : timeoutMs);
    pending.set(id, { method, resolve, reject, timer });
    socket.write(JSON.stringify({ id, method, ...(method === "authenticate" ? {} : { sessionId }), ...fields }) + "\n", (error) => { if (error) close(true); });
  });
  socket.on("error", () => { if (closing) finishClose?.(false); else void close(true); });
  socket.on("close", () => { if (closing) finishClose?.(false); else void close(true); });
  socket.on("data", (chunk) => {
    if (stopped && !finishClose) return;
    buffer += chunk.toString("utf8");
    if (Buffer.byteLength(buffer) > 4 * 1024 * 1024) { close(true); return; }
    while (buffer.includes("\n") && (!stopped || finishClose)) {
      const end = buffer.indexOf("\n"), line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let message;
      try { message = JSON.parse(line); } catch { close(true); return; }
      if (stopped) {
        if (message?.id === stopId) finishClose?.(message.sessionId === sessionId && !message.error && message.result?.stopped === true
            && (!relockRequired || message.result?.relocked === true));
        continue;
      }
      if (Number.isSafeInteger(message?.id) && pending.has(message.id)) {
        const request = pending.get(message.id); pending.delete(message.id); clearTimeout(request.timer);
        if ((message.sessionId !== undefined || relockRequired || remotePIN && request.method !== "authenticate") && message.sessionId !== sessionId) { request.reject(failure()); close(true); return; }
        if (message.error) {
          if (["beginDevelopment", "startDevelopmentPIN", "submitRemotePIN"].includes(request.method) && message.error.attempted === false && !message.result) relockRequired = false;
          request.reject(failure(nativeErrors.has(message.error.code) ? message.error.code : undefined));
        } else {
          if (request.method === "submitDevelopmentPIN") submitted = message.result?.submitted === true;
          request.resolve(message.result || {});
        }
        continue;
      }
      if (!active || message.sessionId !== sessionId) continue;
      if (development || handedOff) { close(true); return; }
      if (message.type === "developmentReady" && onDevelopmentReady) {
        if (!relockRequired || !submitted || message.error || Object.keys(message).length !== 2) { close(true); return; }
        handedOff = true;
        displayed.clear();
        onDevelopmentReady();
        continue;
      }
      if (onDevelopmentReady || awaitingPIN) { close(true); return; }
      if (message.type === "invalidated") { displayed.clear(); onViewInvalidated?.(); continue; }
      if (message.type === "focus") {
        const f = message.focus;
        if (typeof f?.editable !== "boolean" || typeof f.focusRevision !== "string" || !/^[A-Za-z0-9:-]{1,120}$/.test(f.focusRevision)) { close(true); return; }
        const focus = { editable: f.editable, multiline: false, kind: f.kind === "password" ? "password" : "text", focusRevision: f.focusRevision };
        if (viewing) onFocus?.(focus); else firstFocus = focus;
        continue;
      }
      if (message.type === "error") { close(true); return; }
      if (message.type !== "frame" || !Number.isSafeInteger(message.frameId) || message.frameId <= lastFrame
        || typeof message.data !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(message.data) || message.data.length > 3 * 1024 * 1024
        || !Number.isSafeInteger(message.width) || !Number.isSafeInteger(message.height) || message.width < 1 || message.height < 1 || message.width > 16384 || message.height > 16384) { close(true); return; }
      lastFrame = message.frameId;
      const frame = { frameId: message.frameId, data: message.data, width: message.width, height: message.height };
      if (viewing) onFrame?.(frame); else firstFrame = frame;
    }
  });
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) { close(); throw failure(); }
    const authenticated = await call("authenticate", { token });
    if (authenticated.protocolVersion !== 3 || remotePIN && authenticated.remotePIN !== true) throw failure("desktop_app_update_required");
    if ((development || onDevelopmentReady) && authenticated.developmentCurtain !== true) throw failure("desktop_app_update_required");
    if (onDevelopmentReady && authenticated.developmentPIN !== true) throw failure("desktop_app_update_required");
    if (development) {
      if (authenticated.development !== true) throw failure("desktop_app_update_required");
      active = true;
      relockRequired = true;
      const result = await call("beginDevelopment");
      if (stopped || result.unlocked !== true) throw failure();
      return { close };
    }
    return {
      close,
      async start() {
        if (active || stopped) throw failure();
        active = true;
        relockRequired = Boolean(onDevelopmentReady);
        try {
          if (!onDevelopmentReady && !remotePIN) { await call("start"); return; }
          const { pinKey, started } = await call(remotePIN ? "startRemote" : "startDevelopmentPIN");
          if (remotePIN && started === true && pinKey === undefined) {
            openViewer();
            return;
          }
          if (started !== undefined || firstFrame || firstFocus || typeof pinKey !== "string" || !/^[A-Za-z0-9+/]{87}=$/.test(pinKey)) throw failure();
          awaitingPIN = true;
          return pinKey;
        } catch (error) {
          try { await close(); } catch { error.stopUnconfirmed = true; }
          throw error;
        }
      },
      async submitPIN(sealed) {
        if (!awaitingPIN || !active || typeof sealed !== "string" ||
            !/^[A-Za-z0-9+/]{116,160}={0,2}$/.test(sealed)) throw failure();
        awaitingPIN = false;
        if (remotePIN) {
          relockRequired = true;
          const result = await call("submitRemotePIN", { sealed });
          if (stopped || result.started !== true) throw failure();
          openViewer();
          return;
        }
        await call("submitDevelopmentPIN", { sealed });
        if (!submitted) throw failure();
      },
      async ack(frameId) {
        if (onDevelopmentReady || !viewing || !active || handedOff || !Number.isSafeInteger(frameId) || frameId < 1 || frameId > lastFrame) return;
        // Input can arrive before the helper replies to the phone's render ACK.
        const ack = call("ack", { frameId });
        displayed.set(frameId, ack);
        if (displayed.size > 16) displayed.delete(displayed.keys().next().value);
        await ack;
      },
      async input(input, frameId) {
        if (onDevelopmentReady || !viewing || !active || handedOff || !validBrowserControlInput(input)) throw failure();
        const ack = displayed.get(frameId);
        if (!ack) throw failure("stale_frame");
        await ack;
        if (!displayed.has(frameId)) throw failure("stale_frame");
        await call("input", { frameId, input });
      },
    };
  } catch (error) {
    try { await close(); } catch {
      if (!development || relockRequired) error.stopUnconfirmed = true;
    }
    throw error;
  }
}
