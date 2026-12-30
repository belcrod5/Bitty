const mockFiles = new Map<string, string>();
const mockDownload = jest.fn();
jest.mock("expo-crypto", () => ({ CryptoDigestAlgorithm: { SHA256: "SHA256" }, digestStringAsync: async (_a: string, text: string) => require("node:crypto").createHash("sha256").update(text).digest("hex") }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/", makeDirectoryAsync: async () => {},
  readAsStringAsync: async (uri: string) => { if (!mockFiles.has(uri)) throw new Error("missing"); return mockFiles.get(uri); },
  writeAsStringAsync: async (uri: string, value: string) => { mockFiles.set(uri, value); },
  moveAsync: async ({ from, to }: any) => { mockFiles.set(to, mockFiles.get(from)!); mockFiles.delete(from); },
  getInfoAsync: async (uri: string) => ({ exists: mockFiles.has(uri) }),
  deleteAsync: async (uri: string) => { mockFiles.delete(uri); },
}));
jest.mock("./chatMedia", () => ({ downloadChatThumbnail: (...args: unknown[]) => mockDownload(...args) }));
const image = { type: "image" as const, mediaId: "one", revision: 1, status: "ready" as const, mimeType: "image/png", width: 10, height: 10, byteSize: 10 };
const connection = { runnerUrl: "https://runner", runnerToken: "token" };
beforeEach(() => { jest.resetModules(); mockFiles.clear(); mockDownload.mockReset(); });

test("thumbnail downloads reserve at most two slots, deduplicate, and scope cached bytes by owner", async () => {
  const { acquireChatThumbnail } = require("./chatMediaThumbnailCache");
  let active = 0; let maximum = 0; const waiting: (() => void)[] = [];
  mockDownload.mockImplementation(async (_c: unknown, _id: string, path: string) => {
    active++; maximum = Math.max(maximum, active);
    await new Promise<void>((resolve) => waiting.push(resolve));
    active--; mockFiles.set(path, "THUMB"); return 5;
  });
  const promises = ["one", "one", "two", "three"].map((mediaId) => acquireChatThumbnail(connection, { storeId: "store", subjectId: "a" }, { ...image, mediaId }));
  for (let i = 0; i < 100 && waiting.length < 2; i++) await Promise.resolve();
  expect(waiting).toHaveLength(2); expect(maximum).toBe(2);
  waiting.shift()!();
  for (let i = 0; i < 100 && mockDownload.mock.calls.length < 3; i++) await Promise.resolve();
  expect(maximum).toBe(2);
  while (waiting.length) waiting.shift()!();
  const acquired = await Promise.all(promises); acquired.forEach((value) => value.release());
  expect(mockDownload).toHaveBeenCalledTimes(3);
  const cached = await acquireChatThumbnail(connection, { storeId: "store", subjectId: "a" }, image); cached.release();
  expect(mockDownload).toHaveBeenCalledTimes(3);
  const otherOwner = acquireChatThumbnail(connection, { storeId: "store", subjectId: "b" }, image);
  for (let i = 0; i < 100 && !waiting.length; i++) await Promise.resolve();
  waiting.shift()!(); const other = await otherOwner; other.release();
  expect(other.uri).not.toBe(cached.uri);
});

test("invalidating a corrupt lease preserves other thumbnails and later repairs", async () => {
  const { acquireChatThumbnail } = require("./chatMediaThumbnailCache");
  mockDownload.mockImplementation(async (_c: unknown, _id: string, path: string) => {
    mockFiles.set(path, "THUMB"); return 5;
  });
  const read = (mediaId: string) => acquireChatThumbnail(connection, { storeId: "store", subjectId: "a" }, { ...image, mediaId });
  const first = await read("one"), stale = await read("one"), other = await read("two");
  first.invalidate(); first.release();
  const repaired = await read("one");
  stale.invalidate(); stale.release();
  (await read("one")).release();
  (await read("two")).release();
  expect(mockDownload.mock.calls.map((call) => call[1])).toEqual(["one", "two", "one"]);
  repaired.release(); other.release();
});

test("queued downloads stop when the last reader leaves, keeping downloads another panel needs", async () => {
  const { acquireChatThumbnail } = require("./chatMediaThumbnailCache");
  let unblock!: () => void;
  const gate = new Promise<void>((resolve) => { unblock = resolve; });
  mockDownload.mockImplementation(async () => { await gate; return 5; });
  const read = (mediaId: string, signal?: AbortSignal) => acquireChatThumbnail(connection,
    { storeId: "store", subjectId: "a" }, { ...image, mediaId }, signal);
  const abort = new AbortController();
  const running = [read("one"), read("two")];
  const unused = read("offscreen", abort.signal);
  const shared = [read("shared", abort.signal), read("shared")];
  for (let i = 0; i < 100 && mockDownload.mock.calls.length < 2; i++) await Promise.resolve();
  expect(mockDownload).toHaveBeenCalledTimes(2);
  abort.abort();
  await expect(unused).rejects.toThrow("cancelled");
  unblock();
  for (const lease of await Promise.all([...running, ...shared])) lease.release();
  expect(mockDownload.mock.calls.map((call) => call[1])).toEqual(["one", "two", "shared"]);
});

test("only the final reader aborts a running download and a fresh token waits for cleanup", async () => {
  const { acquireChatThumbnail } = require("./chatMediaThumbnailCache");
  let finish!: () => void;
  mockDownload.mockImplementationOnce(() => new Promise((_, reject) => {
    finish = () => reject(Object.assign(new Error("old token"), { status: 401 }));
  })).mockResolvedValue(5);
  const read = (token: string, signal?: AbortSignal) => acquireChatThumbnail({ ...connection, runnerToken: token },
    { storeId: "store", subjectId: "a" }, image, signal);
  const a = new AbortController(), b = new AbortController();
  const old = Promise.allSettled([read("old", a.signal), read("old", b.signal)]);
  for (let i = 0; i < 100 && !mockDownload.mock.calls.length; i++) await Promise.resolve();
  const signal = mockDownload.mock.calls[0][4];
  a.abort();
  expect(signal.aborted).toBe(false);
  b.abort();
  expect(signal.aborted).toBe(true);
  const fresh = read("new");
  for (let i = 0; i < 30; i++) await Promise.resolve();
  expect(mockDownload).toHaveBeenCalledTimes(1);
  finish();
  await old;
  const lease = await fresh;
  expect(mockDownload.mock.calls.map(([connection]) => connection.runnerToken)).toEqual(["old", "new"]);
  lease.release();
});
