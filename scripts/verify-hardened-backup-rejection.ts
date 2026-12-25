import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumSidecarContents, validateArchiveEntryTypes, validateArchiveMembers } from './hardened-candidate-backup-restore.js';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';
import { assertApprovedArchivePath, assertApprovedRuntime } from './actual-runtime-preflight.js';
import { assertSyntheticArchivePath } from './hardened-candidate-actual-runtime-preflight.js';
import { decryptBackupFile, encryptBackupFile, readBackupKey } from './backup-encryption.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const archiveRoot = 'personal-budget-backup';
const fixture = await assertHardenedAcceptanceFixture(root);
const published = fixture.mode === 'published';
const backupScript = published ? 'scripts/actual-backup.ts' : 'scripts/hardened-candidate-actual-backup.ts';
const containerName = published ? 'personal-budget-actual' : 'personal-budget-actual-candidate';
const expectedRuntime = published
  ? (await assertApprovedRuntime(root, fixture.dataDirectory)).identity
  : { imageId: process.env.ACTUAL_CANDIDATE_SCANNED_ID, platform: 'linux/' + process.env.ACTUAL_CANDIDATE_ARCHITECTURE };

type Runtime = { variant: string; version: string; imageId: string; platform: string };
type Manifest = Record<string, unknown> & {
  schemaVersion: number;
  actualServerData: { root: string; runtime?: Runtime };
};

function command(file: string, args: readonly string[]): string {
  return execFileSync(file, [...args], { cwd: root, encoding: 'utf8' }).trim();
}

async function digestFile(path: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

async function snapshot(archive: string, dataDir: string, appDir: string) {
  const key = createHash('sha256').update('personal-budget:actual:synthetic-sync-budget-a').digest('hex');
  return {
    container: command('docker', ['--context', 'default', 'inspect', containerName, '--format', '{{.Id}}|{{.Image}}|{{.State.StartedAt}}']),
    actualInode: (await stat(dataDir)).ino,
    appInode: (await stat(appDir)).ino,
    marker: await digestFile(join(dataDir, '.personal-budget-hardened-runtime')),
    preferences: await digestFile(join(appDir, 'budgets', key, 'app-preferences.json')),
    archive: await digestFile(archive),
    sidecar: await digestFile(archive + '.sha256'),
  };
}

function alteredManifests(original: Manifest): readonly { manifest: Manifest; message: string }[] {
  const runtime = original.actualServerData.runtime;
  if (original.schemaVersion !== 4 || runtime?.variant !== 'hardened' ||
      runtime.imageId !== expectedRuntime.imageId ||
      runtime.platform !== expectedRuntime.platform) {
    throw new Error('Expected the original authenticated hardened synthetic backup.');
  }
  const old = structuredClone(original);
  old.schemaVersion = 3;
  delete old.actualServerData.runtime;
  const wrongImage = structuredClone(original);
  wrongImage.actualServerData.runtime = { ...runtime, imageId: 'sha256:' + (runtime.imageId.endsWith('a') ? 'b' : 'a').repeat(64) };
  const wrongPlatform = structuredClone(original);
  wrongPlatform.actualServerData.runtime = { ...runtime, platform: runtime.platform === 'linux/amd64' ? 'linux/arm64' : 'linux/amd64' };
  const mismatch = 'Full restore is blocked: the backup runtime image ID or platform differs from the approved destination.';
  return [
    { manifest: old, message: 'Full restore is blocked: the backup has no verified hardened runtime provenance.' },
    { manifest: wrongImage, message: mismatch },
    { manifest: wrongPlatform, message: mismatch },
  ];
}

async function verifyRejectedCopy(
  stage: string, manifest: Manifest, expected: string, key: Buffer, backupDir: string,
): Promise<void> {
  const archive = join(backupDir, 'personal-budget-20990101T000000Z-' + randomUUID() + '.tar.gz.enc');
  const plain = join(stage, 'altered.tar.gz');
  await writeFile(join(stage, archiveRoot, 'backup-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  try {
    command('tar', ['-czf', plain, '-C', stage, archiveRoot]);
    await encryptBackupFile(plain, archive, key);
    const digest = await digestFile(archive);
    const sidecar = checksumSidecarContents(archive, digest);
    await writeFile(archive + '.sha256', sidecar, { flag: 'wx', mode: 0o600 });
    const result = spawnSync(process.execPath, ['--import', 'tsx', backupScript, 'restore', archive, '--confirm-data-restore'], { cwd: root, encoding: 'utf8' });
    if (!result.status || !(result.stdout + result.stderr).includes(expected) ||
        await digestFile(archive) !== digest || await readFile(archive + '.sha256', 'utf8') !== sidecar) {
      throw new Error('Full restore did not reject the authenticated incompatible synthetic archive without changing it: ' + result.stdout + result.stderr);
    }
  } finally {
    await rm(plain, { force: true });
    await rm(archive, { force: true });
    await rm(archive + '.sha256', { force: true });
  }
}

async function main(): Promise<void> {
  const { backupDirectory: BACKUP_DIR, keyFile: BACKUP_ENCRYPTION_KEY_FILE, appState: APP_STATE_DIR } = fixture.paths;
  const ACTUAL_SERVER_DATA_DIR = fixture.dataDirectory;
  const RUNNER_TEMP = process.env.RUNNER_TEMP;
  if (!RUNNER_TEMP) throw new Error('Expected isolated synthetic backup paths.');
  const archives = (await readdir(BACKUP_DIR)).filter((name) => /^personal-budget-.*\.tar\.gz\.enc$/u.test(name));
  if (archives.length !== 1) throw new Error('Expected exactly one original synthetic encrypted backup.');
  const archive = join(BACKUP_DIR, archives[0]!);
  if (published) await assertApprovedArchivePath(archive, BACKUP_DIR);
  else await assertSyntheticArchivePath(archive, BACKUP_DIR);
  const initial = await snapshot(archive, ACTUAL_SERVER_DATA_DIR, APP_STATE_DIR);
  const stage = await mkdtemp(join(RUNNER_TEMP, 'actual-restore-rejection.'));
  try {
    const key = await readBackupKey(BACKUP_ENCRYPTION_KEY_FILE);
    const plain = join(stage, 'original.tar.gz');
    await decryptBackupFile(archive, plain, key);
    validateArchiveMembers(command('tar', ['-tzf', plain]).split('\n'), archiveRoot);
    validateArchiveEntryTypes(command('tar', ['-tvzf', plain]).split('\n'));
    command('tar', ['-xzf', plain, '-C', stage]);
    const original = JSON.parse(await readFile(join(stage, archiveRoot, 'backup-manifest.json'), 'utf8')) as Manifest;
    for (const { manifest, message } of alteredManifests(original)) {
      await verifyRejectedCopy(stage, manifest, message, key, BACKUP_DIR);
      if (JSON.stringify(await snapshot(archive, ACTUAL_SERVER_DATA_DIR, APP_STATE_DIR)) !== JSON.stringify(initial)) {
        throw new Error('Rejected backup changed the running image, data directory, app state, or original archive.');
      }
      await assertHardenedAcceptanceFixture(root);
    }
    process.stdout.write('HARDENED_INCOMPATIBLE_BACKUP_REJECTION_OK\n');
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

await main();
