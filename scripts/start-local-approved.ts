import { spawn, type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { assertApprovedRuntime, assertRuntimeContainer, readApprovedLocalConfig } from './actual-runtime-preflight.js';

async function requireFreePort(port: number): Promise<void> {
  const available = await new Promise<boolean>((done) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    const finish = (result: boolean) => { socket.destroy(); done(result); };
    socket.once('connect', () => finish(false));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
    socket.setTimeout(1_000, () => finish(false));
  });
  if (!available) throw new Error('El puerto local ' + port + ' no está disponible. Detén la aplicación anterior antes de arrancar.');
}

function awaitLocalReady(child: ChildProcess): Promise<void> {
  return new Promise((done, fail) => {
    const timer = setTimeout(() => finish(new Error('La aplicación local no inició a tiempo.')), 70_000);
    const onMessage = (message: unknown) => {
      if (message && typeof message === 'object' && 'status' in message && message.status === 'ready') finish();
    };
    const onExit = () => finish(new Error('La aplicación local terminó antes de estar lista.'));
    const onError = () => finish(new Error('No se pudo iniciar la aplicación local.'));
    function finish(error?: Error) {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
      if (error) fail(error); else done();
    }
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

export function observeLocalChildExit(child: ChildProcess): Promise<number> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode ?? 1);
  // Only process termination matters here: the stdio streams are inherited and
  // the readiness IPC channel is disconnected separately.
  return new Promise((done) => {
    const onExit = (code: number | null) => finish(code ?? 1);
    const onError = () => finish(1);
    function finish(code: number) {
      child.off('exit', onExit);
      child.off('error', onError);
      done(code);
    }
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function startLocalApproved(root: string): Promise<number> {
  await readApprovedLocalConfig(root);
  let child: ChildProcess | undefined;
  let closed: Promise<number> | undefined;
  let interrupted = false;
  const forward = () => { interrupted = true; child?.kill('SIGTERM'); };
  process.once('SIGINT', forward);
  process.once('SIGTERM', forward);
  try {
    await withActualRuntimeLock(root, async () => {
      const config = await readApprovedLocalConfig(root);
      const runtime = await assertApprovedRuntime(root, config.dataDirectory);
      await assertRuntimeContainer(root, runtime, config.dataDirectory, 'running');
      await requireFreePort(3000);
      await requireFreePort(4173);
      if (interrupted) throw new Error('Arranque cancelado.');
      child = spawn(process.execPath, [join(root, 'scripts/local-runtime.mjs')], {
        cwd: root, env: { ...config.values, ...process.env, PERSONAL_BUDGET_RUNTIME_MODE: 'approved' }, stdio: ['inherit', 'inherit', 'inherit', 'ipc'], windowsHide: true,
      });
      const processChild = child;
      closed = observeLocalChildExit(processChild);
      try {
        await awaitLocalReady(processChild);
      } catch (error) {
        processChild.kill('SIGTERM');
        await closed;
        throw error;
      } finally {
        if (processChild.connected) processChild.disconnect();
      }
    });
    return await (closed ?? Promise.resolve(1));
  } finally {
    process.off('SIGINT', forward);
    process.off('SIGTERM', forward);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await startLocalApproved(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'No se pudo iniciar la aplicación local.') + '\n');
    process.exitCode = 1;
  }
}
