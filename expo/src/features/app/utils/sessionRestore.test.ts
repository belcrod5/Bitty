import {
  buildHistoryFromSessionMessages,
  buildRestoredSessionState,
  clampContextUsedPct,
  mergeLocalCompactSlashMessages,
} from "./sessionRestore";
import type { RunnerSessionMessagesResult } from "../hooks/useLlmSessionExplorer";
import type { ConversationMessage, LlmSessionMessage } from "../types/appTypes";

function buildRestoredResult(
  messages: RunnerSessionMessagesResult["messages"]
): RunnerSessionMessagesResult {
  return {
    threadId: "thread-1",
    sourceKind: "appServer",
    cwd: "/workspace",
    updatedAt: "2026-01-01T00:00:00.000Z",
    modelRef: "",
    reasoningEffort: "",
    latestToolLabel: "",
    messages,
    contextUsedPct: null,
    hasRunningTurn: false,
    runningTurn: null,
    olderCursor: null,
  };
}

describe("buildRestoredSessionState", () => {
  it("restores the Claude backend and model as one session identity", () => {
    const restored = buildRestoredResult([]);
    restored.backendId = "claude";
    restored.modelRef = "sonnet";

    const state = buildRestoredSessionState({
      restored,
      modelOptions: [{ backendId: "claude", modelId: "sonnet", label: "Claude Sonnet" }],
      modelRef: "gpt-5.6-sol",
      reasoningEffort: "high",
      prevEffectiveSessionId: "previous-thread",
      nextSessionId: "thread-1",
    });

    expect(state).toMatchObject({ nextBackendId: "claude", nextModelRef: "sonnet", modelChanged: true });
  });

  it.each(["max", "ultra"] as const)("restores %s reasoning effort from the session", (restoredEffort) => {
    const restored = buildRestoredResult([]);
    restored.reasoningEffort = restoredEffort;

    const state = buildRestoredSessionState({
      restored,
      modelOptions: [],
      modelRef: "",
      reasoningEffort: "high",
      prevEffectiveSessionId: "previous-thread",
      nextSessionId: "thread-1",
    });

    expect(state.nextReasoningEffort).toBe(restoredEffort);
    expect(state.thinkChanged).toBe(true);
  });

  it("preserves goal context as an assistant-only display kind", () => {
    const restored = buildRestoredResult([
      {
        role: "assistant",
        content: "goal body",
        at: "2026-01-01T00:00:01.000Z",
        kind: "unclassified_context",
        inheritedFromParent: true,
      },
    ]);

    const state = buildRestoredSessionState({
      restored,
      modelOptions: [],
      modelRef: "",
      reasoningEffort: "medium",
      prevEffectiveSessionId: "",
      nextSessionId: "thread-1",
    });

    expect(state.nextConversation[0]).toMatchObject({
      role: "assistant",
      content: "goal body",
      kind: "unclassified_context",
      inheritedFromParent: true,
    });
  });

  it("restores image-only and captioned rows without adding blank replies to the text history", () => {
    const media = {
      images: [{ type: "image" as const, mediaId: "photo-1", mimeType: "image/png", byteSize: 123,
        width: 16, height: 24, status: "ready" as const, revision: 1 }],
      mediaIdentity: { storeId: "store", subjectId: "owner" },
      mediaSnapshotRevision: 7,
    };
    const restored = buildRestoredResult([
      { role: "user", content: "caption", at: "", itemId: "photo", ...media },
      { role: "assistant", content: "", at: "", itemId: "result", ...media },
      { role: "assistant", content: "done", at: "" },
    ]);
    const state = buildRestoredSessionState({
      restored,
      modelOptions: [], modelRef: "", reasoningEffort: "medium",
      prevEffectiveSessionId: "", nextSessionId: "thread-1",
    });
    expect(state.nextConversation).toMatchObject([
      { id: "codex-item-thread-1-photo", itemId: "photo", content: "caption", ...media },
      { id: "codex-item-thread-1-result", itemId: "result", content: "", ...media },
      { id: "restored-thread-1-2-assistant", content: "done" },
    ]);
    expect(state.nextHistory).toMatchObject([{ transcript: "caption", reply: "done" }]);
  });

  it("keeps commandExecution messages with empty content in restoredMessages and nextConversation", () => {
    const restored = buildRestoredResult([
      { role: "user", content: "run tests", at: "2026-01-01T00:00:01.000Z" },
      {
        role: "assistant",
        content: "",
        at: "2026-01-01T00:00:02.000Z",
        commandExecution: { command: "npm test", status: "completed", exitCode: 0 },
      },
      { role: "assistant", content: "done", at: "2026-01-01T00:00:03.000Z" },
    ]);

    const state = buildRestoredSessionState({
      restored,
      modelOptions: [],
      modelRef: "",
      reasoningEffort: "medium",
      prevEffectiveSessionId: "",
      nextSessionId: "thread-1",
    });

    expect(state.restoredMessages).toHaveLength(3);
    expect(state.restoredMessages[1]).toMatchObject({
      role: "assistant",
      content: "",
      commandExecution: { command: "npm test", status: "completed", exitCode: 0 },
    });

    expect(state.nextConversation).toHaveLength(3);
    expect(state.nextConversation[1].commandExecution).toEqual({
      command: "npm test",
      status: "completed",
      exitCode: 0,
    });
  });

  it("drops assistant messages with neither content nor commandExecution", () => {
    const restored = buildRestoredResult([
      { role: "assistant", content: "", at: "2026-01-01T00:00:01.000Z" },
    ]);

    const state = buildRestoredSessionState({
      restored,
      modelOptions: [],
      modelRef: "",
      reasoningEffort: "medium",
      prevEffectiveSessionId: "",
      nextSessionId: "thread-1",
    });

    expect(state.restoredMessages).toHaveLength(0);
    expect(state.nextConversation).toHaveLength(0);
  });
});

describe("buildHistoryFromSessionMessages", () => {
  it("ignores commandExecution messages so transcript/reply pairing stays intact", () => {
    const messages: LlmSessionMessage[] = [
      { role: "user", content: "run tests", at: "2026-01-01T00:00:01.000Z" },
      {
        role: "assistant",
        content: "",
        at: "2026-01-01T00:00:02.000Z",
        commandExecution: { command: "npm test", status: "completed", exitCode: 0 },
      },
      { role: "assistant", content: "done", at: "2026-01-01T00:00:03.000Z" },
    ];

    const history = buildHistoryFromSessionMessages(messages);

    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      transcript: "run tests",
      reply: "done",
    });
  });
});

describe("mergeLocalCompactSlashMessages", () => {
  const compactUser = (id: string, at: string): ConversationMessage => ({
    id,
    role: "user",
    content: "/compact",
    at,
  });
  const compactRunningAssistant = (id: string, at: string): ConversationMessage => ({
    id,
    role: "assistant",
    content: "コンテキスト圧縮中です。完了まで待ってください。",
    llmStatusDetail: "slash command running: /compact",
    at,
  });
  const restoredMessage = (id: string, role: "user" | "assistant", content: string, at: string): ConversationMessage => ({
    id,
    role,
    content,
    at,
  });

  it("JSONLに存在しないローカルの/compact開始ペアを復元結果へ引き継ぐ", () => {
    const restored = [
      restoredMessage("r1", "user", "こんにちは", "2026-01-01T00:00:01.000Z"),
      restoredMessage("r2", "assistant", "どうしましたか", "2026-01-01T00:00:02.000Z"),
    ];
    const local = [
      ...restored,
      compactUser("l1", "2026-01-01T00:00:03.000Z"),
      compactRunningAssistant("l2", "2026-01-01T00:00:04.000Z"),
    ];

    const merged = mergeLocalCompactSlashMessages(restored, local);

    expect(merged.map((item) => item.id)).toEqual(["r1", "r2", "l1", "l2"]);
  });

  it("復元結果へタイムスタンプ順で差し込む", () => {
    const restored = [
      restoredMessage("r1", "user", "こんにちは", "2026-01-01T00:00:01.000Z"),
      restoredMessage("r2", "assistant", "圧縮後の続き", "2026-01-01T00:00:10.000Z"),
    ];
    const local = [
      compactUser("l1", "2026-01-01T00:00:03.000Z"),
      compactRunningAssistant("l2", "2026-01-01T00:00:04.000Z"),
    ];

    const merged = mergeLocalCompactSlashMessages(restored, local);

    expect(merged.map((item) => item.id)).toEqual(["r1", "l1", "l2", "r2"]);
  });

  it.each(["", "2026-01-01T00:00:03.000Z", "2026-01-01T00:00:05.000Z"])(
    "後続の送信時刻が %s でも、圧縮開始から完了までを送信の前にまとめる", (at) => {
      const before = restoredMessage("r1", "assistant", "直前", "2026-01-01T00:00:01.000Z");
      const after = restoredMessage("r2", "user", "続けて", at);
      const compact = [
        compactUser("l1", "2026-01-01T00:00:03.000Z"),
        compactRunningAssistant("l2", "2026-01-01T00:00:04.000Z"),
        { ...restoredMessage("l3", "assistant", "完了", "2026-01-01T00:00:06.000Z"), llmStatusDetail: "slash command: /compact" },
      ];
      const local = [before, ...compact, { ...after, id: "queued" }];
      expect(mergeLocalCompactSlashMessages([before, after], local)).toEqual([before, ...compact, after]);
    }
  );

  it.each(["続けて", ""])("圧縮前後に同じ本文「%s」があっても後続の発言を識別する", (text) => {
    const first = restoredMessage("r1", "user", text, "");
    const next = restoredMessage("r2", "user", text, "");
    const last = restoredMessage("r3", "user", text, "");
    const compact = [compactUser("l1", ""), compactRunningAssistant("l2", "")];
    const local = [{ ...first, id: "old" }, ...compact, { ...next, id: "queued" }, { ...last, id: "queued2" }];

    expect(mergeLocalCompactSlashMessages([first, next, last], local)).toEqual([first, ...compact, next, last]);
  });

  it.each(["ID", "時刻"])("同文の履歴が増減しても%sで圧縮の前後を見分ける", (key) => {
    const before = restoredMessage("before", "user", "続けて", key === "ID" ? "" : "2026-01-01T00:00:01.000Z");
    const follow = restoredMessage("follow", "user", "続けて", key === "ID" ? "" : "2026-01-01T00:00:05.000Z");
    const later = restoredMessage("later", "user", "続けて", key === "ID" ? "" : "2026-01-01T00:00:06.000Z");
    const compact = [
      compactUser("command", "2026-01-01T00:00:03.000Z"),
      compactRunningAssistant("progress", "2026-01-01T00:00:04.000Z"),
    ];
    const local = key === "ID" ? [before, ...compact, follow]
      : [{ ...before, id: "old" }, ...compact, { ...follow, id: "queued" }];

    expect(mergeLocalCompactSlashMessages([before, follow, later], local)).toEqual([before, ...compact, follow, later]);
    expect(mergeLocalCompactSlashMessages([before], local)).toEqual([before, ...compact]);
  });

  it("繰り返した同じ圧縮を別々に残し、復元した履歴の順序を変えない", () => {
    const first = restoredMessage("r1", "user", "前", "2026-01-01T00:00:02.000Z");
    const reply = restoredMessage("r2", "assistant", "応答", "2026-01-01T00:00:01.000Z");
    const next = restoredMessage("r3", "user", "次", "2026-01-01T00:00:05.000Z");
    const local = [
      first, reply, compactUser("l1", "2026-01-01T00:00:03.000Z"), compactRunningAssistant("l2", "2026-01-01T00:00:04.000Z"),
      next, compactUser("l3", "2026-01-01T00:00:06.000Z"), compactRunningAssistant("l4", "2026-01-01T00:00:07.000Z"),
    ];
    expect(mergeLocalCompactSlashMessages([first, reply, next], local)).toEqual(local);
  });

  it("復元結果に同一メッセージがある場合は重複させない", () => {
    const restored = [
      restoredMessage("r1", "user", "こんにちは", "2026-01-01T00:00:01.000Z"),
      compactUser("r2", "2026-01-01T00:00:03.000Z"),
      compactRunningAssistant("r3", "2026-01-01T00:00:04.000Z"),
    ];
    const local = [
      restored[0],
      compactUser("l1", "2026-01-01T00:00:03.000Z"),
      compactRunningAssistant("l2", "2026-01-01T00:00:04.000Z"),
    ];

    const merged = mergeLocalCompactSlashMessages(restored, local);

    expect(merged.map((item) => item.id)).toEqual(["r1", "r2", "r3"]);
  });

  it("ローカルに/compactメッセージが無ければ復元結果をそのまま返す", () => {
    const restored = [
      restoredMessage("r1", "user", "こんにちは", "2026-01-01T00:00:01.000Z"),
    ];
    const local = [
      restoredMessage("l1", "user", "別の発言", "2026-01-01T00:00:02.000Z"),
    ];

    expect(mergeLocalCompactSlashMessages(restored, local)).toBe(restored);
  });
});

describe("clampContextUsedPct", () => {
  it("keeps missing values null instead of coercing them to 0", () => {
    expect(clampContextUsedPct(null)).toBeNull();
    expect(clampContextUsedPct(undefined)).toBeNull();
    expect(clampContextUsedPct("")).toBeNull();
    expect(clampContextUsedPct("not-a-number")).toBeNull();
  });

  it("rounds and clamps real values into 0-100", () => {
    expect(clampContextUsedPct(41.6)).toBe(42);
    expect(clampContextUsedPct(0)).toBe(0);
    expect(clampContextUsedPct(-5)).toBe(0);
    expect(clampContextUsedPct(250)).toBe(100);
    expect(clampContextUsedPct("17")).toBe(17);
  });
});
