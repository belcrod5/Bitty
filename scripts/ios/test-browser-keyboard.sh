#!/bin/bash
set -euo pipefail

if [[ $# != 1 ]]; then
  echo "Usage: $0 <booted-simulator-udid>" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/bitty-browser-keyboard.XXXXXX")"
APP_DIR="${TEST_DIR}/BrowserKeyboard.app"
BUNDLE_ID="dev.bitty.tests.browser-keyboard.${RANDOM}"
SIMULATOR_ID="$1"
cleanup() {
  xcrun simctl terminate "$SIMULATOR_ID" "$BUNDLE_ID" >/dev/null 2>&1 || true
  xcrun simctl uninstall "$SIMULATOR_ID" "$BUNDLE_ID" >/dev/null 2>&1 || true
  rm -rf "$TEST_DIR"
}
trap cleanup EXIT
mkdir -p "$APP_DIR"

# Exercise the production UIKit classes; replace only Expo registration and event delivery.
sed '/^import ExpoModulesCore$/d; /^public class BittyBrowserKeyboardModule: Module {/,/^}/d' \
  "$REPO_ROOT/expo/modules/bitty-browser-keyboard/ios/BittyBrowserKeyboardModule.swift" > "$TEST_DIR/BrowserKeyboard.swift"
cat > "$APP_DIR/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
<key>CFBundleExecutable</key><string>BrowserKeyboard</string>
<key>CFBundleName</key><string>BrowserKeyboard</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleLocalizations</key><array><string>ja</string></array>
<key>MinimumOSVersion</key><string>18.0</string>
<key>UIDeviceFamily</key><array><integer>1</integer></array>
<key>UILaunchScreen</key><dict/>
</dict></plist>
PLIST
xcrun --sdk iphonesimulator swiftc \
  -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  -target "$(uname -m)-apple-ios18.0-simulator" \
  -module-cache-path "$TEST_DIR/module-cache" \
  "$REPO_ROOT/scripts/ios/tests/browser-keyboard.swift" "$TEST_DIR/BrowserKeyboard.swift" \
  -o "$APP_DIR/BrowserKeyboard"
codesign --force --sign - "$APP_DIR" >/dev/null 2>&1
xcrun simctl install "$SIMULATOR_ID" "$APP_DIR"
xcrun simctl launch "$SIMULATOR_ID" "$BUNDLE_ID" -AppleLanguages "(ja)" -AppleLocale ja_JP >/dev/null
APP_DATA="$(xcrun simctl get_app_container "$SIMULATOR_ID" "$BUNDLE_ID" data)"
for ((attempt = 0; attempt < 200; attempt++)); do
  if [[ -f "$APP_DATA/Documents/result.txt" ]]; then
    result="$(cat "$APP_DATA/Documents/result.txt")"
    echo "$result"
    cp "$APP_DATA/Documents/controls.png" "${TMPDIR:-/tmp}/bitty-browser-keyboard-controls.png"
    [[ "$result" == PASS:* ]]
    exit
  fi
  sleep 0.1
done
echo "FAIL: simulator keyboard test did not produce a result within 20 seconds" >&2
exit 1
