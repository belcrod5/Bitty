import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_AGE = 30 * 86400000;
const DISCOVERY_GRACE = 86400000;
const QUARANTINE = ".bitty-retention";
const unsafe = () => Object.assign(new Error("Generated image storage changed"), { code: "unsafe_generated_image" });
const missing = (error) => error.code === "ENOENT";
const stat = (file) => fs.lstat(file, { bigint: true }).catch((error) => { if (!missing(error)) throw error; return null; });
const identity = (value, restoring = false) => value && value.isFile() && (value.nlink === 1n || (restoring && value.nlink === 2n)) && value.size > 0n && value.size <= BigInt(Number.MAX_SAFE_INTEGER)
  && (typeof process.getuid !== "function" || value.uid === BigInt(process.getuid()))
  ? { dev: String(value.dev), ino: String(value.ino), size: Number(value.size), mtime: String(value.mtimeNs), mtime_ms: Number(value.mtimeMs) } : null;
const same = (a, b) => a && b && ["dev", "ino", "size", "mtime"].every((key) => a[key] === b[key]);
const imageHeader = (header) => header.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  || (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff)
  || (header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP");

// This catalogue shares the media store's SQLite serialization boundary. It owns
// only native generated_images files; managed originals have their own lifetime.
export function createGeneratedImageRetention({ directory, db, now = Date.now, isMediaProtected = () => false, fault = async () => {} }) {
  const root = path.resolve(directory);
  const quarantine = path.join(root, QUARANTINE);
  const pins = new Map();
  const claiming = new Set();
  const stack = [];
  let quarantineCursor;
  let rootIdentity, parentIdentity, quarantineIdentity;
  let integrityWarnings = 0;
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const metadata = (key) => get("SELECT value FROM generated_metadata WHERE key=?", key)?.value;
  const putMetadata = (key, value) => run("INSERT INTO generated_metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, String(value));
  const transaction = (operation) => {
    db.exec("BEGIN IMMEDIATE");
    try { const result = operation(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  db.exec(`CREATE TABLE IF NOT EXISTS generated_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS generated_files(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL,
      dev TEXT NOT NULL,ino TEXT NOT NULL,size INTEGER NOT NULL,mtime TEXT NOT NULL,mtime_ms INTEGER NOT NULL,first_seen INTEGER NOT NULL,
      owner TEXT,media_id TEXT,checksum TEXT,claim TEXT UNIQUE,state TEXT NOT NULL DEFAULT 'live',restore TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS generated_live_path ON generated_files(path) WHERE state='live';
    CREATE INDEX IF NOT EXISTS generated_claims ON generated_files(id) WHERE state IN ('intent','claimed','restoring');
    CREATE INDEX IF NOT EXISTS generated_claim_path ON generated_files(path) WHERE state IN ('intent','claimed','restoring');
    CREATE INDEX IF NOT EXISTS generated_age ON generated_files(first_seen,id) WHERE state='live';
    INSERT OR IGNORE INTO generated_metadata VALUES('unsafe','0');
    CREATE TRIGGER IF NOT EXISTS generated_bytes_insert AFTER INSERT ON generated_files BEGIN
      UPDATE generated_metadata SET value=CAST(value AS INTEGER)+NEW.size WHERE key='bytes'; END;
    CREATE TRIGGER IF NOT EXISTS generated_bytes_delete AFTER DELETE ON generated_files BEGIN
      UPDATE generated_metadata SET value=MAX(0,CAST(value AS INTEGER)-OLD.size) WHERE key='bytes'; END;
    CREATE TRIGGER IF NOT EXISTS generated_bytes_update AFTER UPDATE OF size ON generated_files BEGIN
      UPDATE generated_metadata SET value=MAX(0,CAST(value AS INTEGER)+NEW.size-OLD.size) WHERE key='bytes'; END;`);
  if (metadata("bytes") === undefined) run("INSERT INTO generated_metadata SELECT 'bytes',CAST(COALESCE(SUM(size),0) AS TEXT) FROM generated_files");

  const relative = (file) => {
    const value = path.relative(root, path.resolve(file));
    return value && value !== ".." && !value.startsWith(`..${path.sep}`) && !path.isAbsolute(value)
      && !value.split(path.sep).some((part) => part.startsWith(".")) ? value : null;
  };
  const directoryIdentity = (value) => value && value.isDirectory() && !value.isSymbolicLink()
    && (typeof process.getuid !== "function" || value.uid === BigInt(process.getuid())) ? `${value.dev}:${value.ino}` : null;
  async function validateRoot() {
    const current = directoryIdentity(await stat(root));
    if (!current) { if (!(await stat(root))) return false; throw unsafe(); }
    const parent = await fs.realpath(path.dirname(root));
    if ((rootIdentity && rootIdentity !== current) || (parentIdentity && parentIdentity !== parent)) throw unsafe();
    rootIdentity = current; parentIdentity = parent;
    return true;
  }
  async function validateParents(value) {
    if (!(await validateRoot())) return false;
    let parent = root;
    for (const part of value.split(path.sep).slice(0, -1)) {
      parent = path.join(parent, part);
      if (!directoryIdentity(await stat(parent))) return false;
    }
    return true;
  }
  async function ensureQuarantine() {
    if (!(await validateRoot())) return false;
    let created = true;
    await fs.mkdir(quarantine, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; created = false; });
    const value = await stat(quarantine);
    const current = directoryIdentity(value);
    if (!current || (value.mode & 0o777n) !== 0o700n || (quarantineIdentity && quarantineIdentity !== current)) throw unsafe();
    quarantineIdentity = current;
    if (created) await syncDirectory(root);
    return true;
  }
  async function syncDirectory(directory) {
    const handle = await fs.open(directory, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { if (!directoryIdentity(await handle.stat({ bigint: true }))) throw unsafe(); await handle.sync(); }
    finally { await handle.close(); }
  }
  async function probe(file, checksum) {
    let handle;
    try {
      handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const snapshot = identity(await handle.stat({ bigint: true }));
      if (!snapshot) return null;
      const header = Buffer.alloc(12);
      await handle.read(header, 0, header.length, 0);
      if (!imageHeader(header)) return null;
      if (checksum) {
        // Mapped files already passed the managed image limit. Never turn a
        // changed or unexpectedly large origin into an unbounded hash read.
        if (snapshot.size > 25 * 1024 * 1024) return null;
        const digest = createHash("sha256");
        const buffer = Buffer.alloc(64 * 1024);
        for (let offset = 0; offset < snapshot.size;) {
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, snapshot.size - offset), offset);
          if (!bytesRead) return null;
          digest.update(buffer.subarray(0, bytesRead)); offset += bytesRead;
        }
        if (digest.digest("hex") !== checksum) return null;
      }
      return same(snapshot, identity(await handle.stat({ bigint: true }))) ? snapshot : null;
    } catch (error) { if (!missing(error) && error.code !== "ELOOP" && error.code !== "ENXIO") throw error; return null; }
    finally { await handle?.close(); }
  }
  function observe(value, snapshot, mapping) {
    const previous = get("SELECT * FROM generated_files WHERE path=? AND state='live'", value);
    if (previous && same(previous, snapshot)) {
      if (mapping) run("UPDATE generated_files SET owner=?,media_id=?,checksum=? WHERE id=?", mapping.owner, mapping.mediaId, mapping.checksum, previous.id);
      return false;
    }
    const pending = all("SELECT * FROM generated_files WHERE path=? AND state IN ('intent','claimed','restoring')", value);
    if (!mapping && pending.some((row) => same(row, snapshot))) return false;
    transaction(() => {
      if (previous) run("DELETE FROM generated_files WHERE id=?", previous.id);
      run(`INSERT INTO generated_files(path,dev,ino,size,mtime,mtime_ms,first_seen,owner,media_id,checksum)
        VALUES(?,?,?,?,?,?,?,?,?,?)`, value, snapshot.dev, snapshot.ino, snapshot.size, snapshot.mtime, snapshot.mtime_ms, now(),
        mapping?.owner || null, mapping?.mediaId || null, mapping?.checksum || null);
    });
    return true;
  }
  const protectedFile = (row) => pins.has(row.path) || (row.media_id && isMediaProtected(row.media_id));
  function markUnsafe(row) {
    transaction(() => {
      if (run("UPDATE generated_files SET state='unsafe' WHERE id=? AND state<>'unsafe'", row.id).changes) {
        putMetadata("unsafe", Number(metadata("unsafe")) + 1);
      }
    });
  }
  async function restoreClaim(row) {
    if (!(await validateParents(row.path))) { markUnsafe(row); return 0; }
    const source = path.join(root, row.path);
    const target = path.join(quarantine, row.claim);
    let expected;
    if (row.state === "restoring") {
      try { expected = JSON.parse(row.restore); } catch { markUnsafe(row); return 0; }
      if (!expected || !["dev", "ino", "mtime"].every((key) => typeof expected[key] === "string" && /^-?[0-9]+$/.test(expected[key]))
        || !Number.isSafeInteger(expected.size) || expected.size <= 0) { markUnsafe(row); return 0; }
    } else {
      expected = identity(await stat(target));
      if (!expected) { markUnsafe(row); return 0; }
      run("UPDATE generated_files SET state='restoring',restore=? WHERE id=?", JSON.stringify(expected), row.id);
      await fault("generated_restore_saved", { claimId: row.id });
    }
    let atSource = await stat(source);
    let atTarget = await stat(target);
    if (!atSource && same(expected, identity(atTarget))) {
      try { await fs.link(target, source); }
      catch (error) { if (error.code === "EEXIST") { markUnsafe(row); return 0; } throw error; }
      await syncDirectory(path.dirname(source));
      await fault("generated_restore_linked", { claimId: row.id });
      atSource = await stat(source); atTarget = await stat(target);
    }
    if (!same(expected, identity(atSource, true))
      || (atTarget && (!same(expected, identity(atTarget, true)) || atSource.nlink !== 2n || atTarget.nlink !== 2n))) {
      markUnsafe(row); return 0;
    }
    if (atTarget) {
      await ensureQuarantine();
      if (!same(expected, identity(await stat(target), true))) { markUnsafe(row); return 0; }
      await fs.unlink(target);
      await syncDirectory(quarantine);
      await fault("generated_restore_unlinked", { claimId: row.id });
    }
    await syncDirectory(path.dirname(source));
    run("DELETE FROM generated_files WHERE id=?", row.id);
    const restored = await probe(source);
    if (restored) observe(row.path, restored);
    integrityWarnings += 1;
    return 0;
  }
  async function removeClaim(row) {
    if (!row.claim || !/^[a-f0-9-]{36}$/.test(row.claim) || relative(path.resolve(root, row.path)) !== row.path) { markUnsafe(row); return 0; }
    if (protectedFile(row)) return 0;
    claiming.add(row.path);
    try {
      if (!(await ensureQuarantine())) return 0;
      if (row.state === "restoring") return await restoreClaim(row);
      const target = path.join(quarantine, row.claim);
      if (!(await stat(target))) {
        if (await validateParents(row.path)) {
          const source = path.join(root, row.path);
          const current = await probe(source);
          if (same(row, current) && !protectedFile(row)) {
            await validateParents(row.path);
            await fs.rename(source, target);
            await syncDirectory(path.dirname(source));
            await syncDirectory(quarantine);
            run("UPDATE generated_files SET state='claimed' WHERE id=?", row.id);
            await fault("generated_claim_renamed", { claimId: row.id });
          } else {
            if (current) observe(row.path, current);
            run("DELETE FROM generated_files WHERE id=?", row.id);
            return 0;
          }
        } else { markUnsafe(row); return 0; }
      }
      const current = await probe(target, row.checksum);
      if (!same(row, current)) return await restoreClaim(row);
      if (protectedFile(row)) return 0;
      await ensureQuarantine();
      const atPath = identity(await stat(target));
      if (!same(row, atPath)) return await restoreClaim(row);
      await fs.unlink(target);
      await syncDirectory(quarantine);
      await fault("generated_claim_unlinked", { claimId: row.id });
      run("DELETE FROM generated_files WHERE id=?", row.id);
      return 1;
    } finally { claiming.delete(row.path); }
  }
  async function closeDirectory(entry) {
    await entry?.handle.close().catch((error) => { if (error.code !== "ERR_DIR_CLOSED") throw error; });
  }
  async function discover(limit) {
    let examined = 0, discovered = 0;
    if (!limit) return { examined, discovered };
    if (!stack.length) stack.push({ handle: await fs.opendir(root), value: "" });
    while (examined < limit && stack.length) {
      const parent = stack.at(-1);
      const entry = await parent.handle.read();
      if (!entry) { await closeDirectory(stack.pop()); continue; }
      examined += 1;
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const value = path.join(parent.value, entry.name);
      if (!(await validateParents(value))) continue;
      if (entry.isDirectory()) {
        if (stack.length < 16 && directoryIdentity(await stat(path.join(root, value)))) {
          stack.push({ handle: await fs.opendir(path.join(root, value)), value });
        }
      } else if (entry.isFile() && /\.(png|jpe?g|webp)$/i.test(entry.name)) {
        const current = await probe(path.join(root, value));
        if (current && observe(value, current)) discovered += 1;
      }
    }
    return { examined, discovered };
  }
  async function inspectQuarantine(limit) {
    if (!limit) return { examined: 0, unknown: 0 };
    if (!(await stat(quarantine))) return { examined: 0, unknown: 0 };
    await ensureQuarantine();
    if (!quarantineCursor) quarantineCursor = { handle: await fs.opendir(quarantine) };
    let examined = 0, unknown = 0;
    while (examined < limit) {
      const entry = await quarantineCursor.handle.read();
      if (!entry) { await closeDirectory(quarantineCursor); quarantineCursor = undefined; break; }
      examined += 1;
      if (entry.name === ".DS_Store") continue;
      if (!get("SELECT 1 FROM generated_files WHERE claim=?", entry.name)) unknown += 1;
    }
    return { examined, unknown };
  }
  return {
    pin(filePath) {
      const value = relative(filePath);
      if (!value) return () => {};
      if (claiming.has(value)) throw Object.assign(new Error("Generated image is expiring"), { code: "generated_source_expiring" });
      pins.set(value, (pins.get(value) || 0) + 1);
      let released = false;
      return () => { if (released) return; released = true; const count = pins.get(value) - 1; if (count) pins.set(value, count); else pins.delete(value); };
    },
    async trackFile({ owner, mediaId, filePath, checksum }) {
      const value = relative(filePath);
      if (!value) return false; // Workspace/user images are imported, but never owned by native-origin retention.
      if (!/^[a-f0-9]{64}$/.test(checksum) || !(await validateParents(value))) throw unsafe();
      const snapshot = await probe(path.join(root, value), checksum);
      if (!snapshot) throw unsafe();
      observe(value, snapshot, { owner, mediaId, checksum });
    },
    async collect({ limit = 64 } = {}) {
      limit = Math.min(128, Math.max(1, Math.floor(Number(limit) || 64)));
      integrityWarnings = 0;
      const result = { examined: 0, discovered: 0, deleted: 0, bytes: Number(metadata("bytes")), blocked: false, unsafe: Number(metadata("unsafe")) };
      if (!(await validateRoot())) return result;
      // Tiny caller budgets still make progress in every phase without doing
      // more filesystem work than requested. The normal 64-entry pass is fixed.
      const smallPhase = limit < 4 ? Number(metadata("smallPhase") || 0) % 4 : -1;
      if (smallPhase >= 0) putMetadata("smallPhase", (smallPhase + 1) % 4);
      const claimLimit = smallPhase >= 0 ? (smallPhase === 0 ? limit : 0) : Math.max(1, Math.floor(limit / 4));
      const quarantineLimit = smallPhase >= 0 ? (smallPhase === 1 ? limit : 0) : Math.max(1, Math.floor(limit / 8));
      const scanLimit = smallPhase >= 0 ? (smallPhase === 2 ? limit : 0)
        : Math.max(1, Math.min(Math.floor(limit / 2), limit - claimLimit - quarantineLimit - 1));
      let claims = all("SELECT * FROM generated_files WHERE state IN ('intent','claimed','restoring') AND id>? ORDER BY id LIMIT ?", Number(metadata("claimCursor") || 0), claimLimit);
      if (!claims.length) claims = all("SELECT * FROM generated_files WHERE state IN ('intent','claimed','restoring') ORDER BY id LIMIT ?", claimLimit);
      for (const row of claims) { putMetadata("claimCursor", row.id); result.examined += 1; result.deleted += await removeClaim(row); }
      const quarantineResult = await inspectQuarantine(quarantineLimit);
      result.examined += quarantineResult.examined;
      const scan = await discover(scanLimit);
      result.examined += scan.examined; result.discovered = scan.discovered;
      const remaining = Math.max(0, limit - result.examined);
      const cursor = JSON.parse(metadata("retentionCursor") || '[0,0]');
      let candidates = all("SELECT * FROM generated_files WHERE state='live' AND (first_seen,id)>(?,?) ORDER BY first_seen,id LIMIT ?", ...cursor, remaining);
      if (!candidates.length) candidates = all("SELECT * FROM generated_files WHERE state='live' ORDER BY first_seen,id LIMIT ?", remaining);
      for (const row of candidates) {
        putMetadata("retentionCursor", JSON.stringify([row.first_seen, row.id])); result.examined += 1;
        if (protectedFile(row) || (!row.media_id && row.first_seen > now() - DISCOVERY_GRACE)) continue;
        if (row.mtime_ms > now() - MAX_AGE && Number(metadata("bytes")) <= MAX_BYTES) continue;
        if (!(await validateParents(row.path))) continue;
        const current = await probe(path.join(root, row.path));
        if (!current) { run("DELETE FROM generated_files WHERE id=?", row.id); continue; }
        if (!same(row, current)) { observe(row.path, current); continue; }
        const claim = randomUUID();
        run("UPDATE generated_files SET state='intent',claim=? WHERE id=? AND state='live'", claim, row.id);
        await fault("generated_claim_saved", { claimId: row.id });
        result.deleted += await removeClaim({ ...row, state: "intent", claim });
      }
      result.bytes = Number(metadata("bytes")); result.blocked = result.bytes > MAX_BYTES;
      result.unsafe = Number(metadata("unsafe")) + quarantineResult.unknown + integrityWarnings;
      return result;
    },
    async close() {
      for (const entry of stack.splice(0)) await closeDirectory(entry);
      await closeDirectory(quarantineCursor); quarantineCursor = undefined;
    },
  };
}
