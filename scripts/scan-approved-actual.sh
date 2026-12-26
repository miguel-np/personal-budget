#!/usr/bin/env bash
set -euo pipefail

[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test ]]
[[ ! -e .env && ! -L .env && ! -e .local && ! -L .local ]]
if [[ "$PWD" != "${GITHUB_WORKSPACE:?}" ]]; then
  node --import tsx --input-type=module -e 'import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts"; await assertPublishedAcceptanceRoot(process.cwd())'
fi
[[ "$(realpath "$PWD")" == "$PWD" && "$(realpath "$RUNNER_TEMP")" == "$RUNNER_TEMP" ]]
[[ "$(id -u)" != 0 && "$(npm --version)" == 12.2.3 ]]
node --test scripts/verify-hardened-actual-report.test.mjs
identity="$(node --import tsx --input-type=module -e '
  import { resolveApprovedRuntimeForHost, pullApprovedRuntime } from "./scripts/actual-runtime-preflight.ts";
  const runtime = await resolveApprovedRuntimeForHost(process.cwd());
  await pullApprovedRuntime(process.cwd(), runtime);
  process.stdout.write(JSON.stringify({
    imageId: runtime.identity.imageId, architecture: runtime.identity.platform.split("/")[1],
    reference: runtime.image, manifestDigest: runtime.manifestDigest, sourceCommit: runtime.sourceCommit,
  }));
')"
image_id="$(jq -er .imageId <<< "$identity")"
architecture="$(jq -er .architecture <<< "$identity")"
source_commit="$(jq -er .sourceCommit <<< "$identity")"
[[ "$image_id" =~ ^sha256:[a-f0-9]{64}$ && "$source_commit" =~ ^[a-f0-9]{40}$ ]]
case "$architecture:$(uname -m)" in
  amd64:x86_64|arm64:aarch64) ;;
  *) exit 1 ;;
esac
cache="$(mktemp -d "$RUNNER_TEMP/actual-approved-trivy.XXXXXX")"
archive="$(mktemp "$RUNNER_TEMP/actual-approved-image.XXXXXX")"
trap 'rm -f -- "$archive"' EXIT
docker --context default image save "$image_id" -o "$archive"
docker --context default run --rm --cap-drop ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" -v "$cache:/cache" \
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
' "$cache/db/metadata.json" > actual-hardened-trivy-db.json
node scripts/verify-hardened-actual-report.mjs actual-hardened-trivy.json "$image_id" "$architecture" "$source_commit" actual-hardened-trivy-db.json approved > actual-hardened-identity.json
printf '%s\n' "$identity" > actual-approved-policy-identity.json
