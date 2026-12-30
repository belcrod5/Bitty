import { execFileSync, spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";

const scripts = {
  ios: "scripts/ios/build-expo-ios-device.sh",
  macos: "scripts/macos/build-expo-macos.sh",
};

function inputs(platform) {
  return ["expo", `scripts/${platform}`, "scripts/worktree/bootstrap-local.sh", ":!*.md",
    platform === "ios" ? ":!expo/macos" : ":!expo/ios"];
}

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: 5000, stdio: "pipe" }).trim();
}

export function mainRevision(root) {
  if (git(root, "branch", "--show-current") !== "main") throw new Error("not on main");
  // A newer Runner may be running in a worktree while main still has the
  // old scripts that would install stale builds and send their own alerts.
  if (!statSync(path.join(root, "private_runner/src/main-build.mjs")).isFile()) throw new Error("unsupported main");
  return git(root, "rev-parse", "HEAD");
}

export function buildCurrent(root, platform, built, head) {
  if (!built) return false;
  if (built === head) return true;
  return !git(root, "diff", "--no-ext-diff", "--name-only", built, head, "--", ...inputs(platform));
}

export function runBuild(root, platform, revision) {
  const script = path.join(root, scripts[platform]);
  if (realpathSync(script) !== script || !statSync(script).isFile()) throw new Error("invalid build script");
  git(root, "ls-files", "--error-unmatch", "--", scripts[platform]);
  const paths = inputs(platform);
  git(root, "diff", "--quiet", "--no-ext-diff", revision, "--", ...paths);
  // Xcode receives the login environment and reads main's own build settings.
  // The Runner's tokens and checkout-specific overrides must not leak to it.
  const env = { BITTY_BUILD_REVISION: revision, BITTY_MAIN_REPO_ROOT: root };
  for (const key of ["HOME", "USER", "LOGNAME", "LANG", "PATH", "TMPDIR", "SHELL", "DEVELOPER_DIR", "BITTY_MACOS_SIGN_IDENTITY"]) {
    if (process.env[key]) env[key] = process.env[key];
  }

  return new Promise((resolve, reject) => {
    // Only the fixed stage name on fd 3 is needed, never device IDs or signing logs.
    const child = spawn(script, paths, { cwd: root, env, stdio: ["ignore", "ignore", "ignore", "pipe"] });
    let stage = "";
    child.once("error", reject);
    child.stdio[3]?.on("data", data => { stage = (stage + data).slice(0, 16); });
    child.once("close", code => resolve(code === 0 ? null : stage || "build"));
  });
}
