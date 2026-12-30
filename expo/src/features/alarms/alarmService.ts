import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { RunnerWebSocketManager } from "../runnerWs/RunnerWebSocketManager";
import { runnerSettingsRequest } from "../app/utils/runnerSettingsRequest";
import { active, AlarmError, type Alarm, type AlarmSnapshot, type AlarmView } from "./alarmModel";

type Auth = { runnerUrl: string; runnerToken: string };
type States = AlarmSnapshot["states"];
type AlarmDevice = {
  load(): string | null;
  save(settings: string): void;
  authorized(request: boolean): Promise<boolean>;
  states(): Promise<States>;
  schedule(alarm: string): Promise<void>;
  act(action: "cancel" | "stop" | "snooze", id: string): Promise<void>;
  addListener(event: "changed", callback: () => void): { remove(): void };
};

function device() {
  return Platform.OS === "ios" && parseInt(String(Platform.Version), 10) >= 26
    ? requireOptionalNativeModule<AlarmDevice>("BittyAlarms") : null;
}

type Projection = {
  alarms: Alarm[];
  armedAt: Record<string, number>;
  pending?: { added: string[]; removed: string[] };
  command?: { revision: string; result: "executed" | "missed" };
};

function expired(item: Alarm, armedAt: number) {
  if (item.weekdays.length) return false;
  const [hour, minute] = item.time.split(":").map(Number);
  const fire = new Date(armedAt);
  fire.setHours(hour, minute, 0, 0);
  if (fire.getTime() <= armedAt) fire.setDate(fire.getDate() + 1);
  return fire.getTime() <= Date.now();
}

function scheduleChanged(before: Alarm, after: Alarm) {
  return before.time !== after.time || before.label !== after.label || before.sound !== after.sound
    || before.snoozeMinutes !== after.snoozeMinutes || before.weekdays.join() !== after.weekdays.join();
}

async function project(native: AlarmDevice, snapshot: AlarmSnapshot) {
  // Cache only the IDs and reservations owned by this Runner. Never send other
  // Runners' AlarmKit states back to it or remove their reservations.
  const cache: Record<string, Projection> = JSON.parse(native.load() || "{}");
  const { storeId, revision, armedAt, command } = snapshot;
  const old = cache[storeId] ?? { alarms: [], armedAt: {} };
  const save = (value: Projection) => {
    cache[storeId] = value;
    native.save(JSON.stringify(cache));
  };

  async function recover() {
    if (!old.pending) return;
    const states = await native.states();
    for (const id of old.pending.added) {
      if (states[id] && (states[id] === "scheduled" || !old.pending.removed.includes(id))) {
        await native.act("cancel", id);
        delete states[id];
      }
    }
    for (const item of old.alarms) {
      if (old.pending.removed.includes(item.id) && !states[item.id] && !expired(item, old.armedAt[item.id])) {
        await native.schedule(JSON.stringify(item));
      }
    }
    delete old.pending;
    save(old);
  }

  await recover();
  const states = await native.states();
  const desired: Alarm[] = [];
  const added: Alarm[] = [];
  const keep = new Set<string>();
  for (const alarm of snapshot.alarms) {
    if (!active(snapshot, alarm)) continue;
    // AlarmKit stores its title at schedule time. Compare the actual title without editing the Runner label.
    const item = { ...alarm, label: `${alarm.time}  ${alarm.label || "アラーム"}` };
    const previous = old.alarms.find(other => other.id === item.id);
    const sameActivation = previous && old.armedAt[item.id] === armedAt[item.id];
    if (sameActivation && states[item.id]) {
      // Defer the title upgrade during a live alert, but still apply edits to a repeating alarm.
      const defer = states[item.id] !== "scheduled" && (!item.weekdays.length || !scheduleChanged(previous, alarm));
      if (defer || !scheduleChanged(previous, item)) {
        desired.push(previous);
        keep.add(item.id);
        continue;
      }
    }
    desired.push(item);
    // Missing one-shots that were already installed have been dismissed.
    if (!item.weekdays.length && (sameActivation && !states[item.id] || expired(item, armedAt[item.id]))) continue;
    added.push(item);
  }
  const removed = old.alarms.filter(item => states[item.id] && !keep.has(item.id));
  if (removed.length || added.length) {
    old.pending = { added: added.map(item => item.id), removed: removed.map(item => item.id) };
    save(old);
    try {
      for (const item of removed) await native.act("cancel", item.id);
      for (const item of added) await native.schedule(JSON.stringify(item));
    } catch (error) {
      await recover();
      throw error;
    }
  }
  const next: Projection = { alarms: desired, armedAt };
  if (command) {
    const { id, action, expiresAt } = command;
    next.command = old.command?.revision === revision ? old.command : { revision, result: "missed" };
    if (old.command?.revision !== revision && Date.now() < expiresAt && states[id] === snapshot.states[id] &&
        states[id] && states[id] !== "scheduled" && keep.has(id)) {
      save(next); // A lost acknowledgement must not replay a stop on the next occurrence.
      await native.act(action, id);
      next.command.result = "executed";
    }
  }
  if (JSON.stringify(old) !== JSON.stringify(next)) save(next);
  projecting = false;
  const current = await native.states();
  const owned = Object.fromEntries(desired.filter(item => current[item.id]).map(item => [item.id, current[item.id]]));
  return { states: owned, commandResult: next.command?.result };
}

async function request(auth: Auth, path: string, body?: unknown) {
  if (!auth.runnerUrl || !auth.runnerToken) throw new AlarmError("Runnerに接続してください。");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const result = await runnerSettingsRequest(auth.runnerUrl, auth.runnerToken, path, {
      signal: controller.signal, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    if (typeof result.storeId !== "string" || !/^[0-9a-f-]{36}$/.test(result.storeId) || typeof result.revision !== "string"
        || !Array.isArray(result.alarms) || !Array.isArray(result.groups) || !result.armedAt || !result.states) throw new Error();
    return result as AlarmSnapshot;
  } catch (error) {
    if (error instanceof Error && "status" in error && (error.status === 400 || error.status === 409)) throw new AlarmError(error.message);
    throw new AlarmError("Runnerと通信できませんでした。一覧を再確認してください。");
  } finally { clearTimeout(timer); }
}

const listeners = new Set<(auth: Auth, current: AlarmView) => void>();
export function observeAlarms(auth: Auth, update: (current: AlarmView) => void) {
  const receive = (source: Auth, current: AlarmView) => {
    if (source.runnerUrl === auth.runnerUrl && source.runnerToken === auth.runnerToken) update(current);
  };
  listeners.add(receive);
  return () => { listeners.delete(receive); };
}

// Serialize pulls, screen edits and AlarmKit events across all connections.
let queue: Promise<unknown> = Promise.resolve();
let projecting = false;
export function syncAlarms(auth: Auth, change?: Record<string, unknown>, cancelled = () => false) {
  const run = queue.then(async () => {
    const native = device();
    if (!native) throw new AlarmError("アラームにはiOS 26以降と対応するBittyアプリが必要です。");
    if (cancelled()) return;
    const snapshot = await request(auth, "/alarms", change);
    if (cancelled()) return;
    let view: AlarmView = { ...snapshot, applied: false, authorized: false, states: {} };
    try {
      view.authorized = await native.authorized(snapshot.alarms.some(item => active(snapshot, item)));
      if (cancelled()) return;
      if (view.authorized) {
        projecting = true;
        const report = await project(native, snapshot);
        view.states = report.states;
        if (!snapshot.applied || snapshot.command || JSON.stringify(snapshot.states) !== JSON.stringify(report.states)) {
          const confirmed = await request(auth, "/alarms/sync", { baseRevision: snapshot.revision, ...report });
          view = { ...confirmed, authorized: true, states: report.states };
          if (!confirmed.applied) view.warning = "停止・スヌーズの反映を確認中です。";
        } else view.applied = true;
      }
    } catch {
      view.warning = "Runnerに保存済みです。このiPhoneへの反映を確認できません。";
    } finally { projecting = false; }
    if (!cancelled()) for (const update of listeners) update(auth, view);
    return view;
  });
  queue = run.catch(() => {});
  return run;
}

export function useAlarmSync({ runnerUrl, runnerToken }: Auth, manager: RunnerWebSocketManager) {
  useEffect(() => {
    const native = device();
    if (!native || !runnerToken || !runnerUrl) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(retry);
      if (closed || AppState.currentState !== "active") return;
      const later = () => { clearTimeout(retry); if (!closed) retry = setTimeout(refresh, 30_000); };
      void syncAlarms({ runnerUrl, runnerToken }, undefined, () => closed).then(current => {
        if (current?.warning) later();
      }, later);
    };
    const unsubscribe = manager.subscribe({ channel: "control", op: "alarms_updated" }, refresh);
    let generation = -1;
    const connected = manager.subscribeSnapshot(() => {
      const current = manager.getSnapshot();
      if (current.connectionState === "ready" && generation !== current.generation) {
        generation = current.generation;
        refresh();
      }
    });
    const app = AppState.addEventListener("change", state => { if (state === "active") refresh(); });
    const reservation = native.addListener("changed", () => { if (!projecting) refresh(); });
    refresh();
    return () => {
      closed = true;
      clearTimeout(retry);
      unsubscribe(); connected(); app.remove(); reservation.remove();
    };
  }, [manager, runnerToken, runnerUrl]);
}
