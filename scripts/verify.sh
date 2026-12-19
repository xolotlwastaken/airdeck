#!/usr/bin/env bash
set -u -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

RUN_BUILD=0
for arg in "$@"; do
  case "$arg" in
    --build)
      RUN_BUILD=1
      ;;
    -h|--help)
      echo "Usage: $0 [--build]"
      echo "  --build   Also run 'npm run tauri build' after check/typecheck/test."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--build]" >&2
      exit 2
      ;;
  esac
done

if [[ "${AIRDECK_BUILD:-0}" == "1" ]]; then
  RUN_BUILD=1
fi

if [[ -f "$HOME/.cargo/env" ]]; then
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
fi

cd "$ROOT_DIR"

declare -a NAMES=()
declare -a STATUSES=()
declare -a DURATIONS=()
declare -a NOTES=()
OVERALL_FAIL=0

run_check() {
  local name="$1"
  shift

  echo ""
  echo "=== [RUN] $name ==="
  local start_s end_s elapsed rc
  start_s="$(date +%s)"

  if "$@"; then
    rc=0
  else
    rc=$?
  fi

  end_s="$(date +%s)"
  elapsed=$((end_s - start_s))

  NAMES+=("$name")
  DURATIONS+=("${elapsed}s")
  if [[ $rc -eq 0 ]]; then
    STATUSES+=("PASS")
    NOTES+=("exit 0")
  else
    STATUSES+=("FAIL")
    NOTES+=("exit $rc")
    OVERALL_FAIL=1
  fi
}

skip_check() {
  local name="$1"
  local reason="$2"
  NAMES+=("$name")
  STATUSES+=("SKIP")
  DURATIONS+=("-")
  NOTES+=("$reason")
}

run_check "cargo check" cargo check --manifest-path "$ROOT_DIR/src-tauri/Cargo.toml"
run_check "npm run typecheck" npm run typecheck
run_check "npm run test" npm run test

if [[ $RUN_BUILD -eq 1 ]]; then
  run_check "npm run tauri build" npm run tauri build
else
  skip_check "npm run tauri build" "pass --build to enable"
fi

echo ""
echo "========================================================================"
echo "AirDeck Verification Summary"
echo "========================================================================"
printf "%-24s %-8s %-10s %s\n" "Check" "Status" "Duration" "Notes"
echo "------------------------------------------------------------------------"
for i in "${!NAMES[@]}"; do
  printf "%-24s %-8s %-10s %s\n" "${NAMES[$i]}" "${STATUSES[$i]}" "${DURATIONS[$i]}" "${NOTES[$i]}"
done
echo "========================================================================"

if [[ $OVERALL_FAIL -ne 0 ]]; then
  echo "OVERALL: FAIL"
  exit 1
fi

echo "OVERALL: PASS"
exit 0
