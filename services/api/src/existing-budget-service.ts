import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ActualBudgetAdapter, ExistingBudgetDownload, ExistingBudgetIdentity } from '@personal-budget/actual-adapter';
import { BudgetRepositoryError } from '@personal-budget/finance-core';
import { assertFirstBudgetDirectoriesEmpty, beginExistingBudgetIntent, completeExistingBudgetIntent } from './first-budget-intent.js';
import { ensureFreshBudgetStatePartition } from './budget-state-migration.js';
import { opaqueBudgetKey } from './budget-identity.js';

type Dependencies = {
  readonly cacheDirectory: string;
  readonly stateDirectory: string;
  readonly legacyStateDirectory: string;
  readonly createAdapter: (id?: string, directory?: string) => ActualBudgetAdapter;
};

async function downloadAndClose(identity: ExistingBudgetIdentity, adapter: ActualBudgetAdapter): Promise<ExistingBudgetDownload> {
  try {
    const result = await adapter.downloadExistingBudget(identity);
    if (result.cloudFileId !== identity.cloudFileId || result.syncId !== identity.syncId ||
        result.name !== identity.name) throw new Error('Wrong downloaded budget.');
    return result;
  } finally { await adapter.closeWithoutBudgetSync(); }
}

/** First connection only, never replace or adopt a previous local ledger.
 * Use the SDK twice in independent caches instead of copying internal files. */
export async function connectVerifiedExistingBudget(probe: ActualBudgetAdapter, identity: ExistingBudgetIdentity, deps: Dependencies): Promise<{
  readonly adapter: ActualBudgetAdapter; readonly key: string;
}> {
  let selected: ActualBudgetAdapter | undefined;
  try {
    // The reviewed server-native file identity, not any request selector,
    // determines the durable initialization and eventual storage partition.
    const reviewedKey = opaqueBudgetKey(identity.cloudFileId);
    const pending = await beginExistingBudgetIntent(deps.stateDirectory, identity, reviewedKey);
    await probe.closeWithoutBudgetSync();
    const stage = await mkdtemp(join(deps.cacheDirectory, '.existing-budget-verify-'));
    const staged = await downloadAndClose(identity, deps.createAdapter(undefined, stage));
    // Remove only this freshly allocated disposable SDK cache, after verified
    // unload. On any failure preserve it and the durable pending intent.
    await rm(stage, { recursive: true, force: true });
    await assertFirstBudgetDirectoriesEmpty(deps.stateDirectory, deps.cacheDirectory, deps.legacyStateDirectory, true);
    const canonical = await downloadAndClose(identity, deps.createAdapter());
    if (canonical.currency !== staged.currency) throw new Error('Native budget currency changed.');
    selected = deps.createAdapter(identity.syncId);
    const final = await selected.verifyExistingBudgetReadback(canonical);
    if (final.localId !== canonical.localId || final.currency !== canonical.currency || final.cloudFileId !== identity.cloudFileId ||
        final.syncId !== identity.syncId || final.name !== identity.name) throw new Error('Different local ledger was selected.');
    const verifiedKey = opaqueBudgetKey(final.cloudFileId);
    if (verifiedKey !== reviewedKey) throw new Error('Different verified budget identity.');
    await ensureFreshBudgetStatePartition(deps.stateDirectory, deps.legacyStateDirectory, verifiedKey);
    await completeExistingBudgetIntent(deps.stateDirectory, pending, canonical.localId, canonical.currency);
    return { adapter: selected, key: verifiedKey };
  } catch {
    // A close failure must not initialize another SDK in this process.
    await selected?.closeWithoutBudgetSync().catch(() => undefined);
    await probe.closeWithoutBudgetSync().catch(() => undefined);
    throw new BudgetRepositoryError('BUDGET_CREATION_UNCERTAIN', 'The existing budget connection could not be verified completely.');
  }
}
