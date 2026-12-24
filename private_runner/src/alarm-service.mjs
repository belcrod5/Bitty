import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import config from "../../expo/src/features/alarms/alarmDefaults.json" with { type: "json" };

const { alarm: defaults, sounds } = config;
export class AlarmError extends Error {}

function active(settings, alarm) {
  return alarm.enabled && (alarm.groupId === null || settings.groups.some(group => group.id === alarm.groupId && group.enabled));
}

function planAlarmChange(snapshot, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new AlarmError("操作内容が必要です。");
  const { action, id, ...fields } = input;
  const { alarms, groups, states } = snapshot;
  const next = { alarms, groups };
  const group = groups.find(item => item.id === id);
  const current = alarms.find(item => item.id === id);
  function checkFields(names) {
    if (Object.keys(fields).some(key => !names.includes(key))) throw new AlarmError("この操作に指定できない項目があります。");
  }
  switch (action) {
    case "create_group":
    case "update_group": {
      checkFields(["label", "enabled"]);
      if (action === "create_group" ? id !== undefined : !group) throw new AlarmError("グループIDが正しくありません。");
      const label = fields.label ?? group?.label;
      const enabled = fields.enabled ?? group?.enabled ?? true;
      if (typeof label !== "string" || !label.trim() || label.trim().length > 64 || fields.label === null
        || typeof enabled !== "boolean" || fields.enabled === null) throw new AlarmError("グループ名と有効設定を確認してください。");
      const updated = { id: group?.id ?? randomUUID(), label: label.trim(), enabled };
      if (groups.some(item => item.id !== id && item.label === updated.label)) throw new AlarmError("同じ名前のグループがあります。");
      next.groups = group ? groups.map(item => item === group ? updated : item) : [...groups, updated];
      return { id: updated.id, next };
    }
    case "switch_group": {
      checkFields(["fromGroupId"]);
      const from = groups.find(item => item.id === fields.fromGroupId);
      if (!from || !group || from === group) throw new AlarmError("切替元と切替先を確認してください。");
      next.groups = groups.map(item => item === group || item === from ? { ...item, enabled: item === group } : item);
      return { id: group.id, next };
    }
    case "delete_group": {
      checkFields([]);
      if (!group) throw new AlarmError("グループが見つかりません。");
      next.groups = groups.filter(item => item !== group);
      next.alarms = alarms.map(item => item.groupId === id ? { ...item, groupId: null, enabled: active(snapshot, item) } : item);
      return { id: group.id, next };
    }
    case "create":
    case "update": {
      checkFields(Object.keys(defaults));
      if (action === "create" ? id !== undefined || !fields.time : !current) throw new AlarmError("時刻またはアラームIDを確認してください。");
      const alarm = { ...(current ?? defaults), ...fields, id: current?.id ?? randomUUID() };
      if (typeof alarm.label !== "string" || alarm.label.length > 64 || typeof alarm.enabled !== "boolean"
        || typeof alarm.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(alarm.time)
        || !Array.isArray(alarm.weekdays) || alarm.weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)
        || (alarm.groupId !== null && !groups.some(item => item.id === alarm.groupId))
        || typeof alarm.sound !== "string" || !Object.prototype.hasOwnProperty.call(sounds, alarm.sound)
        || (alarm.snoozeMinutes !== null && (!Number.isInteger(alarm.snoozeMinutes) || alarm.snoozeMinutes < 1 || alarm.snoozeMinutes > 15))) {
        throw new AlarmError("時刻、曜日、ラベル、音、グループ、スヌーズ（1〜15分）を確認してください。");
      }
      alarm.weekdays = [...new Set(alarm.weekdays)].sort();
      alarm.label = alarm.label.trim();
      next.alarms = current ? alarms.map(item => item === current ? alarm : item) : [...alarms, alarm];
      return { id: alarm.id, next };
    }
    case "delete":
    case "stop":
    case "snooze": {
      checkFields([]);
      if (!current) throw new AlarmError("アラームが見つかりません。");
      if (action === "delete") {
        next.alarms = alarms.filter(item => item !== current);
        return { id: current.id, next };
      }
      const state = states[current.id];
      if (action === "stop" ? !state || state === "scheduled" : state !== "alerting" || !current.snoozeMinutes) {
        throw new AlarmError("このアラームは現在操作できません。");
      }
      return { id: current.id, next, action };
    }
    default: throw new AlarmError("アラームの操作を確認してください。");
  }
}

// A one-shot belongs to the next local occurrence after activation. A delayed sync
// must not turn a missed alarm into an alarm for tomorrow.
function change(snapshot, input) {
  if (snapshot.command?.expiresAt > Date.now()) {
    throw new AlarmConflict("停止またはスヌーズの反映を待ってから一覧を再確認してください。");
  }
  const { id, next, action } = planAlarmChange(snapshot, input);
  const armedAt = {};
  for (const item of next.alarms) {
    if (item.weekdays.length || !active(next, item)) continue;
    const previous = snapshot.alarms.find(old => old.id === item.id);
    armedAt[item.id] = previous?.time === item.time && snapshot.armedAt[item.id] || Date.now();
  }
  const command = action ? { action, id, expiresAt: Date.now() + 30_000 } : undefined;
  return { ...next, id, armedAt, revision: randomUUID(), storeId: snapshot.storeId, applied: false,
    states: action ? snapshot.states : {}, command };
}

function acknowledge(snapshot, { states, commandResult }) {
  const activeIds = new Set(snapshot.alarms.filter(item => active(snapshot, item)).map(item => item.id));
  if (!states || typeof states !== "object" || Array.isArray(states) || Object.entries(states).some(([id, state]) =>
    !activeIds.delete(id) || !["scheduled", "alerting", "countdown", "paused"].includes(state))
    || [...activeIds].some(id => !snapshot.armedAt[id])) throw new AlarmError("予約状態が不正です。");

  const next = { ...snapshot, states, applied: true };
  if (snapshot.command) {
    if (!["executed", "missed"].includes(commandResult)) throw new AlarmError("実行結果が必要です。");
    // A phone that is not currently ringing must not consume another phone's command.
    if (commandResult === "missed" && snapshot.command.expiresAt > Date.now()) return snapshot;
    next.commandResult = commandResult;
    delete next.command;
  }
  // Only a successful reconciliation may report an absent, completed one-shot.
  if (activeIds.size) {
    next.alarms = snapshot.alarms.map(item => activeIds.has(item.id) ? { ...item, enabled: false } : item);
    next.armedAt = { ...snapshot.armedAt };
    for (const id of activeIds) delete next.armedAt[id];
    next.revision = randomUUID();
  }
  return next;
}

export class AlarmConflict extends Error {}

export function createAlarmService({ storePath, broadcast = () => {} }) {
  let queue = Promise.resolve();
  let state;
  async function save(next) {
    const content = JSON.stringify(next);
    if (Buffer.byteLength(content) > 512 * 1024) throw new AlarmError("アラームの保存上限を超えました。");
    const tmp = storePath + "." + randomUUID();
    try {
      await fs.writeFile(tmp, content, { mode: 0o600, flag: "wx", flush: true });
      await fs.rename(tmp, storePath);
    } catch (error) {
      await fs.unlink(tmp).catch(() => {});
      throw error;
    }
    state = next;
  }

  async function request(operation, body) {
    if (!state) {
      try {
        const data = JSON.parse(await fs.readFile(storePath, "utf8"));
        if (!data?.storeId || !data.revision || !Array.isArray(data.alarms) || !Array.isArray(data.groups)
          || !data.armedAt || !data.states) throw new Error("Invalid alarm store");
        state = data;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        await save({ storeId: randomUUID(), revision: randomUUID(), alarms: [], groups: [], armedAt: {}, states: {}, applied: false });
      }
    }
    if (operation !== "list") {
      if (body?.baseRevision !== state.revision) throw new AlarmConflict("アラームが変更されました。一覧を再確認してください。");
      const { baseRevision, ...input } = body;
      const next = operation === "sync" ? acknowledge(state, input) : change(state, input);
      if (JSON.stringify(state) !== JSON.stringify(next)) await save(next);
      if (next.revision !== baseRevision) broadcast(next.revision);
    }
    return state;
  }

  return (operation, body) => {
    const pending = queue.then(() => request(operation, body));
    queue = pending.catch(() => {});
    return pending;
  };
}
