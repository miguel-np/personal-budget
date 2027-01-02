import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { assertSingleBudgetDirectory, type ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { opaqueBudgetKey } from './budget-identity.js';
import { assertAttachedBudgetStatePartition, ensureFreshBudgetStatePartition } from './budget-state-migration.js';
import { completeExistingBudgetIntent, completeFirstBudgetIntent, recoverableIntent } from './first-budget-intent.js';

type Pending = Awaited<ReturnType<typeof recoverableIntent>>;
type Create = (id?: string, directory?: string) => ActualBudgetAdapter;

async function verifyExistingPartition(state: string, key: string): Promise<boolean> {
  const partitions = await readdir(join(state, 'budgets')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  if (partitions.length) {
    if (partitions.length !== 1 || partitions[0] !== key) throw new Error();
    await assertAttachedBudgetStatePartition(state, key);
    const files = await readdir(join(state, 'budgets', key));
    if (files.length !== 1 || files[0] !== '.personal-budget-context.json') throw new Error();
  }
  return partitions.length > 0;
}

export async function recoverInitialBudget(pending: Pending, state: string, legacy: string, cache: string, create: Create) {
  const { identity, marker } = pending;
  const key = opaqueBudgetKey(identity.cloudFileId);
  const local = (await readdir(cache))[0];
  if (!local) throw new Error();
  await assertSingleBudgetDirectory(cache, local);
  const hasPartition = await verifyExistingPartition(state, key);
  // The verifier runs independently. No runImport, deletion of old caches or automatic retry.
  const path = await mkdtemp(join(cache, '.recovery-'));
  const verifier = create(marker.version === 1 ? identity.syncId : undefined, path);
  let currency: string | null;
  let signature: string | undefined;
  try {
    if (marker.version === 1) {
      currency = marker.currency;
      signature = await verifier.inspectFirstDownload({ ...identity, currency });
      if (createHash('sha256').update(signature).digest('hex') !== marker.verifiedRemote?.categoryDigest) throw new Error();
    } else {
      currency = (await verifier.downloadExistingBudget(identity)).currency;
    }
  } finally { await verifier.closeWithoutBudgetSync(); }
  await rm(path, { recursive: true, force: true });
  await assertSingleBudgetDirectory(cache, local);
  const reader = create(identity.syncId);
  try {
    if (marker.version === 1) {
      if (await reader.inspectFirstDownload({ ...identity, currency: marker.currency }, local) !== signature) throw new Error();
    } else {
      const result = await reader.verifyExistingBudgetReadback({ ...identity, localId: local, currency });
      if (result.localId !== local || result.currency !== currency || result.syncId !== identity.syncId ||
          result.cloudFileId !== identity.cloudFileId || result.name !== identity.name) throw new Error();
    }
  } finally { await reader.closeWithoutBudgetSync(); }
  const current = await recoverableIntent(state, legacy);
  if (JSON.stringify(current) !== JSON.stringify(pending)) throw new Error();
  if (!hasPartition) await ensureFreshBudgetStatePartition(state, legacy, key);
  if (marker.version === 1) await completeFirstBudgetIntent(state, marker, key);
  else await completeExistingBudgetIntent(state, marker, local, currency);
}
