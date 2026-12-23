#!/usr/bin/env bash
# Hosted synthetic compatibility experiment only; not production updater acceptance.
set -euo pipefail

[[ "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test ]]
[[ "$COMPOSE_FILE" == "$GITHUB_WORKSPACE/infrastructure/actual/compose.synthetic.yaml" ]]
[[ "$COMPOSE_PROJECT_NAME" == personal-budget-actual-candidate-ci ]]
[[ "$ACTUAL_CANDIDATE_SCANNED_ID" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$ACTUAL_IMAGE" == personal-budget-actual:26.12.0-hardened ]]
[[ "$ACTUAL_CANDIDATE_USER" == "$(id -u):$(id -g)" ]]
[[ "$(realpath "$ACTUAL_CANDIDATE_DATA_DIR")" == "$(realpath "$RUNNER_TEMP")"/actual-candidate.* ]]

candidate="$ACTUAL_IMAGE"
source='actualbudget/actual-server:26.12.0@sha256:8d54b6672b0f006b24280899baa16feb84f68b4e79b14040aaaed4227ebe3316'
scratch="$(mktemp -d "$RUNNER_TEMP/actual-migration.XXXXXX")"
install -d -m 700 "$scratch"/{source,trial,recovery,backups,legacy,state}
export ACTUAL_SERVER_URL=http://127.0.0.1:5006
export ACTUAL_DATA_DIR="$scratch/legacy" APP_STATE_DIR="$scratch/state"
export BACKUP_DIR="$scratch/backups" BACKUP_ENCRYPTION_KEY_FILE="$scratch/backup-key.bin"

set_container() {
  export ACTUAL_IMAGE="$1" ACTUAL_CANDIDATE_DATA_DIR="$scratch/$2" ACTUAL_SERVER_DATA_DIR="$scratch/$2"
}
verify_container() {
  docker inspect personal-budget-actual-candidate | jq -e --arg image "$1" --arg volume "$ACTUAL_CANDIDATE_DATA_DIR" '
    .[0] | .Image == $image and
    .HostConfig.ReadonlyRootfs == true and
    .HostConfig.CapDrop == ["ALL"] and
    .HostConfig.PortBindings["5006/tcp"] == [{"HostIp":"127.0.0.1","HostPort":"5006"}] and
    (.Mounts | any(.Type == "bind" and .Destination == "/data" and .Source == $volume))'
}

docker compose down
trap 'docker compose down' EXIT
docker build --build-arg "ACTUAL_BASE=$source" -t personal-budget-actual:migration-source infrastructure/actual/runtime
source=personal-budget-actual:migration-source
source_id="$(docker image inspect --format '{{.Id}}' "$source")"
set_container "$source" source
docker compose up -d --wait --wait-timeout 120 actual
verify_container "$source_id"
curl --silent --show-error --fail -X POST http://127.0.0.1:5006/account/bootstrap \
  -H 'content-type: application/json' \
  --data "$(node -e 'process.stdout.write(JSON.stringify({password:process.env.ACTUAL_SERVER_PASSWORD}))')" \
  -o /dev/null
npm run test:update:acceptance -- seed
npm run test:update:acceptance -- migration-seed-links
npm run test:update:acceptance -- migration-verify-links
npm run backup:actual
shopt -s nullglob
archives=("$BACKUP_DIR"/personal-budget-*.tar.gz.enc)
[[ "${#archives[@]}" == 1 && -s "${archives[0]}.sha256" ]]
docker compose down
cp -a "$scratch/source/." "$scratch/trial/"

set_container "$candidate" trial
[[ "$(docker image inspect --format '{{.Id}}' "$ACTUAL_IMAGE")" == "$ACTUAL_CANDIDATE_SCANNED_ID" ]]
docker compose up -d --wait --wait-timeout 120 actual
verify_container "$ACTUAL_CANDIDATE_SCANNED_ID"
npm run test:update:acceptance -- migration-verify-links
docker compose down
docker compose up -d --wait --wait-timeout 120 actual
verify_container "$ACTUAL_CANDIDATE_SCANNED_ID"
npm run test:update:acceptance -- migration-verify-links
docker compose down

# Use the original encrypted source archive, not a backup made after the trial.
# Do not bootstrap or seed this independently mounted recovery destination.
set_container "$candidate" recovery
[[ -z "$(ls -A "$ACTUAL_SERVER_DATA_DIR")" ]]
[[ "$(docker image inspect --format '{{.Id}}' "$ACTUAL_IMAGE")" == "$ACTUAL_CANDIDATE_SCANNED_ID" ]]
npm run restore:actual -- "${archives[0]}" --confirm-data-restore
verify_container "$ACTUAL_CANDIDATE_SCANNED_ID"
npm run test:update:acceptance -- migration-verify-links
