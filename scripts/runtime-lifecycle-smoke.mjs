import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'personal-budget-runtime-lifecycle-')));
await mkdir(join(dataDir, 'state'), { mode: 0o700 });
const cacheDir = join(dataDir, 'cache');
await mkdir(cacheDir, { mode: 0o700 });
const sentinelPath = join(cacheDir, 'persistence-sentinel.json');
await writeFile(sentinelPath, JSON.stringify({ marker: 'runtime-lifecycle', revision: 1 }), 'utf8');
await writeFile(join(cacheDir, 'currency-preferences.json'), JSON.stringify({ displayCurrency: 'GBP', accountCurrencyOverrides: {}, exchangeRates: [] }), 'utf8');
const initialDataSnapshot = await snapshotDirectory(dataDir);
let runtime;
let runtimeExit;
let runtimeSpawnError;
let runtimeReady = false;
let runtimeOutput = '';
let apiPortBlocker;

function startRuntime() {
  runtimeExit = undefined;
  runtimeSpawnError = undefined;
  runtimeReady = false;
  runtimeOutput = '';
  runtime = spawn(process.execPath, ['scripts/local-runtime.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PERSONAL_BUDGET_RUNTIME_MODE: 'isolated',
      PERSONAL_BUDGET_ISOLATED_ROOT: dataDir,
      APP_HOST: '127.0.0.1',
      APP_PORT: '3000',
      ACTUAL_BUDGET_ID: '',
      ACTUAL_SERVER_PASSWORD: '',
      ACTUAL_SERVER_URL: 'http://127.0.0.1:9',
      ACTUAL_DATA_DIR: cacheDir,
      APP_STATE_DIR: join(dataDir, 'state'),
      AI_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  runtime.stdout.on('data', (chunk) => {
    const output = chunk.toString();
    process.stdout.write(output);
    runtimeOutput = (runtimeOutput + output).slice(-10_000);
    if (runtimeOutput.includes('personal-budget listo en http://127.0.0.1:4173')) runtimeReady = true;
  });
  runtime.stderr.on('data', (chunk) => {
    const output = chunk.toString();
    process.stderr.write(output);
    runtimeOutput = (runtimeOutput + output).slice(-10_000);
  });
  runtime.once('error', (error) => { runtimeSpawnError = error; });
  runtime.once('exit', (code, signal) => { runtimeExit = { code, signal }; });
}

async function request(url, timeoutMs = 1_000) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return { ok: response.ok, status: response.status, response };
  } catch {
    return { ok: false, status: null, response: null };
  }
}

async function waitUntil(check, timeoutMs, message, requireRunningRuntime = true) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    if (runtimeSpawnError) throw new Error('No se pudo crear el proceso runtime: ' + runtimeSpawnError.message);
    if (requireRunningRuntime && runtimeExit) {
      throw new Error(`Runtime terminó antes de completar la comprobación (${runtimeExit.signal ?? runtimeExit.code}).`);
    }
    await delay(250);
  }
  throw new Error(message);
}

async function waitForRuntimeExit(timeoutMs) {
  if (runtimeExit) return;
  if (runtimeSpawnError) throw runtimeSpawnError;
  await new Promise((resolveExit, reject) => {
    const timer = setTimeout(() => {
      runtime.off('exit', onExit);
      runtime.off('error', onError);
      reject(new Error(`El proceso principal no terminó en ${timeoutMs / 1_000} segundos.`));
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      runtime.off('error', onError);
      resolveExit();
    };
    const onError = (error) => {
      clearTimeout(timer);
      runtime.off('exit', onExit);
      reject(error);
    };
    runtime.once('exit', onExit);
    runtime.once('error', onError);
  });
}

async function stopRuntime(signal = 'SIGTERM') {
  if (!runtime || runtimeExit || runtimeSpawnError) return;
  runtime.kill(signal);
  try {
    await waitForRuntimeExit(8_000);
  } catch (error) {
    if (!runtimeExit && !runtimeSpawnError) {
      runtime.kill('SIGKILL');
      try { await waitForRuntimeExit(2_000); } catch { /* Failure remains a test failure. */ }
      if (!runtimeExit && process.platform !== 'win32' && runtime.pid) {
        try { process.kill(-runtime.pid, 'SIGKILL'); } catch { /* The process group may already have exited. */ }
      }
    }
    throw error;
  }
}

async function assertRunningAndReady() {
  await waitUntil(async () => {
    const ui = await request('http://127.0.0.1:4173/');
    const health = await request('http://127.0.0.1:3000/health');
    return runtimeReady && ui.ok && health.ok;
  }, 40_000, 'La UI compilada y la API no quedaron disponibles dentro del tiempo límite.');

  const readiness = await request('http://127.0.0.1:4173/ready');
  if (!readiness.response) throw new Error('El endpoint de readiness no respondió.');
  const readinessBody = await readiness.response.json();
  if (readiness.status !== 200 || readinessBody.status !== 'budget_selection_required') {
    throw new Error(`Se esperaba HTTP 200 y status=budget_selection_required; se recibió HTTP ${readiness.status} y status=${String(readinessBody.status)}.`);
  }

  const budgets = await request('http://127.0.0.1:4173/api/v1/budgets', 15_000);
  if (!budgets.response) {
    throw new Error('La API no respondió al intentar enumerar presupuestos locales en el runtime desconectado.');
  }
  const budgetsBody = await budgets.response.json();
  const validEmptyInventory = budgets.status === 200 && Array.isArray(budgetsBody.data) && budgetsBody.data.length === 0;
  const validUnavailable = budgets.status === 503 && budgetsBody.error?.code === 'BUDGET_DISCOVERY_FAILED';
  if (!validEmptyInventory && !validUnavailable) {
    throw new Error('La enumeración desconectada debe devolver una lista local vacía o el error BUDGET_DISCOVERY_FAILED, nunca presupuestos no confirmados.');
  }
  const legacyPreferences = JSON.parse(await readFile(join(cacheDir, 'currency-preferences.json'), 'utf8'));
  if (legacyPreferences.displayCurrency !== 'GBP') {
    throw new Error('El runtime modificó el estado global legado aunque no había un presupuesto seleccionado.');
  }
}

async function assertStoppedAndReleased() {
  await waitForRuntimeExit(8_000);
  if (runtimeExit?.code !== 0 || runtimeExit?.signal !== null) {
    throw new Error(`El runtime no terminó mediante el manejador de apagado limpio: ${JSON.stringify(runtimeExit)}.`);
  }
  await waitUntil(async () => {
    const ui = await request('http://127.0.0.1:4173/');
    const api = await request('http://127.0.0.1:3000/health');
    return ui.response === null && api.response === null;
  }, 5_000, 'Tras detener el runtime, la UI o la API sigue respondiendo; posible proceso huérfano.', false);
  const snapshot = await snapshotDirectory(dataDir);
  if (snapshot !== initialDataSnapshot) {
    throw new Error('El directorio de datos sintéticos cambió durante el arranque/parada; posible alteración de datos persistentes.');
  }
}

async function snapshotDirectory(directory) {
  const entries = await readdir(directory);
  const snapshot = {};
  for (const name of entries.sort()) {
    const path = join(directory, name);
    const metadata = await stat(path);
    snapshot[name] = metadata.isDirectory()
      ? { type: 'directory', entries: JSON.parse(await snapshotDirectory(path)) }
      : { type: 'file', content: (await readFile(path)).toString('base64') };
  }
  return JSON.stringify(snapshot);
}

async function assertPartialStartupFailureCleansUp() {
  apiPortBlocker = createServer((_request, response) => {
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'test-port-blocker' }));
  });
  await new Promise((resolveListen, reject) => {
    apiPortBlocker.once('error', reject);
    apiPortBlocker.listen(3000, '127.0.0.1', resolveListen);
  });

  startRuntime();
  await waitUntil(
    async () => runtimeExit !== undefined,
    15_000,
    'El runtime no terminó cuando la API no pudo enlazar el puerto ocupado.',
    false,
  );
  if (!runtimeExit || runtimeExit.code === 0 || runtimeExit.signal !== null) {
    throw new Error(`El runtime debía fallar limpiamente con código distinto de cero si la API no puede arrancar; salida recibida: ${JSON.stringify(runtimeExit)}.`);
  }
  await waitUntil(
    async () => (await request('http://127.0.0.1:4173/')).response === null,
    5_000,
    'El frontend parcial quedó activo después de fallar el arranque de la API; posible proceso huérfano.',
    false,
  );
  const blocker = await request('http://127.0.0.1:3000/health');
  if (blocker.status !== 503) throw new Error('La prueba perdió el proceso externo que ocupaba el puerto de la API.');
  const snapshot = await snapshotDirectory(dataDir);
  if (snapshot !== initialDataSnapshot) {
    throw new Error('El directorio de datos sintéticos cambió durante un arranque fallido.');
  }
  await new Promise((resolveClose) => apiPortBlocker.close(resolveClose));
  apiPortBlocker = undefined;
  console.log('Partial-startup failure cleanup passed.');
}

try {
  for (let iteration = 1; iteration <= 2; iteration += 1) {
    startRuntime();
    await assertRunningAndReady();
    await stopRuntime(iteration === 1 ? 'SIGINT' : 'SIGTERM');
    await assertStoppedAndReleased();
    console.log(`Runtime lifecycle iteration ${iteration}/2 passed.`);
  }
  await assertPartialStartupFailureCleansUp();
  console.log('Runtime lifecycle OK: SIGINT/SIGTERM, restart, readiness, fail-closed Actual discovery, legacy-state preservation, port release and partial-startup cleanup verified.');
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
} finally {
  if (apiPortBlocker?.listening) {
    await new Promise((resolveClose) => apiPortBlocker.close(resolveClose));
  }
  if (runtime && !runtimeExit && !runtimeSpawnError) {
    try { await stopRuntime(); } catch { /* Preserve the failure and prevent the test from hanging. */ }
  }
  if (runtime && !runtimeExit && process.platform !== 'win32' && runtime.pid) {
    try { process.kill(-runtime.pid, 'SIGKILL'); } catch { /* The process group may already have exited. */ }
  }
  await rm(dataDir, { recursive: true, force: true });
}
