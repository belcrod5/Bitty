export const CODEX_REPLY_PREFIX = "bitty-reply:";

// Codex uses camelCase on the wire and snake_case in saved item events.
export function codexQuestionReplyText(item) {
  const clientId = item?.clientId ?? item?.client_id;
  if (typeof clientId !== "string" || !clientId.startsWith(CODEX_REPLY_PREFIX)) return "";
  const [part] = Array.isArray(item.content) ? item.content : [];
  return part?.type === "text" && typeof part.text === "string" ? part.text.trim() : "";
}

export function isValidUserInputResponse(params, result) {
  const answers = result?.answers;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return false;
  const questionIds = new Set((params?.questions || []).map((question) => question.id));
  return Object.entries(answers).every(([id, answer]) => questionIds.has(id)
    && Array.isArray(answer?.answers)
    && answer.answers.every((value) => typeof value === "string"));
}
