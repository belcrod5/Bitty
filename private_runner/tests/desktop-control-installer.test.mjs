import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
const script = new URL("../scripts/build-macos-desktop-control.sh", import.meta.url);
const mockTool = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2), tool = path.basename(process.argv[1]);
const log = (event) => fs.appendFileSync(process.env.INSTALLER_FIXTURE_LOG, event + '\\n');
const fail = (event) => { log(event); if (process.env.INSTALLER_FIXTURE_FAILURE === event) process.exit(1); };
if (tool === 'security') {
  console.log('  1) 0123456789ABCDEF "Developer ID Application: Installer Fixture"');
} else if (tool === 'xcrun') {
  fail('compile');
  const output = args[args.indexOf('-o') + 1];
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const body = path.basename(output) === 'stop-for-update'
    ? '#!/usr/bin/env node\\nconst fs=require("node:fs");fs.appendFileSync(process.env.INSTALLER_FIXTURE_LOG,"stop\\\\n");process.exit(process.env.INSTALLER_FIXTURE_FAILURE==="stop"?1:0);\\n'
    : '#!/bin/sh\\nexit 0\\n';
  fs.writeFileSync(output, body, { mode: 0o755 });
  if (path.basename(output) === 'BittyDesktopControl') fs.writeFileSync(path.join(path.dirname(output), 'fixture-marker'), 'new');
} else if (tool === 'codesign') {
  const target = args.at(-1);
  fail(args.includes('--force') ? 'sign' : target.includes('/.bitty-desktop-control.') ? 'verify-stage' : target.includes('/.native-build/') ? 'verify-candidate' : 'verify-old');
} else if (tool === 'mv') {
  fail(args[0].endsWith('/previous.app') ? 'restore' : args[0].includes('/.bitty-desktop-control.') ? 'replace' : 'backup');
  fs.renameSync(args[0], args[1]);
} else if (tool === 'ditto') {
  fail('stage'); fs.cpSync(args[0], args[1], { recursive: true });
}
`;

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "bitty-installer-fixture-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const applications = path.join(root, "Applications"), destination = path.join(applications, "Bitty Desktop Control.app");
  const scripts = path.join(root, "private_runner/scripts"), source = path.join(root, "private_runner/native/macos-desktop-control");
  const bin = path.join(root, "bin"), log = path.join(root, "operations.log");
  await Promise.all([fs.mkdir(bin), fs.mkdir(scripts, { recursive: true }), fs.mkdir(source, { recursive: true }), fs.mkdir(path.join(destination, "Contents/MacOS"), { recursive: true })]);
  const plist = await fs.readFile(new URL("../native/macos-desktop-control/Info.plist", import.meta.url), "utf8");
  await fs.writeFile(path.join(source, "Info.plist"), plist);
  await fs.writeFile(path.join(destination, "Contents/Info.plist"), plist);
  await fs.writeFile(path.join(destination, "Contents/MacOS/fixture-marker"), "old");
  // Keep HOME untouched. Only the copied script's installation paths point into this disposable fixture.
  const copy = (await fs.readFile(script, "utf8")).replaceAll("$HOME/Applications", applications);
  const entry = path.join(scripts, "build-macos-desktop-control.sh"); await fs.writeFile(entry, copy);
  await Promise.all(["security", "xcrun", "codesign", "ditto", "mv"].map((tool) => fs.writeFile(path.join(bin, tool), mockTool, { mode: 0o755 })));
  return {
    destination,
    async run(args, failure = "") {
      await fs.writeFile(log, "");
      let status = 0;
      try { await execute("/bin/bash", [entry, ...args], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BITTY_DESKTOP_CONTROL_SIGNING_IDENTITY: "", INSTALLER_FIXTURE_LOG: log, INSTALLER_FIXTURE_FAILURE: failure } }); }
      catch (error) { status = error.code; }
      const events = (await fs.readFile(log, "utf8")).trim().split("\n").filter(Boolean);
      return { status, events, installed: await fs.readFile(path.join(destination, "Contents/MacOS/fixture-marker"), "utf8").catch((error) => { if (error.code === "ENOENT") return null; throw error; }) };
    },
  };
}

// The production script depends on Apple's PlistBuddy; all build/sign/stop operations are mocked.
test("installer dry-run and compile checks never stop or replace an app", { skip: process.platform !== "darwin" }, async (t) => {
  for (const args of [[], ["--check"]]) {
    const f = await fixture(t), result = await f.run(args);
    assert.equal(result.status, 0); assert.equal(result.installed, "old"); assert.equal(result.events.includes("stop"), false);
    assert.equal(result.events.includes("sign"), false);
  }
});

test("candidate preparation failures preserve the running installation without requesting a stop", { skip: process.platform !== "darwin" }, async (t) => {
  for (const failure of ["compile", "sign", "verify-candidate", "stage", "verify-stage", "verify-old"]) {
    const f = await fixture(t), result = await f.run(["--apply"], failure);
    assert.notEqual(result.status, 0); assert.equal(result.installed, "old"); assert.equal(result.events.includes("stop"), false);
  }
});

test("replacement follows staged validation and confirmed stop; stop failure leaves the old app intact", { skip: process.platform !== "darwin" }, async (t) => {
  const ready = await fixture(t), success = await ready.run(["--apply"]);
  assert.equal(success.status, 0); assert.equal(success.installed, "new");
  assert.ok(success.events.indexOf("stop") > success.events.indexOf("verify-stage"));
  assert.ok(success.events.indexOf("stop") > success.events.indexOf("verify-old"));
  const blocked = await fixture(t), failure = await blocked.run(["--apply"], "stop");
  assert.notEqual(failure.status, 0); assert.equal(failure.installed, "old"); assert.equal(failure.events.at(-1), "stop");
});


test("replacement failure restores the old app after it was stopped", { skip: process.platform !== "darwin" }, async (t) => {
  const f = await fixture(t), result = await f.run(["--apply"], "replace");
  assert.notEqual(result.status, 0); assert.equal(result.installed, "old");
  assert.deepEqual(result.events.slice(-4), ["stop", "backup", "replace", "restore"]);
});


test("a dangling installation symlink is rejected before any application stop", { skip: process.platform !== "darwin" }, async (t) => {
  const f = await fixture(t);
  await fs.rm(f.destination, { recursive: true }); await fs.symlink("absent.app", f.destination);
  const result = await f.run(["--apply"]);
  assert.notEqual(result.status, 0); assert.equal(result.events.includes("stop"), false);
  assert.equal(await fs.readlink(f.destination), "absent.app");
});
