export type ReplyQuestion = { title: string; options?: string[] | null };

export function parseReplyQuestions(value: unknown): ReplyQuestion[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const questions = value.flatMap((question): ReplyQuestion[] => {
    if (!question || typeof question.title !== "string" || !question.title.trim()) return [];
    if (question.options != null && (!Array.isArray(question.options)
      || !question.options.every((option: unknown) => typeof option === "string"))) return [];
    return [{ title: question.title, ...(question.options ? { options: [...question.options] } : {}) }];
  });
  return questions.length ? questions : undefined;
}
