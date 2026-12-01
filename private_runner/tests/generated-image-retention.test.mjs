import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createGeneratedImageRetention } from "../src/generated-image-retention.mjs";

const DAY = 86400000;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aboAAAAASUVORK5CYII=", "base64");
const checksum = (data) => createHash("sha256").update(data).digest("hex");
async function fixture(run) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-generated-retention-"));
  const directory = path.join(parent, "generated_images");
  await fs.mkdir(directory);
  const db = new DatabaseSync(path.join(parent, "catalog.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
  let clock = Date.now();
  let fault = async () => {};
  const protectedIds = new Set();
  let service;
  const create = () => createGeneratedImageRetention({ directory, db, now: () => clock,
    isMediaProtected: (id) => protectedIds.has(id), fault: (...args) => fault(...args) });
  service = create();
  const f = { parent, directory, db, protectedIds,
    get service() { return service; }, setFault: (next) => { fault = next; },
    advance: (days) => { clock += days * DAY; },
    async restart() { await service.close(); service = create(); },
    async image(name, bytes = png, daysOld = 0) {
      const file = path.join(directory, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, bytes);
      if (daysOld) { const at = new Date(clock - daysOld * DAY); await fs.utimes(file, at, at); }
      return file;
    },
    row(name) { return db.prepare("SELECT * FROM generated_files WHERE path=? ORDER BY id DESC LIMIT 1").get(name); },
    async track(name, bytes = png, mediaId = "image-1") {
      const file = await f.image(name, bytes);
      await service.trackFile({ owner: "fixture-owner", mediaId, filePath: file, checksum: checksum(bytes) });
      return file;
    },
  };
  try { await run(f); }
  finally { await service.close(); db.close(); await fs.rm(parent, { recursive: true, force: true }); }
}
async function drain(service, rounds = 8, limit = 64) {
  let result;
  for (let index = 0; index < rounds; index++) result = await service.collect({ limit });
  return result;
}

test("new imports are catalogued immediately; native origins and managed lifetime stay separate", () => fixture(async (f) => {
  const file = await f.track("job/output.png");
  assert.equal(f.row("job/output.png").media_id, "image-1");
  f.protectedIds.add("image-1");
  f.advance(31);
  await drain(f.service);
  assert.deepEqual(await fs.readFile(file), png);
  f.protectedIds.clear();
  const result = await drain(f.service);
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
  assert.equal(result.bytes, 0);
}));

test("legacy discovery is bounded, retains its cursor, and gives unmapped files a 24-hour observation grace", () => fixture(async (f) => {
  for (let index = 0; index < 30; index++) await f.image(`job-${index}/image.png`, png, 40);
  const first = await f.service.collect({ limit: 8 });
  assert.ok(first.examined <= 8);
  assert.ok(f.db.prepare("SELECT COUNT(*) AS count FROM generated_files").get().count < 30);
  await drain(f.service, 50, 8);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM generated_files").get().count, 30);
  assert.equal((await f.service.collect({ limit: 8 })).deleted, 0);
  f.advance(2);
  await drain(f.service, 50, 8);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM generated_files").get().count, 0);
}));

test("active imports pin native files and release is idempotent", () => fixture(async (f) => {
  const file = await f.track("image.png");
  f.advance(31);
  const one = f.service.pin(file), two = f.service.pin(file);
  one(); one(); await drain(f.service);
  assert.deepEqual(await fs.readFile(file), png);
  two(); await drain(f.service);
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
}));

test("path replacement resets observation age and removes stale media ownership", () => fixture(async (f) => {
  const file = await f.track("image.png");
  f.advance(31);
  await fs.unlink(file);
  await f.image("image.png", Buffer.concat([png, Buffer.from("replacement")]));
  await drain(f.service);
  assert.equal(f.row("image.png").media_id, null);
  assert.deepEqual(await fs.readFile(file), Buffer.concat([png, Buffer.from("replacement")]));
  assert.equal(f.row("image.png").first_seen > 0, true);
}));

test("separate 2 GiB quota deletes eligible native bytes and reports protected pressure", () => fixture(async (f) => {
  for (let index = 0; index < 3; index++) {
    const file = await f.image(`large-${index}.png`);
    const handle = await fs.open(file, "r+"); await handle.truncate(800 * 1024 * 1024); await handle.close();
  }
  let result = await drain(f.service, 3);
  assert.equal(result.blocked, true);
  f.advance(2);
  result = await drain(f.service, 4);
  assert.equal(result.blocked, false);
  assert.ok(result.bytes <= 2 * 1024 * 1024 * 1024);
}));

for (const phase of ["generated_claim_saved", "generated_claim_renamed", "generated_claim_unlinked"]) {
  test(`restart resumes a durable ${phase} receipt without losing quota accounting`, () => fixture(async (f) => {
    const file = await f.track("image.png"); f.advance(31);
    f.setFault(async (point) => { if (point === phase) throw new Error("simulated process stop"); });
    await assert.rejects(f.service.collect(), /simulated process stop/);
    assert.equal(Number(f.db.prepare("SELECT value FROM generated_metadata WHERE key='bytes'").get().value), png.length);
    f.setFault(async () => {}); await f.restart();
    await drain(f.service);
    await assert.rejects(fs.stat(file), { code: "ENOENT" });
    assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM generated_files").get().count, 0);
    assert.equal(Number(f.db.prepare("SELECT value FROM generated_metadata WHERE key='bytes'").get().value), 0);
  }));
}

test("a replacement before claim rename is left at its original path with a fresh unmapped record", () => fixture(async (f) => {
  const file = await f.track("image.png"); f.advance(31);
  const replacement = Buffer.concat([png, Buffer.from("new image")]);
  f.setFault(async (phase) => {
    if (phase !== "generated_claim_saved") return;
    await fs.unlink(file); await f.image("image.png", replacement);
  });
  await f.service.collect(); f.setFault(async () => {});
  await drain(f.service);
  assert.deepEqual(await fs.readFile(file), replacement);
  assert.equal(f.row("image.png").media_id, null);
}));

for (const phase of ["generated_restore_saved", "generated_restore_linked", "generated_restore_unlinked"]) {
  test(`changed claimed content is restored without overwriting, including restart at ${phase}`, () => fixture(async (f) => {
    const file = await f.track("image.png"); f.advance(31);
    const replacement = Buffer.concat([png, Buffer.from("replacement image")]);
    let changed = false;
    f.setFault(async (point) => {
      if (point === "generated_claim_renamed" && !changed) {
        changed = true;
        const claim = f.row("image.png").claim;
        await fs.writeFile(path.join(f.directory, ".bitty-retention", claim), replacement);
      }
      if (point === phase) throw new Error("simulated restore stop");
    });
    await assert.rejects(f.service.collect(), /simulated restore stop/);
    f.setFault(async () => {}); await f.restart();
    const result = await drain(f.service);
    assert.deepEqual(await fs.readFile(file), replacement);
    assert.equal(f.row("image.png").media_id, null);
    assert.equal(result.bytes, replacement.length);
    assert.deepEqual(await fs.readdir(path.join(f.directory, ".bitty-retention")), []);
  }));
}

test("claim mismatch never overwrites a new original and preserves the quarantined bytes with a warning", () => fixture(async (f) => {
  const file = await f.track("image.png"); f.advance(31);
  const quarantined = Buffer.from("unknown replacement, including non-image user content");
  const fresh = Buffer.concat([png, Buffer.from("fresh original")]);
  f.setFault(async (phase) => {
    if (phase !== "generated_claim_renamed") return;
    const claim = f.row("image.png").claim;
    await fs.writeFile(path.join(f.directory, ".bitty-retention", claim), quarantined);
    await f.image("image.png", fresh);
  });
  const result = await f.service.collect();
  assert.ok(result.unsafe > 0);
  assert.deepEqual(await fs.readFile(file), fresh);
  const [claim] = await fs.readdir(path.join(f.directory, ".bitty-retention"));
  assert.deepEqual(await fs.readFile(path.join(f.directory, ".bitty-retention", claim)), quarantined);
}));

test("mapped checksum is verified even if modified content restores the same size and mtime", () => fixture(async (f) => {
  const file = await f.image("image.png");
  const timestamp = new Date("2026-01-01T00:00:00Z");
  await fs.utimes(file, timestamp, timestamp);
  await f.service.trackFile({ owner: "fixture-owner", mediaId: "image-1", filePath: file, checksum: checksum(png) });
  f.advance(31);
  let changed;
  f.setFault(async (phase) => {
    if (phase !== "generated_claim_renamed") return;
    const row = f.row("image.png");
    const target = path.join(f.directory, ".bitty-retention", row.claim);
    const before = await fs.stat(target, { bigint: true });
    changed = Buffer.from(png); changed[changed.length - 1] ^= 1;
    await fs.writeFile(target, changed);
    await fs.utimes(target, timestamp, timestamp);
    const after = await fs.stat(target, { bigint: true });
    assert.equal(after.ino, before.ino); assert.equal(after.size, before.size); assert.equal(after.mtimeNs, before.mtimeNs);
  });
  const result = await f.service.collect();
  assert.ok(result.unsafe > 0);
  assert.deepEqual(await fs.readFile(file), changed);
}));

test("non-images, symlinks, unrelated files and unknown quarantine artifacts are retained", () => fixture(async (f) => {
  const external = path.join(f.parent, "user-image.png"); await fs.writeFile(external, png);
  await fs.symlink(external, path.join(f.directory, "linked.png"));
  await fs.writeFile(path.join(f.directory, "not-image.png"), "configuration");
  await fs.writeFile(path.join(f.directory, "notes.txt"), "notes");
  await fs.mkdir(path.join(f.directory, ".bitty-retention"), { mode: 0o700 });
  await fs.writeFile(path.join(f.directory, ".bitty-retention", "unknown"), "retain this");
  f.advance(40);
  const result = await drain(f.service);
  assert.ok(result.unsafe > 0);
  assert.deepEqual(await fs.readFile(external), png);
  assert.equal(await fs.readFile(path.join(f.directory, "not-image.png"), "utf8"), "configuration");
  assert.equal(await fs.readFile(path.join(f.directory, "notes.txt"), "utf8"), "notes");
  assert.equal(await fs.readFile(path.join(f.directory, ".bitty-retention", "unknown"), "utf8"), "retain this");
  await f.service.trackFile({ owner: "owner", mediaId: "outside", filePath: external, checksum: checksum(png) });
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM generated_files WHERE media_id='outside'").get().count, 0);
}));

test("root or quarantine aliases cannot direct cleanup outside generated_images", () => fixture(async (f) => {
  const outside = path.join(f.parent, "outside"); await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "photo.png"), png);
  await fs.symlink(outside, path.join(f.directory, ".bitty-retention"));
  await assert.rejects(f.service.collect(), { code: "unsafe_generated_image" });
  assert.deepEqual(await fs.readFile(path.join(outside, "photo.png")), png);
  await fs.unlink(path.join(f.directory, ".bitty-retention"));
  await f.service.close(); await fs.rmdir(f.directory); await fs.symlink(outside, f.directory);
  await assert.rejects(f.service.collect(), { code: "unsafe_generated_image" });
  assert.deepEqual(await fs.readFile(path.join(outside, "photo.png")), png);
}));


test("a one-entry budget remains strict while recovery, discovery and retirement keep progressing", () => fixture(async (f) => {
  const file = await f.image("image.png", png, 40);
  for (let index = 0; index < 12; index++) assert.ok((await f.service.collect({ limit: 1 })).examined <= 1);
  assert.ok(f.row("image.png"));
  f.advance(2);
  for (let index = 0; index < 12; index++) assert.ok((await f.service.collect({ limit: 1 })).examined <= 1);
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
}));


test("restart uses durable byte counters and indexed claim/retention lookups", () => fixture(async (f) => {
  await f.track("image.png"); await f.service.close();
  const prepared = [];
  const observer = { exec: f.db.exec.bind(f.db), prepare(sql) { prepared.push(sql); return f.db.prepare(sql); } };
  const restarted = createGeneratedImageRetention({ directory: f.directory, db: observer });
  try {
    assert.equal(prepared.some((sql) => /SUM\s*\(/i.test(sql)), false);
    assert.equal(Number(f.db.prepare("SELECT value FROM generated_metadata WHERE key='bytes'").get().value), png.length);
    const claimPlan = f.db.prepare("EXPLAIN QUERY PLAN SELECT * FROM generated_files WHERE path=? AND state IN ('intent','claimed','restoring')").all("image.png");
    assert.ok(claimPlan.some((row) => row.detail.includes("generated_claim_path")));
    const retentionPlan = f.db.prepare("EXPLAIN QUERY PLAN SELECT * FROM generated_files WHERE state='live' AND (first_seen,id)>(?,?) ORDER BY first_seen,id LIMIT ?").all(0, 0, 64);
    assert.ok(retentionPlan.some((row) => row.detail.includes("generated_age")));
  } finally { await restarted.close(); }
}));
