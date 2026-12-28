import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createLlmSessionRolloutReaders } from "../src/llm-session-rollout-readers.mjs";

function createReaders() {
  return createLlmSessionRolloutReaders({
    makeApiError: (_status, _code, message) => new Error(message),
    normalizeReasoningEffort: (value) => String(value || "").trim(),
    normalizeSessionUpdatedAt: (value) => String(value || "").trim(),
    normalizeTokenCount: (value) => Number(value || 0),
    parseOpenAICodexModelRef: (value) => ({ modelRef: String(value || "") }),
    sessionMessagesPageSize: 20,
    sessionRolloutMaxReadBytes: 1024 * 1024,
    sessionSummaryHeadMaxReadBytes: 128 * 1024,
    sessionSummaryTailMaxReadBytes: 128 * 1024,
  });
}

test("forked subagent rollout marks its inherited parent range", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-subagent-rollout-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const worktree = path.join(tempDir, "child-worktree");
  const nestedWorkdir = path.join(worktree, "private_runner");
  await fs.mkdir(path.join(worktree, ".git"), { recursive: true });
  await fs.mkdir(nestedWorkdir, { recursive: true });
  const records = [
    {
      timestamp: "2026-06-22T00:00:00.000Z",
      type: "session_meta",
      payload: {
        id: "child",
        parent_thread_id: "parent",
        cwd: "/workspace/parent",
        thread_source: "subagent",
      },
    },
    { timestamp: "2026-06-22T00:00:00.001Z", type: "event_msg", payload: { type: "task_started" } },
    {
      timestamp: "2026-06-22T00:00:00.001Z",
      type: "response_item",
      payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "parent bootstrap" }] },
    },
    {
      timestamp: "2026-06-22T00:00:00.002Z",
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: "parent prompt" }] },
    },
    {
      timestamp: "2026-06-22T00:00:00.002Z",
      type: "event_msg",
      payload: { type: "user_message", message: "parent prompt" },
    },
    {
      timestamp: "2026-06-22T00:00:00.003Z",
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "parent answer" }] },
    },
    {
      timestamp: "2026-06-22T00:00:00.004Z",
      type: "response_item",
      payload: { type: "function_call", name: "exec_command", call_id: "parent-call", arguments: { cmd: "pwd" } },
    },
    { timestamp: "2026-06-22T00:00:01.000Z", type: "event_msg", payload: { type: "task_started" } },
    {
      timestamp: "2026-06-22T00:00:01.001Z",
      type: "response_item",
      payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "subagent bootstrap" }] },
    },
    { timestamp: "2026-06-22T00:00:01.001Z", type: "inter_agent_communication", payload: {} },
    {
      timestamp: "2026-06-22T00:00:01.002Z",
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "exec",
        input: `const r = await tools.exec_command({cmd:"pwd",workdir:"${tempDir}"});`,
      },
    },
    {
      timestamp: "2026-06-22T00:00:01.003Z",
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "exec",
        input: `const r = await tools.exec_command({cmd:"pwd",workdir:"${nestedWorkdir}"});`,
      },
    },
    {
      timestamp: "2026-06-22T00:00:01.004Z",
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "exec",
        input: `const r = await tools.exec_command({"cmd":"pwd","workdir":"${worktree}"});`,
      },
    },
    {
      timestamp: "2026-06-22T00:00:01.005Z",
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "exec",
        input: `const r = await tools.exec_command({cmd:"pwd",workdir:"${tempDir}"});`,
      },
    },
    {
      timestamp: "2026-06-22T00:00:01.006Z",
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "exec",
        input: `const r = await tools.exec_command({cmd:"pwd",workdir:"${tempDir}"});`,
      },
    },
    {
      timestamp: "2026-06-22T00:00:02.000Z",
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "child answer" }] },
    },
  ];
  await fs.writeFile(filePath, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);

  const result = await createReaders().readSessionMessagesFromRolloutFile(filePath, { limit: null });

  assert.equal(result.isSubagent, true);
  assert.equal(result.parentSessionId, "parent");
  assert.equal(result.workingDirectory, worktree);
  assert.deepEqual(result.messages.map((message) => ({
    content: message.content,
    inheritedFromParent: message.inheritedFromParent === true,
  })), [
    { content: "parent bootstrap", inheritedFromParent: true },
    { content: "parent prompt", inheritedFromParent: true },
    { content: "parent answer", inheritedFromParent: true },
    { content: "", inheritedFromParent: true },
    { content: "subagent bootstrap", inheritedFromParent: false },
    { content: "", inheritedFromParent: false },
    { content: "", inheritedFromParent: false },
    { content: "", inheritedFromParent: false },
    { content: "", inheritedFromParent: false },
    { content: "", inheritedFromParent: false },
    { content: "child answer", inheritedFromParent: false },
  ]);
});

function messageRecord(index, role = index % 2 ? "assistant" : "user") {
  return {
    timestamp: `2026-07-01T00:00:${String(index).padStart(2, "0")}.000Z`,
    type: "response_item",
    payload: {
      type: "message",
      id: `msg-${index}`,
      role,
      content: [{ type: role === "assistant" ? "output_text" : "input_text", text: `message-${index}` }],
    },
  };
}

function messageSequence(count, start = 1) {
  return Array.from({ length: count }, (_, offset) => messageRecord(start + offset)).flatMap((record) => {
    if (record.payload.role !== "user") return [record];
    return [
      record,
      {
        timestamp: record.timestamp,
        type: "event_msg",
        payload: { type: "user_message", message: record.payload.content[0].text },
      },
    ];
  });
}

function tokenRecord(index, totalOutput, lastOutput) {
  return {
    timestamp: `2026-07-01T00:01:${String(index).padStart(2, "0")}.000Z`,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { output_tokens: totalOutput },
        last_token_usage: { output_tokens: lastOutput },
      },
    },
  };
}

test("uses the latest turn metadata in a rollout with CRLF, blank lines and large tool output", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-turn-meta-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "rollout.jsonl");
  const records = [
    { type: "turn_context", payload: { model: "old", effort: "low" } },
    { type: "response_item", payload: { output: "x".repeat(512 * 1024) } },
    { type: "turn_context", payload: { model: "latest", effort: "high" } },
  ];
  await fs.writeFile(file, records.map(JSON.stringify).join("\r\n\r\n  \r\n") + "\r\n");
  assert.deepEqual(await createReaders().readSessionMetaFromRolloutFile(file), {
    modelRef: "latest", reasoningEffort: "high",
  });
});

test("finds the latest context usage across a long tool result without exceeding the search limit", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-context-usage-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "rollout.jsonl");
  const usage = (tokens) => JSON.stringify({
    type: "event_msg",
    payload: { type: "token_count", info: { model_context_window: 1000, last_token_usage: { total_tokens: tokens } } },
  });
  const output = JSON.stringify({ type: "response_item", payload: { output: "x".repeat(80 * 1024) } });
  await fs.writeFile(file, [usage(10), usage(20), output, ""].join("\n"));
  const readers = createReaders();
  assert.equal(await readers.readSessionContextUsageFromRolloutFile(file, { maxBytes: 32 * 1024 }), null);
  assert.equal((await readers.readSessionContextUsageFromRolloutFile(file)).totalTokens, 20);
  await fs.appendFile(file, usage(30));
  assert.equal((await readers.readSessionContextUsageFromRolloutFile(file)).totalTokens, 30);
});

test("restores measured turn output only on each final assistant message", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-output-usage-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-usage" } },
    messageRecord(2, "user"),
    { timestamp: "2026-07-01T00:00:02.000Z", type: "event_msg", payload: { type: "user_message", message: "message-2" } },
    messageRecord(3, "assistant"),
    tokenRecord(3, 100, 100),
    messageRecord(5, "assistant"),
    tokenRecord(5, 180, 80),
    messageRecord(6, "user"),
    { timestamp: "2026-07-01T00:00:06.000Z", type: "event_msg", payload: { type: "user_message", message: "message-6" } },
    messageRecord(7, "assistant"),
    tokenRecord(7, 380, 200),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const result = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-usage",
    limit: 20,
  });

  assert.deepEqual(result.messages.map(({ content, outputTokens }) => ({ content, outputTokens })), [
    { content: "message-2", outputTokens: undefined },
    { content: "message-3", outputTokens: undefined },
    { content: "message-5", outputTokens: 180 },
    { content: "message-6", outputTokens: undefined },
    { content: "message-7", outputTokens: 200 },
  ]);
});

test("returns the completed assistant again when a token record arrives in a history delta", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-output-delta-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-usage-delta" } },
    messageRecord(2, "user"),
    { timestamp: "2026-07-01T00:00:02.000Z", type: "event_msg", payload: { type: "user_message", message: "message-2" } },
    messageRecord(3, "assistant"),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);
  const readers = createReaders();
  const initial = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-usage-delta",
    limit: 20,
  });
  await fs.appendFile(filePath, `${JSON.stringify(tokenRecord(4, 24, 24))}\n`);

  const delta = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-usage-delta",
    limit: 20,
    sinceCursor: initial.latestCursor,
  });

  assert.deepEqual(delta.messages.map(({ content, outputTokens }) => ({ content, outputTokens })), [
    { content: "message-3", outputTokens: 24 },
  ]);
});

test("finds turn usage when the user message is older than the visible page", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-long-turn-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-long-turn" } },
    messageRecord(1, "user"),
    { timestamp: "2026-07-01T00:00:01.000Z", type: "event_msg", payload: { type: "user_message", message: "message-1" } },
    ...Array.from({ length: 25 }, (_, index) => messageRecord(index + 2, "assistant")),
    tokenRecord(30, 75, 75),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const result = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-long-turn",
    limit: 20,
  });

  assert.equal(result.messages.length, 20);
  assert.equal(result.messages.at(-1)?.content, "message-26");
  assert.equal(result.messages.at(-1)?.outputTokens, 75);
  assert.equal(result.messages.slice(0, -1).every((message) => message.outputTokens === undefined), true);
});

test("reads twenty visible rows at a time with an opaque backward cursor", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-page-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    ...messageSequence(45),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);
  const readers = createReaders();

  const newest = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
  });
  const middle = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
    cursor: newest.olderCursor,
  });
  const oldest = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
    cursor: middle.olderCursor,
  });

  assert.deepEqual(newest.messages.map((item) => item.content), Array.from({ length: 20 }, (_, i) => `message-${i + 26}`));
  assert.deepEqual(middle.messages.map((item) => item.content), Array.from({ length: 20 }, (_, i) => `message-${i + 6}`));
  assert.deepEqual(oldest.messages.map((item) => item.content), Array.from({ length: 5 }, (_, i) => `message-${i + 1}`));
  assert.equal(oldest.olderCursor, null);
  assert.deepEqual(newest.messages.map((item) => item.itemId), Array.from({ length: 20 }, (_, i) => `msg-${i + 26}`));
});

test("returns unpaired Codex messages without modifying their bodies or misclassifying user text", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-internal-context-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "goal-1",
        content: [{ type: "input_text", text: '<codex_internal_context source="goal">goal body</codex_internal_context>' }],
      },
    },
    { timestamp: "2026-07-01T00:00:01.250Z", type: "world_state", payload: {} },
    {
      timestamp: "2026-07-01T00:00:01.500Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "user-1",
        content: [{ type: "input_text", text: "<foo>user supplied</foo>" }],
      },
    },
    {
      timestamp: "2026-07-01T00:00:01.500Z",
      type: "event_msg",
      payload: { type: "user_message", message: "<foo>user supplied</foo>" },
    },
    {
      timestamp: "2026-07-01T00:00:01.750Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "environment-1",
        content: [{ type: "input_text", text: "<environment_context>environment body</environment_context>" }],
      },
    },
    { timestamp: "2026-07-01T00:00:01.800Z", type: "world_state", payload: {} },
    {
      timestamp: "2026-07-01T00:00:01.875Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "bootstrap-1",
        content: [
          { type: "input_text", text: "<recommended_plugins>plugins body</recommended_plugins>" },
          { type: "input_text", text: "# AGENTS.md instructions for /workspace\n\n<INSTRUCTIONS>rules</INSTRUCTIONS>" },
          { type: "input_text", text: "<environment_context>environment body</environment_context>" },
        ],
      },
    },
    { timestamp: "2026-07-01T00:00:01.900Z", type: "world_state", payload: {} },
    messageRecord(2, "assistant"),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const page = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 10,
  });

  assert.deepEqual(page.messages.map((item) => ({
    role: item.role,
    content: item.content,
    kind: item.kind,
    itemId: item.itemId,
  })), [
    {
      role: "assistant",
      content: '<codex_internal_context source="goal">goal body</codex_internal_context>',
      kind: "unclassified_context",
      itemId: "goal-1",
    },
    {
      role: "user",
      content: "<foo>user supplied</foo>",
      kind: undefined,
      itemId: "user-1",
    },
    {
      role: "assistant",
      content: "<environment_context>environment body</environment_context>",
      kind: "unclassified_context",
      itemId: "environment-1",
    },
    {
      role: "assistant",
      content: "<recommended_plugins>plugins body</recommended_plugins>\n\n# AGENTS.md instructions for /workspace\n\n<INSTRUCTIONS>rules</INSTRUCTIONS>\n\n<environment_context>environment body</environment_context>",
      kind: "unclassified_context",
      itemId: "bootstrap-1",
    },
    { role: "assistant", content: "message-2", kind: undefined, itemId: "msg-2" },
  ]);
});

test("shows an unmatched user response at EOF as unclassified without modifying its body", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-writing-user-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "user-writing",
        content: [{ type: "input_text", text: "<foo>still writing</foo>" }],
      },
    },
  ];
  await fs.writeFile(filePath, records.map(JSON.stringify).join("\n"));

  const page = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
  });

  assert.deepEqual(page.messages.map((item) => ({
    role: item.role,
    content: item.content,
    kind: item.kind,
  })), [
    { role: "assistant", content: "<foo>still writing</foo>", kind: "unclassified_context" },
  ]);
});

test("pairs user response and event in either order across non-message records", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-pair-order-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: "event first" },
    },
    { timestamp: "2026-07-01T00:00:01.100Z", type: "world_state", payload: {} },
    {
      timestamp: "2026-07-01T00:00:01.200Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "event-first-response",
        content: [{ type: "input_text", text: "event first" }],
      },
    },
    {
      timestamp: "2026-07-01T00:00:02.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "response-first-response",
        content: [{ type: "input_text", text: "response first" }],
      },
    },
    { timestamp: "2026-07-01T00:00:02.100Z", type: "world_state", payload: {} },
    {
      timestamp: "2026-07-01T00:00:02.200Z",
      type: "event_msg",
      payload: { type: "user_message", message: "response first" },
    },
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const page = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
  });

  assert.deepEqual(page.messages.map((item) => ({
    role: item.role,
    content: item.content,
    kind: item.kind,
    itemId: item.itemId,
  })), [
    { role: "user", content: "event first", kind: undefined, itemId: "event-first-response" },
    { role: "user", content: "response first", kind: undefined, itemId: "response-first-response" },
  ]);
});

test("keeps both records visible when another visible message makes a pair ambiguous", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-ambiguous-pair-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "ambiguous-response",
        content: [{ type: "input_text", text: "same body" }],
      },
    },
    messageRecord(2, "assistant"),
    {
      timestamp: "2026-07-01T00:00:03.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: "same body" },
    },
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const page = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
  });

  assert.deepEqual(page.messages.map((item) => ({
    role: item.role,
    content: item.content,
    kind: item.kind,
  })), [
    { role: "assistant", content: "same body", kind: "unclassified_context" },
    { role: "assistant", content: "message-2", kind: undefined },
    { role: "user", content: "same body", kind: undefined },
  ]);
});

test("does not lose an event-only user message across a page boundary", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-event-only-page-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    ...Array.from({ length: 10 }, (_, index) => messageRecord(index + 1, "assistant")),
    {
      timestamp: "2026-07-01T00:00:11.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: "event only" },
    },
    ...Array.from({ length: 20 }, (_, index) => messageRecord(index + 12, "assistant")),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);
  const readers = createReaders();

  const newest = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
  });
  const older = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
    cursor: newest.olderCursor,
  });
  const combined = [...older.messages, ...newest.messages];

  assert.equal(combined.filter((item) => item.content === "event only").length, 1);
  assert.equal(combined.find((item) => item.content === "event only")?.role, "user");
});

test("keeps a reversed non-adjacent pair intact at a page boundary", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-pair-page-boundary-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    ...Array.from({ length: 5 }, (_, index) => messageRecord(index + 1, "assistant")),
    {
      timestamp: "2026-07-01T00:00:06.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: "boundary pair" },
    },
    { timestamp: "2026-07-01T00:00:06.100Z", type: "world_state", payload: {} },
    {
      timestamp: "2026-07-01T00:00:06.200Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        id: "boundary-response",
        content: [{ type: "input_text", text: "boundary pair" }],
      },
    },
    ...Array.from({ length: 20 }, (_, index) => messageRecord(index + 7, "assistant")),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);
  const readers = createReaders();

  const newest = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
  });
  const older = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
    cursor: newest.olderCursor,
  });
  const combined = [...older.messages, ...newest.messages];

  assert.deepEqual(combined.filter((item) => item.content === "boundary pair").map((item) => ({
    role: item.role,
    kind: item.kind,
    itemId: item.itemId,
  })), [
    { role: "user", kind: undefined, itemId: "boundary-response" },
  ]);
});

test("prefers a historical user_message event when both rollout forms exist", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-summary-user-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "<environment_context>internal</environment_context>" }],
        internal_chat_message_metadata_passthrough: {
          content_item_kinds: ["environments.environment_context"],
        },
      },
    },
    { timestamp: "2026-07-01T00:00:01.250Z", type: "world_state", payload: {} },
    {
      timestamp: "2026-07-01T00:00:02.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "response-item prompt" }],
        internal_chat_message_metadata_passthrough: {
          content_item_kinds: ["user.text"],
        },
      },
    },
    {
      timestamp: "2026-07-01T00:00:02.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: "actual prompt" },
    },
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const summary = await createReaders().readCliSessionSummaryFromRolloutFile(filePath);

  assert.equal(summary.firstUserMessage, "actual prompt");
});

test("uses the user.text response item when paginated rollouts omit user_message events", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-summary-response-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "response_item",
      payload: {
        type: "message",
        id: "internal-context",
        role: "user",
        content: [{ type: "input_text", text: "<environment_context>internal</environment_context>" }],
        internal_chat_message_metadata_passthrough: {
          content_item_kinds: ["agents_md.instructions", "environments.environment_context"],
        },
      },
    },
    {
      timestamp: "2026-07-01T00:00:02.000Z",
      type: "response_item",
      payload: {
        type: "message",
        id: "actual-prompt",
        role: "user",
        content: [{ type: "input_text", text: "actual prompt" }],
        internal_chat_message_metadata_passthrough: {
          content_item_kinds: ["user.text"],
        },
      },
    },
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const summary = await createReaders().readCliSessionSummaryFromRolloutFile(filePath);
  const history = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
  });

  assert.equal(summary.firstUserMessage, "actual prompt");
  assert.deepEqual(history.messages.map((message) => ({
    itemId: message.itemId,
    role: message.role,
    kind: message.kind,
    content: message.content,
  })), [
    {
      itemId: "internal-context",
      role: "assistant",
      kind: "unclassified_context",
      content: "<environment_context>internal</environment_context>",
    },
    {
      itemId: "actual-prompt",
      role: "user",
      kind: undefined,
      content: "actual prompt",
    },
  ]);
});

test("keeps an issued older cursor valid after the rollout is appended", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-append-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    ...messageSequence(12),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);
  const readers = createReaders();
  const newest = await readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "thread-1", limit: 10 });
  await fs.appendFile(filePath, `${JSON.stringify(messageRecord(30))}\n`);

  const older = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 10,
    cursor: newest.olderCursor,
  });
  assert.deepEqual(older.messages.map((item) => item.content), ["message-1", "message-2"]);
});

test("does not advertise an older page when exactly twenty visible rows exist", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-exact-page-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    ...messageSequence(20),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const page = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 20,
  });

  assert.equal(page.messages.length, 20);
  assert.equal(page.olderCursor, null);
});

test("returns command rows without returning command output bodies", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-command-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const hugeOutput = "x".repeat(400 * 1024);
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    messageRecord(1, "user"),
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: "message-1" },
    },
    {
      timestamp: "2026-07-01T00:00:02.000Z",
      type: "response_item",
      payload: { type: "function_call", name: "exec_command", call_id: "call-1", arguments: { cmd: "npm test" } },
    },
    {
      timestamp: "2026-07-01T00:00:03.000Z",
      type: "response_item",
      payload: { output: hugeOutput, call_id: "call-1", type: "function_call_output" },
    },
    messageRecord(4, "assistant"),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);
  const originalParse = JSON.parse;
  JSON.parse = (value, ...args) => {
    assert.ok(String(value).length < 300 * 1024, "oversized output must not be passed to JSON.parse");
    return originalParse(value, ...args);
  };
  t.after(() => { JSON.parse = originalParse; });

  const page = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 10,
  });
  const command = page.messages.find((item) => item.commandExecution);
  assert.deepEqual(command?.commandExecution, {
    command: "npm test",
    status: "completed",
    exitCode: null,
  });
  assert.equal(JSON.stringify(page).includes(hugeOutput.slice(0, 100)), false);
  assert.equal(page.diagnostics.oversizedLineCount, 1);
});

test("shows a placeholder instead of silently dropping an oversized message", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-oversized-message-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const hugeMessage = "x".repeat(300 * 1024);
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "response_item",
      payload: {
        type: "message",
        id: "huge-message",
        role: "user",
        content: [{ type: "input_text", text: hugeMessage }],
      },
    },
    {
      timestamp: "2026-07-01T00:00:01.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: hugeMessage },
    },
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const page = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "thread-1",
    limit: 10,
  });

  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0].role, "assistant");
  assert.equal(page.messages[0].kind, "unclassified_context");
  assert.match(page.messages[0].content, /大きな履歴メッセージ/);
  assert.equal(page.messages[0].content.includes("x".repeat(100)), false);
  assert.equal(page.diagnostics.oversizedMessageCount, 2);
});

test("rejects a cursor for another session or a replaced rollout", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-stale-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    { timestamp: "2026-07-01T00:00:00.000Z", type: "session_meta", payload: { id: "thread-1" } },
    ...messageSequence(12),
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);
  const readers = createReaders();
  const page = await readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "thread-1", limit: 10 });
  await assert.rejects(
    readers.readSessionMessagesFromRolloutFile(filePath, {
      sessionId: "thread-2",
      limit: 10,
      cursor: page.olderCursor,
    }),
    /履歴カーソルが無効/
  );
  const replacement = path.join(tempDir, "replacement.jsonl");
  await fs.writeFile(replacement, `${records.map(JSON.stringify).join("\n")}\n`);
  await fs.rename(replacement, filePath);
  await assert.rejects(
    readers.readSessionMessagesFromRolloutFile(filePath, {
      sessionId: "thread-1",
      limit: 10,
      cursor: page.olderCursor,
    }),
    /履歴が更新された/
  );
});

test("fresh subagent rollout does not mark child messages as inherited", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-fresh-subagent-rollout-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    {
      timestamp: "2026-06-22T00:00:00.000Z",
      type: "session_meta",
      payload: { id: "child", parent_thread_id: "parent", thread_source: "subagent" },
    },
    { timestamp: "2026-06-22T00:00:00.001Z", type: "event_msg", payload: { type: "task_started" } },
    {
      timestamp: "2026-06-22T00:00:00.002Z",
      type: "response_item",
      payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "bootstrap" }] },
    },
    { timestamp: "2026-06-22T00:00:00.003Z", type: "inter_agent_communication", payload: {} },
    {
      timestamp: "2026-06-22T00:00:00.004Z",
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: "child task" }] },
    },
    {
      timestamp: "2026-06-22T00:00:00.004Z",
      type: "event_msg",
      payload: { type: "user_message", message: "child task" },
    },
    {
      timestamp: "2026-06-22T00:00:00.005Z",
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "child answer" }] },
    },
  ];
  await fs.writeFile(filePath, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);

  const result = await createReaders().readSessionMessagesFromRolloutFile(filePath, { limit: null });

  assert.deepEqual(result.messages.map((message) => ({
    content: message.content,
    inheritedFromParent: message.inheritedFromParent === true,
  })), [
    { content: "bootstrap", inheritedFromParent: false },
    { content: "child task", inheritedFromParent: false },
    { content: "child answer", inheritedFromParent: false },
  ]);
});

test("finds a subagent child boundary beyond the old bounded head window", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-deep-subagent-boundary-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl");
  const records = [
    {
      timestamp: "2026-06-22T00:00:00.000Z",
      type: "session_meta",
      payload: { id: "child", parent_thread_id: "parent", thread_source: "subagent" },
    },
    { timestamp: "2026-06-22T00:00:00.001Z", type: "event_msg", payload: { type: "task_started" } },
    {
      timestamp: "2026-06-22T00:00:00.002Z",
      type: "response_item",
      payload: { type: "message", id: "parent", role: "user", content: [{ type: "input_text", text: "parent" }] },
    },
    ...Array.from({ length: 70 }, (_, index) => ({
      timestamp: `2026-06-22T00:00:00.${String(index + 10).padStart(3, "0")}Z`,
      type: "event_msg",
      payload: { type: "reasoning", text: "x".repeat(20 * 1024) },
    })),
    { timestamp: "2026-06-22T00:00:01.000Z", type: "event_msg", payload: { type: "task_started" } },
    {
      timestamp: "2026-06-22T00:00:01.001Z",
      type: "response_item",
      payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "bootstrap" }] },
    },
    { timestamp: "2026-06-22T00:00:01.001Z", type: "inter_agent_communication", payload: {} },
    {
      timestamp: "2026-06-22T00:00:01.002Z",
      type: "response_item",
      payload: { type: "message", id: "child-message", role: "assistant", content: [{ type: "output_text", text: "child" }] },
    },
  ];
  await fs.writeFile(filePath, `${records.map(JSON.stringify).join("\n")}\n`);

  const page = await createReaders().readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "child",
    limit: 10,
  });

  assert.deepEqual(page.messages.map((item) => ({ content: item.content, inherited: item.inheritedFromParent === true })), [
    { content: "parent", inherited: true },
    { content: "bootstrap", inherited: false },
    { content: "child", inherited: false },
  ]);
});

test("reads archived summaries and paged history without changing source bytes or cursor identity", async (t) => {
  const { zstdCompressSync } = await import("node:zlib");
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-rollout-archive-"));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const filePath = path.join(tempDir, "rollout.jsonl.zst");
  const records = [
    { type: "session_meta", payload: { id: "archived", model_ref: "gpt-test", reasoning_effort: "high" } },
    ...messageSequence(25),
  ];
  const compressed = zstdCompressSync(Buffer.from(`${records.map(JSON.stringify).join("\n")}\n`));
  await fs.writeFile(filePath, compressed);
  const readers = createReaders();
  const summary = await readers.readCliSessionSummaryFromRolloutFile(filePath);
  assert.equal(summary.modelRef, "gpt-test");
  assert.equal(summary.reasoningEffort, "high");
  assert.ok(summary.firstUserMessage);
  const newest = await readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "archived", limit: 20 });
  const older = await readers.readSessionMessagesFromRolloutFile(filePath, {
    sessionId: "archived", limit: 20, cursor: newest.olderCursor,
  });
  assert.equal(newest.messages.length, 20);
  assert.equal(older.messages.length, 5);
  assert.equal(older.olderCursor, null);
  const stat = await fs.stat(filePath);
  const cursor = JSON.parse(Buffer.from(newest.latestCursor, "base64url").toString());
  assert.equal(cursor.ino, String(stat.ino));
  assert.deepEqual(await fs.readFile(filePath), compressed);
  assert.deepEqual(await fs.readdir(tempDir), ["rollout.jsonl.zst"]);
});

test("compound archive history expands once and keeps cursors reusable across reads", async (t) => {
  const { withLlmSessionRollout } = await import("../src/llm-session-rollout-file.mjs");
  const { zstdCompressSync } = await import("node:zlib");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-history-compound-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "rollout.jsonl.zst");
  await fs.writeFile(file, zstdCompressSync(Buffer.from([
    { type: "session_meta", payload: { id: "archive", model_ref: "gpt-test" } },
    ...messageSequence(25),
  ].map(JSON.stringify).join("\n") + "\n")));
  const readers = createReaders();
  const mkdtemp = fs.mkdtemp;
  let expansions = 0;
  fs.mkdtemp = async (...args) => { expansions += 1; return mkdtemp(...args); };
  let newest;
  try {
    [newest] = await withLlmSessionRollout(file, (readablePath, sourceStat) => Promise.all([
      readers.readSessionMessagesFromRolloutFile(readablePath, { sessionId: "archive", limit: 20 }, sourceStat),
      readers.readSessionContextUsageFromRolloutFile(readablePath),
      readers.readSessionMetaFromRolloutFile(readablePath),
    ]));
    assert.equal(expansions, 1);
  } finally { fs.mkdtemp = mkdtemp; }
  const older = await withLlmSessionRollout(file, (readablePath, sourceStat) => (
    readers.readSessionMessagesFromRolloutFile(readablePath, {
      sessionId: "archive", limit: 20, cursor: newest.olderCursor,
    }, sourceStat)
  ));
  assert.equal(older.messages.length, 5);
});

for (const paired of [false, true]) test(`async questions survive saved rollout history and message pairing (paired=${paired})`, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-async-questions-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "rollout.jsonl");
  const questions = [{ title: "Which?", options: ["A", "B"] }, { title: "Anything else?" }];
  const records = [
    { type: "session_meta", payload: { id: "questions", cwd: directory } },
    ...(paired ? [{ type: "response_item", payload: { type: "message", id: "async-question", role: "assistant",
      content: [{ type: "output_text", text: "Which?" }] } }] : []),
    { type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", id: "async-question",
      content: [{ type: "Text", text: "Which?" }], delivery: "async", questions } } },
    { type: "response_item", payload: { type: "message", id: "plain", role: "assistant",
      content: [{ type: "output_text", text: "Just text: A or B?" }] } },
  ];
  await fs.writeFile(filePath, records.map((record) => JSON.stringify({ timestamp: "2026-12-06T00:00:00Z", ...record })).join("\n") + "\n");
  const readers = createReaders();
  const page = await readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "questions", limit: 20 });
  assert.equal(page.messages.length, 2);
  assert.deepEqual(page.messages[0].questions, questions);
  assert.equal(page.messages[0].itemId, "async-question");
  assert.equal(page.messages[1].questions, undefined);
  const reopened = await readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "questions", limit: 20 });
  assert.deepEqual(reopened.messages, page.messages);
});

test("a question reply resolves the previous response id when the cursor splits the pair", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-answer-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "rollout.jsonl");
  const line = (type, payload) => JSON.stringify({ timestamp: "2026-12-06T00:00:00Z", type, payload }) + "\n";
  await fs.writeFile(filePath, line("session_meta", { id: "questions", cwd: directory })
    + line("response_item", { type: "message", id: "msg_answer", role: "user", content: [{ type: "input_text", text: "Yes" }],
      internal_chat_message_metadata_passthrough: { content_item_kinds: ["user.text"] } }));
  const readers = createReaders();
  const read = (sinceCursor) => readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "questions", limit: 20, sinceCursor });
  const initial = await read();
  const item = { type: "UserMessage", id: "live-answer", client_id: "bitty-reply:1", content: [{ type: "text", text: "Yes" }] };
  await fs.appendFile(filePath, line("event_msg", { type: "item_completed", item })
    + line("event_msg", { type: "item_completed", item: { ...item, client_id: null, id: "unrelated" } }));
  const delta = await read(initial.latestCursor);
  assert.equal(delta.messages.length, 1);
  assert.equal(delta.messages[0].replacesItemId, "msg_answer");
  assert.equal(delta.messages[0].itemId, "live-answer");
  assert.deepEqual((await read()).messages.map(({ itemId, role, content }) => [itemId, role, content]), [["live-answer", "user", "Yes"]]);
});

for (const eventFirst of [false, true]) test(`async question metadata crosses a saved delta cursor (eventFirst=${eventFirst})`, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-question-delta-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "rollout.jsonl");
  const questions = [{ title: "Which?", options: ["A", "B"] }];
  const response = { type: "response_item", payload: { type: "message", id: "question", role: "assistant", content: [{ type: "output_text", text: "Which?" }] } };
  const event = { type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", id: "question", content: [{ type: "Text", text: "Which?" }], questions } } };
  const line = (record) => JSON.stringify({ timestamp: "2026-12-06T00:00:00Z", ...record }) + "\n";
  await fs.writeFile(filePath, line({ type: "session_meta", payload: { id: "questions", cwd: directory } }) + line(eventFirst ? event : response));
  const readers = createReaders();
  const first = await readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "questions", limit: 20 });
  await fs.appendFile(filePath, line(eventFirst ? response : event));
  const delta = await readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "questions", limit: 20, sinceCursor: first.latestCursor });
  assert.equal(delta.messages.length, 1);
  assert.deepEqual(delta.messages[0].questions, questions);
  const full = await readers.readSessionMessagesFromRolloutFile(filePath, { sessionId: "questions", limit: 20 });
  assert.equal(full.messages.length, 1);
  assert.deepEqual(full.messages[0].questions, questions);
});
