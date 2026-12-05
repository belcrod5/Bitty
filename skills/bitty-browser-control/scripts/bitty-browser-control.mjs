#!/usr/bin/env node
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { requestControl, resolveControlSocket } from "../../bitty-session-orchestrator/scripts/runner-control.mjs";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const profileName = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,63}$/u;
const desktopFailures = ["desktop_app_not_installed", "desktop_app_invalid", "desktop_app_update_required", "desktop_display_unavailable", "desktop_control_busy", "desktop_permission_required", "desktop_control_unavailable"];
const usage = "bitty-browser-control.mjs profiles | set-profile --name <name> --profile-id <UUID> | browsers | discover --origin <origin> [--profile <name> | --profile-id <UUID> | --browser-id <UUID>] [--url <observed exact URL>] | request|replace --context <ctx> (--desktop | (--browser-id <UUID> --target-id <CDP page ID> | --cdp-url <local page ws URL>) --origin <origin>) --label <label> | cancel --context <ctx> --request <UUID> | status --request <UUID>";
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
  const allowed = ["request", "replace"].includes(command) ? ["--context", "--desktop", "--cdp-url", "--browser-id", "--target-id", "--origin", "--label"]
    : ["browsers", "profiles"].includes(command) ? [] : command === "set-profile" ? ["--name", "--profile-id"] : command === "discover" ? ["--origin", "--url", "--browser-id", "--profile-id", "--profile"] : command === "cancel" ? ["--context", "--request"] : ["--request"];
  const required = ["request", "replace"].includes(command) ? ["--context", "--label", ...(options["--desktop"] ? [] : ["--origin"])] : command === "discover" ? ["--origin"] : allowed;
  if (!["request", "replace", "browsers", "profiles", "set-profile", "discover", "cancel", "status"].includes(command) || Object.keys(options).some((key) => !allowed.includes(key))
    || required.some((key) => !options[key])) throw new Error(usage);
  if (["request", "replace"].includes(command) && (options["--desktop"]
    ? ["--cdp-url", "--browser-id", "--target-id", "--origin"].some((key) => options[key])
    : !!options["--cdp-url"] === !!options["--browser-id"] || !!options["--browser-id"] !== !!options["--target-id"])) throw new Error(usage);
  if (options["--request"] && !/^[a-f0-9-]{36}$/i.test(options["--request"])) throw new Error("Invalid request ID");
  if (options["--browser-id"] && !uuid.test(options["--browser-id"]) || options["--profile-id"] && !uuid.test(options["--profile-id"]) || ["--browser-id", "--profile-id", "--profile"].filter((key) => options[key]).length > 1) throw new Error("Invalid browser/profile selection");
  if ([options["--name"], options["--profile"]].some((name) => name !== undefined && !profileName.test(name))) throw new Error("Invalid profile name");
  let urlHash;
  if (options["--url"]) {
    const url = new URL(options["--url"]);
    if (options["--url"].length > 8192 || !["http:", "https:"].includes(url.protocol) || url.origin !== options["--origin"]) throw new Error(usage);
    urlHash = createHash("sha256").update(url.href).digest("hex");
  }
  const repo = await root();
  if (["profiles", "set-profile"].includes(command) || options["--profile"]) {
    const file = path.join(repo, "private_runner/logs/browser-control-profiles.json");
    let handle, profiles = {};
    try {
      handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 65536) throw new Error();
      profiles = JSON.parse(await handle.readFile("utf8"));
      if (!profiles || typeof profiles !== "object" || Array.isArray(profiles)
        || Object.entries(profiles).some(([name, id]) => !profileName.test(name) || typeof id !== "string" || !uuid.test(id))) throw new Error();
    } catch (error) {
      if (error.code !== "ENOENT") throw Object.assign(new Error(), { code: "browser_profile_config_invalid" });
    } finally { await handle?.close(); }
    if (command === "profiles") { console.log(JSON.stringify({ profiles })); return; }
    if (command === "set-profile") {
      profiles[options["--name"]] = options["--profile-id"];
      const contents = JSON.stringify(profiles, null, 2) + "\n";
      if (Buffer.byteLength(contents) > 65536) throw new Error("Too many profiles");
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = path.join(path.dirname(file), `.browser-control-profiles-${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
        await fs.rename(temporary, file);
      } finally { await fs.rm(temporary, { force: true }); }
      console.log(JSON.stringify({ name: options["--name"], profileId: options["--profile-id"] })); return;
    }
    if (!Object.hasOwn(profiles, options["--profile"])) throw Object.assign(new Error(), { code: "browser_profile_not_configured" });
    options["--profile-id"] = profiles[options["--profile"]];
  }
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
    if (!response.ok) throw Object.assign(new Error("Browser control request unavailable"), { code: ["browser_extension_not_connected", "browser_extension_ambiguous", "browser_extension_connection_changed", "browser_extension_timeout", "browser_extension_update_required", "context_expired", "capability_unsupported", "session_unresolved", "request_conflict", "request_unavailable", "capacity_exceeded", "desktop_control_busy"].includes(result.status) ? result.status : "unavailable" });
    if (command === "browsers") {
      if (!Array.isArray(result.browsers) || result.browsers.length > 100) throw new Error();
      return { browsers: result.browsers.map((entry) => {
        if (typeof entry?.browserId !== "string" || !uuid.test(entry.browserId)) throw new Error();
        if (entry.profileId !== undefined && (typeof entry.profileId !== "string" || !uuid.test(entry.profileId))) throw new Error();
        return { browserId: entry.browserId, ...(entry.profileId ? { profileId: entry.profileId } : {}) };
      }) };
    }
    if (command === "discover") {
      if (urlHash && result.urlHash !== urlHash) throw Object.assign(new Error(), { code: "browser_extension_update_required" });
      if (typeof result.browserId !== "string" || !uuid.test(result.browserId) || !Array.isArray(result.targets) || result.targets.length > 100) throw new Error();
      if (options["--browser-id"] && result.browserId !== options["--browser-id"]) throw Object.assign(new Error(), { code: "browser_extension_connection_changed" });
      if (result.profileId !== undefined && (typeof result.profileId !== "string" || !uuid.test(result.profileId))) throw new Error();
      if (options["--profile-id"] && result.profileId !== options["--profile-id"]) throw Object.assign(new Error(), { code: result.profileId === undefined ? "browser_extension_update_required" : "browser_extension_connection_changed" });
      return { browserId: result.browserId, ...(result.profileId ? { profileId: result.profileId } : {}), targets: result.targets.map((entry) => {
        if (typeof entry?.targetId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(entry.targetId) || !Number.isSafeInteger(entry.tabId) || entry.tabId < 1 || entry.origin !== options["--origin"]) throw new Error();
        return { targetId: entry.targetId, tabId: entry.tabId, origin: entry.origin };
      }) };
    }
    // Do not forward arbitrary server response fields to the model.
    if (result.requestId !== (body?.requestId || pathname.split("/").at(-1))
      || !["preparing", "pending", "starting", "active", "completed", "cancelled", "expired", "invalidated", "failed", "control_status_unknown", "not_found"].includes(result.status)) throw new Error("Invalid browser input status");
    return { requestId: result.requestId, status: result.status, ...(result.inputStatusUnknown === true ? { inputStatusUnknown: true } : {}),
      ...(desktopFailures.includes(result.failureCode) ? { failureCode: result.failureCode } : {}) };
  };
  if (command === "browsers") { console.log(JSON.stringify(await request("/browser-control/browsers"))); return; }
  if (command === "discover") { console.log(JSON.stringify(await request(`/browser-control/targets?origin=${encodeURIComponent(options["--origin"])}${urlHash ? `&urlHash=${urlHash}` : ""}${options["--browser-id"] ? `&browserId=${encodeURIComponent(options["--browser-id"])}` : ""}${options["--profile-id"] ? `&profileId=${encodeURIComponent(options["--profile-id"])}` : ""}`))); return; }
  if (command === "status" || command === "cancel") {
    console.log(JSON.stringify(await request(`/browser-control/requests/${options["--request"]}${command === "cancel" ? "/cancel" : ""}`,
      command === "cancel" ? { requestId: options["--request"], context: options["--context"] } : undefined)));
    return;
  }
  const id = randomUUID();
  console.log(JSON.stringify({ requestId: id, status: "requesting" }));
  const result = await request("/browser-control/requests", {
    requestId: id, context: options["--context"], ...(command === "replace" ? { replace: true } : {}), target: options["--desktop"] ? { kind: "desktop", label: options["--label"] } : {
      ...(options["--browser-id"] ? { browserId: options["--browser-id"], targetId: options["--target-id"] } : { cdpUrl: options["--cdp-url"] }), origin: options["--origin"], label: options["--label"],
    },
  });
  console.log(JSON.stringify(result));
}
main().catch((error) => {
  const hints = { desktop_control_busy: "The Mac is already reserved by another control panel. Ask the user to close that panel; do not cancel another conversation or device.", capacity_exceeded: "A control panel is already reserved or the panel limit was reached. Close the previous panel or explicitly replace it in the same conversation.", context_expired: "This chat operation context expired. Ask the user to send a new request from the intended chat.", request_unavailable: "This request does not belong to the current conversation or device. Use a new request from the intended chat.", request_conflict: "This request ID was already used with different metadata. Use a new request ID.", capability_unsupported: "This chat context does not support a private control panel.", session_unresolved: "The current chat session is not ready. Ask the user to try again once the session starts.", browser_profile_not_configured: "Unknown saved profile name. Use profiles to list names or set-profile --name <name> --profile-id <UUID> to configure one.", browser_profile_config_invalid: "Saved profile configuration must be an owner-only regular JSON file mapping names to fixed profile UUIDs.", browser_extension_update_required: "Update the Runner, rerun install-extension.mjs --apply and reload the extension before profile-selected or URL-filtered discovery; do not remove it for ordinary updates.", browser_extension_not_connected: "Install the Bitty extension in the intended Chrome profile and keep Chrome running.", browser_extension_ambiguous: "The profile selection is ambiguous; use the intended profile ID from its Bitty popup. Duplicate profile IDs must be resolved before selection.", browser_extension_connection_changed: "The selected connection changed; discover that same tab again with the fixed --profile-id. Old cards cannot use a new connection.", browser_extension_timeout: "The Bitty extension did not reply; check Chrome and its Native Messaging installation." };
  console.error(Object.hasOwn(hints, error?.code) ? `${error.code}: ${hints[error.code]}` : "Browser control unavailable. Use --help for usage; recover an issued request with status --request UUID."); process.exitCode = 1;
});
