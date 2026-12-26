import { setTimeout as wait } from 'node:timers/promises';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import {
  assertApprovedRuntime, assertRuntimeContainer, inspectApprovedContainer, inspectApprovedContainerHealth,
  readApprovedLocalConfig, runApprovedDocker, type ValidatedActualRuntime,
} from './actual-runtime-preflight.js';
import { assertHardenedDataDirectory } from './actual-runtime-provenance.js';
import { assertFreshAttemptCredential, recordFreshAttempt, recordFreshCompletion, verifyFreshInitializationAdmission } from './actual-fresh-initialization.js';
import { initializeFreshPassword, requestBootstrapAccount } from './actual-bootstrap-proof.js';
import { requireFreePort } from './local-port-guard.js';

async function awaitFreshHealth(root: string, runtime: ValidatedActualRuntime, directory: string): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await inspectApprovedContainerHealth(root, runtime, directory)) {
      await assertHardenedDataDirectory(directory, false);
      return;
    }
    await wait(500);
  }
  throw new Error('El servidor no alcanzó un estado de salud verificable.');
}

const defaults = {
  readConfig: readApprovedLocalConfig, lock: withActualRuntimeLock, admit: verifyFreshInitializationAdmission,
  runtime: assertApprovedRuntime, inspect: inspectApprovedContainer, assertContainer: assertRuntimeContainer,
  freePort: requireFreePort, recordAttempt: recordFreshAttempt, docker: runApprovedDocker,
  health: awaitFreshHealth, verifyCredential: assertFreshAttemptCredential, initialize: initializeFreshPassword,
  request: requestBootstrapAccount, complete: recordFreshCompletion,
};

export async function startFreshActual(root: string, deps = defaults): Promise<void> {
  await deps.readConfig(root);
  await deps.lock(root, async () => {
    const config = await deps.readConfig(root);
    const admission = await deps.admit(root, config);
    const runtime = await deps.runtime(root, config.dataDirectory);
    if (await deps.inspect(root, runtime, config.dataDirectory) !== 'absent') {
      throw new Error('Ya existe un contenedor. No se realizará una primera inicialización.');
    }
    for (const port of [5006, 3000, 4173]) await deps.freePort(port);
    // Persist the attempt even if creating/starting the container or writing
    // authentication times out. Never retry a prepared attempt automatically.
    await deps.recordAttempt(root, admission);
    let startAttempted = false;
    try {
      await deps.docker(root, ['compose', 'create', '--no-build', '--pull', 'never', '--no-recreate', 'actual']);
      await deps.assertContainer(root, runtime, config.dataDirectory, 'stopped');
      startAttempted = true;
      await deps.docker(root, ['compose', 'start', 'actual']);
      await deps.health(root, runtime, config.dataDirectory);
      const refreshed = await deps.readConfig(root);
      await deps.verifyCredential(root, refreshed, admission);
      await deps.assertContainer(root, runtime, config.dataDirectory, 'running');
      await deps.initialize(deps.request, admission.password);
      await deps.complete(root, admission);
    } catch {
      // Only stop a container we attempted to start whose exact identity can
      // still be verified. Leave secrets, markers and all data untouched.
      try {
        if (startAttempted && await deps.inspect(root, runtime, config.dataDirectory) === 'running') {
          await deps.docker(root, ['compose', 'stop', 'actual']);
        }
      } catch { /* Do not act on an unverified container or report raw errors. */ }
      throw new Error('No se pudo verificar la inicialización de Actual. Conserva .env, .local y todos los datos. No repitas el comando ni restablezcas el servidor.');
    }
  });
}
