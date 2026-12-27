import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const developer = '1) A1 "Developer ID Application: Example"';
const apple = '2) A2 "Apple Development: Example"';

// Real git worktree, mock macOS tools. No access to installed apps or the keychain.
function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bitty setup ")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const main = join(home, "main");
  const checkout = join(home, "work trees", "feat", "example");
  const bin = join(home, "bin");
  const dest = join(home, "Applications", "Bitty Runner.app");
  const env = { HOME: home, PATH: bin + ":" + process.env.PATH, IDS: developer + "\n" + apple };
  const git = (...args) => execFileSync("git", args, { env });
  git("init", "-q", main);
  git("-C", main, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "test", "--allow-empty");
  git("-C", main, "worktree", "add", "-q", "--detach", checkout);
  const runner = join(checkout, "private_runner");
  const entry = join(runner, "scripts/install-macos-runner.sh");
  const source = join(runner, "native/macos-runner");
  for (const dir of [bin, dest, source, join(runner, "scripts")]) mkdirSync(dir, { recursive: true });
  copyFileSync(new URL("../scripts/install-macos-runner.sh", import.meta.url), entry);
  copyFileSync(new URL("../native/macos-runner/app-path.sh", import.meta.url), join(source, "app-path.sh"));
  writeFileSync(join(source, "Info.plist"), "");
  writeFileSync(join(dest, "old"), "original");
  writeFileSync(join(checkout, ".env"), 'BITTY_WORKTREE_ROOT="../work trees"\nBITTY_MAIN_REPO_ROOT="' + main + '"\n');
  const tool = (name, body) => writeFileSync(join(bin, name), "#!/bin/bash\nset -eu\n" + body, { mode: 0o755 });
  tool("xcrun", 'printf "#!/bin/bash\\nexit 0\\n" > "${!#}"; chmod +x "${!#}"');
  tool("plutil", 'echo "$2=$4" >> "$5"');
  tool("security", 'echo "$IDS"');
  tool("codesign", `
    case "$1" in
      --force) echo "$6" >> "$HOME/signed" ;;
      -dv) echo "TeamIdentifier=ABC1234567" >&2 ;;
      --verify)
        [[ "$4" == *com.bitty.private-runner.launcher* && "$4" == *ABC1234567* ]]
        [[ ! -f "$5/old" || "$FAIL" != team ]] ;;
      *) exit 2 ;;
    esac`);
  tool("ditto", 'cp -R "$1" "$2"');
  tool("pgrep", '[[ "$FAIL" == running ]]');
  tool("mv", '[[ "$FAIL" != replace || "$1" != */.bitty-runner.*/Bitty* ]] && /bin/mv "$@"');
  const run = (args = [], extra = {}) => spawnSync("/bin/bash", [entry, ...args], {
    encoding: "utf8", env: { ...env, FAIL: "", ...extra },
  });
  return { home, main, checkout, dest, run };
}

test("installer pins the main checkout and worktree root, prefers Developer ID, allows explicit signing", t => {
  const { run, dest, home, main } = fixture(t);
  assert.equal(run(["--check"], { IDS: "" }).status, 0);
  assert.equal(run(["--sign-only"], { IDS: apple }).status, 0);
  assert.equal(run(["--sign-only", "--identity", "Apple Development: Example"]).status, 0);
  assert.equal(readFileSync(join(dest, "old"), "utf8"), "original");
  const installed = run();
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(readFileSync(join(home, "signed"), "utf8"), "A2\nA2\nA1\n");
  assert.equal(readFileSync(join(dest, "Contents/Info.plist"), "utf8"),
    `BittyMainRoot=${main}\nBittyWorktreeRoot=${home}/work trees\n`);
});

test("installer preserves the previous app on ambiguous identities, unsafe updates and replacement failure", t => {
  const { run, dest, checkout } = fixture(t);
  for (const extra of [{ IDS: "" }, { IDS: developer + "\n" + developer }, { FAIL: "team" }, { FAIL: "running" }, { FAIL: "replace" }]) {
    assert.notEqual(run([], extra).status, 0);
    assert.equal(readFileSync(join(dest, "old"), "utf8"), "original");
  }
  writeFileSync(join(checkout, ".env"), "BITTY_MAIN_REPO_ROOT=/\n");
  assert.notEqual(run().status, 0);
  assert.equal(readFileSync(join(dest, "old"), "utf8"), "original");
});

test("installer and restart link use the same signed app after a Japanese folder rename", t => {
  const { run, dest, home, checkout } = fixture(t);
  const japanese = join(home, "アプリケーション", "Bitty Runner.app");
  renameSync(join(home, "Applications"), join(home, "アプリケーション"));
  const update = run();
  assert.equal(update.status, 0, update.stderr);
  assert.ok(existsSync(join(japanese, "Contents/Info.plist")));
  assert.ok(!existsSync(dest));

  const link = join(checkout, "private_runner/restart-keep-token.sh");
  const script = readFileSync(new URL("../restart-keep-token.sh", import.meta.url), "utf8");
  writeFileSync(link, script.replace("/usr/bin/codesign", "echo verify").replace("/usr/bin/open", "echo open"));
  const restart = (...args) => spawnSync("/bin/bash", [link, ...args], {
    encoding: "utf8", env: { HOME: home, OSTYPE: "darwin", PATH: "/usr/bin:/bin" },
  });
  const result = restart();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(` ${japanese}\nopen -g -a ${japanese} ${link}\n`));
  mkdirSync(dest, { recursive: true });
  assert.ok(restart("--mode", "full").stdout.includes(`open -g -a ${dest} ${link}\n`));
  rmSync(dest, { recursive: true });
  symlinkSync(japanese, dest);
  assert.notEqual(restart().status, 0);
  assert.notEqual(run().status, 0);
});
