import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import test from "node:test";

import { createChatMediaStore } from "../src/chat-media-store.mjs";
import { createCodexMediaAdapter } from "../src/codex-media.mjs";
import { createAgentService } from "../src/agent/agent-service.mjs";
import { createPrivateRunnerAgentRuntime } from "../src/agent/agent-runtime.mjs";
import { createLlmSessionRolloutReaders } from "../src/llm-session-rollout-readers.mjs";
import { operationStore, sessionStore } from "./agent-service-fixtures.mjs";

const readers = createLlmSessionRolloutReaders({ makeApiError: (_status, code) => new Error(code),
  normalizeReasoningEffort: (value) => String(value || ""), normalizeSessionUpdatedAt: (value) => String(value || ""),
  normalizeTokenCount: (value) => Number(value || 0), parseOpenAICodexModelRef: (value) => ({ modelRef: value }),
  sessionMessagesPageSize: 20, sessionRolloutMaxReadBytes: 1024 * 1024,
  sessionSummaryHeadMaxReadBytes: 128 * 1024, sessionSummaryTailMaxReadBytes: 128 * 1024 });

async function fixture(t, options = {}) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "bitty-agent-media-test-")));
  const media = createChatMediaStore({ directory: path.join(directory, "media"),
    processImage: async () => ({ mimeType: "image/png", width: 1, height: 1 }), ...options });
  t.after(async () => { await media.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const uploaded = await media.upload({ owner: "owner", uploadId: "upload-1", data: Buffer.from("synthetic-image-bytes") });
  return { directory, media, uploaded };
}

test("history before live, repeated live and fileId-only replay converge on the ready generated reference", async (t) => {
  const { directory, media } = await fixture(t);
  const adapter = createCodexMediaAdapter({ store: media, owner: "owner", nativeStoreId: "/native", generatedRoot: directory });
  const item = { id: "generation-1", type: "imageGeneration", result: Buffer.from("generated fixture").toString("base64") };
  const history = await adapter.importItem(item, { sessionId: "session-1", cwd: directory });
  const live = await adapter.importItem(item, { sessionId: "session-1", turnId: "turn-1", cwd: directory });
  const replay = await adapter.importItem({ ...item, result: undefined, fileId: "native-file" },
    { sessionId: "session-1", turnId: "turn-1", cwd: directory });
  assert.equal(history.images[0].mediaId, live.images[0].mediaId);
  assert.equal(replay.images[0].status, "ready");
  assert.equal(replay.images[0].mediaId, live.images[0].mediaId);
  const snapshot = await media.snapshot({ owner: "owner", backendId: "codex", sessionId: "session-1", itemIds: [item.id] });
  assert.equal(snapshot.items[0].images.length, 1);
  await adapter.importItem({ ...item, result: Buffer.from("different generated fixture").toString("base64") },
    { sessionId: "session-1", turnId: "turn-1", cwd: directory });
  assert.equal((await media.getDescriptor("owner", live.images[0].mediaId)).status, "ready");
  assert.equal((await media.snapshot({ owner: "owner", backendId: "codex", sessionId: "session-1", itemIds: [item.id] })).items[0].images.length, 1);
});

test("two identical image-only inputs have distinct durable native paths and exact indexed aliases", async (t) => {
  const { media, uploaded } = await fixture(t);
  const operations = [];
  for (const operationId of ["op-1", "op-2"]) {
    const input = await media.pinInput({ owner: "owner", operationId, backendId: "codex", sessionId: "session-1",
      text: "", mediaIds: [uploaded.mediaId] });
    await media.bindInput({ owner: "owner", operationId, sessionId: "session-1", accepted: true });
    operations.push(input.paths[uploaded.mediaId]);
  }
  assert.notEqual(operations[0], operations[1]);
  assert.deepEqual(await fs.readFile(operations[0]), Buffer.from("synthetic-image-bytes"));
  for (let index = 0; index < operations.length; index += 1) {
    const result = await media.findInputHistoryByPaths({ owner: "owner", backendId: "codex", sessionId: "session-1", paths: [operations[index]] });
    assert.deepEqual(result.inputs.map((item) => item.operationId), [`op-${index + 1}`]);
  }
});

function serviceWithMedia(media, startNative, inputSupported = true, operations = operationStore(), sessions = sessionStore()) {
  return createAgentService({
    mediaService: media, operationStore: operations, sessionStore: sessions,
    resolveCanonicalCwd: async (cwd) => cwd,
    workspaceAdmission: { assertAllowed: async (_owner, cwd) => cwd },
    backends: [{ backendId: "codex", resolveSessionCwd: async () => "/work", getStatus: async () => ({
      backendId: "codex", available: true, readiness: { ready: true },
      capabilities: { mediaReferences: { version: 1, input: inputSupported, output: true } },
    }), startTurn: startNative }],
  });
}

function imageRequest(mediaId, operationId = "op-1") {
  return { backendId: "codex", cwd: "/work", clientOperationId: operationId,
    input: { blocks: [{ type: "image", mediaId }] } };
}

test("service pins before native start, passes only the operation path, and preserves replay identity", async (t) => {
  const { media, uploaded } = await fixture(t);
  let nativeCalls = 0;
  const service = serviceWithMedia(media, async ({ input, resolveSession, emit, onNativeTurnStarted, onUserItem }) => {
    nativeCalls += 1;
    assert.equal(input.blocks[0].mediaId, undefined);
    assert.deepEqual(await fs.readFile(input.blocks[0].localRef), Buffer.from("synthetic-image-bytes"));
    await resolveSession({ backendId: "codex", nativeSessionId: "session-1" });
    await onNativeTurnStarted({ threadId: "session-1", turnId: "turn-1" });
    emit("turn.started", {});
    await onUserItem({ id: "native-user-1" });
    return { outcome: "completed" };
  });
  const request = imageRequest(uploaded.mediaId);
  const first = await service.startTurn(request, { subjectId: "owner" });
  assert.equal((await first.completion).outcome, "completed");
  const replay = await service.startTurn(request, { subjectId: "owner" });
  assert.equal(replay.replayed, true);
  assert.equal(nativeCalls, 1);
  const operation = await media.getOperation({ owner: "owner", operationId: "op-1" });
  assert.equal(operation.status, "completed");
  assert.equal(operation.runId, first.runId);
});

test("restart while waiting for compaction frees the draft for a fresh send and fences the old run", async (t) => {
  const { media, directory } = await fixture(t);
  const owner = "owner";
  const sessionRef = { backendId: "codex", nativeSessionId: "session-1" };
  const sessions = sessionStore();
  await sessions.bind(sessionRef, "/work", "neutral");
  const { lease } = await sessions.acquire({ sessionRef, mode: "neutral", owner: "agent-service", runId: "agent_compact_test" });
  const draft = { scopeId: sessionRef.nativeSessionId, draftId: "draft-1" };
  const scope = { owner, backendId: "codex", sessionId: sessionRef.nativeSessionId };
  await media.putDraft({ ...scope, ...draft, expectedRevision: 0, text: "hello", mediaIds: [] });
  const request = { backendId: "codex", sessionRef, clientOperationId: "queued",
    draft: { ...draft, revision: 1 }, input: { blocks: [{ type: "text", text: "hello" }] } };
  const calls = [];
  const startNative = async ({ clientOperationId, onNativeTurnStarted, emit }) => {
    calls.push(clientOperationId);
    await onNativeTurnStarted({ threadId: sessionRef.nativeSessionId, turnId: "turn-1" });
    emit("turn.started", {});
    return { outcome: "completed" };
  };
  const service = serviceWithMedia(media, startNative, true, operationStore(), sessions);
  const queued = await service.startTurn(request, { subjectId: owner });
  const reopened = createChatMediaStore({ directory: path.join(directory, "media") });
  t.after(() => reopened.close());
  try {
    assert.equal(queued.queued, true);
    assert.equal((await media.getOperation({ owner, operationId: "queued" })).status, "unknown");
    assert.equal((await reopened.getOperation({ owner, operationId: "queued" })).status, "not_started");
    assert.equal((await reopened.getDraft({ ...scope, ...draft })).draft.text, "hello");
    assert.deepEqual((await reopened.getInputHistory(scope)).inputs, []);
  } finally {
    await sessions.settle(sessionRef, lease.generation, "released");
  }
  assert.equal((await queued.completion).outcome, "failed");
  const restarted = serviceWithMedia(reopened, startNative);
  const retry = await restarted.startTurn({ ...request, clientOperationId: "fresh" }, { subjectId: owner });
  assert.equal((await retry.completion).outcome, "completed");
  assert.deepEqual(calls, ["fresh"]);
});

test("an ambiguous native start remains protected across restart and operation-store eviction", async (t) => {
  const { media, directory, uploaded } = await fixture(t);
  const request = imageRequest(uploaded.mediaId);
  const service = serviceWithMedia(media, async () => { throw new Error("lost native acknowledgement"); });
  const first = await service.startTurn(request, { subjectId: "owner" });
  assert.equal((await first.completion).outcome, "failed");
  await media.close();
  const reopened = createChatMediaStore({ directory: path.join(directory, "media") });
  t.after(() => reopened.close());
  let invoked = false;
  const retry = await serviceWithMedia(reopened, async () => { invoked = true; }).startTurn(request, { subjectId: "owner" });
  assert.equal((await retry.completion).outcome, "failed");
  assert.equal(invoked, false);
  assert.equal((await reopened.getOperation({ owner: "owner", operationId: "op-1" })).status, "unknown");
});

test("unsupported backend refuses managed images before pinning or native work", async (t) => {
  const { media, uploaded } = await fixture(t);
  const service = serviceWithMedia(media, async () => { throw new Error("must not start"); }, false);
  await assert.rejects(service.startTurn(imageRequest(uploaded.mediaId), { subjectId: "owner" }),
    (error) => error.code === "capability_unsupported");
  assert.equal((await media.getOperation({ owner: "owner", operationId: "op-1" })).status, "missing");
});

test("ambiguous native failure retains unknown operation while a proven non-start is distinct", async (t) => {
  const { media, uploaded } = await fixture(t);
  for (const nativeActivity of [undefined, "not_started"]) {
    const operationId = nativeActivity || "ambiguous";
    const service = serviceWithMedia(media, async () => { throw Object.assign(new Error("native start response lost"), { nativeActivity }); });
    const run = await service.startTurn(imageRequest(uploaded.mediaId, operationId), { subjectId: "owner" });
    assert.equal((await run.completion).outcome, "failed");
    assert.equal((await media.getOperation({ owner: "owner", operationId })).status, nativeActivity || "unknown");
  }
});

test("managed text-only send after removing images keeps its operation and consumes only the acknowledged draft revision", async (t) => {
  const { media, uploaded } = await fixture(t);
  for (const editAfterAdmission of [false, true]) {
    const scopeId = `scope-${editAfterAdmission}`;
    const operationId = `text-only-${editAfterAdmission}`;
    const binding = { owner: "owner", backendId: "codex", scopeId, draftId: "draft-1" };
    await media.putDraft({ ...binding, expectedRevision: 0, text: "", mediaIds: [uploaded.mediaId] });
    await media.putDraft({ ...binding, expectedRevision: 1, text: "send this", mediaIds: [] });
    const service = serviceWithMedia(media, async ({ input, resolveSession, onNativeTurnStarted, emit }) => {
      assert.deepEqual(input.blocks, [{ type: "text", text: "send this" }]);
      assert.equal((await media.getOperation({ owner: "owner", operationId })).status, "unknown");
      if (editAfterAdmission) await media.putDraft({ ...binding, expectedRevision: 2, text: "new editing", mediaIds: [] });
      await resolveSession({ backendId: "codex", nativeSessionId: `session-${editAfterAdmission}` });
      await onNativeTurnStarted({ threadId: `session-${editAfterAdmission}`, turnId: "native-turn" });
      emit("turn.started", {});
      return { outcome: "completed" };
    });
    const run = await service.startTurn({ backendId: "codex", cwd: "/work", clientOperationId: operationId,
      input: { blocks: [{ type: "text", text: "  send this  " }] }, draft: { scopeId, draftId: "draft-1", revision: 2 } }, { subjectId: "owner" });
    const result = await run.completion;
    assert.equal(result.outcome, "completed", JSON.stringify(result));
    const operation = await media.getOperation({ owner: "owner", operationId });
    assert.equal(operation.status, "completed"); assert.equal(operation.nativeAccepted, true);
    assert.equal((await media.getDraft(binding)).draft.text, editAfterAdmission ? "new editing" : "");
  }
});

test("claim failure marks only new pre-native operations not_started and preserves prior unknown or accepted operations", async (t) => {
  const { media, uploaded } = await fixture(t);
  let nativeCalls = 0;
  const operations = { ...operationStore(), claim: async () => { throw new Error("synthetic claim failure"); } };
  const service = serviceWithMedia(media, async () => { nativeCalls += 1; }, true, operations);
  for (const prior of ["new", "unknown", "accepted"]) {
    const operationId = `claim-${prior}`;
    if (prior !== "new") {
      await media.pinInput({ owner: "owner", operationId, backendId: "codex", text: "", mediaIds: [uploaded.mediaId] });
      if (prior === "accepted") await media.bindInput({ owner: "owner", operationId, sessionId: "session-1", accepted: true });
    }
    await assert.rejects(service.startTurn(imageRequest(uploaded.mediaId, operationId), { subjectId: "owner" }), /synthetic claim failure/);
    assert.equal((await media.getOperation({ owner: "owner", operationId })).status, prior === "new" ? "not_started" : prior);
  }
  assert.equal(nativeCalls, 0);
});

test("alias preparation failure is proven not_started and concurrent duplicate retry cannot invoke native work", async (t) => {
  const { directory, media, uploaded } = await fixture(t);
  const operationId = "alias-failure";
  const key = createHash("sha256").update(JSON.stringify(["owner", operationId])).digest("hex");
  const aliasDirectory = path.join(directory, "media", "inputs", key.slice(0, 2), key);
  await fs.mkdir(path.dirname(aliasDirectory), { recursive: true });
  await fs.writeFile(aliasDirectory, "synthetic obstruction");
  let nativeCalls = 0;
  const service = serviceWithMedia(media, async ({ resolveSession, emit }) => {
    nativeCalls += 1;
    await resolveSession({ backendId: "codex", nativeSessionId: "fresh-session" });
    emit("turn.started", {});
    return { outcome: "completed" };
  });
  const results = await Promise.allSettled([1, 2].map(() => service.startTurn(imageRequest(uploaded.mediaId, operationId), { subjectId: "owner" })));
  assert.equal(results.every((result) => result.status === "rejected"), true);
  assert.equal(results[1].reason.code, "media_operation_not_started");
  assert.equal((await media.getOperation({ owner: "owner", operationId })).status, "not_started");
  assert.equal(nativeCalls, 0);
  await fs.unlink(aliasDirectory);
  await assert.rejects(service.startTurn(imageRequest(uploaded.mediaId, operationId), { subjectId: "owner" }), { code: "media_operation_not_started" });
  const fresh = await service.startTurn(imageRequest(uploaded.mediaId, "fresh-operation"), { subjectId: "owner" });
  const result = await fresh.completion;
  assert.equal(result.outcome, "completed", JSON.stringify(result));
  assert.equal(nativeCalls, 1);
});

test("one tool item saves every supported image block without tripping concurrent-item admission", async (t) => {
  const { media } = await fixture(t);
  const adapter = createCodexMediaAdapter({ store: media, owner: "owner", nativeStoreId: "/native" });
  for (const count of [4, 8]) {
    const item = { id: `tool-${count}`, type: "mcpToolCall", result: { content: Array.from({ length: count }, (_, index) =>
      ({ type: "image", data: Buffer.from(`synthetic image ${index}`).toString("base64") })) } };
    const imported = await adapter.importItem(item, { sessionId: "session-1" });
    assert.equal(imported.images.length, count);
    assert.equal(imported.images.every((image) => image.status === "ready"), true);
  }
});

function runtimeForHistory(media, cwd, rows, pageMetadata = {}) {
  const sessions = sessionStore();
  const operations = operationStore();
  return createPrivateRunnerAgentRuntime({ ownerSubjectId: "owner", mediaService: media, mediaNativeStoreId: "/native",
    stores: { bindSession: sessions.bind, getSessionBinding: sessions.getBinding, getSessionMode: sessions.getMode,
      acquireSessionLease: sessions.acquire, settleSessionLease: sessions.settle, updateSessionLeaseIdentity: sessions.updateIdentity,
      handoffSessionMode: sessions.handoff, setSessionSettings: sessions.setSettings, recordSessionActivity: sessions.recordActivity,
      getSessionReadState: sessions.getReadState, inspectOperation: operations.inspect, claimOperation: operations.claim,
      completeOperation: operations.complete, listWorkspaces: async () => [], listRegisteredDirectories: async () => [cwd],
      approveWorkspace: async () => null, revokeWorkspace: async () => false,
      getModelInfo: async () => null, setModelInfo: async () => {} },
    createCodexClient: () => { throw new Error("history must not resume native"); }, listCodexModels: async () => [],
    normalizeSessionId: (value) => value, findSession: async () => ({ sessionId: "session-1", cwd }),
    resolveSessionDirectory: (session) => session.cwd, listSessionsForDirectories: async () => [],
    listMessages: async (_id, options) => ({ messages: await rows(options), ...pageMetadata }),
    resolveCanonicalCwd: async (value) => value,
    json() {}, normalizeSessionListLimit: (value) => value, normalizeSessionMessagesLimit: (value) => value,
    readJsonBody: async () => ({}),
  });
}

test("Codex history preserves inherited commands and their exit status", async (t) => {
  const { directory, media } = await fixture(t);
  const runtime = runtimeForHistory(media, directory, () => [
    { itemId: "parent", role: "assistant", inheritedFromParent: true, commandExecution: { command: "ls", status: "failed", exitCode: 2 } },
    { itemId: "child", role: "assistant", commandExecution: { command: "pwd", status: "running", exitCode: null } },
  ]);
  t.after(() => runtime.close());
  const sessionRef = { backendId: "codex", nativeSessionId: "session-1" };
  const { items } = await runtime.service.readHistory({ sessionRef, limit: 20 }, { subjectId: "owner" });
  assert.equal(items[0].inheritedFromParent, true);
  assert.equal(items[0].content[0].exitCode, 2);
  assert.equal(items[1].content[0].status, "running");
  assert.equal(items[1].content[0].exitCode, undefined);
});

test("image-only history pairs use exact operation paths and keep stable IDs across pages", async (t) => {
  const { directory, media, uploaded } = await fixture(t);
  const inputRows = [];
  for (const operationId of ["op-1", "op-2"]) {
    const input = await media.pinInput({ owner: "owner", operationId, backendId: "codex", sessionId: "session-1",
      text: "", mediaIds: [uploaded.mediaId] });
    await media.bindInput({ owner: "owner", operationId, sessionId: "session-1", accepted: true });
    for (const record of ["event", "response"]) inputRows.push({ itemId: `${operationId}-${record}`, role: "assistant",
      kind: "unclassified_context", content: "", at: "2026-11-30T00:00:00.000Z", nativeImagePaths: Object.values(input.paths) });
  }
  const runtime = runtimeForHistory(media, directory, () => inputRows);
  t.after(() => runtime.close());
  const options = { sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, limit: 20 };
  for (const cursor of [undefined, "older-page"]) {
    const page = await runtime.service.readHistory({ ...options, cursor }, { subjectId: "owner" });
    assert.deepEqual(page.items.map((item) => item.id), ["media-operation:op-1", "media-operation:op-2"]);
    assert.equal(page.items.every((item) => item.role === "user" && item.content[0].type === "image"), true);
    assert.equal(page.items.every((item) => item.mediaSnapshotRevision === page.mediaRevision), true);
    assert.equal(JSON.stringify(page).includes(path.join(directory, "media", "inputs")), false, "private input paths are not serialized");
  }
});

test("a delta restores every image-only input beyond the first 128 native paths", async (t) => {
  const { directory, media, uploaded } = await fixture(t);
  const scope = { owner: "owner", backendId: "codex", sessionId: "session-1" };
  const mediaIds = [uploaded.mediaId];
  for (let i = 2; i <= 8; i++) {
    const image = await media.upload({ owner: scope.owner, uploadId: `upload-${i}`, data: Buffer.from(`image-${i}`) });
    mediaIds.push(image.mediaId);
  }
  const rows = [];
  for (let i = 0; i < 17; i++) {
    const operationId = `op-${i}`;
    const input = await media.pinInput({ ...scope, operationId, text: "", mediaIds });
    await media.bindInput({ ...scope, operationId, accepted: true });
    rows.push({ itemId: `prompt-${i}`, role: "assistant", content: "", nativeImagePaths: Object.values(input.paths) },
      { itemId: `reply-${i}`, role: "assistant", content: "done" });
  }
  const runtime = runtimeForHistory(media, directory, () => rows);
  t.after(() => runtime.close());
  const sessionRef = { backendId: "codex", nativeSessionId: scope.sessionId };
  const { items } = await runtime.service.readHistory({ sessionRef, sinceCursor: "before", limit: 500 }, { subjectId: scope.owner });
  assert.equal(items.length, 34);
  for (let i = 0; i < 17; i++) {
    assert.equal(items[i * 2].id, `media-operation:op-${i}`);
    assert.equal(items[i * 2].role, "user");
    assert.deepEqual(items[i * 2].content.map((block) => block.mediaId), mediaIds);
    assert.equal(items[i * 2 + 1].id, `reply-${i}`);
  }
});

test("delta boundary repairs share the new rows' media revision without raising the public snapshot limit", async (t) => {
  const { directory, media, uploaded } = await fixture(t);
  const scope = { owner: "owner", backendId: "codex", sessionId: "session-1" };
  await media.pinInput({ ...scope, operationId: "last", text: "", mediaIds: [uploaded.mediaId] });
  await media.bindInput({ ...scope, operationId: "last", accepted: true });
  const rows = Array.from({ length: 69 + 60 }, (_, i) => ({
    itemId: i === 128 ? "media-operation:last" : `row-${i}`, role: "assistant", content: "text",
    ...(i < 69 ? { replacesItemId: `old-${i}` } : {}),
  }));
  assert.throws(() => media.snapshot({ ...scope, itemIds: rows.map((row) => row.itemId) }), { code: "invalid_media_page" });
  const runtime = runtimeForHistory(media, directory, () => rows, { latestCursor: "after", moreAfter: true });
  t.after(() => runtime.close());
  const sessionRef = { backendId: "codex", nativeSessionId: scope.sessionId };
  const page = await runtime.service.readHistory({ sessionRef, sinceCursor: "before", limit: 500 }, { subjectId: scope.owner });
  assert.equal(page.items.length, rows.length);
  assert.equal(page.items[68].replacesItemId, "old-68");
  assert.equal(page.items.at(-1).content.at(-1).mediaId, uploaded.mediaId);
  assert.ok(page.items.every((item) => item.mediaSnapshotRevision === page.mediaRevision));
  assert.equal(page.newerCursor, "after");
  assert.equal(page.moreAfter, true);
});

test("reverse history keeps oversized image records lightweight and does not pair different image-only inputs", async (t) => {
  const { directory } = await fixture(t);
  const records = [
    { type: "session_meta", payload: { id: "session-1", cwd: directory } },
    { type: "response_item", timestamp: "2026-11-30T00:00:00.000Z", payload: { type: "message", role: "user",
      content: [{ type: "localImage", path: "/private/op-one/image.png" }] } },
    { type: "event_msg", timestamp: "2026-11-30T00:00:00.000Z", payload: { type: "user_message", message: "",
      local_images: ["/private/op-two/image.png"] } },
    { type: "response_item", payload: { type: "image_generation_call", id: "ig-large", status: "completed", result: "A".repeat(400_000) } },
    { type: "event_msg", payload: { type: "image_generation_end", call_id: "ig-large", status: "completed", result: "A".repeat(400_000) } },
  ];
  const file = path.join(directory, "synthetic.jsonl");
  await fs.writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");

  const page = await readers.readSessionMessagesFromRolloutFile(file, { sessionId: "session-1", limit: 20 });
  assert.equal(page.messages.filter((message) => message.nativeImagePaths?.length).length, 2);
  assert.equal(page.messages.filter((message) => message.kind === "image").length, 1);
  assert.equal(page.messages.find((message) => message.kind === "image").itemId, "ig-large");
  assert.equal(JSON.stringify(page).length < 6000, true);
  assert.equal(JSON.stringify(page).includes("A".repeat(100)), false);
});

test("history restores external tool images by native call ID and does not repeatedly retry unavailable sources", async (t) => {
  const { directory, media } = await fixture(t);
  const item = { id: "mcp-call-1", type: "mcpToolCall", result: { content: [
    { type: "text", text: "caption" }, { type: "image", data: Buffer.from("tool image fixture").toString("base64") },
  ] } };
  const adapter = createCodexMediaAdapter({ store: media, owner: "owner", nativeStoreId: "/native" });
  const imported = await adapter.importItem(item, { sessionId: "session-1", turnId: "turn-1", cwd: directory });
  const rows = [
    { itemId: "mcp-call-1", role: "assistant", kind: "image", content: "", imageItem: {
      id: "mcp-call-1", type: "mcpToolCall", result: { content: [{ type: "image" }] },
    } },
    { itemId: "native-only", role: "assistant", kind: "image", content: "", imageItem: {
      id: "native-only", type: "imageGeneration", fileId: "unresolvable-native-file",
    } },
  ];
  const runtime = runtimeForHistory(media, directory, async ({ importImage }) => {
    for (const row of rows) await importImage(row.imageItem, { byteLength: 0 });
    return rows;
  });
  t.after(() => runtime.close());
  let revision;
  for (let read = 0; read < 2; read += 1) {
    const page = await runtime.service.readHistory({ sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, limit: 20 }, { subjectId: "owner" });
    assert.equal(page.items[0].content[0].mediaId, imported.images[0].mediaId);
    assert.equal(page.items[0].content[0].status, "ready");
    assert.equal(page.items[1].content[0].status, "unavailable");
    if (read) assert.equal(page.mediaRevision, revision, "unavailable does not schedule an endless retry on open");
    revision = page.mediaRevision;
  }
});

test("real reverse reader restores oversized image-first and caption-first tool outputs from managed snapshots", async (t) => {
  const { directory, media } = await fixture(t);
  const adapter = createCodexMediaAdapter({ store: media, owner: "owner", nativeStoreId: "/native" });
  const records = [{ type: "session_meta", payload: { id: "session-1", cwd: directory } }];
  const expected = new Map();
  for (const [index, type] of ["function_call_output", "custom_tool_call_output"].entries()) {
    const id = `tool-output-${index}`;
    const imported = await adapter.importItem({ id, type: "mcpToolCall", result: { content: [
      { type: "image", data: Buffer.from(id).toString("base64") },
    ] } }, { sessionId: "session-1" });
    expected.set(id, imported.images[0].mediaId);
    records.push({ type: "response_item", payload: { type, call_id: id, output: [
      ...(index ? [{ type: "input_text", text: "caption before image" }] : []),
      { type: "input_image", image_url: `data:image/png;base64,${"A".repeat(400_000)}` },
    ] } });
  }
  const file = path.join(directory, "synthetic-tools.jsonl");
  await fs.writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");

  const actual = await readers.readSessionMessagesFromRolloutFile(file, { sessionId: "session-1", limit: 20 });
  assert.equal(actual.messages.length, 2);
  assert.deepEqual(actual.messages.map((row) => row.imageItem.id), [...expected.keys()]);
  assert.equal(JSON.stringify(actual).includes("A".repeat(100)), false);
  const runtime = runtimeForHistory(media, directory, () => actual.messages);
  t.after(() => runtime.close());
  const page = await runtime.service.readHistory({ sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, limit: 20 }, { subjectId: "owner" });
  assert.deepEqual(page.items.map((item) => item.content[0].mediaId), [...expected.values()]);
  assert.equal(page.items.every((item) => item.content[0].status === "ready"), true);
});

test("history imports missed tool images once, including previously unavailable and oversized records", async (t) => {
  let now = Date.now();
  let imports = 0;
  const { directory, media } = await fixture(t, { now: () => now, processImage: async () => {
    imports++;
    return { mimeType: "image/png", width: 1, height: 1 };
  } });
  const previous = await media.markUnavailable({ owner: "owner", source: { nativeStoreId: "/native",
    backendId: "codex", sessionId: "session-1", itemId: "large", blockId: "image:0" }, reason: "history_source_unavailable" });
  await media.markUnavailable({ owner: "owner", source: { nativeStoreId: "/native",
    backendId: "codex", sessionId: "session-1", itemId: "small", blockId: "image:0" }, reason: "image_import_busy" });
  const image = (data) => ({ type: "input_image", image_url: `data:image/png;base64,${data}` });
  const records = [
    { type: "session_meta", payload: { id: "session-1", cwd: directory } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "small", output: [image("YWJj")] } },
    { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "large", output: [
      { type: "input_text", text: "caption" }, image("A".repeat(400_000)), image("ZGVm"),
    ] } },
    { type: "response_item", payload: { type: "image_generation_call", id: "generated", result: "Z2hp" } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "invalid", output: [image("???")] } },
  ];
  const file = path.join(directory, "tool-outputs.jsonl");
  await fs.writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");

  const runtime = runtimeForHistory(media, directory, async (options) => {
    const page = await readers.readSessionMessagesFromRolloutFile(file, { ...options, sessionId: "session-1" });
    assert.ok(JSON.stringify(page).length < 6000);
    return page.messages;
  });
  t.after(() => runtime.close());
  const options = { sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, limit: 20 };
  const summary = await runtime.service.readConversationHistory(options, { subjectId: "owner" });
  assert.deepEqual(summary.items.map((item) => item.text), Array(4).fill("画像 1 枚"));
  assert.equal(imports, 1, "read-only history must not import images");
  const read = () => runtime.service.readHistory(options, { subjectId: "owner" });
  const page = await read();
  assert.deepEqual(page.items.map((item) => item.content.map((block) => block.status)), [
    ["ready"], ["ready", "ready"], ["ready"], ["unavailable"],
  ]);
  assert.equal(page.items[1].content[0].mediaId, previous.mediaId);
  assert.deepEqual(page.items[1].content.map((block) => block.byteSize), [300_000, 3]);
  assert.ok(!JSON.stringify(page).includes("base64"));
  assert.deepEqual(await read(), page);
  assert.equal(imports, 5, "fixture upload and four restored images");
  now += 31 * 86400_000;
  await media.collectGarbage();
  assert.ok((await read()).items.every((item) => item.content.every((block) => block.status === "unavailable")));
  assert.equal(imports, 5, "history must not revive expired images");
});

test("oversized tool history retries a deferred second image without importing the first again", async (t) => {
  const { directory, media } = await fixture(t);
  const file = path.join(directory, "deferred.jsonl");
  const records = [
    { type: "session_meta", payload: { id: "session-1", cwd: directory } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "call-1", output: [
      { type: "input_image", image_url: `data:image/png;base64,${"A".repeat(400_000)}` },
      { type: "input_image", image_url: "data:image/png;base64,YWJj" },
    ] } },
  ];
  await fs.writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  const attempts = [];
  const store = { ...media, importGenerated: async (request) => {
    attempts.push(request.source.blockId);
    if (attempts.length === 2) throw Object.assign(new Error("busy"), { code: "media_intake_busy" });
    return media.importGenerated(request);
  } };
  const runtime = runtimeForHistory(store, directory, async (options) =>
    (await readers.readSessionMessagesFromRolloutFile(file, { ...options, sessionId: "session-1" })).messages);
  t.after(() => runtime.close());
  const read = async () => (await runtime.service.readHistory(
    { sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, limit: 20 }, { subjectId: "owner" })).items[0].content;
  const first = await read();
  assert.deepEqual(first.map((block) => block.status), ["ready", "unavailable"]);
  const second = await read();
  assert.deepEqual(second.map((block) => block.status), ["ready", "ready"]);
  assert.deepEqual(second.map((block) => block.mediaId), first.map((block) => block.mediaId));
  assert.deepEqual(await read(), second);
  assert.deepEqual(attempts, ["image:0", "image:1", "image:1"]);
});

test("pinned Codex local image framing pairs with native event paths without exposing private tags", async (t) => {
  const { directory, media, uploaded } = await fixture(t);
  const records = [{ type: "session_meta", payload: { id: "session-1", cwd: directory } }];
  for (const [index, size] of [20, 400_000].entries()) {
    const operationId = `framed-${index}`;
    const pinned = await media.pinInput({ owner: "owner", operationId, backendId: "codex", sessionId: "session-1",
      text: `prompt ${index}`, mediaIds: [uploaded.mediaId] });
    await media.bindInput({ owner: "owner", operationId, sessionId: "session-1", accepted: true });
    const nativePath = pinned.paths[uploaded.mediaId];
    records.push({ type: "response_item", payload: { type: "message", role: "user",
      content: [{ type: "input_text", text: `prompt ${index}` },
        { type: "input_text", text: `<image name=[Image #1] path="${nativePath}">` },
        { type: "input_image", image_url: `data:image/png;base64,${"A".repeat(size)}` },
        { type: "input_text", text: "</image>" }],
      internal_chat_message_metadata_passthrough: { content_item_kinds: ["user.text", "user.image"] } } });
    records.push({ type: "event_msg", payload: { type: "user_message", message: `prompt ${index}`, local_images: [nativePath] } });
  }
  records.push({ type: "response_item", payload: { type: "message", role: "user", content: [
    { type: "input_text", text: '<image name=[Image #1] path="ordinary user text">' },
  ], internal_chat_message_metadata_passthrough: { content_item_kinds: ["user.text"] } } });
  const file = path.join(directory, "synthetic-framing.jsonl");
  await fs.writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");

  const actual = await readers.readSessionMessagesFromRolloutFile(file, { sessionId: "session-1", limit: 20 });
  const runtime = runtimeForHistory(media, directory, () => actual.messages);
  t.after(() => runtime.close());
  const page = await runtime.service.readHistory({ sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, limit: 20 }, { subjectId: "owner" });
  assert.equal(page.items.filter((item) => item.clientOperationId).length, 2);
  assert.equal(page.items.length, 3, "event and response converge on one row per operation");
  assert.equal(JSON.stringify(page).includes(path.join(directory, "media", "inputs")), false);
  assert.equal(page.items.some((item) => JSON.stringify(item).includes("ordinary user text")), true);
  assert.equal(JSON.stringify(page).includes("A".repeat(100)), false);
});


test("unmatched media fallback never overflows a full native history page or drops native cursor contents", async (t) => {
  const { directory, media, uploaded } = await fixture(t);
  await media.pinInput({ owner: "owner", operationId: "pending", backendId: "codex", sessionId: "session-1",
    text: "pending native user item", mediaIds: [uploaded.mediaId] });
  await media.bindInput({ owner: "owner", operationId: "pending", sessionId: "session-1", nativeTurnId: "native-turn", accepted: true });
  const rows = Array.from({ length: 20 }, (_, index) => ({ itemId: `native-${index}`, role: "assistant",
    content: `native text ${index}`, at: "2000-01-01T00:00:00.000Z" }));
  const runtime = runtimeForHistory(media, directory, () => rows, { olderCursor: "native-older", latestCursor: "native-latest", moreAfter: false });
  t.after(() => runtime.close());
  const sessionRef = { backendId: "codex", nativeSessionId: "session-1" };
  for (const cursor of [undefined, "native-older"]) {
    const page = await runtime.service.readHistory({ sessionRef, limit: 20, cursor }, { subjectId: "owner" });
    assert.equal(page.items.length, 20);
    assert.deepEqual(page.items.map((item) => item.id), rows.map((row) => row.itemId));
    assert.deepEqual(page.items.map((item) => item.content[0].text), rows.map((row) => row.content));
    assert.equal(page.olderCursor, "native-older");
    assert.equal(page.newerCursor, "native-latest");
    assert.equal(page.moreAfter, false);
  }
  assert.equal((await media.getOperation({ owner: "owner", operationId: "pending" })).nativeAccepted, true);
  assert.equal((await media.getInputHistory({ owner: "owner", backendId: "codex", sessionId: "session-1" })).inputs.length, 1);
});

test("unmatched media history uses only spare page slots for the newest pending operations", async (t) => {
  let clock = Date.parse("2026-12-01T00:00:00Z");
  const { directory, media, uploaded } = await fixture(t, { now: () => clock });
  for (const operationId of ["pending-old", "pending-new"]) {
    await media.pinInput({ owner: "owner", operationId, backendId: "codex", sessionId: "session-1", text: operationId, mediaIds: [uploaded.mediaId] });
    await media.bindInput({ owner: "owner", operationId, sessionId: "session-1", nativeTurnId: operationId, accepted: true });
    clock += 1000;
  }
  const rows = Array.from({ length: 19 }, (_, index) => ({ itemId: `native-${index}`, role: "assistant",
    content: `native text ${index}`, at: "2000-01-01T00:00:00.000Z" }));
  const runtime = runtimeForHistory(media, directory, () => rows);
  t.after(() => runtime.close());
  const page = await runtime.service.readHistory({ sessionRef: { backendId: "codex", nativeSessionId: "session-1" }, limit: 20 }, { subjectId: "owner" });
  assert.equal(page.items.length, 20);
  assert.deepEqual(page.items.slice(0, 19).map((item) => item.id), rows.map((row) => row.itemId));
  assert.equal(page.items.at(-1).clientOperationId, "pending-new");
});
