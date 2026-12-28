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
    import { assertApprovedRuntime, assertRuntimeContainer, inspectApprovedContainer, readApprovedLocalConfig, runApprovedDocker } from "./scripts/actual-runtime-preflight.ts";
    import { inspectRuntimeOwnerPresence } from "./scripts/actual-runtime-lock.mjs";
    await assertPublishedAcceptanceRoot(process.cwd());
    if (["stop","down"].includes(process.argv[1]) && await inspectRuntimeOwnerPresence(process.cwd()) !== "absent") {
      throw new Error("Unresolved owned runtime; preserve synthetic fixture.");
    }
    const config = await readApprovedLocalConfig(process.cwd());
    const runtime = await assertApprovedRuntime(process.cwd(), config.dataDirectory);
    if (process.argv[1] === "stop") {
      const status = await inspectApprovedContainer(process.cwd(), runtime, config.dataDirectory);
      if (status === "running") await runApprovedDocker(process.cwd(), ["compose", "stop", "actual"]);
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
if [[ "$mode" == acceptance ]]; then
  node --import tsx scripts/actual-restore-native-helper-acceptance.mjs
fi
mkdir -m 700 .acceptance
npm run actual:start
approved_container running
curl --silent --show-error --fail --max-time 3 http://127.0.0.1:5006/ -o /dev/null
if [[ "$mode" == smoke ]]; then
  npm run build
  # The hosted Linux fixture must prove the real owner prerequisite, not
  # silently exercise the unavailable-prerequisite standalone path.
  node --import tsx --input-type=module -e '
    import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts";
    import { assertOwnerKernelPrerequisite } from "./scripts/maintenance-owner-kernel-lease.mjs";
    await assertPublishedAcceptanceRoot(process.cwd());
    await assertOwnerKernelPrerequisite();
  '
  local_log="$RUNNER_TEMP/pb-approved-local-runtime.log"
  node --import tsx scripts/start-local-approved.ts > "$local_log" 2>&1 &
  local_pid=$!
  ready=false
  for _ in {1..70}; do
    kill -0 "$local_pid" 2>/dev/null || break
    if curl --silent --fail --max-time 1 http://127.0.0.1:3000/health -o /dev/null &&
       curl --silent --fail --max-time 1 http://127.0.0.1:4173/ -o /dev/null &&
       grep -Fq 'personal-budget listo en http://127.0.0.1:4173' "$local_log" &&
       [[ ! -e .local/hardened/.runtime-operation.lock && ! -L .local/hardened/.runtime-operation.lock ]]; then
      ready=true; break
    fi
    sleep 1
  done
  if [[ "$ready" != true ]]; then
    echo 'Canonical application did not complete startup and release its operation lock.' >&2
    # The API startup diagnostic already excludes error messages and configuration values.
    grep -E '^personal-budget API failed to start; (Error|TypeError|ZodError|RangeError|SyntaxError)( \[[A-Z0-9_]{1,64}\])?( at [^[:cntrl:]]{1,1000})?\. Verify local configuration\.$' "$local_log" >&2 || true
    if grep -Fq 'API local terminó inesperadamente' "$local_log"; then echo 'The local API terminated during startup.' >&2; fi
    if grep -Fq 'Frontend compilado terminó inesperadamente' "$local_log"; then echo 'The compiled frontend terminated during startup.' >&2; fi
    if grep -Fq 'La aplicación local terminó antes de estar lista.' "$local_log"; then echo 'The launcher reported that its child exited before readiness.' >&2; fi
    if [[ -e .local/hardened/.runtime-operation.lock || -L .local/hardened/.runtime-operation.lock ]]; then echo 'The runtime operation lock is still present.' >&2; fi
    exit 1
  fi
  private_port="$(node --import tsx --input-type=module -e '
    import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts";
    import { readApprovedOwnerMarkerSnapshot } from "./scripts/maintenance-approved-owner-marker.mjs";
    import { inspectRuntimeOwnerPresence, withActualRuntimeLock } from "./scripts/actual-runtime-lock.mjs";
    const root=process.cwd();
    await assertPublishedAcceptanceRoot(root);
    const {record}=await readApprovedOwnerMarkerSnapshot(root);
    if(await inspectRuntimeOwnerPresence(root)!=="unresolved")throw Error("Expected live approved owner marker.");
    let entered=false,rejected=false;
    try{await withActualRuntimeLock(root,async()=>{entered=true;});}
    catch(error){rejected=error instanceof Error&&error.message==="Runtime owner is active or unconfirmed. Preserve the owner marker and existing data.";}
    if(entered||!rejected)throw Error("Expected ordinary operation exclusion by approved owner.");
    process.stdout.write(String(record.ports.private));
  ')"
  [[ "$private_port" =~ ^[0-9]+$ ]]
  [[ ! -e .local/hardened/backup-key.bin && ! -L .local/hardened/backup-key.bin ]]
  echo 'PUBLISHED_HARDENED_APPLICATION_READY'
  if output="$(npm run backup:actual 2>&1)"; then
    echo 'Backup unexpectedly ran while the canonical local API was listening.' >&2; exit 1
  fi
  if ! grep -Fq 'Runtime owner is active or unconfirmed. Preserve the owner marker and existing data.' <<< "$output"; then
    echo 'Backup was rejected, but not by the exact approved owner guard.' >&2
    exit 1
  fi
  [[ ! -e .local/hardened/backup-key.bin && ! -L .local/hardened/backup-key.bin ]]
  [[ ! -e .local/hardened/.maintenance-journal && ! -L .local/hardened/.maintenance-journal ]]
  [[ ! -e .local/hardened/.maintenance-history && ! -L .local/hardened/.maintenance-history ]]
  if [[ -n "$(find .local/hardened/backups -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
    echo 'The rejected backup unexpectedly created files.' >&2; exit 1
  fi
  echo 'PUBLISHED_HARDENED_ACTIVE_API_BACKUP_REJECTED'
  kill -TERM "$local_pid"
  if ! wait "$local_pid"; then
    echo 'The canonical local launcher exited unsuccessfully after shutdown.' >&2; exit 1
  fi
  local_pid=''
  if curl --silent --max-time 1 http://127.0.0.1:3000/health -o /dev/null ||
     curl --silent --max-time 1 http://127.0.0.1:4173/ -o /dev/null; then
    echo 'Canonical application ports remain occupied after shutdown.' >&2; exit 1
  fi
  node --import tsx --input-type=module -e '
    import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts";
    import { inspectRuntimeOwnerPresence, withActualRuntimeLock } from "./scripts/actual-runtime-lock.mjs";
    import { requireFreePort } from "./scripts/local-port-guard.ts";
    const root=process.cwd();
    await assertPublishedAcceptanceRoot(root);
    if(await inspectRuntimeOwnerPresence(root)!=="absent")throw Error("Owned launcher did not retire its marker.");
    await requireFreePort(3000);await requireFreePort(4173);await requireFreePort(Number(process.argv[1]));
    await withActualRuntimeLock(root,async()=>{});
  ' "$private_port"
  echo 'PUBLISHED_HARDENED_APPLICATION_STOPPED'
  approved_container running
  exit 0
fi

npm run build:libs
node --import tsx scripts/actual-bootstrap-acceptance.ts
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
npm run verify:backup -- "${archives[0]}"
[[ "$(sha256sum "${archives[0]}" "${archives[0]}.sha256" .env)" == "$archive_hash" ]]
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
npm run build:apps
PERSONAL_BUDGET_RUN_SYNTHETIC_ACTUAL_BUDGET_MONTH=1 node --import tsx scripts/actual-budget-month-acceptance.ts
node --import tsx scripts/actual-owned-runtime-acceptance.ts
# Measure both consecutive owned restorations together on each native runner.
TIMEFORMAT='Owned restore acceptance: %R s wall time'
time node --import tsx scripts/actual-owned-restore-acceptance.ts
# Keep the original synthetic fixture intact. No overlapping container or ports.
approved_container stop
approved_container down
bash scripts/run-approved-fresh-launcher-ci.sh
printf 'PUBLISHED_HARDENED_ACCEPTANCE_OK\n'
