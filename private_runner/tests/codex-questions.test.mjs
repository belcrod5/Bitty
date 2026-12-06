import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import test from "node:test";
import { createPrivateRunnerAgentRuntime } from "../src/agent/agent-runtime.mjs";
import { operationStore, sessionStore } from "./agent-service-fixtures.mjs";

test("async questions survive the backend-neutral saved history API without resuming Codex", async (t) => {
  const cwd = await realpath(".");
  const sessions = sessionStore(), operations = operationStore();
  const questions = [{ title: "Which?", options: ["A", "B"] }, { title: "Anything else?" }];
  const runtime = createPrivateRunnerAgentRuntime({ ownerSubjectId: "test-owner", claudeBinary: "claude",
    stores: {
      bindSession: sessions.bind, getSessionBinding: sessions.getBinding, getSessionMode: sessions.getMode,
      acquireSessionLease: sessions.acquire, settleSessionLease: sessions.settle, updateSessionLeaseIdentity: sessions.updateIdentity,
      handoffSessionMode: sessions.handoff, setSessionSettings: sessions.setSettings, recordSessionActivity: sessions.recordActivity,
      getSessionReadState: sessions.getReadState, inspectOperation: operations.inspect, claimOperation: operations.claim,
      completeOperation: operations.complete, listWorkspaces: async () => [], listRegisteredDirectories: async () => [cwd], approveWorkspace: async () => {}, revokeWorkspace: async () => false,
    },
    createCodexClient: () => { throw new Error("Saved history must not resume Codex"); },
    listCodexModels: async () => [], normalizeSessionId: (value) => String(value || ""),
    findSession: async () => ({ sessionId: "question-session", cwd }), resolveSessionDirectory: (entry) => entry.cwd,
    listSessionsForDirectories: async () => [],
    listMessages: async () => ({ messages: [{ role: "assistant", itemId: "question", content: "Which?", questions }] }),
    resolveCanonicalCwd: async (value) => value,
  });
  t.after(() => runtime.close());
  for (let reopen = 0; reopen < 2; reopen++) {
    const history = await runtime.service.readHistory({ sessionRef: { backendId: "codex", nativeSessionId: "question-session" } },
      { subjectId: "test-owner" });
    assert.deepEqual(history.items[0].questions, questions);
    assert.equal(history.items[0].id, "question");
  }
});
