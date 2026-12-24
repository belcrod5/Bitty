#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
REPO_ROOT="${DEFAULT_REPO_ROOT}"
DO_ENV=0
DO_PRIVATE_RUNNER=0
DO_EXPO=0
DO_IOS_NATIVE=0
IOS_NATIVE_COPIED=0

usage() {
  cat >&2 <<'EOF'
Usage: ./scripts/worktree/bootstrap-local.sh [--repo-root <path>] [--env] [--private-runner] [--expo] [--ios-native]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo-root)
      if [[ $# -lt 2 ]]; then
        echo "[bootstrap-local] --repo-root requires a value" >&2
        usage
        exit 1
      fi
      REPO_ROOT="$2"
      shift 2
      ;;
    --env)
      DO_ENV=1
      shift
      ;;
    --private-runner)
      DO_PRIVATE_RUNNER=1
      shift
      ;;
    --expo)
      DO_EXPO=1
      shift
      ;;
    --ios-native)
      DO_IOS_NATIVE=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "[bootstrap-local] unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ ! -d "${REPO_ROOT}" ]]; then
  echo "[bootstrap-local] repo root not found: ${REPO_ROOT}" >&2
  exit 1
fi

REPO_ROOT="$(cd "${REPO_ROOT}" && pwd -P)"

if [[ -f "${REPO_ROOT}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${REPO_ROOT}/.env"
  set +a
fi

require_main_repo_root() {
  if [[ -z "${BITTY_MAIN_REPO_ROOT:-}" ]]; then
    if [[ -d "${REPO_ROOT}/.git" ]]; then
      echo "${REPO_ROOT}"
      return 0
    fi
    echo "[bootstrap-local] BITTY_MAIN_REPO_ROOT is required. Set it in ${REPO_ROOT}/.env or export it before running." >&2
    exit 1
  fi
  if [[ ! -d "${BITTY_MAIN_REPO_ROOT}" ]]; then
    echo "[bootstrap-local] BITTY_MAIN_REPO_ROOT not found: ${BITTY_MAIN_REPO_ROOT}" >&2
    exit 1
  fi
  cd "${BITTY_MAIN_REPO_ROOT}" && pwd -P
}

MAIN_REPO_ROOT="$(require_main_repo_root)"

copy_local_env_files() {
  if [[ "${MAIN_REPO_ROOT}" == "${REPO_ROOT}" ]]; then
    return 0
  fi

  local copied=0
  local source_path=""
  local relative_path=""
  local target_path=""

  while IFS= read -r source_path; do
    relative_path="${source_path#"${MAIN_REPO_ROOT}/"}"
    target_path="${REPO_ROOT}/${relative_path}"
    mkdir -p "$(dirname "${target_path}")"
    cp -p "${source_path}" "${target_path}"
    echo "[bootstrap-local] copied ${relative_path}"
    copied=$((copied + 1))
  done < <(
    find "${MAIN_REPO_ROOT}" \
      -path "${MAIN_REPO_ROOT}/.git" -prune -o \
      -path "${MAIN_REPO_ROOT}/expo/node_modules" -prune -o \
      -path "${MAIN_REPO_ROOT}/expo/ios" -prune -o \
      -path "${MAIN_REPO_ROOT}/private_runner/node_modules" -prune -o \
      -path "${MAIN_REPO_ROOT}/private_runner/logs" -prune -o \
      -type f \( -name ".env" -o -name ".env.*" \) \
      ! -name "*.example" \
      -print | sort
  )

  if [[ "${copied}" -eq 0 ]]; then
    echo "[bootstrap-local] no local env files found"
  fi

  if [[ ! -f "${REPO_ROOT}/.env" ]] || ! grep -q '^BITTY_MAIN_REPO_ROOT=' "${REPO_ROOT}/.env"; then
    {
      echo
      echo "BITTY_MAIN_REPO_ROOT=${MAIN_REPO_ROOT}"
    } >> "${REPO_ROOT}/.env"
    echo "[bootstrap-local] ensured BITTY_MAIN_REPO_ROOT in .env"
  fi
}

share_private_runner_logs() {
  if [[ "${MAIN_REPO_ROOT}" == "${REPO_ROOT}" ]]; then
    return 0
  fi

  local main_logs="${MAIN_REPO_ROOT}/private_runner/logs"
  local worktree_runner_dir="${REPO_ROOT}/private_runner"
  local worktree_logs="${worktree_runner_dir}/logs"
  local main_logs_real=""
  local linked_logs_real=""

  mkdir -p "${main_logs}" "${worktree_runner_dir}"
  main_logs_real="$(cd "${main_logs}" && pwd -P)"

  if [[ -L "${worktree_logs}" ]]; then
    if linked_logs_real="$(cd "${worktree_logs}" 2>/dev/null && pwd -P)" &&
      [[ "${linked_logs_real}" == "${main_logs_real}" ]]; then
      return 0
    fi
    echo "[bootstrap-local] refusing to replace private_runner/logs symlink: ${worktree_logs}" >&2
    exit 1
  fi

  if [[ -e "${worktree_logs}" ]]; then
    if [[ ! -d "${worktree_logs}" ]]; then
      echo "[bootstrap-local] refusing to replace non-directory path: ${worktree_logs}" >&2
      exit 1
    fi
    if find "${worktree_logs}" -mindepth 1 -print -quit | grep -q .; then
      echo "[bootstrap-local] refusing to replace non-empty private_runner/logs: ${worktree_logs}" >&2
      exit 1
    fi
    rmdir "${worktree_logs}"
  fi

  ln -s "${main_logs_real}" "${worktree_logs}"
  echo "[bootstrap-local] linked private_runner/logs to main repository"
}

copy_local_runner_token() {
  if [[ "${MAIN_REPO_ROOT}" == "${REPO_ROOT}" ]]; then
    return 0
  fi

  local token_file="private_runner/logs/runner-token"
  if [[ -f "${REPO_ROOT}/private_runner/.env" ]]; then
    token_file="$(
      unset RUNNER_TOKEN_FILE
      # shellcheck disable=SC1091
      source "${REPO_ROOT}/private_runner/.env"
      printf '%s' "${RUNNER_TOKEN_FILE:-private_runner/logs/runner-token}"
    )"
  fi
  if [[ "${token_file}" == /* ]]; then
    return 0
  fi
  if [[ "/${token_file}/" == *"/../"* ]]; then
    echo "[bootstrap-local] refusing runner token path outside repository: ${token_file}" >&2
    return 0
  fi

  local source_path="${MAIN_REPO_ROOT}/${token_file}"
  local target_path="${REPO_ROOT}/${token_file}"
  if [[ -s "${target_path}" ]]; then
    return 0
  fi
  if [[ ! -r "${source_path}" || ! -s "${source_path}" ]]; then
    echo "[bootstrap-local] reusable runner token not found: ${token_file}" >&2
    return 0
  fi

  mkdir -p "$(dirname "${target_path}")"
  cp -p "${source_path}" "${target_path}"
  echo "[bootstrap-local] copied ${token_file}"
}

ensure_npm_install() {
  local package_dir="$1"
  local label="$2"
  local installed_lock="${package_dir}/node_modules/.package-lock.json"

  if [[ ! -f "${package_dir}/package.json" ]]; then
    echo "[bootstrap-local] ${label} package.json not found: ${package_dir}" >&2
    exit 1
  fi

  if [[ -f "${installed_lock}" ]] &&
    [[ ! "${package_dir}/package.json" -nt "${installed_lock}" ]] &&
    [[ ! "${package_dir}/package-lock.json" -nt "${installed_lock}" ]] &&
    (cd "${package_dir}" && npm ls --depth=0 >/dev/null 2>&1); then
    return 0
  fi

  echo "[bootstrap-local] installing/updating ${label} dependencies"
  if ! (cd "${package_dir}" && npm install); then
    echo "[bootstrap-local] failed to install ${label} dependencies; aborting" >&2
    exit 1
  fi
  if ! (cd "${package_dir}" && npm ls --depth=0); then
    echo "[bootstrap-local] ${label} dependencies are still incomplete after npm install; aborting" >&2
    exit 1
  fi
}

copy_ios_native_from_main() {
  local source_ios="${MAIN_REPO_ROOT}/expo/ios"
  local target_ios="${REPO_ROOT}/expo/ios"

  if [[ "${MAIN_REPO_ROOT}" == "${REPO_ROOT}" || ! -d "${source_ios}/Bitty.xcworkspace" ]]; then
    return 1
  fi

  if ! command -v rsync >/dev/null 2>&1; then
    echo "[bootstrap-local] rsync is required to copy expo/ios safely" >&2
    exit 1
  fi

  mkdir -p "${target_ios}"
  echo "[bootstrap-local] copying expo/ios from main worktree"
  rsync -a \
    --exclude '/build/' \
    --exclude 'DerivedData/' \
    --exclude 'xcuserdata/' \
    --exclude '*.xcuserstate' \
    --exclude '*.p12' \
    --exclude '*.mobileprovision' \
    --exclude '*.key' \
    --exclude '*.pem' \
    "${source_ios}/" "${target_ios}/"
}

ensure_ios_native_workspace() {
  local expo_dir="${REPO_ROOT}/expo"
  local ios_dir="${expo_dir}/ios"
  local workspace_path="${ios_dir}/Bitty.xcworkspace"

  if [[ ! -d "${workspace_path}" ]]; then
    if copy_ios_native_from_main; then
      IOS_NATIVE_COPIED=1
    fi
  fi

  echo "[bootstrap-local] synchronizing expo/ios workspace"
  (cd "${expo_dir}" && npx expo prebuild --platform ios --no-install)

  if [[ ! -d "${workspace_path}" ]]; then
    echo "[bootstrap-local] failed to prepare iOS workspace: ${workspace_path}" >&2
    exit 1
  fi
}

ensure_ios_pods() {
  local ios_dir="${REPO_ROOT}/expo/ios"
  local manifest_lock="${ios_dir}/Pods/Manifest.lock"
  local install_needed=0
  local marker=""

  if ! command -v pod >/dev/null 2>&1; then
    echo "[bootstrap-local] CocoaPods is required because expo/ios/Pods is missing" >&2
    exit 1
  fi

  if [[ "${IOS_NATIVE_COPIED}" == "1" || ! -f "${manifest_lock}" ]] ||
    [[ "${REPO_ROOT}/expo/package.json" -nt "${manifest_lock}" ]] ||
    [[ "${REPO_ROOT}/expo/package-lock.json" -nt "${manifest_lock}" ]] ||
    [[ "${ios_dir}/Podfile" -nt "${manifest_lock}" ]] ||
    [[ "${ios_dir}/Podfile.properties.json" -nt "${manifest_lock}" ]] ||
    [[ -n "$(find "${REPO_ROOT}/expo/modules" -type f \( -name "*.podspec" -o -name expo-module.config.json \) -newer "${manifest_lock}" -print -quit)" ]]; then
    install_needed=1
  fi

  # CocoaPods can replace prebuilt Debug binaries without updating React Native's
  # copied Release markers. An empty marker makes its build scripts select the
  # requested Debug or Release archive on the next xcodebuild.
  for marker in \
    "${ios_dir}/Pods/.last_build_configuration" \
    "${ios_dir}/Pods/React-Core-prebuilt/.last_build_configuration" \
    "${ios_dir}/Pods/ReactNativeDependencies/.last_build_configuration"; do
    if [[ -f "${marker}" ]] &&
      [[ "${install_needed}" == "1" || "${manifest_lock}" -nt "${marker}" ]]; then
      : > "${marker}"
    fi
  done

  if [[ "${install_needed}" == "1" ]]; then
    echo "[bootstrap-local] installing/updating iOS pods"
    (cd "${ios_dir}" && pod install)
  fi
}

if [[ "${DO_ENV}" == "1" ]]; then
  copy_local_env_files
fi
share_private_runner_logs
if [[ "${DO_PRIVATE_RUNNER}" == "1" ]]; then
  copy_local_runner_token
  ensure_npm_install "${REPO_ROOT}/private_runner" "private_runner"
fi
if [[ "${DO_EXPO}" == "1" ]]; then
  ensure_npm_install "${REPO_ROOT}/expo" "expo"
fi
if [[ "${DO_IOS_NATIVE}" == "1" ]]; then
  ensure_ios_native_workspace
  ensure_ios_pods
fi
