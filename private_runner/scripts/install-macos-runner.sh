#!/usr/bin/env bash
set -euo pipefail

fail() { echo "$*" >&2; exit 1; }

mode=install
identity=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check|--sign-only)
      [[ "$mode" == install ]] || fail "Choose --check or --sign-only."
      mode="${1#--}"; shift ;;
    --identity)
      [[ -n "${2:-}" && "$2" != -* ]] || fail "Provide a signing identity."
      identity="$2"; shift 2 ;;
    *) fail "Usage: $0 [--check | --sign-only] [--identity NAME_OR_HASH]" ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
repo="$(pwd -P)"
source_dir="$repo/private_runner/native/macos-runner"
build="$repo/private_runner/.native-build/macos-runner"
mkdir -p "$build"
tmp="$(mktemp -d "$build/build.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
app="$tmp/Bitty Runner.app"
mkdir -p "$app/Contents/MacOS"
swift=(xcrun swiftc -swift-version 5 -target "$(uname -m)-apple-macos13.0" -parse-as-library
       -module-cache-path "$build/module-cache" -framework AppKit -framework ServiceManagement -framework Security)
"${swift[@]}" "$source_dir/RunnerLaunch.swift" "$source_dir/BittyRunner.swift" -o "$app/Contents/MacOS/BittyRunner"
"${swift[@]}" "$source_dir/RunnerLaunch.swift" "$source_dir/RunnerLaunchTests.swift" -o "$tmp/tests"
"$tmp/tests"
[[ "$mode" != check ]] || exit 0

# Pin the repository, not the checkout that happened to build the app.
(
  if [[ -f .env ]]; then source ./.env; fi
  main="$(cd "${BITTY_MAIN_REPO_ROOT:-$repo}" && pwd -P)"
  common="$(git rev-parse --git-common-dir)"
  [[ "$(cd "$common" && pwd -P)" == "$main/.git" && "$(git rev-parse --show-toplevel)" == "$repo" ]] ||
    fail "Check BITTY_MAIN_REPO_ROOT. It must name this repository's main checkout."
  trees="$(cd "$main" && cd "${BITTY_WORKTREE_ROOT:-../bitty-worktree}" && pwd -P)"
  [[ "$trees" != / && ( "$repo" == "$main" || "$repo" == "$trees/"* ) ]] ||
    fail "Check BITTY_WORKTREE_ROOT. It must contain this worktree."
  plist="$app/Contents/Info.plist"
  cp "$source_dir/Info.plist" "$plist"
  plutil -replace BittyMainRoot -string "$main" "$plist"
  plutil -replace BittyWorktreeRoot -string "$trees" "$plist"
)

# Resolve a single stable certificate, never an ad hoc signature or a partial name.
signer="$(security find-identity -v -p codesigning | awk -v wanted="$identity" '
  /"Developer ID Application: |"Apple Development: / {
    name=$0; sub(/^[^"]*"/, "", name); sub(/".*$/, "", name)
    if (wanted != "") {
      if (wanted == name || wanted == $2) { selected=$2; matches++ }
    } else if (name ~ /^Developer ID Application:/) { developer=$2; devCount++ }
    else { apple=$2; appleCount++ }
  }
  END {
    if (matches == 1) print selected
    else if (devCount == 1) print developer
    else if (!devCount && appleCount == 1) print apple
  }')"
[[ -n "$signer" ]] || fail "Select a unique Developer ID Application or Apple Development certificate with --identity."
codesign --force --options runtime --timestamp=none --sign "$signer" "$app"
team="$(codesign -dv "$app" 2>&1 | awk -F= '/^TeamIdentifier=/ {print $2}')"
[[ "$team" =~ ^[A-Z0-9]{10}$ ]] || fail "Missing signing team."
requirement="=identifier \"com.bitty.private-runner.launcher\" and anchor apple generic and certificate leaf[subject.OU] = \"$team\""
codesign --verify --strict -R "$requirement" "$app"
if [[ "$mode" == sign-only ]]; then
  trap - EXIT
  echo "Signed and verified without installation: $app"
  exit 0
fi

source "$source_dir/app-path.sh"
destination="$runner_app"
[[ ! -L "${destination%/*}" ]] || fail "Unexpected installation directory."
mkdir -p "${destination%/*}"
stage="$(mktemp -d "${destination%/*}/.bitty-runner.XXXXXX")"
cleanup() {
  if [[ -d "$stage/previous.app" && ! -e "$destination" ]]; then
    mv "$stage/previous.app" "$destination" || fail "Restore the previous app from $stage/previous.app."
  fi
  rm -rf "$tmp" "$stage"
}
trap cleanup EXIT
ditto "$app" "$stage/Bitty Runner.app"
codesign --verify --strict -R "$requirement" "$stage/Bitty Runner.app"
if [[ -e "$destination" || -L "$destination" ]]; then
  [[ -d "$destination" && ! -L "$destination" ]] || fail "Unexpected installation destination."
  codesign --verify --strict -R "$requirement" "$destination"
  if pgrep -u "$UID" -x BittyRunner >/dev/null; then
    fail "メニューバーから Bitty Runner を終了して再実行してください。"
  else
    [[ $? == 1 ]] || fail "Cannot verify whether Bitty Runner is running."
  fi
  mv "$destination" "$stage/previous.app"
fi
mv "$stage/Bitty Runner.app" "$destination"
echo "Installed $destination. Use private_runner/restart-keep-token.sh to start it."
