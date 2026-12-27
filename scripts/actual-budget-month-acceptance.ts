import { OfflineBudgetMonthChildError, runOfflineBudgetMonthChild } from './budget-month-acceptance-child.js';
import { lstat, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
if (process.env.PERSONAL_BUDGET_RUN_SYNTHETIC_ACTUAL_BUDGET_MONTH !== '1') {
  throw new Error('Budget-month acceptance requires explicit synthetic CI opt-in.');
}
const { directory, sdkUrl } = await assertHardenedAcceptanceFixture(root);

async function verifyMode(mode: 'envelope' | 'tracking'): Promise<void> {
  const disposable = await mkdtemp(join(directory, 'budget-month-'));
  const info = await lstat(disposable);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() ||
      (info.mode & 0o077) !== 0 || await realpath(disposable) !== disposable || (await readdir(disposable)).length !== 0) {
    throw new Error('Offline synthetic budget directory is not safely isolated.');
  }
  try {
    await runOfflineBudgetMonthChild(root, disposable, mode, sdkUrl);
    process.stdout.write('OFFLINE_SECCOMP_SOCKET_DENIAL_OK: ' + mode + '\n');
    process.stdout.write('PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: ' + mode + '\n');
    process.stdout.write('PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: ' + mode + '\n');
  } finally {
    await rm(disposable, { recursive: true, force: true });
  }
}

try {
  await verifyMode('envelope');
  await verifyMode('tracking');
} catch (error) {
  const stage = error instanceof OfflineBudgetMonthChildError ? error.stage : 'fixture-setup';
  process.stderr.write('Synthetic offline monthly budget acceptance failed at ' + stage + '. No financial payload was logged.\n');
  process.exitCode = 1;
}
