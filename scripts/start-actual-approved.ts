import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { assertApprovedRuntime, assertRuntimeContainer, inspectApprovedContainer, readApprovedLocalConfig, runApprovedDocker } from './actual-runtime-preflight.js';
import { assertFreshInitializationComplete } from './actual-fresh-initialization.js';
import { waitForApprovedActual } from './actual-runtime-ready.js';

export async function startApprovedActual(root: string): Promise<void> {
  await readApprovedLocalConfig(root);
  await withActualRuntimeLock(root, async () => {
    const config = await readApprovedLocalConfig(root);
    await assertFreshInitializationComplete(root, config);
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
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  const first = args.length === 1 && args[0] === '--initialize-fresh';
  try {
    if (args.length !== 0 && !first) throw new Error('Opción de arranque no válida.');
    if (first) {
      const { startFreshActual } = await import('./start-actual-fresh.js');
      await startFreshActual(root);
      console.log('Primera inicialización verificada. Abre Personal Budget con npm run start:local.');
    } else {
      await startApprovedActual(root);
      console.log('Actual Budget endurecido listo en http://127.0.0.1:5006');
    }
  } catch (error) {
    process.stderr.write((first ? 'No se pudo verificar la primera inicialización. Conserva .env y .local. No repitas un intento ya iniciado ni restablezcas el servidor.' : error instanceof Error ? error.message : 'No se pudo iniciar Actual Budget endurecido.') + '\n');
    process.exitCode = 1;
  }
}
