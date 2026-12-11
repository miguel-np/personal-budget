import { mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StatementDirectory } from '../src/statement-files.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function fixture() {
  const directory = join(process.cwd(), '.statement-files-test-' + randomUUID());
  await mkdir(directory);
  temporaryDirectories.push(directory);
  const root = join(directory, 'authorized');
  const outside = join(directory, 'outside');
  await mkdir(root);
  await mkdir(outside);
  return { directory, root, outside };
}

describe.skipIf(process.platform !== 'linux')('authorized statement directory', () => {
  it('pins the authorized directory and never follows file or directory replacements', async () => {
    const { directory, root, outside } = await fixture();
    await writeFile(join(root, 'inside.csv'), 'date;amount\n2026-01-01;1\n');
    await writeFile(join(outside, 'outside.csv'), 'private');
    await symlink(join(outside, 'outside.csv'), join(root, 'link.csv'));
    const handle = await StatementDirectory.open(root);
    try {
      await rename(root, join(directory, 'renamed'));
      await symlink(outside, root);
      const entries = await handle.scan();
      expect(entries.map((entry) => entry.name)).toEqual(['inside.csv']);
      expect((await handle.read('inside.csv')).bytes.toString()).toContain('date;amount');
      await expect(handle.read('link.csv')).rejects.toThrow();
      await expect(handle.read('../outside/outside.csv')).rejects.toThrow();
    } finally {
      await handle.close();
    }
  });

  it('rejects empty and oversized files without returning their contents', async () => {
    const { root } = await fixture();
    await writeFile(join(root, 'empty.ofx'), '');
    await writeFile(join(root, 'large.csv'), Buffer.alloc(350_001));
    const handle = await StatementDirectory.open(root);
    try {
      await expect(handle.read('empty.ofx')).rejects.toThrow(/vacío/);
      await expect(handle.read('large.csv')).rejects.toThrow(/350 KB/);
    } finally {
      await handle.close();
    }
  });

  it('drains active reads before revocation and rejects subsequent access', async () => {
    const { root } = await fixture();
    await writeFile(join(root, 'statement.csv'), 'date;amount\n2026-01-01;1\n');
    const handle = await StatementDirectory.open(root);
    const reading = handle.read('statement.csv');
    const closing = handle.close();
    expect((await reading).file.name).toBe('statement.csv');
    await closing;
    await expect(handle.read('statement.csv')).rejects.toThrow(/autorización/);
  });

  it('rejects a directory with more than 200 statement files', async () => {
    const { root } = await fixture();
    await Promise.all(Array.from({ length: 201 }, (_, index) =>
      writeFile(join(root, index + '.csv'), 'test')));
    const handle = await StatementDirectory.open(root);
    try {
      await expect(handle.scan()).rejects.toThrow(/200 extractos/);
    } finally {
      await handle.close();
    }
  });

  it('rejects Linux filenames containing backslashes with an actionable diagnostic', async () => {
    const { root } = await fixture();
    await writeFile(join(root, 'bad\\name.csv'), 'test');
    const handle = await StatementDirectory.open(root);
    try { await expect(handle.scan()).rejects.toThrow(/nombre del extracto/); }
    finally { await handle.close(); }
  });

  it('refuses configured directory paths through symbolic links', async () => {
    const { directory, outside } = await fixture();
    const link = join(directory, 'linked-root');
    await symlink(outside, link);
    await expect(StatementDirectory.open(link)).rejects.toThrow(/enlaces simbólicos/);
  });
});
