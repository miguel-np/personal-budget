import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';
import { proveSyntheticBootstrap, requestBootstrapAccount } from './actual-bootstrap-proof.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
try {
  // Both approved/published and scanned candidate acceptance already require
  // disposable native runner paths and exact running container identity.
  if (process.env.ACTUAL_SERVER_PASSWORD !== 'ci-only-password-for-synthetic-acceptance' ||
      process.env.DEBUG || process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE) {
    throw new Error('Disposable synthetic credentials and non-debug logging required.');
  }
  const fixture = await assertHardenedAcceptanceFixture(root);
  for (const directory of [fixture.directory, fixture.paths.legacyData, fixture.paths.appState, fixture.paths.backupDirectory]) {
    if ((await readdir(directory)).length !== 0) throw new Error('Synthetic acceptance paths must begin empty.');
  }
  await proveSyntheticBootstrap(requestBootstrapAccount, process.env.ACTUAL_SERVER_PASSWORD, randomBytes(32).toString('base64url'));
  console.log('ACTUAL_FRESH_BOOTSTRAP_PROOF_OK');
} catch {
  // Never emit passwords, session identifiers, response bodies, raw errors or
  // environment values, even when a write may already have occurred.
  console.error('Synthetic Actual bootstrap proof failed. No retry or reset attempted.');
  process.exitCode = 1;
}
