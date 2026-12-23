import { AppState, Platform } from "react-native";
import { randomUUID } from "expo-crypto";
import { requireOptionalNativeModule } from "expo-modules-core";
import { active, AlarmError, planAlarmChange, type Alarm, type AlarmSettings, type AlarmSnapshot } from "./alarmModel";

type AlarmDevice = {
  load(): string | null;
  save(settings: string): void;
  authorized(request: boolean): Promise<boolean>;
  states(): Promise<AlarmSnapshot["states"]>;
  schedule(alarm: string): Promise<void>;
  act(action: "cancel" | "stop" | "snooze", id: string): Promise<void>;
  addListener(event: "changed", callback: () => void): { remove(): void };
};

function device() {
  const native = Platform.OS === "ios" && parseInt(String(Platform.Version), 10) >= 26
    ? requireOptionalNativeModule<AlarmDevice>("BittyAlarms") : null;
  if (!native) throw new AlarmError("アラームにはiOS 26以降と対応するBittyアプリが必要です。");
  return native;
}

const listeners = new Set<() => void>();
export function observeAlarms(refresh: () => void) {
  const subscription = device().addListener("changed", refresh);
  listeners.add(refresh);
  return () => { subscription.remove(); listeners.delete(refresh); };
}

// Serialize screen and AI requests. The OS emits intermediate states during a group switch.
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(work: () => Promise<T>) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

type PendingSchedules = { added: string[]; removed: Record<string, number | null> };

function oneShotExpiry(item: Alarm, state: string) {
  if (item.weekdays.length) return null;
  if (state !== "scheduled") return 0;
  const [hour, minute] = item.time.split(":").map(Number);
  const fire = new Date();
  fire.setHours(hour, minute, 0, 0);
  if (fire.getTime() <= Date.now()) fire.setDate(fire.getDate() + 1);
  return fire.getTime();
}

// Keep the previous settings until every OS call succeeds. Recover the same way after
// an interruption as after a failed call, touching only IDs involved in that change.
async function restore(native: AlarmDevice, stored: AlarmSettings, pending: PendingSchedules) {
  const states = await native.states();
  const cancel = pending.added.filter(id => states[id] && (states[id] === "scheduled" || !(id in pending.removed)));
  const old = stored.alarms.filter(item => {
    const expiry = pending.removed[item.id];
    return (expiry === null || expiry > Date.now()) && (!states[item.id] || cancel.includes(item.id));
  });
  const cancelled = await Promise.allSettled(cancel.map(id => native.act("cancel", id)));
  const restored = await Promise.allSettled(old.map(item => native.schedule(JSON.stringify(item))));
  if ([...cancelled, ...restored].some(result => result.status === "rejected")) {
    throw new AlarmError("一部の予約を復元できませんでした。権限と予約数を確認してください。");
  }
  native.save(JSON.stringify({ alarms: stored.alarms, groups: stored.groups }));
}

async function read(native: AlarmDevice): Promise<AlarmSnapshot> {
  const data = native.load();
  const settings: AlarmSettings & { pending?: PendingSchedules } = data ? JSON.parse(data) : { alarms: [], groups: [] };
  const authorized = await native.authorized(false);
  if (settings.pending) {
    if (!authorized) throw new AlarmError("予約を復元するために設定アプリでアラームを許可してください。");
    await restore(native, settings, settings.pending);
    delete settings.pending;
  }
  const states = authorized ? Object.fromEntries(Object.entries(await native.states()).sort(([a], [b]) => a.localeCompare(b))) : {};
  if (authorized) {
    // AlarmKit removes dismissed one-shots. Never silently re-arm them on the next edit.
    const missing = settings.alarms.filter(item => active(settings, item) && !states[item.id]);
    if (missing.length) {
      for (const item of missing) item.enabled = false;
      native.save(JSON.stringify(settings));
    }
  }
  return { ...settings, authorized, states };
}

export function listAlarms() {
  return serialized(() => read(device()));
}

function scheduleChanged(before: Alarm, after: Alarm) {
  return before.time !== after.time || before.label !== after.label || before.sound !== after.sound
    || before.snoozeMinutes !== after.snoozeMinutes || before.weekdays.join() !== after.weekdays.join();
}

async function applySchedules(native: AlarmDevice, before: AlarmSnapshot, next: AlarmSettings) {
  const previous = before.alarms.filter(item => before.states[item.id]);
  const desired = next.alarms.filter(item => active(next, item));
  const unchanged = new Set(previous
    .filter(old => desired.some(item => old.id === item.id && !scheduleChanged(old, item)))
    .map(item => item.id));
  const removed = previous.filter(item => !unchanged.has(item.id));
  const added = desired.filter(item => !unchanged.has(item.id));
  if (removed.length || added.length) {
    const pending = {
      added: added.map(item => item.id),
      removed: Object.fromEntries(removed.map(item => [item.id, oneShotExpiry(item, before.states[item.id])])),
    };
    native.save(JSON.stringify({ alarms: before.alarms, groups: before.groups, pending }));
    try {
      for (const item of removed) await native.act("cancel", item.id);
      for (const item of added) await native.schedule(JSON.stringify(item));
    } catch {
      await restore(native, before, pending);
      throw new AlarmError("アラームを更新できませんでした。権限と予約数をご確認ください。");
    }
  }
  native.save(JSON.stringify(next));
}

export function prepareAlarm(snapshot: AlarmSnapshot, input: unknown) {
  const plan = planAlarmChange(snapshot, input, () => randomUUID().toLowerCase());
  return {
    summary: plan.summary,
    execute: (allowed = () => true) => serialized(async () => {
      const native = device();
      const current = await read(native);
      if (JSON.stringify(current) !== JSON.stringify(snapshot)) throw new AlarmError("アラームが変更されました。一覧を再確認してください。");
      if (!allowed()) throw new AlarmError("操作はキャンセルされました。");
      if (!current.authorized && plan.next.alarms.some(item => active(plan.next, item))) {
        if (!await native.authorized(true)) throw new AlarmError("設定アプリでBittyのアラームを許可してください。");
        // iOS may resolve the permission request before its sheet has finished dismissing.
        if (AppState.currentState === "inactive") await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); subscription.remove(); resolve(); };
          const subscription = AppState.addEventListener("change", finish);
          const timer = setTimeout(finish, 3000);
        });
      }
      if (!allowed()) throw new AlarmError("操作はキャンセルされました。");
      try {
        if (plan.action) await native.act(plan.action, plan.id);
        else await applySchedules(native, current, plan.next);
        return { id: plan.id };
      } finally {
        for (const refresh of listeners) refresh();
      }
    }),
  };
}
