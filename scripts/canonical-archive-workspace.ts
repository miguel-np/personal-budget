import { createHash } from 'node:crypto';
import { readFile,type FileHandle } from 'node:fs/promises';
import { extractAndValidateBackup } from './backup-bundle-validation.js';
import { assertHardenedDataDirectory,assertMatchingBackupRuntime } from './actual-runtime-provenance.js';
import type { ValidatedActualRuntime } from './actual-runtime-preflight.js';
import { basename, join } from 'node:path';
import {
  closeRotationHandles, fdPath, listBoundedNames, openMaintenanceParents, privateDirectory,
  sameIdentity, verifyDirectory, verifyRotationScope, type PrivateDirectory, type MaintenanceParents,
} from './maintenance-rotation-files.js';
import type { Readback } from './canonical-archive-source.js';

const unavailable = () => new Error('Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.');
export class RetainedReviewScratchError extends Error {
  constructor() {
    super('Private review scratch was not retired. Preserve existing files; further reviews are blocked pending reconciliation. No restore was attempted.');
  }
}
const unresolvedPrefixes = ['.full-restore-review-', '.backup-stage-', '.backup-work-', '.personal-budget-restore-stage-', '.full-restore-preserved-'] as const;
function isUnresolvedStage(name: string): boolean {
  return unresolvedPrefixes.some(prefix => name.startsWith(prefix));
}
export async function assertCompletedWorkspacesClear(parents: MaintenanceParents, backups: PrivateDirectory, scratch?: PrivateDirectory): Promise<void> {
  // Ignore only this exact positively owned scratch, never an arbitrary name.
  if (scratch) await verifyDirectory(scratch);
  const ownScratch = scratch ? basename(scratch.canonical) : null;
  if ((await listBoundedNames(parents.hardened, 256)).some(name => name !== ownScratch && isUnresolvedStage(name)) ||
      (await listBoundedNames(backups, 10_000)).some(isUnresolvedStage)) throw new RetainedReviewScratchError();
}

export async function verifyCompletedWorkspacesAfterCleanup(root: string, lease: unknown, readback: Readback): Promise<void> {
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const backups = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), join(parents.hardened.canonical, 'backups'), handles);
    const directories = [parents.local.info, parents.hardened.info, backups.info];
    if (readback.directories.length !== directories.length || directories.some((info, index) => !sameIdentity(info, readback.directories[index]!))) throw unavailable();
    await assertCompletedWorkspacesClear(parents, backups);
    await verifyRotationScope(root, lease, parents, [backups]);
  } finally { await closeRotationHandles(handles); }
}

export async function verifyExtracted(root: string, copy: string, keyBytes: Buffer, scratch: PrivateDirectory, runtime: ValidatedActualRuntime, bounded: boolean, expectedManifestHash: string | null | undefined) {
  const extracted = await extractAndValidateBackup(root, copy, keyBytes, scratch.canonical, bounded ? 'completed-archive' : true);
  if (extracted.manifest.schemaVersion !== 4) throw unavailable();
  assertMatchingBackupRuntime(extracted.manifest.actualServerData.runtime, runtime.identity);
  await assertHardenedDataDirectory(join(extracted.bundle, 'actual-server-data'), false);
  const manifestHash = createHash('sha256').update(await readFile(join(extracted.bundle, 'backup-manifest.json'))).digest('hex');
  if (expectedManifestHash && manifestHash !== expectedManifestHash) throw unavailable();
  return { extracted, manifestHash };
}
