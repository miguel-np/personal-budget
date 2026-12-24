import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertSyntheticComposeSource } from './verify-hardened-compose-source.mjs';

const options = { skip: process.platform !== 'linux' };
const fixture = new URL('../infrastructure/actual/compose.synthetic.yaml', import.meta.url);

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'pb-compose-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'infrastructure/actual');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'compose.synthetic.yaml');
  const original = await readFile(fixture, 'utf8');
  return { root, path, original };
}

test('the exact reviewed explicit false source is accepted', options, async (t) => {
  const { root, path, original } = await setup(t);
  await writeFile(path, original, { mode: 0o600 });
  await assertSyntheticComposeSource(root);
});

test('missing declaration or effective true source cannot authorize an omitted normalized flag', options, async (t) => {
  const { root, path, original } = await setup(t);
  for (const altered of [
    original.replace('          create_host_path: false\n', ''),
    original.replace('create_host_path: false', 'create_host_path: true'),
  ]) {
    await writeFile(path, altered, { mode: 0o600 });
    await assert.rejects(() => assertSyntheticComposeSource(root), /reviewed explicit/u);
  }
});

test('a symlink cannot authorize synthetic Compose source', options, async (t) => {
  const { root, path, original } = await setup(t);
  const target = join(root, 'outside.yaml');
  await writeFile(target, original, { mode: 0o600 });
  await symlink(target, path);
  await assert.rejects(() => assertSyntheticComposeSource(root), /regular repository-owned/u);
});
