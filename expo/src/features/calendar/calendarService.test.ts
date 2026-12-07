const mockGetCalendarPermissionsAsync = jest.fn();
const mockRequestCalendarPermissionsAsync = jest.fn();
const mockGetCalendarsAsync = jest.fn();
const mockGetDefaultCalendarAsync = jest.fn();
const mockGetEventAsync = jest.fn();
const mockGetEventsAsync = jest.fn();
const mockCreateEventAsync = jest.fn();
const mockUpdateEventAsync = jest.fn();

jest.mock("expo-calendar", () => ({
  getCalendarPermissionsAsync: () => mockGetCalendarPermissionsAsync(),
  requestCalendarPermissionsAsync: () => mockRequestCalendarPermissionsAsync(),
  EntityTypes: { EVENT: "event" },
  getCalendarsAsync: () => mockGetCalendarsAsync(),
  getDefaultCalendarAsync: () => mockGetDefaultCalendarAsync(),
  getEventAsync: (...args: unknown[]) => mockGetEventAsync(...args),
  getEventsAsync: (...args: unknown[]) => mockGetEventsAsync(...args),
  createEventAsync: (...args: unknown[]) => mockCreateEventAsync(...args),
  updateEventAsync: (...args: unknown[]) => mockUpdateEventAsync(...args),
}));

import { createEvent, getCalendarPermission, getEvent, requestCalendarPermission, searchEvents, updateEvent } from "./calendarService";

const appConfig = require("../../../app.json").expo;

beforeEach(() => {
  jest.clearAllMocks();
  const calendar = { id: "home", title: "自宅", allowsModifications: true };
  mockGetCalendarsAsync.mockResolvedValue([calendar]);
  mockGetDefaultCalendarAsync.mockResolvedValue(calendar);
});

test("calendar tool checks never prompt for undetermined permission", async () => {
  mockGetCalendarPermissionsAsync.mockResolvedValue({ granted: false, status: "undetermined" });

  await expect(getCalendarPermission()).resolves.toMatchObject({
    ok: false,
    error: { code: "calendar_permission_undetermined" },
  });
  expect(mockRequestCalendarPermissionsAsync).not.toHaveBeenCalled();
});

test("only the explicit settings action requests calendar permission", async () => {
  mockGetCalendarPermissionsAsync.mockResolvedValue({ granted: false, status: "undetermined" });
  mockRequestCalendarPermissionsAsync.mockResolvedValue({ granted: true });

  await expect(requestCalendarPermission()).resolves.toEqual({ ok: true, data: null });
  expect(mockRequestCalendarPermissionsAsync).toHaveBeenCalledTimes(1);
});

test("calendar config supplies every iOS calendar and reminder privacy description", () => {
  const calendarPlugin = appConfig.plugins.find(
    (plugin: unknown) => Array.isArray(plugin) && plugin[0] === "expo-calendar",
  );
  expect(calendarPlugin).toBeDefined();

  const permissions = calendarPlugin[1];
  expect(permissions.calendarPermission).toBe(appConfig.ios.infoPlist.NSCalendarsUsageDescription);
  expect(permissions.calendarPermission).toBe(appConfig.ios.infoPlist.NSCalendarsFullAccessUsageDescription);
  expect(permissions.remindersPermission).toBe(appConfig.ios.infoPlist.NSRemindersUsageDescription);
  expect(permissions.remindersPermission).toBe(appConfig.ios.infoPlist.NSRemindersFullAccessUsageDescription);
});

test("saved native event fields and multiple alarms can be fetched, updated and removed without truncating details", async () => {
  let stored: Record<string, unknown> = {};
  const version = "2027-01-01T00:00:00.000Z";
  mockCreateEventAsync.mockImplementation(async (calendarId: string, fields: Record<string, unknown>) => {
    stored = { ...fields, id: "saved", calendarId, lastModifiedDate: version };
    return "saved";
  });
  mockUpdateEventAsync.mockImplementation(async (_id: string, fields: Record<string, unknown>) => {
    stored = { ...stored, ...fields };
    return "saved";
  });
  mockGetEventAsync.mockImplementation(async () => stored);
  mockGetEventsAsync.mockImplementation(async () => [stored]);
  const text = { title: "授業参観".repeat(200), location: "教室".repeat(600), notes: "持ち物と注意事項\n".repeat(1000) };
  const alarms = [{ minutesBefore: 1440 }, { minutesBefore: 120 }];
  await expect(createEvent({ ...text, calendarId: "home", start: "2027-01-14T09:45:00+09:00", end: "2027-01-14T11:25:00+09:00",
    allDay: false, timeZone: "Asia/Tokyo", alarms })).resolves.toEqual({ ok: true, data: { eventId: "saved", lastModifiedAt: version } });
  await expect(getEvent({ eventId: "saved" })).resolves.toEqual({ ok: true, data: { event: expect.objectContaining({
    ...text, alarms, calendarId: "home", calendarTitle: "自宅", start: "2027-01-14T00:45:00.000Z", end: "2027-01-14T02:25:00.000Z",
    allDay: false, timeZone: "Asia/Tokyo", lastModifiedAt: version,
  }) } });
  const summary = await searchEvents({ start: "2027-01-14T00:00:00Z", end: "2027-01-15T00:00:00Z" });
  expect(summary).toEqual({ ok: true, data: { events: [expect.objectContaining({ title: text.title.slice(0, 500) })], truncated: false } });
  if (!summary.ok) throw new Error("Expected a calendar summary");
  expect(summary.data.events[0]).not.toHaveProperty("alarms");
  expect(summary.data.events[0]).not.toHaveProperty("notes");
  await expect(updateEvent({ eventId: "saved", expectedLastModifiedAt: version, changes: { title: "Updated" } })).resolves.toMatchObject({ ok: true });
  await expect(getEvent({ eventId: "saved" })).resolves.toMatchObject({ ok: true, data: { event: { title: "Updated", alarms } } });
  await expect(updateEvent({ eventId: "saved", expectedLastModifiedAt: version, changes: { end: "2027-01-14T12:25:00+09:00" } })).resolves.toMatchObject({ ok: true });
  await expect(getEvent({ eventId: "saved" })).resolves.toMatchObject({ ok: true, data: { event: {
    start: "2027-01-14T00:45:00.000Z", end: "2027-01-14T03:25:00.000Z", alarms,
  } } });
  const writes = mockUpdateEventAsync.mock.calls.length;
  for (const changes of [{ start: "2027-01-14T00:45:00Z" }, { timeZone: "Invalid/Zone" }, { allDay: true }]) {
    await expect(updateEvent({ eventId: "saved", expectedLastModifiedAt: version, changes })).resolves.toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
  }
  expect(mockUpdateEventAsync).toHaveBeenCalledTimes(writes);
  for (const next of [[{ minutesBefore: 0 }], []]) {
    await expect(updateEvent({ eventId: "saved", expectedLastModifiedAt: version, changes: { alarms: next } })).resolves.toMatchObject({ ok: true });
    await expect(getEvent({ eventId: "saved" })).resolves.toMatchObject({ ok: true, data: { event: { alarms: next } } });
  }
  await expect(updateEvent({ eventId: "saved", expectedLastModifiedAt: version, changes: { allDay: true, start: "2027-01-14", end: "2027-01-15" } })).resolves.toMatchObject({ ok: true });
  await expect(updateEvent({ eventId: "saved", expectedLastModifiedAt: version, changes: { notes: "Keep all-day dates" } })).resolves.toMatchObject({ ok: true });
  await expect(getEvent({ eventId: "saved" })).resolves.toMatchObject({ ok: true, data: { event: { allDay: true, start: "2027-01-14", end: "2027-01-15", timeZone: null, alarms: [] } } });
});

test("external native alarms retain their original configuration when reading and when unrelated fields change", async () => {
  const alarms = [
    { absoluteDate: "2027-01-13T09:45:00Z", relativeOffset: 0 },
    { relativeOffset: 10 },
    { relativeOffset: -0.5 },
    { relativeOffset: -120, method: "email" },
    { structuredLocation: { title: "School", proximity: "enter", coord: { latitude: 35, longitude: 139 } } },
  ];
  const version = "2027-01-01T00:00:00.000Z";
  mockGetEventAsync.mockResolvedValue({ id: "saved", calendarId: "home", title: "Existing", startDate: "2027-01-14T00:45:00Z",
    endDate: "2027-01-14T02:25:00Z", allDay: false, timeZone: "UTC", lastModifiedDate: version, alarms });
  mockUpdateEventAsync.mockResolvedValue("saved");
  await expect(getEvent({ eventId: "saved" })).resolves.toMatchObject({ ok: true, data: { event: {
    alarms: alarms.map((alarm) => ({ source: "device", raw: JSON.stringify(alarm) })),
  } } });
  await expect(updateEvent({ eventId: "saved", expectedLastModifiedAt: version, changes: { notes: "Keep alarms" } })).resolves.toMatchObject({ ok: true });
  expect(mockUpdateEventAsync).toHaveBeenCalledWith("saved", expect.objectContaining({ notes: "Keep alarms" }));
  expect(mockUpdateEventAsync.mock.calls[0][1]).not.toHaveProperty("alarms");
});
