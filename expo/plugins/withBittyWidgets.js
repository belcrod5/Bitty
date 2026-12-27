const fs = require("node:fs");
const path = require("node:path");
const plist = require("@expo/plist").default;
const { IOSConfig, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require("expo/config-plugins");

module.exports = (config) => {
  const bundleId = config.ios.bundleIdentifier;
  const appGroup = `group.${bundleId}.widgets`;
  config = withEntitlementsPlist(config, (next) => {
    next.modResults["com.apple.security.application-groups"] = [...new Set([
      ...(next.modResults["com.apple.security.application-groups"] || []), appGroup,
    ])];
    return next;
  });
  config = withInfoPlist(config, (next) => {
    next.modResults.BittyWidgetAppGroup = appGroup;
    next.modResults.NSContactsUsageDescription = "連絡先にある番号を自動調査から除外するため、iPhone内で電話番号を照合します。連絡先は送信しません。";
    return next;
  });
  return withXcodeProject(config, (next) => {
    addExtension(next, {
      name: "BittyWidgets", moduleName: "BittyWidgetExtension", id: `${bundleId}.widgets`,
      sources: ["widgets/BittyWidget.swift"], minOS: "17.0",
      info: { NSExtensionPointIdentifier: "com.apple.widgetkit-extension" },
    });
    addExtension(next, {
      name: "BittyCallDirectory", moduleName: "BittyCallDirectory", id: `${bundleId}.callerid`,
      sources: [
        "modules/bitty-caller-directory/ios/CallerDirectoryEntry.swift",
        "modules/bitty-caller-directory/extension/CallDirectoryHandler.swift",
      ],
      minOS: "16.4",
      info: {
        NSExtensionPointIdentifier: "com.apple.callkit.call-directory",
        NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).CallDirectoryHandler",
      },
    });
    return next;
  });

  function addExtension(next, { name, moduleName, id, sources, minOS, info }) {
    const project = next.modResults;
    const { projectRoot, platformProjectRoot } = next.modRequest;
    const destination = path.join(platformProjectRoot, name);
    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(path.join(destination, "Info.plist"), plist.build({
      CFBundleDisplayName: "Bitty", CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
      CFBundleName: "$(PRODUCT_NAME)", CFBundleExecutable: "$(EXECUTABLE_NAME)", CFBundlePackageType: "XPC!",
      CFBundleShortVersionString: "$(MARKETING_VERSION)", CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
      BittyWidgetAppGroup: appGroup,
      NSExtension: info,
    }));
    fs.writeFileSync(path.join(destination, `${name}.entitlements`), plist.build({
      "com.apple.security.application-groups": [appGroup],
    }));
    let extension = Object.entries(project.pbxNativeTargetSection())
      .find(([key, value]) => !key.endsWith("_comment") && value.name.replaceAll('"', "") === name);
    if (!extension) {
      project.hash.project.objects.PBXTargetDependency ||= {};
      project.hash.project.objects.PBXContainerItemProxy ||= {};
      const added = project.addTarget(name, "app_extension", name, id);
      extension = [added.uuid, added.pbxNativeTarget];
      project.addBuildPhase([], "PBXSourcesBuildPhase", "Sources", added.uuid);
      project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", added.uuid);
      project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", added.uuid);
    }
    const [targetUuid, target] = extension;
    const utils = IOSConfig.XcodeUtils;
    utils.ensureGroupRecursively(project, name);
    for (const source of sources) {
      const file = path.basename(source);
      fs.copyFileSync(path.join(projectRoot, source), path.join(destination, file));
      utils.addBuildSourceFileToGroup({ project, targetUuid, groupName: name, filepath: `${name}/${file}` });
    }
    const host = IOSConfig.Target.getXCBuildConfigurationFromPbxproj(project).buildSettings;
    for (const [, configuration] of utils.getBuildConfigurationsForListId(project, target.buildConfigurationList)) {
      Object.assign(configuration.buildSettings, {
        APPLICATION_EXTENSION_API_ONLY: "YES", CLANG_ENABLE_MODULES: "YES", SKIP_INSTALL: "YES",
        CODE_SIGN_STYLE: "Automatic", CODE_SIGN_ENTITLEMENTS: `${name}/${name}.entitlements`,
        INFOPLIST_FILE: `${name}/Info.plist`, IPHONEOS_DEPLOYMENT_TARGET: minOS,
        PRODUCT_BUNDLE_IDENTIFIER: id, PRODUCT_MODULE_NAME: moduleName, SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: host.TARGETED_DEVICE_FAMILY || '"1,2"',
        CURRENT_PROJECT_VERSION: host.CURRENT_PROJECT_VERSION || "1",
        MARKETING_VERSION: next.version || host.MARKETING_VERSION || "1.0.0",
        ...(host.DEVELOPMENT_TEAM ? { DEVELOPMENT_TEAM: host.DEVELOPMENT_TEAM } : {}),
      });
    }
  }
};
