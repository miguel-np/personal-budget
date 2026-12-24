#!/usr/bin/env bash
set -euo pipefail

bash scripts/verify-hardened-actual-runtime.sh running
shopt -s nullglob
archives=("$BACKUP_DIR"/personal-budget-*.tar.gz.enc)
[[ "${#archives[@]}" == 1 && -s "${archives[0]}.sha256" ]]
archive_hash="$(sha256sum "${archives[0]}" "${archives[0]}.sha256")"
witness="$ACTUAL_SERVER_DATA_DIR/.ci-rollback-witness"
[[ ! -e "$witness" && ! -L "$witness" ]]
(umask 077; set -o noclobber; printf 'synthetic rollback witness\n' > "$witness")
output=''
if output="$(PERSONAL_BUDGET_TEST_FAIL_AFTER_RESTORE_SWITCH=1 node --import tsx scripts/hardened-candidate-actual-backup.ts restore "${archives[0]}" --confirm-data-restore 2>&1)"; then
  echo 'The injected hardened restore failure did not occur.' >&2
  exit 1
fi
printf '%s\n' "$output"
grep -Fq 'Injected hardened restore verification failure.' <<< "$output"
grep -Fq 'previous Actual and application state were restored to disk; Actual remains stopped.' <<< "$output"
[[ -f "$witness" && "$(cat "$witness")" == 'synthetic rollback witness' ]]
[[ "$(sha256sum "${archives[0]}" "${archives[0]}.sha256")" == "$archive_hash" ]]
[[ -z "$(docker --context default ps --filter 'name=^/personal-budget-actual-candidate$' --format '{{.ID}}')" ]]
[[ "$(docker --context default image inspect --format '{{.Id}}' "$ACTUAL_IMAGE")" == "$ACTUAL_CANDIDATE_SCANNED_ID" ]]
docker --context default compose up -d --wait --wait-timeout 120 actual
bash scripts/verify-hardened-actual-runtime.sh running
rm -- "$witness"
