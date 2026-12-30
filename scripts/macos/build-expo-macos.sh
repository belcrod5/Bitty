#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
build_stage=prepare
if [[ -n "${BITTY_BUILD_REVISION:-}" ]]; then
  # The scheduler owns notifications and checks for newer inputs at exit.
  trap 'if [[ $? != 0 ]]; then printf "%s" "$build_stage" >&3 || :; fi' EXIT
else
  trap 'if [[ $? != 0 ]]; then node "${REPO_ROOT}/private_runner/tools/notify-operation.mjs" macos-build-failed "$build_stage" || :; fi' EXIT
fi

EXPO_DIR="${REPO_ROOT}/expo"
WORKSPACE_PATH="${EXPO_DIR}/macos/bitty.xcworkspace"
DERIVED_DATA_PATH="${EXPO_DIR}/build/macos-release"
APP_PATH="${DERIVED_DATA_PATH}/Build/Products/Release/bitty.app"
BOOTSTRAP_LOCAL_SCRIPT="${REPO_ROOT}/scripts/worktree/bootstrap-local.sh"

if [[ -x "${BOOTSTRAP_LOCAL_SCRIPT}" ]]; then
  "${BOOTSTRAP_LOCAL_SCRIPT}" --repo-root "${REPO_ROOT}" --expo
fi

if [[ ! -d "${WORKSPACE_PATH}" ]]; then
  echo "[build-macos] workspace not found: ${WORKSPACE_PATH}" >&2
  exit 1
fi

# node_modules のパッチ不整合ビルドを防ぐ(git pull では node_modules は更新されない)。
# 未適用なら適用し、半端に壊れた状態ならここでビルドを止める。
echo "[build-macos] Verifying patch-package state"
if ! (cd "${EXPO_DIR}" && npx patch-package --error-on-fail --error-on-warn); then
  echo "[build-macos] patch-package failed; node_modules is inconsistent. Run 'npm ci' in expo/ and retry." >&2
  exit 1
fi

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "[build-macos] xcodebuild is not available." >&2
  exit 1
fi

if ! command -v pod >/dev/null 2>&1; then
  echo "[build-macos] CocoaPods is not available." >&2
  exit 1
fi

# keychainのアクセス許可は署名のdesignated requirementに紐づく。adhocだと
# リビルドごとに別アプリ扱いで毎回パスワードを要求されるため、必ず署名する。
# 種類の異なる証明書間で揺れると許可が切れるので、優先順位を固定して選ぶ
# (BITTY_MACOS_SIGN_IDENTITY で明示指定も可能)。
SIGNING_IDENTITY="${BITTY_MACOS_SIGN_IDENTITY:-}"
if [[ -n "${SIGNING_IDENTITY}" ]] &&
  ! security find-identity -v -p codesigning 2>/dev/null | grep -Fq "${SIGNING_IDENTITY}"; then
  echo "[build-macos] BITTY_MACOS_SIGN_IDENTITY not found in keychain: ${SIGNING_IDENTITY}" >&2
  exit 1
fi
if [[ -z "${SIGNING_IDENTITY}" ]]; then
  for pattern in '"Developer ID Application:' '"Apple Development:' '"Mac Developer:'; do
    SIGNING_IDENTITY="$(
      security find-identity -v -p codesigning 2>/dev/null |
        awk -v pat="${pattern}" 'index($0, pat){print $2; exit}'
    )"
    [[ -n "${SIGNING_IDENTITY}" ]] && break
  done
fi
if [[ -n "${SIGNING_IDENTITY}" ]]; then
  echo "[build-macos] Using code signing identity ${SIGNING_IDENTITY}"
  CODE_SIGN_ARGS=(
    CODE_SIGNING_ALLOWED=YES
    CODE_SIGNING_REQUIRED=YES
    CODE_SIGN_STYLE=Manual
    CODE_SIGN_IDENTITY="${SIGNING_IDENTITY}"
  )
else
  echo "[build-macos] No macOS code signing identity found; refusing an unstable unsigned Keychain identity." >&2
  echo "[build-macos] Install a signing identity or set BITTY_MACOS_SIGN_IDENTITY to an existing identity." >&2
  exit 1
fi

echo "[build-macos] Preparing native dependencies"
(cd "${EXPO_DIR}/macos" && pod install --silent)

cd "${EXPO_DIR}"

build_stage=build
echo "[build-macos] Building Release"
# Keep Application Support outside the sandbox container under the existing Release entitlement policy.
xcodebuild \
  -quiet \
  -workspace "${WORKSPACE_PATH}" \
  -scheme bitty-macOS \
  -configuration Release \
  -sdk macosx \
  -destination 'platform=macOS,arch=arm64' \
  -derivedDataPath "${DERIVED_DATA_PATH}" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  CODE_SIGN_ENTITLEMENTS= \
  "${CODE_SIGN_ARGS[@]}" \
  build

build_stage=verify
if [[ ! -d "${APP_PATH}" ]]; then
  echo "[build-macos] app not found: ${APP_PATH}" >&2
  exit 1
fi

codesign --verify --deep --strict "${APP_PATH}"
ACTUAL_BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "${APP_PATH}/Contents/Info.plist")"
if [[ "${ACTUAL_BUNDLE_ID}" != "org.reactjs.native.bitty" ]]; then
  echo "[build-macos] unexpected bundle identifier: ${ACTUAL_BUNDLE_ID}" >&2
  exit 1
fi

# Incremental builds can replace icon resources without updating the bundle directory,
# leaving Finder and Dock displaying their cached icon.
touch "${APP_PATH}"

echo "[build-macos] Built ${APP_PATH}"
if [[ -z "${BITTY_BUILD_REVISION:-}" ]]; then
  node "${REPO_ROOT}/private_runner/tools/notify-operation.mjs" macos-build || echo "[push] Could not start notifier." >&2
fi
