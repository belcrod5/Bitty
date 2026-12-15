import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.RUNNER_SKIP_SERVER_START = "1";
process.env.RUNNER_MOCK = "1";
process.env.RUNNER_TOKEN = process.env.RUNNER_TOKEN || "test-token";

const { __TESTING__ } = await import("../src/server-runtime.mjs");

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "script-execution-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("rejects absolute script paths without explicit confirmation", async () => {
  await withTempDir(async (root) => {
    const scriptPath = path.join(root, "external.sh");
    await writeFile(scriptPath, "echo external\n");

    await assert.rejects(
      __TESTING__.resolveWorkspaceShellScriptTarget(scriptPath),
      /absolute script path requires confirmation/
    );
  });
});

test("accepts confirmed absolute script paths outside the workspace", async () => {
  await withTempDir(async (root) => {
    const nestedDir = path.join(root, "nested");
    const scriptPath = path.join(nestedDir, "external.sh");
    await mkdir(nestedDir);
    await writeFile(scriptPath, "echo external\n");
    const scriptRealPath = await realpath(scriptPath);
    const nestedRealPath = await realpath(nestedDir);

    const target = await __TESTING__.resolveWorkspaceShellScriptTarget(scriptPath, {
      allowExternal: true,
    });

    assert.equal(target.resolved.realPath, scriptRealPath);
    assert.equal(target.resolved.relativePath, scriptRealPath);
    assert.equal(target.cwdAbs, nestedRealPath);
  });
});

test("rejects a scheduled script outside its selected directory", async () => {
  await withTempDir(async (root) => {
    const selectedDirectory = path.join(root, "selected");
    const scriptPath = path.join(root, "outside.sh");
    await mkdir(selectedDirectory);
    await writeFile(scriptPath, "echo outside\n");

    await assert.rejects(
      __TESTING__.resolveWorkspaceShellScriptTarget(scriptPath, {
        allowExternal: true,
        allowedRoot: selectedDirectory,
      }),
      /outside the selected directory/,
    );
  });
});

test("rejects a symlink inside the selected directory that targets an outside script", async () => {
  await withTempDir(async (root) => {
    const selectedDirectory = path.join(root, "selected");
    const outsideScript = path.join(root, "outside.sh");
    const linkedScript = path.join(selectedDirectory, "linked.sh");
    await mkdir(selectedDirectory);
    await writeFile(outsideScript, "echo outside\n");
    await symlink(outsideScript, linkedScript);

    await assert.rejects(
      __TESTING__.resolveWorkspaceShellScriptTarget(linkedScript, {
        allowExternal: true,
        allowedRoot: selectedDirectory,
      }),
      /outside the selected directory/,
    );
  });
});

test("rejects unsupported extensions even when a script extension appears earlier", async () => {
  await withTempDir(async (root) => {
    const scriptPath = path.join(root, "run.command.txt");
    await writeFile(scriptPath, "echo ignored\n");
    await assert.rejects(
      __TESTING__.resolveWorkspaceShellScriptTarget(scriptPath, { allowExternal: true }),
      (error) => error.apiPayload?.error === "script_extension_invalid",
    );
  });
});

for (const extension of ["sh", "comman", "command", "COMMAND"]) {
  test(`nested .${extension} scripts run with Bash in their own directory`, async () => {
    await withTempDir(async (root) => {
      const nestedDir = path.join(root, "nested");
      const scriptPath = path.join(nestedDir, `with spaces.${extension}`);
      await mkdir(nestedDir);
      await writeFile(scriptPath, "pwd\n");
      const job = await __TESTING__.startWorkspaceShellScript(scriptPath, { allowExternal: true });
      assert.equal(job.command, "bash");
      assert.deepEqual(job.args, [await realpath(scriptPath)]);
      assert.equal(job.cwd, await realpath(nestedDir));
      let ended;
      for (let attempt = 0; attempt < 100; attempt++) {
        ended = __TESTING__.listWorkspaceShellScriptJobs().find((item) => item.jobId === job.jobId);
        if (ended.status !== "running") break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(ended.status, "completed");
      assert.equal(ended.stdout.trim(), job.cwd);
      assert.deepEqual(ended.args, job.args);
    });
  });
}


test("script lifecycle reports nonzero and signal exits once without exposing script output", async () => {
  await withTempDir(async (root) => {
    for (const [name, script, expected] of [["success", "exit 0", 0], ["failure", "echo build-step; echo private-data >&2; exit 7", 7], ["signal", "kill -TERM $$", -1]]) {
      const scriptPath = path.join(root, `${name}.sh`);
      await writeFile(scriptPath, `${script}\n`);
      const failures = [];
      const settled = [];
      const job = await __TESTING__.startWorkspaceShellScript(scriptPath, { allowExternal: true, allowedRoot: root, onFailed: (error) => failures.push(error), onSettled: () => settled.push(failures.length) });
      assert.equal(job.exitCode, null, "a running script has no exit code");
      assert.ok(job.startedAtMs > 0);
      let ended;
      for (let attempt = 0; attempt < 100; attempt++) {
        ended = __TESTING__.listWorkspaceShellScriptJobs().find((item) => item.jobId === job.jobId);
        if (ended.status !== "running") break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(ended.exitCode, expected);
      assert.ok(ended.finishedAtMs >= ended.startedAtMs);
      assert.equal(ended.durationMs, ended.finishedAtMs - ended.startedAtMs);
      if (name === "failure") {
        assert.equal(ended.stdout, "build-step\n");
        assert.equal(ended.stderr, "private-data\n");
      }
      if (name === "signal") assert.equal(ended.signal, "SIGTERM");
      assert.equal(failures.length, expected === 0 ? 0 : 1);
      assert.deepEqual(settled, [failures.length]);
      if (failures.length) {
        assert.equal(failures[0].code, "script_failed");
        assert.doesNotMatch(failures[0].message, /private-data/);
      }
    }
  });
});
