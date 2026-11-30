import { RUNNER_AUTHENTICATION } from "./runner-login-http.mjs";
import { mediaError } from "./chat-media-store.mjs";

export function createChatMediaHttpHandler({ store, clientStateStore, json, readJsonBody }) {
  return async function handleChatMedia(req, res, url, pathname) {
    if (pathname !== "/media" && !pathname.startsWith("/media/")) return false;
    const owner = req[RUNNER_AUTHENTICATION]?.ownerSubjectId;
    if (!owner) { json(res, 401, { error: "authentication_required" }); return true; }
    try {
      if (req.method === "GET" && pathname === "/media") {
        json(res, 200, await store.identity(owner));
      } else if (pathname === "/media/drafts" && req.method === "GET") {
        const request = { owner, backendId: url.searchParams.get("backendId"), scopeId: url.searchParams.get("scopeId") };
        json(res, 200, clientStateStore ? await clientStateStore.readManagedDraft(request) : await store.getDraft(request));
      } else if (pathname === "/media/drafts" && req.method === "PUT") {
        const request = { ...await readJsonBody(req, 128 * 1024), owner };
        json(res, 200, clientStateStore ? await clientStateStore.saveManagedDraft(request) : await store.putDraft(request));
      } else if (pathname === "/media/snapshot" && req.method === "POST") {
        json(res, 200, await store.snapshot({ ...await readJsonBody(req, 64 * 1024), owner }));
      } else if (pathname.startsWith("/media/operations/") && req.method === "GET") {
        json(res, 200, await store.getOperation({ owner, operationId: decodeURIComponent(pathname.slice(18)) }));
      } else if (pathname.startsWith("/media/uploads/")) {
        const uploadId = decodeURIComponent(pathname.slice(15));
        if (req.method === "GET") {
          json(res, 200, { ...await store.identity(owner), image: await store.getUpload(owner, uploadId) });
        } else if (req.method === "PUT") {
          const limits = await store.identity(owner);
          const mimeType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
          if (!limits.supportedMimeTypes.includes(mimeType)) throw mediaError(415, "unsupported_media_type");
          if (Number(req.headers["content-length"]) > limits.maxBytes) throw mediaError(413, "media_too_large");
          const image = await store.upload({ owner, uploadId, data: req, mimeType });
          json(res, 200, { storeId: limits.storeId, subjectId: owner, image });
        } else throw mediaError(405, "method_not_allowed");
      } else if (req.method === "GET" && /^\/media\/[a-f0-9-]{36}$/.test(pathname)) {
        const mediaId = pathname.slice(7);
        const variant = url.searchParams.get("variant") || "thumbnail";
        const result = await store.openReadable({ owner, mediaId, variant });
        res.writeHead(200, { "content-type": result.mimeType, "content-length": result.size,
          "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff",
          "content-disposition": "inline", "vary": "Authorization",
          "etag": `"${mediaId}-${variant}-${result.revision}"` });
        res.once("close", () => result.stream.destroy());
        result.stream.once("error", () => res.destroy());
        result.stream.pipe(res);
      } else throw mediaError(404, "media_route_not_found");
    } catch (error) {
      if (res.headersSent) res.destroy();
      else json(res, error.status || 500, { error: error.code || "media_request_failed",
        message: error.status ? error.message : "画像を保存または読み込めませんでした。" });
    }
    return true;
  };
}
