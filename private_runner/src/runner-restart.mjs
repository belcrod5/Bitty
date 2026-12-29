import { execFileSync, spawn } from "node:child_process";
import { accessSync, closeSync, constants, existsSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { agentError } from "./agent/agent-protocol.mjs";

// Only the fixed entry point in the main checkout or a registered sibling
// sharing this Runner's state may be launched. Check again at handoff.
function checkout(root, requested) {
  const entries = execFileSync("git", ["-C", root, "worktree", "list", "--porcelain", "-z"],
    { encoding: "utf8", timeout: 3000 }).split("\0\0").map(entry => entry.split("\0")[0].slice("worktree ".length));
  const main = entries[0];
  const target = requested === "current" ? root : requested === "main" ? main : requested;
  if (!target || !entries.includes(target) || realpathSync(target) !== target) throw new Error("unknown checkout");
  if (target !== main) {
    const envFile = path.join(main, ".env");
    const env = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
    const trees = path.resolve(main, env.BITTY_WORKTREE_ROOT || "../bitty-worktree");
    if (trees === "/" || !target.startsWith(trees + "/")) throw new Error("outside worktree root");
    const pointer = path.join(target, ".git");
    const gitDir = readFileSync(pointer, "utf8").trim().slice("gitdir: ".length);
    if (path.dirname(gitDir) !== path.join(main, ".git/worktrees") ||
        readFileSync(path.join(gitDir, "gitdir"), "utf8").trim() !== pointer) throw new Error("invalid worktree");
  }
  if (realpathSync(path.join(target, "private_runner/logs")) !== realpathSync(path.join(root, "private_runner/logs"))) {
    throw new Error("different Runner state");
  }
  for (const name of ["restart-keep-token.sh", "run-local.sh"]) {
    const script = path.join(target, "private_runner", name);
    if (realpathSync(script) !== script || !statSync(script).isFile()) throw new Error("invalid script");
    accessSync(script, constants.X_OK);
  }
  return target;
}

function launch(target) {
  // The agent, old supervisor and their pipes all disappear during restart.
  // Launch Services takes over on installed Macs. Otherwise the detached
  // script itself stays the foreground supervisor, without a second fork.
  const env = { ...process.env, RUN_LOCAL_RESTART_DETACHED: "0", RUN_LOCAL_INTERNAL_LAUNCH: "1", RUN_LOCAL_FOREGROUND: "1" };
  for (const key of ["BITTY_RUNNER_APP", "BITTY_RUNNER_PREVIOUS", "BITTY_RUNNER_LOGIN", "RUN_LOCAL_DEFERRED_RESTART"]) delete env[key];
  const fd = openSync(path.join(target, "private_runner/logs/run-local.log"),
    constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    const child = spawn(path.join(target, "private_runner/restart-keep-token.sh"), ["--mode", "full"],
      { cwd: target, env, detached: true, stdio: ["ignore", fd, fd] });
    child.unref();
    return child;
  } finally {
    closeSync(fd);
  }
}

export function createRunnerRestart({ root, busy }) {
  let pending = 0;
  let timer;
  let request = null;
  let closed = false;

  function changed() {
    if (request?.state !== "waiting") return;
    if (pending || busy()) {
      clearTimeout(timer);
      timer = null;
      return;
    }
    if (timer) return;
    const scheduled = request;
    timer = setTimeout(() => {
      timer = null;
      if (scheduled !== request || pending || busy()) return;
      scheduled.state = "starting";
      function failed() {
        if (request !== scheduled || scheduled.state !== "starting") return;
        clearTimeout(timer);
        timer = null;
        scheduled.state = "failed";
        console.warn("[runner] restart handoff failed, check run-local.log");
      }
      try {
        const child = launch(checkout(root, scheduled.target));
        child.once("error", failed);
        child.once("exit", code => { if (code !== 0) failed(); });
        // A successful macOS open only acknowledges delivery. If this Runner
        // is still alive after the preflight, release its admission gate.
        timer = setTimeout(failed, 120_000);
      } catch {
        failed();
      }
    }, 10_000);
  }

  return {
    changed,
    beginOperation() {
      if (closed || request?.state === "starting") throw agentError("backend_unavailable", "Runner is restarting", { retryable: true });
      pending++;
      changed();
      return () => { pending--; changed(); };
    },
    get starting() { return closed || request?.state === "starting"; },
    close() { closed = true; clearTimeout(timer); request = null; },
    control(method, target) {
      if (closed) return { error: "runner_stopping" };
      if (method === "POST") {
        try { target = checkout(root, target); }
        catch { return { error: "invalid_restart_target" }; }
        if (request && request.state !== "failed") {
          if (target !== request.target) return { error: "restart_already_scheduled" };
        } else {
          request = { target, state: "waiting" };
          changed();
        }
      } else if (method === "DELETE") {
        if (request?.state === "starting") return { error: "restart_in_progress" };
        clearTimeout(timer);
        timer = null;
        request = null;
      }
      return { current: root, state: "none", ...request };
    },
  };
}
