const mockWrite = jest.fn();
jest.mock("expo-file-system", () => ({ File: jest.fn().mockImplementation(() => ({ create: jest.fn(), write: mockWrite })) }));
jest.mock("./cloudflareAccessFetch", () => ({ getCloudflareAccessHeadersForUrl: () => ({ "CF-Access-Client-Id": "access" }) }));
import { downloadChatThumbnail, requestChatMedia, uploadChatImage } from "./chatMedia";

class Transfer {
  static last: Transfer;
  headers: Record<string, string> = {};
  open = jest.fn(); abort = jest.fn(); send = jest.fn(); setRequestHeader = (key: string, value: string) => { this.headers[key] = value; };
  getResponseHeader = jest.fn(() => "0");
  onload?: () => void; onerror?: () => void; ontimeout?: () => void;
  onprogress?: (event: { loaded: number }) => void; onreadystatechange?: () => void;
  response: unknown; status = 200; readyState = 0;
  constructor() { Transfer.last = this; }
}
const connection = { runnerUrl: "https://runner.local", runnerToken: "paired" };
const originalXHR = global.XMLHttpRequest;
const originalFetch = global.fetch;
const receipt = { storeId: "store", subjectId: "owner", image: {
  type: "image", mediaId: "image1", mimeType: "image/png", status: "ready", revision: 1, width: 1, height: 1, byteSize: 1,
} };
beforeEach(() => { global.XMLHttpRequest = Transfer as unknown as typeof XMLHttpRequest; mockWrite.mockClear(); });
afterEach(() => { global.XMLHttpRequest = originalXHR; global.fetch = originalFetch; jest.useRealTimers(); });

test("binary upload uses RN's file URI body and paired/Access headers, without reading image bytes into JS", async () => {
  const result = uploadChatImage(connection, "upload-1", "file:///draft/image.png", "image/png");
  const request = Transfer.last;
  expect(request.open).toHaveBeenCalledWith("PUT", "https://runner.local/media/uploads/upload-1");
  expect(request.send).toHaveBeenCalledWith({ uri: "file:///draft/image.png" });
  expect(request.headers).toMatchObject({ authorization: "Bearer paired", "CF-Access-Client-Id": "access", "content-type": "image/png" });
  request.response = JSON.stringify(receipt);
  request.onload?.();
  await expect(result).resolves.toMatchObject({ image: { mediaId: "image1" } });
});

test("a lost upload response is recovered by receipt without sending the bytes twice", async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => receipt });
  const result = uploadChatImage(connection, "recover", "file:///draft/image.png", "image/png");
  const first = Transfer.last;
  first.ontimeout?.();
  await jest.advanceTimersByTimeAsync(500);
  await expect(result).resolves.toEqual(receipt);
  expect(global.fetch).toHaveBeenCalledWith("https://runner.local/media/uploads/recover", expect.objectContaining({ method: "GET" }));
  expect(Transfer.last).toBe(first);
});

test("network and gateway failures retry the same upload twice with backoff", async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
  const result = uploadChatImage(connection, "recover", "file:///draft/image.png", "image/png");
  const first = Transfer.last;
  first.onerror?.();
  await jest.advanceTimersByTimeAsync(499);
  expect(Transfer.last).toBe(first);
  await jest.advanceTimersByTimeAsync(1);
  const second = Transfer.last;
  expect(second).not.toBe(first);
  second.status = 502;
  second.response = "<html>Bad Gateway</html>";
  second.onload?.();
  await jest.advanceTimersByTimeAsync(1499);
  expect(Transfer.last).toBe(second);
  await jest.advanceTimersByTimeAsync(1);
  const last = Transfer.last;
  expect(last).not.toBe(second);
  for (const request of [second, last]) {
    expect(request.open).toHaveBeenCalledWith("PUT", "https://runner.local/media/uploads/recover");
    expect(request.send).toHaveBeenCalledWith({ uri: "file:///draft/image.png" });
  }
  last.status = 429;
  last.onload?.();
  await expect(result).rejects.toThrow("HTTP 429");
  expect(jest.getTimerCount()).toBe(0);
});

test.each([401, 409, 413, 415, 507])("HTTP %s does not retry an upload", async (status) => {
  global.fetch = jest.fn();
  const result = uploadChatImage(connection, "invalid", "file:///draft/image.png", "image/png");
  const first = Transfer.last;
  first.status = status;
  first.onload?.();
  await expect(result).rejects.toThrow(`HTTP ${status}`);
  expect(Transfer.last).toBe(first);
  expect(global.fetch).not.toHaveBeenCalled();
});

test("thumbnail transfer aborts during an oversized response", async () => {
  const result = downloadChatThumbnail(connection, "image1", "file:///cache/thumbnail", 100);
  Transfer.last.onprogress?.({ loaded: 101 });
  expect(Transfer.last.abort).toHaveBeenCalled();
  await expect(result).rejects.toThrow("上限");
  expect(mockWrite).not.toHaveBeenCalled();
});

test("thumbnail uses its own endpoint and bounded binary file write, never original fallback", async () => {
  const result = downloadChatThumbnail(connection, "image1", "file:///cache/thumbnail", 100);
  expect(Transfer.last.open).toHaveBeenCalledWith("GET", "https://runner.local/media/image1?variant=thumbnail");
  Transfer.last.response = new Uint8Array([1, 2, 3]).buffer;
  Transfer.last.onload?.();
  await expect(result).resolves.toBe(3);
  expect(mockWrite).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
});

test.each(["", "/drafts?backendId=codex&scopeId=s", "/snapshot"])("truncated media read %s is rejected", async (path) => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError("truncated"); } });
  await expect(requestChatMedia(connection, path, path === "/snapshot" ? { itemIds: ["item"] } : undefined)).rejects.toThrow("truncated");
});

test("a draft write retains its existing empty response handling", async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError("empty"); } });
  await expect(requestChatMedia(connection, "/drafts", { text: "text" })).resolves.toEqual({});
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

test("viewport cancellation propagates to the in-flight snapshot fetch", async () => {
  const viewport = new AbortController();
  global.fetch = jest.fn().mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const read = requestChatMedia(connection, "/snapshot", { itemIds: ["one"] }, viewport.signal);
  viewport.abort();
  await expect(read).rejects.toThrow("aborted");
});

test("cancelling a running thumbnail aborts its XHR without writing partial bytes", async () => {
  const controller = new AbortController();
  const read = downloadChatThumbnail(connection, "image", "file:///cache/thumbnail", 100, controller.signal);
  controller.abort();
  await expect(read).rejects.toThrow("中断");
  expect(Transfer.last.abort).toHaveBeenCalledTimes(1);
  expect(mockWrite).not.toHaveBeenCalled();
});
