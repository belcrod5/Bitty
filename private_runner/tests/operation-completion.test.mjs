import assert from "node:assert/strict";
import { execFile as execute } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createRunnerLoginHttp } from "../src/runner-login-http.mjs";
import { requestControl } from "../../skills/bitty-session-orchestrator/scripts/runner-control.mjs";

const execFile = promisify(execute);

async function fixture(t) {
  const root = await fs.mkdtemp("/tmp/bitty-completion-");
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  Object.assign(process.env, {
    RUNNER_SKIP_SERVER_START: "1", RUNNER_TOKEN: "fixture",
    APNS_KEY_PATH: path.join(root, "unused.p8"), APNS_KEY_ID: "fixture", APPLE_TEAM_ID: "fixture",
    BITTY_MEDIA_DIRECTORY: path.join(root, "media"), PUSH_DEVICE_STORE_PATH: path.join(root, "devices.json"),
    CODEX_AUTH_STORE_DIR: path.join(root, "auth"), CLIENT_STATE_STORE_PATH: path.join(root, "state.json"),
  });
  const { __TESTING__: runtime } = await import(`../src/server-runtime.mjs?completion=${encodeURIComponent(root)}`);
  const sent = [];
  t.mock.method(runtime.apnsClient, "sendToDevice", async (token, payload, options) => {
    sent.push({ token, payload, options });
    return { ok: true };
  });
  await runtime.pushDeviceStore.upsertDevice({
    deviceId: "device", apnsToken: "registered", env: "production", authSessionId: "session",
  });
  const login = createRunnerLoginHttp({ service: {
    authenticate(token, { local }) {
      if (local && token === "fixture") return { local: true };
      if (token === "session") return { sessionId: token };
      throw Object.assign(new Error("unauthorized"), { status: 401 });
    },
  } });
  const socket = path.join(root, "control.sock");
  const server = http.createServer(login.wrap(runtime.handleBusinessRequest, { local: true }));
  const network = http.createServer(login.wrap(runtime.handleBusinessRequest));
  await new Promise(resolve => server.listen(socket, resolve));
  await new Promise(resolve => network.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); network.close(); });
  return { root, socket, sent, network };
}

test("only local control can deliver fixed completion alerts to registered devices", async t => {
  const { socket, sent, network } = await fixture(t);
  const route = "/push/operation-completed";
  const request = { method: "POST", headers: { authorization: "Bearer session" },
    body: JSON.stringify({ operation: "runner-restart", title: "arbitrary" }) };
  assert.equal((await fetch(`http://127.0.0.1:${network.address().port}${route}`, request)).status, 404);
  assert.equal((await requestControl(socket, route, request)).status, 404);
  request.headers.authorization = "Bearer fixture";
  assert.equal((await requestControl(socket, route, { ...request, body: '{"operation":"unknown"}' })).status, 400);
  assert.equal((await requestControl(socket, route, {
    ...request, body: JSON.stringify({ operation: "ios-build-failed", stage: "arbitrary" }),
  })).status, 400);
  assert.equal(sent.length, 0);
  assert.equal((await requestControl(socket, route, request)).status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].token, "registered");
  assert.deepEqual(sent[0].options, { env: "production", authSessionId: "session" });
  assert.equal(sent[0].payload.aps.alert.title, "サーバー再起動完了");
  assert.equal(sent[0].payload.aps.category, "OPERATION_COMPLETED");
  assert.equal(sent[0].payload.aps.sound, "default");
  assert.equal(sent[0].payload.aps.badge, undefined);

  assert.doesNotMatch(JSON.stringify(sent), /arbitrary/);
});

test("iOS and macOS builds report the failed step or final success without changing the exit status", async t => {
  const { root, socket, sent } = await fixture(t);
  for (const dir of ["bin", "scripts/ios", "scripts/macos", "expo/ios/Bitty.xcworkspace", "expo/macos/bitty.xcworkspace",
    "expo/ios/build/oneshot-derived-data/Build/Products/Release-iphoneos/Bitty.app",
    "expo/build/macos-release/Build/Products/Release/bitty.app", "private_runner/logs", "private_runner/tools",
    "skills/bitty-session-orchestrator/scripts"]) await fs.mkdir(path.join(root, dir), { recursive: true });
  for (const file of ["private_runner/tools/local-runner.mjs", "private_runner/tools/notify-operation.mjs",
    "skills/bitty-session-orchestrator/scripts/runner-control.mjs", "scripts/ios/build-expo-ios-device.sh"]) {
    await fs.copyFile(file, path.join(root, file));
  }
  const mac = await fs.readFile("scripts/macos/build-expo-macos.sh", "utf8");
  await fs.writeFile(path.join(root, "scripts/macos/build-expo-macos.sh"), mac.replace("/usr/libexec/PlistBuddy", "PlistBuddy"));
  await fs.writeFile(path.join(root, "private_runner/logs/runner-token"), "fixture", { mode: 0o600 });
  await fs.writeFile(path.join(root, "scripts/ios/prepare-keychain.sh"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  await fs.symlink(process.execPath, path.join(root, "bin/node"));
  for (const [name, code] of Object.entries({
    xcodebuild: '[[ "$FAIL_STEP" != "build" ]] || exit 65', npx: "exit 0", pod: "exit 0", security: "echo signed",
    codesign: "echo aps-environment", PlistBuddy: 'echo "${BUNDLE:-org.reactjs.native.bitty}"',
    xcrun: '[[ "$*" != *"$FAIL_STEP"* ]] || exit 37',
  })) await fs.writeFile(path.join(root, "bin", name), `#!/bin/bash\n${code}\n`, { mode: 0o755 });
  const build = (target, extra = {}) => execFile("bash", [`scripts/${target === "macos" ? "macos" : "ios"}/build-expo-${target}.sh`], {
    cwd: root, env: { HOME: root, PATH: root + "/bin:/usr/bin:/bin", RUNNER_CONTROL_SOCKET: socket,
      BITTY_MACOS_SIGN_IDENTITY: "signed", IOS_DEVICE_ID: "private-device", IOS_BUNDLE_ID: "fixture",
      IOS_LAUNCH_AFTER_INSTALL: "1", FAIL_STEP: "none", ...extra },
  });
  await assert.rejects(build("ios-device", { IOS_DEVICE_ID: "" }), { code: 1 });
  await assert.rejects(build("ios-device", { FAIL_STEP: "install" }), { code: 37 });
  await assert.rejects(build("ios-device", { FAIL_STEP: "launch" }), { code: 37 });
  await assert.rejects(build("macos", { FAIL_STEP: "build" }), { code: 65 });
  await assert.rejects(build("macos", { BUNDLE: "unexpected" }), { code: 1 });
  assert.deepEqual(sent.map(({ payload }) => payload.aps.alert), [
    { title: "iOS アプリのビルド失敗", body: "ビルドの準備に失敗しました。" },
    { title: "iOS アプリのビルド失敗", body: "実機へのインストールに失敗しました。" },
    { title: "iOS アプリのビルド失敗", body: "インストール後の起動に失敗しました。" },
    { title: "macOS アプリのビルド失敗", body: "Xcode でのビルドに失敗しました。" },
    { title: "macOS アプリのビルド失敗", body: "ビルドしたアプリの確認に失敗しました。" },
  ]);
  assert.doesNotMatch(JSON.stringify(sent), /private-device|bitty-completion-|unexpected/);
  sent.length = 0;
  await build("ios-device");
  await build("macos");
  assert.deepEqual(sent.map(({ payload }) => payload.aps.alert.title), ["iOS アプリのビルド完了", "macOS アプリのビルド完了"]);
  assert.doesNotMatch(JSON.stringify(sent), /private-device|bitty-completion-/);
  const offline = await build("ios-device", { RUNNER_CONTROL_SOCKET: path.join(root, "absent.sock") });
  assert.match(offline.stderr, /notification unavailable/);
  await assert.rejects(build("macos", { FAIL_STEP: "build", RUNNER_CONTROL_SOCKET: path.join(root, "absent.sock") }),
    { code: 65, stderr: /notification unavailable/ });
  assert.equal(sent.length, 2);
});
