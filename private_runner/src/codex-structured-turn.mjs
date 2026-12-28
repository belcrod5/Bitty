import { promises as fs } from "node:fs";
import { extractCodexAgentMessageText } from "./codex-turn-execution.mjs";

const CONFIG = {
  apps: { _default: { enabled: false } },
  agents: { enabled: false },
  features: { apps: false, plugins: false, shell_tool: false, multi_agent: false,
    memories: false, hooks: false, goals: false, image_generation: false, view_image: false,
    default_mode_request_user_input: false, send_message_to_user_async: false },
  project_doc_max_bytes: 0,
};
const TOOL_ITEMS = new Set(["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall",
  "collabAgentToolCall", "webSearch", "imageView"]);

export async function runStructuredCodexTurn({
  createClient, serviceName, workspaceDirectory, model, effort, signal,
  developerInstructions, input, outputSchema, webSearch = false,
}) {
  if (signal?.aborted) throw new Error("codex_cancelled");
  const client = createClient({});
  let threadId = "";
  let turnId = "";
  let turnStartRequested = false;
  let cancelled = false;
  let interruptPromise;
  const interrupt = () => {
    interruptPromise ??= client.request("turn/interrupt", { threadId, turnId }, 2000)
      .catch(() => {}).finally(() => client.close());
    return interruptPromise;
  };
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (turnId) void interrupt();
    else if (!turnStartRequested) client.close();
  };
  const timeout = setTimeout(cancel, 90000);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    await Promise.all([client.openPromise, fs.mkdir(workspaceDirectory, { recursive: true, mode: 0o700 })]);
    await client.request("initialize", {
      clientInfo: { name: serviceName, title: serviceName, version: "0.1.0" },
      capabilities: { experimentalApi: true, optOutNotificationMethods: [] },
    });
    client.notify("initialized", {});
    const configured = (await client.request("config/read", { cwd: workspaceDirectory }))?.config?.mcp_servers;
    if (!configured || typeof configured !== "object" || Array.isArray(configured)) {
      throw new Error("codex_capability_unavailable");
    }
    const started = await client.request("thread/start", {
      cwd: workspaceDirectory, ephemeral: true, serviceName,
      approvalPolicy: "never", sandbox: "read-only", experimentalRawEvents: false,
      persistExtendedHistory: false, model,
      config: {
        ...CONFIG,
        web_search: webSearch ? "live" : "disabled",
        mcp_servers: Object.fromEntries(Object.keys(configured).map((name) => [name, { enabled: false }])),
      },
      developerInstructions,
    });
    threadId = started?.thread?.id;
    if (typeof threadId !== "string" || started.thread.ephemeral !== true) throw new Error("codex_ephemeral_unavailable");
    let cursor = null;
    const cursors = new Set();
    do {
      const page = await client.request("mcpServerStatus/list", { threadId, cursor });
      if (!Array.isArray(page?.data) || !Object.hasOwn(page, "nextCursor")
        || page.data.some((server) => server?.runtimeStatus !== "disabled"
          || !server.tools || typeof server.tools !== "object" || Object.keys(server.tools).length
          || !Array.isArray(server.resources) || server.resources.length
          || !Array.isArray(server.resourceTemplates) || server.resourceTemplates.length)) {
        throw new Error("codex_capability_unavailable");
      }
      cursor = page.nextCursor;
      if (cursor && (typeof cursor !== "string" || cursors.has(cursor))) {
        throw new Error("codex_capability_unavailable");
      }
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const output = [];
    let terminal = null;
    let forbiddenTool = false;
    let searched = false;
    const removeListener = client.addNotificationListener((method, params) => {
      if (params?.threadId !== threadId || (turnId && params?.turnId && params.turnId !== turnId)) return;
      if (method === "item/completed" && params.item?.type === "agentMessage"
        && (!params.item.phase || params.item.phase === "final_answer")) {
        const message = extractCodexAgentMessageText(params.item);
        if (message) output.push(message);
      }
      if (method === "item/started" || method === "item/completed") {
        if (webSearch && params.item?.type === "webSearch") {
          if (method === "item/completed") searched = true;
        } else if (TOOL_ITEMS.has(params.item?.type)) forbiddenTool = true;
      }
      if (method === "turn/completed" || method === "turn/interrupted") terminal = { method, params };
    });
    const removeRequestHandler = client.addServerRequestHandler((request) => {
      if (request?.params?.threadId !== threadId) return undefined;
      forbiddenTool = true;
      return { decision: "decline" };
    });
    try {
      const completion = client.waitForTurnCompletion();
      if (cancelled) throw new Error("codex_cancelled");
      turnStartRequested = true;
      const turn = await client.request("turn/start", {
        threadId, cwd: workspaceDirectory, model, effort, approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", networkAccess: false }, outputSchema,
        input: [{ type: "text", text: input }],
      }, 30000);
      turnId = turn?.turn?.id;
      if (typeof turnId !== "string") throw new Error("codex_turn_unavailable");
      if (cancelled) {
        await interrupt();
        throw new Error("codex_cancelled");
      }
      completion.expect({ threadId, turnId });
      await completion.promise;
      if (cancelled || forbiddenTool || terminal?.method !== "turn/completed"
        || !["completed", "complete", "succeeded", "success"].includes(
          String(terminal.params?.turn?.status || terminal.params?.status || "").toLowerCase())) {
        throw new Error("codex_turn_failed");
      }
      return { result: JSON.parse(output.join("\n")), searched };
    } finally {
      removeListener();
      removeRequestHandler();
    }
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
    client.close();
  }
}
