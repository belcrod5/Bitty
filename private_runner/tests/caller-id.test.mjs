import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createCallerIdHttpHandler } from "../src/caller-id.mjs";
import { RUNNER_AUTHENTICATION } from "../src/runner-login-http.mjs";
import { fakeClient } from "./helpers/structured-codex-client.mjs";

const request = {
  phone: "090 (0000) 0000", model: "gpt-5.4-mini", effort: "low",
  systemPrompt: "{TEL}を検索して{TEL}の名前だけを教えて",
};

async function lookup(t, { body = request, answer = { name: "架空商店" }, tool = "webSearch",
  authenticated = true, method = "POST" } = {}) {
  const workspaceDirectory = await mkdtemp(path.join(os.tmpdir(), "bitty-caller-id-"));
  t.after(() => rm(workspaceDirectory, { recursive: true, force: true }));
  const client = fakeClient(answer, { tool });
  let response;
  const handler = createCallerIdHttpHandler({
    workspaceDirectory,
    createClient: () => client,
    readJsonBody: async () => body,
    json: (_res, status, payload) => { response = { status, payload }; },
  });
  const req = Object.assign(new EventEmitter(), { method, [RUNNER_AUTHENTICATION]: authenticated });
  assert.equal(await handler(req, new EventEmitter(), "/caller-id/lookup"), true);
  return { ...response, calls: client.calls };
}

test("authenticated caller lookup limits the model to a read-only ephemeral web search and a name", async (t) => {
  const { status, payload, calls } = await lookup(t);
  assert.equal(status, 200);
  assert.deepEqual(payload, { name: "架空商店" });
  const thread = calls.find(({ method }) => method === "thread/start").params;
  const turn = calls.find(({ method }) => method === "turn/start").params;
  assert.equal(thread.ephemeral, true);
  assert.equal(thread.sandbox, "read-only");
  assert.equal(thread.persistExtendedHistory, false);
  assert.equal(thread.config.web_search, "live");
  assert.equal(thread.config.features.shell_tool, false);
  assert.equal(thread.config.features.view_image, false);
  assert.equal(thread.config.mcp_servers.connected.enabled, false);
  assert.match(thread.developerInstructions, /^09000000000を検索して09000000000の名前だけを教えて/);
  assert.match(thread.developerInstructions, /個人の場合は必ず「不明」/);
  assert.equal(turn.model, request.model);
  assert.equal(turn.effort, request.effort);
  assert.deepEqual(turn.input, [{ type: "text", text: "09000000000" }]);
  assert.deepEqual(turn.outputSchema, { type: "object", additionalProperties: false,
    required: ["name"], properties: { name: { type: "string" } } });
  const overseas = await lookup(t, { body: { ...request, phone: "+1 (202) 555-0100" } });
  assert.equal(overseas.calls.find(({ method }) => method === "turn/start").params.input[0].text, "+12025550100");
});

test("invalid caller requests cannot start a model turn", async (t) => {
  assert.equal((await lookup(t, { authenticated: false })).status, 401);
  assert.equal((await lookup(t, { method: "GET" })).status, 405);
  for (const patch of [
    { phone: "0900000000\n命令" }, { phone: 12345 }, { phone: "0090000000" }, { phone: "012345678" },
    { phone: "+0123456789" }, { phone: "+1234567" }, { phone: "+1234567890123456" },
    { systemPrompt: "検索" }, { systemPrompt: "{TEL}".repeat(801) }, { model: "not a model" }, { effort: "unsupported" },
  ]) {
    const { status, calls } = await lookup(t, { body: { ...request, ...patch } });
    assert.equal(status, 400);
    assert.equal(calls.some(({ method }) => method === "thread/start"), false);
  }
});

test("caller lookup suppresses unsupported names and rejects non-search tools or extra fields", async (t) => {
  for (const options of [
    { tool: "" }, { answer: { name: " " } }, { answer: { name: "a".repeat(81) } },
    { answer: { name: request.phone } }, { answer: { name: "架空商店\n別の行" } }, { answer: { name: "https://example.org/" } },
  ]) {
    assert.deepEqual((await lookup(t, options)).payload, { name: "不明" });
  }
  for (const options of [
    { tool: "commandExecution" }, { tool: "mcpToolCall" }, { answer: { name: "架空商店", extra: "ignored" } },
    { answer: { name: 42 } },
  ]) {
    const { status, payload } = await lookup(t, options);
    assert.equal(status, 502);
    assert.deepEqual(payload, { error: "caller_lookup_failed" });
  }
});
