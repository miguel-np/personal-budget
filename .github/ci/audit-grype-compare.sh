#!/usr/bin/env bash
# Comparative audit only. This does not replace any existing scanner or CI gate.
set -euo pipefail
umask 077
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${GITHUB_REF:-}" == refs/heads/audit/grype-runtime-proof-20270102* ]]
[[ "$(docker context inspect default --format '{{.Endpoints.docker.Host}}')" == unix:///var/run/docker.sock ]]
base="${RUNNER_TEMP:?}/comparative-scan"
mkdir -p "$base/bin" "$base/reports"
export PATH="$base/bin:$PATH"
export GRYPE_DB_CACHE_DIR="$base/grype-db" GRYPE_DB_MAX_ALLOWED_BUILT_AGE=24h GRYPE_DB_VALIDATE_AGE=true GRYPE_DB_VALIDATE_BY_HASH_ON_START=true GRYPE_DB_REQUIRE_UPDATE_CHECK=true GRYPE_CHECK_FOR_APP_UPDATE=false GRYPE_DB_UPDATE_AVAILABLE_TIMEOUT=60s GRYPE_DB_UPDATE_DOWNLOAD_TIMEOUT=10m
export SYFT_CHECK_FOR_APP_UPDATE=false
install_tools() {
  local arch="$(uname -m)" target="" gx="" sx="" tx="" tf=""
  case "$arch" in
    x86_64) target=amd64; gx=eac3d7bfde660dcf286c32da3e470e1dd957fe5fe31bf4b32967587b35fb28fe; sx=8bf6b1b9f1cd0b9eaca595f8f4b45f5d2815850a5b0f78d31fac0023772d24e8; tx=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6; tf=Linux-64bit;;
    aarch64) target=arm64; gx=aa47fcf12b17facbb55c7d620ce2eb819e2bc4a2fd3f1b5a67c416532cb5f145; sx=3d9c44f7ce58599d3bd81461dfec1db79d0df5590485376831b079896448b1e2; tx=fd74c0251b136a68532f1cdbe38c3a52c2da1b4f11b0b81f643babfbc36ca595; tf=Linux-ARM64;;
    *) exit 2;;
  esac
  install_one() {
    local tool="$1" url="$2" sha="$3" archive="$base/$1.tar.gz"
    curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 2 -o "$archive" "$url"
    printf '%s  %s\n' "$sha" "$archive" | sha256sum --check
    tar -xzf "$archive" -C "$base/bin" "$tool"
    rm -f "$archive"
  }
  install_one grype "https://github.com/anchore/grype/releases/download/v0.124.0/grype_0.124.0_linux_${target}.tar.gz" "$gx"
  install_one syft "https://github.com/anchore/syft/releases/download/v1.58.0/syft_1.58.0_linux_${target}.tar.gz" "$sx"
  install_one trivy "https://github.com/aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_${tf}.tar.gz" "$tx"
  grype version; syft version; trivy --version
  grype db update
  grype db status -o json > "$base/db.json"
  python3 - "$base/db.json" <<'PY'
import json,sys,datetime
d=json.load(open(sys.argv[1])); now=datetime.datetime.now(datetime.timezone.utc)
built=datetime.datetime.fromisoformat(d['built'].replace('Z','+00:00'))
assert d.get('valid') is True and d['schemaVersion'].startswith('v6.') and 0 <= (now-built).total_seconds() <= 86400
assert d['from'].startswith('https://grype.anchore.io/databases/') and 'checksum=sha256' in d['from']
print('Grype DB valid and fresh:', built.isoformat(), d['schemaVersion'])
PY
  # The hash check is enabled for every scan, after a required update check.
}
scan_one() {
  local ref="$1" policy="$2" name="$3" id dir status=0 sec_status=0
  [[ "$policy" == zero || "$policy" == high ]]
  [[ "$name" =~ ^[a-z0-9-]+$ ]]
  dir="$base/reports/$name"
  mkdir -p "$dir"
  id="$(docker image inspect --format '{{.Id}}' "$ref")"
  [[ "$id" =~ ^sha256:[0-9a-f]{64}$ ]]
  docker image inspect --format '{{.Os}}/{{.Architecture}}' "$id" > "$dir/platform"
  syft scan "docker:$id" -o "syft-json=$dir/syft.json" -o "cyclonedx-json=$dir/cdx.json"
  trivy image --cache-dir "$base/trivy-inventory" --skip-version-check --disable-telemetry --image-src docker --format cyclonedx --no-progress --timeout 5m --output "$dir/trivy.cdx.json" "$id"
  python3 .github/ci/audit-grype-verify.py contrast "$dir" "$id"
  # Both reports are bound to one source by a single Syft execution and hash receipt.
  python3 .github/ci/audit-grype-verify.py inventory "$dir" "$id"
  if [[ "$name" == approved || "$name" == candidate ]]; then
    python3 .github/ci/audit-grype-verify.py actual "$dir" "$name"
  fi
  local threshold=negligible
  [[ "$policy" != high ]] || threshold=high
  grype "sbom:$dir/syft.json" --fail-on "$threshold" -o json > "$dir/grype.json" || status=$?
  [[ "$status" == 0 || "$status" == 2 ]]
  grype db status -o json > "$dir/db.json"
  python3 .github/ci/audit-grype-verify.py result "$dir" "$id" "$policy" "$status"
  # Image secret scan only: does not read the stale vulnerability DB.
  # No raw secret contents or entire inventories are published.
  trivy image --cache-dir "$base/trivy-secret" --skip-version-check --disable-telemetry --image-src docker --scanners secret --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --no-progress --timeout 5m --format json --output "$dir/secret.json" --exit-code 1 "$id" || sec_status=$?
  [[ "$sec_status" == 0 || "$sec_status" == 1 ]]
  python3 .github/ci/audit-grype-verify.py secret "$dir" "$id" "$sec_status"
  test "$(docker image inspect --format '{{.Id}}' "$ref")" = "$id"
  # Return failure on vulnerability/secret findings only after sanitized evidence.
  python3 .github/ci/audit-grype-verify.py enforce "$dir" "$policy"
}
case "${1:-}" in
  install) [[ $# == 1 ]]; install_tools ;;
  scan) [[ $# == 4 ]]; scan_one "$2" "$3" "$4" ;;
  *) exit 2;;
esac
