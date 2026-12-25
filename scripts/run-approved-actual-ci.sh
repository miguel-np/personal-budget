#!/usr/bin/env bash
set -euo pipefail

[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test ]]
[[ "$#" == 1 && ( "$1" == smoke || "$1" == acceptance ) ]]
[[ "$PWD" == "${GITHUB_WORKSPACE:?}" && "$(realpath "$PWD")" == "$PWD" ]]
[[ ! -e .env && ! -L .env && ! -e .local && ! -L .local ]]
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:?}" && "$(realpath "${RUNNER_TEMP:?}")" == "$RUNNER_TEMP" ]]
[[ "$(id -u)" != 0 && "$(npm --version)" == 12.2.3 ]]
mode="$1"
local_pid=''
source_root="$PWD"
worktree="$(mktemp -d "$RUNNER_TEMP/pb-approved.XXXXXX")"
git worktree add --detach "$worktree" "$GITHUB_SHA"
chmod 700 "$worktree"
cd "$worktree"
export PB_PUBLISHED_ACCEPTANCE=1 ACTUAL_SERVER_PASSWORD=ci-only-password-for-synthetic-acceptance
export NODE_ENV=test

assert_fixture_root() {
  node --import tsx --input-type=module -e '
    import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts";
    await assertPublishedAcceptanceRoot(process.cwd());
  '
}
approved_container() {
  node --import tsx --input-type=module -e '
    import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts";
    import { assertApprovedRuntime, assertRuntimeContainer, readApprovedLocalConfig, runApprovedDocker } from "./scripts/actual-runtime-preflight.ts";
    await assertPublishedAcceptanceRoot(process.cwd());
    const config = await readApprovedLocalConfig(process.cwd());
    const runtime = await assertApprovedRuntime(process.cwd(), config.dataDirectory);
    if (process.argv[1] === "stop") {
      await assertRuntimeContainer(process.cwd(), runtime, config.dataDirectory, "optional");
      await runApprovedDocker(process.cwd(), ["compose", "stop", "actual"]);
      await assertRuntimeContainer(process.cwd(), runtime, config.dataDirectory, "stopped-or-absent");
    } else if (process.argv[1] === "down") {
      await assertRuntimeContainer(process.cwd(), runtime, config.dataDirectory, "stopped-or-absent");
      await runApprovedDocker(process.cwd(), ["compose", "down"]);
    } else {
      await assertRuntimeContainer(process.cwd(), runtime, config.dataDirectory, "running");
    }
  ' "$1"
}
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$local_pid" ]]; then
    kill -TERM "$local_pid" 2>/dev/null || true
    wait "$local_pid" || status=1
  fi
  for report in actual-hardened-trivy.json actual-hardened-trivy-db.json actual-hardened-identity.json actual-approved-policy-identity.json; do
    if [[ -f "$report" && ! -L "$report" ]]; then cp -- "$report" "$source_root/$report"; fi
  done
  if [[ -f .env && -f .local/hardened/.prepared-runtime.json ]]; then
    approved_container stop || status=1
  fi
  exit "$status"
}
trap cleanup EXIT
npm ci --include=dev
assert_fixture_root
bash scripts/scan-approved-actual.sh
node --import tsx scripts/setup-hardened-actual.ts
mkdir -m 700 .acceptance
npm run actual:start
approved_container running
curl --silent --show-error --fail --max-time 3 http://127.0.0.1:5006/ -o /dev/null
if [[ "$mode" == smoke ]]; then
  npm run build
  node --import tsx scripts/start-local-approved.ts > "$RUNNER_TEMP/pb-approved-local-runtime.log" 2>&1 &
  local_pid=$!
  ready=false
  for _ in {1..70}; do
    kill -0 "$local_pid" 2>/dev/null || break
    if curl --silent --fail --max-time 1 http://127.0.0.1:3000/health -o /dev/null &&
       curl --silent --fail --max-time 1 http://127.0.0.1:4173/ -o /dev/null &&
       grep -Fq 'personal-budget listo en http://127.0.0.1:4173' "$RUNNER_TEMP/pb-approved-local-runtime.log"; then
      ready=true; break
    fi
    sleep 1
  done
  [[ "$ready" == true ]]
  if output="$(npm run backup:actual 2>&1)"; then
    echo 'Backup unexpectedly ran while the canonical local API was listening.' >&2; exit 1
  fi
  grep -Fq 'Personal Budget API is still listening.' <<< "$output"
  [[ -z "$(find .local/hardened/backups -mindepth 1 -maxdepth 1 -print -quit)" ]]
  kill -TERM "$local_pid"
  wait "$local_pid"
  local_pid=''
  if curl --silent --max-time 1 http://127.0.0.1:3000/health -o /dev/null ||
     curl --silent --max-time 1 http://127.0.0.1:4173/ -o /dev/null; then
    echo 'Canonical application ports remain occupied after shutdown.' >&2; exit 1
  fi
  approved_container running
  exit 0
fi

npm run build:libs
curl --silent --show-error --fail --retry 5 --retry-delay 1 -X POST http://127.0.0.1:5006/account/bootstrap \
  -H 'content-type: application/json' --data "$(node -e 'process.stdout.write(JSON.stringify({password:process.env.ACTUAL_SERVER_PASSWORD}))')" -o /dev/null
node --import tsx scripts/actual-update-acceptance.ts seed
node --import tsx scripts/actual-update-acceptance.ts migration-seed-links
node --import tsx scripts/actual-update-acceptance.ts migration-verify-links
node --import tsx scripts/backup-restore-acceptance.ts seed
node --import tsx scripts/backup-restore-acceptance.ts roundtrip
approved_container running
node --import tsx scripts/actual-update-acceptance.ts migration-verify-links

approved_container stop
npm run actual:start
approved_container running
node --import tsx scripts/actual-update-acceptance.ts migration-verify-links
node --import tsx scripts/backup-restore-acceptance.ts verify-restored
node --import tsx scripts/actual-update-acceptance.ts transactions

shopt -s nullglob
archives=(.local/hardened/backups/personal-budget-*.tar.gz.enc)
[[ "${#archives[@]}" == 1 && -s "${archives[0]}.sha256" ]]
archive_hash="$(sha256sum "${archives[0]}" "${archives[0]}.sha256" .env)"
rejection_scratch="$(mktemp -d "$RUNNER_TEMP/pb-approved-rejection.XXXXXX")"
cat > "$rejection_scratch/docker" <<'EOF'
#!/usr/bin/env bash
printf 'unexpected Docker invocation\n' > "${PB_REJECTION_DOCKER_CALLED:?}"
exit 99
EOF
chmod 700 "$rejection_scratch/docker"
export PB_REJECTION_DOCKER_CALLED="$rejection_scratch/docker-called"
expected='No supported Actual runtime update or rollback is available. Preserve existing data and backups; use only the approved hardened 26.12 runtime.'
reject_update() {
  local output
  if output="$(PATH="$rejection_scratch:$PATH" node --import tsx scripts/safe-update.ts "$@" 2>&1)"; then
    echo 'An unsupported runtime transition unexpectedly succeeded.' >&2; exit 1
  fi
  grep -Fq "$expected" <<< "$output"
  [[ ! -e "$PB_REJECTION_DOCKER_CALLED" && ! -e .local/update-state.json ]]
}
reject_update preflight --to actualbudget/actual-server:26.10.0
reject_update update --to actualbudget/actual-server:26.11.0 --confirm
reject_update restore-backup --backup "${archives[0]}" --to-image actualbudget/actual-server:26.12.0 --confirm-data-restore
reject_update update --to "$(jq -er .reference infrastructure/actual/approved-runtime.json)" --confirm
[[ "$(sha256sum "${archives[0]}" "${archives[0]}.sha256" .env)" == "$archive_hash" ]]
approved_container running
node --import tsx scripts/actual-update-acceptance.ts migration-verify-links
node --import tsx scripts/backup-restore-acceptance.ts verify-restored
node --import tsx scripts/verify-hardened-backup-rejection.ts

# Cold recovery uses a new empty canonical path; the synthetic source remains preserved.
assert_fixture_root
approved_container stop
approved_container down
[[ ! -e .preserved-source && ! -e .preserved-env && ! -L .preserved-source && ! -L .preserved-env ]]
for path in .local .local/hardened "${archives[0]}" "${archives[0]}.sha256" .local/hardened/backup-key.bin .env; do
  [[ ! -L "$path" && "$(stat -c %u "$path")" == "$(id -u)" && "$(realpath "$path")" == "$PWD/$path" ]]
done
mv -- .local .preserved-source
mv -- .env .preserved-env
node --import tsx scripts/setup-hardened-actual.ts
[[ -z "$(find .local/hardened/actual-server-data .local/hardened/actual-api .local/hardened/app-state -mindepth 1 -maxdepth 1 -print -quit)" ]]
name="$(basename "${archives[0]}")"
cp --preserve=mode -- ".preserved-source/hardened/backups/$name" ".local/hardened/backups/$name"
cp --preserve=mode -- ".preserved-source/hardened/backups/$name.sha256" ".local/hardened/backups/$name.sha256"
cp --preserve=mode -- .preserved-source/hardened/backup-key.bin .local/hardened/backup-key.bin
npm run restore:actual -- ".local/hardened/backups/$name" --confirm-data-restore
approved_container running
node --import tsx scripts/actual-update-acceptance.ts migration-verify-links
node --import tsx scripts/backup-restore-acceptance.ts verify-restored
node --import tsx scripts/category-batch-acceptance.ts
PERSONAL_BUDGET_RUN_SYNTHETIC_ACTUAL_IMPORT_ACCEPTANCE=1 node --import tsx scripts/actual-import-acceptance.ts
printf 'PUBLISHED_HARDENED_ACCEPTANCE_OK\n'
