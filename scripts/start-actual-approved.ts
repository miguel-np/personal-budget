import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { assertApprovedRuntime, assertRuntimeContainer, inspectApprovedContainer, readApprovedLocalConfig, runApprovedDocker } from './actual-runtime-preflight.js';
import { assertHardenedDataDirectory } from './actual-runtime-provenance.js';

async function waitForActual(root: string, runtime: Awaited<ReturnType<typeof assertApprovedRuntime>>, data: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await assertRuntimeContainer(root, runtime, data, 'running');
    const response = await fetch('http://127.0.0.1:5006/', { signal: AbortSignal.timeout(1_000), redirect: 'manual' }).catch(() => null);
    if (response) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status < 500) {
        await assertHardenedDataDirectory(data, false);
        return;
      }
    }
    await wait(500);
  }
  throw new Error('Actual Budget endurecido no respondió a tiempo.');
}

export async function startApprovedActual(root: string): Promise<void> {
  await readApprovedLocalConfig(root);
  await withActualRuntimeLock(root, async () => {
    const config = await readApprovedLocalConfig(root);
    const runtime = await assertApprovedRuntime(root, config.dataDirectory);
    const status = await inspectApprovedContainer(root, runtime, config.dataDirectory);
    let startAttempted = false;
    try {
      if (status === 'absent') {
        await runApprovedDocker(root, ['compose', 'create', '--no-build', '--pull', 'never', '--no-recreate', 'actual']);
      }
      if (status !== 'running') {
        await assertRuntimeContainer(root, runtime, config.dataDirectory, 'stopped');
        startAttempted = true;
        await runApprovedDocker(root, ['compose', 'start', '--wait', '--wait-timeout', '120', 'actual']);
      }
      await waitForActual(root, runtime, config.dataDirectory);
    } catch (error) {
      if (startAttempted && await inspectApprovedContainer(root, runtime, config.dataDirectory) === 'running') {
        await runApprovedDocker(root, ['compose', 'stop', 'actual']);
      }
      throw error;
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await startApprovedActual(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
    console.log('Actual Budget endurecido listo en http://127.0.0.1:5006');
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'No se pudo iniciar Actual Budget endurecido.') + '\n');
    process.exitCode = 1;
  }
}
