import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm, mkdir, symlink, stat, realpath as fsRealpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { createChatMediaStore } from "../src/chat-media-store.mjs";
import { createClientStateStore } from "../src/client-state-store.mjs";

const bytes = Buffer.from("fixture:image:transparent");
const owner = "owner-a";
const source = { nativeStoreId: "native-store", backendId: "codex", sessionId: "session", turnId: "turn", itemId: "generated-item", blockId: "0" };
async function processImage(input, output) {
  const data = await readFile(input);
  if (!data.toString().startsWith("fixture:")) throw Object.assign(new Error("invalid image"), { code: "invalid_image", status: 415 });
  await writeFile(output, "preview");
  return { mimeType: "image/png", width: 20, height: 10 };
}
async function fixture(t, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "bitty-media-store-"));
  const store = createChatMediaStore({ directory, processImage, ...options });
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }); });
  return { store, directory };
}
const upload = (store, uploadId = "upload-1", data = bytes) => store.upload({ owner, uploadId, data, mimeType: "image/png" });
const draft = (store, image, extra = {}) => store.putDraft({ owner, backendId: "codex", scopeId: "session", draftId: "draft-1", expectedRevision: 0,
  text: "", mediaIds: [image.mediaId], ...extra });

test("uploads immutable originals and small descriptors; store identity survives reopening", async (t) => {
  const { store, directory } = await fixture(t);
  const identity = await store.identity(owner);
  const image = await upload(store);
  assert.equal(image.status, "ready");
  assert.equal(image.byteSize, bytes.length);
  assert.ok(JSON.stringify(image).length < 300);
  const opened = await store.openReadable({ owner, mediaId: image.mediaId, variant: "original" });
  const chunks = [];
  for await (const chunk of opened.stream) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), bytes);
  const next = createChatMediaStore({ directory, processImage });
  assert.equal((await next.identity(owner)).storeId, identity.storeId);
  assert.equal((await next.getDescriptor(owner, image.mediaId)).status, "ready");
  await next.close();
});

test("same upload identity is idempotent, changed bytes conflict without replacing the original", async (t) => {
  const { store } = await fixture(t);
  const image = await upload(store);
  assert.deepEqual(await upload(store), image);
  await assert.rejects(upload(store, "upload-1", Buffer.from("fixture:changed")), { code: "media_source_conflict" });
  assert.deepEqual(await store.getDescriptor(owner, image.mediaId), image);
  await assert.rejects(store.getDescriptor("owner-b", image.mediaId), { status: 404 });
});

test("counts actual upload bytes rather than trusting a declared content length", async (t) => {
  const { store } = await fixture(t);
  async function* chunks() { for (let i = 0; i < 26; i += 1) yield Buffer.alloc(1024 * 1024); }
  await assert.rejects(store.upload({ owner, uploadId: "large", data: chunks() }), { code: "media_too_large" });
  await assert.rejects(store.upload({ owner, uploadId: "empty", data: Buffer.alloc(0) }), { code: "media_empty" });
});

test("image-only drafts are atomic manifests and stale edits cannot remove their pins", async (t) => {
  const { store } = await fixture(t);
  const image = await upload(store);
  const saved = await draft(store, image);
  assert.equal(saved.draft.text, "");
  assert.equal(saved.draft.revision, 1);
  assert.equal(saved.draft.images[0].mediaId, image.mediaId);
  await assert.rejects(draft(store, image, { expectedRevision: 0, mediaIds: [] }), { code: "media_draft_conflict" });
  assert.equal((await store.getDraft({ owner, backendId: "codex", scopeId: "session" })).draft.mediaIds.length, 1);
  await assert.rejects(draft(store, image, { expectedRevision: 1, mediaIds: [image.mediaId, image.mediaId] }), { code: "duplicate_media_ids" });
});

test("managed migration uses global legacy revision and rejects legacy writes after migration", async (t) => {
  const { store, directory } = await fixture(t);
  const state = createClientStateStore(path.join(directory, "client-state.json"), { mediaStore: store, ownerSubjectId: () => owner });
  await state.mutate({ type: "draft.set", backendId: "codex", sessionId: "session", text: "draft" });
  const snapshot = await state.readManagedDraft({ owner, backendId: "codex", scopeId: "session" });
  assert.equal(snapshot.legacyDraft.text, "draft");
  const image = await upload(store);
  const request = { owner, backendId: "codex", scopeId: "session", draftId: "managed", expectedRevision: 0, text: "draft", mediaIds: [image.mediaId] };
  await assert.rejects(state.saveManagedDraft({ ...request, expectedClientStateRevision: 0 }), { code: "media_draft_conflict" });
  await state.saveManagedDraft({ ...request, expectedClientStateRevision: snapshot.legacyDraft.clientStateRevision });
  await assert.rejects(state.mutate({ type: "draft.set", backendId: "codex", sessionId: "session", text: "" }), { code: "managed_media_draft" });
});

test("native input aliases are stable per operation and distinct across identical sends", async (t) => {
  const { store } = await fixture(t);
  const image = await upload(store);
  const request = { owner, backendId: "codex", sessionId: "session", operationId: "op-1", text: "same", mediaIds: [image.mediaId] };
  const first = await store.pinInput(request);
  assert.equal(first.existing, false);
  assert.deepEqual(await store.pinInput(request), { ...first, existing: true });
  const second = await store.pinInput({ ...request, operationId: "op-2" });
  assert.notEqual(first.paths[image.mediaId], second.paths[image.mediaId]);
  assert.deepEqual(await readFile(first.paths[image.mediaId]), bytes);
  await store.bindInput({ owner, operationId: "op-1", sessionId: "session", itemId: "native-item", accepted: true, runId: "run-1" });
  const matched = await store.findInputHistoryByPaths({ owner, backendId: "codex", sessionId: "session", paths: [first.paths[image.mediaId]] });
  assert.deepEqual(matched.inputs.map((row) => row.operationId), ["op-1"]);
  assert.equal(matched.inputs[0].itemId, "native-item");
  assert.equal((await store.getOperation({ owner, operationId: "op-1" })).status, "accepted");
  assert.equal((await store.getOperation({ owner, operationId: "op-1" })).nativeAccepted, true);
  await assert.rejects(store.pinInput({ ...request, text: "changed" }), { code: "media_operation_conflict" });
});

test("accepted send consumes only its own draft revision, preserving later editing", async (t) => {
  const { store } = await fixture(t);
  const image = await upload(store);
  await draft(store, image);
  const request = { owner, operationId: "op-1", backendId: "codex", sessionId: "session", text: "", mediaIds: [image.mediaId],
    draft: { scopeId: "session", draftId: "draft-1", revision: 1 } };
  await store.pinInput(request);
  await draft(store, image, { expectedRevision: 1, text: "new text" });
  await store.bindInput({ owner, operationId: "op-1", sessionId: "session", accepted: true });
  assert.equal((await store.getDraft({ owner, backendId: "codex", scopeId: "session" })).draft.text, "new text");
  await store.pinInput({ ...request, operationId: "op-2", text: "new text", draft: { ...request.draft, revision: 2 } });
  await store.bindInput({ owner, operationId: "op-2", sessionId: "session", accepted: true });
  const current = (await store.getDraft({ owner, backendId: "codex", scopeId: "session" })).draft;
  assert.equal(current.text, ""); assert.deepEqual(current.mediaIds, []); assert.equal(current.revision, 3);
});

test("live and history use the same generated source even when history has no turn id", async (t) => {
  const { store } = await fixture(t);
  const importing = await store.beginImport({ owner, source });
  assert.equal(importing.status, "importing");
  const ready = await store.importGenerated({ owner, source, data: bytes });
  assert.equal(ready.mediaId, importing.mediaId);
  assert.deepEqual(await store.importGenerated({ owner, source: { ...source, turnId: "" }, data: bytes }), ready);
  const page = await store.snapshot({ owner, backendId: "codex", sessionId: "session", itemIds: [source.itemId] });
  assert.equal(page.items[0].images.length, 1);
  assert.equal(page.items[0].images[0].status, "ready");
  assert.equal(page.items[0].snapshotRevision, page.mediaRevision);
});

test("source conflicts preserve the first ready output and monotonic revision", async (t) => {
  const { store } = await fixture(t);
  const image = await store.importGenerated({ owner, source, data: bytes });
  const before = await store.snapshot({ owner, backendId: "codex", sessionId: "session", itemIds: [source.itemId] });
  await assert.rejects(store.importGenerated({ owner, source, data: Buffer.from("fixture:different") }), { code: "media_source_conflict" });
  assert.deepEqual(await store.getDescriptor(owner, image.mediaId), image);
  assert.deepEqual(await store.beginImport({ owner, source }), image);
  const after = await store.snapshot({ owner, backendId: "codex", sessionId: "session", itemIds: [source.itemId] });
  assert.equal(after.mediaRevision, before.mediaRevision);
});

test("generated file import requires an allowed root and rejects symlinks", async (t) => {
  const { store, directory } = await fixture(t);
  const allowed = path.join(directory, "provider"); await mkdir(allowed);
  const localPath = path.join(allowed, "output.png"); await writeFile(localPath, bytes);
  const image = await store.importGenerated({ owner, source, localPath, allowedRoots: [allowed] });
  assert.equal(image.status, "ready");
  const link = path.join(allowed, "linked.png"); await symlink(localPath, link);
  await assert.rejects(store.importGenerated({ owner, source: { ...source, itemId: "linked" }, localPath: link, allowedRoots: [allowed] }), { code: "media_path_not_allowed" });
  await assert.rejects(store.importGenerated({ owner, source: { ...source, itemId: "outside" }, localPath, allowedRoots: [path.join(directory, "staging")] }), { code: "media_path_not_allowed" });
});

test("durable receipts recover after original link but before ready commit", async (t) => {
  let fail = true;
  const { store, directory } = await fixture(t, { fault: async (stage) => {
    if (fail && stage === "original_committed") throw Object.assign(new Error("crash"), { simulateCrash: true });
  } });
  await assert.rejects(store.importGenerated({ owner, source, data: bytes }), /crash/);
  await store.close(); fail = false;
  const recovered = createChatMediaStore({ directory, processImage });
  assert.deepEqual(await recovered.recover(), { recovered: 1 });
  const page = await recovered.snapshot({ owner, backendId: "codex", sessionId: "session", itemIds: [source.itemId] });
  assert.equal(page.items[0].images[0].status, "ready");
  await recovered.close();
});

test("receiving files never become ready merely because a partial file is decodable", async (t) => {
  const { store, directory } = await fixture(t, { fault: async (stage) => {
    if (stage === "before_receipt_committed") throw Object.assign(new Error("crash"), { simulateCrash: true });
  } });
  await assert.rejects(store.importGenerated({ owner, source, data: bytes }), /crash/);
  await store.close();
  const recovered = createChatMediaStore({ directory, processImage });
  assert.equal((await recovered.recover()).recovered, 0);
  const page = await recovered.snapshot({ owner, backendId: "codex", sessionId: "session", itemIds: [source.itemId] });
  assert.equal(page.items[0].images[0].status, "unavailable");
  await recovered.close();
});

test("active streams and unknown/native-associated images survive orphan cleanup", async (t) => {
  let clock = Date.now();
  const { store } = await fixture(t, { now: () => clock });
  const temporary = await upload(store);
  const generated = await store.importGenerated({ owner, source, data: bytes });
  const unknown = await upload(store, "unknown");
  await store.pinInput({ owner, operationId: "unknown", backendId: "codex", text: "", mediaIds: [unknown.mediaId] });
  const opened = await store.openReadable({ owner, mediaId: temporary.mediaId, variant: "original" });
  clock += 2 * 24 * 60 * 60 * 1000;
  assert.equal((await store.collectGarbage()).originalsDeleted, 0);
  const closed = once(opened.stream, "close"); opened.stream.destroy(); await closed;
  assert.equal((await store.collectGarbage()).originalsDeleted, 1);
  await assert.rejects(store.getDescriptor(owner, temporary.mediaId), { status: 404 });
  assert.equal((await store.getDescriptor(owner, generated.mediaId)).status, "ready");
  assert.equal((await store.getDescriptor(owner, unknown.mediaId)).status, "ready");
});

test("GC uses an indexed candidate cursor and examines bounded batches", async (t) => {
  let clock = Date.now();
  const { store, directory } = await fixture(t, { now: () => clock });
  await store.identity(owner);
  const db = new DatabaseSync(path.join(directory, "index.sqlite"));
  const insert = db.prepare("INSERT INTO media(id,owner,state,created,updated) VALUES(?,?,'unavailable',?,?)");
  db.exec("BEGIN");
  for (let i = 0; i < 10000; i += 1) insert.run(`candidate-${String(i).padStart(8, "0")}`, owner, clock, clock);
  db.exec("COMMIT");
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT * FROM media WHERE (created,id)>(?,?) AND created<? ORDER BY created,id LIMIT ?").all(0, "", clock + 1, 8);
  assert.ok(plan.some((row) => row.detail.includes("media_created")));
  clock += 2 * 24 * 60 * 60 * 1000;
  assert.equal((await store.collectGarbage({ limit: 8 })).originalsDeleted, 8);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM media").get().c, 9992);
  db.close();
});

test("new original shards and operation directories sync every parent entry before use", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "bitty-media-durable-dirs-"));
  const directory = path.join(base, "new-parent", "new-runner", "media");
  const events = [];
  const store = createChatMediaStore({ directory, processImage, fault: async (stage, details) => events.push({ stage, ...details }) });
  t.after(async () => { await store.close(); await rm(base, { recursive: true, force: true }); });
  const image = await upload(store);
  const input = await store.pinInput({ owner, operationId: "dir-op", backendId: "codex", mediaIds: [image.mediaId] });
  const commits = new Map();
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (event.stage !== "directory_committed") continue;
    const committed = await fsRealpath(event.directory);
    assert.equal(await fsRealpath(event.parent), path.dirname(committed));
    if (commits.has(path.dirname(committed))) assert.ok(commits.get(path.dirname(committed)) < i);
    commits.set(committed, i);
  }
  const canonical = await fsRealpath(directory);
  for (const component of [canonical, path.join(canonical, "originals", image.mediaId.slice(0, 2)),
    path.join(canonical, "inputs"), path.dirname(path.dirname(input.paths[image.mediaId])), path.dirname(input.paths[image.mediaId])]) {
    assert.ok(commits.has(component), `missing parent-entry durability barrier: ${component}`);
  }
  assert.ok(commits.get(path.join(canonical, "originals", image.mediaId.slice(0, 2)))
    < events.findIndex((event) => event.stage === "original_committed"));
});

test("restart only releases prepared pins, preserving in-flight, accepted and legacy unknown inputs", async (t) => {
  const { store, directory } = await fixture(t);
  const image = await upload(store);
  const scope = { owner, backendId: "codex", sessionId: "session" };
  for (const operationId of ["queued", "starting", "accepted", "legacy"]) {
    await store.pinInput({ ...scope, operationId, mediaIds: [image.mediaId] });
  }
  await store.beginInput({ owner, operationId: "starting", runId: "run-1" });
  await store.bindInput({ ...scope, operationId: "accepted", accepted: true });
  const snapshot = { ...scope, itemIds: ["media-operation:queued"] };
  const before = await store.snapshot(snapshot);
  await store.close();
  const db = new DatabaseSync(path.join(directory, "index.sqlite"));
  db.exec("UPDATE operations SET outcome='unknown' WHERE id='legacy'");
  const next = createChatMediaStore({ directory, processImage });
  t.after(async () => { db.close(); await next.close(); });
  for (const [operationId, status] of Object.entries({ queued: "not_started", starting: "unknown", accepted: "accepted", legacy: "unknown" })) {
    assert.equal((await next.getOperation({ owner, operationId })).status, status);
  }
  const after = await next.snapshot(snapshot);
  assert.ok(after.mediaRevision > before.mediaRevision);
  assert.deepEqual(after.items[0].images, []);
  const pins = db.prepare("SELECT ref_id FROM refs WHERE kind='operation' ORDER BY ref_id").all();
  assert.deepEqual(pins.map((pin) => pin.ref_id), ["accepted", "legacy", "starting"]);
});

test("definitive non-start removes pending media and advances revision with unchanged native history", async (t) => {
  const { store } = await fixture(t);
  const image = await upload(store);
  await store.pinInput({ owner, operationId: "pending", backendId: "codex", sessionId: "session", mediaIds: [image.mediaId] });
  assert.equal((await store.getOperation({ owner, operationId: "pending" })).nativeAccepted, false);
  await store.bindInput({ owner, operationId: "pending", sessionId: "session", accepted: false });
  const request = { owner, backendId: "codex", sessionId: "session", itemIds: ["media-operation:pending"] };
  const before = { nativeCursor: "unchanged-native-eof", ...await store.snapshot(request) };
  assert.equal(before.items[0].images.length, 1);
  await store.finishInput({ owner, operationId: "pending", outcome: "not_started" });
  const after = { nativeCursor: "unchanged-native-eof", ...await store.snapshot(request) };
  assert.equal(after.nativeCursor, before.nativeCursor);
  assert.ok(after.mediaRevision > before.mediaRevision);
  assert.equal(after.items[0].snapshotRevision, after.mediaRevision);
  assert.deepEqual(after.items[0].images, []);
  assert.deepEqual((await store.getInputHistory(request)).inputs, []);
});

test("native file identity and late turn provenance persist without changing source identity", async (t) => {
  const { store, directory } = await fixture(t);
  const pending = await store.beginImport({ owner, source: { ...source, turnId: "" } });
  const unavailable = await store.markUnavailable({ owner, source: { ...source, nativeFileId: "native-file-1" } });
  assert.equal(unavailable.mediaId, pending.mediaId);
  await store.markUnavailable({ owner, source: { ...source, nativeFileId: "native-file-2" } });
  const db = new DatabaseSync(path.join(directory, "index.sqlite"));
  const rows = db.prepare("SELECT media_id,native_file_id,native_turn_id FROM sources WHERE owner=?").all(owner);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].media_id, pending.mediaId);
  assert.equal(rows[0].native_file_id, "native-file-1");
  assert.equal(rows[0].native_turn_id, source.turnId);
  db.close();
});

for (const origin of ["upload", "generated"]) {
  test(`${origin} missing-original recovery preserves immutable bytes, descriptors and thumbnail identity`, async (t) => {
    const { store, directory } = await fixture(t, { processImage: async (input, output) => {
      const info = await processImage(input, output);
      await writeFile(output, Buffer.concat([Buffer.from("preview:"), await readFile(input)]));
      return info;
    } });
    const receive = (data) => origin === "upload" ? upload(store, "immutable", data)
      : store.importGenerated({ owner, source, data });
    const original = await receive(bytes);
    const file = path.join(directory, "originals", original.mediaId.slice(0, 2), original.mediaId);
    const thumbnail = path.join(directory, "thumbnails", original.mediaId.slice(0, 2), `${original.mediaId}.webp`);
    const preview = await readFile(thumbnail);
    await rm(file);
    await assert.rejects(store.openReadable({ owner, mediaId: original.mediaId, variant: "original" }), { code: "media_not_found" });
    const unavailable = await store.getDescriptor(owner, original.mediaId);
    assert.equal(unavailable.status, "unavailable");
    const db = new DatabaseSync(path.join(directory, "index.sqlite"));
    t.after(() => db.close());
    const prior = db.prepare("SELECT * FROM media WHERE id=?").get(original.mediaId);
    await assert.rejects(receive(Buffer.from("fixture:different image")), { code: "media_source_conflict" });
    assert.deepEqual(await store.getDescriptor(owner, original.mediaId), unavailable);
    assert.deepEqual(db.prepare("SELECT * FROM media WHERE id=?").get(original.mediaId), prior);
    assert.deepEqual(await readFile(thumbnail), preview);
    await assert.rejects(readFile(file), { code: "ENOENT" });
    const restored = await receive(bytes);
    assert.equal(restored.mediaId, original.mediaId);
    assert.equal(restored.status, "ready");
    assert.ok(restored.revision > unavailable.revision);
    assert.equal(db.prepare("SELECT checksum FROM media WHERE id=?").get(original.mediaId).checksum, prior.checksum);
    assert.deepEqual(await readFile(file), bytes);
    assert.deepEqual(await readFile(thumbnail), preview);
  });
}

test("an upload that never validated bytes may retry its empty-checksum unavailable receipt", async (t) => {
  const { store, directory } = await fixture(t);
  await assert.rejects(upload(store, "unvalidated", Buffer.from("broken")), { code: "invalid_image" });
  const failed = await store.getUpload(owner, "unvalidated");
  assert.equal(failed.status, "unavailable");
  const db = new DatabaseSync(path.join(directory, "index.sqlite"));
  assert.equal(db.prepare("SELECT checksum FROM media WHERE id=?").get(failed.mediaId).checksum, "");
  db.close();
  const ready = await upload(store, "unvalidated");
  assert.equal(ready.mediaId, failed.mediaId);
  assert.equal(ready.status, "ready");
});

test("same-byte original recovery keeps an existing operation alias valid across different inodes", async (t) => {
  const { store, directory } = await fixture(t);
  const image = await upload(store, "alias-recovery");
  const request = { owner, backendId: "codex", operationId: "alias-operation", mediaIds: [image.mediaId] };
  const initial = await store.pinInput(request);
  const alias = initial.paths[image.mediaId];
  const previousInode = (await stat(alias)).ino;
  const file = path.join(directory, "originals", image.mediaId.slice(0, 2), image.mediaId);
  await rm(file);
  await assert.rejects(store.openReadable({ owner, mediaId: image.mediaId, variant: "original" }), { code: "media_not_found" });
  await upload(store, "alias-recovery");
  assert.notEqual((await stat(file)).ino, previousInode);
  const repeated = await store.pinInput(request);
  assert.equal(repeated.existing, true);
  assert.deepEqual(repeated.paths, initial.paths);
  assert.deepEqual(await readFile(alias), bytes);
  assert.equal((await stat(alias)).ino, previousInode);
});

test("a replacement operation alias with different bytes is rejected without weakening the prior operation", async (t) => {
  const { store, directory } = await fixture(t);
  const image = await upload(store);
  const request = { owner, backendId: "codex", operationId: "tampered-alias", mediaIds: [image.mediaId] };
  const initial = await store.pinInput(request);
  const alias = initial.paths[image.mediaId];
  await rm(alias);
  await writeFile(alias, Buffer.alloc(bytes.length, "x"));
  await assert.rejects(store.pinInput(request), { code: "media_input_path_conflict" });
  assert.equal((await store.getOperation({ owner, operationId: request.operationId })).status, "unknown");
  assert.deepEqual(await readFile(path.join(directory, "originals", image.mediaId.slice(0, 2), image.mediaId)), bytes);
  await rm(alias);
  await symlink(path.join(directory, "originals", image.mediaId.slice(0, 2), image.mediaId), alias);
  await assert.rejects(store.pinInput(request), { code: "media_input_path_conflict" });
});
