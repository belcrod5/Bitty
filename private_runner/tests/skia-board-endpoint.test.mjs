import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSkiaBoardHttpHandler } from "../src/skia-board-http.mjs";
import { createSkiaBoardService } from "../src/skia-board-service.mjs";

const RUNNER_TOKEN = "test-runner-token";

async function withHandler(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "skia-board-endpoint-"));
  try {
    const service = createSkiaBoardService({
      storePath: path.join(dir, "skia_board_state.json"),
    });
    const responses = [];
    const handler = createSkiaBoardHttpHandler({
      service,
      ingest: { sweep: async () => {}, getIngestDirectories: async () => ["/current"] },
      sessionForActiveTurn: (id) => id === "ctx_live" ? { backendId: "claude", nativeSessionId: "session-1" } : null,
      runnerToken: RUNNER_TOKEN,
      parseAuthToken: (req) => req.auth || "",
      readJsonBody: async (req) => req.body ?? {},
      json: (_res, status, payload) => responses.push({ status, payload }),
    });
    const call = async (method, pathname, body, auth = RUNNER_TOKEN) => {
      const handled = await handler({ method, auth, body, [RUNNER_AUTHENTICATION]: auth === RUNNER_TOKEN ? { sessionId: "test-session" } : undefined }, {}, pathname);
      return { handled, response: responses.pop() };
    };
    await fn(call);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function importableBoard() {
  return {
    cards: [{ kind: "session", sessionId: "session-1", col: 0, row: 0 }],
    sections: [],
    excludedSessionIds: [],
    ingestedUpdatedAtMs: 0,
  };
}

test("ignores unrelated paths and rejects bad auth and methods", async () => {
  await withHandler(async (call) => {
    const unrelated = await call("GET", "/skia-board-other");
    assert.equal(unrelated.handled, false);
    assert.equal(unrelated.response, undefined);

    const unauthorized = await call("GET", "/skia-board", undefined, "wrong");
    assert.deepEqual(unauthorized.response, { status: 401, payload: { error: "authentication_required" } });

    const wrongMethod = await call("POST", "/skia-board", {});
    assert.deepEqual(wrongMethod.response, { status: 405, payload: { error: "method_not_allowed" } });
  });
});

test("attention requires auth and a live originating turn, and respects excluded panels", async () => {
  await withHandler(async (call) => {
    const post = async (context, auth) => (await call("POST", "/skia-board/attention", { context }, auth)).response;
    assert.equal((await post("ctx_live", "wrong")).status, 401);
    assert.deepEqual((await post("ctx_invalid")).payload, { status: "no_active_session" });
    const board = importableBoard();
    Object.assign(board.cards[0], { backendId: "claude", attentionId: "forged" });
    const imported = await call("POST", "/skia-board/import", { board });
    assert.equal(imported.response.payload.board.cards[0].attentionId, undefined);
    assert.deepEqual(await post("ctx_live"), { status: 200, payload: { status: "applied" } });
    const snapshot = (await call("GET", "/skia-board")).response.payload;
    assert.ok(snapshot.board.cards[0].attentionId);
    await call("POST", "/skia-board/ops", { baseRevision: snapshot.revision,
      ops: [{ type: "removeCard", cardId: "session:session-1" }] });
    assert.deepEqual((await post("ctx_live")).payload, { status: "not_on_board" });
  });
});

test("GET /skia-board returns the current snapshot", async () => {
  await withHandler(async (call) => {
    const empty = await call("GET", "/skia-board");
    assert.deepEqual(empty.response, {
      status: 200,
      payload: { initialized: false, revision: 0, origin: null, board: null },
    });
  });
});

test("import then ops then conflict over HTTP", async () => {
  await withHandler(async (call) => {
    const imported = await call("POST", "/skia-board/import", { board: importableBoard() });
    assert.equal(imported.response.status, 200);
    assert.equal(imported.response.payload.revision, 1);

    const reimported = await call("POST", "/skia-board/import", { board: importableBoard() });
    assert.equal(reimported.response.status, 409);
    assert.equal(reimported.response.payload.error, "already_initialized");
    assert.ok(reimported.response.payload.board);

    const ops = await call("POST", "/skia-board/ops", {
      baseRevision: 1,
      ops: [{ type: "addCard", card: { kind: "directory", directory: "/repo" } }],
    });
    assert.equal(ops.response.status, 200);
    assert.equal(ops.response.payload.revision, 2);
    assert.equal(ops.response.payload.board.cards.length, 2);

    const conflict = await call("POST", "/skia-board/ops", {
      baseRevision: 1,
      ops: [{ type: "tidyCards" }],
    });
    assert.equal(conflict.response.status, 409);
    assert.equal(conflict.response.payload.error, "revision_conflict");
    assert.equal(conflict.response.payload.revision, 2);
    assert.ok(conflict.response.payload.board);
  });
});

test("ops on an uninitialized board return not_initialized", async () => {
  await withHandler(async (call) => {
    const ops = await call("POST", "/skia-board/ops", {
      baseRevision: 0,
      ops: [{ type: "tidyCards" }],
    });
    assert.equal(ops.response.status, 409);
    assert.equal(ops.response.payload.error, "not_initialized");
    assert.equal(ops.response.payload.initialized, false);
  });
});

test("validation errors map to 400", async () => {
  await withHandler(async (call) => {
    const invalid = await call("POST", "/skia-board/ops", { baseRevision: -1, ops: [{ type: "tidyCards" }] });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.response.payload.error, "invalid_skia_board_request");

    const emptyImport = await call("POST", "/skia-board/import", { board: { cards: [] } });
    assert.equal(emptyImport.response.status, 400);
  });
});

test("legacy directory sync requires authentication and cannot override the drawer", async () => {
  await withHandler(async (call) => {
    const url = "/skia-board/ingest-directories";
    const stale = { directories: ["/removed"] };
    assert.equal((await call("POST", url, stale, "wrong")).response.status, 401);
    assert.equal((await call("POST", url, {})).response.status, 400);
    const { response } = await call("POST", url, stale);
    assert.deepEqual(response, { status: 200, payload: { ingestDirectories: ["/current"] } });
  });
});

test("GET validates the post-ingest body, including changes with an unchanged revision", async () => {
  let board = { initialized: true, revision: 4, origin: "same", board: { cards: [], sections: [] } };
  let sweeps = 0;
  const replies = [];
  const handler = createSkiaBoardHttpHandler({ service: { getBoard: async () => board }, ingest: { sweep: async () => { sweeps++; } },
    runnerToken: "token", parseAuthToken: () => "token", readJsonBody: async () => {},
    json: (_res, status, body, headers) => replies.push({ status, body, headers }) });
  const response = { writeHead(status, headers) { replies.push({ status, headers }); }, end() {} };
  await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session" }, headers: {} }, response, "/skia-board");
  const first = replies.pop();
  assert.equal(first.status, 200); assert.match(first.headers.etag, /^W\//);
  await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session" }, headers: { "if-none-match": first.headers.etag } }, response, "/skia-board");
  assert.equal(replies.pop().status, 304); assert.equal(sweeps, 2);
  board = { ...board, board: { cards: [{ id: "new" }], sections: [] } };
  await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session" }, headers: { "if-none-match": first.headers.etag } }, response, "/skia-board");
  const changed = replies.pop(); assert.equal(changed.status, 200); assert.notEqual(changed.headers.etag, first.headers.etag);
});
