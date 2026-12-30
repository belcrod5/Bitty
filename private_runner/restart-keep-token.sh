#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ "${BITTY_RUNNER_LOGIN:-0}" != 1 ]]; then
  # exec transfers failure reporting to run-local.sh.
  trap 'if [[ $? != 0 ]]; then node "$SCRIPT_DIR/tools/notify-operation.mjs" runner-failure prepare >&2 || :; fi' EXIT
fi

# Only the ordinary full restart goes through Launch Services. Keep special
# modes, scripts outside the app-enabled checkout, and uninstalled Macs on CLI.
if [[ "${BITTY_RUNNER_APP:-}" == 1 ]]; then
  # The app owns this foreground supervisor. Reserve fd 3 for its ready byte.
  exec 3>&1 >&2
elif [[ "$OSTYPE" == darwin* && -f "$SCRIPT_DIR/native/macos-runner/Info.plist" ]] &&
     { [[ $# == 0 && "${RUN_LOCAL_MODE:-full}" == full ]] ||
       [[ $# == 2 && "$1" == --mode && "$2" == full ]]; }; then
  source "$SCRIPT_DIR/native/macos-runner/app-path.sh"
  if [[ -d "$runner_app" ]]; then
    if [[ -L "${runner_app%/*}" || -L "$runner_app" ]]; then
      echo "[restart-keep-token] refusing a symbolic link to Bitty Runner: $runner_app" >&2
      exit 1
    fi
    /usr/bin/codesign --verify --strict -R '=identifier "com.bitty.private-runner.launcher" and anchor apple generic' "$runner_app"
    /usr/bin/open -g -a "$runner_app" "$SCRIPT_DIR/restart-keep-token.sh"
    exit 0
  fi
fi

# Match run-local.sh: relative paths from .env are resolved from the repository root.
cd "$PROJECT_ROOT"
if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/.env"
  set +a
fi

TOKEN_FILE="${RUNNER_TOKEN_FILE:-private_runner/logs/runner-token}"
TOKEN_SOURCE="$TOKEN_FILE"
case "$TOKEN_FILE" in
  /*) ;;
  *)
    TOKEN_SOURCE="$PROJECT_ROOT/$TOKEN_FILE"
    if [ ! -f "$TOKEN_SOURCE" ] || [ ! -r "$TOKEN_SOURCE" ]; then
      if ! BITTY_MAIN_REPO_ROOT_VALUE="$(
        # shellcheck disable=SC1091
        if [ -f "$PROJECT_ROOT/.env" ] && ! source "$PROJECT_ROOT/.env" >/dev/null 2>&1; then
          exit 1
        fi
        printf '%s' "${BITTY_MAIN_REPO_ROOT:-}"
      )"; then
        echo "[restart-keep-token] failed to load $PROJECT_ROOT/.env" >&2
        exit 1
      fi
      if [ -n "$BITTY_MAIN_REPO_ROOT_VALUE" ]; then
        TOKEN_SOURCE="$BITTY_MAIN_REPO_ROOT_VALUE/$TOKEN_FILE"
      fi
    fi
    ;;
esac

if [[ "${BITTY_RUNNER_APP:-}" == 1 && ! -e "$TOKEN_SOURCE" && ! -L "$TOKEN_SOURCE" ]]; then
  # A clean stop removes the local control token. Let run-local create it.
  exec "$SCRIPT_DIR/run-local.sh" restart "$@"
fi
if [ ! -f "$TOKEN_SOURCE" ] || [ ! -r "$TOKEN_SOURCE" ] || [ -L "$TOKEN_SOURCE" ] || [ ! -O "$TOKEN_SOURCE" ]; then
  echo "[restart-keep-token] runner token file is not readable: $TOKEN_SOURCE" >&2
  exit 1
fi

RUN_LOCAL_RUNNER_TOKEN="$(<"$TOKEN_SOURCE")"
if [ -z "$RUN_LOCAL_RUNNER_TOKEN" ]; then
  echo "[restart-keep-token] runner token file is empty: $TOKEN_SOURCE" >&2
  exit 1
fi

export RUN_LOCAL_RUNNER_TOKEN
exec "$SCRIPT_DIR/run-local.sh" restart "$@"
