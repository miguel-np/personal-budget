import { createConnection } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { assertApprovedRuntime, assertRuntimeContainer, inspectApprovedContainer, readApprovedLocalConfig, runApprovedDocker } from './actual-runtime-preflight.js';

async function requireApiStopped(): Promise<void> {
  const stopped = await new Promise<boolean>((done) => {
    const socket = createConnection({ port: 3000, host: '127.0.0.1' });
    const finish = (result: boolean) => { socket.destroy(); done(result); };
    socket.once('connect', () => finish(false));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
    socket.setTimeout(1_000, () => finish(false));
  });
  if (!stopped) throw new Error('Detén Personal Budget con Ctrl+C antes de detener Actual Budget.');
}

export async function stopApprovedActual(root: string): Promise<void> {
  await readApprovedLocalConfig(root);
  await withActualRuntimeLock(root, async () => {
    const config = await readApprovedLocalConfig(root);
    const runtime = await assertApprovedRuntime(root, config.dataDirectory);
    const status = await inspectApprovedContainer(root, runtime, config.dataDirectory);
    await requireApiStopped();
    if (status === 'running') await runApprovedDocker(root, ['compose', 'stop', 'actual']);
    await assertRuntimeContainer(root, runtime, config.dataDirectory, 'stopped-or-absent');
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await stopApprovedActual(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
    console.log('Actual Budget endurecido está detenido. Los datos se conservan.');
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'No se pudo detener Actual Budget endurecido.') + '\n');
    process.exitCode = 1;
  }
}
