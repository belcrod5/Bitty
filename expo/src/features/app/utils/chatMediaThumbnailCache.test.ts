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
