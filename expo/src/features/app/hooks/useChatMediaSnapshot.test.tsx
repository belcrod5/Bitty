import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";
import { useChatMediaSnapshot } from "./useChatMediaSnapshot";
import type { ConversationMessage } from "../types/appTypes";
const mockRequest = jest.fn();
jest.mock("../utils/chatMedia", () => ({ requestChatMedia: (...args: unknown[]) => mockRequest(...args) }));
const identity = { storeId: "store", subjectId: "owner" };
const image = { type: "image" as const, mediaId: "image1", mimeType: "image/png", byteSize: 100, width: 10, height: 10, status: "ready" as const, revision: 2 };
const message: ConversationMessage = { id: "ui", itemId: "native1", role: "assistant", content: "", images: [image], mediaSnapshotRevision: 2 };
const options = { runnerUrl: "https://runner", runnerToken: "secret", backendId: "codex", sessionId: "session", identity, messages: [message] };
beforeEach(() => { AppState.currentState = "active"; mockRequest.mockReset(); });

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
