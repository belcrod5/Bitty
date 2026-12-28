import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";
import { useChatMediaSnapshot } from "./useChatMediaSnapshot";
import type { ConversationMessage } from "../types/appTypes";
const mockRequest = jest.fn();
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
  expect(mockRequest).toHaveBeenLastCalledWith(expect.anything(), "/snapshot", expect.objectContaining({ itemIds: ["native1", sent.itemId] }));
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
  expect(result.current.imagesForMessage(sent)).toEqual([]);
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
  expect(mockRequest).toHaveBeenCalledWith(expect.anything(), "/snapshot", expect.objectContaining({ itemIds: ["native1"] }));
});

test("does not request visible items from the previous session", async () => {
  mockRequest.mockResolvedValue({ ...identity, mediaRevision: 2, items: [] });
  const { result, rerender } = await renderHook((props: typeof options) => useChatMediaSnapshot(props), { initialProps: options });
  await act(() => result.current.onVisible(["native1"]));
  mockRequest.mockClear();
  await rerender({ ...options, sessionId: "other", messages: [{ ...message, itemId: "other1" }] });
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(mockRequest).toHaveBeenCalledWith(expect.anything(), "/snapshot", expect.objectContaining({ itemIds: ["other1"] }));
});
