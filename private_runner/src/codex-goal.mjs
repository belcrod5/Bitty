// Only the original, single text block may select the operation or supply its objective.
export function parseCodexGoalCommand(input) {
  if (input?.blocks?.length !== 1 || input.blocks[0].type !== "text") return null;
  const command = /^\/goal(?:[ \t\u3000](.*))?$/i.exec(input.blocks[0].text.trim());
  if (!command) return null;
  const argument = command[1]?.trim() || "";
  const reserved = /^(pause|resume|clear|edit)(?:\s+(.*))?$/i.exec(argument);
  const action = reserved?.[1].toLowerCase() || (argument ? "set" : "get");
  const objective = reserved ? reserved[2] || "" : argument;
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
