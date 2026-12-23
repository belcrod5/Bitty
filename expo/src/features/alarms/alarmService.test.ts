import { AppState, Platform } from "react-native";
import { defaults, planAlarmChange, type Alarm, type AlarmSettings, type AlarmSnapshot } from "./alarmModel";
import { listAlarms, prepareAlarm } from "./alarmService";

jest.mock("react-native", () => ({ AppState: { currentState: "active", addEventListener: jest.fn() }, Platform: { OS: "ios", Version: "26.0" } }));
jest.mock("expo-crypto", () => ({ randomUUID: () => "NEW" }));
jest.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => mockDevice }));

let store: AlarmSettings & { pending?: unknown };
let states: AlarmSnapshot["states"];
const mockDevice = {
  load: () => JSON.stringify(store),
  save: (data: string) => { store = JSON.parse(data); },
  authorized: jest.fn(async (_request: boolean) => true),
  states: jest.fn(async () => ({ ...states })),
  schedule: jest.fn(async (data: string) => { states[JSON.parse(data).id] = "scheduled"; }),
  act: jest.fn(async (action: string, id: string) => {
    if (action === "snooze") states[id] = "countdown";
    else delete states[id];
  }),
};

const school = { ...defaults, id: "a", groupId: "school", weekdays: [1, 2, 3, 4, 5] };
const holiday = { ...defaults, id: "b", groupId: "holiday", time: "09:00" };
const change = async (input: unknown) => prepareAlarm(await listAlarms(), input).execute();

beforeEach(() => {
  jest.clearAllMocks();
  store = {
    groups: [{ id: "school", label: "登校", enabled: true }, { id: "holiday", label: "夏休み", enabled: false }],
    alarms: [school, holiday, { ...holiday, id: "off", enabled: false }, { ...defaults, id: "personal" }],
  };
  states = { a: "scheduled", personal: "countdown" };
});

test("group switch preserves individual preferences and leaves unrelated snoozes alone", async () => {
  await change({ action: "switch_group", id: "holiday", fromGroupId: "school" });
  expect(states).toEqual({ b: "scheduled", personal: "countdown" });
  expect(mockDevice.act).toHaveBeenCalledTimes(1);
  expect(mockDevice.schedule).toHaveBeenCalledTimes(1);
  expect(store.alarms.map(alarm => alarm.enabled)).toEqual([true, true, false, true]);
  await change({ action: "update_group", id: "school", label: "新学期", enabled: true });
  expect(states.a).toBe("scheduled");
  await change({ action: "update_group", id: "holiday", enabled: false });
  await change({ action: "delete_group", id: "holiday" });
  expect(store.alarms[1]).toMatchObject({ groupId: null, enabled: false });
  expect(states).toEqual({ a: "scheduled", personal: "countdown" });
});

test("creates, edits, moves and deletes with one scheduling path", async () => {
  await change({ action: "create", time: "06:30", label: "起床", weekdays: [6, 0, 6], sound: "voice-completed", snoozeMinutes: 12 });
  const created: Alarm = JSON.parse(mockDevice.schedule.mock.calls[0][0]);
  expect(created).toMatchObject({ id: "new", weekdays: [0, 6], label: "起床", sound: "voice-completed", snoozeMinutes: 12 });
  await change({ action: "update", id: "new", time: "06:35", snoozeMinutes: null });
  expect(JSON.parse(mockDevice.schedule.mock.calls[1][0])).toMatchObject({ ...created, time: "06:35", snoozeMinutes: null });
  await change({ action: "update", id: "new", groupId: "holiday" });
  expect(states.new).toBeUndefined();
  await change({ action: "delete", id: "new" });
  expect(store.alarms.map(alarm => alarm.id)).not.toContain("new");
});

test("a dismissed one-shot stays off after reopening or switching groups", async () => {
  states.personal = "alerting";
  await change({ action: "snooze", id: "personal" });
  expect(states.personal).toBe("countdown");
  await change({ action: "stop", id: "personal" });
  expect((await listAlarms()).alarms[3].enabled).toBe(false);
  await change({ action: "create_group", label: "冬休み" });
  expect(store.groups.at(-1)?.label).toBe("冬休み");
  expect(mockDevice.schedule).not.toHaveBeenCalled();
});

test("does not apply stale or cancelled edits even when approvals overlap", async () => {
  const snapshot = await listAlarms();
  const plan = prepareAlarm(snapshot, { action: "delete", id: "a" });
  await expect(plan.execute(() => false)).rejects.toThrow("キャンセル");
  states = { personal: "countdown", a: "scheduled" };
  await change({ action: "update_group", id: "school", label: "平日" });
  await expect(plan.execute()).rejects.toThrow("変更");
  expect(mockDevice.act).not.toHaveBeenCalled();
});

test("a rejected group switch restores the old alarms without changing saved settings", async () => {
  mockDevice.schedule.mockRejectedValueOnce(new Error("limit"));
  await expect(change({ action: "switch_group", id: "holiday", fromGroupId: "school" })).rejects.toThrow("更新できません");
  expect(store.groups[0].enabled).toBe(true);
  expect(states).toEqual({ a: "scheduled", personal: "countdown" });
});

test("reopening after a terminated group switch rolls back only touched OS reservations", async () => {
  store.pending = { added: ["b"], removed: { a: null } };
  states = { b: "scheduled", personal: "countdown" };
  const current = await listAlarms();
  expect(current.states).toEqual({ a: "scheduled", personal: "countdown" });
  expect(store.pending).toBeUndefined();
  expect(mockDevice.act).toHaveBeenCalledTimes(1);
  expect(mockDevice.act).toHaveBeenCalledWith("cancel", "b");
});

test("recovery neither re-arms expired one-shots nor interrupts snoozes", async () => {
  store.pending = { added: ["a"], removed: { a: null, personal: Date.now() - 1 } };
  states = { a: "countdown" };
  const current = await listAlarms();
  expect(current.states).toEqual({ a: "countdown" });
  expect(current.alarms[3].enabled).toBe(false);
  expect(mockDevice.act).not.toHaveBeenCalled();
  expect(mockDevice.schedule).not.toHaveBeenCalled();
});

test("first authorization waits until the permission sheet returns the app to the foreground", async () => {
  store = { groups: [], alarms: [] };
  states = {};
  mockDevice.authorized.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockImplementationOnce(async () => {
    AppState.currentState = "inactive";
    return true;
  });
  jest.mocked(AppState.addEventListener).mockImplementationOnce((_event, listener) => {
    void Promise.resolve().then(() => {
      AppState.currentState = "active";
      listener("active");
    });
    return { remove: jest.fn() } as never;
  });
  const plan = prepareAlarm(await listAlarms(), { action: "create", time: "06:30" });
  await plan.execute(() => AppState.currentState === "active");
  expect(states.new).toBe("scheduled");
});

test("denied permission preserves settings, old iOS never reaches the device", async () => {
  mockDevice.authorized.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
  await expect(change({ action: "create", time: "07:30" })).rejects.toThrow("許可");
  expect(store.alarms).toHaveLength(4);
  const os = jest.replaceProperty(Platform, "Version", "18");
  await expect(listAlarms()).rejects.toThrow("iOS 26");
  os.restore();
});

test.each([
  { action: "create", time: "25:00" }, { action: "create", time: "06:05", weekdays: [7] },
  { action: "create_group", label: "登校" }, { action: "update_group", id: "school", time: "01:20" },
  { action: "update", id: "a", groupId: "unknown" }, { action: "update", id: "a", snoozeMinutes: 16 },
  { action: "update", id: "a", sound: "invalid" }, { action: "snooze", id: "a" },
  { action: "stop", id: "a" }, { action: "delete", id: "missing" },
])("rejects malformed or unavailable operations %p", async input => {
  const snapshot = await listAlarms();
  expect(() => planAlarmChange(snapshot, input, () => "id")).toThrow();
});
