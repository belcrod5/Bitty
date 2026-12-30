const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const test = require("node:test");
const xcode = require("xcode");
const plist = require("@expo/plist").default;
const { IOSConfig } = require("expo/config-plugins");
const plugin = require("./withBittyWidgets");

test("clean Expo template generates the widget and call directory extensions and survives repeated prebuild mods", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "bitty-notification-plugin-"));
  try {
    execFileSync("tar", ["-xzf", path.join(path.dirname(require.resolve("expo/package.json")), "template.tgz"),
      "-C", temp, "package/ios/HelloWorld.xcodeproj/project.pbxproj"]);
    const projectPath = path.join(temp, "package/ios/HelloWorld.xcodeproj/project.pbxproj");
    let project = xcode.project(projectPath);
    project.parseSync();
    const config = plugin({ name: "Bitty", slug: "bitty", version: "2.3.4", ios: { bundleIdentifier: "app.bitty.mobile" } });
    const modRequest = { projectRoot: path.resolve(__dirname, ".."), platformProjectRoot: path.join(temp, "package/ios"),
      nextMod: async (value) => value };
    await config.mods.ios.xcodeproj({ ...config, modRequest, modResults: project });
    const firstProject = project.writeSync();
    fs.writeFileSync(projectPath, firstProject);
    project = xcode.project(projectPath);
    project.parseSync();
    await config.mods.ios.xcodeproj({ ...config, modRequest, modResults: project });
    assert.equal(project.writeSync(), firstProject, "no duplicated target, dependencies, phases or files");
    const targets = IOSConfig.Target.getNativeTargets(project);
    assert.equal(targets.length, 3);
    const [hostId, host] = targets.find(([, value]) => value.productType.replaceAll('"', "") === "com.apple.product-type.application");
    for (const { name, moduleName, bundleId, point, minOS, sourceNames } of [
      { name: "BittyWidgets", moduleName: "BittyWidgetExtension", bundleId: "app.bitty.mobile.widgets",
        point: "com.apple.widgetkit-extension", minOS: "17.0", sourceNames: ["BittyWidget.swift"] },
      { name: "BittyCallDirectory", moduleName: "BittyCallDirectory", bundleId: "app.bitty.mobile.callerid",
        point: "com.apple.callkit.call-directory", minOS: "16.4", sourceNames: ["CallerDirectoryEntry.swift", "CallDirectoryHandler.swift"] },
    ]) {
      const [extensionId, extension] = targets.find(([, value]) => value.name.replaceAll('"', "") === name);
      assert.ok(host.dependencies.some(({ value }) => project.hash.project.objects.PBXTargetDependency[value].target === extensionId));
      const embedded = host.buildPhases.flatMap(({ value }) => {
        const phase = project.hash.project.objects.PBXCopyFilesBuildPhase[value];
        return phase?.dstSubfolderSpec === 13 ? phase.files : [];
      });
      assert.equal(embedded.filter(({ value }) => project.pbxBuildFileSection()[value].fileRef === extension.productReference).length, 1);
      assert.equal(project.pbxResourcesBuildPhaseObj(extensionId).files.length, 0);
      const sources = project.pbxSourcesBuildPhaseObj(extensionId).files.map(({ value }) => {
        assert.ok(!project.pbxSourcesBuildPhaseObj(hostId).files.some((entry) => entry.value === value));
        const ref = project.pbxFileReferenceSection()[project.pbxBuildFileSection()[value].fileRef];
        const source = ref.path.replaceAll('"', "");
        assert.ok(fs.existsSync(path.join(modRequest.platformProjectRoot, source)));
        return source;
      });
      assert.deepEqual(sources, sourceNames.map((source) => `${name}/${source}`));
      const settings = IOSConfig.Target.getXCBuildConfigurationFromPbxproj(project, { targetName: name }).buildSettings;
      assert.equal(settings.APPLICATION_EXTENSION_API_ONLY, "YES");
      assert.equal(settings.PRODUCT_MODULE_NAME, moduleName);
      assert.equal(settings.PRODUCT_BUNDLE_IDENTIFIER, bundleId);
      const extensionPlist = plist.parse(fs.readFileSync(path.join(modRequest.platformProjectRoot, settings.INFOPLIST_FILE), "utf8"));
      assert.equal(extensionPlist.NSExtension.NSExtensionPointIdentifier, point);
      if (name === "BittyCallDirectory") {
        assert.equal(extensionPlist.NSExtension.NSExtensionPrincipalClass, "$(PRODUCT_MODULE_NAME).CallDirectoryHandler");
      }
      assert.equal(extensionPlist.BittyWidgetAppGroup, "group.app.bitty.mobile.widgets");
      assert.equal(settings.MARKETING_VERSION, config.version);
      assert.equal(settings.SKIP_INSTALL, "YES");
      assert.equal(settings.IPHONEOS_DEPLOYMENT_TARGET, minOS);
      const entitlements = plist.parse(fs.readFileSync(path.join(modRequest.platformProjectRoot, settings.CODE_SIGN_ENTITLEMENTS), "utf8"));
      assert.deepEqual(entitlements["com.apple.security.application-groups"], ["group.app.bitty.mobile.widgets"]);
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});


test("host app gets the same App Group without replacing existing capabilities", async () => {
  const config = plugin({ name: "Bitty", slug: "bitty", ios: { bundleIdentifier: "app.bitty.mobile" } });
  const modRequest = { nextMod: async (value) => value };
  const entitlements = await config.mods.ios.entitlements({ ...config, modRequest,
    modResults: { "aps-environment": "development", "com.apple.security.application-groups": ["group.existing"] } });
  assert.deepEqual(entitlements.modResults["com.apple.security.application-groups"], ["group.existing", "group.app.bitty.mobile.widgets"]);
  assert.equal(entitlements.modResults["aps-environment"], "development");
  const info = await config.mods.ios.infoPlist({ ...config, modRequest, modResults: {} });
  assert.match(info.modResults.NSContactsUsageDescription, /自動調査/);
  assert.equal(info.modResults.BittyWidgetAppGroup, "group.app.bitty.mobile.widgets");
});
