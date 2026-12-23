export const sounds = {
  default: "標準",
  "turn-completed": "チャイム",
  "voice-completed": "ベル",
  "approval-request": "トーン",
};

export type Alarm = {
  id: string;
  label: string;
  enabled: boolean;
  time: string;
  weekdays: number[];
  groupId: string | null;
  sound: keyof typeof sounds;
  snoozeMinutes: number | null;
};
export type AlarmGroup = Pick<Alarm, "id" | "label" | "enabled">;
export type AlarmSettings = { alarms: Alarm[]; groups: AlarmGroup[] };
export type AlarmState = "scheduled" | "countdown" | "paused" | "alerting";
export type AlarmSnapshot = AlarmSettings & { authorized: boolean; states: Record<string, AlarmState> };

export const defaults: Omit<Alarm, "id"> = {
  time: "07:00", weekdays: [], label: "", enabled: true, groupId: null, sound: "default", snoozeMinutes: 9,
};
export const dayNames = ["日", "月", "火", "水", "木", "金", "土"];

export function repeatLabel(days: number[]) {
  return days.length === 7 ? "毎日" : days.length ? days.map(day => dayNames[day]).join("・") : "1回のみ";
}

export function active(settings: AlarmSettings, alarm: Alarm) {
  return alarm.enabled && (alarm.groupId === null || settings.groups.some(group => group.id === alarm.groupId && group.enabled));
}

export function describeAlarm(settings: AlarmSettings, alarm: Alarm) {
  const group = settings.groups.find(item => item.id === alarm.groupId);
  const snooze = alarm.snoozeMinutes ? `スヌーズ ${alarm.snoozeMinutes}分` : "スヌーズなし";
  return [alarm.time, alarm.label || "アラーム", repeatLabel(alarm.weekdays), sounds[alarm.sound], snooze,
    group ? `${group.label}${group.enabled ? "" : "（グループ停止中）"}` : "グループなし", alarm.enabled ? "オン" : "オフ"].join(" / ");
}

export class AlarmError extends Error {}

export type AlarmChange = {
  summary: string;
  id: string;
  next: AlarmSettings;
  action?: "stop" | "snooze";
};

export function planAlarmChange(snapshot: AlarmSnapshot, input: unknown, newId: () => string): AlarmChange {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new AlarmError("操作内容が必要です。");
  const { action, id, ...fields } = input as Record<string, unknown>;
  const { alarms, groups, states } = snapshot;
  const next = { alarms, groups };
  const group = groups.find(item => item.id === id);
  const current = alarms.find(item => item.id === id);
  function checkFields(names: string[]) {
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
      const updated = { id: group?.id ?? newId(), label: label.trim(), enabled };
      if (groups.some(item => item.id !== id && item.label === updated.label)) throw new AlarmError("同じ名前のグループがあります。");
      next.groups = group ? groups.map(item => item === group ? updated : item) : [...groups, updated];
      const title = group ? `グループ「${group.label}」を変更` : "グループを作成";
      return { id: updated.id, next, summary: `${title}\n${updated.label}（${enabled ? "オン" : "オフ"}）` };
    }
    case "switch_group": {
      checkFields(["fromGroupId"]);
      const from = groups.find(item => item.id === fields.fromGroupId);
      if (!from || !group || from === group) throw new AlarmError("切替元と切替先を確認してください。");
      next.groups = groups.map(item => item === group || item === from ? { ...item, enabled: item === group } : item);
      return { id: group.id, next, summary: `「${from.label}」をオフ、\n「${group.label}」をオンに切り替え` };
    }
    case "delete_group": {
      checkFields([]);
      if (!group) throw new AlarmError("グループが見つかりません。");
      next.groups = groups.filter(item => item !== group);
      next.alarms = alarms.map(item => item.groupId === id ? { ...item, groupId: null, enabled: active(snapshot, item) } : item);
      return { id: group.id, next, summary: `「${group.label}」を削除\nアラームは残り、現在鳴らないものはオフになります。` };
    }
    case "create":
    case "update": {
      checkFields(Object.keys(defaults));
      if (action === "create" ? id !== undefined || !fields.time : !current) throw new AlarmError("時刻またはアラームIDを確認してください。");
      const alarm = { ...(current ?? defaults), ...fields, id: current?.id ?? newId() };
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
      const title = current ? `${current.time}「${current.label || "アラーム"}」を変更` : "アラームを作成";
      return { id: alarm.id, next, summary: `${title}\n${describeAlarm(next, alarm)}` };
    }
    case "delete":
    case "stop":
    case "snooze": {
      checkFields([]);
      if (!current) throw new AlarmError("アラームが見つかりません。");
      const description = describeAlarm(snapshot, current);
      if (action === "delete") {
        next.alarms = alarms.filter(item => item !== current);
        return { id: current.id, next, summary: `アラームを削除\n${description}` };
      }
      const state = states[current.id];
      if (action === "stop" ? !state || state === "scheduled" : state !== "alerting" || !current.snoozeMinutes) {
        throw new AlarmError("このアラームは現在操作できません。");
      }
      return { id: current.id, next, action, summary: `${action === "stop" ? "停止" : "スヌーズ"}\n${description}` };
    }
    default: throw new AlarmError("アラームの操作を確認してください。");
  }
}
