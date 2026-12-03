import * as FileSystem from "expo-file-system/legacy";
import { chatMediaLocalImagePath } from "./chatMediaLocalPaths";

const MAX_FILES = 128;
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_AGE = 30 * 86400000;
type Entry = { uri: string; bytes: number; created: number; deleting?: boolean };

// This journal covers copied originals, not draft text or remote media. Its
// bounded index also records deletion intent so interrupted unlinks can finish.
export function createChatMediaDraftFiles(now = () => Date.now()) {
  const root = `${FileSystem.documentDirectory}chat-media-drafts/`;
  const index = `${root}files.json`;
  const protectedDirectories = new Map<string, number>();
  let entries: Entry[] = [];
  let loaded = false;
  let queue: Promise<unknown> = Promise.resolve();
  let timer: ReturnType<typeof setInterval> | undefined;
  let maintenance: Promise<void> | undefined;
  let consumers = 0;
  const owned = (uri: string) => uri.startsWith(root)
    && Boolean(chatMediaLocalImagePath(uri)?.startsWith("chat-media-drafts/"));
  const directory = (uri: string) => uri.slice(0, uri.lastIndexOf("/") + 1);
  const serial = <T,>(task: () => Promise<T>) => {
    const result = queue.then(task); queue = result.catch(() => {}); return result;
  };
  async function save() {
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
    await FileSystem.writeAsStringAsync(`${index}.pending`, JSON.stringify(entries.map((entry) => ({ ...entry, uri: chatMediaLocalImagePath(entry.uri) }))));
    await FileSystem.moveAsync({ from: `${index}.pending`, to: index });
  }
  async function load() {
    if (loaded) return;
    for (const file of [`${index}.pending`, index]) {
      const info = await FileSystem.getInfoAsync(file);
      if (!info.exists) continue;
      if (!("size" in info) || info.size > 256 * 1024) throw new Error("画像の保存管理を読み込めませんでした。");
      let value: unknown;
      try { value = JSON.parse(await FileSystem.readAsStringAsync(file)); }
      catch { throw new Error("画像の保存管理を読み込めませんでした。"); }
      if (!Array.isArray(value) || value.length > MAX_FILES) throw new Error("画像の保存管理を読み込めませんでした。");
      const restored = value.map((entry) => {
        const path = chatMediaLocalImagePath(entry?.uri);
        return { ...entry, uri: path ? `${FileSystem.documentDirectory}${path}` : "" } as Entry;
      });
      if (restored.some((entry) => !owned(entry.uri)
        || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || entry.bytes > 25 * 1024 * 1024
        || !Number.isFinite(entry.created) || entry.created < 0
        || (entry.deleting !== undefined && typeof entry.deleting !== "boolean"))
        || new Set(restored.map((entry) => entry.uri)).size !== restored.length) throw new Error("画像の保存管理を読み込めませんでした。");
      entries = restored;
      if (file !== index) await FileSystem.moveAsync({ from: file, to: index });
      if (value.some((entry) => entry.uri !== chatMediaLocalImagePath(entry.uri))) await save();
      break;
    }
    loaded = true;
  }
  async function erase(entry: Entry) {
    entry.deleting = true;
    await save();
    try { await FileSystem.deleteAsync(entry.uri, { idempotent: true }); }
    catch { console.warn("[chat-media-drafts] file cleanup failed"); return; }
    entries = entries.filter((candidate) => candidate !== entry);
    await save();
  }
  async function prune() {
    await load();
    for (const entry of [...entries]) {
      if (entry.deleting) { await erase(entry); continue; }
      const folder = directory(entry.uri);
      if (protectedDirectories.has(folder)) continue;
      const info = await FileSystem.getInfoAsync(entry.uri);
      if (!info.exists) { entries = entries.filter((candidate) => candidate !== entry); await save(); continue; }
      let manifest: { attachments?: { uri?: string; sourceUri?: string }[]; operationId?: string } | undefined;
      for (const file of [`${folder}draft.json.pending`, `${folder}draft.json`]) {
        const state = await FileSystem.getInfoAsync(file);
        if (!state.exists) continue;
        if (!("size" in state) || state.size > 2 * 1024 * 1024) break;
        try { manifest = JSON.parse(await FileSystem.readAsStringAsync(file)); } catch {}
        break;
      }
      if (!manifest || manifest.operationId || !Array.isArray(manifest.attachments)) continue;
      // The manifest can still use a previous container's URI while its journal
      // has already migrated. Compare validated owned paths before reclaiming.
      if (manifest.attachments.some((attachment) => !attachment || (attachment.uri !== undefined
        && !chatMediaLocalImagePath(attachment.uri)?.startsWith(folder.slice(FileSystem.documentDirectory!.length))))) continue;
      const path = chatMediaLocalImagePath(entry.uri);
      const referenced = manifest.attachments.some((attachment) => chatMediaLocalImagePath(attachment.uri) === path);
      if (referenced && entry.created > now() - MAX_AGE) continue;
      manifest.attachments = manifest.attachments.filter((attachment) => chatMediaLocalImagePath(attachment.uri) !== path)
        .map((attachment) => ({ ...attachment, uri: chatMediaLocalImagePath(attachment.uri),
          sourceUri: chatMediaLocalImagePath(attachment.sourceUri) ?? attachment.sourceUri }));
      await FileSystem.writeAsStringAsync(`${folder}draft.json.pending`, JSON.stringify(manifest));
      await FileSystem.moveAsync({ from: `${folder}draft.json.pending`, to: `${folder}draft.json` });
      await erase(entry);
    }
  }
  function scheduleCleanup() {
    if (maintenance) return;
    maintenance = serial(prune).catch(() => console.warn("[chat-media-drafts] cleanup failed"))
      .finally(() => { maintenance = undefined; });
  }
  return {
    protect(folder: string) {
      protectedDirectories.set(folder, (protectedDirectories.get(folder) || 0) + 1);
      let released = false;
      return { ready: queue, release: () => {
        if (released) return; released = true;
        const count = (protectedDirectories.get(folder) || 1) - 1;
        if (count) protectedDirectories.set(folder, count); else protectedDirectories.delete(folder);
      } };
    },
    maintain() {
      if (++consumers === 1) {
        scheduleCleanup();
        timer = setInterval(scheduleCleanup, 60_000);
      }
      let released = false;
      return () => {
        if (released) return; released = true;
        if (--consumers === 0) { clearInterval(timer); timer = undefined; }
      };
    },
    reserve(uri: string, bytes: number, created = now()) {
      return serial(async () => {
        if (!owned(uri) || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 25 * 1024 * 1024
          || !Number.isFinite(created) || created < 0) throw new Error("画像を端末に保存できませんでした。");
        await prune();
        const previous = entries.find((entry) => entry.uri === uri);
        if (previous && !previous.deleting) return;
        if (previous) throw new Error("画像の削除を完了できませんでした。もう一度貼り付けてください。");
        if (entries.length >= MAX_FILES || entries.reduce((total, entry) => total + entry.bytes, 0) + bytes > MAX_BYTES) {
          throw Object.assign(new Error("端末の添付画像の保存上限に達しました。不要な下書き画像を取り除いてください。"), { code: "local_media_full" });
        }
        const entry = { uri, bytes, created };
        entries.push(entry);
        try { await save(); }
        catch (error) { entries = entries.filter((candidate) => candidate !== entry); throw error; }
      });
    },
    assertFresh(uri: string, sourceUri?: string) {
      return serial(async () => {
        await load();
        const entry = entries.find((candidate) => candidate.uri === uri);
        let info = entry ? undefined : await FileSystem.getInfoAsync(uri);
        if (!entry && !info?.exists && sourceUri) info = await FileSystem.getInfoAsync(sourceUri);
        const created = entry?.created ?? (info?.exists && "modificationTime" in info ? info.modificationTime * 1000 : 0);
        if (!created || created <= now() - MAX_AGE) throw new Error("画像の保存期限が過ぎています。もう一度貼り付けてください。");
      });
    },
    discard(uri: string) {
      return serial(async () => {
        if (!owned(uri)) return;
        await load();
        const entry = entries.find((candidate) => candidate.uri === uri);
        if (entry) await erase(entry);
        else await FileSystem.deleteAsync(uri, { idempotent: true }); // Verified legacy copy, before this journal existed.
      });
    },
    prune: () => serial(prune),
  };
}

export const chatMediaDraftFiles = createChatMediaDraftFiles();
