import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BudgetRepositoryError } from '@personal-budget/finance-core';
import type { ActualBudgetAdapter, FirstBudgetInput, FirstBudgetIdentity } from '@personal-budget/actual-adapter';
import { assertNewAppStateEmpty, beginFirstBudgetIntent, completeFirstBudgetIntent, recordFirstBudgetIdentity } from './first-budget-intent.js';
import { ensureFreshBudgetStatePartition } from './budget-state-migration.js';

type Dependencies = {
  readonly cacheDirectory: string;
  readonly stateDirectory: string;
  readonly legacyStateDirectory: string;
  readonly createAdapter: (budgetId?: string, cacheDirectory?: string) => ActualBudgetAdapter;
  readonly budgetKey: (fileId: string) => string;
};

async function verifyFreshDownload(identity: FirstBudgetIdentity, dependencies: Dependencies): Promise<void> {
  // Retain our private verification directory after an uncertain failure. Only
  // remove the exact disposable cache created here after successful verification.
  const path = await mkdtemp(join(dependencies.cacheDirectory, '.first-budget-verify-'));
  const verifier = dependencies.createAdapter(identity.syncId, path);
  try { await verifier.verifyFirstBudgetDownload(identity); }
  finally { await verifier.closeWithoutBudgetSync(); }
  await rm(path, { recursive: true, force: true });
}

export async function createVerifiedFirstBudget(probe: ActualBudgetAdapter, input: FirstBudgetInput, dependencies: Dependencies): Promise<{
  readonly adapter: ActualBudgetAdapter; readonly identity: FirstBudgetIdentity; readonly key: string;
}> {
  // If writing the intent itself fails, close the unselected session too.
  let marker = await beginFirstBudgetIntent(dependencies.stateDirectory, input).catch(async (error: unknown) => {
    await probe.closeWithoutBudgetSync().catch(() => undefined);
    throw error;
  });
  let candidate: ActualBudgetAdapter | undefined;
  try {
    let identity: FirstBudgetIdentity;
    try {
      identity = await probe.createFirstBudget(input);
      marker = await recordFirstBudgetIdentity(dependencies.stateDirectory, marker, identity);
    }
    finally { await probe.closeWithoutBudgetSync(); }
    await verifyFreshDownload(identity, dependencies);
    await assertNewAppStateEmpty(dependencies.stateDirectory, true);
    const key = dependencies.budgetKey(identity.cloudFileId);
    await ensureFreshBudgetStatePartition(dependencies.stateDirectory, dependencies.legacyStateDirectory, key);
    candidate = dependencies.createAdapter(identity.syncId);
    await candidate.verifyFirstBudgetDownload(identity);
    await completeFirstBudgetIntent(dependencies.stateDirectory, marker, key);
    return { adapter: candidate, identity, key };
  } catch {
    await candidate?.closeWithoutBudgetSync().catch(() => undefined);
    // Do not retry, roll back, or delete any potentially created budget. The
    // durable marker blocks selection/creation until separate exact recovery.
    throw new BudgetRepositoryError('BUDGET_CREATION_UNCERTAIN', 'Actual Budget creation could not be verified completely.');
  }
}
