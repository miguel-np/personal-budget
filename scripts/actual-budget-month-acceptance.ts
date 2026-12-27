import { execFileSync } from 'node:child_process';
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
    const output = execFileSync('/usr/bin/python3', [
      join(root, 'scripts', 'deny-network-budget-month-synthetic.py'), process.execPath,
      join(root, 'scripts', 'budget-month-offline-fixture.mjs'), disposable, mode, sdkUrl,
    ], {
      env: { HOME: disposable, TMPDIR: disposable, PATH: '/usr/bin:/bin', NODE_ENV: 'production', PB_OFFLINE_SYNTHETIC_ACCEPTANCE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024,
    });
    if (!output.split('\n').includes('OFFLINE_SECCOMP_SOCKET_DENIAL_OK') ||
        !output.split('\n').includes('PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: ' + mode)) {
      throw new Error('Offline synthetic budget evidence is incomplete.');
    }
    process.stdout.write('PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: ' + mode + '\n');
  } finally {
    await rm(disposable, { recursive: true, force: true });
  }
}

try {
  await verifyMode('envelope');
  await verifyMode('tracking');
} catch {
  process.stderr.write('Synthetic offline monthly budget acceptance failed. No financial payload was logged.\n');
  process.exitCode = 1;
}
