import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureHardenedDataMarker, markerContent, markerName } from '../infrastructure/actual/hardened-entrypoint.mjs';

test('the hardened build context admits only the Dockerfile, entrypoint and locked patches', async () => {
  const rules = await readFile(new URL('../infrastructure/actual/.dockerignore', import.meta.url), 'utf8');
  assert.deepEqual(rules.trim().split(/\r?\n/u), ['**', '!Dockerfile', '!hardened-entrypoint.mjs', '!node_modules/', '!node_modules/**']);
});

const options = { skip: process.platform !== 'linux' || process.getuid?.() === 0 || process.getgid?.() === 0 };
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pb-hardened-marker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'data');
  await mkdir(directory, { mode: 0o700 });
  const start = () => ensureHardenedDataMarker(directory, process.getuid(), process.getgid());
  return { root, directory, marker: join(directory, markerName), start };
}

test('fresh private data creates the durable marker and retries preserve it', options, async (t) => {
  const { directory, marker, start } = await fixture(t);
  await start();
  assert.deepEqual(await readdir(directory), [markerName]);
  assert.equal(await readFile(marker, 'utf8'), markerContent);
  const initial = await stat(marker);
  assert.equal(initial.mode & 0o777, 0o600);
  await writeFile(join(directory, 'synthetic-state'), 'known state', { mode: 0o600 });
  await start();
  assert.equal((await stat(marker)).ino, initial.ino);
  assert.equal(await readFile(marker, 'utf8'), markerContent);
  assert.equal(await readFile(join(directory, 'synthetic-state'), 'utf8'), 'known state');
});

test('nonempty unmarked data is refused without creating or changing files', options, async (t) => {
  const { directory, start } = await fixture(t);
  await writeFile(join(directory, 'existing-data'), 'synthetic prior data', { mode: 0o600 });
  await assert.rejects(start, /Automatic migration is blocked/u);
  assert.deepEqual(await readdir(directory), ['existing-data']);
  assert.equal(await readFile(join(directory, 'existing-data'), 'utf8'), 'synthetic prior data');
});

test('invalid and incomplete markers are refused and preserved', options, async (t) => {
  const { marker, directory, start } = await fixture(t);
  await writeFile(join(directory, 'existing-data'), 'synthetic prior data', { mode: 0o600 });
  for (const value of ['', markerContent.replace('26.12.0', '26.11.0')]) {
    await writeFile(marker, value, { mode: 0o600 });
    await assert.rejects(start, /marker is invalid|unapproved runtime/u);
    assert.equal(await readFile(marker, 'utf8'), value);
    assert.equal(await readFile(join(directory, 'existing-data'), 'utf8'), 'synthetic prior data');
  }
});

test('marker symlinks and hardlinks cannot authorize or modify data', options, async (t) => {
  const { marker, root, start } = await fixture(t);
  const external = join(root, 'other');
  await writeFile(external, markerContent, { mode: 0o600 });
  await symlink(external, marker);
  await assert.rejects(start, /cannot be opened safely/u);
  assert.equal(await readFile(external, 'utf8'), markerContent);
  await rm(marker);
  await link(external, marker);
  await assert.rejects(start, /marker is invalid/u);
  assert.equal(await readFile(external, 'utf8'), markerContent);
});

test('unsafe directory or marker permissions are not repaired automatically', options, async (t) => {
  const { directory, marker, start } = await fixture(t);
  await chmod(directory, 0o755);
  await assert.rejects(start, /private directory/u);
  assert.deepEqual(await readdir(directory), []);
  await chmod(directory, 0o700);
  await start();
  await chmod(marker, 0o644);
  await assert.rejects(start, /marker is invalid/u);
  assert.equal((await stat(marker)).mode & 0o777, 0o644);
});

test('data directory symlink and root identity are rejected before writes', options, async (t) => {
  const { root, directory } = await fixture(t);
  const linked = join(root, 'linked-data');
  await symlink(directory, linked);
  await assert.rejects(() => ensureHardenedDataMarker(linked, process.getuid(), process.getgid()), /private directory/u);
  await assert.rejects(() => ensureHardenedDataMarker(directory, 0, process.getgid()), /unprivileged/u);
  assert.deepEqual(await readdir(directory), []);
});
