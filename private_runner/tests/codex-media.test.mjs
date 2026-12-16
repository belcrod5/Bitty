import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

import { createCodexMediaAdapter, codexMediaItems, projectCodexMediaForLegacy } from "../src/codex-media.mjs";
import { normalizeAgentInput, normalizeAgentStartRequest } from "../src/agent/agent-protocol.mjs";
import { createCodexBackend, codexTurnEventMatches } from "../src/codex-turn-execution.mjs";

const fixture = Buffer.from("synthetic fixture bytes");
const encoded = fixture.toString("base64");
const descriptor = { type: "image", mediaId: "media-1", mimeType: "image/png", byteSize: 23,
  width: 1, height: 1, status: "ready", revision: 2 };
const source = { sessionId: "session-1", turnId: "turn-1", cwd: "/work/project" };

function fakeMediaStore(methods) {
  const values = new Map();
  const store = { beginImport: async () => ({ ...descriptor, status: "importing" }), ...methods, snapshot: async ({ itemIds }) => ({ storeId: "store-1", subjectId: "owner", mediaRevision: 7,
    items: itemIds.map((itemId) => ({ itemId, images: [...values.entries()]
      .filter(([key]) => key.startsWith(`${itemId}:`)).map(([, image]) => image) })) }) };
  for (const method of ["importGenerated", "markUnavailable"]) if (methods[method]) {
    store[method] = async (request) => {
      const image = await methods[method](request);
      values.set(`${request.source.itemId}:${request.source.blockId}`, image);
      return image;
    };
  }
  return store;
}

test("managed image input is distinct from legacy paths and participates in request normalization", () => {
  assert.deepEqual(normalizeAgentInput({ blocks: [{ type: "image", mediaId: "m-1" }] }),
    { blocks: [{ type: "image", mediaId: "m-1" }] });
  assert.throws(() => normalizeAgentInput({ blocks: [{ type: "image", mediaId: "m-1", localRef: "/x" }] }),
    (error) => error.code === "turn_rejected");
  const draft = { scopeId: "new-session", draftId: "draft-1", revision: 3 };
  assert.deepEqual(normalizeAgentStartRequest({ backendId: "codex", cwd: "/work", clientOperationId: "op-1",
    input: { blocks: [{ type: "image", mediaId: "m-1" }] }, draft }).draft, draft);
  assert.throws(() => normalizeAgentStartRequest({ backendId: "codex", cwd: "/work", clientOperationId: "op-1",
    input: { blocks: [{ type: "image", mediaId: "m-1" }] }, draft: { ...draft, revision: -1 } }));
});

test("generated image uses verified native savedPath and preserves stable source identity", async () => {
  const calls = [];
  const media = createCodexMediaAdapter({ owner: "owner", nativeStoreId: "/codex", generatedRoot: "/codex/generated_images",
    store: fakeMediaStore({ importGenerated: async (request) => { calls.push(request); return descriptor; } }) });
  const images = await media.importItem({ id: "call-1", type: "imageGeneration", savedPath: "/codex/generated_images/one.png", result: encoded }, source);
  assert.deepEqual(images.images, [descriptor]);
  assert.equal(images.mediaSnapshotRevision, 7);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].data, undefined);
  assert.deepEqual(calls[0].allowedRoots, ["/codex/generated_images", "/work/project"]);
  assert.deepEqual(calls[0].source, { nativeStoreId: "/codex", backendId: "codex", sessionId: "session-1",
    turnId: "turn-1", itemId: "call-1", blockId: "image" });
});

test("missing native saved file falls back to decoded bytes without exposing the Base64", async () => {
  const calls = [];
  const media = createCodexMediaAdapter({ owner: "owner", nativeStoreId: "/codex", generatedRoot: "/codex/generated_images",
    store: fakeMediaStore({ importGenerated: async (request) => {
      calls.push(request); if (request.localPath) throw new Error("missing"); return descriptor;
    } }) });
  assert.deepEqual((await media.importItem({ id: "ig-1", type: "imageGeneration", savedPath: "/codex/generated_images/missing.png", result: encoded }, source)).images, [descriptor]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].data, fixture);
  assert.equal(JSON.stringify(descriptor).includes(encoded), false);
});

test("fileId-only, unsupported URLs, invalid and oversized inline sources become unavailable", async () => {
  const failures = [];
  const media = createCodexMediaAdapter({ owner: "owner", nativeStoreId: "/codex", store: fakeMediaStore({
    markUnavailable: async ({ reason }) => { failures.push(reason); return { ...descriptor, status: "unavailable" }; },
    importGenerated: async () => { throw new Error("must not decode these sources"); },
  }) });
  for (const item of [{ fileId: "native-only" }, { result: "https://unknown/image.png" }, { result: "???=" },
    { result: "A".repeat(36 * 1024 * 1024) }]) {
    assert.equal((await media.importItem({ id: "ig-1", type: "imageGeneration", ...item }, source)).images[0].status, "unavailable");
  }
  assert.equal(failures[0], "native_file_unavailable");
  assert.equal(failures.length, 4);
});

test("same source with different bytes reaches store conflict validation instead of coalescing", async () => {
  const data = [];
  const media = createCodexMediaAdapter({ owner: "owner", nativeStoreId: "/codex", store: fakeMediaStore({
    importGenerated: async (request) => { data.push(request.data); return descriptor; },
  }) });
  await Promise.all([encoded, Buffer.from("different").toString("base64")].map((result) =>
    media.importItem({ id: "ig-1", type: "imageGeneration", result }, source)));
  assert.equal(data.length, 2);
  assert.notDeepEqual(data[0], data[1]);
});

test("known external-tool image blocks share the generated-image intake", async () => {
  const calls = [];
  const media = createCodexMediaAdapter({ owner: "owner", nativeStoreId: "/codex", store: fakeMediaStore({
    importGenerated: async (request) => { calls.push(request); return descriptor; },
  }) });
  await media.importItem({ id: "mcp-1", type: "mcpToolCall", result: { content: [
    { type: "text", text: "caption" }, { type: "image", data: encoded, mimeType: "image/png" },
    { type: "resource", resource: { mimeType: "image/png", blob: encoded } },
  ] } }, source);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.source.blockId), ["image:0", "image:1"]);
});

test("admission reserves every retained inline block before sequential saving", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const media = createCodexMediaAdapter({ owner: "owner", nativeStoreId: "/codex", store: fakeMediaStore({
    importGenerated: async () => { calls += 1; await gate; return descriptor; },
    markUnavailable: async () => ({ ...descriptor, status: "unavailable" }),
  }) });
  const makeItem = (id) => ({ id, type: "mcpToolCall", result: { content: [
    { type: "image", data: "A".repeat(12 * 1024 * 1024) }, { type: "image", data: "A".repeat(12 * 1024 * 1024) },
  ] } });
  const first = media.importItem(makeItem("first"), source);
  const second = media.importItem(makeItem("second"), source);
  await Promise.resolve();
  assert.equal(calls, 2, "only each item's first block is currently being saved");
  const rejected = await media.importItem({ id: "third", type: "imageGeneration", result: encoded }, source);
  assert.equal(rejected.images[0].status, "unavailable", "unprocessed blocks already occupy the 48 MiB reservation");
  release();
  assert.equal((await first).images.length, 2);
  assert.equal((await second).images.length, 2);
  assert.equal(calls, 4);
  const after = await media.importItem({ id: "after", type: "imageGeneration", result: encoded }, source);
  assert.equal(after.images[0].status, "ready", "completed items release their reservation");
});

test("legacy projection removes image bytes from live, read/resume/fork/start and terminal payloads", () => {
  const image = { id: "ig-1", type: "imageGeneration", result: encoded, savedPath: "/private/image.png" };
  const tool = { id: "mcp-1", type: "mcpToolCall", result: { content: [
    { type: "text", text: "caption" }, { type: "image", data: encoded },
    { type: "resource", resource: { mimeType: "image/png", blob: encoded } },
  ] } };
  const thread = { id: "session-1", turns: [{ id: "turn-1", status: "completed", items: [image, tool] }] };
  for (const method of ["thread/start", "thread/read", "thread/resume", "thread/fork"]) {
    const input = { id: 42, result: { thread } };
    const projected = projectCodexMediaForLegacy(input);
    assert.equal(projected.id, 42, method);
    assert.equal(projected.result.thread.turns[0].items.length, 1, method);
    assert.equal(JSON.stringify(projected).includes(encoded), false, method);
    assert.equal(projected.result.thread.turns[0].items[0].result.content[0].text, "caption");
    assert.equal(input.result.thread.turns[0].items.length, 2, "projection does not mutate native source");
  }
  for (const method of ["item/started", "item/completed"]) {
    assert.equal(projectCodexMediaForLegacy({ method, params: { item: image } }), null);
  }
  const terminal = projectCodexMediaForLegacy({ method: "turn/completed", params: { turn: thread.turns[0] } });
  assert.equal(terminal.method, "turn/completed");
  assert.equal(terminal.params.turn.status, "completed");
  assert.equal(JSON.stringify(terminal).includes(encoded), false);
  assert.equal(projectCodexMediaForLegacy({ method: "rawResponseItem/completed", params: {
    item: { type: "image_generation_call", result: encoded } } }), null);
  assert.equal(codexMediaItems({ result: { thread } }).length, 2);
});

function nativeClient(notifications) {
  const listeners = new Set();
  return {
    openPromise: Promise.resolve(), notify() {}, close() {},
    addNotificationListener(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    addServerRequestHandler() { return () => {}; }, waitForTurnCompletion() { return Promise.resolve(); },
    async request(method, params) {
      if (method === "thread/start") return { thread: { id: "session-1" } };
      if (method === "turn/start") {
        for (const notification of notifications) for (const fn of listeners) fn(notification.method,
          { threadId: params.threadId, turnId: "turn-1", ...notification.params });
        return { turn: { id: "turn-1" } };
      }
      return {};
    },
  };
}

test("live tool outputs use the same call and block IDs as restored history", async () => {
  const sources = [];
  const media = createCodexMediaAdapter({ owner: "owner", nativeStoreId: "/codex", store: fakeMediaStore({
    importGenerated: async ({ source, data }) => {
      assert.deepEqual(data, fixture);
      sources.push([source.itemId, source.blockId]);
      return descriptor;
    },
  }) });
  const item = { type: "function_call_output", call_id: "call-1", output: [
    { type: "input_image", image_url: `data:image/png;base64,${encoded}` },
  ] };
  const client = nativeClient([
    { method: "item/completed", params: { item } },
    { method: "turn/completed", params: { turn: { status: "completed", items: [item] } } },
  ]);
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/work", media });
  const events = [];
  await backend.startTurn({ runId: "run-1", cwd: "/work", input: { blocks: [{ type: "text", text: "test" }] },
    resolveSession: async () => {}, emit: (type, payload) => events.push({ type, payload }) });
  assert.deepEqual(sources, [["call-1", "image:0"]]);
  assert.equal(events.find((event) => event.type === "item.completed").payload.itemId, "call-1");
  assert.ok(!JSON.stringify(events).includes(encoded));
  await backend.close();
});

test("late image import keeps text flowing and settles before backend completion with no duplicate rows", async () => {
  let finishImport;
  const pending = new Promise((resolve) => { finishImport = resolve; });
  const image = { id: "ig-1", type: "imageGeneration", result: encoded };
  const client = nativeClient([
    { method: "item/completed", params: { item: image } },
    { method: "item/completed", params: { item: image } },
    { method: "item/agentMessage/delta", params: { itemId: "msg-1", delta: "text before image is ready" } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/work",
    media: { importItem: async () => await pending } });
  const events = [];
  let complete = false;
  const run = backend.startTurn({ runId: "run-1", cwd: "/work", input: { blocks: [{ type: "text", text: "test" }] },
    resolveSession: async () => {}, emit: (type, payload) => events.push({ type, payload }) }).then(() => { complete = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.some((event) => event.type === "content.delta"), true);
  assert.equal(complete, false);
  finishImport({ images: [descriptor], storeId: "store-1", subjectId: "owner", mediaSnapshotRevision: 9 });
  await run;
  assert.equal(events.filter((event) => event.type === "item.completed" && event.payload.itemId === "ig-1").length, 1);
  assert.deepEqual(events.find((event) => event.type === "item.completed").payload.content, [descriptor]);
  assert.equal(events.find((event) => event.type === "item.completed").payload.mediaSnapshotRevision, 9);
  assert.equal(JSON.stringify(events).includes(encoded), false);
  await backend.close();
});

test("native user alias failure is handled immediately, not an unhandled rejection", async () => {
  const client = nativeClient([
    { method: "item/completed", params: { item: { id: "user-1", type: "userMessage" } } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]);
  const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => "/work" });
  await assert.rejects(backend.startTurn({ runId: "run-1", cwd: "/work", input: { blocks: [{ type: "text", text: "test" }] },
    resolveSession: async () => {}, emit() {}, onUserItem: async () => { throw new Error("alias commit failed"); } }), /alias commit failed/);
  await backend.close();
});

test("real relay ingress keeps replay and both client transports free of image bytes with terminal/sequence intact", async () => {
  // Execute the production handler without importing server-runtime, which would
  // initialize unrelated real stores. Only its network/store collaborators are fake.
  const sourceText = await readFile(new URL("../src/server-runtime.mjs", import.meta.url), "utf8");
  const sent = [];
  const imported = [];
  const context = vm.createContext({
    Buffer, Map, console, codexMediaItems, projectCodexMediaForLegacy, codexTurnEventMatches,
    RUNNER_WS_PATH: "/runner-ws", CODEX_WS_RELAY_EVENT_MAX: 6000,
    codexRelayNowMs: () => Date.now(), codexRpcIdKey: (id) => id === null ? "" : String(id),
    parseCodexRelayJsonPayload: (data) => JSON.parse(String(data)),
    agentRuntime: { media: { importItem: async (item) => { imported.push(item.id); return []; } } },
    observeRawSessionChildren: async () => {}, handleCalendarUpstreamToolCall: () => false,
    appendCodexWsProxyDebug: async () => {}, isCalendarDynamicItem: () => false,
    isCodexRelayThreadMismatch: (left, right) => Boolean(left && right && left !== right),
    shouldBindRelayThreadFromUpstreamMethod: () => false,
    isTerminalTurnStatus: (status) => status === "completed",
    codexRawSessionOwnership: { settle() {} }, releaseCodexRelayTurnLease() {},
    observeCodexCompactUpstreamRpc() {}, observeCodexRelayCompletionNotification() {},
    isCodexRelayEnvelopeClient: (client) => client.envelope,
    safeWsSend: (client, data) => { sent.push({ envelope: client.envelope, data: String(data) }); return true; },
    sendRunnerWsEnvelope: (client, payload) => { sent.push({ envelope: client.envelope, data: JSON.stringify(payload) }); return true; },
    sendCodexRelayControl() {},
  });
  vm.runInContext(sourceText.match(/^const CODEX_WS_MAX_PAYLOAD_BYTES = .+;$/m)[0], context);
  for (const name of ["parseCodexRpcObject", "parseCodexRpcMeta"]) {
    const start = sourceText.indexOf(`function ${name}(`);
    vm.runInContext(sourceText.slice(start, sourceText.indexOf("\n}\n", start) + 3), context);
  }
  vm.runInContext(sourceText.slice(sourceText.indexOf("function sendCodexRelayRpcToClient("), sourceText.indexOf("const calendarRelayService =")), context);
  vm.runInContext(sourceText.slice(sourceText.indexOf("function handleCodexRelayUpstreamMessage("), sourceText.indexOf("function releaseCodexRelayTurnLease(")), context);
  const relay = { threadId: "session-1", currentTurnId: "turn-1", lastSeq: 0,
    clients: new Set([{ envelope: false }, { envelope: true }]), eventLog: [] };
  const image = { id: "ig-1", type: "imageGeneration", result: encoded };
  for (const method of ["item/started", "item/completed"]) context.handleCodexRelayUpstreamMessage(relay,
    JSON.stringify({ method, params: { threadId: "session-1", turnId: "turn-1", item: image } }), false);
  const tool = { id: "mcp-1", type: "mcpToolCall", result: { content: [{ type: "image", data: encoded }, { type: "text", text: "caption" }] } };
  context.handleCodexRelayUpstreamMessage(relay, JSON.stringify({ method: "item/completed",
    params: { threadId: "session-1", turnId: "turn-1", item: tool } }), false);
  context.handleCodexRelayUpstreamMessage(relay, JSON.stringify({ method: "turn/completed",
    params: { threadId: "session-1", turnId: "turn-1", turn: { id: "turn-1", status: "completed", items: [image, tool] } } }), false);
  assert.equal(relay.eventLog.length, 2);
  assert.equal(relay.lastSeq, 2);
  assert.equal(relay.turnCompleted, true);
  assert.equal(JSON.stringify(relay.eventLog).includes(encoded), false);
  assert.equal(JSON.stringify(sent).includes(encoded), false);
  for (const entry of relay.eventLog) context.sendCodexRelayRpcToClient(relay, { envelope: true }, entry.data, entry.seq);
  assert.equal(JSON.stringify(sent).includes(encoded), false);
  const before = imported.length;
  context.handleCodexRelayUpstreamMessage(relay, JSON.stringify({ method: "item/completed",
    params: { threadId: "foreign-session", turnId: "turn-1", item: image } }), false);
  assert.equal(imported.length, before, "foreign session is rejected before image intake");
  for (const byteSize of [1024 * 1024, 25 * 1024 * 1024]) {
    const largeEncoded = Buffer.alloc(byteSize, 171).toString("base64");
    const largeImage = { ...image, result: largeEncoded };
    const largeRelay = { ...relay, eventLog: [], lastSeq: 0 };
    context.handleCodexRelayUpstreamMessage(largeRelay, JSON.stringify({ method: "item/completed",
      params: { threadId: "session-1", turnId: "turn-1", item: largeImage } }), false);
    context.handleCodexRelayUpstreamMessage(largeRelay, JSON.stringify({ method: "turn/completed",
      params: { threadId: "session-1", turnId: "turn-1", turn: { id: "turn-1", status: "completed", items: [largeImage, tool] } } }), false);
    assert.equal(largeRelay.eventLog.length, 1, `${byteSize} byte image keeps terminal only`);
    assert.equal(largeRelay.turnCompleted, true);
    assert.equal(JSON.stringify(largeRelay.eventLog).includes(largeEncoded.slice(0, 100)), false);
    assert.equal(JSON.stringify(sent).includes(largeEncoded.slice(0, 100)), false);
  }
  const combinedImage = { ...image, result: Buffer.alloc(25 * 1024 * 1024, 173).toString("base64") };
  const combined = [combinedImage, { ...combinedImage, id: "ig-2" }];
  const rpc = JSON.stringify({ id: "large-read-1", result: { thread: { id: "session-1", turns: [{ id: "turn-1", items: combined }] } } });
  assert.equal(Buffer.byteLength(rpc) > 64 * 1024 * 1024, true);
  const combinedRelay = { ...relay, eventLog: [], lastSeq: 0 };
  context.handleCodexRelayUpstreamMessage(combinedRelay, rpc, false);
  assert.equal(JSON.parse(combinedRelay.eventLog[0].data).id, "large-read-1", "valid 64–100 MiB RPC retains its ID");
  context.handleCodexRelayUpstreamMessage(combinedRelay, JSON.stringify({ method: "turn/completed", params: {
    threadId: "session-1", turnId: "turn-1", turn: { id: "turn-1", status: "completed", items: combined },
  } }), false);
  assert.equal(combinedRelay.eventLog.length, 2);
  assert.equal(combinedRelay.turnCompleted, true);
  assert.equal(JSON.stringify(combinedRelay.eventLog).includes(combinedImage.result.slice(0, 100)), false);
  assert.equal(JSON.stringify(sent).includes(combinedImage.result.slice(0, 100)), false);
  const beforeUnknown = sent.length;
  const closes = [];
  relay.upstreamWs = { close: (...args) => closes.push(args) };
  context.handleCodexRelayUpstreamMessage(relay, "unparsed frame data:image/png;base64,PRIVATE", false);
  context.handleCodexRelayUpstreamMessage(relay, Buffer.alloc(100 * 1024 * 1024 + 1, 1), false);
  context.handleCodexRelayUpstreamMessage(relay, Buffer.from(encoded), true);
  assert.equal(sent.length, beforeUnknown, "unparsed, over-limit, and binary frames never bypass projection");
  assert.deepEqual(closes.map(([code]) => code), [1002, 1009, 1002], "invalid frames use existing close/recovery handling");
});


test("expired generated sources skip native file reads and Base64 decode on history replay", async () => {
  let imported = 0; let decoded = 0;
  const originalFrom = Buffer.from;
  Buffer.from = function(value, encoding, ...rest) {
    if (encoding === "base64") decoded++;
    return originalFrom.call(Buffer, value, encoding, ...rest);
  };
  try {
    const media = createCodexMediaAdapter({ owner: "owner", nativeStoreId: "/codex", generatedRoot: "/codex/generated_images", store: {
      beginImport: async () => ({ ...descriptor, status: "unavailable", expired: true }),
      importGenerated: async () => { imported++; throw new Error("expired source must not be reopened"); },
      markUnavailable: async () => { throw new Error("expiry is final"); },
      snapshot: async () => ({ storeId: "store-1", subjectId: "owner", mediaRevision: 8,
        items: [{ itemId: "expired", images: [{ ...descriptor, status: "unavailable", revision: 3 }] }] }),
    } });
    const result = await media.importItem({ id: "expired", type: "imageGeneration", savedPath: "/codex/generated_images/expired.png", result: encoded }, source);
    assert.equal(result.images[0].status, "unavailable");
    assert.equal(imported, 0); assert.equal(decoded, 0);
  } finally { Buffer.from = originalFrom; }
});
