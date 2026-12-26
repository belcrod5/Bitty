import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createSkiaBoardService,
  SkiaBoardAlreadyInitializedError,
  SkiaBoardNotInitializedError,
  SkiaBoardRevisionConflictError,
  SkiaBoardValidationError,
} from "../src/skia-board-service.mjs";

async function withTempStorePath(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "skia-board-store-"));
  try {
    await fn(path.join(dir, "skia_board_state.json"));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function importableBoard() {
  return {
    cards: [
      { kind: "session", sessionId: "session-1", col: 0, row: 0 },
      { kind: "file", rootDir: "/w", path: "a.md", col: 1, row: 0 },
    ],
    sections: [],
    excludedSessionIds: ["removed"],
    ingestedUpdatedAtMs: 1000,
    cardTextScale: 1.2,
  };
}

test("uninitialized store reports initialized: false and rejects ops", async () => {
  await withTempStorePath(async (storePath) => {
    const service = createSkiaBoardService({ storePath });
    assert.deepEqual(await service.getBoard(), {
      initialized: false,
      revision: 0,
      origin: null,
      board: null,
    });
    await assert.rejects(
      service.applyOps({ baseRevision: 0, ops: [{ type: "tidyCards" }] }),
      SkiaBoardNotInitializedError
    );
  });
});

test("import initializes the store and drops app-local fields", async () => {
  await withTempStorePath(async (storePath) => {
    const events = [];
    const service = createSkiaBoardService({ storePath, broadcast: (payload) => events.push(payload) });
    const snapshot = await service.importBoard({ board: importableBoard() });
    assert.equal(snapshot.initialized, true);
    assert.equal(snapshot.revision, 1);
    assert.equal(snapshot.origin, "import");
    assert.equal("cardTextScale" in snapshot.board, false);
    assert.deepEqual(snapshot.board.excludedSessionIds, ["removed"]);
    assert.deepEqual(events, [{ revision: 1 }]);

    // 別インスタンスで読み直しても同じ内容(永続化の検証)。
    const reloaded = createSkiaBoardService({ storePath });
    assert.deepEqual(await reloaded.getBoard(), snapshot);
  });
});

test("import rejects an empty board payload", async () => {
  await withTempStorePath(async (storePath) => {
    const service = createSkiaBoardService({ storePath });
    await assert.rejects(service.importBoard({ board: { cards: [] } }), SkiaBoardValidationError);
    await assert.rejects(service.importBoard({}), SkiaBoardValidationError);
  });
});

test("import acceptance: overwrites untouched ingest data, rejects otherwise", async () => {
  await withTempStorePath(async (storePath) => {
    const service = createSkiaBoardService({ storePath });
    // origin: "ingest" 相当のストアを直接用意する(ingest実装はStep 4)。
    await fs.mkdir(path.dirname(storePath), { recursive: true });
    await fs.writeFile(storePath, JSON.stringify({
      version: 1,
      revision: 3,
      origin: "ingest",
      userEdited: false,
      initializedAt: "2026-08-27T00:00:00.000Z",
      updatedAt: "2026-08-27T00:00:00.000Z",
      board: {
        cards: [{ kind: "session", sessionId: "auto-1", col: 0, row: 0 }],
        sections: [],
        excludedSessionIds: [],
        ingestedUpdatedAtMs: 10,
      },
    }));

    // 未編集のingest初期化は上書き受理。
    const imported = await service.importBoard({ board: importableBoard() });
    assert.equal(imported.origin, "import");
    assert.equal(imported.revision, 4);
    assert.equal(imported.board.cards[0].sessionId, "session-1");

    // import済みストアへの再importは409相当。
    await assert.rejects(
      service.importBoard({ board: importableBoard() }),
      (error) => {
        assert.ok(error instanceof SkiaBoardAlreadyInitializedError);
        assert.equal(error.snapshot.revision, 4);
        return true;
      }
    );
  });
});

test("import rejects an ingest store that has user edits", async () => {
  await withTempStorePath(async (storePath) => {
    await fs.mkdir(path.dirname(storePath), { recursive: true });
    await fs.writeFile(storePath, JSON.stringify({
      version: 1,
      revision: 5,
      origin: "ingest",
      userEdited: true,
      initializedAt: "2026-08-27T00:00:00.000Z",
      updatedAt: "2026-08-27T00:00:00.000Z",
      board: {
        cards: [{ kind: "session", sessionId: "auto-1", col: 2, row: 2 }],
        sections: [],
        excludedSessionIds: [],
        ingestedUpdatedAtMs: 10,
      },
    }));
    const service = createSkiaBoardService({ storePath });
    await assert.rejects(
      service.importBoard({ board: importableBoard() }),
      SkiaBoardAlreadyInitializedError
    );
  });
});

test("applyOps enforces the revision lock and marks user edits", async () => {
  await withTempStorePath(async (storePath) => {
    const events = [];
    const service = createSkiaBoardService({ storePath, broadcast: (payload) => events.push(payload) });
    await service.importBoard({ board: importableBoard() });

    await assert.rejects(
      service.applyOps({ baseRevision: 0, ops: [{ type: "tidyCards" }] }),
      (error) => {
        assert.ok(error instanceof SkiaBoardRevisionConflictError);
        assert.equal(error.snapshot.revision, 1);
        assert.ok(error.snapshot.board);
        return true;
      }
    );

    const moved = await service.applyOps({
      baseRevision: 1,
      ops: [
        { type: "moveCard", cardId: "session:session-1", col: 1, row: 3 },
        { type: "addCard", card: { kind: "directory", directory: "/repo" } },
      ],
    });
    assert.equal(moved.revision, 2);
    assert.equal(moved.board.cards.length, 3);
    assert.deepEqual(events, [{ revision: 1 }, { revision: 2 }]);

    // 変化しないopは revision を上げず、通知もしない。
    const unchanged = await service.applyOps({
      baseRevision: 2,
      ops: [{ type: "moveCard", cardId: "session:missing", col: 0, row: 0 }],
    });
    assert.equal(unchanged.revision, 2);
    assert.equal(events.length, 2);

    // userEdited が立ち、以後のimportは拒否される。
    const reloaded = createSkiaBoardService({ storePath });
    await assert.rejects(
      reloaded.importBoard({ board: importableBoard() }),
      SkiaBoardAlreadyInitializedError
    );
  });
});

test("applyOps validates the request shape", async () => {
  await withTempStorePath(async (storePath) => {
    const service = createSkiaBoardService({ storePath });
    await service.importBoard({ board: importableBoard() });
    await assert.rejects(service.applyOps({ ops: [{ type: "tidyCards" }] }), SkiaBoardValidationError);
    await assert.rejects(service.applyOps({ baseRevision: 1, ops: [] }), SkiaBoardValidationError);
    await assert.rejects(
      service.applyOps({ baseRevision: 1, ops: [{ type: "explode" }] }),
      SkiaBoardValidationError
    );
  });
});

test("a board emptied by ops survives a reload", async () => {
  await withTempStorePath(async (storePath) => {
    const service = createSkiaBoardService({ storePath });
    await service.importBoard({
      board: {
        cards: [{ kind: "file", rootDir: "/w", path: "a.md", col: 0, row: 0 }],
        sections: [],
        excludedSessionIds: [],
        ingestedUpdatedAtMs: 0,
      },
    });
    const emptied = await service.applyOps({
      baseRevision: 1,
      ops: [{ type: "removeCard", cardId: "file:/w\na.md" }],
    });
    assert.deepEqual(emptied.board.cards, []);

    const reloaded = createSkiaBoardService({ storePath });
    const snapshot = await reloaded.getBoard();
    assert.equal(snapshot.initialized, true);
    assert.equal(snapshot.origin, "import");
    assert.deepEqual(snapshot.board.cards, []);
  });
});

test("a persist failure fails closed for later operations", async () => {
  await withTempStorePath(async (storePath) => {
    let failWrites = false;
    const fileSystem = {
      stat: (...args) => fs.stat(...args),
      readFile: (...args) => fs.readFile(...args),
      mkdir: (...args) => fs.mkdir(...args),
      unlink: (...args) => fs.unlink(...args),
      rename: (...args) => fs.rename(...args),
      writeFile: (...args) => {
        if (failWrites) return Promise.reject(new Error("disk full"));
        return fs.writeFile(...args);
      },
    };
    const service = createSkiaBoardService({ storePath, fileSystem });
    failWrites = true;
    await assert.rejects(
      service.importBoard({ board: importableBoard() }),
      /failed to persist/
    );
    failWrites = false;
    await assert.rejects(service.getBoard(), /failed to persist/);
  });
});

test("concurrent applyOps serialize and both revisions advance", async () => {
  await withTempStorePath(async (storePath) => {
    const service = createSkiaBoardService({ storePath });
    await service.importBoard({ board: importableBoard() });
    const [first, second] = await Promise.allSettled([
      service.applyOps({
        baseRevision: 1,
        ops: [{ type: "addCard", card: { kind: "directory", directory: "/one" } }],
      }),
      service.applyOps({
        baseRevision: 1,
        ops: [{ type: "addCard", card: { kind: "directory", directory: "/two" } }],
      }),
    ]);
    assert.equal(first.status, "fulfilled");
    assert.equal(first.value.revision, 2);
    // 直列化により2本目は古いbaseRevisionとなり409相当で弾かれる。
    assert.equal(second.status, "rejected");
    assert.ok(second.reason instanceof SkiaBoardRevisionConflictError);
    assert.equal(second.reason.snapshot.revision, 2);
  });
});

test("a corrupted store fails closed instead of reinitializing", async () => {
  await withTempStorePath(async (storePath) => {
    await fs.mkdir(path.dirname(storePath), { recursive: true });
    await fs.writeFile(storePath, "{not json");
    const service = createSkiaBoardService({ storePath });
    await assert.rejects(service.getBoard(), /failed to parse/);
    await assert.rejects(service.importBoard({ board: importableBoard() }), /failed to parse/);
  });
});

test("session attention survives reload and clears only the observed signal", async () => {
  await withTempStorePath(async (storePath) => {
    const revisions = [];
    const options = { storePath, broadcast: ({ revision }) => revisions.push(revision) };
    const service = createSkiaBoardService(options);
    const board = importableBoard();
    board.cards[0].backendId = "claude";
    const ref = { backendId: "claude", nativeSessionId: "session-1" };
    const original = await service.importBoard({ board });
    assert.equal(await service.requestAttention({ ...ref, backendId: "codex" }), false);
    assert.equal(await service.requestAttention(ref), true);
    const first = (await service.getBoard()).board.cards[0].attentionId;
    assert.ok(first);
    const reloaded = createSkiaBoardService(options);
    assert.equal((await reloaded.getBoard()).board.cards[0].attentionId, first);
    await reloaded.requestAttention(ref);
    const acknowledge = (attentionId) => reloaded.applyOps({ baseRevision: 3,
      ops: [{ type: "acknowledgeAttention", attentionId }] });
    const latest = (await acknowledge(first)).board.cards[0].attentionId;
    assert.ok(latest && latest !== first);
    assert.deepEqual((await acknowledge(latest)).board, original.board);
    assert.deepEqual(revisions, [1, 2, 3, 4]);
  });
});

test("session links keep their first direction, survive reload, and follow card removal", async () => {
  await withTempStorePath(async (storePath) => {
    const service = createSkiaBoardService({ storePath });
    const { revision } = await service.importBoard({ board: importableBoard() });
    const pair = { from: "session-1", to: "qa" };
    const reverse = { from: "qa", to: "session-1" };
    const linked = await service.applyOps({ baseRevision: revision, ops: [
      { type: "addCard", card: { kind: "session", sessionId: "qa" } },
      { type: "connectSessions", ...pair },
      { type: "moveCard", cardId: "session:qa", col: 2, row: 3 },
    ] });
    assert.deepEqual(linked.board.links, [pair]);
    const reloaded = createSkiaBoardService({ storePath });
    assert.deepEqual(await reloaded.getBoard(), linked);
    assert.deepEqual(await reloaded.applyOps({ baseRevision: linked.revision, ops: [
      { type: "connectSessions", ...reverse },
    ] }), linked);

    const disconnected = await reloaded.applyOps({ baseRevision: linked.revision, ops: [
      { type: "disconnectSessions", ...reverse },
    ] });
    assert.equal(disconnected.board.links, undefined);
    assert.deepEqual(disconnected.board.cards, linked.board.cards);
    const removed = await reloaded.applyOps({ baseRevision: disconnected.revision, ops: [
      { type: "connectSessions", ...pair },
      { type: "removeCard", cardId: "session:qa" },
      { type: "addCard", card: { kind: "session", sessionId: "qa" } },
    ] });
    assert.equal(removed.board.links, undefined);
  });
});

test("invalid links are dropped on restore and rejected atomically on connect", async () => {
  await withTempStorePath(async (storePath) => {
    const service = createSkiaBoardService({ storePath });
    const board = importableBoard();
    const invalid = ["session-1", "missing", "file:/w\na.md", null, ["session-1"]]
      .map((to) => ({ from: "session-1", to }));
    const initial = await service.importBoard({ board: { ...board, links: invalid } });
    assert.equal(initial.board.links, undefined);
    for (const pair of invalid) {
      await assert.rejects(service.applyOps({ baseRevision: initial.revision, ops: [
        { type: "moveCard", cardId: "session:session-1", col: 5, row: 4 },
        { type: "connectSessions", ...pair },
      ] }), SkiaBoardValidationError);
    }
    assert.deepEqual(await service.getBoard(), initial);
  });
});
