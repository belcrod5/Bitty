import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import { useAutomaticCallerSync } from "./callerDirectory";

const mockSync = jest.fn();
jest.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => ({ syncAutomatic: () => mockSync() }),
}));

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("only syncs in the foreground after login, never in parallel, and resumes after a failed attempt", async () => {
  jest.useFakeTimers();
  const events = jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });
  AppState.currentState = "active";
  const view = await renderHook((ready: boolean) => useAutomaticCallerSync(ready), { initialProps: false });
  expect(mockSync).not.toHaveBeenCalled();
  AppState.currentState = "background";
  await view.rerender(true);
  const change = events.mock.calls.findLast(([event]) => event === "change")![1];
  const advance = () => act(async () => { jest.advanceTimersByTime(20_000); });
  await advance();
  expect(mockSync).not.toHaveBeenCalled();
  let finish!: () => void;
  mockSync.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  AppState.currentState = "active";
  await act(async () => change("active"));
  await advance();
  expect(mockSync).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  mockSync.mockRejectedValueOnce(new Error("offline"));
  await advance();
  await advance();
  expect(mockSync).toHaveBeenCalledTimes(3);
  await view.unmount();
  await advance();
  expect(mockSync).toHaveBeenCalledTimes(3);
});
