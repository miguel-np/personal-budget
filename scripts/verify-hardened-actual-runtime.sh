#!/usr/bin/env bash
set -euo pipefail

[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test ]]
[[ "$#" == 1 && ( "$1" == fresh || "$1" == running ) ]]
[[ "$PWD" == "${GITHUB_WORKSPACE:?}" && ! -e .env && ! -L .env ]]
[[ "$COMPOSE_FILE" == "$GITHUB_WORKSPACE/infrastructure/actual/compose.synthetic.yaml" ]]
[[ "$COMPOSE_PROJECT_NAME" == personal-budget-actual-candidate-ci ]]
[[ "$ACTUAL_IMAGE" == personal-budget-actual:26.12.0-hardened ]]
while IFS='=' read -r -d '' name _; do
  case "$name" in
    COMPOSE_FILE|COMPOSE_PROJECT_NAME) ;;
    DOCKER_*|COMPOSE_*) echo 'Unexpected Docker or Compose environment override.' >&2; exit 1 ;;
  esac
done < <(env -0)
[[ "$(docker --context default context inspect default --format '{{.Endpoints.docker.Host}}')" == unix:///var/run/docker.sock ]]
[[ "$ACTUAL_CANDIDATE_SCANNED_ID" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$ACTUAL_CANDIDATE_ARCHITECTURE" == amd64 || "$ACTUAL_CANDIDATE_ARCHITECTURE" == arm64 ]]
[[ "$(id -u)" != 0 && "$ACTUAL_CANDIDATE_USER" == "$(id -u):$(id -g)" ]]
[[ "$ACTUAL_CANDIDATE_DATA_DIR" == "$ACTUAL_SERVER_DATA_DIR" && ! -L "$ACTUAL_CANDIDATE_DATA_DIR" ]]
[[ "$(realpath "$ACTUAL_CANDIDATE_DATA_DIR")" == "$(realpath "$RUNNER_TEMP")"/actual-candidate.* ]]
runner_root="$(realpath "$RUNNER_TEMP")"
[[ "$(realpath "$ACTUAL_DATA_DIR")" == "$runner_root"/actual-candidate-state.*/legacy ]]
[[ "$(realpath "$APP_STATE_DIR")" == "$(dirname "$(realpath "$ACTUAL_DATA_DIR")")"/state ]]
[[ "$(realpath "$BACKUP_DIR")" == "$runner_root"/actual-candidate-state.*/backups ]]
[[ "$(realpath "$(dirname "$BACKUP_ENCRYPTION_KEY_FILE")")" == "$(dirname "$(realpath "$BACKUP_DIR")")" ]]
[[ "$(basename "$BACKUP_ENCRYPTION_KEY_FILE")" == backup-key.bin && ! -L "$BACKUP_ENCRYPTION_KEY_FILE" ]]
[[ ! -L "$ACTUAL_DATA_DIR" && ! -L "$APP_STATE_DIR" && ! -L "$BACKUP_DIR" ]]
[[ "$(docker --context default image inspect --format '{{.Id}}' "$ACTUAL_IMAGE")" == "$ACTUAL_CANDIDATE_SCANNED_ID" ]]
[[ "$(docker --context default image inspect --format '{{.Os}}/{{.Architecture}}' "$ACTUAL_CANDIDATE_SCANNED_ID")" == "linux/$ACTUAL_CANDIDATE_ARCHITECTURE" ]]

if [[ "$1" == fresh ]]; then
  [[ -d "$ACTUAL_CANDIDATE_DATA_DIR" && -O "$ACTUAL_CANDIDATE_DATA_DIR" && -w "$ACTUAL_CANDIDATE_DATA_DIR" ]]
  [[ -z "$(find "$ACTUAL_CANDIDATE_DATA_DIR" "$ACTUAL_DATA_DIR" "$APP_STATE_DIR" -mindepth 1 -maxdepth 1 -print -quit)" ]]
  [[ -z "$(docker --context default ps -a --filter 'name=^/personal-budget-actual-candidate$' --format '{{.ID}}')" ]]
  docker --context default compose config --format json | jq -e --arg owner "$ACTUAL_CANDIDATE_USER" --arg volume "$ACTUAL_CANDIDATE_DATA_DIR" --arg image "$ACTUAL_IMAGE" --arg platform "linux/$ACTUAL_CANDIDATE_ARCHITECTURE" '
    .services.actual | .image == $image and .pull_policy == "never" and .platform == $platform and .user == $owner and
    .read_only == true and .cap_drop == ["ALL"] and ((.cap_add // []) == []) and
    .entrypoint == null and .command == null and
    (.volumes | length == 1 and .[0].type == "bind" and .[0].source == $volume and .[0].target == "/data" and .[0].bind.create_host_path == false) and
    (.ports | length == 1 and .[0].host_ip == "127.0.0.1" and .[0].target == 5006 and (.[0].published | tostring) == "5006")
  ' >/dev/null
  exit 0
fi

for attempt in $(seq 1 30); do
  [[ "$(docker --context default inspect --format '{{.State.Health.Status}}' personal-budget-actual-candidate)" == healthy ]] && break
  sleep 2
done
docker --context default inspect personal-budget-actual-candidate | jq -e \
  --arg owner "$ACTUAL_CANDIDATE_USER" --arg volume "$ACTUAL_CANDIDATE_DATA_DIR" --arg image "$ACTUAL_CANDIDATE_SCANNED_ID" '
    .[0] | .Image == $image and .State.Running and .State.Health.Status == "healthy" and
    .Config.User == $owner and
    .Config.Entrypoint == ["/usr/local/bin/node","/usr/local/lib/personal-budget/actual-entrypoint.mjs"] and .Config.Cmd == ["app.js"] and
    .HostConfig.ReadonlyRootfs == true and .HostConfig.CapDrop == ["ALL"] and
    ((.HostConfig.CapAdd // []) == []) and
    (.HostConfig.SecurityOpt | any(. == "no-new-privileges" or . == "no-new-privileges:true")) and
    (.HostConfig.PortBindings["5006/tcp"] == [{"HostIp":"127.0.0.1","HostPort":"5006"}]) and
    ([.Mounts[] | select(.Type == "bind")] | length == 1 and .[0].Destination == "/data" and .[0].Source == $volume)
  ' >/dev/null
marker="$ACTUAL_CANDIDATE_DATA_DIR/.personal-budget-hardened-runtime"
[[ -f "$marker" && ! -L "$marker" ]]
[[ "$(stat -c '%u:%g:%a:%h' "$marker")" == "$ACTUAL_CANDIDATE_USER:600:1" ]]
cmp -s "$marker" <(printf 'personal-budget-actual:26.12.0-hardened\n')
