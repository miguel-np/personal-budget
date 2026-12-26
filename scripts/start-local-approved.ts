import { spawn, type ChildProcess } from 'node:child_process';
import { requireFreePort } from './local-port-guard.js';
import { assertFreshInitializationComplete } from './actual-fresh-initialization.js';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withActualRuntimeLockLease, inspectRuntimeOwnerPresence } from './actual-runtime-lock.mjs';
import { assertOwnerKernelPrerequisite } from './maintenance-owner-kernel-lease.mjs';
import { launchApprovedOwnedRuntime } from './maintenance-approved-parent.mjs';
import { inspectRetiredMaintenanceClear } from './maintenance-journal-history.js';
import { assertBackupWorkspaceClear } from './actual-backup-work.js';
import { assertApprovedRuntime, assertRuntimeContainer, readApprovedLocalConfig } from './actual-runtime-preflight.js';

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

async function startStandaloneApproved(root: string): Promise<number> {
  await readApprovedLocalConfig(root);
  let child: ChildProcess | undefined;
  let closed: Promise<number> | undefined;
  let interrupted = false;
  const forward = () => { interrupted = true; child?.kill('SIGTERM'); };
  process.once('SIGINT', forward);
  process.once('SIGTERM', forward);
  try {
    await withActualRuntimeLockLease(root, async lease => {
      const config = await readApprovedLocalConfig(root);
      await assertFreshInitializationComplete(root, config);
      const runtime = await assertApprovedRuntime(root, config.dataDirectory);
      await assertRuntimeContainer(root, runtime, config.dataDirectory, 'running');
      // Missing optional kernel prerequisite may select standalone before any
      // owner is created. Never use that fallback across unknown prior state.
      if(await inspectRuntimeOwnerPresence(root)!=='absent'||(await inspectRetiredMaintenanceClear(root,lease)).kind!=='clear'){
        throw Error('Hay una operación local pendiente de comprobar. Conserva los archivos existentes.');
      }
      await assertBackupWorkspaceClear(root,lease,config.backupDirectory);
      await requireFreePort(3000);
      await requireFreePort(4173);
      if (interrupted) throw new Error('Arranque cancelado.');
      process.stderr.write('Las copias desde la aplicación no están disponibles en este entorno. Se inicia el modo local habitual.\n');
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

interface OwnedLauncherSession {
  readonly childExit:Promise<void>;
  shutdown():Promise<void>;
}

/** Exact foreground parent owns all signals. Repeated Ctrl+C must not bypass
 * the one-use graceful shutdown or interrupt a confirmed copy in flight. */
export async function runOwnedLauncherSession(launch:()=>Promise<OwnedLauncherSession>,ready:()=>void):Promise<number> {
  let resolveInterruption!:()=>void;
  const interruption=new Promise<void>(resolve=>{resolveInterruption=resolve;});
  let interrupted=false;
  const onSignal=()=>{interrupted=true;resolveInterruption();};
  process.on('SIGINT',onSignal);process.on('SIGTERM',onSignal);
  try{
    const runtime=await launch();
    try{
      if(!interrupted)ready();
      return await Promise.race([
        interruption.then(()=>0),
        runtime.childExit.then(()=>1),
      ]);
    }finally{await runtime.shutdown();}
  }finally{
    process.off('SIGINT',onSignal);process.off('SIGTERM',onSignal);
  }
}

/** Only an unavailable prerequisite before startup may select the existing
 * standalone routine. An owned launch failure is never a fallback signal. */
export async function selectApprovedLauncher(prerequisite:()=>Promise<void>,owned:()=>Promise<number>,standalone:()=>Promise<number>):Promise<number>{
  try{await prerequisite();}
  catch{return standalone();}
  return owned();
}

async function startLocalApproved(root:string):Promise<number>{
  return selectApprovedLauncher(assertOwnerKernelPrerequisite,
    ()=>runOwnedLauncherSession(launchApprovedOwnedRuntime,()=>process.stdout.write('personal-budget listo en http://127.0.0.1:4173\n')),
    ()=>startStandaloneApproved(root));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await startLocalApproved(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'No se pudo iniciar la aplicación local.') + '\n');
    process.exitCode = 1;
  }
}
