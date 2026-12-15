import path from "node:path";

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGES = 8;
const MAX_PENDING_BYTES = 48 * 1024 * 1024;
const GENERATION_TYPES = new Set(["imageGeneration", "image_generation_call", "image_generation_end"]);
const TOOL_OUTPUT_TYPES = new Set(["function_call_output", "custom_tool_call_output"]);
const IMAGE_CONTENT_TYPES = new Set(["image", "inputImage", "input_image", "localImage"]);

function isImageBlock(block) {
  return IMAGE_CONTENT_TYPES.has(block?.type) || (block?.type === "resource"
    && /^image\//.test(String(block.resource?.mimeType || "")) && typeof block.resource?.blob === "string");
}

export function codexMediaItemId(item) {
  return TOOL_OUTPUT_TYPES.has(item?.type) || item?.type === "image_generation_end"
    ? item.call_id || item.callId || item.id : item?.id;
}

export function codexImageSources(item) {
  if (GENERATION_TYPES.has(item?.type)) {
    return [{ blockId: "image", result: item.result, localPath: item.savedPath }];
  }
  const blocks = item?.type === "mcpToolCall" ? item.result?.content
    : item?.type === "dynamicToolCall" ? item.contentItems
    : TOOL_OUTPUT_TYPES.has(item?.type) ? item.output : null;
  let imageIndex = 0;
  return (Array.isArray(blocks) ? blocks : []).flatMap((block) => {
    if (!isImageBlock(block)) return [];
    return [{ blockId: `image:${imageIndex++}`, result: block.data || block.imageUrl || block.image_url,
      ...(block.resource?.blob ? { result: block.resource.blob } : {}) }];
  }).slice(0, MAX_IMAGES);
}

function decodeImage(value) {
  if (typeof value !== "string" || !value) return null;
  const encoded = value.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
  const paddingAt = encoded.indexOf("=");
  if (encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || encoded.length % 4
    || /[^A-Za-z0-9+/=]/.test(encoded) || /=/.test(encoded.slice(0, -2))
    || (paddingAt !== -1 && paddingAt < encoded.length - (encoded.endsWith("==") ? 2 : 1))
    || (encoded.endsWith("==") && !/[AQgw]==$/.test(encoded))
    || (!encoded.endsWith("==") && encoded.endsWith("=") && !/[AEIMQUYcgkosw048]=$/.test(encoded))) return null;
  const data = Buffer.from(encoded, "base64");
  return data.length && data.length <= MAX_IMAGE_BYTES ? data : null;
}

// Provider conversion is shared by live events and history/legacy-relay ingestion.
// File bytes never become an Agent event or a replay entry.
export function createCodexMediaAdapter({ store, owner, nativeStoreId, generatedRoot } = {}) {
  let pendingBytes = 0;
  let pendingCount = 0;

  async function importItem(item, { sessionId, turnId = "", cwd = "", history } = {}) {
    const itemId = codexMediaItemId(item);
    if (!store || !sessionId || !itemId) return null;
    let blocks = codexImageSources(item);
    let readHistory = history?.read;
    if (!blocks.length) return null;
    const nativeFileId = typeof item.fileId === "string" ? item.fileId : "";
    // Each admitted item may hold several inline sources while they are saved.
    // Reserve their combined size before the first await, not just the current image.
    const size = history?.byteLength ?? blocks.reduce((total, block) => total + (typeof block.result === "string"
      ? Buffer.byteLength(block.result) : 0), 0);
    const admitted = pendingCount < 3 && pendingBytes + size <= MAX_PENDING_BYTES;
    item = null;
    if (admitted) {
      pendingCount += 1;
      pendingBytes += size;
    } else {
      for (const block of blocks) delete block.result;
    }
    try {
      for (let index = 0; index < blocks.length; index++) {
        const block = blocks[index];
        const source = { nativeStoreId, backendId: "codex", sessionId, turnId, itemId, blockId: block.blockId,
          ...(nativeFileId ? { nativeFileId } : {}) };
        // The source tombstone is authoritative. Do not decode old inline
        // bytes or reopen native saved files when history is read again.
        const current = await store.beginImport({ owner, source, fromHistory: Boolean(history) });
        // The oversized placeholder only knows about image:0. Later blocks
        // may still be deferred even when that first image is already ready.
        if (!current && history?.oversized && block.blockId === "image:0") {
          const { items } = await store.snapshot({ owner, backendId: "codex", sessionId, itemIds: [itemId] });
          const count = Math.min(MAX_IMAGES, items[0].images.length);
          while (blocks.length < count) blocks.push({ blockId: `image:${blocks.length}` });
        }
        if (!current || current.expired) { delete block.result; continue; }
        if (!admitted) {
          await store.markUnavailable({ owner, source,
            reason: size > MAX_PENDING_BYTES ? "image_source_too_large" : "image_import_busy" });
          continue;
        }
        const allowedRoots = [generatedRoot, cwd].filter(Boolean).map((root) => path.resolve(root));
        if (typeof block.localPath === "string" && path.isAbsolute(block.localPath) && allowedRoots.length) {
          try {
            await store.importGenerated({ owner, source, localPath: block.localPath, allowedRoots });
            delete block.result;
            continue;
          } catch {
            // An absent native saved file can still have an inline result.
          }
        }
        if (readHistory) {
          // A large record initially has just one placeholder. Load all of its
          // blocks once, after admission and the existing-source check.
          const payload = await readHistory().catch(() => null);
          readHistory = null;
          const id = codexMediaItemId(payload);
          const sources = codexImageSources(payload);
          if ((!id || id === itemId) && sources[index]?.blockId === block.blockId) blocks = sources;
        }
        const data = decodeImage(blocks[index].result);
        delete blocks[index].result;
        if (data) {
          try { await store.importGenerated({ owner, source, data }); }
          catch (error) {
            await store.markUnavailable({ owner, source,
              reason: error.code === "media_intake_busy" ? "image_import_busy" : "image_import_failed" });
          }
        } else {
          await store.markUnavailable({ owner, source,
            reason: nativeFileId ? "native_file_unavailable" : "image_source_unavailable" });
        }
      }
    } finally {
      for (const block of blocks) delete block.result;
      if (admitted) {
        pendingCount -= 1;
        pendingBytes -= size;
      }
    }
    if (history) return;
    const snapshot = await store.snapshot({ owner, backendId: "codex", sessionId, itemIds: [itemId] });
    return { images: snapshot.items[0].images, storeId: snapshot.storeId, subjectId: snapshot.subjectId,
      mediaSnapshotRevision: snapshot.mediaRevision };
  }

  return { importItem };
}

function stripImageContent(blocks) {
  return Array.isArray(blocks) ? blocks.filter((block) => !isImageBlock(block)) : blocks;
}

function legacyItem(item) {
  if (!item || typeof item !== "object") return item;
  if (GENERATION_TYPES.has(item.type)) return null;
  if (item.type === "mcpToolCall" && item.result && typeof item.result === "object") {
    return { ...item, result: { ...item.result, content: stripImageContent(item.result.content) } };
  }
  if (item.type === "dynamicToolCall") return { ...item, contentItems: stripImageContent(item.contentItems) };
  if (TOOL_OUTPUT_TYPES.has(item.type) && Array.isArray(item.output)) {
    return { ...item, output: stripImageContent(item.output) };
  }
  if ((item.type === "userMessage" || item.type === "agentMessage" || item.type === "message") && Array.isArray(item.content)) {
    const content = stripImageContent(item.content);
    return { ...item, content: content.length ? content : [{ type: "text", text: "画像（この接続では表示できません）" }] };
  }
  return item;
}

function projectTurn(turn) {
  return turn && Array.isArray(turn.items) ? { ...turn, items: turn.items.map(legacyItem).filter(Boolean) } : turn;
}

function projectThread(thread) {
  return thread && Array.isArray(thread.turns) ? { ...thread, turns: thread.turns.map(projectTurn) } : thread;
}

// Keep the native RPC contract for old clients. Generation items and their paired
// notifications are omitted; RPC IDs, status, and terminal events are preserved.
export function projectCodexMediaForLegacy(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  let result = payload.result;
  let params = payload.params;
  if (String(payload.method || "").startsWith("codex/event/image_generation_")
    || ["image_generation_begin", "image_generation_end"].includes(params?.msg?.type)) return null;
  if (params?.item) {
    const item = legacyItem(params.item);
    if (!item && ["item/started", "item/completed", "rawResponseItem/completed", "item/rawResponseItem/completed"].includes(payload.method)) return null;
    params = { ...params, item };
  }
  if (params?.turn) params = { ...params, turn: projectTurn(params.turn) };
  if (params?.thread) params = { ...params, thread: projectThread(params.thread) };
  if (result && typeof result === "object") {
    result = { ...result,
      ...(result.thread ? { thread: projectThread(result.thread) } : {}),
      ...(result.turn ? { turn: projectTurn(result.turn) } : {}),
      ...(Array.isArray(result.data) ? { data: result.data.map((entry) => {
        if (entry?.turns) return projectThread(entry);
        if (entry?.items) return projectTurn(entry);
        if (entry?.item) {
          const item = legacyItem(entry.item);
          return item ? { ...entry, item } : null;
        }
        return legacyItem(entry);
      }).filter(Boolean) } : {}),
    };
  }
  return { ...payload, ...(params ? { params } : {}), ...(payload.result !== undefined ? { result } : {}) };
}

export function codexMediaItems(payload) {
  const items = [];
  if (payload?.params?.item) items.push(payload.params.item);
  const turns = [payload?.params?.turn, payload?.result?.turn,
    ...(payload?.params?.thread?.turns || []), ...(payload?.result?.thread?.turns || [])].filter(Boolean);
  for (const entry of payload?.result?.data || []) {
    if (entry?.turns) turns.push(...entry.turns);
    else if (entry?.items) turns.push(entry);
    else if (entry?.item) items.push({ ...entry.item, mediaTurnId: entry.turnId });
    else if (entry?.id) items.push(entry);
  }
  for (const turn of turns) {
    for (const item of turn.items || []) items.push({ ...item, mediaTurnId: turn.id });
  }
  return items.filter((item) => codexImageSources(item).length);
}
