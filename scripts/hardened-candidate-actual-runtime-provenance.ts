import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const HARDENED_IMAGE = 'personal-budget-actual:26.12.0-hardened';
export const HARDENED_MARKER = '.personal-budget-hardened-runtime';
export const HARDENED_ENTRYPOINT = '["/usr/local/bin/node","/usr/local/lib/personal-budget/actual-entrypoint.mjs"]';
export const HARDENED_COMMAND = '["app.js"]';
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;

export interface HardenedRuntimeIdentity {
  readonly variant: 'hardened';
  readonly version: '26.12.0';
  readonly imageId: string;
  readonly platform: 'linux/amd64' | 'linux/arm64';
}

export function parseHardenedIdentity(value: unknown): HardenedRuntimeIdentity {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Backup does not identify a hardened Actual runtime.');
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join('|') !== 'imageId|platform|variant|version' ||
      record.variant !== 'hardened' || record.version !== '26.12.0' ||
      typeof record.imageId !== 'string' || !IMAGE_ID.test(record.imageId) ||
      (record.platform !== 'linux/amd64' && record.platform !== 'linux/arm64')) {
    throw new Error('Backup hardened Actual runtime identity is invalid.');
  }
  return value as HardenedRuntimeIdentity;
}

export function assertMatchingBackupRuntime(value: unknown, target: HardenedRuntimeIdentity): void {
  if (value === undefined) {
    throw new Error('Full restore is blocked: the backup has no verified hardened runtime provenance. Preserve its archive, checksum and key.');
  }
  const source = parseHardenedIdentity(value);
  if (source.imageId !== target.imageId || source.platform !== target.platform) {
    throw new Error('Full restore is blocked: the backup runtime image ID or platform differs from the approved destination. Preserve its archive, checksum and key.');
  }
}

export function hasExpectedHardenedProcess(entrypoint: string | undefined, command: string | undefined): boolean {
  return entrypoint === HARDENED_ENTRYPOINT && command === HARDENED_COMMAND;
}

export function parseInspectedHardenedImage(fields: string, expected: HardenedRuntimeIdentity): void {
  const values = fields.trim().split('|');
  const [id, os, arch, version, user, entrypoint, command] = values;
  if (values.length !== 7 || id !== expected.imageId || os + '/' + arch !== expected.platform ||
      version !== expected.version || user !== '1000:1000' || !hasExpectedHardenedProcess(entrypoint, command)) {
    throw new Error('The local Actual image does not match the approved hardened runtime ID, platform, version and non-root user.');
  }
}

export async function assertHardenedDataDirectory(directory: string, allowEmpty: boolean): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Actual data directory is unsafe.');
  const entries = await readdir(directory);
  if (allowEmpty && entries.length === 0) return;
  const marker = join(directory, HARDENED_MARKER);
  const markerInfo = await lstat(marker).catch(() => null);
  const expected = HARDENED_IMAGE + '\n';
  if (!markerInfo?.isFile() || markerInfo.isSymbolicLink() || markerInfo.size !== Buffer.byteLength(expected) ||
      await readFile(marker, 'utf8') !== expected) {
    throw new Error('Actual data directory is not identified as hardened. No migration or legacy runtime start is supported. Preserve the existing directory untouched.');
  }
}
