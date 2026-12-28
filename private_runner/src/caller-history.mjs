import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DAY = 86_400_000;
const APPLE_EPOCH = Date.UTC(2001, 0, 1);

// ZDATE is the call time, not the sync time. Check both the insertion watermark
// and the date so neither old synced calls nor clock-skewed existing rows leak in.
function readIncoming(file, subscription, now) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const query = db.prepare(`
      SELECT CAST(ZADDRESS AS TEXT) AS phone, ZDATE AS calledAt FROM ZCALLRECORD
      WHERE Z_PK > ? AND ZDATE > ? AND ZDATE <= ? AND ZORIGINATED = 0
        AND ZSERVICE_PROVIDER = 'com.apple.Telephony' COLLATE NOCASE
      ORDER BY ZDATE DESC, Z_PK DESC LIMIT 128`);
    if (!subscription) return db.prepare("SELECT COALESCE(MAX(Z_PK), 0) AS id FROM ZCALLRECORD").get().id;
    const since = Math.max(subscription.since, now - DAY);
    const rows = query.all(subscription.watermark, (since - APPLE_EPOCH) / 1000, (now - APPLE_EPOCH) / 1000);
    const latest = new Map();
    for (const row of rows) {
      const phone = row.phone?.replace(/[\s()-]/g, "").replace(/^\+81/, "0");
      if (/^0[1-9]\d{8,9}$/.test(phone) && !latest.has(phone)) latest.set(phone, row.calledAt);
      if (latest.size === 32) break;
    }
    return Array.from(latest).reverse();
  } catch (error) {
    // SQLite masks the OS error on open. Only request permission for a confirmed denial.
    if (!db) {
      try {
        closeSync(openSync(file, "r"));
      } catch (failure) {
        if (failure.code === "EPERM" || failure.code === "EACCES") throw new Error("call_history_permission_denied");
      }
    }
    throw new Error(error.errcode === 1 ? "call_history_unsupported" : "call_history_unavailable");
  } finally {
    db?.close();
  }
}

export function createCallerHistory({
  enabled = process.env.BITTY_CALL_HISTORY_ENABLED === "1",
  historyFile = process.platform === "darwin"
    ? path.join(os.homedir(), "Library/Application Support/CallHistoryDB/CallHistory.storedata") : null,
  isSessionActive, apnsClient, pushDeviceStore, lookup,
}) {
  const subscriptions = new Map();
  let timer;
  let queue = Promise.resolve();
  let approvals = [];

  function stop(id) {
    subscriptions.get(id)?.controller.abort();
    subscriptions.delete(id);
    if (!subscriptions.size) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function active(sub) {
    return !sub.controller.signal.aborted && sub.expires > Date.now() && isSessionActive(sub.sessionId);
  }

  async function notify(sub) {
    if (!apnsClient) return;
    try {
      const devices = await pushDeviceStore.listDevices();
      if (!active(sub)) return;
      await Promise.allSettled(devices.filter(d => d.authSessionId === sub.sessionId).map(d =>
        apnsClient.sendToDevice(d.apnsToken, { aps: { "content-available": 1 }, bittyCallerRefresh: 1 },
          { authSessionId: sub.sessionId, env: d.env, pushType: "background", priority: 5, collapseId: "bitty-caller-refresh" })));
    } catch { /* The app also polls when active. */ }
  }

  function poll() {
    for (const sub of subscriptions.values()) {
      if (!active(sub)) {
        stop(sub.sessionId);
        continue;
      }
      try {
        const calls = new Map();
        let added = false;
        for (const [phone, calledAt] of readIncoming(historyFile, sub, Date.now())) {
          const previous = sub.calls.get(phone);
          // iOS remembers handled ids. A later call needs a fresh check unless a lookup is in flight.
          if (!previous || (calledAt > previous.calledAt && previous.state !== "pending")) {
            calls.set(phone, { id: randomUUID(), phone, calledAt, state: "new" });
            added = true;
          } else {
            previous.calledAt = Math.max(previous.calledAt, calledAt);
            calls.set(phone, previous);
          }
        }
        sub.calls = calls;
        sub.error = null;
        if (added) void notify(sub);
      } catch (error) {
        sub.error = error.message;
      }
    }
  }

  function subscribe(sessionId, on) {
    let sub = subscriptions.get(sessionId);
    if (!on || (sub && !active(sub))) {
      stop(sessionId);
      if (!on) return [];
      sub = null;
    }
    if (!enabled) throw new Error("call_history_disabled");
    if (!historyFile) throw new Error("call_history_unsupported");
    if (!sub) {
      const watermark = readIncoming(historyFile);
      sub = { sessionId, since: Date.now(), watermark, controller: new AbortController(), calls: new Map() };
      subscriptions.set(sessionId, sub);
      timer ??= setInterval(poll, 15_000);
      timer.unref();
    }
    if (sub.error) throw new Error(sub.error);
    sub.expires = Date.now() + DAY;
    return Array.from(sub.calls.values(), ({ calledAt, ...call }) => call);
  }

  // The device approves a specific id only after checking Contacts locally.
  // Serialize Codex work and cap approvals across sessions, including re-enables.
  function approve(sessionId, { id, model, effort, systemPrompt }) {
    const sub = subscriptions.get(sessionId);
    if (!sub || !active(sub) || sub.error) return false;
    const call = [...sub.calls.values()].find(entry => entry.id === id);
    if (!call) return false;
    if (call.state !== "new") return true;
    approvals = approvals.filter(time => time > Date.now() - 3_600_000);
    if (approvals.length >= 12) {
      call.state = "failed";
      return true;
    }
    approvals.push(Date.now());
    call.state = "pending";
    queue = queue.then(async () => {
      if (!active(sub) || sub.calls.get(call.phone) !== call) return;
      try {
        const result = await lookup({ phone: call.phone, model, effort, systemPrompt }, sub.controller.signal);
        call.name = result.name;
        call.state = "done";
      } catch {
        call.state = "failed";
      }
      if (active(sub)) void notify(sub);
    });
    return true;
  }

  return { subscribe, approve, close() { for (const id of subscriptions.keys()) stop(id); } };
}
