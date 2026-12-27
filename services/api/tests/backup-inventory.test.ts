import { chmod, link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { readBackupInventory, unavailableBackupInventory } from '../src/backup-inventory.js';
import { registerBackupInventoryRoute } from '../src/backup-inventory-route.js';
import { registerRequestAdmissionHooks } from '../src/request-admission.js';

const roots: string[] = [];
const inventorySupported = process.platform === 'linux' && Boolean(process.getuid?.()) && Boolean(process.getgid?.());
const fileName = (n: number) => 'personal-budget-20261226T123456Z-12345678-1234-4234-8234-' + String(n).padStart(12, '0') + '.tar.gz.enc';
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pb-backup-inventory-')));
  roots.push(root);
  const local = join(root, '.local');
  const hardened = join(local, 'hardened');
  const backups = join(hardened, 'backups');
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const key = join(hardened, 'backup-key.bin');
  return { root, local, hardened, backups, key };
}
const file = (path: string, value: string | Buffer = 'not a real archive') => writeFile(path, value, { mode: 0o600 });
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

test.skipIf(!inventorySupported)('metadata only: paired and absent sidecars, arbitrary archive bytes and key structurally present, foreign name redacted', async () => {
  const { root, backups, key } = await fixture();
  const a = fileName(1), b = fileName(2);
  await file(join(backups, a), 'not encrypted');
  await file(join(backups, a + '.sha256'), 'not a checksum');
  await file(join(backups, b), 'also not encrypted');
  await file(join(backups, 'private-foreign-name.tar.gz.enc'));
  await file(key, Buffer.alloc(32, 7));
  const before = await lstat(key);
  const status = await readBackupInventory(root);
  expect(status).toMatchObject({ availability: 'available', complete: true, totalRecognized: 2, otherCandidateCount: 1, key: 'present_structurally', operation: 'not_available_from_web' });
  expect(status.entries).toEqual(expect.arrayContaining([
    { label: a, sizeBytes: 13, modifiedAt: expect.any(String), checksum: 'present', verification: 'not_verified' },
    { label: b, sizeBytes: 18, modifiedAt: expect.any(String), checksum: 'missing', verification: 'not_verified' },
  ]));
  expect(JSON.stringify(status)).not.toContain('private-foreign-name');
  expect(JSON.stringify(status)).not.toContain(root);
  const after = await lstat(key);
  expect([after.mode, after.mtimeMs, after.ino, after.atimeMs]).toEqual([before.mode, before.mtimeMs, before.ino, before.atimeMs]);
  expect(await readFile(key)).toEqual(Buffer.alloc(32, 7));
});

test.skipIf(!inventorySupported)('missing key differs from structurally unsafe key and no archive is verified', async () => {
  const { root, backups, key } = await fixture();
  expect(await readBackupInventory(root)).toMatchObject({ availability: 'available', complete: true, totalRecognized: 0, entries: [], key: 'missing' });
  await file(join(backups, fileName(1)));
  await file(key, Buffer.alloc(31));
  expect(await readBackupInventory(root)).toMatchObject({ availability: 'available', complete: false, key: 'unsafe' });
  await file(key, Buffer.alloc(32));
  await chmod(key, 0o200);
  expect(await readBackupInventory(root)).toMatchObject({ complete: false, key: 'unsafe' });
  await rm(key);
  await symlink(join(backups, fileName(1)), key);
  expect(await readBackupInventory(root)).toMatchObject({ complete: false, key: 'unsafe' });
});

test.skipIf(!inventorySupported)('unsafe archive, symlink, directories, FIFO, oversized sidecar and noncanonical date never become verified', async () => {
  const { root, backups, key } = await fixture();
  await file(key, Buffer.alloc(32));
  const valid = fileName(1);
  await file(join(backups, valid));
  await file(join(backups, valid + '.sha256'), Buffer.alloc(4097));
  await symlink(join(backups, valid), join(backups, fileName(2)));
  await mkdir(join(backups, fileName(3)), { mode: 0o700 });
  execFileSync('mkfifo', ['-m', '600', join(backups, fileName(4))]);
  await file(join(backups, fileName(5)));
  await chmod(join(backups, fileName(5)), 0o644);
  await file(join(backups, fileName(6).replace('20261226', '20260230')));
  const result = await readBackupInventory(root);
  expect(result).toMatchObject({ availability: 'available', complete: false, totalRecognized: null, otherCandidateCount: 1 });
  expect(result.entries).toEqual([{ label: valid, sizeBytes: 18, modifiedAt: expect.any(String), checksum: 'unsafe', verification: 'not_verified' }]);
});

test.skipIf(!inventorySupported)('orphan sidecar, bounded scan and display cap do not falsely claim full inventory', async () => {
  const { root, backups } = await fixture();
  await file(join(backups, fileName(1) + '.sha256'));
  expect(await readBackupInventory(root)).toMatchObject({ complete: false, totalRecognized: null, entries: [] });
  await rm(join(backups, fileName(1) + '.sha256'));
  for (let i = 0; i < 101; i++) await file(join(backups, fileName(i)));
  const capped = await readBackupInventory(root);
  expect(capped).toMatchObject({ complete: false, totalRecognized: 101, otherCandidateCount: 0 });
  expect(capped.entries).toHaveLength(100);
  await Promise.all(Array.from({ length: 1900 }, (_, i) => file(join(backups, 'other-' + i))));
  const limited = await readBackupInventory(root);
  expect(limited).toMatchObject({ availability: 'available', complete: false, totalRecognized: null, otherCandidateCount: null });
});

test.skipIf(!inventorySupported)('unavailable for missing, public or symlinked ancestor and a replaced directory', async () => {
  const { root, local, backups } = await fixture();
  await chmod(local, 0o755);
  expect(await readBackupInventory(root)).toEqual(unavailableBackupInventory());
  await chmod(local, 0o700);
  await rename(backups, backups + '-saved');
  await symlink(backups + '-saved', backups);
  expect(await readBackupInventory(root)).toEqual(unavailableBackupInventory());
  await rm(backups);
  expect(await readBackupInventory(root)).toEqual(unavailableBackupInventory());
  await rename(backups + '-saved', backups);
  await file(join(backups, fileName(1)));
  const result = await readBackupInventory(root, async () => {
    await rename(backups, backups + '-saved');
    await mkdir(backups, { mode: 0o700 });
  });
  expect(result).toEqual(unavailableBackupInventory());
});

test('route is read-only, strict, uses shared access/admission and never reads without active verified budget', async () => {
  const app = Fastify();
  registerRequestAdmissionHooks(app, { maxInFlight: 1, allowedOrigins: ['http://127.0.0.1:5173'], port: 3000, environment: 'test' });
  let active = false;
  const reader = vi.fn(async () => unavailableBackupInventory());
  await registerBackupInventoryRoute(app, reader, async () => active);
  const url = '/api/v1/backups/status';
  try {
    expect((await app.inject({ url })).statusCode).toBe(503);
    expect(reader).not.toHaveBeenCalled();
    active = true;
    expect((await app.inject({ url: url + '?path=arbitrary' })).statusCode).toBe(400);
    expect((await app.inject({ url, headers: { origin: 'https://invalid.example' } })).statusCode).toBe(403);
    expect(reader).not.toHaveBeenCalled();
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ data: unavailableBackupInventory() });
    expect(reader).toHaveBeenCalledTimes(1);
    expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(404);
  } finally { await app.close(); }
});

test.skipIf(!inventorySupported)('hard-linked files and sidecars are unsafe; metadata replacement after scan fails closed', async () => {
  const { root, backups, key } = await fixture();
  const a = fileName(1), b = fileName(2);
  await file(join(backups, a));
  await link(join(backups, a), join(backups, b));
  await file(key, Buffer.alloc(32));
  await link(key, join(backups, 'not-an-archive'));
  const unsafe = await readBackupInventory(root);
  expect(unsafe).toMatchObject({ complete: false, totalRecognized: null, entries: [], key: 'unsafe' });
  await rm(join(backups, b));
  await rm(join(backups, 'not-an-archive'));
  await symlink(join(backups, a), join(backups, a + '.sha256'));
  expect(await readBackupInventory(root)).toMatchObject({ complete: false, entries: [{ checksum: 'unsafe' }] });
  await rm(join(backups, a + '.sha256'));
  const replaced = await readBackupInventory(root, async () => {
    await utimes(join(backups, a), new Date('2020-01-01'), new Date('2020-01-01'));
  });
  expect(replaced).toEqual(unavailableBackupInventory());
});

test('missing capability is explicitly unavailable and configured local credential and request lease remain required', async () => {
  const app = Fastify();
  const token = 'a'.repeat(64);
  const authorization = 'Basic ' + Buffer.from('budget:' + token).toString('base64');
  registerRequestAdmissionHooks(app, { maxInFlight: 1, allowedOrigins: [], port: 3000, environment: 'test', localAccessToken: token });
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const reader = vi.fn(async () => { entered(); await gate; return unavailableBackupInventory(); });
  await registerBackupInventoryRoute(app, reader, async () => true);
  const url = '/api/v1/backups/status';
  try {
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(reader).not.toHaveBeenCalled();
    const first = app.inject({ url, headers: { authorization } });
    try {
      await started;
      expect((await app.inject({ url, headers: { authorization } })).json().error.code).toBe('API_OVERLOADED');
    } finally { release(); }
    expect((await first).statusCode).toBe(200);
    expect(reader).toHaveBeenCalledTimes(1);
  } finally { release(); await app.close(); }
  const unavailable = Fastify();
  try {
    await registerBackupInventoryRoute(unavailable, undefined, async () => false);
    expect((await unavailable.inject({ url })).json()).toEqual({ data: unavailableBackupInventory() });
  } finally { await unavailable.close(); }
});

test.skipIf(inventorySupported)('unsupported operating systems and root users return explicit unavailable without scanning', async () => {
  const { root } = await fixture();
  expect(await readBackupInventory(root)).toEqual(unavailableBackupInventory());
});

test('deletion requires an exact recognized selection, confirmation and current budget', async () => {
  const app = Fastify();
  const remove = vi.fn(async () => true);
  const context = 'd'.repeat(64);
  const selection = { label: fileName(1), modifiedAt: '2026-12-26T12:34:56.000Z', sizeBytes: 123 };
  try {
    await registerBackupInventoryRoute(app, async () => unavailableBackupInventory(), async () => true, undefined, remove, () => context);
    const deleteCopy = (body: object) => app.inject({ method: 'POST', url: '/api/v1/backups/delete', payload: body });
    const payload = { ...selection, confirmed: true, expectedMovementContext: context };
    expect((await deleteCopy({ ...payload, label: '/tmp/' + selection.label })).statusCode).toBe(400);
    expect((await deleteCopy({ ...payload, confirmed: false })).statusCode).toBe(400);
    expect((await deleteCopy({ ...payload, expectedMovementContext: 'e'.repeat(64) })).statusCode).toBe(409);
    expect(remove).not.toHaveBeenCalled();
    expect((await deleteCopy(payload)).statusCode).toBe(204);
    expect(remove).toHaveBeenCalledExactlyOnceWith(selection);
  } finally { await app.close(); }
});
