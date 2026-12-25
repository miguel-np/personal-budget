import { spawnSync } from 'node:child_process';
import { loadConfig } from '../services/api/src/config.js';
import { nodeRuntimeFailure } from '../services/api/src/node-runtime.js';
import { diagnoseFrontend, supportsNpmVersion } from './runtime-checks.js';
import { assertApprovedRuntime, inspectApprovedContainer, readApprovedLocalConfig } from './actual-runtime-preflight.js';
type Severity = 'OK' | 'AVISO' | 'ERROR';
interface Check { name: string; severity: Severity; detail: string; }
const root = process.cwd();
const checks: Check[] = [];
const add = (name: string, severity: Severity, detail: string) => checks.push({ name, severity, detail });
const nodeProblem = nodeRuntimeFailure(process.versions.node);
add('Node.js', nodeProblem ? 'ERROR' : 'OK', nodeProblem ?? 'versión compatible con .nvmrc');
const npmResult = spawnSync('npm', ['--version'], { encoding: 'utf8', timeout: 5_000, windowsHide: true });
const npmVersion = npmResult.status === 0 ? npmResult.stdout.trim() : '';
add('npm', npmVersion && supportsNpmVersion(npmVersion) ? 'OK' : 'ERROR', npmVersion && supportsNpmVersion(npmVersion) ? 'versión compatible' : 'se requiere npm 12.2.3 o superior de la serie 12.x');
async function diagnoseApprovedConfig() {
  try {
    const local = await readApprovedLocalConfig(root);
    add('.env', 'OK', 'configuración privada aprobada; no se muestran valores');
    const config = loadConfig({ ...local.values, ...process.env });
    add('Configuración', 'OK', 'las variables reconocidas pasan la validación');
    if (!local.values.ACTUAL_BUDGET_ID?.trim()) add('Presupuesto', 'AVISO', 'elige el presupuesto en la aplicación; no se muestran identificadores');
    return { local, config };
  } catch {
    add('Configuración', 'ERROR', 'no se pudo verificar la configuración aprobada. Conserva .env y .local; ejecuta la guía de instalación.');
    return undefined;
  }
}
async function diagnoseApprovedActual(dataDirectory: string): Promise<boolean> {
  try {
    const runtime = await assertApprovedRuntime(root, dataDirectory);
    const status = await inspectApprovedContainer(root, runtime, dataDirectory);
    add('Actual endurecido', status === 'running' ? 'OK' : 'AVISO', status === 'running'
      ? 'contenedor aprobado en ejecución' : 'imagen aprobada disponible; ejecuta npm run actual:start');
    return status === 'running';
  } catch {
    add('Actual endurecido', 'ERROR', 'no se pudo verificar la imagen, el contenedor o el motor local; no inicies una imagen alternativa.');
    return false;
  }
}
async function probe(url: string, timeoutMs = 1_500): Promise<number | null> {
  try { return (await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })).status; } catch { return null; }
}
const main = async () => {
  const approved = await diagnoseApprovedConfig();
  if (approved) {
    const { local, config } = approved;
    const actualRunning = await diagnoseApprovedActual(local.dataDirectory);
    if (config.port !== 3000) add('APP_PORT', 'ERROR', 'el modo diario requiere el puerto 3000 para coincidir con el proxy local del frontend');
    const actualStatus = actualRunning ? await probe('http://127.0.0.1:5006') : null;
    add('Servidor Actual', actualStatus !== null && actualStatus < 500 ? 'OK' : 'AVISO', actualStatus !== null && actualStatus < 500 ? 'responde en su dirección local' : 'no responde; revisa el estado de Actual endurecido y el puerto local');
    const apiStatus = await probe('http://127.0.0.1:' + config.port + '/health');
    add('API local', apiStatus === 200 ? 'OK' : 'AVISO', apiStatus === 200 ? 'health responde' : 'API apagada; npm run start:local la inicia junto con el frontend');
    const webResponse = await fetch('http://127.0.0.1:4173/', { redirect: 'error', signal: AbortSignal.timeout(1_500) }).catch(() => null);
    const web = diagnoseFrontend(webResponse, Boolean(config.localAccessToken));
    await webResponse?.body?.cancel().catch(() => undefined);
    add('Frontend compilado', web.severity, web.detail);
    if (config.aiEnabled) {
      const ai = await probe(new URL('/api/tags', config.ollamaBaseURL).toString(), 2_000);
      add('Ollama', ai !== null && ai < 500 ? 'OK' : 'AVISO', ai !== null && ai < 500 ? 'endpoint local responde' : 'asistente opcional no disponible; las finanzas básicas no dependen de él');
    } else add('Ollama', 'OK', 'asistente desactivado; no afecta a las operaciones financieras básicas');
  }
  for (const check of checks) console.log('[' + check.severity + '] ' + check.name + ': ' + check.detail);
  const errors = checks.filter((check) => check.severity === 'ERROR');
  console.log('\nDiagnóstico: ' + errors.length + ' error(es), ' + checks.filter((check) => check.severity === 'AVISO').length + ' aviso(s).');
  if (errors.length) process.exitCode = 1;
};
void main();
