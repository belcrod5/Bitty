export type MediaImage = {
  type: "image";
  mediaId: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  status: "importing" | "ready" | "unavailable";
  revision: number;
};

export type MediaIdentity = { storeId: string; subjectId: string };
export type MediaInput = { blocks: ({ type: "text"; text: string } | { type: "image"; mediaId: string })[] };
export type MediaDraftRef = { scopeId: string; draftId: string; revision: number };
export type MediaSend = { input: MediaInput; draft: MediaDraftRef; images: MediaImage[]; clientOperationId: string; identity?: MediaIdentity };

// Images cross the history/cache boundary only in this bounded descriptor format.
export function parseMediaImages(value: unknown): MediaImage[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    if (item.type !== "image" || typeof item.mediaId !== "string"
      || !/^[A-Za-z0-9_-]{1,200}$/.test(item.mediaId)
      || !["importing", "ready", "unavailable"].includes(String(item.status))) return [];
    const number = (key: string) => typeof item[key] === "number" && Number.isSafeInteger(item[key]) && Number(item[key]) >= 0
      ? Number(item[key]) : 0;
    return [{ type: "image" as const, mediaId: item.mediaId,
      mimeType: ["image/png", "image/jpeg", "image/webp"].includes(String(item.mimeType)) ? String(item.mimeType) : "",
      byteSize: number("byteSize"), width: number("width"), height: number("height"),
      status: item.status as MediaImage["status"], revision: number("revision") }];
  });
}

export function mediaScopeKey(identity: MediaIdentity, backendId: string, sessionId: string) {
  return JSON.stringify([identity.storeId, identity.subjectId, backendId, sessionId]);
}

export function mergeMediaImages(current: MediaImage[], incoming: MediaImage[]): MediaImage[] {
  const byId = new Map(current.map((image) => [image.mediaId, image]));
  return incoming.map((image) => {
    const previous = byId.get(image.mediaId);
    return previous && previous.revision > image.revision ? previous : image;
  });
}
