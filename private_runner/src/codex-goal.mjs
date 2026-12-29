const goalVerbs = new Map([
  ["再開", "resume"], ["一時停止", "pause"], ["止めて", "pause"],
  ["確認", "get"], ["表示", "get"], ["教えて", "get"], ["見せて", "get"], ["状況を教えて", "get"],
  ["解除", "clear"], ["削除", "clear"], ["クリア", "clear"],
]);

// Only the original, single text block may select the operation or supply its objective.
export function parseCodexGoalCommand(input) {
  if (input?.blocks?.length !== 1 || input.blocks[0].type !== "text") return null;
  const text = input.blocks[0].text.trim();
  if (/[\r\n\u2028\u2029]/.test(text)) return null;

  // Match the whole request. Leave quoted objective text and raw slash arguments intact.
  const request = text.replace(/^スキル(?:で|を使って)[、,\s]*/, "")
    .replace(/[。！!]+$/, "").trimEnd()
    .replace(/(?:ください|下さい|ほしい|欲しい)よ?$/, "").trimEnd()
    .replace(/(?:して|を?お願い(?:します)?)$/, "").trimEnd();
  const goal = /^(?:このチャットの|このセッションの|今の|現在の)?(?:ゴール|目標)\s*(?:を|の)?\s*(.+)$/.exec(request);
  if (goal) {
    const action = goalVerbs.get(goal[1]);
    if (action) return { action, objective: "" };
    const write = /^「([^「」]+)」\s*に\s*(設定|変更|編集)$/.exec(goal[1]);
    if (!write || !write[1].trim()) return null;
    return { action: write[2] === "設定" ? "set" : "edit", objective: write[1].trim() };
  }

  // These actions take no arguments. An explicit /goal edit always keeps its raw objective.
  const invocation = /^\/goal\s+(pause|resume|clear)(?:\s*(?:を\s*)?(?:実行|使って|使用))?$/i.exec(request);
  if (invocation) return { action: invocation[1].toLowerCase(), objective: "" };

  const command = /^\/goal(?:[ \t\u3000](.*))?$/i.exec(text);
  if (!command) return null;
  const argument = command[1]?.trim() || "";
  const reserved = /^(pause|resume|clear|edit)(?![\w.-])(.*)$/i.exec(argument);
  // An attached question or negation (e.g. /goal resumeしないで) is never a new objective.
  if (reserved?.[2] && !/^\s/.test(reserved[2])) return null;
  const action = reserved?.[1].toLowerCase() || (argument ? "set" : "get");
  const objective = reserved ? reserved[2].trim() : argument;
  return { action, objective };
}

export async function executeCodexGoalCommand({ goalCommand, client, threadId }, current) {
  if (!goalCommand) return { status: "goal_command_required" };
  const { action, objective } = goalCommand;
  if ((objective && action !== "edit" && action !== "set") || Array.from(objective).length > 4000) {
    return { status: "invalid_goal" };
  }

  const failed = { status: "goal_operation_failed" };
  const applied = { status: "applied", action };
  try {
    if (action === "clear") {
      const { cleared } = await client.request("thread/goal/clear", { threadId }, 10000);
      return typeof cleared === "boolean" ? { ...applied, goal: null, cleared } : failed;
    }
    const { goal } = await client.request("thread/goal/get", { threadId }, 10000);
    if (!current()) return { status: "context_expired" };
    if (goal !== null && goal?.threadId !== threadId) return failed;
    if (action === "get") return { ...applied, goal };
    if (action === "edit" && !objective) return { ...applied, goal, usage: "/goal edit <objective>" };
    if (action === "set" && goal && goal.status !== "complete") return { status: "goal_exists" };
    if (action !== "set" && !goal) return { status: "goal_not_found" };

    const status = action === "pause" || (action === "edit" && goal.status === "paused") ? "paused" : "active";
    const updated = await client.request("thread/goal/set", { threadId, status, ...(objective ? { objective } : {}) }, 10000);
    if (updated?.goal?.threadId !== threadId || updated.goal.status !== status) return failed;
    return { ...applied, goal: updated.goal };
  } catch {
    return failed;
  }
}
