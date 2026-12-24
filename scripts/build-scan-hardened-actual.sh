#!/usr/bin/env bash
set -euo pipefail

[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test ]]
[[ "$PWD" == "${GITHUB_WORKSPACE:?}" && ! -e .env && ! -L .env && ! -e .local && ! -L .local ]]
[[ "$ACTUAL_IMAGE" == personal-budget-actual:26.12.0-hardened ]]
case "$ACTUAL_CANDIDATE_ARCHITECTURE:$(uname -m)" in
  amd64:x86_64|arm64:aarch64) ;;
  *) exit 1 ;;
esac
for variable in BUILDX_CONFIG BUILDX_BUILDER BUILDKIT_HOST ACTUAL_SERVER_DATA_DIR ACTUAL_DATA_DIR APP_STATE_DIR BACKUP_DIR BACKUP_ENCRYPTION_KEY_FILE ACTUAL_API_PACKAGE_DIR ACTUAL_ACCEPTANCE_DIR; do
  [[ ! -v "$variable" ]]
done
while IFS='=' read -r -d '' name _; do
  case "$name" in
    COMPOSE_FILE|COMPOSE_PROJECT_NAME) ;;
    DOCKER_*|COMPOSE_*) echo 'Unexpected Docker or Compose environment override.' >&2; exit 1 ;;
  esac
done < <(env -0)
[[ "$(docker --context default context inspect default --format '{{.Endpoints.docker.Host}}')" == unix:///var/run/docker.sock ]]
if [[ -v COMPOSE_FILE || -v COMPOSE_PROJECT_NAME ]]; then
  [[ "${COMPOSE_FILE:-}" == "$GITHUB_WORKSPACE/infrastructure/actual/compose.synthetic.yaml" && "${COMPOSE_PROJECT_NAME:-}" == personal-budget-actual-candidate-ci ]]
fi
[[ "$(npm --version)" == 12.2.3 ]]
node --test scripts/verify-hardened-actual-report.test.mjs
[[ "$#" == 0 || ( "$#" == 1 && "$1" == oci ) ]]
source_commit="$(git rev-parse HEAD)"
[[ "$source_commit" =~ ^[a-f0-9]{40}$ ]]
npm ci --prefix infrastructure/actual --install-strategy=nested --ignore-scripts --omit=dev --no-audit
source_label='org.opencontainers.image.source=https://github.com/miguel-np/personal-budget'
revision_label="org.opencontainers.image.revision=$source_commit"
if [[ "${1:-}" == oci ]]; then
  python3 -B scripts/quality/verify-hardened-oci.test.py
  builder="pb-hardened-$GITHUB_RUN_ID-$ACTUAL_CANDIDATE_ARCHITECTURE"
  oci_archive="$RUNNER_TEMP/actual-hardened-oci.tar"
  docker_archive="$RUNNER_TEMP/actual-hardened-docker.tar"
  [[ ! -e "$oci_archive" && ! -e "$docker_archive" ]]
  docker --context default buildx create --name "$builder" --driver docker-container \
    --driver-opt image=moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c
  trap 'docker --context default buildx rm "$builder" || true; rm -f -- "$docker_archive"' EXIT
  docker --context default buildx build --builder "$builder" --platform "linux/$ACTUAL_CANDIDATE_ARCHITECTURE" \
    --tag "$ACTUAL_IMAGE" --label "$source_label" --label "$revision_label" --provenance=false --sbom=false \
    --output "type=oci,dest=$oci_archive,compression=gzip,force-compression=true,oci-mediatypes=true" \
    --output "type=docker,dest=$docker_archive" infrastructure/actual
  python3 -B scripts/quality/verify-hardened-oci.py "$oci_archive" "$ACTUAL_CANDIDATE_ARCHITECTURE" "$source_commit" > actual-hardened-oci-evidence.json
  docker --context default image load --input "$docker_archive"
  docker --context default image inspect "$ACTUAL_IMAGE" | jq -e --slurpfile evidence actual-hardened-oci-evidence.json '
    .[0] | .Id == $evidence[0].configDigest and .RootFS.Layers == $evidence[0].rootfsDiffIds
  '
  rm -f -- "$docker_archive"
  docker --context default buildx rm "$builder"
  trap - EXIT
else
  docker --context default build --load --tag "$ACTUAL_IMAGE" --label "$source_label" --label "$revision_label" infrastructure/actual
fi
mkdir -p "$RUNNER_TEMP/trivy-cache"
image_id="$(docker --context default image inspect "$ACTUAL_IMAGE" --format '{{.Id}}')"
[[ "$image_id" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$(docker --context default image inspect --format '{{.Os}}/{{.Architecture}}' "$image_id")" == "linux/$ACTUAL_CANDIDATE_ARCHITECTURE" ]]
archive="$(mktemp "$RUNNER_TEMP/actual-hardened.XXXXXX")"
trap 'rm -f -- "$archive"' EXIT
docker --context default image save "$image_id" -o "$archive"
docker --context default run --rm --cap-drop ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" -v "$RUNNER_TEMP/trivy-cache:/cache" \
  -v "$archive:/actual.tar:ro" \
  aquasec/trivy:0.69.3@sha256:bcc376de8d77cfe086a917230e818dc9f8528e3c852f7b1aff648949b6258d1c \
  image --cache-dir /cache --db-repository ghcr.io/aquasecurity/trivy-db:2 \
  --input /actual.tar --scanners vuln --format json --no-progress --list-all-pkgs > actual-hardened-trivy.json
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const db = JSON.parse(readFileSync(process.argv[1], "utf8"));
  const updated = Date.parse(db.UpdatedAt);
  const next = Date.parse(db.NextUpdate);
  const downloaded = Date.parse(db.DownloadedAt);
  if (![updated, next, downloaded].every(Number.isFinite) || next <= updated || next < Date.now() ||
      updated > Date.now() + 300000 || downloaded < updated || downloaded > Date.now() + 300000) {
    throw new Error("Trivy vulnerability database metadata is missing, inconsistent, or stale.");
  }
  process.stdout.write(JSON.stringify(db, null, 2) + "\n");
' "$RUNNER_TEMP/trivy-cache/db/metadata.json" > actual-hardened-trivy-db.json
node scripts/verify-hardened-actual-report.mjs actual-hardened-trivy.json "$image_id" "$ACTUAL_CANDIDATE_ARCHITECTURE" "$source_commit" actual-hardened-trivy-db.json > "$RUNNER_TEMP/actual-hardened-identity.json"
mv "$RUNNER_TEMP/actual-hardened-identity.json" actual-hardened-identity.json
printf 'ACTUAL_CANDIDATE_SCANNED_ID=%s\n' "$image_id" >> "$GITHUB_ENV"
