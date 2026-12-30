import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAgentService } from "../src/agent/agent-service.mjs";
import { operationStore, sessionStore, startRequest } from "./agent-service-fixtures.mjs";
import { createCodexAppServerClient } from "../src/codex-app-server-client.mjs";
import { createCodexBackend, executeCodexTurn } from "../src/codex-turn-execution.mjs";
import { createLlmSessionRolloutReaders } from "../src/llm-session-rollout-readers.mjs";

const enabled = process.env.RUN_CODEX_QUESTIONS_INTEGRATION === "1";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createReaders() {
  return createLlmSessionRolloutReaders({
    makeApiError: (_status, _code, message) => new Error(message),
    normalizeReasoningEffort: (value) => String(value || ""), normalizeSessionUpdatedAt: (value) => String(value || ""),
    normalizeTokenCount: (value) => Number(value || 0), parseOpenAICodexModelRef: (value) => ({ modelRef: String(value || "") }),
    sessionMessagesPageSize: 20, sessionRolloutMaxReadBytes: 1024 * 1024,
    sessionSummaryHeadMaxReadBytes: 128 * 1024, sessionSummaryTailMaxReadBytes: 128 * 1024,
  });
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const result = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return result;
}

async function createQuestionRuntime(t, { blocking, startupConfig, sleepAfterQuestion } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bitty-questions-provider-"));
  const codexHome = path.join(root, "codex-home");
  await fs.mkdir(codexHome, { mode: 0o700 });
  const modelRequests = [];
  const provider = createServer(async (request, response) => {
    if (request.url !== "/v1/responses") { response.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    modelRequests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));

    const ask = sleepAfterQuestion ? modelRequests.length === 1 : modelRequests.length % 2 === 1;
    let item;
    if (sleepAfterQuestion && [2, 3].includes(modelRequests.length)) {
      item = { id: `fc_${modelRequests.length}`, type: "function_call", call_id: `sleep_${modelRequests.length}`, namespace: "clock", name: "sleep",
        arguments: JSON.stringify({ duration_ms: 60000 }) };
    } else if (ask) {
      item = { id: `fc_${modelRequests.length}`, type: "function_call", call_id: `call_${modelRequests.length}`,
        name: blocking ? "request_user_input" : "request_user_input_async", arguments: JSON.stringify({ questions: blocking
          ? [{ id: "choice", header: "Choice", question: "Which?", options: [{ label: "A", description: "First" }, { label: "B", description: "Second" }] }]
          : [{ title: "Which?", options: ["A", "B"] }] }) };
    } else {
      item = { id: `msg_${modelRequests.length}`, type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: "MOCK_REPLY" }] };
    }
    const completed = { id: `response_${modelRequests.length}`, object: "response", created_at: Math.floor(Date.now() / 1000),
      model: "gpt-6-luna", status: "completed", output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item })}\n\n`);
    response.write(`data: ${JSON.stringify({ type: "response.completed", response: completed })}\n\n`);
    response.end();
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  t.after(() => { provider.closeAllConnections(); return new Promise((resolve) => provider.close(resolve)); });
  const stopServers = [];
  t.after(async () => {
    for (const stop of stopServers) await stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const startAppServer = async () => {
    const appPort = await freePort();
    const child = spawn("codex", ["app-server", "--listen", `ws://127.0.0.1:${appPort}`,
      "-c", 'model_provider="bitty_mock"', "-c", 'model="gpt-6-luna"',
      "-c", 'model_providers.bitty_mock.name="Bitty Mock"',
      "-c", `model_providers.bitty_mock.base_url="http://127.0.0.1:${provider.address().port}/v1"`,
      "-c", 'model_providers.bitty_mock.wire_api="responses"',
      "-c", "model_providers.bitty_mock.requires_openai_auth=false",
      "-c", "model_providers.bitty_mock.request_max_retries=0",
      "-c", "model_providers.bitty_mock.stream_max_retries=0",
      "-c", "analytics.enabled=false", "-c", "feedback.enabled=false",
      ...(startupConfig ? ["-c", startupConfig] : [])], {
      cwd: root,
      env: { PATH: process.env.PATH || "/usr/bin:/bin", HOME: root, CODEX_HOME: codexHome,
        TMPDIR: root, NO_PROXY: "127.0.0.1,localhost", HTTP_PROXY: "http://127.0.0.1:9",
        HTTPS_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9" },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill();
      if (child.exitCode === null) await Promise.race([new Promise((resolve) => child.once("exit", resolve)), delay(2000)]);
    };
    stopServers.push(stop);
    let ready = false;
    for (let attempt = 0; attempt < 100 && !ready; attempt++) {
      if (child.exitCode !== null) throw new Error("Isolated Codex exited before listening");
      ready = await new Promise((resolve) => {
        const socket = net.connect(appPort, "127.0.0.1");
        socket.once("connect", () => { socket.destroy(); resolve(true); });
        socket.once("error", () => resolve(false));
      });
      if (!ready) await delay(100);
    }
    assert.equal(ready, true, "isolated Codex must listen");
    const client = createCodexAppServerClient({ upstreamUrl: `ws://127.0.0.1:${appPort}`, turnCompletionTimeoutMs: 10000 });
    t.after(() => client.close());
    return { client, stop, url: `ws://127.0.0.1:${appPort}` };
  };
  return { root, codexHome, modelRequests, startAppServer };
}

for (const blocking of [false, true]) test(`isolated Codex ${blocking ? "blocking" : "async"} questions retain their correct answer contract`,
  { skip: !enabled, timeout: 40000 }, async (t) => {
    const { root, codexHome, modelRequests, startAppServer } = await createQuestionRuntime(t, { blocking });
    const { client } = await startAppServer();
    const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => root });
    t.after(() => backend.close());
    const readers = createReaders();
    const questions = [{ title: "Which?", options: ["A", "B"] }];
    let sessionRef;
    for (const runId of ["new-chat", "resumed-chat"]) {
      const events = [];
      let pendingQuestion, deliverQuestion;
      const requested = new Promise((resolve) => { deliverQuestion = resolve; });
      let completed = false;
      const turn = backend.startTurn({ runId, sessionRef, cwd: root,
        policyProfileId: "codex-never", input: { blocks: [{ type: "text", text: runId === "new-chat" ? "ASK_ME" : "Which?: B" }] },
        resolveSession: (ref) => { sessionRef = ref; }, emit(type, payload) {
          events.push({ type, payload });
          if (type === "action.requested") { pendingQuestion = payload; deliverQuestion(); }
        } });
      void turn.then(() => { completed = true; });
      if (blocking) {
        await requested;
        await delay(100);
        assert.equal(completed, false, "the model waits until the original question RPC is answered");
        assert.equal(modelRequests.length % 2, 1, "no model continuation before the answer");
        await backend.respondToAction({ runId, requestId: pendingQuestion.requestId, decision: "result",
          result: { answers: { choice: { answers: ["B"] } } } });
      }
      const result = await turn;
      assert.equal(result.outcome, "completed");
      const questionItem = blocking ? null : events.find((event) => event.type === "item.completed" && event.payload.questions)?.payload;
      if (blocking) {
        const output = modelRequests.at(-1).input.filter((item) => item.type === "function_call_output").at(-1);
        assert.match(output.output, /B/, "the original RPC answer is returned as the tool result");
        continue;
      }
      assert.equal(events.some((event) => event.type.startsWith("action.")), false);
      assert.deepEqual(questionItem?.questions, questions, `live choices survive ${runId}`);
      const native = await client.request("thread/read", { threadId: sessionRef.nativeSessionId, includeTurns: true });
      assert.deepEqual(native.thread.turns.flatMap((turn) => turn.items).find((item) => item.id === questionItem.itemId)?.questions, questions);
      const rollout = (await fs.readdir(codexHome, { recursive: true })).find((file) => file.endsWith(`${sessionRef.nativeSessionId}.jsonl`));
      assert.ok(rollout);
      const saved = await readers.readSessionMessagesFromRolloutFile(path.join(codexHome, rollout), { sessionId: sessionRef.nativeSessionId, limit: 20 });
      assert.deepEqual(saved.messages.find((message) => message.itemId === questionItem.itemId)?.questions, questions, `saved choices survive ${runId}`);
    }
    assert.equal(modelRequests.length, 4);
    assert.equal(modelRequests[2].input.filter((item) => item.role === "user").at(-1).content[0].text, "Which?: B",
      "a later async answer reaches the model as an ordinary user message");
  });

test("a resumed chat can answer an async question and send free text during clock.sleep in the same turn",
  { skip: !enabled, timeout: 20000 }, async (t) => {
    const { root, codexHome, modelRequests, startAppServer } = await createQuestionRuntime(t, { sleepAfterQuestion: true });
    const { client } = await startAppServer();
    const backend = createCodexBackend({ createClient: () => client, resolveSessionCwd: async () => root,
      getStatus: async () => ({ available: true, readiness: { ready: true } }) });
    t.after(() => backend.close());
    const replies = [];
    const service = createAgentService({ backends: [backend], operationStore: operationStore(), sessionStore: sessionStore(),
      onRunEvent(event) {
        if (event.type === "item.completed" && event.payload.itemType === "userReply") replies.push(event.payload);
      },
      resolveCanonicalCwd: async (cwd) => cwd, workspaceAdmission: { assertAllowed: async () => root } });
    const owner = { subjectId: "owner", regularChat: true };
    const run = await service.startTurn(startRequest({ backendId: "codex", cwd: root }), owner);
    const messages = ["Which?: B", "Also check the tests"];
    let sessionRef;
    let index = 0;
    for await (const event of run.events) {
      if (event.type !== "item.started" || event.payload.itemType !== "sleep") continue;
      sessionRef = event.sessionRef;
      assert.equal(service.getActiveRun(sessionRef, owner).waitingForAction, false);
      const actionConsumerId = {};
      const resumed = service.subscribe(run.runId, { actionConsumerId, actionScope: "user_input", onEvent() {} }, owner);
      const [request] = resumed.activeActions;
      assert.equal(request.kind, index === 0 ? "user_input" : "turn_input");
      assert.equal(request.input.method, "turn/steer");
      assert.equal(request.input.params.threadId, sessionRef.nativeSessionId);
      const reply = { runId: run.runId, requestId: request.requestId, decision: "result", result: { text: messages[index++] } };
      await service.respondToAction(reply, { ...owner, actionConsumerId });
      await assert.rejects(service.respondToAction(reply, { ...owner, actionConsumerId }), (error) => error.code === "action_expired");
      resumed.unsubscribe();
    }
    assert.equal((await run.completion).outcome, "completed");
    assert.equal(modelRequests.length, 4);
    for (const [i, text] of messages.entries()) {
      const input = modelRequests[i + 2].input;
      assert.match(input.find((item) => item.type === "function_call_output" && item.call_id === `sleep_${i + 2}`).output, /interrupted by new input/i);
      assert.equal(input.filter((item) => item.role === "user").at(-1).content[0].text, text);
    }
    assert.deepEqual(replies.map((reply) => reply.content), messages.map((text) => [{ type: "text", text }]));
    const rollout = (await fs.readdir(codexHome, { recursive: true })).find((file) => file.endsWith(`${sessionRef.nativeSessionId}.jsonl`));
    const saved = await createReaders().readSessionMessagesFromRolloutFile(path.join(codexHome, rollout), { sessionId: sessionRef.nativeSessionId, limit: 20 });
    const users = saved.messages.filter((message) => message.role === "user");
    assert.deepEqual(users.map((message) => message.content), ["hello", ...messages]);
    assert.deepEqual(users.slice(1).map((message) => message.itemId), replies.map((reply) => reply.itemId));
  });

for (const configuredStartup of [false, true]) test(`Codex observer loads a persisted thread before its owner with ${configuredStartup ? "configured" : "default"} startup`,
  { skip: !enabled, timeout: 40000 }, async (t) => {
    const runLocal = await fs.readFile(new URL("../run-local.sh", import.meta.url), "utf8");
    const startupConfig = configuredStartup
      ? runLocal.match(/CODEX_CMD=\(codex app-server .* -c (features\.default_mode_request_user_input=(?:true|false))\)/)?.[1]
      : undefined;
    const { root, modelRequests, startAppServer } = await createQuestionRuntime(t, { blocking: true, startupConfig });
    const initial = await startAppServer();
    const saved = await executeCodexTurn({ client: initial.client, clientName: "seed", cwd: root,
      inputText: "Persist this chat", enableUserInput: false });
    assert.match(modelRequests.at(-1).input.find((item) => item.type === "function_call_output").output,
      /request_user_input is unavailable in Default mode/, "explicit noninteractive threads remain disabled");
    initial.client.close();
    await initial.stop();

    const observer = await startAppServer();
    await observer.client.openPromise;
    await observer.client.request("initialize", {
      clientInfo: { name: "read-only-observer", version: "0.1.0" }, capabilities: { experimentalApi: true },
    });
    observer.client.notify("initialized", {});
    await observer.client.request("thread/resume", { threadId: saved.threadId, excludeTurns: true });
    const observerQuestion = new Promise((resolve) => {
      observer.client.ws.on("message", (raw) => {
        if (JSON.parse(String(raw)).method === "item/tool/requestUserInput") resolve();
      });
    });
    // Keep this observer attached: later resumes cannot replace a loaded thread's feature flags.
    const backend = createCodexBackend({ resolveSessionCwd: async () => root,
      createClient: () => createCodexAppServerClient({ upstreamUrl: observer.url, turnCompletionTimeoutMs: 10000 }) });
    t.after(() => backend.close());
    let questionCount = 0;
    let deliverQuestion;
    const requested = new Promise((resolve) => { deliverQuestion = resolve; });
    let turnSettled = false;
    const turn = backend.startTurn({ runId: "after-restart", cwd: root,
      sessionRef: { backendId: "codex", nativeSessionId: saved.threadId },
      policyProfileId: "codex-never", input: { blocks: [{ type: "text", text: "Ask again" }] },
      resolveSession: () => {}, emit(type, payload) {
        if (type === "action.requested") {
          questionCount++;
          deliverQuestion(payload);
        }
      } });
    void turn.then(() => { turnSettled = true; }, () => { turnSettled = true; });
    if (configuredStartup) {
      const question = await requested;
      await observerQuestion;
      await delay(100);
      assert.equal(turnSettled, false, "the observer must leave the owner's question pending");
      assert.equal(modelRequests.length, 3, "no model continuation before the user answers");
      await backend.respondToAction({ runId: "after-restart", requestId: question.requestId, decision: "result",
        result: { answers: { choice: { answers: ["B"] } } } });
    }
    const result = await turn;
    assert.equal(result.outcome, "completed");
    assert.equal(questionCount, configuredStartup ? 1 : 0);
    const output = modelRequests.at(-1).input.filter((item) => item.type === "function_call_output").at(-1).output;
    if (configuredStartup) assert.deepEqual(JSON.parse(output), { answers: { choice: { answers: ["B"] } } });
    else assert.equal(output, "request_user_input is unavailable in Default mode");
  });
