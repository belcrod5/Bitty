#!/usr/bin/env node
import path from "node:path";
import { requestLocalRunner } from "../../../private_runner/tools/local-runner.mjs";

const usage = "bitty-restart.mjs schedule [current|main|/absolute/worktree] | build ios|macos|both [--restart] | status | cancel";
const [command, target, ...rest] = process.argv.slice(2);
const build = command === "build";
const valid = build
  ? ["ios", "macos", "both"].includes(target) && (!rest.length || (rest.length === 1 && rest[0] === "--restart"))
  : !rest.length && ["schedule", "status", "cancel"].includes(command)
    && (target === undefined || (command === "schedule" && (["main", "current"].includes(target) || path.isAbsolute(target))));
if (command === "--help") {
  console.log(usage);
} else if (!valid) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    const root = path.resolve(process.env.BITTY_REPO_ROOT || path.join(import.meta.dirname, "../../.."));
    const response = build
      ? await requestLocalRunner(root, "/runner/build", "POST", JSON.stringify({ platform: target, restart: rest.length === 1 }))
      : await requestLocalRunner(root, "/runner/restart",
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
