import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertHardenedDataDirectory, assertMatchingBackupRuntime, HARDENED_COMMAND, HARDENED_ENTRYPOINT, HARDENED_IMAGE, HARDENED_MARKER, parseHardenedIdentity, parseInspectedHardenedImage } from '../../../scripts/hardened-candidate-actual-runtime-provenance.js';
import type { HardenedRuntimeIdentity } from '../../../scripts/hardened-candidate-actual-runtime-provenance.js';

const target: HardenedRuntimeIdentity = {
  variant: 'hardened', version: '26.12.0', imageId: 'sha256:' + 'a'.repeat(64), platform: 'linux/amd64',
};
const roots: string[] = [];
async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'actual-runtime-provenance-'));
  roots.push(root);
  return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('hardened runtime provenance', () => {
  it('accepts only exact source image and platform', () => {
    expect(parseHardenedIdentity(target)).toEqual(target);
    expect(() => assertMatchingBackupRuntime(target, target)).not.toThrow();
    expect(() => assertMatchingBackupRuntime(undefined, target)).toThrow(/no verified hardened runtime provenance/);
    expect(() => assertMatchingBackupRuntime({ ...target, imageId: 'sha256:' + 'b'.repeat(64) }, target)).toThrow(/differs/);
    expect(() => assertMatchingBackupRuntime({ ...target, platform: 'linux/arm64' }, target)).toThrow(/differs/);
  });
  it.each([
    { ...target, version: '26.11.0' }, { ...target, variant: 'debian' },
    { ...target, imageId: 'sha256:abc' }, { ...target, platform: 'linux/386' },
    { ...target, unknown: true },
  ])('rejects invalid provenance', (value) => {
    expect(() => parseHardenedIdentity(value)).toThrow(/invalid/);
  });
  it('requires exact inspected ID, version, platform and non-root image user', () => {
    expect(() => parseInspectedHardenedImage(target.imageId + '|linux|amd64|26.12.0|1000:1000|' + HARDENED_ENTRYPOINT + '|' + HARDENED_COMMAND, target)).not.toThrow();
    for (const mismatch of [
      'sha256:' + 'b'.repeat(64) + '|linux|amd64|26.12.0|1000:1000',
      target.imageId + '|linux|arm64|26.12.0|1000:1000',
      target.imageId + '|linux|amd64|26.11.0|1000:1000',
      target.imageId + '|linux|amd64|26.12.0|0:0',
      target.imageId + '|linux|amd64||1000:1000',
    ]) expect(() => parseInspectedHardenedImage(mismatch + '|' + HARDENED_ENTRYPOINT + '|' + HARDENED_COMMAND, target)).toThrow(/does not match/);
    expect(() => parseInspectedHardenedImage(target.imageId + '|linux|amd64|26.12.0|1000:1000|["node"]|' + HARDENED_COMMAND, target)).toThrow(/does not match/);
  });
  it('allows an empty recovery destination but not an unmarked existing ledger', async () => {
    const directory = await fixture();
    await expect(assertHardenedDataDirectory(directory, true)).resolves.toBeUndefined();
    await expect(assertHardenedDataDirectory(directory, false)).rejects.toThrow(/not identified/);
    await writeFile(join(directory, 'synthetic.sqlite'), 'synthetic only');
    await expect(assertHardenedDataDirectory(directory, true)).rejects.toThrow(/not identified/);
    await writeFile(join(directory, HARDENED_MARKER), HARDENED_IMAGE + '\n');
    await expect(assertHardenedDataDirectory(directory, false)).resolves.toBeUndefined();
  });
  it('rejects invalid marker content and a directory instead of marker file', async () => {
    const directory = await fixture();
    const marker = join(directory, HARDENED_MARKER);
    await mkdir(marker);
    await expect(assertHardenedDataDirectory(directory, true)).rejects.toThrow(/not identified/);
    await rm(marker, { recursive: true });
    await writeFile(marker, 'actualbudget/actual-server:26.11.0\n');
    await expect(assertHardenedDataDirectory(directory, true)).rejects.toThrow(/not identified/);
  });
  it.skipIf(process.platform === 'win32')('rejects a symbolic marker even when its target has the expected contents', async () => {
    const directory = await fixture();
    const marker = join(directory, HARDENED_MARKER);
    await writeFile(join(directory, 'other'), HARDENED_IMAGE + '\n');
    await symlink(join(directory, 'other'), marker);
    await expect(assertHardenedDataDirectory(directory, true)).rejects.toThrow(/not identified/);
  });
});
