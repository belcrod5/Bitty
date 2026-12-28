import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClientStateStore } from "../src/client-state-store.mjs";
import { createSkiaBoardIngest } from "../src/skia-board-ingest.mjs";
import { createSkiaBoardService } from "../src/skia-board-service.mjs";

function sessionsGroup(directory, sessions) {
  return {
    directory,
    sessionsById: new Map(sessions.map((session) => [
      JSON.stringify([session.backendId, session.sessionId]),
      { directory, ...session },
    ])),
  };
}

function candidate(index, backendId = "codex") {
  return {
    sessionId: `session-${index}`,
    backendId,
    updatedAt: `2026-06-${String(index).padStart(2, "0")}T00:00:00.000Z`,
    lastReadAt: "",
  };
}

async function withHarness(fn, { sessionsByDirectory = {}, resolveDirectory = (value) => value } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "skia-board-ingest-"));
  try {
    const events = [];
    const listCalls = [];
    // 部分失敗スナップショットの注入用(テスト側で書き換えられる)。
    const snapshotMeta = { partial: false, failedBackendIds: [] };
    let nowMs = 1_000_000;
    const storePath = path.join(dir, "skia_board_state.json");
    const clientState = createClientStateStore(path.join(dir, "client-state.json"));
    const service = createSkiaBoardService({
      storePath,
      broadcast: (payload) => events.push(payload),
    });
    const ingest = createSkiaBoardIngest({
      boardService: service,
      getRegisteredDirectoryPaths: clientState.getRegisteredDirectoryPaths,
      listAgentSessionsForDirectories: async (directories) => {
        listCalls.push([...directories]);
        return {
          groups: directories.map((directory) => (
            sessionsGroup(directory, sessionsByDirectory[directory] || [])
          )),
          ...(snapshotMeta.partial
            ? { partial: true, failedBackendIds: [...snapshotMeta.failedBackendIds] }
            : {}),
        };
      },
      resolveDirectory,
      now: () => new Date(nowMs),
      minSweepIntervalMs: 30_000,
    });
    await fn({
      storePath,
      clientState,
      register: (directory) => clientState.mutate({
        type: "directory.upsert",
        directory: { id: directory, path: directory, displayName: directory },
      }),
      service,
      ingest,
      events,
      listCalls,
      snapshotMeta,
      advance: (ms) => { nowMs += ms; },
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("sweep initializes an empty store with the latest six sessions as origin ingest", async () => {
  const sessions = Array.from({ length: 8 }, (_, index) => candidate(index + 1));
  await withHarness(async ({ register, service, ingest, events }) => {
    await register("/work");
    const snapshot = await ingest.sweep();

    assert.equal(snapshot.initialized, true);
    assert.equal(snapshot.origin, "ingest");
    assert.equal(snapshot.revision, 1);
    assert.equal(snapshot.board.cards.length, 6);
    // 最新6件が新しい順にグリッドへ載る。
    assert.deepEqual(
      snapshot.board.cards.map((card) => card.sessionId),
      ["session-8", "session-7", "session-6", "session-5", "session-4", "session-3"]
    );
    assert.deepEqual(snapshot.board.cards[0], {
      kind: "session",
      sessionId: "session-8",
      directory: "/work",
      backendId: "codex",
      col: 0,
      row: 0,
    });
    assert.equal(
      snapshot.board.ingestedUpdatedAtMs,
      new Date("2026-06-08T00:00:00.000Z").getTime()
    );
    assert.deepEqual(events, [{ revision: 1 }]);

    // 未編集のingest初期化はアプリからの引き継ぎ(import)で上書きできる。
    const imported = await service.importBoard({
      board: {
        cards: [{ kind: "session", sessionId: "user-session", col: 0, row: 0 }],
        sections: [],
        excludedSessionIds: [],
        ingestedUpdatedAtMs: 0,
      },
    });
    assert.equal(imported.origin, "import");
    assert.equal(imported.board.cards[0].sessionId, "user-session");
  }, { sessionsByDirectory: { "/work": sessions } });
});

test("sweep only stacks sessions newer than the watermark and respects exclusions", async () => {
  const sessionsByDirectory = {
    "/work": [candidate(1), candidate(5), candidate(9), { ...candidate(7), sessionId: "excluded" }],
  };
  await withHarness(async ({ register, service, ingest, advance }) => {
    await register("/work");
    await service.importBoard({
      board: {
        cards: [{ kind: "session", sessionId: "session-1", col: 0, row: 0 }],
        sections: [],
        excludedSessionIds: ["excluded"],
        ingestedUpdatedAtMs: new Date("2026-06-05T00:00:00.000Z").getTime(),
      },
    });

    const snapshot = await ingest.sweep({ force: true });
    // session-9 だけが空きセルへ積まれる(session-5は境界で対象外、excludedは除外)。
    assert.deepEqual(
      snapshot.board.cards.map((card) => card.sessionId),
      ["session-1", "session-9"]
    );
    assert.deepEqual(snapshot.board.cards[1], {
      kind: "session",
      sessionId: "session-9",
      directory: "/work",
      backendId: "codex",
      col: 1,
      row: 0,
    });

    // 変化が無い再スイープはrevisionを動かさない。
    advance(60_000);
    const unchanged = await ingest.sweep();
    assert.equal(unchanged.revision, snapshot.revision);
  }, { sessionsByDirectory });
});

test("sweep is throttled and skips listing when no directories are registered", async () => {
  await withHarness(async ({ register, ingest, listCalls, advance }) => {
    // 対象ディレクトリ未登録: 一覧取得は行わない。
    assert.equal(await ingest.sweep(), null);
    assert.deepEqual(listCalls, []);

    await register("/work");
    // スロットル間隔内の再実行はno-op。
    assert.equal(await ingest.sweep(), null);
    advance(30_001);
    await ingest.sweep();
    assert.deepEqual(listCalls, [["/work"]]);
  });
});

test("onTurnCompleted ingests only registered directories", async () => {
  const sessionsByDirectory = { "/work": [candidate(2)] };
  await withHarness(async ({ register, ingest, listCalls }) => {
    await register("/work");

    assert.equal(await ingest.onTurnCompleted({ ...candidate(3), directory: "/elsewhere" }), null);
    assert.equal(await ingest.onTurnCompleted({ directory: "" }), null);
    assert.deepEqual(listCalls, []);

    const snapshot = await ingest.onTurnCompleted({
      backendId: "codex",
      sessionId: "session-2",
      directory: "/work",
      completedAt: "2026-06-02T00:00:01.000Z",
    });
    assert.deepEqual(listCalls, [["/work"]]);
    assert.equal(snapshot.origin, "ingest");
    assert.deepEqual(snapshot.board.cards.map((card) => card.sessionId), ["session-2"]);
  }, { sessionsByDirectory });
});

test("only a completed turn restores its removed card, without moving or duplicating other cards", async () => {
  const sessions = [candidate(1), candidate(2), candidate(3)];
  await withHarness(async ({ register, ingest, service, events }) => {
    await register("/work");
    const initial = await ingest.sweep();
    const removed = await service.applyOps({
      baseRevision: initial.revision,
      ops: [
        { type: "removeCard", cardId: "session:session-1" },
        { type: "removeCard", cardId: "session:session-2" },
        { type: "moveCard", cardId: "session:session-3", col: 0.5, row: 0 },
      ],
    });
    sessions[0].updatedAt = candidate(9).updatedAt;
    const complete = (index) => ingest.onTurnCompleted({ ...candidate(index), directory: "/work" });
    assert.deepEqual(await ingest.sweep({ force: true }), removed);
    assert.deepEqual(await complete(3), removed);

    const restored = await complete(2);
    assert.deepEqual(restored.board.cards, [
      removed.board.cards[0],
      { kind: "session", sessionId: "session-2", backendId: "codex", directory: "/work", col: 0, row: 1 },
    ]);
    assert.deepEqual(restored.board.excludedSessionIds, ["session-1"]);
    assert.equal(restored.board.ingestedUpdatedAtMs, removed.board.ingestedUpdatedAtMs);
    assert.deepEqual(await complete(2), restored);
    assert.deepEqual(events, [{ revision: 1 }, { revision: 2 }, { revision: 3 }]);
  }, { sessionsByDirectory: { "/work": sessions } });
});

test("completion places sessions older than the watermark or missing from the index", async () => {
  const sessions = Array.from({ length: 8 }, (_, index) => candidate(index + 1));
  await withHarness(async ({ register, ingest }) => {
    await register("/work");
    const initial = await ingest.sweep();
    await ingest.onTurnCompleted({ ...candidate(1), directory: "/work" });
    const added = await ingest.onTurnCompleted({ ...candidate(9, "claude"), directory: "/work" });

    assert.deepEqual(added.board.cards.map((card) => card.sessionId), [
      "session-8", "session-7", "session-6", "session-5", "session-4", "session-3", "session-1", "session-9",
    ]);
    assert.equal(added.board.cards.at(-1).backendId, "claude");
    assert.equal(added.board.ingestedUpdatedAtMs, initial.board.ingestedUpdatedAtMs);
  }, { sessionsByDirectory: { "/work": sessions } });
});

test("a completion before the first listing preserves the initial six-session limit on recovery", async () => {
  const sessions = [];
  await withHarness(async ({ register, ingest, service }) => {
    await register("/work");
    const added = await ingest.onTurnCompleted({ ...candidate(8), directory: "/work" });
    assert.deepEqual(added.board.cards.map((card) => card.sessionId), ["session-8"]);
    assert.equal(added.board.ingestedUpdatedAtMs, 0);

    const second = await ingest.onTurnCompleted({ ...candidate(7), directory: "/work" });
    await service.applyOps({
      baseRevision: second.revision,
      ops: [{ type: "removeCard", cardId: "session:session-7" }],
    });

    sessions.push(...Array.from({ length: 8 }, (_, index) => candidate(index + 1)));
    const recovered = await ingest.sweep();
    assert.deepEqual(recovered.board.cards.map((card) => card.sessionId),
      ["session-8", "session-6", "session-5", "session-4", "session-3"]);
    assert.equal(recovered.board.ingestedUpdatedAtMs, Date.parse(candidate(8).updatedAt));
  }, { sessionsByDirectory: { "/work": sessions } });
});

test("an imported directory board limits its first listing after a completion during an outage", async () => {
  const sessions = Array.from({ length: 8 }, (_, index) => candidate(index + 1));
  await withHarness(async ({ register, ingest, service, snapshotMeta }) => {
    await register("/work");
    const directory = { kind: "directory", directory: "/work", col: 4, row: 2 };
    await service.importBoard({ board: {
      cards: [directory],
      excludedSessionIds: ["session-5"],
      ingestedUpdatedAtMs: 0,
    } });

    snapshotMeta.partial = true;
    const added = await ingest.onTurnCompleted({ ...candidate(1), directory: "/work" });
    assert.deepEqual(added.board.cards, [
      directory,
      { kind: "session", sessionId: "session-1", backendId: "codex", directory: "/work", col: 0, row: 0 },
    ]);
    assert.equal(added.board.ingestedUpdatedAtMs, 0);

    snapshotMeta.partial = false;
    const recovered = await ingest.sweep();
    assert.deepEqual(recovered.board.cards.slice(0, 2), added.board.cards);
    assert.deepEqual(recovered.board.cards.slice(2).map((card) => card.sessionId),
      ["session-8", "session-7", "session-6", "session-4", "session-3"]);
    assert.deepEqual(recovered.board.excludedSessionIds, ["session-5"]);
    assert.equal(recovered.board.ingestedUpdatedAtMs, Date.parse(candidate(8).updatedAt));
  }, { sessionsByDirectory: { "/work": sessions } });
});

test("turn completion and sweeps follow the drawer even with 100 legacy board directories", async () => {
  const sessionsByDirectory = {
    "/old": [candidate(9)],
    "/new": [candidate(2), candidate(3)],
  };
  await withHarness(async ({ storePath, register, clientState, ingest, service, listCalls }) => {
    const original = { kind: "session", sessionId: "session-1", directory: "/old", backendId: "codex", col: 2, row: 4 };
    await fs.writeFile(storePath, JSON.stringify({
      version: 1,
      origin: "import",
      revision: 7,
      ingestDirectories: ["/old", ...Array.from({ length: 99 }, (_, i) => `/work-${i}`)],
      board: {
        cards: [original],
        sections: [],
        excludedSessionIds: ["session-3"],
        ingestedUpdatedAtMs: Date.parse(candidate(1).updatedAt),
      },
    }));

    await register("/new");
    assert.equal(await ingest.onTurnCompleted({ directory: "/old" }), null);
    await ingest.onTurnCompleted({ directory: "/new" });
    const added = await service.getBoard();
    assert.deepEqual(added.board.cards.map((card) => card.sessionId), ["session-1", "session-2"]);
    assert.deepEqual(added.board.cards[0], original);
    assert.deepEqual(added.board.excludedSessionIds, ["session-3"]);
    assert.equal(added.board.ingestedUpdatedAtMs, Date.parse(candidate(2).updatedAt));
    assert.deepEqual(listCalls, [["/new"]]);

    await clientState.mutate({ type: "directory.remove", id: "/new" });
    sessionsByDirectory["/new"].push(candidate(4));
    assert.equal(await ingest.onTurnCompleted({ directory: "/new" }), null);
    assert.equal(await ingest.sweep(), null);
    assert.deepEqual(listCalls, [["/new"]]);
    assert.deepEqual(await service.getBoard(), added);

    const reloaded = createSkiaBoardService({ storePath });
    assert.deepEqual(await reloaded.getBoard(), added);
    assert.equal("ingestDirectories" in JSON.parse(await fs.readFile(storePath, "utf8")), false);
  }, { sessionsByDirectory });
});

test("the drawer and completed turn use the same canonical paths, skipping broken entries", async () => {
  let root;
  await withHarness(async ({ storePath, register, ingest, listCalls }) => {
    root = await fs.realpath(path.dirname(storePath));
    const real = path.join(root, "work");
    await fs.mkdir(real);
    await fs.symlink(real, path.join(root, "alias"));
    await register("broken");
    await register("work");
    await register(real);
    await ingest.onTurnCompleted({ directory: "alias" });
    await ingest.sweep();
    assert.deepEqual(listCalls, [[real], [real]]);
  }, { resolveDirectory: (value) => fs.realpath(path.resolve(root, value)) });
});

test("onTurnCompleted ingests across all registered directories", async () => {
  // 単一ディレクトリの候補だけでウォーターマークが前進すると他ディレクトリの
  // セッションが恒久的に取りこぼされるため、常に全登録ディレクトリを対象にする。
  const sessionsByDirectory = {
    "/work-a": [candidate(9)],
    "/work-b": [{ ...candidate(2), sessionId: "b-session" }],
  };
  await withHarness(async ({ register, ingest, listCalls }) => {
    await register("/work-a");
    await register("/work-b");

    const snapshot = await ingest.onTurnCompleted({ directory: "/work-a" });

    assert.deepEqual(listCalls, [["/work-a", "/work-b"]]);
    assert.deepEqual(
      snapshot.board.cards.map((card) => card.sessionId).sort(),
      ["b-session", "session-9"]
    );
    // ウォーターマークは全候補の最大updatedAt。
    assert.equal(
      snapshot.board.ingestedUpdatedAtMs,
      new Date("2026-06-09T00:00:00.000Z").getTime()
    );
  }, { sessionsByDirectory });
});

test("concurrent sweeps merge into a single listing", async () => {
  await withHarness(async ({ register, ingest, listCalls }) => {
    await register("/work");
    const [first, second] = await Promise.all([
      ingest.sweep({ force: true }),
      ingest.sweep({ force: true }),
    ]);
    assert.equal(listCalls.length, 1);
    assert.equal(first, second);
  }, { sessionsByDirectory: { "/work": [candidate(1)] } });
});

test("ingest failures are contained and do not reject", async () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    await withHarness(async ({ service }) => {
      const failing = createSkiaBoardIngest({
        boardService: service,
        getRegisteredDirectoryPaths: async () => ["/work"],
        listAgentSessionsForDirectories: async () => {
          throw new Error("backend not ready");
        },
        resolveDirectory: (value) => value,
        minSweepIntervalMs: 0,
      });
      assert.equal(await failing.sweep({ force: true }), null);
      assert.equal(await failing.onTurnCompleted({ directory: "/work" }), null);
      const completed = await failing.onTurnCompleted({ ...candidate(4), directory: "/work" });
      assert.deepEqual(completed.board.cards.map((card) => card.sessionId), ["session-4"]);
    });
  } finally {
    console.warn = originalWarn;
  }
});

test("partial session snapshot skips ingest so the watermark never advances past failed backends", async () => {
  // 一部Backend失敗の不完全スナップショットで取り込むと、生き残ったBackendの
  // 最大updatedAtまでウォーターマークが前進し、失敗中Backendのセッションが
  // 復旧後も「updatedAt > ウォーターマーク」を満たせず恒久スキップされる。
  const sessionsByDirectory = {
    "/work": [
      candidate(9),
      { ...candidate(3), sessionId: "claude-session", backendId: "claude" },
    ],
  };
  const warns = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warns.push(args.join(" "));
  try {
    await withHarness(async ({ register, service, ingest, snapshotMeta }) => {
      await register("/work");
      await service.importBoard({
        board: {
          cards: [{ kind: "session", sessionId: "session-1", col: 0, row: 0 }],
          sections: [],
          excludedSessionIds: [],
          ingestedUpdatedAtMs: new Date("2026-06-01T00:00:00.000Z").getTime(),
        },
      });

      // claude側が失敗した不完全スナップショット: ingest自体を見送る。
      snapshotMeta.partial = true;
      snapshotMeta.failedBackendIds = ["claude"];
      assert.equal(await ingest.sweep({ force: true }), null);
      assert.equal(await ingest.onTurnCompleted({ directory: "/work" }), null);
      const skipped = await service.getBoard();
      assert.deepEqual(skipped.board.cards.map((card) => card.sessionId), ["session-1"]);
      assert.equal(
        skipped.board.ingestedUpdatedAtMs,
        new Date("2026-06-01T00:00:00.000Z").getTime()
      );
      assert.match(
        warns.join("\n"),
        /ingest skipped: session snapshot is partial \(failed backends: claude\)/
      );

      const completed = await ingest.onTurnCompleted({ ...candidate(4), directory: "/work" });
      assert.deepEqual(completed.board.cards.map((card) => card.sessionId), ["session-1", "session-4"]);
      assert.equal(completed.board.ingestedUpdatedAtMs, skipped.board.ingestedUpdatedAtMs);

      // 復旧後の完全なスナップショットでは、claude側の古いセッションも
      // ウォーターマーク(据え置き)より新しいため取り込まれる。
      snapshotMeta.partial = false;
      snapshotMeta.failedBackendIds = [];
      const recovered = await ingest.sweep({ force: true });
      assert.deepEqual(
        recovered.board.cards.map((card) => card.sessionId).sort(),
        ["claude-session", "session-1", "session-4", "session-9"]
      );
      assert.equal(
        recovered.board.ingestedUpdatedAtMs,
        new Date("2026-06-09T00:00:00.000Z").getTime()
      );
    }, { sessionsByDirectory });
  } finally {
    console.warn = originalWarn;
  }
});
