#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SOURCE_DIR="$RUNNER_DIR/native/macos-desktop-control"
BUILD_DIR="$RUNNER_DIR/.native-build/desktop-control"
APP="$BUILD_DIR/Bitty Desktop Control.app"
DESTINATION="$HOME/Applications/Bitty Desktop Control.app"
MODE=dry-run
SIGNING_IDENTITY="${BITTY_DESKTOP_CONTROL_SIGNING_IDENTITY:-}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --check|--apply)
      [ "$MODE" = dry-run ] || { echo "Choose --check or --apply" >&2; exit 1; }
      MODE="${1#--}"; shift ;;
    --identity)
      [ "$#" -ge 2 ] || { echo "--identity requires an Apple Development or Developer ID Application identity" >&2; exit 1; }
      SIGNING_IDENTITY="$2"; shift 2 ;;
    *) echo "Usage: $0 [--check | --apply --identity IDENTITY]" >&2; exit 1 ;;
  esac
done

if [ "$MODE" = dry-run ]; then
  echo "Build and install Bitty Desktop Control in ~/Applications. No changes made."
  echo "Compile and run input checks: $0 --check"
  echo "Install: $0 --apply (selects a Developer ID Application identity only when exactly one is available)"
  echo "Select explicitly: $0 --apply --identity 'Apple Development: ...'"
  echo "List signing identities: security find-identity -v -p codesigning"
  exit 0
fi

if [ "$MODE" = apply ]; then
  if [ -z "$SIGNING_IDENTITY" ]; then
    SIGNING_IDENTITY="$(security find-identity -v -p codesigning | /usr/bin/awk '
      /"Developer ID Application: / { identity=$2; count++ }
      END { if (count == 1) print identity }
    ')"
  fi
  [ -n "$SIGNING_IDENTITY" ] && [ "$SIGNING_IDENTITY" != - ] || {
    echo "A stable Apple Development or Developer ID Application signing identity is required; ad hoc signing is not supported." >&2
    exit 1
  }
  # Select explicitly; never silently pick one of several certificates or expose key material.
  if ! security find-identity -v -p codesigning | SIGNING_IDENTITY="$SIGNING_IDENTITY" /usr/bin/awk '
    /"Apple Development: |"Developer ID Application: / {
      fingerprint=$2; name=$0; sub(/^[^"]*"/, "", name); sub(/".*$/, "", name);
      if (fingerprint == ENVIRON["SIGNING_IDENTITY"] || name == ENVIRON["SIGNING_IDENTITY"]) found=1;
    }
    END { exit !found }
  '; then
    echo "The selected stable signing identity was not found. Run: security find-identity -v -p codesigning" >&2
    exit 1
  fi
  if pgrep -f '/Bitty Desktop Control[.]app/Contents/MacOS/BittyDesktopControl$' >/dev/null; then
    echo "Quit Bitty Desktop Control before updating it; the active control session will not be interrupted automatically." >&2
    exit 1
  fi
fi

mkdir -p "$APP/Contents/MacOS" "$BUILD_DIR/module-cache"
cp "$SOURCE_DIR/Info.plist" "$APP/Contents/Info.plist"
ARCH="$(uname -m)"
xcrun swiftc -swift-version 5 -module-cache-path "$BUILD_DIR/module-cache" \
  -target "$ARCH-apple-macos13.0" -parse-as-library \
  -framework AppKit -framework ScreenCaptureKit -framework ApplicationServices \
  -framework CoreImage -framework Security \
  -o "$APP/Contents/MacOS/BittyDesktopControl" \
  "$SOURCE_DIR/DesktopInput.swift" "$SOURCE_DIR/BittyDesktopControl.swift"
xcrun swiftc -swift-version 5 -module-cache-path "$BUILD_DIR/module-cache" \
  -target "$ARCH-apple-macos13.0" -parse-as-library -framework CoreGraphics \
  -o "$BUILD_DIR/input-tests" "$SOURCE_DIR/DesktopInput.swift" "$SOURCE_DIR/DesktopInputTests.swift"
"$BUILD_DIR/input-tests"

if [ "$MODE" = check ]; then
  echo "Native app compiled. No app was installed or launched; no permissions were requested."
  exit 0
fi

if ! codesign --force --options runtime --timestamp=none --sign "$SIGNING_IDENTITY" "$APP" >/dev/null 2>&1; then
  echo "Signing failed. Confirm that the selected signing identity is available in your keychain." >&2
  exit 1
fi
codesign --verify --strict -R '=identifier "com.bitty.private-runner.desktop-control" and anchor apple generic' "$APP"
mkdir -p "$HOME/Applications"
STAGING="$(mktemp -d "$HOME/Applications/.bitty-desktop-control.XXXXXX")"
cleanup() {
  if [ ! -e "$DESTINATION" ] && [ -d "$STAGING/previous.app" ]; then
    mv "$STAGING/previous.app" "$DESTINATION"
  fi
  rm -rf "$STAGING"
}
trap cleanup EXIT
ditto "$APP" "$STAGING/Bitty Desktop Control.app"
codesign --verify --strict -R '=identifier "com.bitty.private-runner.desktop-control" and anchor apple generic' "$STAGING/Bitty Desktop Control.app"
if [ -e "$DESTINATION" ]; then
  [ -d "$DESTINATION" ] && [ ! -L "$DESTINATION" ] || { echo "Installation destination is not an app directory" >&2; exit 1; }
  [ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$DESTINATION/Contents/Info.plist")" = com.bitty.private-runner.desktop-control ] || {
    echo "Installation destination belongs to another app" >&2; exit 1;
  }
  mv "$DESTINATION" "$STAGING/previous.app"
fi
mv "$STAGING/Bitty Desktop Control.app" "$DESTINATION"
echo "Installed Bitty Desktop Control. It will start when you open the control panel."
