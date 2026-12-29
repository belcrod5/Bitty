#!/usr/bin/env node
import path from "node:path";
import { requestLocalRunner } from "../../../private_runner/tools/local-runner.mjs";

const usage = "bitty-restart.mjs schedule [current|main|/absolute/worktree] | status | cancel";
const [command, target, ...rest] = process.argv.slice(2);
if (command === "--help") {
  console.log(usage);
} else if (rest.length || !["schedule", "status", "cancel"].includes(command)
    || (target !== undefined && (command !== "schedule" || !["main", "current"].includes(target) && !path.isAbsolute(target)))) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    const root = path.resolve(process.env.BITTY_REPO_ROOT || path.join(import.meta.dirname, "../../.."));
    const response = await requestLocalRunner(root, "/runner/restart",
      { schedule: "POST", status: "GET", cancel: "DELETE" }[command],
      command === "schedule" ? JSON.stringify({ target: target ?? "current" }) : undefined);
    const data = await response.json();
    if (!response.ok) {
      console.error(JSON.stringify({ status: response.status, error: data.error }));
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(data));
    }
  } catch {
    console.error("Runner control unavailable. Check the local Runner and token file.");
    process.exitCode = 1;
  }
}
