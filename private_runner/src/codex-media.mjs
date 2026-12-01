import path from "node:path";

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const IMAGE_CONTENT_TYPES = new Set(["image", "inputImage", "input_image", "localImage"]);

function isImageBlock(block) {
  return IMAGE_CONTENT_TYPES.has(block?.type) || (block?.type === "resource"
    && /^image\//.test(String(block.resource?.mimeType || "")) && typeof block.resource?.blob === "string");
}

export function codexImageSources(item) {
  if (item?.type === "imageGeneration" || item?.type === "image_generation_call") {
    return [{ blockId: "image", result: item.result, localPath: item.savedPath }];
  }
  const blocks = item?.type === "mcpToolCall" ? item.result?.content
    : item?.type === "dynamicToolCall" ? item.contentItems : null;
  let imageIndex = 0;
  return (Array.isArray(blocks) ? blocks : []).flatMap((block) => {
    if (!isImageBlock(block)) return [];
    return [{ blockId: `image:${imageIndex++}`, result: block.data || block.imageUrl || block.image_url,
      ...(block.resource?.blob ? { result: block.resource.blob } : {}) }];
  }).slice(0, 8);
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

  async function importItem(item, { sessionId, turnId = "", cwd = "" } = {}) {
    if (!store || !sessionId || !item?.id) return null;
    const blocks = codexImageSources(item);
    if (!blocks.length) return null;
    const itemId = item.id;
    const nativeFileId = typeof item.fileId === "string" ? item.fileId : "";
    // Each admitted item may hold several inline sources while they are saved.
    // Reserve their combined size before the first await, not just the current image.
    const size = blocks.reduce((total, block) => total + (typeof block.result === "string"
      ? Buffer.byteLength(block.result) : 0), 0);
    const admitted = pendingCount < 3 && pendingBytes + size <= 48 * 1024 * 1024;
    item = null;
    if (admitted) {
      pendingCount += 1;
      pendingBytes += size;
    } else {
      for (const block of blocks) delete block.result;
    }
    try {
      for (const block of blocks) {
        const source = { nativeStoreId, backendId: "codex", sessionId, turnId, itemId, blockId: block.blockId,
          ...(nativeFileId ? { nativeFileId } : {}) };
        // The source tombstone is authoritative. Do not decode old inline
        // bytes or reopen native saved files when history is read again.
        const current = await store.beginImport({ owner, source });
        if (current.expired) { delete block.result; continue; }
        if (!admitted) {
          await store.markUnavailable({ owner, source, reason: "image_import_busy" });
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
        const data = decodeImage(block.result);
        delete block.result;
        if (data) {
          try { await store.importGenerated({ owner, source, data }); }
          catch { await store.markUnavailable({ owner, source, reason: "image_import_failed" }); }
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
  if (item.type === "imageGeneration" || item.type === "image_generation_call") return null;
  if (item.type === "mcpToolCall" && item.result && typeof item.result === "object") {
    return { ...item, result: { ...item.result, content: stripImageContent(item.result.content) } };
  }
  if (item.type === "dynamicToolCall") return { ...item, contentItems: stripImageContent(item.contentItems) };
  if (["function_call_output", "custom_tool_call_output"].includes(item.type) && Array.isArray(item.output)) {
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
