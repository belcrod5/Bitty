#!/usr/bin/env node
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { requestControl, resolveControlSocket } from "../../bitty-session-orchestrator/scripts/runner-control.mjs";

const usage = "bitty-alarms.mjs list | change '<JSON with baseRevision and action>'";
async function main() {
  const [command, input, ...rest] = process.argv.slice(2);
  if (command === "--help") return console.log(usage);
  const change = command === "change";
  if ((change ? !input : command !== "list" || input !== undefined) || rest.length) throw new Error();
  if (change && !JSON.parse(input)?.baseRevision) throw new Error();

  const root = path.resolve(process.env.BITTY_REPO_ROOT || path.join(import.meta.dirname, "../../.."));
  const env = await fs.readFile(path.join(root, "private_runner/.env"), "utf8").then(parseEnv, error => {
    if (error.code !== "ENOENT") throw error;
    return {};
  });
  const socket = await resolveControlSocket(root, process.env.RUNNER_CONTROL_SOCKET || env.RUNNER_CONTROL_SOCKET);
  const tokenPath = path.resolve(root, process.env.BITTY_RUNNER_TOKEN_FILE || process.env.RUNNER_TOKEN_FILE
    || env.RUNNER_TOKEN_FILE || "private_runner/logs/runner-token");
  const stat = await fs.lstat(tokenPath);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error();
  const token = (await fs.readFile(tokenPath, "utf8")).trim();
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw new Error();
  const response = await requestControl(socket, "/alarms", {
    method: change ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(change && { "content-type": "application/json" }) },
    body: input, timeout: 10_000,
  });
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
