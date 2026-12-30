import { act, renderHook } from "@testing-library/react-native";
import { AppState, Platform } from "react-native";
import { runnerSettingsRequest } from "../app/utils/runnerSettingsRequest";
import type { RunnerWebSocketManager } from "../runnerWs/RunnerWebSocketManager";
import { defaults, type AlarmSnapshot } from "./alarmModel";
import { observeAlarms, syncAlarms, useAlarmSync } from "./alarmService";

jest.mock("../app/utils/runnerSettingsRequest", () => ({ runnerSettingsRequest: jest.fn() }));
jest.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => mockDevice }));

const auth = { runnerUrl: "https://runner", runnerToken: "test" };
const storeId = "00000000-0000-4000-8000-000000000000";
const school = { ...defaults, id: "a", groupId: "school", weekdays: [1, 2, 3, 4, 5] };
const holiday = { ...school, id: "b", groupId: "holiday", time: "09:00" };
const personal = { ...defaults, id: "p" };
let snapshot: AlarmSnapshot;
let cache: string;
let states: AlarmSnapshot["states"];
let changed: () => void;
const mockDevice = {
  load: () => cache,
  save: (data: string) => { cache = data; },
  authorized: jest.fn(async (_request: boolean) => true),
  states: jest.fn(async () => ({ ...states })),
  schedule: jest.fn(async (data: string) => { states[JSON.parse(data).id] = "scheduled"; }),
  act: jest.fn(async (action: string, id: string) => {
    if (action === "snooze") states[id] = "countdown";
    else delete states[id];
  }),
  addListener: jest.fn((_name, listener) => { changed = listener; return { remove: jest.fn() }; }),
};
const api = jest.mocked(runnerSettingsRequest);
let reports: Record<string, unknown>[];
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Platform, "Version", "get").mockReturnValue("26.2");
  AppState.currentState = "active";
  const armedAt = { p: Date.now() };
  cache = JSON.stringify({ [storeId]: { alarms: [school, personal], armedAt } });
  snapshot = {
    storeId, revision: "revision", armedAt, applied: false, states: {},
    groups: [{ id: "school", label: "登校", enabled: false }, { id: "holiday", label: "夏休み", enabled: true }],
    alarms: [school, holiday, personal],
  };
  states = { a: "scheduled", p: "countdown", foreign: "scheduled" };
  reports = [];
  api.mockImplementation(async (_url, _token, path, init) => {
    if (path === "/alarms/sync") {
      const report = JSON.parse(String(init?.body));
      reports.push(report);
      return { ...snapshot, states: report.states, applied: true };
    }
    return { ...snapshot };
  });
});
afterEach(() => { jest.restoreAllMocks(); });

test("group switch reconciles once, preserving unrelated snoozes and other Runners' schedules", async () => {
  const update = jest.fn();
  const unsubscribe = observeAlarms(auth, update);
  const result = await syncAlarms(auth, { action: "switch_group", fromGroupId: "school", id: "holiday", baseRevision: "before" });
  expect(api).toHaveBeenCalledWith(auth.runnerUrl, auth.runnerToken, "/alarms", expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "switch_group", fromGroupId: "school", id: "holiday", baseRevision: "before" }),
  }));
  expect(result?.applied).toBe(true);
  expect(update).toHaveBeenCalledWith(result);
  unsubscribe();
  expect(reports).toEqual([{ baseRevision: "revision", states: { b: "scheduled", p: "countdown" } }]);
  await syncAlarms(auth);
  expect(mockDevice.act).toHaveBeenCalledTimes(1);
  expect(mockDevice.act).toHaveBeenCalledWith("cancel", "a");
  expect(mockDevice.schedule).toHaveBeenCalledTimes(1);
  expect(states).toEqual({ b: "scheduled", p: "countdown", foreign: "scheduled" });
});

test("an unavailable Runner, stale edit or missing permission never removes an existing alarm", async () => {
  api.mockRejectedValueOnce(new Error("network"));
  await expect(syncAlarms(auth)).rejects.toThrow("Runner");
  api.mockRejectedValueOnce(Object.assign(new Error("変更済み"), { status: 409 }));
  await expect(syncAlarms(auth, { baseRevision: "old" })).rejects.toThrow("変更済み");
  mockDevice.authorized.mockResolvedValueOnce(false);
  expect(await syncAlarms(auth)).toMatchObject({ authorized: false, applied: false });
  expect(mockDevice.act).not.toHaveBeenCalled();
  expect(reports).toEqual([]);
  jest.spyOn(Platform, "Version", "get").mockReturnValue("18");
  await expect(syncAlarms(auth)).rejects.toThrow("iOS 26");
});

test("a failed group switch restores previous reservations, leaving Runner settings pending", async () => {
  mockDevice.schedule.mockRejectedValueOnce(new Error("limit"));
  expect(await syncAlarms(auth)).toMatchObject({ applied: false, warning: expect.any(String) });
  expect(states).toEqual({ a: "scheduled", p: "countdown", foreign: "scheduled" });
  expect(reports).toEqual([]);
  expect(JSON.parse(cache)[storeId].pending).toBeUndefined();
  expect((await syncAlarms(auth))?.applied).toBe(true);
});

test("interrupted switch recovers the previous projection before applying the latest snapshot", async () => {
  const old = JSON.parse(cache);
  old[storeId].pending = { added: ["b"], removed: ["a"] };
  cache = JSON.stringify(old);
  delete states.a;
  states.b = "scheduled";
  snapshot.groups.reverse().forEach(group => { group.enabled = !group.enabled; });
  await syncAlarms(auth);
  expect(states).toEqual({ a: "scheduled", p: "countdown", foreign: "scheduled" });
  expect(JSON.parse(cache)[storeId].pending).toBeUndefined();
});

test.each(["dismissed", "expired"])("a %s one-shot is never armed again on delayed sync", async reason => {
  delete states.p;
  if (reason === "expired") snapshot.armedAt.p = Date.now() - 48 * 60 * 60 * 1000;
  await syncAlarms(auth);
  expect(states.p).toBeUndefined();
  expect(reports[0].states).toEqual({ b: "scheduled" });
});

test("a lost acknowledgement does not repeat a live command", async () => {
  states.p = "alerting";
  snapshot.states.p = "alerting";
  snapshot.command = { action: "snooze", id: "p", expiresAt: Date.now() + 30_000 };
  api.mockResolvedValueOnce({ ...snapshot }).mockRejectedValueOnce(new Error("timeout"));
  expect((await syncAlarms(auth))?.applied).toBe(false);
  states.p = "alerting";
  await syncAlarms(auth);
  expect(mockDevice.act.mock.calls.filter(([action]) => action === "snooze")).toHaveLength(1);
  expect(reports[0].commandResult).toBe("executed");
});

test("expired stop command does not stop a new occurrence", async () => {
  snapshot.states.p = "countdown";
  snapshot.command = { action: "stop", id: "p", expiresAt: Date.now() - 1 };
  await syncAlarms(auth);
  expect(states.p).toBe("countdown");
  expect(reports[0].commandResult).toBe("missed");
});

test("startup, WebSocket notices, reconnect, foreground and AlarmKit changes during a delayed acknowledgement trigger sync", async () => {
  let updated!: () => void;
  let connected!: () => void;
  const manager = {
    subscribe: (_filter: unknown, listener: () => void) => { updated = listener; return jest.fn(); },
    subscribeSnapshot: (listener: () => void) => { connected = listener; return jest.fn(); },
    getSnapshot: () => ({ connectionState: "ready", generation: 1 }),
  } as unknown as RunnerWebSocketManager;
  const app = jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() } as never);
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  api.mockResolvedValueOnce({ ...snapshot }).mockImplementationOnce(async () => {
    await pending;
    return { ...snapshot, applied: true };
  });
  const view = await renderHook(() => useAlarmSync(auth, manager));
  expect(api).toHaveBeenCalledTimes(2);
  await act(async () => {
    states.p = "alerting";
    changed();
    finish();
  });
  expect(reports.at(-1)?.states).toEqual({ b: "scheduled", p: "alerting" });
  await act(async () => { updated(); connected(); connected(); app.mock.calls[0][1]("active"); });
  expect(reports).toHaveLength(4);
  await view.unmount();
});

test("a pending command on another phone preserves local state and retries after 30 seconds", async () => {
  jest.useFakeTimers();
  const update = jest.fn();
  const unsubscribe = observeAlarms(auth, update);
  const manager = { subscribe: () => jest.fn(), subscribeSnapshot: () => jest.fn() } as unknown as RunnerWebSocketManager;
  snapshot.states.p = "alerting";
  snapshot.command = { action: "snooze", id: "p", expiresAt: Date.now() + 30_000 };
  api.mockResolvedValueOnce({ ...snapshot }).mockResolvedValueOnce({ ...snapshot });
  try {
    const view = await renderHook(() => useAlarmSync(auth, manager));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      states: { p: "countdown", b: "scheduled" }, applied: false, warning: expect.any(String),
    }));
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(reports).toHaveLength(1);
    expect(reports[0].commandResult).toBe("missed");
    await view.unmount();
  } finally {
    unsubscribe();
    jest.useRealTimers();
  }
});

test.each(["alerting", "countdown", "paused"] as const)("upgrades existing schedules once, deferring a weekly alarm while %s", async state => {
  snapshot.groups[0].enabled = true;
  snapshot.alarms = [school, { ...holiday, label: "起床" }, personal];
  states.a = state;
  states.b = "scheduled";
  cache = JSON.stringify({ [storeId]: { alarms: snapshot.alarms, armedAt: snapshot.armedAt } });
  await syncAlarms(auth);
  await syncAlarms(auth);
  expect(mockDevice.act.mock.calls).toEqual([["cancel", "b"]]);
  expect(mockDevice.schedule).toHaveBeenCalledTimes(1);
  expect(JSON.parse(mockDevice.schedule.mock.calls[0][0]).label).toBe("09:00  起床");
  expect(snapshot.alarms[1].label).toBe("起床");
  expect(states.a).toBe(state);
  expect(states.p).toBe("countdown");

  states.a = "scheduled";
  await syncAlarms(auth);
  await syncAlarms(auth);
  expect(mockDevice.act.mock.calls).toEqual([["cancel", "b"], ["cancel", "a"]]);
  expect(mockDevice.schedule).toHaveBeenCalledTimes(2);
  expect(JSON.parse(mockDevice.schedule.mock.calls[1][0]).label).toBe("07:00  アラーム");
  expect(states).toEqual({ a: "scheduled", b: "scheduled", p: "countdown", foreign: "scheduled" });
});

test("applies an explicit time edit to a snoozing weekly alarm even during the title upgrade", async () => {
  snapshot.groups[0].enabled = true;
  snapshot.groups[1].enabled = false;
  states.a = "countdown";
  snapshot.alarms = [{ ...school, time: "07:30" }, holiday, personal];
  await syncAlarms(auth);
  expect(mockDevice.act.mock.calls).toEqual([["cancel", "a"]]);
  expect(mockDevice.schedule).toHaveBeenCalledTimes(1);
  expect(JSON.parse(mockDevice.schedule.mock.calls[0][0])).toMatchObject({ id: "a", time: "07:30", label: "07:30  アラーム" });
  expect(reports[0].states).toEqual({ a: "scheduled", p: "countdown" });
});
