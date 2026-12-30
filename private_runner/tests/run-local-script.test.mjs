import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("run-local shell scripts are syntactically valid", () => {
  for (const scriptPath of [
    "private_runner/run-local.sh",
    "private_runner/restart-keep-token.sh",
    "private_runner/src/run-local-public-runner.sh",
    "private_runner/src/codex-version-gate.sh",
  ]) {
    const result = spawnSync("bash", ["-n", scriptPath], {
      encoding: "utf8",
    });
    assert.equal(
      result.status,
      0,
      `${scriptPath}\nstdout=${result.stdout}\nstderr=${result.stderr}`
    );
  }
});

test("restart-keep-token prefers the local token, falls back to main, and preserves arguments", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "bitty-restart-keep-token-"));
  const mainRoot = join(repoRoot, "main");
  const worktreeRoot = join(repoRoot, "worktree");
  const runnerDir = join(worktreeRoot, "private_runner");
  const localTokenPath = join(runnerDir, "custom/token");
  const mainCustomTokenPath = join(mainRoot, "private_runner/custom/token");
  const mainDefaultTokenPath = join(mainRoot, "private_runner/logs/runner-token");
  const captureDir = join(repoRoot, "capture");
  mkdirSync(join(mainRoot, "private_runner/custom"), { recursive: true });
  mkdirSync(join(mainRoot, "private_runner/logs"), { recursive: true });
  mkdirSync(join(runnerDir, "custom"), { recursive: true });
  mkdirSync(captureDir);
  copyFileSync("private_runner/restart-keep-token.sh", join(runnerDir, "restart-keep-token.sh"));
  writeFileSync(
    join(worktreeRoot, ".env"),
    `RESTART_KEEP_TOKEN_ROOT_ONLY=must-not-leak\nBITTY_MAIN_REPO_ROOT=${mainRoot}\n`
  );
  writeFileSync(join(runnerDir, ".env"), "RUNNER_TOKEN_FILE=private_runner/custom/token\n");
  writeFileSync(localTokenPath, "local-runner-token\n");
  writeFileSync(mainCustomTokenPath, "main-custom-token\n");
  writeFileSync(mainDefaultTokenPath, "main-default-token\n");
  writeFileSync(
    join(runnerDir, "run-local.sh"),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s' "$RUN_LOCAL_RUNNER_TOKEN" >"$CAPTURE_DIR/token"
printf '%s\n' "$@" >"$CAPTURE_DIR/arguments"
printf '%s' "\${RUNNER_TOKEN_FILE-}" >"$CAPTURE_DIR/token-file"
printf '%s' "\${RESTART_KEEP_TOKEN_ROOT_ONLY-unset}" >"$CAPTURE_DIR/root-only"
`
  );
  chmodSync(join(runnerDir, "run-local.sh"), 0o755);

  const env = { ...process.env, CAPTURE_DIR: captureDir };
  delete env.RESTART_KEEP_TOKEN_ROOT_ONLY;
  delete env.RUNNER_TOKEN_FILE;
  const run = () =>
    spawnSync("bash", [join(runnerDir, "restart-keep-token.sh"), "--mode", "runner-only"], {
      encoding: "utf8",
      env,
    });

  try {
    const local = run();
    assert.equal(local.status, 0, `stdout=${local.stdout}\nstderr=${local.stderr}`);
    assert.equal(readFileSync(join(captureDir, "token"), "utf8"), "local-runner-token");
    assert.equal(
      readFileSync(join(captureDir, "token-file"), "utf8"),
      "private_runner/custom/token"
    );

    rmSync(localTokenPath);
    rmSync(join(runnerDir, ".env"));
    const fallback = run();
    assert.equal(fallback.status, 0, `stdout=${fallback.stdout}\nstderr=${fallback.stderr}`);
    assert.equal(readFileSync(join(captureDir, "token"), "utf8"), "main-default-token");
    assert.equal(
      readFileSync(join(captureDir, "arguments"), "utf8"),
      "restart\n--mode\nrunner-only\n"
    );
    assert.equal(readFileSync(join(captureDir, "token-file"), "utf8"), "");
    assert.equal(readFileSync(join(captureDir, "root-only"), "utf8"), "unset");

    rmSync(join(worktreeRoot, ".env"));
    env.BITTY_MAIN_REPO_ROOT = mainRoot;
    const exportedFallback = run();
    assert.equal(
      exportedFallback.status,
      0,
      `stdout=${exportedFallback.stdout}\nstderr=${exportedFallback.stderr}`
    );
    assert.equal(readFileSync(join(captureDir, "token"), "utf8"), "main-default-token");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("restart-keep-token fails without a non-empty readable token before calling run-local", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "bitty-restart-keep-token-invalid-"));
  const mainRoot = join(repoRoot, "main");
  const worktreeRoot = join(repoRoot, "worktree");
  const runnerDir = join(worktreeRoot, "private_runner");
  const tokenPath = join(runnerDir, "logs/runner-token");
  const mainTokenPath = join(mainRoot, "private_runner/logs/runner-token");
  const calledPath = join(repoRoot, "run-local-called");
  mkdirSync(join(mainRoot, "private_runner/logs"), { recursive: true });
  mkdirSync(join(runnerDir, "logs"), { recursive: true });
  copyFileSync("private_runner/restart-keep-token.sh", join(runnerDir, "restart-keep-token.sh"));
  writeFileSync(join(worktreeRoot, ".env"), `BITTY_MAIN_REPO_ROOT=${mainRoot}\n`);
  writeFileSync(
    join(runnerDir, "run-local.sh"),
    `#!/usr/bin/env bash
touch "$RUN_LOCAL_CALLED_PATH"
`
  );
  chmodSync(join(runnerDir, "run-local.sh"), 0o755);

  const run = (tokenFile) => {
    const env = {
      ...process.env,
      RUN_LOCAL_CALLED_PATH: calledPath,
    };
    delete env.RUNNER_TOKEN_FILE;
    delete env.RESTART_KEEP_TOKEN_MISSING_ROOT;
    if (tokenFile) env.RUNNER_TOKEN_FILE = tokenFile;
    return spawnSync("bash", [join(runnerDir, "restart-keep-token.sh")], {
      encoding: "utf8",
      env,
    });
  };

  try {
    const missing = run();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /runner token file is not readable/);

    writeFileSync(mainTokenPath, "\n");
    const empty = run();
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /runner token file is empty/);

    rmSync(mainTokenPath);
    writeFileSync(tokenPath, "local-token\n");
    chmodSync(tokenPath, 0o000);
    const unreadable = run();
    assert.equal(unreadable.status, 1);
    assert.match(unreadable.stderr, /runner token file is not readable/);

    chmodSync(tokenPath, 0o600);
    rmSync(tokenPath);
    writeFileSync(mainTokenPath, "main-token\n");
    const absolute = run(join(worktreeRoot, "absolute-token"));
    assert.equal(absolute.status, 1);
    assert.match(absolute.stderr, /absolute-token/);

    writeFileSync(
      join(worktreeRoot, ".env"),
      "BITTY_MAIN_REPO_ROOT=$RESTART_KEEP_TOKEN_MISSING_ROOT\n"
    );
    const invalidEnv = run();
    assert.equal(invalidEnv.status, 1);
    assert.match(invalidEnv.stderr, /failed to load .*\.env/);

    assert.throws(() => readFileSync(calledPath), { code: "ENOENT" });
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("Codex version gate rejects old versions and accepts the minimum", () => {
  const runGate = (version) => spawnSync("bash", ["-c", `
    source private_runner/src/codex-version-gate.sh
    CODEX_ENABLE=1
    codex() { printf '%s\\n' 'codex-cli ${version}'; }
    require_codex_minimum_version
  `], { encoding: "utf8" });

  assert.equal(runGate("0.145.0").status, 0);
  const old = runGate("0.144.9");
  assert.equal(old.status, 1);
  assert.match(old.stderr, /0\.145\.0以上へ更新/);
});

test("Cloudflare tunnel startup and preflight are explicit opt-in", async () => {
  const runLocal = await readFile("private_runner/run-local.sh", "utf8");
  const publicRunner = await readFile("private_runner/src/run-local-public-runner.sh", "utf8");

  assert.match(runLocal, /CLOUDFLARE_TUNNEL_ENABLE="\$\{CLOUDFLARE_TUNNEL_ENABLE:-0\}"/);
  assert.match(runLocal, /--cloudflare-tunnel\)/);
  assert.match(runLocal, /cloudflare_tunnel_arg="--cloudflare-tunnel"/);
  assert.match(runLocal, /start_screen_supervisor "\$RUN_LOCAL_SCREEN_SESSION" "\$SCRIPT_PATH" start "\$\{mode_arg\[@\]\}" \$\{cloudflare_tunnel_arg:\+"\$cloudflare_tunnel_arg"\}/);
  assert.match(runLocal, /start_nohup_supervisor 1 1 0 start "\$\{mode_arg\[@\]\}" \$\{cloudflare_tunnel_arg:\+"\$cloudflare_tunnel_arg"\}/);
  assert.doesNotMatch(runLocal, /cloudflare_tunnel_arg=\(\)/);
  assert.match(runLocal, /if \[ "\$CLOUDFLARE_TUNNEL_ENABLE" = "1" \]; then\s+mkdir -p "\$SCRIPT_DIR\/logs"\s+echo "\[run-local\] starting cloudflared tunnel/s);
  assert.match(publicRunner, /preflight_cloudflare_tunnel\(\) \{\s+if \[ "\$CLOUDFLARE_TUNNEL_ENABLE" != "1" \]; then\s+return 0/s);
});

test("full startup waits for Codex health before spawning Runner", async () => {
  const runLocal = await readFile("private_runner/run-local.sh", "utf8");
  const codexStart = runLocal.indexOf('CODEX_CMD=(codex app-server');
  const healthWait = runLocal.indexOf('codex app-server did not become healthy within 10s');
  const runnerStart = runLocal.indexOf('exec node "$SCRIPT_DIR/server.mjs"');

  assert.ok(codexStart >= 0);
  assert.ok(healthWait > codexStart);
  assert.ok(runnerStart > healthWait);
  assert.match(runLocal, /curl -fsS --max-time 1 "\$url"/);
  assert.match(runLocal, /for _ in 1 2 3 .* 49 50;/);
});

test("shared Codex startup enables questions before any thread is loaded", async () => {
  const runLocal = await readFile("private_runner/run-local.sh", "utf8");
  const command = runLocal.match(/^  CODEX_CMD=\(codex app-server .+\)$/m)?.[0];
  assert.ok(command);
  const result = spawnSync("bash", ["-c", `${command}\nprintf '%s\\n' "\${CODEX_CMD[@]}"`], {
    encoding: "utf8", env: { ...process.env, CODEX_APP_SERVER_LISTEN: "ws://127.0.0.1:4500" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "codex", "app-server", "--listen", "ws://127.0.0.1:4500", "-c", "features.default_mode_request_user_input=true",
  ]);
});

test("bootstrap uses a standalone clone as its own main repository", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "bitty-standalone-clone-"));
  const fakeBin = join(repoRoot, "bin");
  mkdirSync(join(repoRoot, ".git"));
  mkdirSync(join(repoRoot, "private_runner"));
  mkdirSync(fakeBin);
  writeFileSync(join(repoRoot, "private_runner/package.json"), "{}\n");
  writeFileSync(join(fakeBin, "npm"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(fakeBin, "npm"), 0o755);

  try {
    const result = spawnSync(
      "bash",
      [
        "scripts/worktree/bootstrap-local.sh",
        "--repo-root",
        repoRoot,
        "--env",
        "--private-runner",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` },
      }
    );
    assert.equal(result.status, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("bootstrap shares worktree runner data with main and is idempotent", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "bitty-bootstrap-shared-runner-data-"));
  const mainRoot = join(repoRoot, "main");
  const worktreeRoot = join(repoRoot, "worktree");
  const mainLogs = join(mainRoot, "private_runner/logs");
  const worktreeLogs = join(worktreeRoot, "private_runner/logs");
  mkdirSync(join(mainRoot, "private_runner"), { recursive: true });
  mkdirSync(join(worktreeRoot, "private_runner"), { recursive: true });

  const run = () => spawnSync(
    "bash",
    ["scripts/worktree/bootstrap-local.sh", "--repo-root", worktreeRoot],
    {
      encoding: "utf8",
      env: { ...process.env, BITTY_MAIN_REPO_ROOT: mainRoot },
    }
  );

  try {
    const linked = run();
    assert.equal(linked.status, 0, `stdout=${linked.stdout}\nstderr=${linked.stderr}`);
    assert.equal(lstatSync(worktreeLogs).isSymbolicLink(), true);
    assert.equal(realpathSync(worktreeLogs), realpathSync(mainLogs));

    writeFileSync(join(mainLogs, "codex_schedules.json"), "{}\n");
    assert.equal(readFileSync(join(worktreeLogs, "codex_schedules.json"), "utf8"), "{}\n");

    const repeated = run();
    assert.equal(repeated.status, 0, `stdout=${repeated.stdout}\nstderr=${repeated.stderr}`);
    assert.equal(realpathSync(worktreeLogs), realpathSync(mainLogs));
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("bootstrap preserves and rejects an existing non-empty worktree runner data directory", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "bitty-bootstrap-runner-data-conflict-"));
  const mainRoot = join(repoRoot, "main");
  const worktreeRoot = join(repoRoot, "worktree");
  const worktreeLogs = join(worktreeRoot, "private_runner/logs");
  const existingStore = join(worktreeLogs, "codex_schedules.json");
  mkdirSync(join(mainRoot, "private_runner"), { recursive: true });
  mkdirSync(worktreeLogs, { recursive: true });
  writeFileSync(existingStore, "existing\n");

  try {
    const result = spawnSync(
      "bash",
      ["scripts/worktree/bootstrap-local.sh", "--repo-root", worktreeRoot],
      {
        encoding: "utf8",
        env: { ...process.env, BITTY_MAIN_REPO_ROOT: mainRoot },
      }
    );
    assert.equal(result.status, 1, `stdout=${result.stdout}\nstderr=${result.stderr}`);
    assert.match(result.stderr, /refusing to replace non-empty private_runner\/logs/);
    assert.equal(lstatSync(worktreeLogs).isDirectory(), true);
    assert.equal(readFileSync(existingStore, "utf8"), "existing\n");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("bootstrap copies a missing runner token from main without overwriting a local token", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "bitty-bootstrap-runner-token-"));
  const mainRoot = join(repoRoot, "main");
  const worktreeRoot = join(repoRoot, "worktree");
  const fakeBin = join(repoRoot, "bin");
  const relativeTokenPath = "private_runner/custom/runner-token";
  const mainTokenPath = join(mainRoot, relativeTokenPath);
  const worktreeTokenPath = join(worktreeRoot, relativeTokenPath);
  mkdirSync(join(mainRoot, "private_runner/custom"), { recursive: true });
  mkdirSync(join(worktreeRoot, "private_runner"), { recursive: true });
  mkdirSync(fakeBin);
  writeFileSync(join(mainRoot, "private_runner/.env"), `RUNNER_TOKEN_FILE=${relativeTokenPath}\n`);
  writeFileSync(mainTokenPath, "main-runner-token\n", { mode: 0o600 });
  writeFileSync(join(worktreeRoot, "private_runner/package.json"), "{}\n");
  writeFileSync(join(fakeBin, "npm"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(fakeBin, "npm"), 0o755);

  const run = () => spawnSync(
    "bash",
    [
      "scripts/worktree/bootstrap-local.sh",
      "--repo-root",
      worktreeRoot,
      "--env",
      "--private-runner",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        BITTY_MAIN_REPO_ROOT: mainRoot,
        PATH: `${fakeBin}:${process.env.PATH}`,
      },
    }
  );

  try {
    const copied = run();
    assert.equal(copied.status, 0, `stdout=${copied.stdout}\nstderr=${copied.stderr}`);
    assert.match(copied.stdout, /copied private_runner\/custom\/runner-token/);
    assert.equal(readFileSync(worktreeTokenPath, "utf8"), "main-runner-token\n");

    writeFileSync(worktreeTokenPath, "local-runner-token\n");
    const preserved = run();
    assert.equal(preserved.status, 0, `stdout=${preserved.stdout}\nstderr=${preserved.stderr}`);
    assert.equal(readFileSync(worktreeTokenPath, "utf8"), "local-runner-token\n");

    writeFileSync(worktreeTokenPath, "");
    const replacedEmpty = run();
    assert.equal(
      replacedEmpty.status,
      0,
      `stdout=${replacedEmpty.stdout}\nstderr=${replacedEmpty.stderr}`
    );
    assert.equal(readFileSync(worktreeTokenPath, "utf8"), "main-runner-token\n");

    rmSync(worktreeTokenPath);
    rmSync(mainTokenPath);
    const missingSource = run();
    assert.equal(
      missingSource.status,
      0,
      `stdout=${missingSource.stdout}\nstderr=${missingSource.stderr}`
    );
    assert.match(missingSource.stderr, /reusable runner token not found/);
    assert.throws(() => readFileSync(worktreeTokenPath), { code: "ENOENT" });

    writeFileSync(mainTokenPath, "");
    writeFileSync(worktreeTokenPath, "");
    const emptySource = run();
    assert.equal(emptySource.status, 0, `stdout=${emptySource.stdout}\nstderr=${emptySource.stderr}`);
    assert.equal(readFileSync(worktreeTokenPath, "utf8"), "");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("bootstrap refuses a runner token path that escapes the repository", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "bitty-bootstrap-runner-token-boundary-"));
  const mainRoot = join(repoRoot, "main/repo");
  const worktreeRoot = join(repoRoot, "worktrees/repo");
  const fakeBin = join(repoRoot, "bin");
  const escapedSource = join(repoRoot, "main/escaped-token");
  const escapedTarget = join(repoRoot, "worktrees/escaped-token");
  mkdirSync(join(mainRoot, "private_runner"), { recursive: true });
  mkdirSync(join(worktreeRoot, "private_runner"), { recursive: true });
  mkdirSync(fakeBin);
  writeFileSync(join(mainRoot, "private_runner/.env"), "RUNNER_TOKEN_FILE=../escaped-token\n");
  writeFileSync(escapedSource, "must-not-copy\n");
  writeFileSync(join(worktreeRoot, "private_runner/package.json"), "{}\n");
  writeFileSync(join(fakeBin, "npm"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(fakeBin, "npm"), 0o755);

  try {
    const result = spawnSync(
      "bash",
      [
        "scripts/worktree/bootstrap-local.sh",
        "--repo-root",
        worktreeRoot,
        "--env",
        "--private-runner",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          BITTY_MAIN_REPO_ROOT: mainRoot,
          PATH: `${fakeBin}:${process.env.PATH}`,
        },
      }
    );
    assert.equal(result.status, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
    assert.match(result.stderr, /refusing runner token path outside repository/);
    assert.throws(() => readFileSync(escapedTarget), { code: "ENOENT" });
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("startup delegates retention to Runner and exports the actual stdout destinations", async () => {
  const runLocal = await readFile("private_runner/run-local.sh", "utf8");
  assert.doesNotMatch(runLocal, /reset_runtime_logs|truncate_log_dir_files/);
  const start = runLocal.indexOf('RUN_LOCAL_LOG_FILE="');
  const exportLine = "export RUN_LOCAL_LOG_FILE CLOUDFLARE_TUNNEL_LOG_FILE";
  const end = runLocal.indexOf(exportLine, start) + exportLine.length;
  assert.ok(start >= 0 && end > start);
  const root = mkdtempSync(join(tmpdir(), "bitty-runtime-log-retention-"));
  try {
    const env = { ...process.env, SCRIPT_DIR: root };
    delete env.RUN_LOCAL_LOG_FILE; delete env.CLOUDFLARE_TUNNEL_LOG_FILE;
    const result = spawnSync("bash", ["-c", runLocal.slice(start, end)
      + '\n"$1" -e \'process.stdout.write(JSON.stringify([process.env.RUN_LOCAL_LOG_FILE, process.env.CLOUDFLARE_TUNNEL_LOG_FILE]))\'', "bash", process.execPath], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [join(root, "logs/run-local.log"), join(root, "logs/cloudflared-tunnel.log")]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("signed app restart stays in foreground, preserves a token or creates one after stop, and reports readiness", t => {
  const root = mkdtempSync(join(tmpdir(), "bitty-runner-app-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runner = join(root, "private_runner");
  for (const dir of ["src", "bin", "logs"]) mkdirSync(join(runner, dir), { recursive: true });
  for (const name of ["restart-keep-token.sh", "run-local.sh", "src/run-local-public-runner.sh", "src/codex-version-gate.sh"]) {
    copyFileSync(join("private_runner", name), join(runner, name));
    chmodSync(join(runner, name), 0o755);
  }
  // Never inspect or signal real system listeners.
  writeFileSync(join(runner, "bin/netstat"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(runner, "bin/lsof"), '#!/bin/bash\ncat "$HOME/fake-listener"\n', { mode: 0o755 });
  writeFileSync(join(runner, "bin/curl"), '#!/bin/bash\ntest "$UNHEALTHY" = 0\n', { mode: 0o755 });
  writeFileSync(join(runner, "bin/node"), `#!/bin/bash
set -eu
case "$1" in
  --input-type=module) echo "$HOME/control.sock" ;;
  -e) echo generated ;;
  */bitty-restart.mjs) echo "$2 $3" >> "$HOME/notifications" ;;
  */notify-operation.mjs) echo "$2\${3:+ $3}" >> "$HOME/notifications" ;;
  */server.mjs)
    test -z "\${BITTY_RUNNER_APP-}\${BITTY_RUNNER_PREVIOUS-}\${RUN_LOCAL_RUNNER_TOKEN-}"
    test "$BITTY_CALL_HISTORY_ENABLED" = 1
    test ! -e /dev/fd/3
    printf '%s' "$RUNNER_TOKEN" >"$HOME/received"
    echo $$ > "$HOME/fake-listener"
    sleep 0.8
    rm "$HOME/fake-listener" ;;
  *) exit 1 ;;
esac`, { mode: 0o755 });
  const token = join(runner, "logs/runner-token");
  const run = (extra = {}) => spawnSync("bash", [join(runner, "restart-keep-token.sh"), "--mode", "runner-only"], {
    encoding: "utf8", timeout: 6000,
    env: { HOME: root, PATH: join(runner, "bin") + ":/usr/bin:/bin", BITTY_RUNNER_APP: "1", BITTY_CALL_HISTORY_ENABLED: "1", UNHEALTHY: "0", ...extra },
  });
  writeFileSync(token, "preserved\n");
  for (const expected of ["preserved", "generated"]) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "1");
    assert.equal(readFileSync(join(root, "received"), "utf8"), expected);
  }
  const login = run({ BITTY_RUNNER_LOGIN: "1" });
  assert.equal(login.status, 0, login.stderr);
  const unhealthy = run({ UNHEALTHY: "1" });
  assert.equal(unhealthy.status, 1);
  assert.equal(unhealthy.stdout, "");
  assert.match(unhealthy.stderr, /Runner did not become healthy/);
  const notifications = () => readFileSync(join(root, "notifications"), "utf8").trim().split("\n");
  assert.equal(run({ BITTY_RUNNER_LOGIN: "1", UNHEALTHY: "1" }).status, 1);
  assert.deepEqual(notifications(), ["runner-restart", "runner-restart", "runner-failure runner"]);
  for (const command of ["start", "restart"]) {
    const result = spawnSync("bash", [join(runner, "run-local.sh"), command, "--mode", "runner-only"], {
      encoding: "utf8", timeout: 6000,
      env: { HOME: root, PATH: "/usr/bin:/bin", BITTY_CALL_HISTORY_ENABLED: "1", UNHEALTHY: "0",
        RUN_LOCAL_FOREGROUND: "1", RUN_LOCAL_INTERNAL_LAUNCH: "1", RUN_LOCAL_RESTART_DETACHED: "0" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(notifications().length, command === "start" ? 3 : 4);
  }
  // Main can advance while dependencies are installed, before the new
  // server process exists. A healthy process may still have old dependencies.
  mkdirSync(join(root, "scripts/worktree"), { recursive: true });
  writeFileSync(join(root, "scripts/worktree/bootstrap-local.sh"), `#!/bin/bash
set -eu
if [ ! -e private_runner/package-lock.json ]; then
  echo '{}' >private_runner/package-lock.json
  git add private_runner/package-lock.json
  git -c user.name=Fixture -c user.email=fixture@example.com commit --no-gpg-sign -qm updated
fi`, { mode: 0o755 });
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  assert.equal(spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com",
    "commit", "--no-gpg-sign", "--allow-empty", "-qm", "initial"], { cwd: root }).status, 0);
  assert.equal(run().status, 0);
  assert.deepEqual(notifications().slice(4), ["schedule current"]);
  writeFileSync(join(runner, "bin/git"), `#!/bin/bash
case "$1" in
  rev-parse) echo before ;;
  diff) test "$4" = before && exit "$GIT_DIFF_STATUS"; exit 128 ;;
esac`, { mode: 0o755 });
  assert.equal(run({ GIT_DIFF_STATUS: "1" }).status, 0);
  assert.equal(run({ GIT_DIFF_STATUS: "128" }).status, 0);
  assert.equal(run({ GIT_DIFF_STATUS: "0" }).status, 0);
  assert.deepEqual(notifications().slice(5), ["schedule current", "runner-failure runner", "runner-restart"]);
  writeFileSync(token, "");
  assert.equal(run().status, 1);
  assert.equal(notifications().at(-1), "runner-failure prepare");
});

test("only explicit restarts can stop a verified shared supervisor, never arbitrary listeners", t => {
  const root = mkdtempSync(join(tmpdir(), "bitty app takeover "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "private_runner/logs"), { recursive: true });
  const script = readFileSync("private_runner/run-local.sh", "utf8");
  const stop = script.slice(script.indexOf("stop_managed_predecessor()"), script.indexOf("wait_for_port_release()"));
  const check = (extra = {}) => spawnSync("bash", ["-c", `
    set -eu
    ${stop}
    ticks=0
    sleep() { ticks=$((ticks + 1)); }
    find_listening_pids() {
      if [ "$1" = 8788 ]; then echo "$runner_pid"; else echo "$codex_pid"; fi
    }
    ps() {
      if [ "$1" = -ww ] && [ "$5" = comm= ]; then echo /bin/codex
      elif [ "$1" = -ww ] && [ "$3" = 222 ]; then echo "$codex_command"
      elif [ "$1" = -ww ]; then echo "bash $HOME/private_runner/$parent_script restart --mode full"
      elif [ "$2" = 222 ]; then echo "  $codex_parent $started"
      else echo 333; fi
    }
    lsof() { echo "n$HOME"; }
    kill() {
      case "$1" in
        -0) [ "$draining" = 1 ]; return ;;
        333)
          runner_pid="$later_runner"
          codex_pid="$later_codex"
          codex_parent="$later_parent"
          started="$later_started" ;;
        -TERM) echo "tick=$ticks"; draining=0 ;;
      esac
      echo "$*"
    }
    stop_managed_predecessor
  `], { encoding: "utf8", env: {
    HOME: root, BITTY_MAIN_REPO_ROOT: root, PATH: "/usr/bin:/bin",
    CODEX_ENABLE: "1", RUNNER_PORT: "8788", LISTEN_PORT: "4500", runner_pid: "111", codex_pid: "222",
    previous_supervisor: "", parent_script: "run-local.sh", codex_parent: "333", automatic_login: "0",
    CODEX_APP_SERVER_LISTEN: "ws://127.0.0.1:4500",
    codex_command: "/bin/codex app-server --listen ws://127.0.0.1:4500 -c some.flag=true",
    draining: "0", started: "start", later_runner: "", later_codex: "222", later_parent: "333", later_started: "start",
    ...extra,
  } });
  for (const extra of [{}, { previous_supervisor: "333" }]) {
    const result = check(extra);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "333");
  }
  for (const extra of [
    { automatic_login: "1" }, { codex_parent: "999" }, { previous_supervisor: "999" },
    { runner_pid: "" }, { runner_pid: "111 444" }, { parent_script: "other.sh" }, { BITTY_MAIN_REPO_ROOT: root + "/other" },
  ]) {
    const result = check(extra);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
  }
  const stuck = check({ draining: "1" });
  assert.equal(stuck.status, 0, stuck.stderr);
  assert.equal(stuck.stdout, "333\ntick=50\n-TERM 222\n");
  for (const extra of [
    { later_runner: "111" }, { later_codex: "444" }, { later_parent: "999" }, { later_started: "new" },
    { codex_command: "/bin/other app-server --listen ws://127.0.0.1:4500" },
    { codex_command: "/bin/other /bin/codex app-server --listen ws://127.0.0.1:4500" },
    { codex_command: "/bin/codex app-server --listen ws://127.0.0.1:45001" },
  ]) {
    const result = check({ draining: "1", ...extra });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "333\n");
  }
});
