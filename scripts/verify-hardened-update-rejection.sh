#!/usr/bin/env bash
set -euo pipefail

bash scripts/verify-hardened-actual-runtime.sh running
[[ ! -e .env && ! -L .env && ! -e .local/update-state.json ]]
shopt -s nullglob
archives=("$BACKUP_DIR"/personal-budget-*.tar.gz.enc)
[[ "${#archives[@]}" == 1 && -s "${archives[0]}.sha256" ]]
archive_hash="$(sha256sum "${archives[0]}" "${archives[0]}.sha256")"
scratch="$(mktemp -d "$RUNNER_TEMP/actual-update-rejection.XXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
cat > "$scratch/docker" <<'EOF'
#!/usr/bin/env bash
printf 'unexpected Docker invocation\n' > "${PB_REJECTION_DOCKER_CALLED:?}"
exit 99
EOF
chmod 700 "$scratch/docker"
export PB_REJECTION_DOCKER_CALLED="$scratch/docker-called"
expected='No supported Actual runtime update or rollback is available. Preserve existing data and backups; use only the approved hardened 26.12 runtime.'
reject() {
  local output
  if output="$(PATH="$scratch:$PATH" node --import tsx scripts/hardened-candidate-safe-update.ts "$@" 2>&1)"; then
    echo 'An unsupported runtime transition unexpectedly succeeded.' >&2
    exit 1
  fi
  printf '%s\n' "$output"
  grep -Fq "$expected" <<< "$output"
  [[ ! -e "$PB_REJECTION_DOCKER_CALLED" && ! -e .env && ! -L .env && ! -e .local/update-state.json ]]
}
reject preflight --to actualbudget/actual-server:26.10.0
reject update --to actualbudget/actual-server:26.11.0 --confirm
reject restore-backup --backup "${archives[0]}" --to-image actualbudget/actual-server:26.12.0 --confirm-data-restore
reject update --to "$ACTUAL_IMAGE" --confirm
[[ "$(sha256sum "${archives[0]}" "${archives[0]}.sha256")" == "$archive_hash" ]]
bash scripts/verify-hardened-actual-runtime.sh running
