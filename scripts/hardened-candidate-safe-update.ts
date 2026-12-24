import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCandidateCliEnvironment } from './hardened-candidate-actual-runtime-preflight.js';
import { rejectActualUpdate } from './hardened-candidate-update-policy.js';

export function runSafeUpdate(args: readonly string[]): never {
  if (!['preflight', 'update', 'restore-backup'].includes(args[0] ?? '')) {
    throw new Error('Choose preflight, update or restore-backup. No runtime transition is currently supported.');
  }
  return rejectActualUpdate();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assertCandidateCliEnvironment(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
    runSafeUpdate(process.argv.slice(2));
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown update failure';
    process.stderr.write('Actual safe-update failed: ' + message + '\n');
    process.exitCode = 1;
  }
}
