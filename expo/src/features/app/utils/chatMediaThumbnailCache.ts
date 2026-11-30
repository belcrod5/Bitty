import * as Crypto from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import type { MediaIdentity, MediaImage } from "../../agent/media";
import { downloadChatThumbnail, type MediaConnection } from "./chatMedia";

const MAX_FILES = 128;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 512 * 1024;
type Entry = { size: number; accessed: number; ready: boolean };
const entries = new Map<string, Entry>();
const readers = new Map<string, number>();
const pending = new Map<string, Promise<string>>();
let loaded: Promise<void> | undefined;
let io: Promise<unknown> = Promise.resolve();
let activeDownloads = 0;
const waiting: (() => void)[] = [];
const directory = () => `${FileSystem.cacheDirectory}chat-media-thumbnails/`;

function serial<T>(task: () => Promise<T>): Promise<T> {
  const result = io.then(task); io = result.catch(() => {}); return result;
}
async function saveIndex() {
  const root = directory();
  await FileSystem.writeAsStringAsync(`${root}index.pending`, JSON.stringify([...entries]));
  await FileSystem.moveAsync({ from: `${root}index.pending`, to: `${root}index.json` });
}
async function ensureLoaded() {
  if (!loaded) loaded = serial(async () => {
    const root = directory();
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
    let values: unknown;
    try { values = JSON.parse(await FileSystem.readAsStringAsync(`${root}index.json`)); } catch {}
    if (Array.isArray(values) && values.length <= MAX_FILES) {
      for (const row of values) {
        if (!Array.isArray(row) || !/^[a-f0-9]{64}$/.test(row[0]) || !row[1] || typeof row[1] !== "object") continue;
        const entry = row[1] as Entry;
        if (!entry.ready || !Number.isSafeInteger(entry.size) || entry.size > MAX_THUMBNAIL_BYTES || entry.size < 0) {
          await FileSystem.deleteAsync(`${root}${row[0]}`, { idempotent: true });
          continue;
        }
        entries.set(row[0], entry);
      }
    } else {
      // Only this disposable cache is reset; original images and drafts are separate.
      await FileSystem.deleteAsync(root, { idempotent: true });
      await FileSystem.makeDirectoryAsync(root, { intermediates: true });
    }
    await saveIndex();
  });
  return loaded;
}

export async function acquireChatThumbnail(connection: MediaConnection, identity: MediaIdentity, image: MediaImage) {
  const key = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
    JSON.stringify([identity.storeId, identity.subjectId, image.mediaId, "thumbnail", image.revision]));
  await ensureLoaded();
  const path = `${directory()}${key}`;
  readers.set(key, (readers.get(key) || 0) + 1);
  const release = () => { const next = (readers.get(key) || 1) - 1; if (next > 0) readers.set(key, next); else readers.delete(key); };
  try {
    const info = entries.get(key)?.ready ? await FileSystem.getInfoAsync(path) : null;
    if (info?.exists) {
      entries.get(key)!.accessed = Date.now();
      return { uri: path, release };
    }
    let task = pending.get(key);
    if (!task) {
      if (pending.size >= 24) throw new Error("Thumbnail download queue is full");
      task = (async () => {
        if (activeDownloads >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
        else activeDownloads += 1;
        try {
          await serial(async () => {
            let bytes = [...entries.values()].reduce((total, entry) => total + entry.size, 0);
            for (const [candidate, entry] of [...entries].sort((a, b) => a[1].accessed - b[1].accessed)) {
              if (entries.size < MAX_FILES && bytes + MAX_THUMBNAIL_BYTES <= MAX_BYTES) break;
              if (readers.get(candidate) || pending.has(candidate)) continue;
              await FileSystem.deleteAsync(`${directory()}${candidate}`, { idempotent: true });
              entries.delete(candidate); bytes -= entry.size;
            }
            if (entries.size >= MAX_FILES || bytes + MAX_THUMBNAIL_BYTES > MAX_BYTES) throw new Error("Image cache is full");
            // Reserve and persist the filename before download so interrupted
            // transfers can be removed from the bounded index on next launch.
            entries.set(key, { size: MAX_THUMBNAIL_BYTES, accessed: Date.now(), ready: false });
            await saveIndex();
          });
          const byteSize = await downloadChatThumbnail(connection, image.mediaId, path, MAX_THUMBNAIL_BYTES);
          await serial(async () => {
            entries.set(key, { size: byteSize, accessed: Date.now(), ready: true });
            await saveIndex();
          });
          return path;
        } catch (error) {
          await serial(async () => { entries.delete(key); await FileSystem.deleteAsync(path, { idempotent: true }); await saveIndex(); });
          throw error;
        } finally {
          const next = waiting.shift();
          if (next) next(); else activeDownloads -= 1;
        }
      })();
      pending.set(key, task);
      void task.finally(() => pending.delete(key)).catch(() => {});
    }
    return { uri: await task, release };
  } catch (error) { release(); throw error; }
}
