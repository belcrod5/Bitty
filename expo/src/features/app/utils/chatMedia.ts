import { File } from "expo-file-system";
import { getCloudflareAccessHeadersForUrl } from "./cloudflareAccessFetch";
import { parseMediaImages, type MediaIdentity, type MediaImage } from "../../agent/media";

export type MediaConnection = { runnerUrl: string; runnerToken: string };
export type MediaServer = MediaIdentity & { maxBytes: number; maxImages: number; supportedMimeTypes: string[] };
export type MediaDraft = {
  draftId: string; backendId: string; scopeId: string; revision: number; text: string;
  mediaIds: string[]; images: MediaImage[]; expiresAt: string;
};
export type MediaDraftSnapshot = MediaIdentity & { draft: MediaDraft | null; legacyDraft?: { text: string; clientStateRevision: number } };

export function mediaHeaders(connection: MediaConnection) {
  return { ...getCloudflareAccessHeadersForUrl(connection.runnerUrl), authorization: `Bearer ${connection.runnerToken}` };
}

export function mediaUrl(connection: MediaConnection, path: string) {
  return `${connection.runnerUrl.replace(/\/$/, "")}/media${path}`;
}

export async function requestChatMedia<T>(connection: MediaConnection, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort);
  const timeout = setTimeout(abort, 15_000);
  try {
    const response = await fetch(mediaUrl(connection, path), {
      method: body === undefined ? "GET" : path === "/snapshot" ? "POST" : "PUT",
      headers: { ...mediaHeaders(connection), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal,
    });
    if (response.ok && (path === "/snapshot" || (body === undefined && (path === "" || path.startsWith("/drafts?"))))) {
      // A truncated metadata response must not look like a successful empty read.
      return await response.json();
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(String(data.message || data.error || `HTTP ${response.status}`)), { status: response.status });
    return data as T;
  } finally { clearTimeout(timeout); signal?.removeEventListener("abort", abort); }
}

// RN's networking module is the paired Runner TLS boundary. Expo's standalone
// file transfer session does not inherit that trust configuration.
function transferMedia(connection: MediaConnection, path: string, options: {
  uri?: string; mimeType?: string; maxResponseBytes: number; binary?: boolean; signal?: AbortSignal;
}): Promise<{ status: number; response: string | ArrayBuffer }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(options.uri ? "PUT" : "GET", mediaUrl(connection, path));
    request.timeout = 60_000;
    request.responseType = options.binary ? "arraybuffer" : "text";
    for (const [key, value] of Object.entries(mediaHeaders(connection))) request.setRequestHeader(key, value);
    if (options.mimeType) request.setRequestHeader("content-type", options.mimeType);
    request.onprogress = (event) => {
      if (event.loaded > options.maxResponseBytes) { request.abort(); reject(new Error("画像応答が上限を超えています。")); }
    };
    request.onreadystatechange = () => {
      if (request.readyState === 2 && Number(request.getResponseHeader("content-length")) > options.maxResponseBytes) {
        request.abort(); reject(new Error("画像応答が上限を超えています。"));
      }
    };
    request.onerror = () => reject(Object.assign(new Error("画像の通信に失敗しました。"), { status: 0 }));
    request.onabort = () => reject(new Error("画像の通信が中断されました。"));
    request.ontimeout = () => reject(Object.assign(new Error("画像の通信がタイムアウトしました。"), { status: 0 }));
    request.onload = () => resolve({ status: request.status, response: request.response });
    if (options.signal) {
      const abort = () => {
        request.abort();
        reject(new Error("画像の通信が中断されました。"));
      };
      if (options.signal.aborted) return abort();
      options.signal.addEventListener("abort", abort);
      request.onloadend = () => options.signal?.removeEventListener("abort", abort);
    }
    // convertRequestBody in RN supports a file URI body without reading it into JS.
    request.send(options.uri ? { uri: options.uri } as unknown as XMLHttpRequestBodyInit : undefined);
  });
}

export async function uploadChatImage(connection: MediaConnection, uploadId: string, uri: string, mimeType: string) {
  const path = `/uploads/${encodeURIComponent(uploadId)}`;
  for (let attempt = 0; ; attempt++) {
    try {
      const { status, response } = await transferMedia(connection, path, { uri, mimeType, maxResponseBytes: 64 * 1024 });
      let data;
      try { data = JSON.parse(String(response)); } catch {} // Gateways may return HTML.
      if (status < 200 || status >= 300) {
        throw Object.assign(new Error(String(data?.message || data?.error || `HTTP ${status}`)), { status });
      }
      const image = parseMediaImages([data?.image])[0];
      if (!image || image.status !== "ready") throw new Error("画像の保存を確認できませんでした。");
      return { storeId: String(data.storeId), subjectId: String(data.subjectId), image };
    } catch (error) {
      const { status } = error as { status?: number };
      if (status === undefined || ![0, 408, 429, 500, 502, 503, 504, 520, 522, 524].includes(status)) throw error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * 3 ** attempt));
      // A lost response can mean the bytes are already safe on the Runner.
      if (status !== 429) {
        const receipt = await requestChatMedia<MediaIdentity & { image: unknown }>(connection, path).catch(() => null);
        const image = parseMediaImages([receipt?.image])[0];
        if (receipt && image?.status === "ready") return { storeId: receipt.storeId, subjectId: receipt.subjectId, image };
      }
      if (attempt >= 2) throw error;
    }
  }
}

export async function downloadChatThumbnail(connection: MediaConnection, mediaId: string, path: string, maxBytes: number, signal?: AbortSignal) {
  const response = await transferMedia(connection, `/${encodeURIComponent(mediaId)}?variant=thumbnail`,
    { binary: true, maxResponseBytes: maxBytes, signal });
  if (response.status !== 200 || !(response.response instanceof ArrayBuffer) || !response.response.byteLength || response.response.byteLength > maxBytes) {
    throw Object.assign(new Error("Thumbnail unavailable"), { status: response.status });
  }
  const file = new File(path);
  file.create({ overwrite: true, intermediates: true });
  file.write(new Uint8Array(response.response));
  return response.response.byteLength;
}

export type MediaPageSnapshot = MediaIdentity & {
  mediaRevision: number; items: { itemId: string; images: MediaImage[]; snapshotRevision: number }[];
};
