import { spawn, type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFreshInitializationComplete } from './actual-fresh-initialization.js';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { assertApprovedRuntime, assertRuntimeContainer, readApprovedLocalConfig } from './actual-runtime-preflight.js';

async function requireFreeApiPort(): Promise<void> {
  const available = await new Promise<boolean>((done) => {
    const socket = createConnection({ port: 3000, host: '127.0.0.1' });
    const finish = (result: boolean) => { socket.destroy(); done(result); };
    socket.once('connect', () => finish(false));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
    socket.setTimeout(1_000, () => finish(false));
  });
  if (!available) throw new Error('El puerto 3000 está ocupado. Detén la API anterior.');
}

export async function runApprovedDevApi(root: string, built: boolean): Promise<number> {
  await readApprovedLocalConfig(root);
  let child: ChildProcess | undefined;
  let interrupted = false;
  const forward = () => { interrupted = true; child?.kill('SIGTERM'); };
  process.once('SIGINT', forward);
  process.once('SIGTERM', forward);
  try {
    // Keep the lock across watch reloads, including moments when the API port is free.
    return await withActualRuntimeLock(root, async () => {
      const config = await readApprovedLocalConfig(root);
      await assertFreshInitializationComplete(root, config);
      const runtime = await assertApprovedRuntime(root, config.dataDirectory);
      await assertRuntimeContainer(root, runtime, config.dataDirectory, 'running');
      await requireFreeApiPort();
      if (interrupted) return 130;
      const args = built
        ? [join(root, 'services/api/dist/main.js')]
        : [join(root, 'node_modules/tsx/dist/cli.mjs'), 'watch', join(root, 'services/api/src/main.ts')];
      const processChild = spawn(process.execPath, args, {
        cwd: root, env: { ...config.values, ...process.env, PERSONAL_BUDGET_RUNTIME_MODE: 'approved' },
        stdio: 'inherit', windowsHide: true,
      });
      child = processChild;
      return new Promise<number>((done) => {
        processChild.once('close', (code) => done(code ?? (interrupted ? 0 : 1)));
        processChild.once('error', () => done(1));
      });
    });
  } finally {
    process.off('SIGINT', forward);
    process.off('SIGTERM', forward);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--built')) throw new Error('Opción de arranque de API no reconocida.');
    process.exitCode = await runApprovedDevApi(resolve(dirname(fileURLToPath(import.meta.url)), '..'), args.length === 1);
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'No se pudo iniciar la API local.') + '\n');
    process.exitCode = 1;
  }
}
