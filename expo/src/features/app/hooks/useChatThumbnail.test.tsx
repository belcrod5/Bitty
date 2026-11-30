import { act, renderHook, waitFor } from "@testing-library/react-native";
import { useChatThumbnail } from "./useChatThumbnail";

const mockAcquire = jest.fn();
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
  await waitFor(() => expect(hook.result.current).toBe("file:///cache/thumbnail"));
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
  await waitFor(() => expect(hook.result.current).toBe("file:///cache/first"));
  await hook.rerender({ changed: true });
  expect(hook.result.current).toBeUndefined(); expect(firstRelease).toHaveBeenCalledTimes(1);
  await act(async () => finish({ uri: "file:///cache/next", release: nextRelease }));
  expect(hook.result.current).toBe("file:///cache/next");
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
  await waitFor(() => expect(hook.result.current).toBe("file:///cache/thumbnail"));
  await hook.rerender({ active: false }); expect(firstRelease).toHaveBeenCalledTimes(1);
  await hook.rerender({ active: true }); expect(hook.result.current).toBeUndefined();
  await act(async () => finish({ uri: "file:///cache/thumbnail", release: nextRelease }));
  expect(hook.result.current).toBe("file:///cache/thumbnail");
  await hook.unmount(); expect(nextRelease).toHaveBeenCalledTimes(1);
});

test("nonready images and unverified ownership never acquire a thumbnail", async () => {
  const hook = await renderHook(() => [useChatThumbnail(connection, undefined, image),
    useChatThumbnail(connection, identity, { ...image, status: "importing" }), useChatThumbnail(connection, identity, image, false)]);
  expect(hook.result.current).toEqual([undefined, undefined, undefined]);
  expect(mockAcquire).not.toHaveBeenCalled(); await hook.unmount();
});
