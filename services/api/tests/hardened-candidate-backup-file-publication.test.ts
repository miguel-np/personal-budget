import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { publishVerifiedBackup } from '../../../scripts/hardened-candidate-backup-file-publication.js';

const roots: string[] = [];
async function fixture(): Promise<{ root: string; staged: string; final: string }> {
  const root = await mkdtemp(join(tmpdir(), 'personal-budget-backup-publication-'));
  roots.push(root);
  return { root, staged: join(root, 'staged.tar.gz.enc'), final: join(root, 'final.tar.gz.enc') };
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('exclusive backup publication', () => {
  it('publishes the verified file pair without changing staged bytes', async () => {
    const { staged, final } = await fixture();
    await writeFile(staged, 'synthetic ciphertext');
    await writeFile(staged + '.sha256', 'synthetic checksum');
    await publishVerifiedBackup(staged, final);
    expect(await readFile(final, 'utf8')).toBe('synthetic ciphertext');
    expect(await readFile(final + '.sha256', 'utf8')).toBe('synthetic checksum');
    expect(await readFile(staged, 'utf8')).toBe('synthetic ciphertext');
  });
  it('does not replace a prior archive even when its sidecar is missing', async () => {
    const { root, staged, final } = await fixture();
    await writeFile(staged, 'new synthetic');
    await writeFile(staged + '.sha256', 'new checksum');
    await writeFile(final, 'earlier synthetic');
    await expect(publishVerifiedBackup(staged, final)).rejects.toThrow(/already exists/);
    expect(await readFile(final, 'utf8')).toBe('earlier synthetic');
    expect(await readdir(root)).not.toContain('final.tar.gz.enc.sha256');
  });
  it('preserves a prior sidecar and does not create an archive on collision', async () => {
    const { root, staged, final } = await fixture();
    await writeFile(staged, 'synthetic ciphertext');
    await writeFile(staged + '.sha256', 'new checksum');
    await writeFile(final + '.sha256', 'earlier checksum');
    await expect(publishVerifiedBackup(staged, final)).rejects.toThrow();
    expect(await readFile(final + '.sha256', 'utf8')).toBe('earlier checksum');
    expect(await readdir(root)).not.toContain('final.tar.gz.enc');
  });
  it('removes only its own new sidecar when the archive link fails', async () => {
    const { root, staged, final } = await fixture();
    await writeFile(staged + '.sha256', 'synthetic checksum');
    await expect(publishVerifiedBackup(staged, final)).rejects.toThrow();
    expect(await readdir(root)).toEqual(['staged.tar.gz.enc.sha256']);
    expect(await readFile(staged + '.sha256', 'utf8')).toBe('synthetic checksum');
  });
});
