const mockWrite = jest.fn();
jest.mock("expo-file-system", () => ({ File: jest.fn().mockImplementation(() => ({ create: jest.fn(), write: mockWrite })) }));
jest.mock("./cloudflareAccessFetch", () => ({ getCloudflareAccessHeadersForUrl: () => ({ "CF-Access-Client-Id": "access" }) }));
import { downloadChatThumbnail, uploadChatImage } from "./chatMedia";

class Transfer {
  static last: Transfer;
  headers: Record<string, string> = {};
  open = jest.fn(); abort = jest.fn(); send = jest.fn(); setRequestHeader = (key: string, value: string) => { this.headers[key] = value; };
  getResponseHeader = jest.fn(() => "0");
  onload?: () => void; onprogress?: (event: { loaded: number }) => void; onreadystatechange?: () => void;
  response: unknown; status = 200; readyState = 0;
  constructor() { Transfer.last = this; }
}
const connection = { runnerUrl: "https://runner.local", runnerToken: "paired" };
const originalXHR = global.XMLHttpRequest;
beforeEach(() => { global.XMLHttpRequest = Transfer as unknown as typeof XMLHttpRequest; mockWrite.mockClear(); });
afterEach(() => { global.XMLHttpRequest = originalXHR; });

test("binary upload uses RN's file URI body and paired/Access headers, without reading image bytes into JS", async () => {
  const result = uploadChatImage(connection, "upload-1", "file:///draft/image.png", "image/png");
  const request = Transfer.last;
  expect(request.open).toHaveBeenCalledWith("PUT", "https://runner.local/media/uploads/upload-1");
  expect(request.send).toHaveBeenCalledWith({ uri: "file:///draft/image.png" });
  expect(request.headers).toMatchObject({ authorization: "Bearer paired", "CF-Access-Client-Id": "access", "content-type": "image/png" });
  request.response = JSON.stringify({ storeId: "store", subjectId: "owner", image: {
    type: "image", mediaId: "image1", mimeType: "image/png", status: "ready", revision: 1, width: 1, height: 1, byteSize: 1,
  } });
  request.onload?.();
  await expect(result).resolves.toMatchObject({ image: { mediaId: "image1" } });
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
