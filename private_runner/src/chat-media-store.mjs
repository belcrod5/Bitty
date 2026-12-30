import path from "node:path";
import os from "node:os";
import { constants as fsConstants, promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { processChatImage } from "./chat-media-image.mjs";
import { createGeneratedImageRetention } from "./generated-image-retention.mjs";

export const CHAT_MEDIA_LIMITS = Object.freeze({
  maxBytes: 25 * 1024 * 1024, maxImages: 8, maxPixels: 40_000_000, maxDimension: 16384,
  supportedMimeTypes: ["image/png", "image/jpeg", "image/webp"],
});
const DAY = 24 * 60 * 60 * 1000;
const MAX_THUMBNAIL_BYTES = 256 * 1024 * 1024;
const MAX_MESSAGE_BYTES = CHAT_MEDIA_LIMITS.maxImages * CHAT_MEDIA_LIMITS.maxBytes;
export const CHAT_MEDIA_RETENTION = Object.freeze({ maxAgeMs: 30 * DAY, maxOriginalBytes: 10 * 1024 ** 3 });

export function defaultChatMediaDirectory() {
  const root = process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support")
    : process.platform === "win32" ? process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
      : process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(root, "Bitty", "Runner", "media");
}

export function mediaError(status, code, message = code) {
  return Object.assign(new Error(message), { status, code });
}

function text(value, name, max = 512) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw mediaError(400, "invalid_media_request", `${name} is invalid`);
  }
  return value.trim();
}
function ids(value) {
  if (!Array.isArray(value) || value.length > CHAT_MEDIA_LIMITS.maxImages
    || value.some((id) => typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id))) {
    throw mediaError(400, "invalid_media_ids");
  }
  if (new Set(value).size !== value.length) throw mediaError(400, "duplicate_media_ids");
  return value;
}
function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
function sourceIdentity(source) {
  const parts = ["nativeStoreId", "backendId", "sessionId", "itemId", "blockId"]
    .map((key) => text(source?.[key], key, 4096));
  const nativeFileId = source?.nativeFileId ? text(source.nativeFileId, "nativeFileId", 4096) : "";
  const nativeTurnId = source?.turnId ? text(source.turnId, "turnId", 4096) : "";
  return { key: JSON.stringify(parts), backendId: parts[1], sessionId: parts[2], itemId: parts[3], nativeFileId, nativeTurnId };
}

export function createChatMediaStore({
  directory = defaultChatMediaDirectory(), now = () => Date.now(), processImage = processChatImage,
  fault = async () => {}, retention = CHAT_MEDIA_RETENTION, generatedDirectory,
} = {}) {
  retention = { ...CHAT_MEDIA_RETENTION, ...retention };
  const maintenanceHeadroom = retention.maxOriginalBytes > MAX_MESSAGE_BYTES ? MAX_MESSAGE_BYTES : 0;
  let db;
  let storeId;
  let queue = Promise.resolve();
  let initialized;
  let generatedRetention;
  let activeIntakes = 0;
  const intakeIds = new Set();
  const readers = new Map();
  const thumbnails = new Map();
  const statements = new Map();
  let root = path.resolve(directory);
  const originalPath = (id) => path.join(root, "originals", id.slice(0, 2), id);
  const thumbnailPath = (id) => path.join(root, "thumbnails", id.slice(0, 2), `${id}.webp`);
  const stagingPath = (id) => path.join(root, "staging", id);
  const sql = (query) => {
    if (!statements.has(query)) statements.set(query, db.prepare(query));
    return statements.get(query);
  };
  const run = (query, ...params) => sql(query).run(...params);
  const get = (query, ...params) => sql(query).get(...params);
  const all = (query, ...params) => sql(query).all(...params);

  async function durableDirectory(target) {
    try {
      if (!(await fs.lstat(target)).isDirectory()) throw mediaError(503, "media_directory_invalid");
      return;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    const parent = path.dirname(target);
    await durableDirectory(parent);
    try { await fs.mkdir(target, { mode: 0o700 }); }
    catch (error) {
      if (error.code !== "EEXIST" || !(await fs.lstat(target)).isDirectory()) throw error;
    }
    await syncDirectory(parent);
    await fault("directory_committed", { directory: target, parent });
  }

  async function initialize() {
    if (!initialized) initialized = (async () => {
      await durableDirectory(root);
      root = await fs.realpath(root);
      for (const name of ["originals", "staging", "thumbnails"]) {
        await durableDirectory(path.join(root, name));
      }
      const indexPath = path.join(root, "index.sqlite");
      try { if ((await fs.lstat(indexPath)).isSymbolicLink()) throw mediaError(503, "media_index_invalid"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      db = new DatabaseSync(indexPath);
      db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS media(
          id TEXT PRIMARY KEY, owner TEXT NOT NULL, upload_id TEXT, state TEXT NOT NULL,
          mime TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, width INTEGER NOT NULL DEFAULT 0,
          height INTEGER NOT NULL DEFAULT 0, checksum TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1,
          created INTEGER NOT NULL, updated INTEGER NOT NULL, thumbnail_size INTEGER NOT NULL DEFAULT 0,
          thumbnail_access INTEGER NOT NULL DEFAULT 0, UNIQUE(owner,id), UNIQUE(owner,upload_id));
        CREATE INDEX IF NOT EXISTS media_gc ON media(state,created,id);
        CREATE INDEX IF NOT EXISTS media_created ON media(created,id);
        CREATE INDEX IF NOT EXISTS media_thumbnails ON media(thumbnail_access,id) WHERE thumbnail_size>0;
        CREATE TABLE IF NOT EXISTS refs(owner TEXT NOT NULL,kind TEXT NOT NULL,ref_id TEXT NOT NULL,
          media_id TEXT NOT NULL,expires INTEGER,PRIMARY KEY(owner,kind,ref_id,media_id),
          FOREIGN KEY(owner,media_id) REFERENCES media(owner,id));
        CREATE INDEX IF NOT EXISTS refs_media ON refs(media_id);
        CREATE INDEX IF NOT EXISTS refs_expiry ON refs(kind,expires);
        CREATE TABLE IF NOT EXISTS sources(owner TEXT NOT NULL,source_key TEXT NOT NULL,backend TEXT NOT NULL,
          session TEXT NOT NULL,item TEXT NOT NULL,media_id TEXT NOT NULL,error TEXT NOT NULL DEFAULT '',
          native_file_id TEXT NOT NULL DEFAULT '',native_turn_id TEXT NOT NULL DEFAULT '',
          PRIMARY KEY(owner,source_key),FOREIGN KEY(owner,media_id) REFERENCES media(owner,id));
        CREATE INDEX IF NOT EXISTS sources_item ON sources(owner,backend,session,item);
        CREATE INDEX IF NOT EXISTS sources_media ON sources(owner,media_id);
        CREATE TABLE IF NOT EXISTS intakes(id TEXT PRIMARY KEY,owner TEXT NOT NULL,media_id TEXT NOT NULL,
          mime TEXT NOT NULL,created INTEGER NOT NULL,phase TEXT NOT NULL DEFAULT 'receiving',
          FOREIGN KEY(owner,media_id) REFERENCES media(owner,id));
        CREATE INDEX IF NOT EXISTS intakes_created ON intakes(created,id);
        CREATE INDEX IF NOT EXISTS intakes_media ON intakes(media_id);
        CREATE TABLE IF NOT EXISTS drafts(owner TEXT NOT NULL,backend TEXT NOT NULL,scope TEXT NOT NULL,
          draft_id TEXT NOT NULL,revision INTEGER NOT NULL,text TEXT NOT NULL,media_ids TEXT NOT NULL,
          expires INTEGER NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(owner,backend,scope));
        CREATE INDEX IF NOT EXISTS drafts_expiry ON drafts(expires,owner,backend,scope);
        CREATE INDEX IF NOT EXISTS drafts_active_expiry ON drafts(expires) WHERE text<>'' OR media_ids<>'[]';
        CREATE TABLE IF NOT EXISTS operations(owner TEXT NOT NULL,id TEXT NOT NULL,backend TEXT NOT NULL,
          session TEXT NOT NULL DEFAULT '',item TEXT NOT NULL DEFAULT '',text TEXT NOT NULL,
          media_ids TEXT NOT NULL,request_hash TEXT NOT NULL,outcome TEXT NOT NULL DEFAULT 'unknown',
          created INTEGER NOT NULL,run_id TEXT NOT NULL DEFAULT '',native_turn_id TEXT NOT NULL DEFAULT '',
          accepted INTEGER NOT NULL DEFAULT 0,draft_scope TEXT NOT NULL DEFAULT '',draft_id TEXT NOT NULL DEFAULT '',
          draft_revision INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,id));
        CREATE INDEX IF NOT EXISTS operations_session ON operations(owner,backend,session,created);
        CREATE INDEX IF NOT EXISTS operations_item ON operations(owner,backend,session,item);
        CREATE TABLE IF NOT EXISTS input_paths(owner TEXT NOT NULL,operation_id TEXT NOT NULL,media_id TEXT NOT NULL,
          path TEXT NOT NULL UNIQUE,PRIMARY KEY(owner,operation_id,media_id),
          FOREIGN KEY(owner,operation_id) REFERENCES operations(owner,id),FOREIGN KEY(owner,media_id) REFERENCES media(owner,id));
        CREATE INDEX IF NOT EXISTS input_paths_media ON input_paths(media_id);
        CREATE TABLE IF NOT EXISTS session_media(owner TEXT NOT NULL,backend TEXT NOT NULL,session TEXT NOT NULL,
          revision INTEGER NOT NULL,PRIMARY KEY(owner,backend,session));`);
      run("INSERT OR IGNORE INTO metadata VALUES('storeId',?)", randomUUID());
      run("INSERT OR IGNORE INTO metadata VALUES('thumbnailBytes','0')");
      // Existing databases are migrated once, without walking image files.
      const mediaColumns = new Set(all("PRAGMA table_info(media)").map((column) => column.name));
      if (!mediaColumns.has("retired")) db.exec("ALTER TABLE media ADD COLUMN retired INTEGER NOT NULL DEFAULT 0");
      if (!mediaColumns.has("stored_size")) {
        db.exec("ALTER TABLE media ADD COLUMN stored_size INTEGER NOT NULL DEFAULT 0");
        run("UPDATE media SET stored_size=size WHERE state<>'staging'");
      }
      if (!all("PRAGMA table_info(input_paths)").some((column) => column.name === "deleted")) {
        db.exec("ALTER TABLE input_paths ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0");
      }
      db.exec(`CREATE INDEX IF NOT EXISTS media_retained ON media(created,id) WHERE retired=0;
        CREATE INDEX IF NOT EXISTS input_paths_pending ON input_paths(media_id,path) WHERE deleted=0;
        CREATE INDEX IF NOT EXISTS refs_protected ON refs(media_id,kind) WHERE kind NOT IN ('archive','item');
        CREATE INDEX IF NOT EXISTS operations_live ON operations(owner,id)
          WHERE outcome NOT IN ('completed','interrupted','failed','not_started');`);
      if (!get("SELECT 1 FROM metadata WHERE key='operationPinsMigrated'")) transaction(() => {
        // Old acceptance removed its operation ref too early. Rebuild only live
        // pins so retention never has to scan a media item's historical uses.
        run(`INSERT OR IGNORE INTO refs(owner,kind,ref_id,media_id,expires)
          SELECT operations.owner,'operation',operations.id,input_paths.media_id,NULL FROM operations JOIN input_paths
          ON operations.owner=input_paths.owner AND operations.id=input_paths.operation_id
          WHERE operations.outcome NOT IN ('completed','interrupted','failed','not_started')`);
        run("INSERT INTO metadata VALUES('operationPinsMigrated','1')");
      });
      // Only prepared inputs are provably unstarted. Older unknown rows may
      // already have reached the backend even when its acknowledgement was lost.
      transaction(() => {
        for (const row of all("SELECT owner,id,backend,session FROM operations WHERE outcome='prepared' AND accepted=0")) {
          markNotStarted(row.owner, row.id, row.backend, row.session);
        }
      });
      if (!get("SELECT 1 FROM metadata WHERE key='originalBytes'")) {
        run("INSERT INTO metadata SELECT 'originalBytes',CAST(COALESCE(SUM(stored_size),0) AS TEXT) FROM media");
      }
      if (!get("SELECT 1 FROM metadata WHERE key='reservedBytes'")) {
        run("INSERT INTO metadata SELECT 'reservedBytes',CAST(COUNT(*)*? AS TEXT) FROM intakes", CHAT_MEDIA_LIMITS.maxBytes);
      }
      if (!get("SELECT 1 FROM metadata WHERE key='retiringBytes'")) {
        run("INSERT INTO metadata SELECT 'retiringBytes',CAST(COALESCE(SUM(stored_size),0) AS TEXT) FROM media WHERE state IN ('retiring','deleting')");
      }
      run("INSERT OR IGNORE INTO metadata VALUES('retentionRevision','0')");
      if (generatedDirectory) generatedRetention = createGeneratedImageRetention({
        directory: generatedDirectory, db, now, fault,
        isMediaProtected: (mediaId) => {
          const row = get("SELECT * FROM media WHERE id=?", mediaId);
          return Boolean(row && isProtected(row));
        },
      });
      storeId = get("SELECT value FROM metadata WHERE key='storeId'").value;
      await fs.chmod(indexPath, 0o600);
      await syncDirectory(root);
    })();
    return initialized;
  }
  function serialized(operation) {
    const result = queue.then(async () => { await initialize(); return operation(); });
    queue = result.catch(() => {});
    return result;
  }
  function transaction(operation) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function owned(owner, id) {
    const row = get("SELECT * FROM media WHERE owner=? AND id=?", text(owner, "owner"), text(id, "mediaId"));
    if (!row || row.state === "deleting") throw mediaError(404, "media_not_found");
    return row;
  }
  function descriptor(row) {
    return { type: "image", mediaId: row.id, mimeType: row.mime, byteSize: row.size,
      width: row.width, height: row.height,
      status: row.state === "ready" ? "ready" : row.state === "staging" ? "importing" : "unavailable",
      revision: row.revision };
  }
  function ref(owner, kind, refId, mediaId, expires = null) {
    run("INSERT OR IGNORE INTO refs VALUES(?,?,?,?,?)", owner, kind, refId, mediaId, expires);
  }
  function bump(owner, backend, session) {
    if (!session) return;
    run(`INSERT INTO session_media VALUES(?,?,?,1) ON CONFLICT(owner,backend,session)
      DO UPDATE SET revision=revision+1`, owner, backend, session);
  }
  function bumpMedia(row) {
    for (const source of all("SELECT DISTINCT backend,session FROM sources WHERE owner=? AND media_id=?", row.owner, row.id)) {
      bump(row.owner, source.backend, source.session);
    }
    for (const operation of all(`SELECT DISTINCT operations.backend,operations.session FROM refs JOIN operations
      ON operations.owner=refs.owner AND operations.id=refs.ref_id WHERE refs.owner=? AND refs.kind IN ('operation','archive')
      AND refs.media_id=? AND operations.session<>''`, row.owner, row.id)) bump(row.owner, operation.backend, operation.session);
  }
  function registerSource(owner, identity, state = "staging", reason = "") {
    const previous = get("SELECT media.*,sources.native_file_id,sources.native_turn_id,sources.error FROM sources JOIN media ON media.id=sources.media_id WHERE sources.owner=? AND sources.source_key=?", owner, identity.key);
    if (previous) {
      if (!previous.native_file_id && identity.nativeFileId) {
        run("UPDATE sources SET native_file_id=? WHERE owner=? AND source_key=?", identity.nativeFileId, owner, identity.key);
      }
      if (!previous.native_turn_id && identity.nativeTurnId) {
        run("UPDATE sources SET native_turn_id=? WHERE owner=? AND source_key=?", identity.nativeTurnId, owner, identity.key);
      }
      return { ...previous, existing: true };
    }
    const id = randomUUID();
    run("INSERT INTO media(id,owner,state,created,updated) VALUES(?,?,?,?,?)", id, owner, state, now(), now());
    run("INSERT INTO sources(owner,source_key,backend,session,item,media_id,error,native_file_id,native_turn_id) VALUES(?,?,?,?,?,?,?,?,?)",
      owner, identity.key, identity.backendId, identity.sessionId, identity.itemId, id, reason, identity.nativeFileId, identity.nativeTurnId);
    ref(owner, "archive", identity.key, id);
    bump(owner, identity.backendId, identity.sessionId);
    return owned(owner, id);
  }
  async function syncDirectory(target) {
    const handle = await fs.open(target, "r");
    try { await handle.sync(); } finally { await handle.close(); }
  }

  async function syncIfExists(directory) {
    try { await syncDirectory(directory); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }

  async function finalizeIntake(intake) {
    await serialized(() => { if (owned(intake.owner, intake.media_id).retired) throw mediaError(410, "media_expired"); });
    if (intake.phase === "published") return serialized(async () => {
      const row = owned(intake.owner, intake.media_id);
      if (row.state !== "ready") throw mediaError(409, "media_recovery_conflict");
      await cleanupIntakeFiles(intake);
      return descriptor(row);
    });
    const input = stagingPath(intake.id);
    const preview = `${input}.webp`;
    const info = await processImage(input, preview, CHAT_MEDIA_LIMITS);
    const handle = await fs.open(input, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    let checksum;
    let size;
    try {
      size = (await handle.stat()).size;
      if (size <= 0 || size > CHAT_MEDIA_LIMITS.maxBytes) throw mediaError(413, "media_too_large");
      const hash = createHash("sha256");
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
      checksum = hash.digest("hex");
    } finally { await handle.close(); }
    return serialized(async () => {
      const previous = owned(intake.owner, intake.media_id);
      if (previous.retired) throw mediaError(410, "media_expired");
      if (previous.checksum && previous.checksum !== checksum) {
        run("UPDATE sources SET error='source_conflict' WHERE owner=? AND media_id=?", intake.owner, previous.id);
        throw mediaError(409, "media_source_conflict");
      }
      if (previous.state === "ready") {
        await cleanupIntakeFiles(intake);
        return descriptor(previous);
      }
      if (intake.mime && info.mimeType !== intake.mime) throw mediaError(415, "media_type_mismatch");
      const target = originalPath(previous.id);
      await durableDirectory(path.dirname(target));
      try { await fs.link(input, target); }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        const existing = await fs.open(target, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
        try {
          const hash = createHash("sha256");
          for await (const chunk of existing.createReadStream({ autoClose: false })) hash.update(chunk);
          if (hash.digest("hex") !== checksum) throw mediaError(409, "media_recovery_conflict");
        } finally { await existing.close(); }
      }
      await syncDirectory(path.dirname(target));
      await fault("original_committed", { mediaId: previous.id });
      let previewSize = 0;
      try {
        const thumb = thumbnailPath(previous.id);
        await fs.mkdir(path.dirname(thumb), { recursive: true, mode: 0o700 });
        await fs.rename(preview, thumb); previewSize = (await fs.stat(thumb)).size;
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      transaction(() => {
        run(`UPDATE media SET state='ready',mime=?,size=?,width=?,height=?,checksum=?,stored_size=?,revision=revision+1,
          updated=?,thumbnail_size=?,thumbnail_access=? WHERE id=?`,
        info.mimeType, size, info.width, info.height, checksum, size, now(), previewSize, now(), previous.id);
        run("UPDATE metadata SET value=CAST(value AS INTEGER)+? WHERE key='originalBytes'", size - previous.stored_size);
        run("UPDATE metadata SET value=CAST(value AS INTEGER)+? WHERE key='thumbnailBytes'", previewSize - previous.thumbnail_size);
        const sources = all("SELECT * FROM sources WHERE owner=? AND media_id=?", intake.owner, previous.id);
        for (const source of sources) {
          ref(intake.owner, "item", JSON.stringify([source.backend, source.session, source.item]), previous.id);
          ref(intake.owner, "archive", source.source_key, previous.id);
          ref(intake.owner, "generation", source.source_key, previous.id, now() + DAY);
        }
        if (previous.upload_id) ref(intake.owner, "upload", previous.upload_id, previous.id, now() + DAY);
        run("UPDATE sources SET error='' WHERE owner=? AND media_id=?", intake.owner, previous.id);
        bumpMedia(previous);
        run("UPDATE intakes SET phase='published' WHERE id=?", intake.id);
      });
      await fault("ready_committed", { mediaId: previous.id, intakeId: intake.id });
      await cleanupIntakeFiles(intake);
      return descriptor(owned(intake.owner, previous.id));
    });
  }

  async function ingest({ owner, uploadId, source, data, localPath, allowedRoots = [], mimeType = "" }) {
    owner = text(owner, "owner");
    if (activeIntakes >= 3) throw mediaError(429, "media_intake_busy");
    activeIntakes += 1;
    let intake;
    let releaseGenerated;
    try {
      const sourceId = source ? sourceIdentity(source) : null;
      const upload = uploadId ? text(uploadId, "uploadId", 200) : null;
      intake = await serialized(async () => {
        let row = transaction(() => sourceId ? registerSource(owner, sourceId)
          : get("SELECT * FROM media WHERE owner=? AND upload_id=?", owner, upload));
        if (row?.state === "deleting") throw mediaError(409, "media_deleted");
        if (row?.retired) throw mediaError(410, "media_expired", "保存期間を過ぎた画像です。もう一度貼り付けてください。");
        let blocked = originalUsage() + CHAT_MEDIA_LIMITS.maxBytes > retention.maxOriginalBytes;
        for (let batch = 0; blocked && batch < 2; batch++) {
          const result = await collectGarbageLocked({ limit: 64, requiredBytes: CHAT_MEDIA_LIMITS.maxBytes, keepMediaId: row?.id });
          blocked = result.blocked;
        }
        if (blocked) {
          throw mediaError(507, "media_storage_full", "画像の保存容量が上限に達しています。進行中の送信を完了してから、しばらく待って再試行してください。");
        }
        const registered = transaction(() => {
        if (!row) {
          const id = randomUUID();
          run("INSERT INTO media(id,owner,upload_id,state,created,updated) VALUES(?,?,?,'staging',?,?)", id, owner, upload, now(), now());
          row = owned(owner, id);
        }
        const id = randomUUID();
        run("INSERT INTO intakes(id,owner,media_id,mime,created) VALUES(?,?,?,?,?)", id, owner, row.id, mimeType, now());
        run("UPDATE metadata SET value=CAST(value AS INTEGER)+? WHERE key='reservedBytes'", CHAT_MEDIA_LIMITS.maxBytes);
        releaseGenerated = localPath ? generatedRetention?.pin(localPath) : undefined;
        return { id, owner, media_id: row.id, mime: mimeType };
        });
        intakeIds.add(registered.id);
        return registered;
      });
      const output = await fs.open(stagingPath(intake.id), "wx", 0o600);
      let input;
      try {
        if (localPath) {
          const supplied = path.resolve(localPath);
          if ((await fs.lstat(supplied)).isSymbolicLink()) throw mediaError(400, "media_path_not_allowed");
          const resolved = await fs.realpath(supplied);
          const roots = [];
          for (const entry of allowedRoots) {
            try { roots.push(await fs.realpath(path.resolve(entry))); }
            catch (error) { if (error.code !== "ENOENT") throw error; }
          }
          if (!roots.some((entry) => inside(entry, resolved))) throw mediaError(403, "media_path_not_allowed");
          input = await fs.open(resolved, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
          const stat = await input.stat();
          if (!stat.isFile() || stat.size > CHAT_MEDIA_LIMITS.maxBytes) throw mediaError(413, "media_too_large");
          data = input.createReadStream({ autoClose: false });
        }
        const chunks = Buffer.isBuffer(data) || data instanceof Uint8Array ? [data] : data;
        if (!chunks?.[Symbol.asyncIterator] && !chunks?.[Symbol.iterator]) throw mediaError(400, "media_data_required");
        let size = 0;
        for await (const chunk of chunks) {
          const bytes = Buffer.from(chunk);
          size += bytes.length;
          if (size > CHAT_MEDIA_LIMITS.maxBytes) throw mediaError(413, "media_too_large");
          let offset = 0;
          while (offset < bytes.length) {
            const written = await output.write(bytes, offset, bytes.length - offset);
            if (!written.bytesWritten) throw mediaError(507, "media_write_failed");
            offset += written.bytesWritten;
          }
        }
        if (!size) throw mediaError(400, "media_empty");
        await output.sync();
      } finally { await output.close(); if (input) await input.close(); }
      await syncDirectory(path.join(root, "staging"));
      await fault("before_receipt_committed", { mediaId: intake.media_id });
      await serialized(() => run("UPDATE intakes SET phase='complete' WHERE id=?", intake.id));
      await fault("receipt_committed", { mediaId: intake.media_id });
      const image = await finalizeIntake(intake);
      if (source && localPath && generatedRetention) {
        try {
          await serialized(() => generatedRetention.trackFile({
            owner, mediaId: image.mediaId, filePath: localPath, checksum: owned(owner, image.mediaId).checksum,
          }));
        } catch { console.warn("[chat-media] Native generated image retention tracking failed"); }
      }
      return image;
    } catch (error) {
      if (intake && !error.simulateCrash) await serialized(() => cleanupFailedIntake(intake));
      throw error;
    } finally { releaseGenerated?.(); activeIntakes -= 1; if (intake) intakeIds.delete(intake.id); }
  }

  function identity(owner) {
    return serialized(() => ({ storeId, subjectId: text(owner, "owner"), ...CHAT_MEDIA_LIMITS }));
  }
  function getDescriptor(owner, mediaId) { return serialized(() => descriptor(owned(owner, mediaId))); }
  function getUpload(owner, uploadId) {
    return serialized(() => {
      const row = get("SELECT * FROM media WHERE owner=? AND upload_id=?", text(owner, "owner"), text(uploadId, "uploadId", 200));
      if (!row) throw mediaError(404, "media_not_found");
      return descriptor(row);
    });
  }
  function markUnavailable({ owner, source, reason = "source_unavailable" }) {
    const identity = sourceIdentity(source);
    return serialized(() => transaction(() => {
      const row = registerSource(text(owner, "owner"), identity, "unavailable", String(reason).slice(0, 200));
      if (row.state === "staging") {
        run("UPDATE media SET state='unavailable',revision=revision+1,updated=? WHERE id=?", now(), row.id);
        run("UPDATE sources SET error=? WHERE owner=? AND source_key=?", String(reason).slice(0, 200), owner, identity.key);
        bumpMedia(row);
      }
      return descriptor(owned(owner, row.id));
    }));
  }
  function beginImport({ owner, source, fromHistory = false }) {
    return serialized(() => transaction(() => {
      const row = registerSource(text(owner, "owner"), sourceIdentity(source));
      if (fromHistory && row.existing) {
        // Claim old placeholders and deferred imports atomically. Don't retry
        // failed decodes, reopen expired files, or duplicate an active import.
        if (row.retired || row.state !== "unavailable"
          || !["history_source_unavailable", "image_import_busy"].includes(row.error)) return null;
        run("UPDATE media SET state='staging',revision=revision+1,updated=? WHERE id=?", now(), row.id);
        run("UPDATE sources SET error='' WHERE owner=? AND media_id=?", owner, row.id);
        bumpMedia(row);
        return descriptor(owned(owner, row.id));
      }
      return { ...descriptor(row), ...(row.retired ? { expired: true } : {}) };
    }));
  }

  function draftRow(owner, backendId, scopeId) {
    return get("SELECT * FROM drafts WHERE owner=? AND backend=? AND scope=?", owner, backendId, scopeId);
  }
  function draftResult(row) {
    return row ? { draftId: row.draft_id, backendId: row.backend, scopeId: row.scope,
      revision: row.revision, text: row.text, mediaIds: JSON.parse(row.media_ids), expiresAt: row.expires,
      images: JSON.parse(row.media_ids).map((id) => descriptor(owned(row.owner, id))) } : null;
  }
  function getDraft({ owner, backendId, scopeId }) {
    return serialized(() => ({ storeId, subjectId: text(owner, "owner"),
      draft: draftResult(draftRow(owner, text(backendId, "backendId", 64), text(scopeId, "scopeId", 1024))) }));
  }
  async function putDraft({ owner, backendId, scopeId, draftId, expectedRevision, text: value, mediaIds }) {
    owner = text(owner, "owner"); backendId = text(backendId, "backendId", 64);
    scopeId = text(scopeId, "scopeId", 1024); draftId = text(draftId, "draftId", 200);
    mediaIds = ids(mediaIds);
    if (typeof value !== "string" || value.length > 100_000 || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw mediaError(400, "invalid_media_draft");
    }
    return serialized(() => transaction(() => {
      const previous = draftRow(owner, backendId, scopeId);
      if ((previous?.revision || 0) !== expectedRevision || (previous && previous.draft_id !== draftId)) throw mediaError(409, "media_draft_conflict");
      for (const id of mediaIds) if (owned(owner, id).state !== "ready") throw mediaError(409, "media_not_ready");
      const revision = expectedRevision + 1;
      const refId = JSON.stringify([backendId, scopeId]);
      run("DELETE FROM refs WHERE owner=? AND kind='draft' AND ref_id=?", owner, refId);
      for (const id of mediaIds) {
        ref(owner, "draft", refId, id);
        run("DELETE FROM refs WHERE owner=? AND kind='upload' AND media_id=?", owner, id);
      }
      run(`INSERT INTO drafts VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,backend,scope) DO UPDATE SET
        draft_id=excluded.draft_id,revision=excluded.revision,text=excluded.text,media_ids=excluded.media_ids,
        expires=excluded.expires,updated=excluded.updated`, owner, backendId, scopeId, draftId, revision,
      value, JSON.stringify(mediaIds), now() + 7 * DAY, now());
      return { storeId, subjectId: owner, draft: draftResult(draftRow(owner, backendId, scopeId)) };
    }));
  }

  function markNotStarted(owner, operationId, backendId, sessionId) {
    run("UPDATE operations SET outcome='not_started' WHERE owner=? AND id=?", owner, operationId);
    run("DELETE FROM refs WHERE owner=? AND kind='operation' AND ref_id=?", owner, operationId);
    bump(owner, backendId, sessionId);
  }
  async function pinInput({ owner, operationId, backendId, sessionId = "", text: value = "", mediaIds, draft }) {
    owner = text(owner, "owner"); operationId = text(operationId, "operationId", 256);
    backendId = text(backendId, "backendId", 64); mediaIds = ids(mediaIds);
    return serialized(async () => {
      const result = transaction(() => {
        const hash = createHash("sha256").update(JSON.stringify([backendId, sessionId, value, mediaIds, draft || null])).digest("hex");
        const previous = get("SELECT * FROM operations WHERE owner=? AND id=?", owner, operationId);
        if (previous && previous.request_hash !== hash) throw mediaError(409, "media_operation_conflict");
        if (previous?.outcome === "not_started") throw mediaError(409, "media_operation_not_started");
        if (draft && !previous) {
          const row = draftRow(owner, backendId, text(draft.scopeId || sessionId, "scopeId", 1024));
          if (!row || row.draft_id !== draft.draftId || row.revision !== draft.revision
            || row.text !== value || row.media_ids !== JSON.stringify(mediaIds)) throw mediaError(409, "media_draft_conflict");
        }
        const images = mediaIds.map((id) => {
          const row = owned(owner, id);
          if (row.state !== "ready") throw mediaError(409, "media_not_ready");
          if (!previous) ref(owner, "operation", operationId, id);
          return descriptor(row);
        });
        run(`INSERT OR IGNORE INTO operations(owner,id,backend,session,text,media_ids,request_hash,created,draft_scope,draft_id,draft_revision,outcome)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,'prepared')`, owner, operationId, backendId, sessionId, value, JSON.stringify(mediaIds), hash, now(),
        draft?.scopeId || sessionId, draft?.draftId || "", draft?.revision || 0);
        return { images, existing: Boolean(previous) };
      });
      try {
        const operationKey = createHash("sha256").update(JSON.stringify([owner, operationId])).digest("hex");
        const inputDirectory = path.join(root, "inputs", operationKey.slice(0, 2), operationKey);
        await durableDirectory(inputDirectory);
        const paths = {};
        for (const image of result.images) {
          const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[image.mimeType];
          const alias = path.join(inputDirectory, `${image.mediaId}.${extension}`);
          try { await fs.link(originalPath(image.mediaId), alias); }
          catch (error) {
            if (error.code !== "EEXIST") throw error;
            const stat = await fs.lstat(alias);
            const original = await fs.stat(originalPath(image.mediaId));
            if (!stat.isFile()) throw mediaError(409, "media_input_path_conflict");
            if (stat.dev !== original.dev || stat.ino !== original.ino) {
              const expected = owned(owner, image.mediaId);
              const handle = await fs.open(alias, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
              try {
                const aliasStat = await handle.stat();
                if (!aliasStat.isFile() || aliasStat.size !== expected.size || aliasStat.size > CHAT_MEDIA_LIMITS.maxBytes
                  || !expected.checksum) throw mediaError(409, "media_input_path_conflict");
                const hash = createHash("sha256");
                let read = 0;
                for await (const chunk of handle.createReadStream({ autoClose: false, end: expected.size })) {
                  read += chunk.length;
                  if (read > expected.size) throw mediaError(409, "media_input_path_conflict");
                  hash.update(chunk);
                }
                if (read !== expected.size || hash.digest("hex") !== expected.checksum) throw mediaError(409, "media_input_path_conflict");
              } finally { await handle.close(); }
            }
          }
          run("INSERT OR IGNORE INTO input_paths(owner,operation_id,media_id,path) VALUES(?,?,?,?)", owner, operationId, image.mediaId, alias);
          paths[image.mediaId] = alias;
        }
        await syncDirectory(inputDirectory);
        return { ...result, paths };
      } catch (error) {
        // These aliases are prepared before the caller can invoke native Codex.
        // Never weaken a pre-existing operation whose native state may be unknown.
        if (!result.existing) transaction(() => markNotStarted(owner, operationId, backendId, sessionId));
        throw error;
      }
    });
  }
  function beginInput({ owner, operationId, runId }) {
    return serialized(() => {
      const result = run(`UPDATE operations SET outcome='unknown',run_id=?
        WHERE owner=? AND id=? AND outcome='prepared' AND accepted=0`, runId, owner, operationId);
      if (!result.changes) throw mediaError(409, "media_operation_conflict");
    });
  }
  function bindInput({ owner, operationId, sessionId, itemId = "", runId = "", nativeTurnId = "", accepted = false }) {
    return serialized(() => transaction(() => {
      const row = get("SELECT * FROM operations WHERE owner=? AND id=?", owner, operationId);
      if (!row) throw mediaError(404, "media_operation_not_found");
      if ((row.session && row.session !== sessionId) || (row.item && itemId && row.item !== itemId)) throw mediaError(409, "media_operation_conflict");
      run("UPDATE operations SET session=?,item=?,run_id=?,native_turn_id=?,accepted=MAX(accepted,?) WHERE owner=? AND id=?",
        text(sessionId, "sessionId", 1024), itemId || row.item, runId || row.run_id, nativeTurnId || row.native_turn_id, accepted ? 1 : 0, owner, operationId);
      if (accepted || row.accepted) {
        for (const id of JSON.parse(row.media_ids)) ref(owner, "archive", operationId, id);
      }
      if (accepted && row.draft_id) {
        const current = draftRow(owner, row.backend, row.draft_scope);
        if (current?.draft_id === row.draft_id && current.revision === row.draft_revision) {
          run("DELETE FROM refs WHERE owner=? AND kind='draft' AND ref_id=?", owner, JSON.stringify([row.backend, row.draft_scope]));
          run("UPDATE drafts SET text='',media_ids='[]',revision=revision+1,updated=? WHERE owner=? AND backend=? AND scope=?",
            now(), owner, row.backend, row.draft_scope);
        }
      }
      bump(owner, row.backend, sessionId);
    }));
  }
  function operationResult(row) {
    const status = !row ? "missing" : row.outcome === "not_started" ? "not_started"
      : ["completed", "interrupted", "failed"].includes(row.outcome) ? row.outcome
        : row.accepted ? "accepted" : "unknown";
    return { status, nativeAccepted: Boolean(row?.accepted), ...(row ? { operationId: row.id, runId: row.run_id,
      ...(row.session ? { sessionRef: { backendId: row.backend, nativeSessionId: row.session } } : {}) } : {}) };
  }
  function getOperation({ owner, operationId }) {
    return serialized(() => ({ storeId, subjectId: text(owner, "owner"),
      ...operationResult(get("SELECT * FROM operations WHERE owner=? AND id=?", owner, text(operationId, "operationId", 256))) }));
  }
  function finishInput({ owner, operationId, outcome }) {
    return serialized(() => transaction(() => {
      const row = get("SELECT * FROM operations WHERE owner=? AND id=?", owner, operationId);
      if (!row) return;
      if (outcome === "not_started" && row.accepted) throw mediaError(409, "media_operation_conflict");
      if (["completed", "interrupted", "failed", "not_started"].includes(row.outcome)) return;
      if (outcome === "not_started") return markNotStarted(owner, operationId, row.backend, row.session);
      run("UPDATE operations SET outcome=? WHERE owner=? AND id=?", text(outcome, "outcome", 64), owner, operationId);
      if (["completed", "interrupted", "failed"].includes(outcome)) {
        for (const id of JSON.parse(row.media_ids)) {
          ref(owner, "archive", operationId, id);
          run("DELETE FROM refs WHERE owner=? AND kind='upload' AND media_id=?", owner, id);
        }
        run("DELETE FROM refs WHERE owner=? AND kind='operation' AND ref_id=?", owner, operationId);
      }
    }));
  }
  function snapshot(request) {
    if (!Array.isArray(request.itemIds) || request.itemIds.length > 128) throw mediaError(400, "invalid_media_page");
    return snapshotHistory(request);
  }
  // A server-selected history page can include boundary repairs in addition to
  // new rows. Read all of its IDs in one transaction at a single revision.
  function snapshotHistory({ owner, backendId, sessionId, itemIds }) {
    owner = text(owner, "owner"); backendId = text(backendId, "backendId", 64); sessionId = text(sessionId, "sessionId", 1024);
    itemIds = itemIds.map((id) => text(id, "itemId", 2048));
    return serialized(() => transaction(() => {
      const revision = (get("SELECT revision FROM session_media WHERE owner=? AND backend=? AND session=?", owner, backendId, sessionId)?.revision || 0)
        + Number(get("SELECT value FROM metadata WHERE key='retentionRevision'").value);
      const items = itemIds.map((itemId) => {
        const rows = all(`SELECT media.* FROM sources JOIN media ON media.id=sources.media_id
          WHERE sources.owner=? AND sources.backend=? AND sources.session=? AND sources.item=? ORDER BY sources.source_key`, owner, backendId, sessionId, itemId);
        const operations = itemId.startsWith("media-operation:")
          ? all("SELECT media_ids FROM operations WHERE owner=? AND id=? AND backend=? AND session=? AND outcome<>'not_started'",
            owner, itemId.slice(16), backendId, sessionId)
          : all("SELECT media_ids FROM operations WHERE owner=? AND backend=? AND session=? AND item=? AND outcome<>'not_started'",
            owner, backendId, sessionId, itemId);
        for (const operation of operations) {
          for (const id of JSON.parse(operation.media_ids)) rows.push(owned(owner, id));
        }
        return { itemId, snapshotRevision: revision, images: [...new Map(rows.map((row) => [row.id, descriptor(row)])).values()] };
      });
      return { storeId, subjectId: owner, mediaRevision: revision, items };
    }));
  }
  function getInputHistory({ owner, backendId, sessionId }) {
    return serialized(() => {
      const rows = all("SELECT * FROM operations WHERE owner=? AND backend=? AND session=? AND outcome<>'not_started' ORDER BY created DESC LIMIT 128", owner, backendId, sessionId);
      return inputHistoryResult(owner, rows.reverse());
    });
  }
  function inputHistoryResult(owner, rows) {
    return { storeId, subjectId: owner, inputs: rows.map((row) => ({ operationId: row.id,
      itemId: row.item || `media-operation:${row.id}`, text: row.text,
      images: JSON.parse(row.media_ids).map((id) => descriptor(owned(owner, id))),
      paths: Object.fromEntries(all("SELECT media_id,path FROM input_paths WHERE owner=? AND operation_id=?", owner, row.id).map((entry) => [entry.media_id, entry.path])),
      at: new Date(row.created).toISOString() })) };
  }
  function findInputHistoryByPaths({ owner, backendId, sessionId, paths }) {
    if (!Array.isArray(paths) || paths.length > 128) throw mediaError(400, "invalid_media_page");
    return serialized(() => {
      const found = new Map();
      for (const localPath of paths) {
        const row = get(`SELECT operations.* FROM input_paths JOIN operations ON operations.owner=input_paths.owner
          AND operations.id=input_paths.operation_id WHERE input_paths.path=? AND input_paths.owner=?
          AND operations.backend=? AND operations.session=? AND operations.outcome<>'not_started'`, localPath, owner, backendId, sessionId);
        if (row) found.set(row.id, row);
      }
      return inputHistoryResult(owner, [...found.values()]);
    });
  }

  async function ensureThumbnail(owner, id) {
    if (!thumbnails.has(id)) thumbnails.set(id, (async () => {
      if (thumbnails.size >= 3) throw mediaError(429, "media_thumbnail_busy");
      const row = await serialized(() => owned(owner, id));
      const target = thumbnailPath(id);
      try { await fs.access(target); return; } catch (error) { if (error.code !== "ENOENT") throw error; }
      const temporary = stagingPath(randomUUID());
      try {
        await processImage(originalPath(id), temporary, CHAT_MEDIA_LIMITS);
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await fs.rename(temporary, target);
        const size = (await fs.stat(target)).size;
        await serialized(() => transaction(() => {
          run("UPDATE media SET thumbnail_size=?,thumbnail_access=? WHERE id=?", size, now(), id);
          run("UPDATE metadata SET value=CAST(value AS INTEGER)+? WHERE key='thumbnailBytes'", size - row.thumbnail_size);
        }));
      } finally { await fs.rm(temporary, { force: true }); }
    })().finally(() => thumbnails.delete(id)));
    return thumbnails.get(id);
  }
  async function openReadable({ owner, mediaId, variant = "thumbnail" }) {
    if (variant !== "thumbnail" && variant !== "original") throw mediaError(400, "invalid_media_variant");
    let handle;
    let row;
    await serialized(async () => {
      row = owned(owner, mediaId);
      if (row.state !== "ready") throw mediaError(409, "media_not_ready");
      readers.set(mediaId, (readers.get(mediaId) || 0) + 1);
    });
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const count = (readers.get(mediaId) || 1) - 1;
      if (count) readers.set(mediaId, count); else readers.delete(mediaId);
    };
    try {
      if (variant === "thumbnail") await ensureThumbnail(owner, mediaId);
      const filePath = variant === "thumbnail" ? thumbnailPath(mediaId) : originalPath(mediaId);
      handle = await fs.open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      const stat = await handle.stat();
      if (!stat.isFile()) throw mediaError(404, "media_not_found");
      await serialized(() => { if (variant === "thumbnail") run("UPDATE media SET thumbnail_access=? WHERE id=?", now(), mediaId); });
      const stream = handle.createReadStream();
      stream.once("close", release);
      return { stream, size: stat.size, mimeType: variant === "thumbnail" ? "image/webp" : row.mime,
        revision: row.revision, release };
    } catch (error) {
      if (handle) await handle.close(); release();
      if (error.code === "ENOENT") await serialized(() => transaction(() => {
        run("UPDATE media SET state='unavailable',revision=revision+1,updated=? WHERE id=?", now(), mediaId);
        bumpMedia(row);
      }));
      throw error.code === "ENOENT" ? mediaError(404, "media_not_found") : error;
    }
  }
  async function recover({ limit = 8 } = {}) {
    const pending = await serialized(() => all("SELECT * FROM intakes ORDER BY created,id LIMIT ?", Math.min(128, Math.max(1, limit))));
    let recovered = 0;
    let failed = 0;
    for (const intake of pending) {
      if (intakeIds.has(intake.id)) continue;
      intakeIds.add(intake.id);
      try {
        if (intake.phase !== "complete" && intake.phase !== "published") throw mediaError(409, "incomplete_media_receipt");
        await finalizeIntake(intake); recovered += 1;
      } catch {
        failed += 1;
        await serialized(() => cleanupFailedIntake(intake));
      } finally { intakeIds.delete(intake.id); }
    }
    return { recovered, ...(failed ? { failed } : {}) };
  }
  async function cleanupIntakeFiles(intake) {
    // A receipt is also the cleanup intent. Keep its reservation until all
    // staging links are durably gone, including a crash after ready commit.
    await fault("intake_cleanup", { mediaId: intake.media_id, intakeId: intake.id });
    await fs.rm(stagingPath(intake.id), { force: true });
    await fs.rm(`${stagingPath(intake.id)}.webp`, { force: true });
    await syncDirectory(path.join(root, "staging"));
    transaction(() => removeIntake(intake.id));
  }
  async function cleanupFailedIntake(intake) {
    const row = owned(intake.owner, intake.media_id);
    transaction(() => {
      if (row.state === "staging") {
        run("UPDATE media SET state='unavailable',revision=revision+1,updated=? WHERE id=?", now(), row.id);
        bumpMedia(row);
      }
      run("UPDATE intakes SET phase='cleanup' WHERE id=? AND phase<>'published'", intake.id);
    });
    // An uncommitted canonical hardlink has no independently accounted bytes.
    // Remove it before releasing the receipt that still accounts for its inode.
    if (!row.checksum && !row.stored_size) {
      await fs.rm(originalPath(row.id), { force: true });
      await fs.rm(thumbnailPath(row.id), { force: true });
      await syncIfExists(path.dirname(originalPath(row.id)));
      await syncIfExists(path.dirname(thumbnailPath(row.id)));
    }
    await cleanupIntakeFiles(intake);
  }
  function removeIntake(id) {
    if (run("DELETE FROM intakes WHERE id=?", id).changes) {
      run("UPDATE metadata SET value=MAX(0,CAST(value AS INTEGER)-?) WHERE key='reservedBytes'", CHAT_MEDIA_LIMITS.maxBytes);
    }
  }
  function originalUsage() {
    return Number(get("SELECT value FROM metadata WHERE key='originalBytes'").value)
      + Number(get("SELECT value FROM metadata WHERE key='reservedBytes'").value);
  }
  function isProtected(row) {
    if (readers.has(row.id) || thumbnails.has(row.id)) return true;
    if (get("SELECT 1 FROM intakes WHERE media_id=? LIMIT 1", row.id)) return true;
    if (get("SELECT 1 FROM refs WHERE media_id=? AND kind NOT IN ('archive','item') LIMIT 1", row.id)) return true;
    return false;
  }
  async function collectGarbageLocked({ limit, requiredBytes = 0, keepMediaId }) {
    transaction(() => {
      run("DELETE FROM refs WHERE rowid IN (SELECT rowid FROM refs WHERE kind IN ('upload','generation') AND expires<=? LIMIT ?)", now(), limit);
      for (const draft of all("SELECT * FROM drafts WHERE expires<=? AND (text<>'' OR media_ids<>'[]') ORDER BY expires LIMIT ?", now(), limit)) {
        run("DELETE FROM refs WHERE owner=? AND kind='draft' AND ref_id=?", draft.owner, JSON.stringify([draft.backend, draft.scope]));
        run("UPDATE drafts SET text='',media_ids='[]',revision=revision+1 WHERE owner=? AND backend=? AND scope=? AND revision=?",
          draft.owner, draft.backend, draft.scope, draft.revision);
      }
    });
    const cursor = JSON.parse(get("SELECT value FROM metadata WHERE key='retentionCursor'")?.value || '[0,""]');
    // LIMIT applies before eligibility checks. A million protected entries can
    // never turn one maintenance tick or admission into an unbounded scan.
    const candidates = all(`SELECT * FROM media WHERE retired=0 AND (created,id)>(?,?)
      AND created<? ORDER BY created,id LIMIT ?`, ...cursor,
    originalUsage() + requiredBytes > retention.maxOriginalBytes ? now() + 1 : now() - DAY, limit);
    const targetFreeBytes = requiredBytes || maintenanceHeadroom;
    let needed = Math.max(0, originalUsage() + targetFreeBytes - retention.maxOriginalBytes
      - Number(get("SELECT value FROM metadata WHERE key='retiringBytes'").value));
    let retired = 0;
    for (const row of candidates) {
      if (row.id === keepMediaId || row.state === "deleting" || isProtected(row)) continue;
      const referenced = Boolean(get("SELECT 1 FROM refs WHERE media_id=? LIMIT 1", row.id)
        || get("SELECT 1 FROM sources WHERE owner=? AND media_id=? LIMIT 1", row.owner, row.id)
        || get("SELECT 1 FROM input_paths WHERE media_id=? LIMIT 1", row.id));
      if (referenced && row.created > now() - retention.maxAgeMs && (needed <= 0 || !row.stored_size)) continue;
      transaction(() => {
        run("UPDATE media SET state=?,retired=?,revision=revision+1,updated=? WHERE id=?",
          referenced ? "retiring" : "deleting", referenced ? 1 : 0, now(), row.id);
        run("UPDATE metadata SET value=CAST(value AS INTEGER)+? WHERE key='retiringBytes'", row.stored_size);
        if (referenced) {
          // One global barrier invalidates every affected page without walking
          // all sessions that may share this image through native history.
          run("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='retentionRevision'");
          run("UPDATE sources SET error='media_expired' WHERE owner=? AND media_id=?", row.owner, row.id);
        }
      });
      await fault("retirement_committed", { mediaId: row.id });
      needed = Math.max(0, needed - row.stored_size);
      retired += 1;
    }
    const last = candidates.at(-1);
    run("INSERT INTO metadata VALUES('retentionCursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      JSON.stringify(candidates.length < limit ? [0, ""] : [last.created, last.id]));
    const pending = [...all("SELECT * FROM media WHERE state='retiring' ORDER BY created,id LIMIT ?", limit),
      ...all("SELECT * FROM media WHERE state='deleting' ORDER BY created,id LIMIT ?", limit)]
      .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id)).slice(0, limit);
    let aliasesRemaining = limit;
    let originalsDeleted = 0;
    for (const row of pending) {
      if (readers.has(row.id) || thumbnails.has(row.id)) continue;
      for (const alias of all("SELECT * FROM input_paths WHERE media_id=? AND deleted=0 ORDER BY path LIMIT ?", row.id, aliasesRemaining)) {
        if (!inside(path.join(root, "inputs"), alias.path)) throw mediaError(503, "media_input_path_invalid");
        await fs.rm(alias.path, { force: true });
        await syncIfExists(path.dirname(alias.path));
        try {
          await fs.rmdir(path.dirname(alias.path));
          await syncDirectory(path.dirname(path.dirname(alias.path)));
        } catch (error) { if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") throw error; }
        run("UPDATE input_paths SET deleted=1 WHERE path=?", alias.path);
        aliasesRemaining -= 1;
      }
      if (get("SELECT 1 FROM input_paths WHERE media_id=? AND deleted=0 LIMIT 1", row.id)) continue;
      await fs.rm(originalPath(row.id), { force: true });
      await fs.rm(thumbnailPath(row.id), { force: true });
      await syncIfExists(path.dirname(originalPath(row.id)));
      await syncIfExists(path.dirname(thumbnailPath(row.id)));
      await fault("retirement_files_removed", { mediaId: row.id });
      transaction(() => {
        if (row.retired) run("UPDATE media SET state='expired',stored_size=0,thumbnail_size=0 WHERE id=?", row.id);
        else {
          run("DELETE FROM input_paths WHERE media_id=?", row.id);
          run("DELETE FROM media WHERE id=?", row.id);
        }
        run("UPDATE metadata SET value=MAX(0,CAST(value AS INTEGER)-?) WHERE key IN ('originalBytes','retiringBytes')", row.stored_size);
        run("UPDATE metadata SET value=MAX(0,CAST(value AS INTEGER)-?) WHERE key='thumbnailBytes'", row.thumbnail_size);
      });
      originalsDeleted += 1;
    }
    let thumbnailsDeleted = 0;
    let thumbnailBytes = Number(get("SELECT value FROM metadata WHERE key='thumbnailBytes'").value);
    if (thumbnailBytes > MAX_THUMBNAIL_BYTES) for (const row of all("SELECT * FROM media WHERE thumbnail_size>0 ORDER BY thumbnail_access,id LIMIT ?", limit)) {
      if (thumbnailBytes <= MAX_THUMBNAIL_BYTES) break;
      if (readers.has(row.id) || thumbnails.has(row.id)) continue;
      await fs.rm(thumbnailPath(row.id), { force: true });
      transaction(() => {
        run("UPDATE media SET thumbnail_size=0 WHERE id=?", row.id);
        run("UPDATE metadata SET value=MAX(0,CAST(value AS INTEGER)-?) WHERE key='thumbnailBytes'", row.thumbnail_size);
      });
      thumbnailBytes -= row.thumbnail_size; thumbnailsDeleted += 1;
    }
    return { originalsDeleted, thumbnailsDeleted, retired, examined: candidates.length,
      originalBytes: Number(get("SELECT value FROM metadata WHERE key='originalBytes'").value),
      reservedBytes: Number(get("SELECT value FROM metadata WHERE key='reservedBytes'").value),
      blocked: originalUsage() + requiredBytes > retention.maxOriginalBytes };
  }
  function collectGarbage({ limit = 64 } = {}) {
    limit = Math.min(128, Math.max(1, limit));
    return serialized(() => collectGarbageLocked({ limit }));
  }
  function collectGeneratedGarbage({ limit = 64 } = {}) {
    limit = Math.min(128, Math.max(1, limit));
    return serialized(() => generatedRetention?.collect({ limit })
      || { examined: 0, discovered: 0, deleted: 0, bytes: 0, blocked: false });
  }
  async function close() {
    await queue; if (initialized) await initialized;
    await generatedRetention?.close();
    if (db) { db.close(); db = null; }
  }
  return { identity, getDescriptor, getUpload, getDraft, putDraft, pinInput, beginInput, bindInput, finishInput, getOperation,
    snapshot, snapshotHistory, getInputHistory, findInputHistoryByPaths, beginImport, markUnavailable, openReadable, recover, collectGarbage,
    collectGeneratedGarbage, close,
    upload: ingest, importGenerated: ingest };
}
