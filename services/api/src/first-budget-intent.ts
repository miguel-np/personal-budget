import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, readdir, realpath, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { BudgetRepositoryError, normalizeCurrencyCode } from '@personal-budget/finance-core';
import type { FirstBudgetIdentity, FirstBudgetInput, ExistingBudgetIdentity } from '@personal-budget/actual-adapter';

const filename = '.first-budget-creation.json';
const MarkerSchema = z.object({
  version: z.literal(1), id: z.uuid(), name: z.string().min(1).max(100), currency: z.string().regex(/^[A-Z]{3}$/u),
  status: z.enum(['pending', 'completed']), budgetKey: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  verifiedRemote: z.object({ cloudFileId: z.uuid(), syncId: z.uuid(), categoryDigest: z.string().regex(/^[a-f0-9]{64}$/u) }).strict().optional(),
}).strict().refine(value => value.status === 'completed' ? !!value.budgetKey && !!value.verifiedRemote : value.budgetKey === undefined);
type Marker = z.infer<typeof MarkerSchema>;
const ExistingBudgetMarkerSchema = z.object({
  version: z.literal(2), kind: z.literal('existing-budget'), id: z.uuid(),
  status: z.enum(['pending', 'completed']), budgetKey: z.string().regex(/^[a-f0-9]{64}$/u),
  identity: z.object({ cloudFileId: z.uuid(), syncId: z.uuid(), name: z.string().min(1).max(100) }).strict(),
  localId: z.uuid().optional(),
  currency: z.string().refine(value => normalizeCurrencyCode(value) === value).nullable().optional(),
}).strict().refine(value => value.status === 'completed'
  ? value.localId !== undefined && value.currency !== undefined : value.localId === undefined && value.currency === undefined)
  .refine(value => value.budgetKey === createHash('sha256').update('personal-budget:actual:').update(value.identity.cloudFileId, 'utf8').digest('hex'));
const InitialBudgetMarkerSchema = z.union([MarkerSchema, ExistingBudgetMarkerSchema]);
type ExistingBudgetMarker = z.infer<typeof ExistingBudgetMarkerSchema>;
type InitialBudgetMarker = z.infer<typeof InitialBudgetMarkerSchema>;

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function safeDirectoryEntries(path: string, allowAbsent: boolean): Promise<string[]> {
  const info = await lstat(path).catch(error => {
    if (allowAbsent && missing(error)) return null;
    throw error;
  });
  if (!info) return [];
  const uid = process.getuid?.();
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== resolve(path) ||
      (uid !== undefined && (info.uid !== uid || (info.mode & 0o022) !== 0))) throw new Error();
  return readdir(path);
}

async function loadMarker(stateDirectory: string): Promise<InitialBudgetMarker | null> {
  const path = join(stateDirectory, filename);
  const info = await lstat(path).catch(error => { if (missing(error)) return null; throw error; });
  if (!info) return null;
  const uid = process.getuid?.();
  if (!info.isFile() || info.isSymbolicLink() || info.size > 2048 ||
      (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))) throw new Error();
  return InitialBudgetMarkerSchema.parse(JSON.parse(await readFile(path, 'utf8')));
}

/** Corrupt or incomplete markers fail closed, including across restart. */
export async function firstBudgetIntentState(stateDirectory: string): Promise<'none' | 'pending' | 'completed'> {
  try { return (await loadMarker(stateDirectory))?.status ?? 'none'; }
  catch { return 'pending'; }
}

export async function assertNewAppStateEmpty(stateDirectory: string, allowIntent: boolean): Promise<void> {
  const entries = await safeDirectoryEntries(stateDirectory, false);
  const allowed = ['budgets', '.unselected', ...(allowIntent ? [filename] : [])];
  if (entries.some(name => !allowed.includes(name)) ||
      (await safeDirectoryEntries(join(stateDirectory, 'budgets'), true)).length ||
      (await safeDirectoryEntries(join(stateDirectory, '.unselected'), true)).length) throw new Error();
}

export async function assertFirstBudgetDirectoriesEmpty(stateDirectory: string, cacheDirectory: string, legacyDirectory: string, allowIntent = false): Promise<void> {
  try {
    await assertNewAppStateEmpty(stateDirectory, allowIntent);
    // SDK discovery ignores directories with malformed/missing metadata. Never
    // treat a nonempty cache as clean solely because getBudgets() returns [].
    if ((await safeDirectoryEntries(cacheDirectory, false)).length ||
        (await safeDirectoryEntries(legacyDirectory, true)).length) throw new Error();
  } catch {
    throw new BudgetRepositoryError('BUDGET_CREATION_UNAVAILABLE', 'Existing application or local budget state must be preserved.');
  }
}

async function writeDurableExclusive(path: string, marker: InitialBudgetMarker): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(marker) + '\n', 'utf8'); await file.sync(); }
  finally { await file.close(); }
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const directory = await open(path, 'r');
  try { await directory.sync(); }
  finally { await directory.close(); }
}

export async function beginFirstBudgetIntent(stateDirectory: string, input: FirstBudgetInput): Promise<Marker> {
  const marker: Marker = { version: 1, id: randomUUID(), ...input, status: 'pending' };
  try { await writeDurableExclusive(join(stateDirectory, filename), marker); await syncDirectory(stateDirectory); }
  catch {
    // An empty/partial file from a failed fsync is intentionally retained.
    throw new BudgetRepositoryError('BUDGET_CREATION_PENDING', 'First budget creation is already pending or cannot be recorded safely.');
  }
  return marker;
}

async function matchingPendingMarker(stateDirectory: string, pending: Marker): Promise<Marker> {
  const recorded = await loadMarker(stateDirectory);
  if (!recorded || recorded.version !== 1 || recorded.status !== 'pending' || recorded.id !== pending.id ||
      recorded.name !== pending.name || recorded.currency !== pending.currency) throw new Error();
  return recorded;
}

async function replaceMarker(stateDirectory: string, marker: InitialBudgetMarker): Promise<void> {
  const staged = join(stateDirectory, filename + '.' + randomUUID() + '.tmp');
  await writeDurableExclusive(staged, InitialBudgetMarkerSchema.parse(marker));
  await rename(staged, join(stateDirectory, filename));
  await syncDirectory(stateDirectory);
}

/** Persist exact positive remote identity before attempting independent readback.
 * A later recovery may verify it, but a status-only GET never resolves it.
 */
export async function recordFirstBudgetIdentity(stateDirectory: string, pending: Marker, identity: FirstBudgetIdentity): Promise<Marker> {
  const recorded = await matchingPendingMarker(stateDirectory, pending);
  if (recorded.verifiedRemote || identity.name !== recorded.name || identity.currency !== recorded.currency) throw new Error();
  const next = MarkerSchema.parse({
    ...recorded, verifiedRemote: {
      cloudFileId: identity.cloudFileId, syncId: identity.syncId,
      categoryDigest: createHash('sha256').update(identity.categorySignature).digest('hex'),
    },
  });
  await replaceMarker(stateDirectory, next);
  return next;
}

export async function completeFirstBudgetIntent(stateDirectory: string, pending: Marker, budgetKey: string): Promise<void> {
  const recorded = await matchingPendingMarker(stateDirectory, pending);
  if (!pending.verifiedRemote || JSON.stringify(recorded.verifiedRemote) !== JSON.stringify(pending.verifiedRemote)) throw new Error();
  await replaceMarker(stateDirectory, { ...recorded, status: 'completed', budgetKey });
}

/** Distinct attachment marker uses the same durable initialization exclusion
 * as first creation. A crash before completion must not expose the new cache. */
export async function beginExistingBudgetIntent(stateDirectory: string, identity: ExistingBudgetIdentity, budgetKey: string): Promise<ExistingBudgetMarker> {
  const marker = ExistingBudgetMarkerSchema.parse({
    version: 2, kind: 'existing-budget', id: randomUUID(), status: 'pending', identity, budgetKey,
  });
  await writeDurableExclusive(join(stateDirectory, filename), marker);
  await syncDirectory(stateDirectory);
  return marker;
}
export async function completeExistingBudgetIntent(stateDirectory: string, pending: ExistingBudgetMarker, localId: string, currency: string | null): Promise<void> {
  const recorded = await loadMarker(stateDirectory);
  if (!recorded || recorded.version !== 2 || recorded.status !== 'pending' ||
      JSON.stringify(recorded) !== JSON.stringify(pending)) throw new Error('Attachment intent changed.');
  await replaceMarker(stateDirectory, { ...recorded, status: 'completed', localId, currency });
}
export type AttachedBudgetIdentity = ExistingBudgetIdentity & { readonly localId: string; readonly currency: string | null };
export async function completedExistingBudgetIdentity(stateDirectory: string): Promise<AttachedBudgetIdentity | null> {
  const marker = await loadMarker(stateDirectory);
  if (marker?.version !== 2 || marker.status !== 'completed') return null;
  if (!marker.localId || marker.currency === undefined) throw new Error('Verified local attachment identity is missing.');
  return { ...marker.identity, localId: marker.localId, currency: marker.currency };
}

/** Pending/corrupt operation journals are not portable backup state. Preserve
 * them in place and refuse both backup and restoration until verified recovery.
 */
export async function assertFirstBudgetSettledForBackup(stateDirectory: string): Promise<void> {
  if (await firstBudgetIntentState(stateDirectory) === 'pending') {
    throw new Error('First budget creation is pending verification; preserve its state before backup or restore.');
  }
}

/** Full restoration replaces the SDK cache with a fresh native identity. A
 * completed attachment marker binds the old local UUID and cannot be carried
 * into that cache until a restore-only verified rebinding protocol exists. */
export async function assertRestoreInitialBudgetIntentCompatible(stateDirectory: string): Promise<void> {
  try {
    const marker = await loadMarker(stateDirectory);
    if (marker?.status === 'pending' || marker?.version === 2) throw new Error();
  } catch {
    throw new Error('Unsupported initial budget intent for full restore. Preserve the existing attachment, data and copies.');
  }
}

/** Only a durable positive identity can authorise readback after a restart. */
export async function recoverableIntent(state: string, legacy: string) {
  const marker = await loadMarker(state);
  if (!marker || marker.status !== 'pending' || (marker.version === 1 && !marker.verifiedRemote)) throw new Error();
  if ((await safeDirectoryEntries(legacy, true)).length ||
      (await safeDirectoryEntries(state, false)).some(name => ![filename, 'budgets', '.unselected'].includes(name)) ||
      (await safeDirectoryEntries(join(state, '.unselected'), true)).length) throw new Error();
  const identity = marker.version === 1 ? {
    name: marker.name, cloudFileId: marker.verifiedRemote!.cloudFileId, syncId: marker.verifiedRemote!.syncId,
  } : marker.identity;
  return { marker, identity };
}
