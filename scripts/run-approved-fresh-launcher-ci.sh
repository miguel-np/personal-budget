#!/usr/bin/env bash
# Additional native proof only, after the original synthetic fixture was stopped
# and removed from Docker by the exact published-runtime acceptance.
set -euo pipefail
[[ "$#" == 0 && "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "${NODE_ENV:-}" == test ]]
[[ "${PB_PUBLISHED_ACCEPTANCE:-}" == 1 && "${ACTUAL_SERVER_PASSWORD:-}" == ci-only-password-for-synthetic-acceptance ]]
[[ "$(realpath "$PWD")" == "$PWD" && "$(id -u)" != 0 && "$(npm --version)" == 12.2.3 ]]
node --import tsx --input-type=module -e '
  import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts";
  import { assertApprovedRuntime, existingActualContainer, readApprovedLocalConfig } from "./scripts/actual-runtime-preflight.ts";
  const root = process.cwd();
  await assertPublishedAcceptanceRoot(root);
  const config = await readApprovedLocalConfig(root);
  await assertApprovedRuntime(root, config.dataDirectory);
  if (await existingActualContainer(root) !== null) throw new Error("Original synthetic container must be absent.");
'
fresh_root="$(mktemp -d "${RUNNER_TEMP:?}/pb-approved.XXXXXX")"
git worktree add --detach "$fresh_root" "${GITHUB_SHA:?}"
chmod 700 "$fresh_root"
cd "$fresh_root"

cleanup() {
  local status=$?
  trap - EXIT
  if [[ -f .env && ! -L .env && -f .local/hardened/.prepared-runtime.json ]]; then
    # Guard the new fixture path and exact image/volume before touching Docker.
    # No force removal or deletion of data, even on failure.
    node --import tsx --input-type=module -e '
      import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts";
      import { assertApprovedRuntime, inspectApprovedContainer, readApprovedLocalConfig, runApprovedDocker } from "./scripts/actual-runtime-preflight.ts";
      import { inspectRuntimeOwnerPresence } from "./scripts/actual-runtime-lock.mjs";
      const root = process.cwd();
      await assertPublishedAcceptanceRoot(root);
      if (await inspectRuntimeOwnerPresence(root) !== "absent") throw new Error("Unresolved fresh owner; preserve fixture.");
      const config = await readApprovedLocalConfig(root);
      const runtime = await assertApprovedRuntime(root, config.dataDirectory);
      if (await inspectApprovedContainer(root, runtime, config.dataDirectory) === "running") {
        await runApprovedDocker(root, ["compose", "stop", "actual"]);
      }
      const stopped = await inspectApprovedContainer(root, runtime, config.dataDirectory);
      if (stopped === "stopped") await runApprovedDocker(root, ["compose", "down"]);
      if (await inspectApprovedContainer(root, runtime, config.dataDirectory) !== "absent") throw new Error("Cannot verify fresh fixture shutdown.");
    ' || status=1
  fi
  exit "$status"
}
trap cleanup EXIT
[[ ! -e .env && ! -L .env && ! -e .local && ! -L .local ]]
npm ci --include=dev
node --import tsx --input-type=module -e '
  import { assertPublishedAcceptanceRoot } from "./scripts/hardened-candidate-fixture.ts";
  await assertPublishedAcceptanceRoot(process.cwd());
'
env -u ACTUAL_SERVER_PASSWORD node --import tsx scripts/setup-hardened-actual.ts --prepare-fresh-initialization
[[ "$(stat -c %a .env)" == 600 && "$(stat -c %a .local/hardened/.fresh-actual-prepared.json)" == 600 ]]
credential_hash="$(sha256sum .env .local/hardened/.fresh-actual-prepared.json)"
env -u ACTUAL_SERVER_PASSWORD npm run actual:start -- --initialize-fresh
[[ "$(sha256sum .env .local/hardened/.fresh-actual-prepared.json)" == "$credential_hash" ]]
[[ "$(stat -c %a .local/hardened/.fresh-actual-attempted.json)" == 600 && "$(stat -c %a .local/hardened/.fresh-actual-completed.json)" == 600 ]]
marker_hash="$(sha256sum .env .local/hardened/.fresh-actual-{prepared,attempted,completed}.json)"
if env -u ACTUAL_SERVER_PASSWORD npm run actual:start -- --initialize-fresh >/dev/null 2>&1; then
  echo 'Repeated first initialization unexpectedly succeeded.' >&2
  exit 1
fi
[[ "$(sha256sum .env .local/hardened/.fresh-actual-{prepared,attempted,completed}.json)" == "$marker_hash" ]]
env -u ACTUAL_SERVER_PASSWORD npm run actual:start
# Verify readback after rejected repeat with the original private credential;
# never print the credential, tokens, response bodies, or raw error.
env -u ACTUAL_SERVER_PASSWORD node --import tsx --input-type=module -e '
  import { assertApprovedRuntime, assertRuntimeContainer, readApprovedLocalConfig } from "./scripts/actual-runtime-preflight.ts";
  import { assertFreshInitializationComplete } from "./scripts/actual-fresh-initialization.ts";
  import { requestBootstrapAccount, verifyFreshPasswordInventory } from "./scripts/actual-bootstrap-proof.ts";
  try {
    const root = process.cwd();
    const config = await readApprovedLocalConfig(root);
    const runtime = await assertApprovedRuntime(root, config.dataDirectory);
    await assertRuntimeContainer(root, runtime, config.dataDirectory, "running");
    await assertFreshInitializationComplete(root, config);
    await verifyFreshPasswordInventory(requestBootstrapAccount, config.values.ACTUAL_SERVER_PASSWORD);
  } catch {
    console.error("Fresh launcher credential/inventory verification failed.");
    process.exitCode = 1;
  }
'
[[ "$(sha256sum .env .local/hardened/.fresh-actual-{prepared,attempted,completed}.json)" == "$marker_hash" ]]
echo 'PUBLISHED_HARDENED_FRESH_LAUNCHER_OK'
# The existing fresh installation remains genuinely empty and has never held
# an archive or key. Prove the first confirmed web backup without removing
# anything from the separate original published fixture.
npm run build
node --import tsx scripts/actual-web-first-backup-acceptance.ts
[[ "$(sha256sum .env .local/hardened/.fresh-actual-{prepared,attempted,completed}.json)" == "$marker_hash" ]]
