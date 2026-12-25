import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { assertApprovedRuntime, assertRuntimeContainer, inspectApprovedContainer, readApprovedLocalConfig, runApprovedDocker } from './actual-runtime-preflight.js';
import { waitForApprovedActual } from './actual-runtime-ready.js';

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
        await runApprovedDocker(root, ['compose', 'start', 'actual']);
      }
      await waitForApprovedActual(root, runtime, config.dataDirectory);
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
