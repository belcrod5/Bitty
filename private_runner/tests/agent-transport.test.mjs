import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { createAgentHttpHandler, createAgentWsConnection } from "../src/agent/agent-transport.mjs";

function response() {
  return { statusCode: 0, payload: null };
}

function json(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.payload = payload;
}

test("agent HTTP status keeps authentication and provider details in the service", async () => {
  const service = {
    getStatuses: async () => [{ backendId: "codex", available: true, readiness: { ready: false } }],
  };
  const handler = createAgentHttpHandler({
    service,
    runnerToken: "test-token",
    parseAuthToken: (req) => req.token || "",
    json,
    normalizeSessionListLimit: (value) => Number(value || 20),
    normalizeSessionMessagesLimit: (value) => Number(value || 20),
  });
  const reqUrl = new URL("http://runner.test/agent/backends/status");
  const unauthorized = response();
  assert.equal(await handler({ method: "GET" }, unauthorized, reqUrl, reqUrl.pathname), true);
  assert.equal(unauthorized.statusCode, 401);

  const authorized = response();
  assert.equal(await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" }, token: "test-token" }, authorized, reqUrl, reqUrl.pathname), true);
  assert.equal(authorized.statusCode, 200);
  assert.equal(authorized.payload.protocolVersion, 2);
  assert.equal(authorized.payload.backends[0].backendId, "codex");
});

test("agent HTTP history passes a neutral session reference with its authenticated owner", async () => {
  let received;
  const service = {
    async readHistory(options, context) {
      received = { options, context };
      return { items: [], olderCursor: null };
    },
  };
  const handler = createAgentHttpHandler({
    service,
    runnerToken: "test-token",
    parseAuthToken: (req) => req.token || "",
    json,
    normalizeSessionListLimit: (value) => Number(value || 20),
    normalizeSessionMessagesLimit: (value) => Number(value || 20),
  });
  const reqUrl = new URL("http://runner.test/agent/session-history?backendId=codex&sessionId=thread-1&limit=7");
  const res = response();
  await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" }, token: "test-token" }, res, reqUrl, reqUrl.pathname);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(received.options.sessionRef, { backendId: "codex", nativeSessionId: "thread-1" });
  assert.equal(received.options.limit, 7);
  assert.deepEqual(received.context, { subjectId: "runner-token" });
});

test("agent session lists carry the authenticated owner on both transports", async () => {
  const received = [];
  const service = {
    async listSessions(options, context) {
      received.push({ options, context });
      return { sessions: [{ sessionRef: { backendId: "codex", nativeSessionId: "thread-1" }, title: "テスト①" }] };
    },
  };
  const handler = createAgentHttpHandler({
    service,
    runnerToken: "test-token",
    parseAuthToken: (req) => req.token || "",
    json,
    normalizeSessionListLimit: (value) => Number(value || 20),
    normalizeSessionMessagesLimit: (value) => Number(value || 20),
  });
  const reqUrl = new URL("http://runner.test/agent/sessions?backendId=all&cwd=/workspace");
  const res = response();
  await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" }, token: "test-token" }, res, reqUrl, reqUrl.pathname);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(received[0].context, { subjectId: "runner-token" });
  assert.equal(res.payload.sessions[0].title, "テスト①");

  const sent = [];
  const connection = createAgentWsConnection({
    service,
    ws: {},
    subjectId: "subject",
    workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });
  assert.equal(connection.handleMessage({
    channel: "agent",
    op: "sessions.list",
    requestId: "request-1",
    payload: { backendId: "all", cwd: "/workspace" },
  }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(received[1].context, { subjectId: "subject" });
  assert.equal(sent.at(-1).op, "sessions.list.result");
  assert.equal(sent.at(-1).payload.sessions[0].title, "テスト①");
});

test("agent WebSocket active count forwards the authenticated owner without caller directory scope", async () => {
  let received;
  const sent = [];
  const connection = createAgentWsConnection({
    service: { async countActiveSessions(options, context) {
      received = { options, context };
      return { count: 2 };
    } },
    ws: {}, subjectId: "subject", workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });
  assert.equal(connection.handleMessage({ channel: "agent", op: "sessions.active-count",
    requestId: "count-1" }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(received, { options: {}, context: { subjectId: "subject" } });
  assert.equal(sent.at(-1).op, "sessions.active-count.result");
  assert.equal(sent.at(-1).requestId, "count-1");
  assert.deepEqual(sent.at(-1).payload, { count: 2 });
});

test("agent WebSocket compact forwards the authenticated owner and operation identity", async () => {
  let received;
  const sent = [];
  const connection = createAgentWsConnection({
    service: { async compactSession(payload, context) {
      received = { payload, context };
      return { sessionRef: payload.sessionRef, method: "thread/compact/start", accepted: true };
    } },
    ws: {}, subjectId: "subject", workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });
  const payload = {
    sessionRef: { backendId: "codex", nativeSessionId: "session-1" },
    clientOperationId: "compact-operation-1",
  };
  assert.equal(connection.handleMessage({ channel: "agent", op: "session.compact",
    requestId: "compact-1", payload }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(received, { payload, context: { subjectId: "subject" } });
  assert.equal(sent.at(-1).op, "session.compact.completed");
  assert.equal(sent.at(-1).requestId, "compact-1");
});

test("agent HTTP and WebSocket forward bounded conversation search and read requests", async () => {
  const calls = [];
  const service = {
    async searchConversationHistory(options, context) {
      calls.push({ kind: "search", options, context });
      return { results: [{ snippet: "match" }] };
    },
    async readConversationHistory(options, context) {
      calls.push({ kind: "read", options, context });
      return { items: [{ role: "assistant", text: "answer" }] };
    },
  };
  const handler = createAgentHttpHandler({
    service,
    runnerToken: "test-token",
    parseAuthToken: (req) => req.token || "",
    json,
    normalizeSessionListLimit: (value) => Number(value || 20),
    normalizeSessionMessagesLimit: (value) => Number(value || 20),
  });
  const searchUrl = new URL("http://runner.test/agent/session-history/search?query=needle&cwd=/one&cwd=/two&backendId=all&limit=7&order=newest&since=2026-08-22T00%3A00%3A00.000Z&cursor=next");
  const searchResponse = response();
  await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" }, token: "test-token" }, searchResponse, searchUrl, searchUrl.pathname);
  assert.equal(searchResponse.statusCode, 200);
  assert.deepEqual(calls[0], {
    kind: "search",
    options: {
      query: "needle", cwds: ["/one", "/two"], backendId: "all", limit: "7", cursor: "next",
      order: "newest", since: "2026-08-22T00:00:00.000Z",
    },
    context: { subjectId: "runner-token" },
  });

  const readUrl = new URL("http://runner.test/agent/session-conversation?backendId=claude&sessionId=session-1&limit=4&cursor=older");
  const readResponse = response();
  await handler({ method: "GET", [RUNNER_AUTHENTICATION]: { sessionId: "test-session", ownerSubjectId: "test-owner" }, token: "test-token" }, readResponse, readUrl, readUrl.pathname);
  assert.equal(readResponse.statusCode, 200);
  assert.deepEqual(calls[1], {
    kind: "read",
    options: {
      sessionRef: { backendId: "claude", nativeSessionId: "session-1" },
      limit: "4",
      cursor: "older",
    },
    context: { subjectId: "runner-token" },
  });

  const sent = [];
  const connection = createAgentWsConnection({
    service,
    ws: {},
    subjectId: "socket-owner",
    workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });
  assert.equal(connection.handleMessage({
    channel: "agent", op: "history.search", requestId: "search-1",
    payload: { query: "needle", cwds: ["/one"], backendId: "all", limit: 5 },
  }), true);
  assert.equal(connection.handleMessage({
    channel: "agent", op: "conversation.read", requestId: "read-1",
    payload: { sessionRef: { backendId: "codex", nativeSessionId: "thread-1" }, limit: 3 },
  }), true);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls.slice(2).map((call) => ({ kind: call.kind, context: call.context })), [
    { kind: "search", context: { subjectId: "socket-owner" } },
    { kind: "read", context: { subjectId: "socket-owner" } },
  ]);
  assert.deepEqual(sent.map((message) => message.op).sort(), ["conversation.read.result", "history.search.result"]);
});

test("agent WebSocket releases a run subscription after its terminal event", async () => {
  let onEvent;
  let unsubscribeCount = 0;
  const service = {
    startTurn: async () => ({ runId: "run-1", completion: new Promise(() => {}) }),
    subscribe(_runId, options) {
      onEvent = options.onEvent;
      return { activeActions: [], unsubscribe: () => { unsubscribeCount += 1; } };
    },
  };
  const sent = [];
  const connection = createAgentWsConnection({
    service,
    ws: {},
    subjectId: "subject",
    workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });
  assert.equal(connection.handleMessage({
    channel: "agent",
    op: "turn.start",
    operationId: "operation-1",
    payload: {},
  }), true);
  await new Promise((resolve) => setImmediate(resolve));
  onEvent({ type: "turn.completed", runId: "run-1", sequence: 2, payload: {} });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(sent.at(-1).op, "event");
  assert.equal(unsubscribeCount, 1);
});

test("agent WebSocket detach leaves an accepted server run active", async () => {
  let unsubscribeCount = 0;
  let interruptCount = 0;
  const service = {
    startTurn: async () => ({ runId: "run-1", queued: true, completion: new Promise(() => {}) }),
    subscribe() {
      return {
        replayTruncated: false,
        replayFromSequence: 1,
        activeActions: [{ requestId: "action-1", kind: "permission" }],
        unsubscribe: () => { unsubscribeCount += 1; },
      };
    },
    async interrupt() {
      interruptCount += 1;
    },
  };
  const sent = [];
  const connection = createAgentWsConnection({
    service,
    ws: {},
    subjectId: "subject",
    workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });

  connection.handleMessage({
    channel: "agent",
    op: "turn.start",
    operationId: "operation-1",
    payload: {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.at(-1).op, "turn.accepted");
  assert.equal(sent.at(-1).payload.queued, true);
  assert.deepEqual(sent.at(-1).payload.activeActions, [{ requestId: "action-1", kind: "permission" }]);

  connection.detach();

  assert.equal(unsubscribeCount, 1);
  assert.equal(interruptCount, 0);
});

test("agent WebSocket resumes the authenticated active run by session identity", () => {
  const sent = [];
  const service = {
    getActiveRun(sessionRef, context) {
      assert.deepEqual(sessionRef, { backendId: "claude", nativeSessionId: "session-1" });
      assert.deepEqual(context, { subjectId: "subject" });
      return { runId: "run-1" };
    },
    subscribe(runId, options, context) {
      assert.equal(runId, "run-1");
      assert.equal(options.afterSequence, 0);
      assert.deepEqual(context, { subjectId: "subject" });
      options.onEvent({ type: "content.delta", runId, sequence: 4, payload: { delta: "live" } });
      return {
        replayTruncated: true,
        replayFromSequence: 4,
        latestSequence: 12,
        activeActions: [],
        unsubscribe() {},
      };
    },
  };
  const connection = createAgentWsConnection({
    service,
    ws: {},
    subjectId: "subject",
    workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });

  assert.equal(connection.handleMessage({
    channel: "agent",
    op: "events.resume",
    requestId: "request-1",
    payload: { sessionRef: { backendId: "claude", nativeSessionId: "session-1" }, afterSequence: 0 },
  }), true);

  assert.equal(sent[0].op, "event");
  assert.deepEqual(sent[1].payload, {
    active: true,
    runId: "run-1",
    runChanged: false,
    replayTruncated: true,
    replayFromSequence: 4,
    latestSequence: 12,
    activeActions: [],
  });
});

test("agent WebSocket returns an explicit idle resume when the session run ended", () => {
  const sent = [];
  const connection = createAgentWsConnection({
    service: { getActiveRun: () => null },
    ws: {},
    subjectId: "subject",
    workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });

  connection.handleMessage({
    channel: "agent",
    op: "events.resume",
    requestId: "request-1",
    payload: { sessionRef: { backendId: "claude", nativeSessionId: "session-1" } },
  });

  assert.equal(sent[0].op, "events.resumed");
  assert.deepEqual(sent[0].payload, { active: false, activeActions: [] });
});

test("agent WebSocket detaches exactly one local subscription without interrupting its run", () => {
  let unsubscribeCount = 0;
  let interruptCount = 0;
  const sent = [];
  const service = {
    getActiveRun: () => ({ runId: "run-1" }),
    subscribe() {
      return {
        replayTruncated: false,
        replayFromSequence: 1,
        activeActions: [],
        unsubscribe() { unsubscribeCount += 1; },
      };
    },
    async interrupt() { interruptCount += 1; },
  };
  const connection = createAgentWsConnection({
    service,
    ws: {},
    subjectId: "subject",
    workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });

  connection.handleMessage({
    channel: "agent",
    op: "events.resume",
    operationId: "subscription-1",
    payload: {
      subscriptionId: "subscription-1",
      sessionRef: { backendId: "claude", nativeSessionId: "session-1" },
    },
  });
  connection.handleMessage({
    channel: "agent",
    op: "events.detach",
    operationId: "subscription-1",
    payload: { subscriptionId: "subscription-1", runId: "run-1" },
  });

  assert.equal(unsubscribeCount, 1);
  assert.equal(interruptCount, 0);
  assert.equal(sent.at(-1).op, "events.detached");
  assert.deepEqual(sent.at(-1).payload, { detached: true });
  connection.detach();
  assert.equal(unsubscribeCount, 1);
});

test("agent WebSocket passes authenticated ownership and subscription claim to run mutations", async () => {
  const calls = [];
  const sent = [];
  const service = {
    getActiveRun: () => ({ runId: "run-1" }),
    subscribe(_runId, options, context) {
      calls.push({ kind: "subscribe", context });
      return {
        replayTruncated: false,
        activeActions: [],
        unsubscribe() {},
      };
    },
    async interrupt(runId, context) {
      calls.push({ kind: "interrupt", runId, context });
      return { status: "cancelling" };
    },
    async claimAction(input, context) {
      calls.push({ kind: "claim", input, context });
      return { status: "claimed", ...input };
    },
    async respondToAction(input, context) {
      calls.push({ kind: "respond", input, context });
    },
  };
  const connection = createAgentWsConnection({
    service,
    ws: {},
    subjectId: "subject",
    workspaceAdmission: {},
    sendEnvelope: (_ws, message) => sent.push(message),
  });
  connection.handleMessage({
    channel: "agent",
    op: "events.resume",
    operationId: "subscription-1",
    payload: { subscriptionId: "subscription-1", runId: "run-1" },
  });
  connection.handleMessage({
    channel: "agent",
    op: "action.claim",
    operationId: "subscription-1",
    streamId: "run-1",
    payload: { runId: "run-1", subscriptionId: "subscription-1", requestId: "action-1" },
  });
  connection.handleMessage({
    channel: "agent",
    op: "turn.interrupt",
    streamId: "run-1",
    payload: { runId: "run-1" },
  });
  connection.handleMessage({
    channel: "agent",
    op: "action.respond",
    operationId: "subscription-1",
    streamId: "run-1",
    payload: { runId: "run-1", subscriptionId: "subscription-1", requestId: "action-1", decision: "deny" },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls[0], { kind: "subscribe", context: { subjectId: "subject" } });
  assert.equal(calls[1].kind, "claim");
  assert.equal(calls[1].context.subjectId, "subject");
  assert.ok(calls[1].context.actionConsumerId);
  assert.deepEqual(calls[2], { kind: "interrupt", runId: "run-1", context: { subjectId: "subject" } });
  assert.equal(calls[3].kind, "respond");
  assert.equal(calls[3].context.subjectId, "subject");
  assert.ok(calls[3].context.actionConsumerId);
});

test("agent handshake advertises learning read and evaluation correction cancellation", async () => {
  const sent = [];
  const connection = createAgentWsConnection({ service: { getStatuses: async () => [] },
    ws: {}, subjectId: "subject", workspaceAdmission: {}, sendEnvelope: (_ws, message) => sent.push(message) });
  assert.equal(connection.handleMessage({ channel: "agent", op: "agent.hello", requestId: "hello" }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(sent.at(-1).payload.operations.includes("voice.learning.correction.cancel"));
  assert.ok(sent.at(-1).payload.operations.includes("voice.learning.read"));
});

test("WS advertises bounded session batching and forwards the authenticated subject", async () => {
  const sent = [];
  const received = [];
  const connection = createAgentWsConnection({ service: {
    getStatuses: async () => [],
    listSessionsBatch: async (options, context) => { received.push({ options, context }); return { groups: [{ cwd: '/one', payload: { sessions: [] } }] }; },
  }, ws: {}, subjectId: 'owner', workspaceAdmission: {}, sendEnvelope: (_ws, envelope) => sent.push(envelope) });
  connection.handleMessage({ channel: 'agent', op: 'agent.hello', requestId: 'hello' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(sent[0].payload.operations.includes('sessions.list.batch'));
  assert.deepEqual(sent[0].payload.sessionListBatch, { maxDirectories: 64, maxBytes: 65536 });
  connection.handleMessage({ channel: 'agent', op: 'sessions.list.batch', requestId: 'batch', payload: { cwds: ['/one'], limit: 5 } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(received, [{ options: { cwds: ['/one'], limit: 5 }, context: { subjectId: 'owner' } }]);
  assert.equal(sent[1].op, 'sessions.list.batch.result');
  assert.equal(sent[1].requestId, 'batch');
});

test("child count RPC advertises its bound and forwards authenticated ownership", async () => {
  const sent = [], calls = [];
  const connection = createAgentWsConnection({ ws: {}, subjectId: "owner", sendEnvelope: (_ws, message) => sent.push(message),
    service: { getStatuses: async () => [], countSessionChildren: async (options, context) => { calls.push({ options, context }); return { counts: [] }; } },
  });
  connection.handleMessage({ channel: "agent", op: "agent.hello" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(sent[0].payload.operations.includes("sessions.children.count"));
  assert.equal(sent[0].payload.sessionChildCounts.maxParents, 512);
  const payload = { parentSessionRefs: [{ backendId: "codex", nativeSessionId: "parent" }] };
  connection.handleMessage({ channel: "agent", op: "sessions.children.count", requestId: "count", payload });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [{ options: payload, context: { subjectId: "owner" } }]);
  assert.equal(sent[1].op, "sessions.children.count.result");
});


test("conditional hello revalidates metadata and always reports current readiness/auth/availability", async () => {
  let statuses = [{ backendId: "codex", readiness: { ready: true }, available: true, auth: { state: "unknown" },
    capabilities: { model: { catalog: Array.from({ length: 50 }, (_, i) => ({ modelId: `model-${i}`, label: `Model ${i}` })) } } }];
  const sent = []; let checks = 0;
  const connection = createAgentWsConnection({ service: { getStatuses: async () => { checks++; return statuses; } },
    ws: {}, subjectId: "owner", sendEnvelope: (_ws, envelope) => sent.push(envelope) });
  const hello = async (ifNoneMatch) => {
    connection.handleMessage({ channel: "agent", op: "agent.hello", requestId: "hello", payload: { ifNoneMatch } });
    await new Promise((resolve) => setImmediate(resolve));
    return sent.at(-1).payload;
  };
  const first = await hello();
  assert.ok(first.operations.includes("history.read")); assert.equal(first.backends[0].readiness.ready, true);
  statuses = [{ ...statuses[0], readiness: { ready: false, reason: "temporarily unavailable" }, available: false, auth: { state: "expired" } }];
  const second = await hello(first.etag);
  assert.equal(second.notModified, true); assert.equal(second.backends[0].readiness.ready, false);
  assert.equal(second.backends[0].available, false); assert.equal(second.backends[0].auth.state, "expired");
  assert.equal(second.backends[0].capabilities, undefined);
  assert.ok(JSON.stringify(second).length < JSON.stringify(first).length / 4);
  statuses = [{ ...statuses[0], capabilities: { model: { catalog: [{ modelId: "new" }] } } }];
  const third = await hello(first.etag);
  assert.notEqual(third.etag, first.etag); assert.equal(third.notModified, undefined);
  assert.equal(third.backends[0].capabilities.model.catalog[0].modelId, "new");
  statuses = [{ backendId: "claude", readiness: { ready: true }, available: true }];
  const fourth = await hello(third.etag);
  assert.notEqual(fourth.etag, third.etag); assert.equal(fourth.backends[0].backendId, "claude");
  assert.equal(checks, 4);
  const legacy = await hello();
  assert.ok(legacy.operations); assert.equal(legacy.notModified, undefined);
});
