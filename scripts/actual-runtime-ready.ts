import { setTimeout as wait } from 'node:timers/promises';
import { inspectApprovedContainerHealth } from './actual-runtime-preflight.js';
import type { ValidatedActualRuntime } from './actual-runtime-preflight.js';
import { assertHardenedDataDirectory } from './actual-runtime-provenance.js';

export async function waitForApprovedActual(root: string, runtime: ValidatedActualRuntime, dataDirectory: string): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await inspectApprovedContainerHealth(root, runtime, dataDirectory)) {
      const response = await fetch('http://127.0.0.1:5006/', { signal: AbortSignal.timeout(1_000), redirect: 'manual' }).catch(() => null);
      if (response) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status < 500) {
          await assertHardenedDataDirectory(dataDirectory, false);
          return;
        }
      }
    }
    await wait(500);
  }
  throw new Error('Actual Budget endurecido no respondió a tiempo.');
}
