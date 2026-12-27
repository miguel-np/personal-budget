import { backupExpiresAt } from '../packages/app-config/src/index.js';
import { rename, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { BackupArchiveSelection } from '../services/api/src/backup-archive-selection.js';
import { assertStandaloneBackupClear } from './actual-backup-work.js';
import {
  closeRotationHandles, fdPath, listBoundedNames, metadata, openMaintenanceParents, openPrivateFile,
  privateDirectory, verifyPrivateFile, verifyRotationScope,
} from './maintenance-rotation-files.js';

const deletingSuffix = '.deleting';
const maxArchiveBytes = BigInt(Number.MAX_SAFE_INTEGER);
const unavailable = () => Error('No se pudo confirmar el borrado de la copia local.');

export async function manageBackupRetention(root: string, lease: unknown, selection?: BackupArchiveSelection, now = Date.now()): Promise<void> {
  const handles: FileHandle[] = [];
  try {
    const directory = join(root, '.local', 'hardened', 'backups');
    await assertStandaloneBackupClear(root, lease, directory);
    const parents = await openMaintenanceParents(root, lease, handles);
    const backups = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), directory, handles);
    const names = await listBoundedNames(backups, 2_000);
    const at = (name: string) => join(fdPath(backups.handle), name);

    async function removePair(name: string, resume: boolean): Promise<void> {
      const pairHandles: FileHandle[] = [];
      const archive = at(name);
      const pending = archive + deletingSuffix;
      const sidecar = archive + '.sha256';
      try {
        if (await metadata(resume ? archive : pending)) throw unavailable();
        const file = await openPrivateFile(resume ? pending : archive, maxArchiveBytes, pairHandles);
        if (selection && (Number(file.info.size) !== selection.sizeBytes ||
            (await file.handle.stat()).mtime.toISOString() !== selection.modifiedAt)) throw unavailable();
        const checksum = await metadata(sidecar) ? await openPrivateFile(sidecar, 4096n, pairHandles) : null;
        await verifyRotationScope(root, lease, parents, [backups]);
        await verifyPrivateFile(file);
        if (checksum) await verifyPrivateFile(checksum);
        // Keep a durable name for the archive until its sidecar is gone. An
        // interrupted deletion can resume without guessing which orphan to remove.
        if (!resume) {
          await rename(archive, pending);
          await backups.handle.sync();
        }
        if (checksum) {
          await verifyPrivateFile(checksum);
          await unlink(sidecar);
          await backups.handle.sync();
        }
        await unlink(pending);
        await backups.handle.sync();
      } finally { await closeRotationHandles(pairHandles); }
    }

    if (selection) {
      if (backupExpiresAt(selection.label) === null) throw unavailable();
      await removePair(selection.label, false);
      return;
    }
    const failures: unknown[] = [];
    for (const name of names) {
      const resume = name.endsWith(deletingSuffix);
      const label = resume ? name.slice(0, -deletingSuffix.length) : name;
      const expiresAt = backupExpiresAt(label);
      if (expiresAt === null || (!resume && expiresAt > now)) continue;
      await removePair(label, resume).catch(error => failures.push(error));
    }
    if (failures.length) throw unavailable();
  } finally { await closeRotationHandles(handles); }
}
