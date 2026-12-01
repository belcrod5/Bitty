import assert from "node:assert/strict";
import test from "node:test";
import { Readable, Writable } from "node:stream";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createChatMediaStore } from "../src/chat-media-store.mjs";
import { createChatMediaHttpHandler } from "../src/chat-media-http.mjs";
import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";

class Response extends Writable {
  chunks = [];
  status = 0;
  headers = {};
  headersSent = false;
  writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; }
  _write(chunk, encoding, done) { this.chunks.push(Buffer.from(chunk)); done(); }
}
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bitty-media-http-"));
  const store = createChatMediaStore({ directory, processImage: async (input, output) => {
    assert.ok((await readFile(input)).length); await writeFile(output, "preview");
    return { mimeType: "image/png", width: 10, height: 20 };
  } });
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }); });
  const handler = createChatMediaHttpHandler({ store,
    json(res, status, data) { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); },
    async readJsonBody(req, limit) {
      const chunks = []; let count = 0;
      for await (const chunk of req) { count += chunk.length; if (count > limit) throw Object.assign(new Error("large"), { status: 413 }); chunks.push(chunk); }
      return JSON.parse(Buffer.concat(chunks).toString());
    },
  });
  return async function request(method, pathname, { body = "", headers = {}, owner = "owner", authenticated = true } = {}) {
    const req = Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(body)]);
    req.method = method; req.headers = headers;
    if (authenticated) req[RUNNER_AUTHENTICATION] = { ownerSubjectId: owner };
    const res = new Response(); const finished = once(res, "finish");
    const url = new URL(pathname, "http://runner.test");
    const handled = await handler(req, res, url, url.pathname);
    assert.equal(handled, true); await finished;
    const data = Buffer.concat(res.chunks);
    return { status: res.status, headers: res.headers, bytes: data,
      body: res.headers["content-type"] === "application/json" ? JSON.parse(data.toString()) : null };
  };
}

test("all media routes require an authenticated persisted subject", async (t) => {
  const request = await fixture(t);
  for (const endpoint of ["/media", "/media/drafts", "/media/uploads/id", "/media/operations/id", "/media/snapshot"]) {
    assert.equal((await request("GET", endpoint, { authenticated: false })).status, 401);
  }
});

test("binary upload and recovery lookup return only small owner-scoped references", async (t) => {
  const request = await fixture(t);
  const identity = (await request("GET", "/media")).body;
  assert.equal(identity.subjectId, "owner"); assert.equal(identity.maxImages, 8);
  const uploaded = await request("PUT", "/media/uploads/id", { body: "pixels", headers: { "content-type": "image/png" } });
  assert.equal(uploaded.status, 200); assert.equal(uploaded.body.image.status, "ready");
  assert.equal(uploaded.body.storeId, identity.storeId);
  assert.deepEqual((await request("GET", "/media/uploads/id")).body.image, uploaded.body.image);
  assert.equal((await request("GET", "/media/uploads/id", { owner: "other" })).status, 404);
  const original = await request("GET", `/media/${uploaded.body.image.mediaId}?variant=original`);
  assert.equal(original.status, 200); assert.equal(original.bytes.toString(), "pixels");
  assert.equal(original.headers["vary"], "Authorization");
  const preview = await request("GET", `/media/${uploaded.body.image.mediaId}`);
  assert.equal(preview.headers["content-type"], "image/webp"); assert.equal(preview.bytes.toString(), "preview");
  assert.equal((await request("GET", `/media/${uploaded.body.image.mediaId}`, { owner: "other" })).status, 404);
});

test("unsupported types and known oversize bodies are rejected before ingestion", async (t) => {
  const request = await fixture(t);
  assert.equal((await request("PUT", "/media/uploads/svg", { body: "<svg/>", headers: { "content-type": "image/svg+xml" } })).status, 415);
  assert.equal((await request("PUT", "/media/uploads/large", { body: "small", headers: { "content-type": "image/png", "content-length": "999999999" } })).status, 413);
});

test("draft CAS and media metadata never accept an owner supplied by a request body", async (t) => {
  const request = await fixture(t);
  const image = (await request("PUT", "/media/uploads/id", { body: "pixels", headers: { "content-type": "image/png" } })).body.image;
  const body = { owner: "other", backendId: "codex", scopeId: "session", draftId: "draft", expectedRevision: 0, text: "", mediaIds: [image.mediaId] };
  const saved = await request("PUT", "/media/drafts", { body: JSON.stringify(body) });
  assert.equal(saved.status, 200); assert.equal(saved.body.subjectId, "owner");
  assert.deepEqual(saved.body.draft.mediaIds, [image.mediaId]);
  assert.equal((await request("PUT", "/media/drafts", { body: JSON.stringify(body) })).status, 409);
  const page = await request("POST", "/media/snapshot", { body: JSON.stringify({ owner: "other", backendId: "codex", sessionId: "session", itemIds: ["item"] }) });
  assert.equal(page.body.subjectId, "owner"); assert.deepEqual(page.body.items[0].images, []);
  assert.equal((await request("GET", "/media/operations/missing")).body.status, "missing");
});
