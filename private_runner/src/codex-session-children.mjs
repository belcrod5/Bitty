import { parseLlmSessionRelationship } from "./llm-session-metadata.mjs";

// Normalize native child relationships and activity once for the neutral and
// raw adapters. Ordinary item completion says nothing about a child list.
export function createCodexSessionChildrenObserver({
  resolveSession, onChanged = () => {}, children = new Map(), pending = new Map(),
}) {
  function changed(childId, parentId, status = "") {
    if (!childId || !parentId || childId === parentId) return;
    const previous = children.get(childId);
    const nextStatus = status || previous?.status || "";
    if (previous?.parentId === parentId && previous.status === nextStatus) return;
    children.set(childId, { parentId, status: nextStatus });
    if (previous?.parentId && previous.parentId !== parentId) onChanged({ backendId: "codex", nativeSessionId: previous.parentId });
    onChanged({ backendId: "codex", nativeSessionId: parentId });
  }
  async function observeChild(childId, status, explicitParent = "") {
    if (!childId) return;
    const knownParent = explicitParent || children.get(childId)?.parentId;
    if (knownParent) {
      pending.delete(childId);
      changed(childId, knownParent, status);
      return;
    }
    // Relationship resolution may finish after a newer native state or disconnect.
    const lookup = Promise.resolve(resolveSession(childId)).then((session) => {
      if (pending.get(childId) === lookup) changed(childId, session?.parentSessionRef?.nativeSessionId, status);
      return session;
    });
    pending.set(childId, lookup);
    try {
      await lookup;
    } finally {
      if (pending.get(childId) === lookup) pending.delete(childId);
    }
  }
  return async (method, params = {}) => {
    if (method === "thread/started") {
      const thread = params.thread || {};
      const parentId = thread.parentThreadId || parseLlmSessionRelationship(thread).parentSessionId;
      if (parentId) await observeChild(String(thread.id || ""), String(thread.status?.type || thread.status || ""), parentId);
      return;
    }
    if ((method === "item/started" || method === "item/completed") && params.item?.type === "collabAgentToolCall") {
      const item = params.item;
      // Sending input, waiting, resuming or closing an agent does not reparent it.
      const spawnedParent = item.tool === "spawnAgent"
        ? String(item.senderThreadId || params.threadId || params.thread_id || "").trim() : "";
      const states = item.agentsStates || {};
      const receivers = new Set([...(Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []), ...Object.keys(states)]);
      await Promise.all([...receivers].map((childId) => observeChild(String(childId), String(states[childId]?.status || ""), spawnedParent)));
      return;
    }
    if (!["thread/status/changed", "turn/completed", "turn/interrupted", "thread/closed", "thread/archived"].includes(method)) return;
    const childId = String(params.threadId || params.thread_id || "").trim();
    const status = method !== "thread/status/changed" ? "turnCompleted"
      : String(params.status?.type || params.status || params.thread?.status?.type || "");
    if (status) await observeChild(childId, status);
  };
}
