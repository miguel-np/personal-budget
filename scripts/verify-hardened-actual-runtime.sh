#!/usr/bin/env bash
set -Eeuo pipefail
trap 'printf "Hardened runtime guard failed at line %s.\n" "$LINENO" >&2' ERR
fail() { printf 'Hardened runtime guard: %s\n' "$1" >&2; exit 1; }

[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test ]] || fail 'synthetic CI context required'
[[ "$#" == 1 && ( "$1" == fresh || "$1" == running ) ]] || fail 'expected fresh or running mode'
[[ "$PWD" == "${GITHUB_WORKSPACE:?}" && ! -e .env && ! -L .env ]] || fail 'fresh checkout path or environment file mismatch'
[[ "$COMPOSE_FILE" == "$GITHUB_WORKSPACE/infrastructure/actual/compose.synthetic.yaml" ]] || fail 'synthetic Compose file mismatch'
[[ "$COMPOSE_PROJECT_NAME" == personal-budget-actual-candidate-ci ]] || fail 'synthetic Compose project mismatch'
node scripts/verify-hardened-compose-source.mjs "$GITHUB_WORKSPACE"
[[ "$ACTUAL_IMAGE" == personal-budget-actual:26.12.0-hardened ]] || fail 'candidate image tag mismatch'
while IFS='=' read -r -d '' name _; do
  case "$name" in
    COMPOSE_FILE|COMPOSE_PROJECT_NAME) ;;
    DOCKER_*|COMPOSE_*) echo 'Unexpected Docker or Compose environment override.' >&2; exit 1 ;;
  esac
done < <(env -0)
[[ "$(docker --context default context inspect default --format '{{.Endpoints.docker.Host}}')" == unix:///var/run/docker.sock ]] || fail 'local default Docker endpoint mismatch'
[[ "$ACTUAL_CANDIDATE_SCANNED_ID" =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'invalid scanned image ID'
[[ "$ACTUAL_CANDIDATE_ARCHITECTURE" == amd64 || "$ACTUAL_CANDIDATE_ARCHITECTURE" == arm64 ]] || fail 'unsupported candidate architecture'
[[ "$(id -u)" != 0 && "$ACTUAL_CANDIDATE_USER" == "$(id -u):$(id -g)" ]] || fail 'candidate user or host ownership mismatch'
[[ "$ACTUAL_CANDIDATE_DATA_DIR" == "$ACTUAL_SERVER_DATA_DIR" && ! -L "$ACTUAL_CANDIDATE_DATA_DIR" ]] || fail 'candidate data directory mismatch or symlink'
[[ "$(realpath "$ACTUAL_CANDIDATE_DATA_DIR")" == "$(realpath "$RUNNER_TEMP")"/actual-candidate.* ]] || fail 'candidate data path outside the disposable runner'
runner_root="$(realpath "$RUNNER_TEMP")"
[[ "$(realpath "$ACTUAL_DATA_DIR")" == "$runner_root"/actual-candidate-state.*/legacy ]] || fail 'legacy app-state path outside the disposable runner'
[[ "$(realpath "$APP_STATE_DIR")" == "$(dirname "$(realpath "$ACTUAL_DATA_DIR")")"/state ]] || fail 'application state path mismatch'
[[ "$(realpath "$BACKUP_DIR")" == "$runner_root"/actual-candidate-state.*/backups ]] || fail 'backup path outside the disposable runner'
[[ "$(realpath "$(dirname "$BACKUP_ENCRYPTION_KEY_FILE")")" == "$(dirname "$(realpath "$BACKUP_DIR")")" ]] || fail 'backup key parent path mismatch'
[[ "$(basename "$BACKUP_ENCRYPTION_KEY_FILE")" == backup-key.bin && ! -L "$BACKUP_ENCRYPTION_KEY_FILE" ]] || fail 'backup key path mismatch or symlink'
[[ ! -L "$ACTUAL_DATA_DIR" && ! -L "$APP_STATE_DIR" && ! -L "$BACKUP_DIR" ]] || fail 'synthetic state path is a symlink'
[[ "$(docker --context default image inspect --format '{{.Id}}' "$ACTUAL_IMAGE")" == "$ACTUAL_CANDIDATE_SCANNED_ID" ]] || fail 'local image ID differs from scanned ID'
[[ "$(docker --context default image inspect --format '{{.Os}}/{{.Architecture}}' "$ACTUAL_CANDIDATE_SCANNED_ID")" == "linux/$ACTUAL_CANDIDATE_ARCHITECTURE" ]] || fail 'local image architecture differs from scanned platform'

if [[ "$1" == fresh ]]; then
  [[ -d "$ACTUAL_CANDIDATE_DATA_DIR" && -O "$ACTUAL_CANDIDATE_DATA_DIR" && -w "$ACTUAL_CANDIDATE_DATA_DIR" ]] || fail 'fresh data directory is not writable by the runtime user'
  [[ -z "$(find "$ACTUAL_CANDIDATE_DATA_DIR" "$ACTUAL_DATA_DIR" "$APP_STATE_DIR" -mindepth 1 -maxdepth 1 -print -quit)" ]] || fail 'fresh data or app-state directory is not empty'
  [[ -z "$(docker --context default ps -a --filter 'name=^/personal-budget-actual-candidate$' --format '{{.ID}}')" ]] || fail 'another candidate container already exists'
  docker --context default compose config --format json | jq -e --arg owner "$ACTUAL_CANDIDATE_USER" --arg volume "$ACTUAL_CANDIDATE_DATA_DIR" --arg image "$ACTUAL_IMAGE" --arg platform "linux/$ACTUAL_CANDIDATE_ARCHITECTURE" '
    .services.actual as $service | {
      image: ($service.image == $image), pullPolicy: ($service.pull_policy == "never"),
      platform: ($service.platform == $platform), user: ($service.user == $owner),
      readOnly: ($service.read_only == true), capDrop: ($service.cap_drop == ["ALL"]),
      capAdd: (($service.cap_add // []) == []), entrypoint: ($service.entrypoint == null),
      command: ($service.command == null),
      volumeCount: (($service.volumes | length) == 1),
      volumeType: ($service.volumes[0].type == "bind"), volumeSource: ($service.volumes[0].source == $volume),
      volumeTarget: ($service.volumes[0].target == "/data"),
      createHostPath: ((($service.volumes[0] | has("bind")) | not) or
        (($service.volumes[0].bind | type) == "object" and
        ((($service.volumes[0].bind | has("create_host_path")) | not) or $service.volumes[0].bind.create_host_path == false))),
      portCount: (($service.ports | length) == 1), portHost: ($service.ports[0].host_ip == "127.0.0.1"),
      portTarget: ($service.ports[0].target == 5006), portPublished: (($service.ports[0].published | tostring) == "5006")
    } as $checks |
    if all($checks[]; .) then true else error("Unexpected synthetic Compose settings (checks): " + ($checks | tojson) +
      "; field types: " + ({
        platform: ($service.platform | type), entrypoint: ($service.entrypoint | type),
        command: ($service.command | type), createHostPath: ($service.volumes[0].bind.create_host_path | type),
        createHostPathPresent: (($service.volumes[0].bind // {}) | has("create_host_path")),
        portTarget: ($service.ports[0].target | type)
      } | tojson)) end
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
[[ -f "$marker" && ! -L "$marker" ]] || fail 'hardened data marker is missing or unsafe'
[[ "$(stat -c '%u:%g:%a:%h' "$marker")" == "$ACTUAL_CANDIDATE_USER:600:1" ]] || fail 'hardened data marker permissions or owner mismatch'
cmp -s "$marker" <(printf 'personal-budget-actual:26.12.0-hardened\n') || fail 'hardened data marker has unexpected content'
