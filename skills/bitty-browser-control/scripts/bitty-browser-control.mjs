#!/usr/bin/env node
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { requestControl, resolveControlSocket } from "../../bitty-session-orchestrator/scripts/runner-control.mjs";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const desktopFailures = ["desktop_app_not_installed", "desktop_app_invalid", "desktop_app_update_required", "desktop_display_unavailable", "desktop_control_busy", "desktop_permission_required", "desktop_control_unavailable"];
const usage = "bitty-browser-control.mjs request|replace --desktop --context <ctx> --label <label> | cancel --context <ctx> --request <UUID> | status --request <UUID>";
async function root() {
  if (process.env.BITTY_REPO_ROOT) return path.resolve(process.env.BITTY_REPO_ROOT);
  for (let directory = process.cwd();; directory = path.dirname(directory)) {
    if (await fs.stat(path.join(directory, "private_runner/src/server-runtime.mjs")).then((s) => s.isFile(), () => false)) return directory;
    if (path.dirname(directory) === directory) throw new Error("Set BITTY_REPO_ROOT to the running Runner repository");
  }
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "--help") { console.log(usage); return; }
  const options = {};
  while (args.length) {
    const key = args.shift(); const value = key === "--desktop" ? true : args.shift();
    if (!key?.startsWith("--") || !value || typeof value === "string" && value.startsWith("--") || Object.hasOwn(options, key)) throw new Error(usage);
    options[key] = value;
  }
  const allowed = ["request", "replace"].includes(command) ? ["--context", "--desktop", "--label"]
    : command === "cancel" ? ["--context", "--request"] : ["--request"];
  if (!["request", "replace", "cancel", "status"].includes(command) || Object.keys(options).some((key) => !allowed.includes(key))
    || allowed.some((key) => !options[key])) throw new Error(usage);
  if (options["--request"] && !uuid.test(options["--request"])) throw new Error("Invalid request ID");
  const repo = await root();
  const tokenPath = path.resolve(repo, process.env.BITTY_RUNNER_TOKEN_FILE || process.env.RUNNER_TOKEN_FILE || "private_runner/logs/runner-token");
  const stat = await fs.lstat(tokenPath);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error("Runner token must be an owner-only regular file");
  const token = (await fs.readFile(tokenPath, "utf8")).trim();
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw new Error("Invalid Runner token");
  const socketPath = await resolveControlSocket(repo);
  const request = async (pathname, body) => {
    const response = await requestControl(socketPath, pathname, {
      method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), timeout: 10_000,
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error("Mac control request unavailable"), { code: ["context_expired", "capability_unsupported", "session_unresolved", "request_conflict", "request_unavailable", "capacity_exceeded", "desktop_control_busy"].includes(result.status) ? result.status : "unavailable" });
    // Do not forward arbitrary server response fields to the model.
    if (result.requestId !== (body?.requestId || pathname.split("/").at(-1))
      || !["preparing", "pending", "starting", "active", "completed", "cancelled", "expired", "invalidated", "failed", "control_status_unknown", "not_found"].includes(result.status)) throw new Error("Invalid control status");
    return { requestId: result.requestId, status: result.status, ...(result.inputStatusUnknown === true ? { inputStatusUnknown: true } : {}),
      ...(desktopFailures.includes(result.failureCode) ? { failureCode: result.failureCode } : {}) };
  };
  if (command === "status" || command === "cancel") {
    console.log(JSON.stringify(await request(`/browser-control/requests/${options["--request"]}${command === "cancel" ? "/cancel" : ""}`,
      command === "cancel" ? { requestId: options["--request"], context: options["--context"] } : undefined)));
    return;
  }
  const id = randomUUID();
  console.log(JSON.stringify({ requestId: id, status: "requesting" }));
  const result = await request("/browser-control/requests", {
    requestId: id, context: options["--context"], ...(command === "replace" ? { replace: true } : {}), target: { kind: "desktop", label: options["--label"] },
  });
  console.log(JSON.stringify(result));
}
main().catch((error) => {
  const hints = {
    desktop_control_busy: "The Mac is already reserved by another control panel. Ask the user to close that panel; do not cancel another conversation or device.",
    capacity_exceeded: "The control panel limit was reached. Close an old panel before retrying.",
    context_expired: "This chat operation context expired. Ask the user to send a new request from the intended chat.",
    request_unavailable: "This request does not belong to the current conversation or device. Use a new request from the intended chat.",
    request_conflict: "This request ID was already used with different metadata. Use a new request ID.",
    capability_unsupported: "This chat context does not support a private control panel.",
    session_unresolved: "The current chat session is not ready. Ask the user to try again once the session starts.",
  };
  console.error(Object.hasOwn(hints, error?.code) ? `${error.code}: ${hints[error.code]}` : "Mac control unavailable. Use --help for usage; recover an issued request with status --request UUID."); process.exitCode = 1;
});
