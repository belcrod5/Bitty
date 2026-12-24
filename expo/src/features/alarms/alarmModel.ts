import config from "./alarmDefaults.json";

export const sounds = config.sounds;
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
export type AlarmSnapshot = AlarmSettings & {
  storeId: string;
  revision: string;
  armedAt: Record<string, number>;
  states: Record<string, AlarmState>;
  applied: boolean;
  command?: { action: "stop" | "snooze"; id: string; expiresAt: number };
};

export type AlarmView = AlarmSnapshot & { authorized: boolean; warning?: string };
export const defaults = config.alarm as Omit<Alarm, "id">;
export const dayNames = ["日", "月", "火", "水", "木", "金", "土"];

export function repeatLabel(days: number[]) {
  return days.length === 7 ? "毎日" : days.length ? days.map(day => dayNames[day]).join("・") : "1回のみ";
}

export function active(settings: AlarmSettings, alarm: Alarm) {
  return alarm.enabled && (alarm.groupId === null || settings.groups.some(group => group.id === alarm.groupId && group.enabled));
}

export class AlarmError extends Error {}
