import { createChatMediaDraftFiles } from "./chatMediaDraftFiles";

const mockFiles = new Map<string, { text?: string; size: number; modificationTime?: number }>();
let mockDeleteFails = false;
let mockWriteFails = false;
let mockBlocked: { uri: string; promise: Promise<void> } | undefined;
const mockReads: string[] = [];
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///documents/",
  makeDirectoryAsync: async () => {},
  getInfoAsync: async (uri: string) => {
    mockReads.push(uri); if (mockBlocked?.uri === uri) await mockBlocked.promise;
    return { exists: mockFiles.has(uri), ...mockFiles.get(uri) };
  },
  readAsStringAsync: async (uri: string) => mockFiles.get(uri)!.text,
  writeAsStringAsync: async (uri: string, text: string) => {
    if (mockWriteFails) throw new Error("disk full");
    mockFiles.set(uri, { text, size: text.length });
  },
  moveAsync: async ({ from, to }: { from: string; to: string }) => { mockFiles.set(to, mockFiles.get(from)!); mockFiles.delete(from); },
  deleteAsync: async (uri: string) => { if (mockDeleteFails) throw new Error("busy"); mockFiles.delete(uri); },
  readDirectoryAsync: () => { throw new Error("Never enumerate every session directory"); },
}));

const DAY = 86400000;
const root = "file:///documents/chat-media-drafts/";
const folder = `${root}${"a".repeat(64)}/`;
const imageUri = (id: number) => `${folder}00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const uri = imageUri(1);
let clock = DAY;
const journal = () => createChatMediaDraftFiles(() => clock);
const manifest = (value: unknown) => {
  const text = JSON.stringify(value); mockFiles.set(`${folder}draft.json`, { text, size: text.length });
};
beforeEach(() => { mockFiles.clear(); mockReads.length = 0; mockBlocked = undefined; mockDeleteFails = false; mockWriteFails = false; clock = DAY; });

test("reserves a bounded byte/file budget before copying without listing session directories", async () => {
  const files = journal();
  const lease = files.protect(folder);
  for (let i = 0; i < 10; i++) await files.reserve(imageUri(i), 25 * 1024 * 1024);
  await expect(files.reserve(imageUri(999), 25 * 1024 * 1024)).rejects.toThrow("保存上限");
  expect(JSON.parse(mockFiles.get(`${root}files.json`)!.text!)).toHaveLength(10);
  lease.release();
  mockFiles.clear();
  const tiny = journal();
  const tinyLease = tiny.protect(folder);
  for (let i = 0; i < 128; i++) await tiny.reserve(imageUri(i), 1);
  await expect(tiny.reserve(imageUri(999), 1)).rejects.toThrow("保存上限");
  tinyLease.release();
});

test("expiration removes only old attachments and preserves text, active drafts and unresolved operations", async () => {
  const files = journal();
  await files.reserve(uri, 12); mockFiles.set(uri, { size: 12 });
  manifest({ text: "keep my draft", attachments: [{ uri }], operationId: "unknown-native-send" });
  clock += 31 * DAY;
  await files.prune(); expect(mockFiles.has(uri)).toBe(true);
  manifest({ text: "keep my draft", attachments: [{ uri }] });
  const lease = files.protect(folder);
  await files.prune(); expect(mockFiles.has(uri)).toBe(true);
  lease.release(); await files.prune();
  expect(mockFiles.has(uri)).toBe(false);
  expect(JSON.parse(mockFiles.get(`${folder}draft.json`)!.text!)).toEqual({ text: "keep my draft", attachments: [] });
});

test("a committed deletion intent finishes after restart even when the first unlink fails", async () => {
  const files = journal();
  await files.reserve(uri, 12); mockFiles.set(uri, { size: 12 });
  manifest({ text: "remote image already saved", attachments: [] });
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  mockDeleteFails = true; await files.discard(uri);
  expect(warn).toHaveBeenCalledWith("[chat-media-drafts] file cleanup failed"); warn.mockRestore();
  expect(mockFiles.has(uri)).toBe(true);
  expect(JSON.parse(mockFiles.get(`${root}files.json`)!.text!)[0].deleting).toBe(true);
  mockDeleteFails = false; await journal().prune();
  expect(mockFiles.has(uri)).toBe(false);
  expect(JSON.parse(mockFiles.get(`${root}files.json`)!.text!)).toEqual([]);
});

test("a failed journal reservation never permits an unrecorded copy on retry", async () => {
  const files = journal(); mockWriteFails = true;
  await expect(files.reserve(uri, 12)).rejects.toThrow("disk full");
  await expect(files.reserve(uri, 12)).rejects.toThrow("disk full");
  mockWriteFails = false; await files.reserve(uri, 12);
  expect(JSON.parse(mockFiles.get(`${root}files.json`)!.text!)).toHaveLength(1);
});

test("corrupt or oversized journals block admission instead of forgetting owned files", async () => {
  mockFiles.set(`${root}files.json`, { text: "broken", size: 6 });
  await expect(journal().reserve(uri, 12)).rejects.toThrow();
  mockFiles.set(`${root}files.json`, { size: 257 * 1024 });
  await expect(journal().reserve(uri, 12)).rejects.toThrow("保存管理");
  expect(mockFiles.has(`${root}files.json`)).toBe(true);
});

test("old journal or legacy originals cannot be automatically reuploaded", async () => {
  const files = journal(); await files.reserve(uri, 12);
  await files.assertFresh(uri);
  clock += 31 * DAY;
  await expect(files.assertFresh(uri)).rejects.toThrow("保存期限");
  const legacy = imageUri(998);
  mockFiles.set(legacy, { size: 12, modificationTime: DAY / 1000 });
  await expect(files.assertFresh(legacy)).rejects.toThrow("保存期限");
});

test("cleanup rejects malformed ownership records and never deletes unknown paths", async () => {
  const files = journal();
  await expect(files.reserve("file:///workspace/user-photo.png", 12)).rejects.toThrow();
  mockFiles.set("file:///workspace/user-photo.png", { size: 12 });
  await files.discard("file:///workspace/user-photo.png");
  expect(mockFiles.has("file:///workspace/user-photo.png")).toBe(true);
});

test("a recovered complete pending journal is committed before accepting another reservation", async () => {
  const text = JSON.stringify([{ uri, bytes: 12, created: clock }]);
  mockFiles.set(`${root}files.json.pending`, { text, size: text.length });
  mockFiles.set(uri, { size: 12 }); manifest({ text: "keep", attachments: [{ uri }] });
  const files = journal(); await files.reserve(imageUri(999), 12);
  expect(JSON.parse(mockFiles.get(`${root}files.json`)!.text!)).toHaveLength(2);
  expect(mockFiles.has(`${root}files.json.pending`)).toBe(false);
});

test("a crash after URI removal reclaims a young orphan without waiting for the age limit", async () => {
  const files = journal(); await files.reserve(uri, 12); mockFiles.set(uri, { size: 12 });
  manifest({ text: "saved remotely", attachments: [] });
  await journal().prune();
  expect(mockFiles.has(uri)).toBe(false);
  expect(JSON.parse(mockFiles.get(`${folder}draft.json`)!.text!)).toEqual({ text: "saved remotely", attachments: [] });
});

test.each(["../outside", "%2e%2e", "image.png", "extra/00000000-0000-4000-8000-000000000001"])("unowned filename %s cannot enter automatic deletion", async (name) => {
  const files = journal();
  await expect(files.reserve(`${folder}${name}`, 12)).rejects.toThrow();
  mockFiles.set(`${folder}${name}`, { size: 12 }); await files.discard(`${folder}${name}`);
  expect(mockFiles.has(`${folder}${name}`)).toBe(true);
});

test("a fresh reservation with no copied file is reclaimed immediately after a crash", async () => {
  const files = journal(); await files.reserve(uri, 12);
  await journal().prune();
  expect(JSON.parse(mockFiles.get(`${root}files.json`)!.text!)).toEqual([]);
  const source = "file:///documents/chat-media-staging/fresh";
  mockFiles.set(source, { size: 12, modificationTime: clock / 1000 });
  await journal().assertFresh(uri, source);
});

test("slow maintenance coalesces timer ticks instead of queueing an unlimited cleanup backlog", async () => {
  const files = journal(); await files.reserve(uri, 12); mockFiles.set(uri, { size: 12 });
  manifest({ text: "keep", attachments: [{ uri }] });
  let finish!: () => void;
  mockBlocked = { uri, promise: new Promise<void>((resolve) => { finish = resolve; }) };
  jest.useFakeTimers(); const stop = files.maintain();
  try {
    await Promise.resolve(); await Promise.resolve();
    jest.advanceTimersByTime(60 * 60000);
    mockBlocked = undefined; finish(); await files.prune();
    expect(mockReads.filter((read) => read === uri)).toHaveLength(2);
  } finally { stop(); jest.useRealTimers(); }
});
