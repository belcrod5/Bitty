import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm, open, symlink, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDeflate, deflateSync } from "node:zlib";
import { once } from "node:events";
import { Readable, Writable } from "node:stream";
import { CHAT_MEDIA_LIMITS, createChatMediaStore } from "../src/chat-media-store.mjs";
import { processChatImage } from "../src/chat-media-image.mjs";
import { createChatMediaHttpHandler } from "../src/chat-media-http.mjs";
import { createCodexMediaAdapter } from "../src/codex-media.mjs";
import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";

const execute = promisify(execFile);
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function chunk(type, bytes) {
  const name = Buffer.from(type); let crc = 0xffffffff;
  for (const value of Buffer.concat([name, bytes])) crc = crcTable[(crc ^ value) & 255] ^ (crc >>> 8);
  const result = Buffer.alloc(bytes.length + 12);
  result.writeUInt32BE(bytes.length); name.copy(result, 4); bytes.copy(result, 8); result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, bytes.length + 8);
  return result;
}
function pngHeader(width, height) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return [Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header)];
}
async function png(width, height) {
  // Stream repeated rows so the 40MP fixture itself never allocates a 160MB pixel buffer.
  const deflater = createDeflate(); const compressed = [];
  deflater.on("data", (data) => compressed.push(data));
  const row = Buffer.alloc(width * 4 + 1);
  for (let i = 1; i < row.length; i += 4) { row[i] = 255; row[i + 3] = 128; }
  for (let i = 0; i < height; i += 1) if (!deflater.write(row)) await once(deflater, "drain");
  deflater.end(); await once(deflater, "end");
  return Buffer.concat([...pngHeader(width, height), chunk("IDAT", Buffer.concat(compressed)), chunk("IEND", Buffer.alloc(0))]);
}
function animatedPng() {
  const control = Buffer.alloc(8); control.writeUInt32BE(2);
  const frame = (sequence) => { const b = Buffer.alloc(26); b.writeUInt32BE(sequence); b.writeUInt32BE(1, 4); b.writeUInt32BE(1, 8); b.writeUInt16BE(1, 20); b.writeUInt16BE(10, 22); return b; };
  const data = deflateSync(Buffer.from([0, 255, 0, 0, 128])); const next = Buffer.alloc(4); next.writeUInt32BE(2);
  return Buffer.concat([...pngHeader(1, 1), chunk("acTL", control), chunk("fcTL", frame(0)), chunk("IDAT", data),
    chunk("fcTL", frame(1)), chunk("fdAT", Buffer.concat([next, data])), chunk("IEND", Buffer.alloc(0))]);
}
function quadrantPng() {
  const rows = Buffer.alloc((32 * 4 + 1) * 16);
  const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255]];
  for (let y = 0; y < 16; y += 1) for (let x = 0; x < 32; x += 1) {
    rows.set(colors[(y >= 8 ? 2 : 0) + (x >= 16 ? 1 : 0)], y * 129 + 1 + x * 4);
  }
  return Buffer.concat([...pngHeader(32, 16), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "bitty-media-image-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let sequence = 0;
  return { directory, async process(data, limits = CHAT_MEDIA_LIMITS) {
    const input = path.join(directory, `${++sequence}.input`); const output = `${input}.webp`;
    await writeFile(input, data);
    return { info: await processChatImage(input, output, limits), output, input };
  } };
}
async function imageInfo(file) {
  const { stdout } = await execute("ffprobe", ["-v", "error", "-show_entries", "stream=width,height,pix_fmt", "-of", "json", file]);
  return JSON.parse(stdout).streams[0];
}
async function jpeg(directory, data, orientation = 1) {
  const input = path.join(directory, "jpeg-source.png"); const output = path.join(directory, "base.jpg");
  await writeFile(input, data);
  await execute("ffmpeg", ["-v", "error", "-threads", "1", "-filter_threads", "1", "-i", input, "-frames:v", "1", "-y", output]);
  const base = await readFile(output);
  const exif = Buffer.from("45786966000049492a0008000000010012010300010000000100000000000000", "hex"); exif.writeUInt16LE(orientation, 24);
  const app = Buffer.alloc(4); app[0] = 0xff; app[1] = 0xe1; app.writeUInt16BE(exif.length + 2, 2);
  return Buffer.concat([base.subarray(0, 2), app, exif, base.subarray(2)]);
}

test("Apple camera JPEG auxiliary images are flattened before the real single-frame processor", { skip: process.platform !== "darwin" }, async (t) => {
  const f = await fixture(t);
  const source = fileURLToPath(new URL("./fixtures/composer-image.m", import.meta.url));
  const executable = path.join(f.directory, "composer-image");
  await execute("xcrun", ["clang", "-fobjc-arc", "-framework", "Foundation", "-framework", "ImageIO",
    "-framework", "CoreGraphics", source, "-o", executable]);
  const { stdout } = await execute(executable, [f.directory]);
  const normalized = JSON.parse(stdout);
  await assert.rejects(processChatImage(path.join(f.directory, "hdr-source"), path.join(f.directory, "bad.webp"), CHAT_MEDIA_LIMITS),
    { code: "unsupported_media_frames" });
  for (const name of ["plain", "hdr", "png"]) {
    const input = path.join(f.directory, name);
    const thumbnail = `${input}.webp`;
    const info = await processChatImage(input, thumbnail, CHAT_MEDIA_LIMITS);
    assert.deepEqual(normalized[name], info);
    assert.deepEqual([info.width, info.height], name === "png" ? [4032, 3024] : [3024, 4032]);
    assert.deepEqual([(await imageInfo(thumbnail)).width, (await imageInfo(thumbnail)).height], name === "png" ? [512, 384] : [384, 512]);
    const original = await readFile(`${input}-source`);
    const output = await readFile(input);
    if (name === "hdr") assert.notDeepEqual(output, original);
    else assert.deepEqual(output, original, `ordinary ${name} bytes stay unchanged`);
  }
});

test("real PNG/WebP thumbnails preserve alpha, limit to 512px and do not enlarge originals", async (t) => {
  const f = await fixture(t);
  const original = await png(1024, 512); const first = await f.process(original);
  assert.deepEqual(first.info, { mimeType: "image/png", width: 1024, height: 512 });
  const thumbnail = await imageInfo(first.output);
  assert.deepEqual([thumbnail.width, thumbnail.height], [512, 256]); assert.match(thumbnail.pix_fmt, /a/);
  const second = await f.process(await readFile(first.output));
  assert.equal(second.info.mimeType, "image/webp");
  assert.deepEqual([second.info.width, second.info.height], [512, 256]);
  const small = await f.process(await png(16, 8));
  assert.deepEqual([(await imageInfo(small.output)).width, (await imageInfo(small.output)).height], [16, 8]);
  const rgba = await execute("ffmpeg", ["-v", "error", "-i", small.output, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], { encoding: "buffer" });
  assert.ok(rgba.stdout[3] > 0 && rgba.stdout[3] < 255);
});

test("real JPEG EXIF orientations match published dimensions and transformed thumbnail", async (t) => {
  const f = await fixture(t);
  const corners = [[0, 1, 2, 3], [1, 0, 3, 2], [3, 2, 1, 0], [2, 3, 0, 1],
    [0, 2, 1, 3], [2, 0, 3, 1], [3, 1, 2, 0], [1, 3, 0, 2]];
  for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const result = await f.process(await jpeg(f.directory, quadrantPng(), orientation));
    const expected = orientation >= 5 ? [16, 32] : [32, 16];
    assert.deepEqual([result.info.width, result.info.height], expected, `orientation ${orientation}`);
    const thumbnail = await imageInfo(result.output);
    assert.deepEqual([thumbnail.width, thumbnail.height], expected, `thumbnail orientation ${orientation}`);
    const { stdout } = await execute("ffmpeg", ["-v", "error", "-i", result.output, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer" });
    const actual = [];
    for (const y of [expected[1] / 4, expected[1] * 3 / 4]) for (const x of [expected[0] / 4, expected[0] * 3 / 4]) {
      const [r, g, b] = stdout.subarray((y * expected[0] + x) * 3, (y * expected[0] + x) * 3 + 3);
      actual.push(r > 180 && g > 180 && b > 180 ? 3 : r > g && r > b ? 0 : g > r && g > b ? 1 : 2);
    }
    assert.deepEqual(actual, corners[orientation - 1], `pixel corners orientation ${orientation}`);
  }
});

test("real decoder rejects active formats, corrupt/truncated images and animated frames", async (t) => {
  const f = await fixture(t); const data = await png(16, 8);
  const badHeaderCrc = Buffer.from(data); badHeaderCrc[29] ^= 255;
  const badDataCrc = Buffer.from(data); const idat = badDataCrc.indexOf(Buffer.from("IDAT"));
  badDataCrc[idat + 4 + badDataCrc.readUInt32BE(idat - 4)] ^= 255;
  const truncatedJpeg = (await jpeg(f.directory, data)).subarray(0, -2);
  const animatedWebp = Buffer.from("UklGRsAAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAD/////AABBTk1GSAAAAAAAAAAAAAEAAAEAAGQAAAJWUDggMAAAANABAJ0BKgIAAgACADQloAJ0ugH4AAOwAP7wxAv/ILlhdcjX/yA/5Af8gP/48gAAAEFOTUZEAAAAAAAAAAAAAQAAAQAAZAAAAFZQOCAsAAAAlAEAnQEqAgACAAAANCWgAnS6AAOYAP75k2//kB//kB//kB//ID/iF3sgMAA=", "base64");
  for (const [index, invalid] of [Buffer.from('<svg><image href="https://invalid.example/image"/></svg>'), Buffer.from("RIFFxxxxxxxxWEBPbroken"),
    data.subarray(0, 45), badHeaderCrc, badDataCrc, truncatedJpeg,
    Buffer.concat([data.subarray(0, 41), Buffer.alloc(20), data.subarray(61)]), animatedPng(), animatedWebp].entries()) {
    await assert.rejects(f.process(invalid), (error) => { assert.ok([413, 415].includes(error.status)); assert.ok(error.message.length < 80); assert.ok(!error.message.includes(f.directory)); return true; }, `invalid fixture ${index}`);
  }
  const actual = path.join(f.directory, "actual.png"); const link = path.join(f.directory, "linked.png");
  await writeFile(actual, data); await symlink(actual, link);
  await assert.rejects(processChatImage(link, `${link}.webp`, CHAT_MEDIA_LIMITS), { code: "ELOOP" });
});

test("decoder pixel guard rejects oversized PNG/JPEG/WebP and dimension/byte limits", async (t) => {
  const f = await fixture(t); const tiny = await png(16, 8);
  // Valid large headers with tiny compressed payload exercise decoder allocation guards.
  const hugePng = Buffer.concat([...pngHeader(8000, 5001), chunk("IDAT", deflateSync(Buffer.from([0]))), chunk("IEND", Buffer.alloc(0))]);
  const hugeJpeg = await jpeg(f.directory, tiny); const sof = hugeJpeg.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(sof >= 0); hugeJpeg.writeUInt16BE(8000, sof + 5); hugeJpeg.writeUInt16BE(5001, sof + 7);
  const webp = await readFile((await f.process(tiny)).output); const vp8 = webp.indexOf(Buffer.from("VP8 "));
  assert.ok(vp8 >= 0); webp.writeUInt16LE(8000, vp8 + 14); webp.writeUInt16LE(5001, vp8 + 16);
  for (const invalid of [hugePng, hugeJpeg, webp]) await assert.rejects(f.process(invalid), { status: 415 });
  await assert.rejects(f.process(await png(16385, 1)), { code: "media_dimensions_exceeded" });
  const large = path.join(f.directory, "sparse.input"); const handle = await open(large, "w"); await handle.truncate(CHAT_MEDIA_LIMITS.maxBytes + 1); await handle.close();
  await assert.rejects(processChatImage(large, `${large}.webp`, CHAT_MEDIA_LIMITS), { code: "media_too_large" });
});

test("maximum allowed 40MP alpha image decodes and produces a bounded preview", async (t) => {
  const f = await fixture(t); const result = await f.process(await png(8000, 5000));
  assert.deepEqual(result.info, { mimeType: "image/png", width: 8000, height: 5000 });
  const preview = await imageInfo(result.output);
  assert.deepEqual([preview.width, preview.height], [512, 320]);
  assert.ok((await readFile(result.output)).length < 100_000);
});

test("extreme valid aspect ratios keep both thumbnail dimensions above zero", async (t) => {
  const f = await fixture(t);
  for (const [width, height] of [[1, 16384], [16384, 1], [2, 16384], [16384, 2]]) {
    const result = await f.process(await png(width, height));
    assert.deepEqual([result.info.width, result.info.height], [width, height]);
    const preview = await imageInfo(result.output);
    assert.deepEqual([preview.width, preview.height], width > height ? [512, 1] : [1, 512]);
  }
});

test("missing tools, unavailable WebP encoder and excessive subprocess output return bounded user errors", async (t) => {
  const f = await fixture(t); const data = await png(16, 8); const previous = process.env.PATH;
  t.after(() => { process.env.PATH = previous; });
  process.env.PATH = f.directory;
  await assert.rejects(f.process(data), { code: "media_processor_unavailable", status: 503 });
  const fakeProbe = path.join(f.directory, "ffprobe");
  await writeFile(fakeProbe, '#!/bin/sh\nprintf \'{"streams":[{"codec_name":"png","width":16,"height":8,"nb_read_frames":"1"}],"frames":[{}]}\'\n');
  await chmod(fakeProbe, 0o700);
  const fakeEncoder = path.join(f.directory, "ffmpeg");
  await writeFile(fakeEncoder, '#!/bin/sh\necho "Unknown encoder libwebp /private/secret-path" >&2\nexit 1\n'); await chmod(fakeEncoder, 0o700);
  await assert.rejects(f.process(data), (error) => { assert.equal(error.code, "media_processor_unavailable"); assert.equal(error.status, 503); assert.ok(!error.message.includes("secret-path")); return true; });
  await writeFile(fakeProbe, '#!/bin/sh\nexec /usr/bin/head -c 70000 /dev/zero\n');
  await assert.rejects(f.process(data), { code: "invalid_media_image", status: 415 });
});

test("a stalled image tool is killed by the fixed wall time budget", async (t) => {
  const f = await fixture(t); const previous = process.env.PATH;
  t.after(() => { process.env.PATH = previous; });
  const fakeProbe = path.join(f.directory, "ffprobe");
  await writeFile(fakeProbe, '#!/bin/sh\nexec /bin/sleep 60\n'); await chmod(fakeProbe, 0o700);
  process.env.PATH = f.directory; const started = Date.now();
  await assert.rejects(f.process(await png(1, 1)), { code: "invalid_media_image", status: 415 });
  assert.ok(Date.now() - started >= 9000); assert.ok(Date.now() - started < 15000);
});

class Response extends Writable {
  chunks = []; status = 0;
  writeHead(status) { this.status = status; }
  _write(data, encoding, done) { this.chunks.push(Buffer.from(data)); done(); }
}
test("real processor joins binary HTTP, durable original recovery and generated-provider imports", async (t) => {
  const f = await fixture(t); const store = createChatMediaStore({ directory: path.join(f.directory, "store") });
  t.after(() => store.close());
  const handler = createChatMediaHttpHandler({ store, json(res, status, data) { res.writeHead(status); res.end(JSON.stringify(data)); } });
  const bytes = await png(16, 8);
  const req = Readable.from([bytes]); req.method = "PUT"; req.headers = { "content-type": "image/png" };
  req[RUNNER_AUTHENTICATION] = { ownerSubjectId: "owner" }; const res = new Response();
  const ended = once(res, "finish");
  const url = new URL("http://localhost/media/uploads/real-image");
  await handler(req, res, url, url.pathname); await ended;
  assert.equal(res.status, 200); const image = JSON.parse(Buffer.concat(res.chunks)).image; assert.equal(image.status, "ready");
  const original = await store.openReadable({ owner: "owner", mediaId: image.mediaId, variant: "original" });
  const chunks = []; for await (const data of original.stream) chunks.push(data); assert.deepEqual(Buffer.concat(chunks), bytes);
  const originalPath = path.join(f.directory, "store", "originals", image.mediaId.slice(0, 2), image.mediaId);
  await rm(originalPath);
  await assert.rejects(store.openReadable({ owner: "owner", mediaId: image.mediaId, variant: "original" }), { code: "media_not_found" });
  const restored = await store.upload({ owner: "owner", uploadId: "real-image", data: bytes, mimeType: "image/png" });
  assert.equal(restored.mediaId, image.mediaId); assert.deepEqual(await readFile(originalPath), bytes);
  const media = createCodexMediaAdapter({ store, owner: "owner", nativeStoreId: "synthetic-provider" });
  const generated = await media.importItem({ id: "image-call", type: "imageGeneration", result: bytes.toString("base64") },
    { backendId: "codex", sessionId: "session", turnId: "turn" });
  assert.equal(generated.images[0].status, "ready"); assert.equal(generated.images[0].width, 16);
  const opened = await store.openReadable({ owner: "owner", mediaId: generated.images[0].mediaId, variant: "thumbnail" });
  const preview = []; for await (const data of opened.stream) preview.push(data); assert.ok(Buffer.concat(preview).length < bytes.length * 4);
  assert.ok(!JSON.stringify(generated).includes(bytes.toString("base64")));
});
