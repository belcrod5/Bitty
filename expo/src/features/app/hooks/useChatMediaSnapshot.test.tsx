import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";
import { useChatMediaSnapshot } from "./useChatMediaSnapshot";
import type { ConversationMessage } from "../types/appTypes";
const mockRequest = jest.fn();
jest.mock("../networkState");
jest.mock("../utils/chatMedia", () => ({ requestChatMedia: (...args: unknown[]) => mockRequest(...args) }));
const identity = { storeId: "store", subjectId: "owner" };
const image = { type: "image" as const, mediaId: "image1", mimeType: "image/png", byteSize: 100, width: 10, height: 10, status: "ready" as const, revision: 2 };
const message: ConversationMessage = { id: "ui", itemId: "native1", role: "assistant", content: "", images: [image], mediaSnapshotRevision: 2 };
const sent = { id: "local", itemId: "media-operation:upload", role: "user" as const, content: "", mediaIdentity: identity, images: [image] };
const options = { runnerUrl: "https://runner", runnerToken: "secret", backendId: "codex", sessionId: "session", identity, messages: [message] };
beforeEach(() => { AppState.currentState = "active"; mockRequest.mockReset(); });

test.each([true, false])("shows a sent photo before layout and checks it once the send settles (accepted=%s)", async (accepted) => {
  const images = accepted ? [image] : [];
  mockRequest.mockResolvedValue({ ...identity, mediaRevision: 0, items: [{ itemId: sent.itemId, images, snapshotRevision: 0 }] });
  const { result, rerender } = await renderHook(({ messages, pendingItemId }: { messages: ConversationMessage[]; pendingItemId?: string }) =>
    useChatMediaSnapshot({ ...options, messages, pendingItemId }), { initialProps: { messages: [message] } });
  await act(() => result.current.onVisible(["native1"]));
  await rerender({ messages: [message, sent], pendingItemId: sent.itemId });
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(result.current.isVisible(sent)).toBe(true);
  expect(result.current.imagesForMessage(sent)).toEqual([image]);
  await rerender({ messages: [message, sent] });
  expect(mockRequest).toHaveBeenLastCalledWith(expect.anything(), "/snapshot", expect.objectContaining({ itemIds: ["native1", sent.itemId] }), expect.anything());
  expect(result.current.imagesForMessage(sent)).toEqual(images);
  await act(() => result.current.onVisible(["native1"]));
  expect(result.current.isVisible(sent)).toBe(false);
});

test("retrying the same operation ignores its previous empty snapshot", async () => {
  const unavailable = { ...image, status: "unavailable" as const, revision: 3 };
  const snapshot = (revision: number, images: ConversationMessage["images"]) => ({ ...identity, mediaRevision: revision,
    items: [{ itemId: sent.itemId, images, snapshotRevision: revision }] });
  mockRequest.mockResolvedValueOnce(snapshot(0, [])).mockResolvedValueOnce(snapshot(0, [unavailable])).mockResolvedValueOnce(snapshot(1, []));
  const { result, rerender } = await renderHook((pending: boolean) =>
    useChatMediaSnapshot({ ...options, messages: [sent], pendingItemId: pending ? sent.itemId : undefined }), { initialProps: false });
  expect(result.current.imagesForMessage(sent)).toEqual([]);
  const initial = result.current.revisionKey;
  await rerender(true);
  expect(result.current.revisionKey).not.toBe(initial);
  expect(result.current.imagesForMessage(sent)).toEqual([image]);
  await rerender(false);
  expect(result.current.imagesForMessage(sent)).toEqual([unavailable]);
  await act(() => result.current.onVisible([]));
  expect(result.current.isVisible(sent)).toBe(false);
  await act(() => result.current.onVisible([sent.itemId]));
  await waitFor(() => expect(result.current.imagesForMessage(sent)).toEqual([]));
});

test("a stale empty snapshot cannot erase a newer live image", async () => {
  mockRequest.mockResolvedValue({ ...identity, mediaRevision: 1, items: [{ itemId: "native1", images: [], snapshotRevision: 1 }] });
  const { result } = await renderHook(() => useChatMediaSnapshot(options));
  await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
  expect(result.current.imagesForMessage(message)).toEqual([image]);
});

test("an explicit newer empty snapshot removes an image", async () => {
  mockRequest.mockResolvedValue({ ...identity, mediaRevision: 3, items: [{ itemId: "native1", images: [], snapshotRevision: 3 }] });
  const { result } = await renderHook(() => useChatMediaSnapshot(options));
  await waitFor(() => expect(result.current.imagesForMessage(message)).toEqual([]));
});

test("a response from the previous owner cannot be applied after switching scope", async () => {
  let complete!: (value: unknown) => void;
  mockRequest.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  mockRequest.mockResolvedValue({ storeId: "other", subjectId: "owner", mediaRevision: 4, items: [] });
  const { result, rerender } = await renderHook((props: typeof options) => useChatMediaSnapshot(props), { initialProps: options });
  await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
  await rerender({ ...options, identity: { storeId: "other", subjectId: "owner" } });
  await act(async () => complete({ ...identity, mediaRevision: 99, items: [{ itemId: "native1", images: [], snapshotRevision: 99 }] }));
  expect(result.current.imagesForMessage(message)).toEqual([image]);
});

test("keeps the measured viewport when media identity arrives after the initial layout", async () => {
  mockRequest.mockResolvedValue({ ...identity, mediaRevision: 2, items: [] });
  const messages = [message, ...Array.from({ length: 20 }, (_, i) => ({
    id: `ui${i}`, itemId: `other${i}`, role: "assistant" as const, content: "text",
  }))];
  const { result, rerender } = await renderHook((ready: boolean) =>
    useChatMediaSnapshot({ ...options, messages, identity: ready ? identity : undefined }), { initialProps: false });
  const initial = result.current.revisionKey;
  await act(() => result.current.onVisible(["other0"]));
  expect(result.current.revisionKey).toBe(initial);
  await act(() => result.current.onVisible(["native1"]));
  const measured = result.current.revisionKey;
  expect(measured).not.toBe(initial);
  expect(result.current.isVisible(message)).toBe(true);
  await rerender(true);
  expect(result.current.revisionKey).not.toBe(measured);
  expect(result.current.isVisible(message)).toBe(true);
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(mockRequest).toHaveBeenCalledWith(expect.anything(), "/snapshot", expect.objectContaining({ itemIds: ["native1"] }), expect.anything());
});

test("does not request visible items from the previous session", async () => {
  mockRequest.mockResolvedValue({ ...identity, mediaRevision: 2, items: [] });
  const { result, rerender } = await renderHook((props: typeof options) => useChatMediaSnapshot(props), { initialProps: options });
  await act(() => result.current.onVisible(["native1"]));
  mockRequest.mockClear();
  await rerender({ ...options, sessionId: "other", messages: [{ ...message, itemId: "other1" }] });
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(mockRequest).toHaveBeenCalledWith(expect.anything(), "/snapshot", expect.objectContaining({ itemIds: ["other1"] }), expect.anything());
});

test("a failed metadata request resumes importing polls and cancels when the item leaves the viewport", async () => {
  jest.useFakeTimers();
  mockRequest.mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...identity, items: [{ itemId: message.itemId, snapshotRevision: 3, images: [{ ...image, status: "importing" }] }] })
    .mockRejectedValue(new Error("offline"));
  const hook = await renderHook(() => useChatMediaSnapshot(options));
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(hook.result.current.imagesForMessage(message)[0].status).toBe("importing");
  await act(() => jest.advanceTimersByTimeAsync(3000));
  expect(mockRequest).toHaveBeenCalledTimes(4);
  await act(() => hook.result.current.onVisible([]));
  await act(() => jest.advanceTimersByTimeAsync(30000));
  expect(mockRequest).toHaveBeenCalledTimes(4);
  await hook.unmount();
  jest.useRealTimers();
});

test.each([null, { itemId: "native1", images: [null], snapshotRevision: 3 }])("invalid snapshot rows exhaust the retry budget and preserve visible images", async (item) => {
  jest.useFakeTimers();
  mockRequest.mockResolvedValue({ ...identity, items: [item] });
  const hook = await renderHook(() => useChatMediaSnapshot(options));
  await act(() => jest.advanceTimersByTimeAsync(30000));
  expect(mockRequest).toHaveBeenCalledTimes(4);
  expect(hook.result.current.imagesForMessage(message)).toEqual([image]);
  mockRequest.mockResolvedValue({ ...identity, items: [{ itemId: "native1", images: [], snapshotRevision: 3 }] });
  await act(() => hook.result.current.retry!());
  expect(hook.result.current.imagesForMessage(message)).toEqual([]);
  expect(hook.result.current.retry).toBeUndefined();
  await hook.unmount();
  jest.useRealTimers();
});

test("scrolling cancels stale requests immediately and batches ten viewport changes", async () => {
  jest.useFakeTimers();
  mockRequest.mockImplementation(() => new Promise(() => {}));
  const hook = await renderHook(() => useChatMediaSnapshot(options));
  const initial = mockRequest.mock.calls[0][3];
  for (let i = 0; i < 10; i++) {
    await act(() => hook.result.current.onVisible(["page" + i]));
    expect(initial.aborted).toBe(true);
    await act(() => jest.advanceTimersByTimeAsync(100));
  }
  expect(mockRequest).toHaveBeenCalledTimes(1);
  await act(() => jest.advanceTimersByTimeAsync(50));
  expect(mockRequest).toHaveBeenCalledTimes(2);
  expect(mockRequest.mock.calls[1][2].itemIds).toEqual(["page9"]);
  await hook.unmount();
  expect(mockRequest.mock.calls[1][3].aborted).toBe(true);
  jest.useRealTimers();
});

test("foreground refresh does not bypass exhausted snapshot retries", async () => {
  jest.useFakeTimers();
  const spy = jest.spyOn(AppState, "addEventListener");
  mockRequest.mockRejectedValue(new Error("offline"));
  const hook = await renderHook(() => useChatMediaSnapshot(options));
  await act(() => jest.advanceTimersByTimeAsync(30000));
  const listener = spy.mock.calls.find(([event]) => event === "change")![1];
  await act(() => { listener("background"); listener("active"); });
  expect(mockRequest).toHaveBeenCalledTimes(4);
  expect(hook.result.current.retry).toBeDefined();
  await hook.unmount();
  spy.mockRestore();
  jest.useRealTimers();
});
