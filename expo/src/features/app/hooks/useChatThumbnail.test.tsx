import { AppState } from "react-native";
import * as Network from "../networkState";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { useChatThumbnail } from "./useChatThumbnail";

const mockAcquire = jest.fn();
jest.mock("../networkState");
jest.mock("../utils/chatMediaThumbnailCache", () => ({ acquireChatThumbnail: (...args: unknown[]) => mockAcquire(...args) }));
const connection = { runnerUrl: "https://runner", runnerToken: "token" };
const identity = { storeId: "store", subjectId: "owner" };
const image = { type: "image" as const, mediaId: "image", revision: 1, status: "ready" as const,
  mimeType: "image/png", width: 20, height: 10, byteSize: 100 };
beforeEach(() => mockAcquire.mockReset());

test("thumbnail leases survive equivalent object rerenders and release on unmount", async () => {
  const release = jest.fn();
  mockAcquire.mockResolvedValue({ uri: "file:///cache/thumbnail", release });
  const hook = await renderHook(({ revision }: { revision: number }) => useChatThumbnail({ ...connection }, { ...identity }, { ...image, revision }),
    { initialProps: { revision: 1 } });
  await waitFor(() => expect(hook.result.current?.uri).toBe("file:///cache/thumbnail"));
  await hook.rerender({ revision: 1 });
  expect(mockAcquire).toHaveBeenCalledTimes(1);
  await hook.unmount(); expect(release).toHaveBeenCalledTimes(1);
});

test.each(["owner", "revision", "runnerUrl", "runnerToken"] as const)("a changed %s hides the old thumbnail while replacing its lease", async (field) => {
  let finish!: (value: unknown) => void;
  const firstRelease = jest.fn(); const nextRelease = jest.fn();
  mockAcquire.mockResolvedValueOnce({ uri: "file:///cache/first", release: firstRelease })
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const hook = await renderHook(({ changed }: { changed: boolean }) => useChatThumbnail({ ...connection,
    ...(changed && field === "runnerUrl" ? { runnerUrl: "https://next" } : {}),
    ...(changed && field === "runnerToken" ? { runnerToken: "next-token" } : {}) },
  { ...identity, ...(changed && field === "owner" ? { subjectId: "next-owner" } : {}) },
  { ...image, revision: changed && field === "revision" ? 2 : 1 }), { initialProps: { changed: false } });
  await waitFor(() => expect(hook.result.current?.uri).toBe("file:///cache/first"));
  await hook.rerender({ changed: true });
  expect(hook.result.current).toBeUndefined(); expect(firstRelease).toHaveBeenCalledTimes(1);
  await act(async () => finish({ uri: "file:///cache/next", release: nextRelease }));
  expect(hook.result.current?.uri).toBe("file:///cache/next");
  await hook.unmount(); expect(nextRelease).toHaveBeenCalledTimes(1);
});

test("a pending lease resolving after deactivation is immediately released", async () => {
  let finish!: (value: unknown) => void;
  const release = jest.fn();
  mockAcquire.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const hook = await renderHook(({ active }: { active: boolean }) => useChatThumbnail(connection, identity, image, active), { initialProps: { active: true } });
  await hook.rerender({ active: false });
  await act(async () => finish({ uri: "file:///cache/late", release }));
  expect(hook.result.current).toBeUndefined(); expect(release).toHaveBeenCalledTimes(1);
  await hook.unmount(); expect(release).toHaveBeenCalledTimes(1);
});

test("reactivating the same thumbnail waits for a new cache lease", async () => {
  let finish!: (value: unknown) => void;
  const firstRelease = jest.fn(); const nextRelease = jest.fn();
  mockAcquire.mockResolvedValueOnce({ uri: "file:///cache/thumbnail", release: firstRelease })
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const hook = await renderHook(({ active }: { active: boolean }) => useChatThumbnail(connection, identity, image, active), { initialProps: { active: true } });
  await waitFor(() => expect(hook.result.current?.uri).toBe("file:///cache/thumbnail"));
  await hook.rerender({ active: false }); expect(firstRelease).toHaveBeenCalledTimes(1);
  await hook.rerender({ active: true }); expect(hook.result.current).toBeUndefined();
  await act(async () => finish({ uri: "file:///cache/thumbnail", release: nextRelease }));
  expect(hook.result.current?.uri).toBe("file:///cache/thumbnail");
  await hook.unmount(); expect(nextRelease).toHaveBeenCalledTimes(1);
});

test("nonready images and unverified ownership never acquire a thumbnail", async () => {
  const hook = await renderHook(() => [useChatThumbnail(connection, undefined, image),
    useChatThumbnail(connection, identity, { ...image, status: "importing" }), useChatThumbnail(connection, identity, image, false)]);
  expect(hook.result.current).toEqual([undefined, undefined, undefined]);
  expect(mockAcquire).not.toHaveBeenCalled(); await hook.unmount();
});

afterEach(() => jest.useRealTimers());

test("thumbnail retries after 1, 3 and 10 seconds then waits for an explicit retry", async () => {
  jest.useFakeTimers();
  mockAcquire.mockRejectedValue({ status: 409 });
  const hook = await renderHook(() => useChatThumbnail(connection, identity, image));
  let calls = 1;
  for (const delay of [1000, 3000, 10000]) {
    await act(() => jest.advanceTimersByTimeAsync(delay - 1));
    expect(mockAcquire).toHaveBeenCalledTimes(calls++);
    await act(() => jest.advanceTimersByTimeAsync(1));
  }
  await act(() => jest.advanceTimersByTimeAsync(60000));
  expect(mockAcquire).toHaveBeenCalledTimes(4);
  mockAcquire.mockResolvedValue({ uri: "file:///recovered", release: jest.fn() });
  await act(() => hook.result.current!.retry!());
  expect(hook.result.current?.uri).toBe("file:///recovered");
  await hook.unmount();
});

test("network notifications must transition offline to online and offscreen retries are cancelled", async () => {
  jest.useFakeTimers();
  mockAcquire.mockRejectedValue(new Error("offline"));
  const hook = await renderHook((active: boolean) => useChatThumbnail(connection, identity, image, active), { initialProps: true });
  const listener = jest.mocked(Network.addNetworkStateListener).mock.calls.at(-1)![0];
  await act(() => listener({ isConnected: true }));
  expect(mockAcquire).toHaveBeenCalledTimes(1);
  await act(() => listener({ isConnected: false }));
  await act(() => listener({ isConnected: true }));
  expect(mockAcquire).toHaveBeenCalledTimes(2);
  await hook.rerender(false);
  await act(() => jest.advanceTimersByTimeAsync(30000));
  expect(mockAcquire).toHaveBeenCalledTimes(2);
  await hook.unmount();
});

test("foreground recovers a failed thumbnail, but permission errors need manual intervention", async () => {
  jest.useFakeTimers();
  const spy = jest.spyOn(AppState, "addEventListener");
  mockAcquire.mockRejectedValueOnce(new Error("offline")).mockRejectedValue({ status: 403 });
  const hook = await renderHook(() => useChatThumbnail(connection, identity, image));
  const foreground = spy.mock.calls.find(([event]) => event === "change")![1];
  await act(() => foreground("active"));
  await act(() => jest.advanceTimersByTimeAsync(30000));
  expect(mockAcquire).toHaveBeenCalledTimes(2);
  expect(hook.result.current?.retry).toBeDefined();
  await hook.unmount();
  spy.mockRestore();
});

test("visible failures share one offline check, pause until online, and stay within the retry budget", async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValueOnce({ isConnected: false });
  const spy = jest.spyOn(AppState, "addEventListener");
  mockAcquire.mockRejectedValue(new Error("offline"));
  const hook = await renderHook(() => [
    useChatThumbnail(connection, identity, image),
    useChatThumbnail(connection, identity, { ...image, mediaId: "other" }),
  ]);
  expect(Network.getNetworkStateAsync).toHaveBeenCalledTimes(1);
  expect(Network.addNetworkStateListener).toHaveBeenCalledTimes(1);
  expect(spy.mock.calls.filter(([event]) => event === "change")).toHaveLength(1);
  await act(() => jest.advanceTimersByTimeAsync(30000));
  expect(mockAcquire).toHaveBeenCalledTimes(2);
  expect(hook.result.current[0]?.retry).toBeDefined();
  for (let i = 0; i < 4; i++) {
    const listener = jest.mocked(Network.addNetworkStateListener).mock.calls.at(-1)![0];
    await act(() => { listener({ isConnected: false }); listener({ isConnected: true }); });
  }
  expect(mockAcquire).toHaveBeenCalledTimes(8);
  const retry = hook.result.current[0]!.retry!;
  await act(() => { retry(); retry(); });
  expect(mockAcquire).toHaveBeenCalledTimes(9);
  await hook.unmount();
  spy.mockRestore();
});

test("manual recovery remains available if the device continues reporting offline", async () => {
  jest.useFakeTimers();
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValueOnce({ isConnected: false });
  mockAcquire.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ uri: "file:///manual", release: jest.fn() });
  const hook = await renderHook(() => useChatThumbnail(connection, identity, image));
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(mockAcquire).toHaveBeenCalledTimes(1);
  await act(() => hook.result.current!.retry!());
  expect(hook.result.current?.uri).toBe("file:///manual");
  await hook.unmount();
});

test("foreground rechecks offline status once for all readers and honors more recent network events", async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  let finish!: () => void;
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValueOnce({ isConnected: false })
    .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ isConnected: true }); }));
  const spy = jest.spyOn(AppState, "addEventListener");
  mockAcquire.mockRejectedValue(new Error("offline"));
  const hook = await renderHook(() => [useChatThumbnail(connection, identity, image),
    useChatThumbnail(connection, identity, { ...image, mediaId: "other" })]);
  const change = spy.mock.calls.find(([event]) => event === "change")![1];
  const network = jest.mocked(Network.addNetworkStateListener).mock.calls[0][0];
  await act(() => { change("background"); change("active"); change("active"); });
  expect(Network.getNetworkStateAsync).toHaveBeenCalledTimes(2);
  await act(() => { network({ isConnected: false }); finish(); });
  expect(mockAcquire).toHaveBeenCalledTimes(2);
  mockAcquire.mockResolvedValue({ uri: "file:///ok", release: jest.fn() });
  await act(() => { change("background"); change("active"); });
  expect(mockAcquire).toHaveBeenCalledTimes(4);
  expect(Network.getNetworkStateAsync).toHaveBeenCalledTimes(3);
  await hook.unmount();
  spy.mockRestore();
});
