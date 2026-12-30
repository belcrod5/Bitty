export function fakeClient(answer = { changed: true, text: "補正した文章" }, { tool = "", hold = false } = {}) {
  const calls = [];
  let listener = () => {};
  let closeCount = 0;
  let resolveCompletion = () => {};
  return {
    calls,
    get closeCount() { return closeCount; },
    openPromise: Promise.resolve(),
    notify() {},
    close() { closeCount += 1; resolveCompletion(); },
    addNotificationListener(next) { listener = next; return () => { listener = () => {}; }; },
    addServerRequestHandler() { return () => {}; },
    waitForTurnCompletion() { return { promise: hold ? new Promise((resolve) => { resolveCompletion = resolve; })
      : Promise.resolve(), expect() {} }; },
    async request(method, params) {
      calls.push({ method, params });
      if (method === "config/read") return { config: { mcp_servers: { connected: { enabled: true } } } };
      if (method === "thread/start") return { thread: { id: "scratch-thread", ephemeral: true } };
      if (method === "mcpServerStatus/list") return { data: [{ runtimeStatus: "disabled",
        tools: {}, resources: [], resourceTemplates: [] }], nextCursor: null };
      if (method === "turn/start") {
        if (hold) return { turn: { id: "scratch-turn" } };
        listener("item/completed", { threadId: "other-thread", turnId: "other-turn",
          item: { type: "agentMessage", text: "unrelated" } });
        listener("item/completed", { threadId: "scratch-thread",
          item: { type: "agentMessage", phase: "commentary", text: "working" } });
        listener("item/completed", { threadId: "scratch-thread", item: { type: "reasoning" } });
        if (tool) listener("item/completed", { threadId: "scratch-thread", item: { type: tool } });
        listener("item/completed", { threadId: "scratch-thread",
          item: { type: "agentMessage", phase: "final_answer", text: JSON.stringify(answer) } });
        listener("turn/completed", { threadId: "scratch-thread", status: "completed" });
        return { turn: { id: "scratch-turn" } };
      }
      if (method === "model/list") return { data: [{ model: "gpt-6-luna", displayName: "Luna",
        supportedReasoningEfforts: [{ reasoningEffort: "low" }] }], nextCursor: null };
      return {};
    },
  };
}
