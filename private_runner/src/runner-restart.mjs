import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync, closeSync, constants, existsSync, openSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { agentError } from "./agent/agent-protocol.mjs";

const failureStages = new Set(["prepare", "handoff", "codex", "runner"]);
const failurePath = root => path.join(root, "private_runner/logs/runner-restart-failure.json");

// The successor may never reach the point where its control socket is available.
export function recordRestartFailure(root, stage) {
  if (!failureStages.has(stage)) return;
  const failure = { id: randomUUID(), at: new Date().toISOString(), stage };
  const file = failurePath(root);
  try {
    // Bootstrap owns the logs symlink. Creating a local directory here would block it.
    writeFileSync(file + "." + failure.id, JSON.stringify(failure), { mode: 0o600, flag: "wx" });
    renameSync(file + "." + failure.id, file);
  } catch {
    console.warn("[runner] could not save restart failure");
  }
}

function latestFailure(root) {
  try {
    const { id, at, stage } = JSON.parse(readFileSync(failurePath(root), "utf8"));
    if (typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
      && typeof at === "string" && new Date(at).toISOString() === at && failureStages.has(stage)) return { id, at, stage };
  } catch { /* Missing or incomplete history must never block a connection. */ }
}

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
      const previousFailure = latestFailure(root)?.id;
      function failed() {
        if (request !== scheduled || scheduled.state !== "starting") return;
        scheduled.state = "failed";
        if (latestFailure(root)?.id === previousFailure) recordRestartFailure(root, "handoff");
        console.warn("[runner] restart handoff failed, check run-local.log");
      }
      try {
        const child = launch(checkout(root, scheduled.target));
        child.once("error", failed);
        // macOS open acknowledges delivery before the new supervisor starts.
        // Elapsed time cannot prove that the old Runner is safe to use again.
        child.once("exit", code => { if (code !== 0) failed(); });
      } catch {
        failed();
      }
    }, 10_000);
  }

  return {
    changed,
    unreadFailure() {
      const failure = latestFailure(root);
      if (!failure) return;
      try {
        if (readFileSync(failurePath(root) + ".ack", "utf8") === failure.id) return;
      } catch { /* No acknowledgement yet. */ }
      return failure;
    },
    acknowledgeFailure(id) {
      if (typeof id !== "string" || latestFailure(root)?.id !== id) return;
      // A separate acknowledgement cannot delete a newer failure recorded by the launcher.
      try {
        writeFileSync(failurePath(root) + ".ack", id, {
          mode: 0o600,
          flag: constants.O_CREAT | constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW,
        });
      } catch { console.warn("[runner] could not acknowledge restart failure"); }
    },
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
