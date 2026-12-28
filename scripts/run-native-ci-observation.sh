#!/usr/bin/env bash
set -euo pipefail

[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test ]]
[[ "$#" == 1 && ( "$1" == full || "$1" == smoke ) ]]
[[ "$PWD" == "${GITHUB_WORKSPACE:?}" && "$(realpath "$PWD")" == "$PWD" && "$(realpath "${RUNNER_TEMP:?}")" == "$RUNNER_TEMP" ]]
mode="$1"
canonical=smoke
output="$RUNNER_TEMP/pb-native-smoke-observation.json"
if [[ "$mode" == full ]]; then
  canonical=acceptance
  output="$RUNNER_TEMP/pb-native-acceptance-receipt.json"
fi
private="$(mktemp -d "$RUNNER_TEMP/pb-native-observe.XXXXXX")"
chmod 700 "$private"
log="$private/acceptance.log"
before="$private/before.json"
after="$private/after.json"
cleanup() {
  rm -f -- "$log" "$before" "$after"
  rmdir -- "$private"
}
trap cleanup EXIT
# An optional host observation cannot authorize anything. The canonical
# acceptance below and its exact markers/scan/receipt remain mandatory.
if ! node scripts/quality/native-ci-host-observation.mjs before "$before"; then
  echo 'Native pre-run environment observation unavailable.'
fi
bash scripts/run-approved-actual-ci.sh "$canonical" 2>&1 | tee "$log"
if ! node scripts/quality/native-ci-host-observation.mjs after "$after"; then
  echo 'Native post-run environment observation unavailable.'
fi
node scripts/quality/native-ci-receipt.mjs "$log" "$output" "$mode" "$before" "$after"
