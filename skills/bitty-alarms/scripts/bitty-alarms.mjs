#!/usr/bin/env node
import path from "node:path";
import { requestLocalRunner } from "../../../private_runner/tools/local-runner.mjs";

const usage = "bitty-alarms.mjs list | change '<JSON with baseRevision and action>'";
async function main() {
  const [command, input, ...rest] = process.argv.slice(2);
  if (command === "--help") return console.log(usage);
  const change = command === "change";
  if ((change ? !input : command !== "list" || input !== undefined) || rest.length) throw new Error();
  if (change && !JSON.parse(input)?.baseRevision) throw new Error();

  const root = path.resolve(process.env.BITTY_REPO_ROOT || path.join(import.meta.dirname, "../../.."));
  const response = await requestLocalRunner(root, "/alarms", change ? "POST" : "GET", input);
  const data = await response.json();
  if (!response.ok) {
    console.error(JSON.stringify({ status: response.status, error: data.error, message: data.message }));
    process.exitCode = 1;
    return;
  }
  const { revision, alarms, groups, applied, states, command: pending, commandResult } = data;
  console.log(JSON.stringify({ revision, ...(change ? { id: data.id } : { alarms, groups, states }), applied, commandResult,
    ...(pending && { commandResult: pending.expiresAt <= Date.now() ? "expired" : "pending" }) }));
}
main().catch(() => { console.error("Alarm request unavailable. Check Runner and usage. " + usage); process.exitCode = 1; });
