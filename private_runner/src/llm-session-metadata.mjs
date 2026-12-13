export function parseLlmSessionRelationship(payloadRaw) {
  const payload = payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {};
  const source = payload.source && typeof payload.source === "object" ? payload.source : {};
  const parentSessionId = String(payload.parent_thread_id || payload.forked_from_id || "").trim();
  return {
    isSubagent: Boolean(
      source.subagent
      || source.subAgent
      || String(payload.thread_source || "").trim().toLowerCase() === "subagent"
      || parentSessionId
    ),
    parentSessionId,
  };
}

export function newerTimestamp(first, second) {
  const firstMs = Date.parse(String(first || ""));
  const secondMs = Date.parse(String(second || ""));
  if (!Number.isFinite(firstMs)) return Number.isFinite(secondMs) ? second : "";
  if (!Number.isFinite(secondMs)) return first;
  return secondMs > firstMs ? second : first;
}

export function resolveSessionActivity(session, binding, readState) {
  return {
    // Native file timestamps can precede the completion recorded by the Runner.
    updatedAt: newerTimestamp(binding?.updatedAt, session?.updatedAt),
    // An explicit read state also covers marking a session unread.
    lastReadAt: String(readState?.lastReadAt || "").trim()
      || newerTimestamp(binding?.lastReadAt, session?.lastReadAt),
  };
}
