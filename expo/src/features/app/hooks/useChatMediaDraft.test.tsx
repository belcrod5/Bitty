import { useState } from "react";
import { NativeModules } from "react-native";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { useChatMediaDraft as useDraft } from "./useChatMediaDraft";
import { createChatMediaDraftFiles } from "../utils/chatMediaDraftFiles";
import { mediaScopeKey } from "../../agent/media";
import type { MediaSend } from "../../agent/media";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";

const mockFiles = new Map<string, string>();
const mockRemote = new Map<string, any>();
const mockUpload = jest.fn();
const mockRequest = jest.fn();
const mockBackendStatus = jest.fn();
let mockCount = 0;
let mockOperation = { status: "unknown", nativeAccepted: false };
let mockExpired = false;
let mockCopyFailure = false;
let mockOperationWriteFailure = false;
let mockDraftFiles: ReturnType<typeof createChatMediaDraftFiles>;
jest.mock("../networkState");
jest.mock("../utils/chatMediaDraftFiles", () => {
  const actual = jest.requireActual("../utils/chatMediaDraftFiles");
  return Object.defineProperty({ ...actual }, "chatMediaDraftFiles", {
    get: () => mockDraftFiles || actual.chatMediaDraftFiles,
  });
});
jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA256" }, randomUUID: () => `00000000-0000-4000-8000-${String(++mockCount).padStart(12, "0")}`,
  digestStringAsync: async (_algorithm: string, text: string) => require("node:crypto").createHash("sha256").update(text).digest("hex"),
}));
jest.mock("expo-file-system/legacy", () => ({
  __esModule: true,
  documentDirectory: "file:///documents/",
  getInfoAsync: async (uri: string) => ({ exists: mockFiles.has(uri), size: (mockFiles.get(uri) || "").length, modificationTime: Date.now() / 1000 }),
  makeDirectoryAsync: async () => {},
  writeAsStringAsync: async (uri: string, text: string) => {
    if (mockOperationWriteFailure && text.includes('"operationId"')) throw new Error("write failed");
    mockFiles.set(uri, text);
  },
  readAsStringAsync: async (uri: string) => { if (!mockFiles.has(uri)) throw new Error("missing"); return mockFiles.get(uri); },
  moveAsync: async ({ from, to }: { from: string; to: string }) => { mockFiles.set(to, mockFiles.get(from)!); mockFiles.delete(from); },
  copyAsync: async ({ from, to }: { from: string; to: string }) => { if (mockCopyFailure) throw new Error("copy failed"); mockFiles.set(to, mockFiles.get(from)!); },
  deleteAsync: async (uri: string) => { mockFiles.delete(uri); },
}));
jest.mock("../../agent/client", () => ({ getAgentBackendStatus: (...args: unknown[]) => mockBackendStatus(...args) }));
jest.mock("../utils/chatMedia", () => ({ requestChatMedia: (...args: unknown[]) => mockRequest(...args), uploadChatImage: (...args: unknown[]) => mockUpload(...args) }));
const identity = { storeId: "store", subjectId: "owner" };
const descriptor = { type: "image", mediaId: "image1", mimeType: "image/png", byteSize: 11, width: 20, height: 10, status: "ready", revision: 1 };
const manager = { getSnapshot: () => ({ generation: 1, connectionState: "ready" }) } as RunnerWebSocketManager;
const paste = { uri: "file:///documents/chat-media-staging/00000000-0000-4000-8000-111111111111", mimeType: "image/png" };
const submissions = new Map<MediaSend, () => Promise<void>>();
// A submit promise may outlive its editor. Model its final settlement when a
// test ends, just as ChatScreen's finally does in the application.
function useChatMediaDraft(options: Parameters<typeof useDraft>[0]) {
  const draft = useDraft(options);
  return { ...draft, prepare: async (text: string) => {
    const send = await draft.prepare(text);
    if (send) submissions.set(send, () => draft.sendFinished(send));
    return send;
  } };
}
afterEach(async () => {
  await Promise.allSettled([...submissions.values()].map((finish) => finish())); submissions.clear();
  jest.useRealTimers();
});

beforeEach(() => {
  jest.requireMock("expo-file-system/legacy").documentDirectory = "file:///documents/";
  mockDraftFiles = createChatMediaDraftFiles();
  mockFiles.clear(); mockRemote.clear(); mockCount = 0; mockOperation = { status: "unknown", nativeAccepted: false }; mockExpired = false;
  mockCopyFailure = false; mockOperationWriteFailure = false;
  NativeModules.BittyComposerPaste = { releaseStagedImage: jest.fn() };
  mockFiles.set(paste.uri, "IMAGE-BYTES");
  mockUpload.mockReset().mockResolvedValue({ ...identity, image: descriptor });
  mockBackendStatus.mockReset().mockResolvedValue({ capabilities: { mediaReferences: { version: 1, input: true } } });
  mockRequest.mockReset().mockImplementation(async (_connection: unknown, path: string, body?: any) => {
    if (path === "") return { ...identity, maxBytes: 25 * 1024 * 1024, maxImages: 8, supportedMimeTypes: ["image/png"] };
    if (path.startsWith("/operations/")) return mockOperation;
    if (path.startsWith("/uploads/")) {
      if (mockExpired) throw Object.assign(new Error("expired"), { status: 404 });
      return { ...identity, image: descriptor };
    }
    const scope = body?.scopeId || new URL(`https://runner${path}`).searchParams.get("scopeId")!;
    const remote = mockRemote.get(scope);
    if (body) {
      if (mockExpired && body.mediaIds.includes("image1")) throw Object.assign(new Error("media_not_ready"), { status: 409 });
      if ((remote?.revision || 0) !== body.expectedRevision) throw Object.assign(new Error("conflict"), { status: 409 });
      mockRemote.set(scope, { ...body, revision: body.expectedRevision + 1, images: body.mediaIds.length ? [descriptor] : [] });
    }
    return { ...identity, draft: mockRemote.get(scope) || null, legacyDraft: { text: "caption", clientStateRevision: 3 } };
  });
});

async function renderComposer(scope = "session", supported = true) {
  const hook = await renderHook(() => {
    const [text, setText] = useState("caption");
    const draft = useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token", backendId: "codex", scopeId: scope, text, setText, manager });
    return { draft, text };
  });
  await waitFor(() => expect(hook.result.current.draft.identity).toEqual(identity));
  expect(hook.result.current.draft.supported).toBe(supported);
  return hook;
}

async function attach(hook: Awaited<ReturnType<typeof renderComposer>>) {
  await act(async () => { await hook.result.current.draft.paste(paste); });
  expect(hook.result.current.draft.images).toHaveLength(1);
}

function consume(scope: string) {
  const remote = mockRemote.get(scope);
  mockRemote.set(scope, { ...remote, text: "", mediaIds: [], images: [], revision: remote.revision + 1 });
}

test("photo selection respects available slots and pending submissions", async () => {
  const hook = await renderComposer("selection-limit");
  expect(hook.result.current.draft.selectionLimit).toBe(8);
  await attach(hook);
  expect(hook.result.current.draft.selectionLimit).toBe(7);
  await act(async () => { await hook.result.current.draft.prepare("caption"); });
  expect(hook.result.current.draft.selectionLimit).toBe(0);
  await hook.unmount();
});

test("image initialization waits for control.ready and recovers after reconnect without remounting", async () => {
  let snapshot = { generation: 1, connectionState: "connecting", url: "wss://runner/runner-ws", connectionId: "one" };
  const listeners = new Set<() => void>();
  const request = jest.fn(async () => {
    // Use the real Agent hello client against the same readiness contract as
    // RunnerWebSocketManager.request, rather than mocking a capability result.
    if (snapshot.connectionState !== "ready") throw new Error("runner_ws_not_ready");
    return { channel: "agent", op: "agent.ready", payload: { protocolVersion: 2,
      backends: [{ backendId: "codex", capabilities: { mediaReferences: { version: 1, input: true } } }] } };
  });
  const connection = { getSnapshot: () => snapshot, request,
    subscribeSnapshot: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  } as unknown as RunnerWebSocketManager;
  const transition = async (generation: number, connectionState: string) => act(async () => {
    snapshot = { ...snapshot, generation, connectionState, connectionId: String(generation) };
    for (const listener of listeners) listener();
  });
  mockBackendStatus.mockImplementation(jest.requireActual("../../agent/client").getAgentBackendStatus);
  const hook = await renderHook(() => {
    const [text, setText] = useState("caption");
    return useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token", backendId: "codex", scopeId: "readiness", text, setText, manager: connection });
  });
  expect(request).not.toHaveBeenCalled();
  expect(mockRequest).not.toHaveBeenCalled();
  await expect(hook.result.current.paste(paste)).rejects.toThrow("接続を確認しています");
  await transition(1, "handshaking");
  expect(request).not.toHaveBeenCalled();
  await transition(1, "ready");
  await waitFor(() => expect(hook.result.current.supported).toBe(true));
  expect(request).toHaveBeenCalledTimes(1);
  await transition(2, "connecting");
  await expect(hook.result.current.paste(paste)).rejects.toThrow("接続を確認しています");
  expect(request).toHaveBeenCalledTimes(1);
  await transition(2, "ready");
  await waitFor(() => expect(hook.result.current.supported).toBe(true));
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => { await hook.result.current.paste(paste); });
  expect(hook.result.current.images).toHaveLength(1);
  await hook.unmount();
});

test("a retained binding refreshes capabilities instead of retaining an unsupported result", async () => {
  mockBackendStatus.mockResolvedValueOnce({ capabilities: {} });
  const first = await renderComposer("capabilities", false);
  await expect(first.result.current.draft.paste(paste)).rejects.toThrow("この接続先では画像を送信できません");
  const second = await renderComposer("capabilities");
  await waitFor(() => expect(first.result.current.draft.supported).toBe(true));
  await attach(first);
  expect(second.result.current.draft.images).toHaveLength(1);
  await first.unmount(); await second.unmount();
});

test("paste reports initialization in progress separately from unsupported input", async () => {
  let resolveStatus!: (status: unknown) => void;
  mockBackendStatus.mockReturnValue(new Promise((resolve) => { resolveStatus = resolve; }));
  const hook = await renderHook(() => useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token",
    backendId: "codex", scopeId: "loading", text: "", setText: () => {}, manager }));
  await expect(hook.result.current.paste(paste)).rejects.toThrow("画像を準備しています");
  await act(async () => { resolveStatus({ capabilities: {} }); });
  await waitFor(() => expect(hook.result.current.identity).toEqual(identity));
  await expect(hook.result.current.paste(paste)).rejects.toThrow("この接続先では画像を送信できません");
  await hook.unmount();
});

test.each([
  [404, "Runnerを更新してください"],
  [401, "接続認証を確認してください"],
  [403, "接続認証を確認してください"],
  [503, "画像の準備に失敗しました"],
])("paste distinguishes HTTP %s initialization failure without exposing internal details", async (status, message) => {
  mockRequest.mockRejectedValue(Object.assign(new Error("private-server-path-and-secret"), { status }));
  const hook = await renderHook(() => useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token",
    backendId: "codex", scopeId: `failure-${status}`, text: "", setText: () => {}, manager }));
  await waitFor(async () => { await expect(hook.result.current.paste(paste)).rejects.toThrow(message); });
  await expect(hook.result.current.paste(paste)).rejects.not.toThrow("private-server-path-and-secret");
  expect(mockUpload).not.toHaveBeenCalled();
  await hook.unmount();
});

test("durable draft stores local paths and server references, never image bytes", async () => {
  const hook = await renderComposer();
  await attach(hook);
  const manifest = [...mockFiles].find(([name]) => name.endsWith("draft.json"))![1];
  expect(manifest).not.toContain("IMAGE-BYTES");
  expect(manifest).not.toContain("base64");
  expect(JSON.parse(manifest).attachments[0]).toMatchObject({ image: { mediaId: "image1" } });
  expect(mockRemote.get("session").mediaIds).toEqual(["image1"]);
  await hook.unmount();
});

test("image-only sends use one CAS manifest and survive an uncertain acceptance", async () => {
  const hook = await renderComposer(); await attach(hook);
  await act(async () => hook.result.current.draft.changeText("  \n"));
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare("  \n"))!; });
  expect(send.input.blocks).toEqual([{ type: "image", mediaId: "image1" }]);
  expect(mockRemote.get("session").text).toBe("");
  expect(hook.result.current.draft.unknown).toBe(true);
  await expect(hook.result.current.draft.prepare("again")).rejects.toThrow("受付状態");
  expect(hook.result.current.draft.images).toHaveLength(1);
  await hook.unmount();
});

test("Runner acknowledgement keeps text typed after sending and clears only the sent attachments", async () => {
  const hook = await renderComposer(); await attach(hook);
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare("caption"))!; });
  await act(async () => hook.result.current.draft.changeText("next message"));
  consume("session");
  await act(async () => { await hook.result.current.draft.accepted(send); });
  expect(hook.result.current.text).toBe("next message");
  expect(hook.result.current.draft.images).toEqual([]);
  expect(mockRemote.get("session").text).toBe("next message");
  expect(mockRemote.get("session").mediaIds).toEqual([]);
  await hook.unmount();
});

test("a newer remote draft cannot be cleared while adopting its revision", async () => {
  const hook = await renderComposer(); await attach(hook);
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare("caption"))!; });
  await act(async () => hook.result.current.draft.changeText("local next"));
  const remote = mockRemote.get("session");
  mockRemote.set("session", { ...remote, revision: remote.revision + 2, text: "remote next", mediaIds: ["image1"] });
  await act(async () => { await hook.result.current.draft.accepted(send); });
  expect(mockRemote.get("session").text).toBe("remote next");
  expect(hook.result.current.text).toBe("local next");
  await expect(hook.result.current.draft.prepare("local next")).rejects.toThrow("競合");
  await hook.unmount();
});

test("two panels share one binding and one local manifest for the same owner/session", async () => {
  const a = await renderComposer(); const b = await renderComposer();
  await attach(a);
  expect(b.result.current.draft.images).toHaveLength(1);
  await act(async () => a.result.current.draft.changeText("shared"));
  expect(b.result.current.text).toBe("shared");
  expect([...mockFiles.keys()].filter((name) => name.endsWith("draft.json"))).toHaveLength(1);
  await a.unmount(); await b.unmount();
});

test("failed upload retains the local original and can resume without repasting", async () => {
  mockUpload.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("still offline"));
  const hook = await renderComposer(); await attach(hook);
  expect(hook.result.current.draft.images[0].image).toBeUndefined();
  const uri = hook.result.current.draft.images[0].uri!;
  expect(mockFiles.get(uri)).toBe("IMAGE-BYTES");
  await act(async () => { await expect(hook.result.current.draft.retry()).rejects.toThrow("still offline"); });
  expect(hook.result.current.draft.error).toBe("still offline"); expect(hook.result.current.draft.busy).toBe(false);
  expect(mockFiles.get(uri)).toBe("IMAGE-BYTES");
  await act(async () => { await hook.result.current.draft.retry(); });
  expect(hook.result.current.draft.images[0].image?.mediaId).toBe("image1");
  expect(hook.result.current.draft.error).toBe("");
  await hook.unmount();
});


test("selection overlaps two uploads and one shared submission waits for all images in selection order", async () => {
  const a = await renderComposer("batch");
  const b = await renderComposer("batch");
  const finish: (() => void)[] = [];
  mockUpload.mockImplementation(() => new Promise((resolve) => {
    const mediaId = `image${finish.length + 1}`;
    finish.push(() => resolve({ ...identity, image: { ...descriptor, mediaId } }));
  }));
  await act(async () => {
    for (let i = 1; i <= 3; i++) {
      mockFiles.set(paste.uri, `IMAGE-${i}`);
      await a.result.current.draft.paste(paste);
    }
  });
  expect(a.result.current.draft.images).toHaveLength(3);
  expect(finish).toHaveLength(2);
  let sending!: Promise<MediaSend | null | undefined>;
  await act(async () => { sending = b.result.current.draft.prepare("caption"); });
  expect(a.result.current.draft.preparing).toBe(true);
  await expect(a.result.current.draft.prepare("again")).rejects.toThrow("送信を待っています");
  await act(async () => { finish[0](); });
  expect(finish).toHaveLength(3);
  await act(async () => { finish[2](); });
  expect(b.result.current.draft.busy).toBe(true);
  expect(mockRemote.has("batch")).toBe(false);
  await act(async () => { finish[1](); await sending; });
  expect((await sending)?.input.blocks).toEqual([
    { type: "text", text: "caption" }, { type: "image", mediaId: "image1" },
    { type: "image", mediaId: "image2" }, { type: "image", mediaId: "image3" },
  ]);
  expect(mockRemote.get("batch").revision).toBe(1);
  expect(a.result.current.draft.preparing).toBe(false);
  await a.unmount(); await b.unmount();
});

test.each(["cancel", "edit", "unmount"])("%s immediately cancels a waiting send and preserves the shared draft", async (action) => {
  let complete!: () => void;
  mockUpload.mockImplementationOnce(() => new Promise((resolve) => {
    complete = () => resolve({ ...identity, image: descriptor });
  }));
  const a = await renderComposer(action);
  const b = await renderComposer(action);
  await attach(a);
  let sending!: Promise<MediaSend | null | undefined>;
  await act(async () => { sending = a.result.current.draft.prepare("caption"); });
  if (action === "unmount") await a.unmount();
  else if (action === "edit") await act(async () => b.result.current.draft.changeText("edited"));
  else await act(async () => a.result.current.draft.cancelSend());
  await expect(sending).resolves.toBeNull();
  expect(b.result.current.draft.preparing).toBe(false);
  await act(async () => { complete(); });
  expect(b.result.current.draft.pendingItemId).toBeUndefined();
  expect(mockRemote.get(action)).toMatchObject({ text: action === "edit" ? "edited" : "caption", mediaIds: ["image1"] });
  if (action !== "unmount") await a.unmount();
  await b.unmount();
});

test("one failed upload stops a waiting send and remains retryable across other attachment changes", async () => {
  let fail!: () => void;
  mockUpload.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error("offline")); }));
  const hook = await renderComposer("failed-send");
  await attach(hook);
  let sending!: Promise<MediaSend | null | undefined>;
  await act(async () => { sending = hook.result.current.draft.prepare("caption"); });
  await act(async () => { fail(); await expect(sending).rejects.toThrow("再試行"); });
  expect(hook.result.current.draft.pendingItemId).toBeUndefined();
  const [failed] = hook.result.current.draft.images;
  expect(mockFiles.get(failed.uri!)).toBe("IMAGE-BYTES");
  mockFiles.set(paste.uri, "IMAGE-2");
  await act(async () => { await hook.result.current.draft.paste(paste); });
  expect(hook.result.current.draft.error).toBe("offline");
  await act(async () => hook.result.current.draft.remove(hook.result.current.draft.images[1].uploadId));
  expect(hook.result.current.draft.error).toBe("offline");
  await act(async () => { await hook.result.current.draft.retry(); });
  expect(mockUpload.mock.calls[2][1]).toBe(failed.uploadId);
  expect(hook.result.current.draft.error).toBe("");
  expect(hook.result.current.draft.pendingItemId).toBeUndefined();
  await hook.unmount();
});

test("reverting to the previous caption while its replacement is saving syncs the final edit", async () => {
  const hook = await renderComposer("revert");
  await attach(hook);
  jest.useFakeTimers();
  const request = mockRequest.getMockImplementation()!;
  let finish!: () => void;
  mockRequest.mockImplementation(async (connection, path, body) => {
    if (body?.text === "replacement") await new Promise<void>((resolve) => { finish = resolve; });
    return request(connection, path, body);
  });
  await act(async () => hook.result.current.draft.changeText("replacement"));
  await act(async () => { jest.advanceTimersByTime(600); });
  await act(async () => hook.result.current.draft.changeText("caption"));
  await act(async () => { jest.advanceTimersByTime(600); });
  await act(async () => { finish(); });
  expect(mockRemote.get("revert").text).toBe("caption");
  await hook.unmount();
});

test("queue admission keeps the sent manifest pending until native consumption", async () => {
  const hook = await renderComposer(); await attach(hook);
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare("caption"))!; });
  expect(hook.result.current.draft.pendingItemId).toBe(`media-operation:${send.clientOperationId}`);
  await act(async () => { await hook.result.current.draft.admitted(send); });
  expect(mockRemote.get("session").text).toBe("caption");
  expect(mockRemote.get("session").mediaIds).toEqual(["image1"]);
  expect(hook.result.current.draft.pending).toBe(true);
  expect(hook.result.current.draft.pendingItemId).toBe(`media-operation:${send.clientOperationId}`);
  expect(hook.result.current.draft.conflict).toBe(false);
  expect(hook.result.current.text).toBe("");
  await act(async () => hook.result.current.draft.changeText("after admission"));
  consume("session");
  await act(async () => { await hook.result.current.draft.accepted(send); });
  expect(hook.result.current.draft.pending).toBe(false);
  expect(hook.result.current.draft.pendingItemId).toBeUndefined();
  expect(hook.result.current.text).toBe("after admission");
  expect(hook.result.current.draft.images).toEqual([]);
  await hook.unmount();
});

test("managed text-only drafts retain the CAS reference after all images are removed", async () => {
  const hook = await renderComposer(); await attach(hook);
  await act(async () => hook.result.current.draft.remove(hook.result.current.draft.images[0].uploadId));
  await waitFor(() => expect(mockRemote.get("session").mediaIds).toEqual([]));
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare("text only"))!; });
  expect(send.images).toEqual([]);
  expect(send.draft.revision).toBeGreaterThan(0);
  expect(send.input.blocks).toEqual([{ type: "text", text: "text only" }]);
  consume("session");
  await act(async () => { await hook.result.current.draft.accepted(send); });
  expect(hook.result.current.draft.unknown).toBe(false);
  await hook.unmount();
});

test("lost acknowledgements followed by an interrupted native run reconcile by nativeAccepted", async () => {
  const hook = await renderComposer(); await attach(hook);
  await act(async () => { await hook.result.current.draft.prepare("caption"); });
  consume("session");
  mockOperation = { status: "interrupted", nativeAccepted: true };
  await act(async () => { await hook.result.current.draft.retry(); });
  expect(hook.result.current.draft.unknown).toBe(false);
  expect(hook.result.current.draft.images).toEqual([]);
  await hook.unmount();
});

test("an expired remote reference asks for a new paste instead of resurrecting a released local original", async () => {
  const hook = await renderComposer(); await attach(hook);
  consume("session"); // Models expiration into a newer tombstone.
  await expect(hook.result.current.draft.prepare("caption")).rejects.toThrow("conflict");
  mockExpired = true;
  await expect(hook.result.current.draft.resolveConflict(false)).rejects.toThrow("もう一度貼り付け");
  expect(mockRemote.get("session").mediaIds).toEqual([]);
  expect(mockUpload).toHaveBeenCalledTimes(1);
  await hook.unmount();
});

test("managed commands without images keep slash handling and preserve compact input", async () => {
  const hook = await renderComposer(); await attach(hook);
  await act(async () => hook.result.current.draft.remove(hook.result.current.draft.images[0].uploadId));
  await waitFor(() => expect(mockRemote.get("session").mediaIds).toEqual([]));
  await act(async () => hook.result.current.draft.changeText("/compact"));
  await act(async () => expect(await hook.result.current.draft.prepare("/compact")).toBeUndefined());
  expect(mockRemote.get("session").text).toBe("/compact");
  expect(hook.result.current.draft.unknown).toBe(false);
  await act(async () => hook.result.current.draft.changeText("/status"));
  await act(async () => expect(await hook.result.current.draft.prepare("/status")).toBeUndefined());
  await act(async () => hook.result.current.draft.commandAccepted("/status"));
  expect(mockRemote.get("session").text).toBe("");
  await hook.unmount();
});

test("a complete pending manifest recovers when destination replacement was interrupted", async () => {
  const hook = await renderComposer(); await attach(hook);
  const [path, serialized] = [...mockFiles].find(([name]) => name.endsWith("draft.json"))!;
  await hook.unmount(); await new Promise((resolve) => setTimeout(resolve, 0));
  mockFiles.set(`${path}.pending`, JSON.stringify({ ...JSON.parse(serialized), text: "recovered after crash" }));
  mockFiles.delete(path);
  const restored = await renderComposer();
  expect(restored.result.current.text).toBe("recovered after crash");
  expect(restored.result.current.draft.images).toHaveLength(1);
  await restored.unmount();
});

test("proven not_started releases protection and the next explicit send uses a fresh operation ID", async () => {
  const hook = await renderComposer(); await attach(hook);
  let first!: MediaSend;
  await act(async () => { first = (await hook.result.current.draft.prepare("caption"))!; });
  mockOperation = { status: "not_started", nativeAccepted: false };
  await act(async () => { await hook.result.current.draft.retry(); });
  expect(hook.result.current.draft.pendingItemId).toBeUndefined();
  let next!: MediaSend;
  await act(async () => { next = (await hook.result.current.draft.prepare("caption"))!; });
  expect(next.clientOperationId).not.toBe(first.clientOperationId);
  await hook.unmount();
});

test("normalized captions clear on admission while later input stays intact", async () => {
  const hook = await renderComposer(); await attach(hook);
  await act(async () => hook.result.current.draft.changeText(" caption \n"));
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare(" caption \n"))!; });
  expect(mockRemote.get("session").text).toBe("caption");
  await act(async () => { await hook.result.current.draft.admitted(send); });
  expect(hook.result.current.text).toBe("");
  consume("session");
  await act(async () => { await hook.result.current.draft.accepted(send); });
  expect(hook.result.current.text).toBe("");
  await hook.unmount();
});

test("a sent draft completes in its original scope after the UI adopts a native session ID", async () => {
  const hook = await renderHook(({ scope }: { scope: string }) => {
    const [text, setText] = useState("caption");
    return { draft: useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token", backendId: "codex", scopeId: scope, text, setText, manager }), text };
  }, { initialProps: { scope: "provisional" } });
  await waitFor(() => expect(hook.result.current.draft.supported).toBe(true));
  await act(async () => { await hook.result.current.draft.paste(paste); });
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare("caption"))!; });
  const admitted = hook.result.current.draft.admitted; const accepted = hook.result.current.draft.accepted;
  await hook.rerender({ scope: "native" });
  await waitFor(() => expect(hook.result.current.draft.supported).toBe(true));
  await act(async () => hook.result.current.draft.changeText("new scope input"));
  await act(async () => { await admitted(send); }); consume("provisional");
  await act(async () => { await accepted(send); });
  expect(hook.result.current.text).toBe("new scope input");
  const manifests = [...mockFiles].filter(([path]) => path.endsWith("draft.json")).map(([,value]) => JSON.parse(value));
  expect(manifests.find((entry) => entry.draftId === send.draft.draftId)).toMatchObject({ attachments: [], text: "" });
  await hook.unmount();
});

test("old acknowledgement uses the canonical binding after the same chat is reopened", async () => {
  const first = await renderComposer(); await attach(first);
  let send!: MediaSend;
  await act(async () => { send = (await first.result.current.draft.prepare("caption"))!; });
  const admitted = first.result.current.draft.admitted; const accepted = first.result.current.draft.accepted;
  await first.unmount(); await new Promise((resolve) => setTimeout(resolve, 0));
  const reopened = await renderComposer();
  await act(async () => reopened.result.current.draft.changeText("new input after reopening"));
  await act(async () => { await admitted(send); }); consume("session");
  await act(async () => { await accepted(send); });
  expect(reopened.result.current.text).toBe("new input after reopening");
  const manifest = JSON.parse([...mockFiles].find(([name]) => name.endsWith("draft.json"))![1]);
  expect(manifest.text).toBe("new input after reopening");
  expect(manifest.attachments).toEqual([]);
  await reopened.unmount();
});

test("voice or programmatic text entered before the first attachment joins the same draft", async () => {
  const hook = await renderHook(() => {
    const [text, setText] = useState("caption");
    return { text, setText, draft: useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token", backendId: "codex", scopeId: "voice", text, setText, manager }) };
  });
  await waitFor(() => expect(hook.result.current.draft.supported).toBe(true));
  await act(async () => hook.result.current.setText("dictated text"));
  await act(async () => { await hook.result.current.draft.paste(paste); });
  expect(mockRemote.get("voice").text).toBe("dictated text");
  await hook.unmount();
});


test("mac Application Support staging is acknowledged only after its durable draft copy succeeds", async () => {
  const nativeImage = { uri: "file:///Application%20Support/Bitty/chat-media-staging/image.png", mimeType: "image/png" };
  mockFiles.set(nativeImage.uri, "STAGED-IMAGE");
  const hook = await renderComposer("mac-staging");
  mockCopyFailure = true;
  await expect(hook.result.current.draft.paste(nativeImage)).rejects.toThrow("copy failed");
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).not.toHaveBeenCalled();
  expect(mockFiles.get(nativeImage.uri)).toBe("STAGED-IMAGE");
  mockCopyFailure = false;
  await act(async () => { await hook.result.current.draft.retry(); });
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).toHaveBeenCalledWith(nativeImage.uri);
  expect(hook.result.current.draft.images[0].image).toMatchObject({ mediaId: "image1" });
  // Native release validates its own staging set; JS never deletes an arbitrary
  // Application Support path simply because it was passed to the composer.
  expect(mockFiles.get(nativeImage.uri)).toBe("STAGED-IMAGE");
  await hook.unmount();
});

test("the local original is released only after upload and the remote draft CAS are both durable", async () => {
  const request = mockRequest.getMockImplementation()!;
  let failSave = true;
  mockRequest.mockImplementation((connection: unknown, path: string, body?: unknown) => {
    if (path === "/drafts" && body && failSave) throw new Error("draft save failed");
    return request(connection, path, body);
  });
  const hook = await renderComposer("handoff"); await attach(hook);
  const localUri = hook.result.current.draft.images[0].uri!;
  expect(mockFiles.get(localUri)).toBe("IMAGE-BYTES");
  expect(hook.result.current.draft.error).toContain("draft save failed");
  failSave = false;
  await act(async () => { await hook.result.current.draft.retry(); });
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(hook.result.current.draft.images[0]).toMatchObject({ image: { mediaId: "image1" } });
  expect(hook.result.current.draft.images[0].uri).toBeUndefined();
  expect(mockFiles.has(localUri)).toBe(false);
  const saved = JSON.parse([...mockFiles].find(([path]) => path.includes("chat-media-drafts/") && path.endsWith("draft.json"))![1]);
  expect(saved.attachments[0].uri).toBeUndefined();
  expect(mockRemote.get("handoff").mediaIds).toEqual(["image1"]);
  await hook.unmount();
});

test("restored remote-only images remain valid without the original upload receipt ID", async () => {
  mockRemote.set("remote-only", { draftId: "remote-draft", revision: 1, text: "remote text", mediaIds: ["image1"], images: [descriptor] });
  const hook = await renderComposer("remote-only");
  expect(hook.result.current.draft.images[0].uri).toBeUndefined();
  mockRemote.set("remote-only", { draftId: "another-draft", revision: 2, text: "another edit", mediaIds: [], images: [] });
  await expect(hook.result.current.draft.prepare("remote text")).rejects.toThrow("conflict");
  await act(async () => { await hook.result.current.draft.resolveConflict(false); });
  expect(mockRemote.get("remote-only").mediaIds).toEqual(["image1"]);
  expect(mockRequest.mock.calls.some(([, path]) => path.startsWith("/uploads/"))).toBe(false);
  expect(mockUpload).not.toHaveBeenCalled();
  await hook.unmount();
});

test("an old failed local upload cannot resurrect its bytes after the retention deadline", async () => {
  mockUpload.mockRejectedValueOnce(new Error("offline"));
  const hook = await renderComposer("old-offline"); await attach(hook);
  const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 86400000);
  try {
    await act(async () => { await expect(hook.result.current.draft.retry()).rejects.toThrow("保存期限"); });
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(hook.result.current.text).toBe("caption");
  } finally { clock.mockRestore(); await hook.unmount(); }
});

test("removing an offline attachment releases its local file even when the remote CAS is unavailable", async () => {
  mockUpload.mockRejectedValueOnce(new Error("offline"));
  const hook = await renderComposer("offline-removal"); await attach(hook);
  const entry = hook.result.current.draft.images[0];
  mockRequest.mockRejectedValue(new Error("offline"));
  await act(async () => hook.result.current.draft.remove(entry.uploadId));
  await waitFor(() => expect(mockFiles.has(entry.uri!)).toBe(false));
  expect(hook.result.current.draft.images).toEqual([]);
  expect(hook.result.current.text).toBe("caption");
  await hook.unmount();
});

test("automatic checks ignore missing during submission and expose one same-ID retry only after it settles", async () => {
  const hook = await renderComposer("auto-missing"); await attach(hook); jest.useFakeTimers();
  mockOperation = { status: "missing", nativeAccepted: false };
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare("caption"))!; });
  await act(async () => { jest.advanceTimersByTime(2000); });
  expect(hook.result.current.draft.retryReady).toBe(false); expect(hook.result.current.draft.error).toBe("");
  await act(async () => { await hook.result.current.draft.sendFinished(send); });
  expect(hook.result.current.draft.retryReady).toBe(true);
  expect(hook.result.current.draft.pendingItemId).toBeUndefined();
  expect(hook.result.current.draft.error).toBe("送信できませんでした。");
  const queries = mockRequest.mock.calls.filter(([, path]) => path.startsWith("/operations/")).length;
  await act(async () => { jest.advanceTimersByTime(20000); });
  expect(mockRequest.mock.calls.filter(([, path]) => path.startsWith("/operations/"))).toHaveLength(queries);
  let retried!: MediaSend;
  await act(async () => { retried = (await hook.result.current.draft.prepare("edited"))!; });
  expect(retried.clientOperationId).toBe(send.clientOperationId);
  expect(hook.result.current.draft.pendingItemId).toBe(`media-operation:${retried.clientOperationId}`);
  expect(retried.input).toEqual(send.input); expect(hook.result.current.draft.error).toBe("");
  await hook.unmount();
});

test("a failed operation manifest write does not leave a submission permanently in flight", async () => {
  const hook = await renderComposer("failed-operation-write"); await attach(hook); jest.useFakeTimers();
  mockOperation = { status: "missing", nativeAccepted: false }; mockOperationWriteFailure = true;
  await act(async () => { await expect(hook.result.current.draft.prepare("caption")).rejects.toThrow("write failed"); });
  mockOperationWriteFailure = false;
  await act(async () => { jest.advanceTimersByTime(2000); });
  expect(hook.result.current.draft.retryReady).toBe(true);
  expect(hook.result.current.draft.error).toBe("送信できませんでした。");
  await hook.unmount();
});

test("ordinary queued submission stays silent and automatically converges when native acceptance arrives", async () => {
  const hook = await renderComposer("auto-queued"); await attach(hook); jest.useFakeTimers();
  mockOperation = { status: "missing", nativeAccepted: false };
  let send!: MediaSend;
  await act(async () => { send = (await hook.result.current.draft.prepare("caption"))!; await hook.result.current.draft.admitted(send); });
  await act(async () => { await hook.result.current.draft.sendFinished(send); });
  expect(hook.result.current.draft.pending).toBe(true); expect(hook.result.current.draft.error).toBe("");
  expect(hook.result.current.draft.retryReady).toBe(false);
  await act(async () => hook.result.current.draft.changeText("next message"));
  consume("auto-queued"); mockOperation = { status: "completed", nativeAccepted: true };
  await act(async () => { jest.advanceTimersByTime(2000); });
  expect(hook.result.current.draft.pending).toBe(false); expect(hook.result.current.draft.images).toEqual([]);
  expect(hook.result.current.text).toBe("next message"); expect(hook.result.current.draft.error).toBe("");
  await hook.unmount();
});

test("unmounting and reopening does not forget that the original submission is still in flight", async () => {
  const first = await renderComposer("reopen-sending"); await attach(first);
  let send!: MediaSend;
  await act(async () => { send = (await first.result.current.draft.prepare("caption"))!; });
  const finish = first.result.current.draft.sendFinished;
  await first.unmount(); await new Promise((resolve) => setTimeout(resolve, 0));
  mockOperation = { status: "missing", nativeAccepted: false };
  const reopened = await renderComposer("reopen-sending");
  expect(reopened.result.current.draft.retryReady).toBe(false); expect(reopened.result.current.draft.error).toBe("");
  await act(async () => { await finish(send); });
  expect(reopened.result.current.draft.retryReady).toBe(true);
  await reopened.unmount();
});

test("multiple editors and concurrent checks share one request and release their timer on unmount", async () => {
  const first = await renderComposer("shared-check"); const second = await renderComposer("shared-check"); await attach(first);
  jest.useFakeTimers(); let resolve!: (value: unknown) => void;
  const request = mockRequest.getMockImplementation()!;
  mockRequest.mockImplementation((connection: unknown, path: string, body?: unknown) => path.startsWith("/operations/")
    ? new Promise((finish) => { resolve = finish; }) : request(connection, path, body));
  await act(async () => { await first.result.current.draft.prepare("caption"); });
  let one!: Promise<void>; let two!: Promise<void>;
  await act(async () => { one = first.result.current.draft.retry(); two = second.result.current.draft.retry(); });
  expect(mockRequest.mock.calls.filter(([, path]) => path.startsWith("/operations/"))).toHaveLength(1);
  await first.unmount(); await second.unmount();
  await act(async () => { resolve({ status: "unknown", nativeAccepted: false }); await Promise.all([one, two]); });
  const count = mockRequest.mock.calls.length;
  await act(async () => { jest.advanceTimersByTime(20000); }); expect(mockRequest).toHaveBeenCalledTimes(count);
});

test("a late old-operation response cannot clear a newly prepared draft", async () => {
  const hook = await renderComposer("late-check"); await attach(hook);
  let send!: MediaSend; await act(async () => { send = (await hook.result.current.draft.prepare("caption"))!; });
  let resolve!: (value: unknown) => void;
  const request = mockRequest.getMockImplementation()!;
  mockRequest.mockImplementation((connection: unknown, path: string, body?: unknown) => path.startsWith("/operations/")
    ? new Promise((finish) => { resolve = finish; }) : request(connection, path, body));
  let checking!: Promise<void>;
  await act(async () => { checking = hook.result.current.draft.retry(); });
  consume("late-check"); await act(async () => { await hook.result.current.draft.accepted(send); });
  mockFiles.set(paste.uri, "NEXT-IMAGE");
  await attach(hook); let next!: MediaSend;
  await act(async () => { next = (await hook.result.current.draft.prepare("new message"))!; });
  await act(async () => { resolve({ status: "completed", nativeAccepted: true }); await checking; });
  expect(hook.result.current.draft.images).toHaveLength(1);
  expect(hook.result.current.draft.unknown).toBe(true); expect(next.clientOperationId).not.toBe(send.clientOperationId);
  await hook.unmount();
});

function savedLocalDraft(scope: string) {
  const digest = require("node:crypto").createHash("sha256").update(mediaScopeKey(identity, "codex", scope)).digest("hex");
  const relative = `chat-media-drafts/${digest}/00000000-0000-4000-8000-222222222222`;
  const previous = "file:///var/mobile/Containers/Data/Application/11111111-1111-4111-8111-111111111111/Documents/";
  const file = `file:///documents/chat-media-drafts/${digest}/draft.json`;
  const draft = { draftId: "saved-draft", revision: 0, text: "saved caption", managed: true,
    attachments: [{ uploadId: "saved-upload", uri: `${previous}${relative}`, mimeType: "image/png", sourceUri: undefined as string | undefined }] };
  const created = Date.now() - 86400000;
  mockFiles.set(file, JSON.stringify(draft));
  mockFiles.set("file:///documents/chat-media-drafts/files.json", JSON.stringify([{ uri: `${previous}${relative}`, bytes: 11, created }]));
  return { draft, file, relative, previous, created };
}

test("an updated app recovers the original text and image, writes stable paths and retries the same upload", async () => {
  const saved = savedLocalDraft("legacy-container");
  const original = `file:///documents/${saved.relative}`;
  mockFiles.set(original, "IMAGE-BYTES");
  mockUpload.mockRejectedValueOnce(new Error("offline"));
  const hook = await renderComposer("legacy-container");
  expect(hook.result.current.draft.error).toBe("offline");
  expect(hook.result.current.text).toBe(saved.draft.text);
  expect(hook.result.current.draft.images[0]).toMatchObject({ uri: original, uploadId: "saved-upload" });
  await act(async () => hook.result.current.draft.changeText(saved.draft.text));
  await waitFor(() => expect(JSON.parse(mockFiles.get(saved.file)!).attachments[0].uri).toBe(saved.relative));
  expect(JSON.parse(mockFiles.get("file:///documents/chat-media-drafts/files.json")!)[0]).toEqual({
    uri: saved.relative, bytes: 11, created: saved.created,
  });
  expect(mockFiles.get(original)).toBe("IMAGE-BYTES");
  await hook.unmount(); await new Promise((resolve) => setTimeout(resolve, 0));
  const documents = "file:///var/mobile/Containers/Data/Application/33333333-3333-4333-8333-333333333333/Documents/";
  for (const [name, contents] of [...mockFiles]) {
    mockFiles.set(name.replace("file:///documents/", documents), contents); mockFiles.delete(name);
  }
  jest.requireMock("expo-file-system/legacy").documentDirectory = documents;
  mockDraftFiles = createChatMediaDraftFiles();
  let finish!: () => void;
  mockUpload.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ ...identity, image: descriptor }); }));
  const reopened = await renderComposer("legacy-container");
  expect(reopened.result.current.text).toBe(saved.draft.text);
  expect(reopened.result.current.draft.images[0].uri).toBe(`${documents}${saved.relative}`);
  expect(JSON.parse(mockFiles.get(`${documents}chat-media-drafts/files.json`)!)[0].created).toBe(saved.created);
  expect(reopened.result.current.draft.busy).toBe(true);
  await act(async () => { finish(); });
  expect(reopened.result.current.draft.images[0].image?.mediaId).toBe("image1");
  expect(mockUpload).toHaveBeenCalledWith(expect.anything(), "saved-upload", `${documents}${saved.relative}`, "image/png");
  expect(mockRemote.get("legacy-container").text).toBe(saved.draft.text);
  await reopened.unmount();
});

test("an interrupted copy rehydrates its old staging URI and persists that source relative to Documents", async () => {
  const saved = savedLocalDraft("legacy-staging");
  const stagingPath = "chat-media-staging/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
  saved.draft.attachments[0].sourceUri = `${saved.previous}${stagingPath}`;
  mockFiles.set(saved.file, JSON.stringify(saved.draft));
  const source = `file:///documents/${stagingPath}`;
  mockFiles.set(source, "IMAGE-BYTES");
  const hook = await renderComposer("legacy-staging");
  expect(hook.result.current.draft.images[0].sourceUri).toBe(source);
  await act(async () => hook.result.current.draft.changeText(saved.draft.text));
  await waitFor(() => expect(JSON.parse(mockFiles.get(saved.file)!).attachments[0].sourceUri).toBe(stagingPath));
  await act(async () => { await hook.result.current.draft.retry(); });
  expect(mockUpload).toHaveBeenCalledWith(expect.anything(), "saved-upload", `file:///documents/${saved.relative}`, "image/png");
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).toHaveBeenCalledWith(source);
  expect(mockFiles.has(source)).toBe(false);
  await hook.unmount();
});

test("migration preserves an unresolved operation and cannot accidentally submit it again", async () => {
  const saved = savedLocalDraft("legacy-operation");
  const draft = { ...saved.draft, operationId: "saved-operation", operationRevision: 7,
    operationText: "submitted caption", operationImages: [descriptor], operationRetryAllowed: false };
  mockFiles.set(saved.file, JSON.stringify(draft));
  mockFiles.set(`file:///documents/${saved.relative}`, "IMAGE-BYTES");
  const hook = await renderComposer("legacy-operation");
  expect(hook.result.current.draft.unknown).toBe(true);
  await expect(hook.result.current.draft.prepare("different message")).rejects.toThrow("受付状態");
  await act(async () => hook.result.current.draft.changeText(saved.draft.text));
  await waitFor(() => expect(JSON.parse(mockFiles.get(saved.file)!).attachments[0].uri).toBe(saved.relative));
  expect(JSON.parse(mockFiles.get(saved.file)!)).toMatchObject({ operationId: draft.operationId,
    operationRevision: draft.operationRevision, operationText: draft.operationText, operationImages: draft.operationImages });
  expect(mockUpload).not.toHaveBeenCalled();
  await hook.unmount();
});

test.each(["traversal", "foreign scope", "duplicate original", "duplicate upload", "corrupt JSON"])("a retained %s manifest blocks image admission without replacing local state", async (invalid) => {
  const scope = `invalid-${invalid}`;
  const saved = savedLocalDraft(scope);
  const draft = JSON.parse(JSON.stringify(saved.draft));
  if (invalid === "traversal") draft.attachments[0].uri = `${saved.previous}chat-media-drafts/../outside`;
  if (invalid === "foreign scope") draft.attachments[0].uri = `${saved.previous}chat-media-drafts/${"f".repeat(64)}/00000000-0000-4000-8000-222222222222`;
  if (invalid === "duplicate original") draft.attachments.push({ ...draft.attachments[0], uploadId: "another-upload", uri: saved.relative });
  if (invalid === "duplicate upload") draft.attachments.push({ ...draft.attachments[0], uri: saved.relative.replace("222222222222", "333333333333") });
  const serialized = invalid === "corrupt JSON" ? "incomplete JSON" : JSON.stringify(draft);
  mockFiles.set(saved.file, serialized);
  const hook = await renderHook(() => useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token",
    backendId: "codex", scopeId: scope, text: "new caption", setText: () => {}, manager }));
  await waitFor(async () => { await expect(hook.result.current.paste(paste)).rejects.toThrow("保存済みの下書きは保持"); });
  expect(mockFiles.get(saved.file)).toBe(serialized);
  expect(mockUpload).not.toHaveBeenCalled();
  await hook.unmount();
});

test("a transient media initialization failure recovers without discarding text edited during backoff", async () => {
  jest.useFakeTimers();
  mockRequest.mockRejectedValueOnce({ status: 503 });
  mockRemote.set("retry-init", { draftId: "remote", revision: 1, text: "earlier text", images: [] });
  const hook = await renderHook(() => {
    const [text, setText] = useState("");
    const draft = useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token",
      backendId: "codex", scopeId: "retry-init", text, setText, manager });
    return { draft, text };
  });
  expect(hook.result.current.draft.identity).toBeUndefined();
  await act(() => hook.result.current.draft.changeText("typed meanwhile"));
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(hook.result.current.draft.identity).toEqual(identity);
  expect(hook.result.current.text).toBe("typed meanwhile");
  expect(mockUpload).not.toHaveBeenCalled();
  await hook.unmount();
});

test("an edit made during reconnect cancels a waiting send in another panel sharing the draft", async () => {
  let complete!: () => void;
  mockUpload.mockImplementationOnce(() => new Promise((resolve) => {
    complete = () => resolve({ ...identity, image: descriptor });
  }));
  const first = await renderComposer("retry-shared");
  await attach(first);
  let sending!: Promise<MediaSend | null | undefined>;
  await act(async () => { sending = first.result.current.draft.prepare("caption"); });
  expect(first.result.current.draft.preparing).toBe(true);
  jest.useFakeTimers();
  mockRequest.mockRejectedValueOnce({ status: 503 });
  const second = await renderHook(() => {
    const [text, setText] = useState("");
    const draft = useChatMediaDraft({ runnerUrl: "https://runner", runnerToken: "token",
      backendId: "codex", scopeId: "retry-shared", text, setText, manager });
    return { draft, text };
  });
  await act(() => second.result.current.draft.changeText("new caption"));
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(second.result.current.draft.identity).toEqual(identity);
  expect(second.result.current.text).toBe("new caption");
  expect(first.result.current.text).toBe("new caption");
  expect(first.result.current.draft.preparing).toBe(false);
  await expect(sending).resolves.toBeNull();
  await act(async () => complete());
  expect(mockRemote.get("retry-shared")).toMatchObject({ text: "new caption", mediaIds: ["image1"] });
  expect(mockUpload).toHaveBeenCalledTimes(1);
  await first.unmount(); await second.unmount();
});
