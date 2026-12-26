import type * as ChildProcesses from 'node:child_process';
import type * as Net from 'node:net';
import type * as RuntimePreflight from '../../../scripts/actual-runtime-preflight.js';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runApprovedDevApi } from '../../../scripts/dev-api-approved.js';
import { createFreshPreparationRecord, recordFreshAttempt, recordFreshCompletion } from '../../../scripts/actual-fresh-initialization.js';
import { hardenedPaths, parseApprovedRuntimePolicy, selectApprovedRuntime } from '../../../scripts/actual-runtime-preflight.js';

const preflight = vi.hoisted(() => ({ readApprovedLocalConfig: vi.fn(), assertApprovedRuntime: vi.fn(), assertRuntimeContainer: vi.fn() }));
const io = vi.hoisted(() => ({ spawn: vi.fn(), connect: vi.fn() }));
vi.mock('../../../scripts/actual-runtime-preflight.js', async importOriginal => ({
  ...await importOriginal<typeof RuntimePreflight>(), ...preflight,
}));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof ChildProcesses>();
  const { EventEmitter } = await import('node:events');
  return { ...actual, spawn: (...args: unknown[]) => {
    io.spawn(...args);
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
    queueMicrotask(() => child.emit('close', 0));
    return child;
  } };
});
vi.mock('node:net', async importOriginal => {
  const actual = await importOriginal<typeof Net>();
  const { EventEmitter } = await import('node:events');
  return { ...actual, createConnection: (...args: unknown[]) => {
    io.connect(...args);
    const socket = Object.assign(new EventEmitter(), { destroy: vi.fn(), setTimeout: vi.fn() });
    queueMicrotask(() => socket.emit('error', Object.assign(new Error('synthetic refused connection'), { code: 'ECONNREFUSED' })));
    return socket;
  } };
});

const policy = parseApprovedRuntimePolicy({
  schemaVersion: 1, actualVersion: '26.12.0', sourceCommit: 'a'.repeat(40),
  reference: 'ghcr.io/miguel-np/personal-budget-actual@sha256:' + 'b'.repeat(64),
  composeSha256: 'c'.repeat(64),
  platforms: { 'linux/amd64': { imageId: 'sha256:' + 'd'.repeat(64), manifestDigest: 'sha256:' + 'e'.repeat(64) } },
});
const runtime = selectApprovedRuntime(policy, 'linux/amd64', '1000:1000');
const roots: string[] = [];
const password = 'a'.repeat(64);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-dev-fresh-guard-'));
  roots.push(root);
  const paths = hardenedPaths(root);
  await mkdir(join(root, '.local'), { mode: 0o700 });
  await mkdir(paths.hardenedRoot, { mode: 0o700 });
  const config = { runtime, ...paths, values: { ACTUAL_SERVER_PASSWORD: password } };
  preflight.readApprovedLocalConfig.mockResolvedValue(config);
  preflight.assertApprovedRuntime.mockResolvedValue(runtime);
  preflight.assertRuntimeContainer.mockResolvedValue(undefined);
  vi.stubEnv('ACTUAL_SERVER_PASSWORD', undefined);
  return { root, paths, config };
}
afterEach(async () => {
  vi.clearAllMocks(); vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })));
});

function expectNoStartup() {
  expect(preflight.assertApprovedRuntime).not.toHaveBeenCalled();
  expect(preflight.assertRuntimeContainer).not.toHaveBeenCalled();
  expect(io.connect).not.toHaveBeenCalled();
  expect(io.spawn).not.toHaveBeenCalled();
}

describe.skipIf(process.platform !== 'linux')('approved development and built API first-init guard', () => {
  it.each([false, true])('rejects prepared or attempted incomplete marker before inspection and spawn (built=%s)', async built => {
    const f = await fixture();
    const prepared = await createFreshPreparationRecord(f.root, runtime, password);
    await expect(runApprovedDevApi(f.root, built)).rejects.toThrow(/primera instalación no se ha verificado/);
    expectNoStartup();
    await recordFreshAttempt(f.root, { id: prepared.id, password });
    await expect(runApprovedDevApi(f.root, built)).rejects.toThrow(/primera instalación no se ha verificado/);
    expectNoStartup();
    await expect(lstat(join(f.paths.hardenedRoot, '.runtime-operation.lock'))).rejects.toThrow(/ENOENT/);
  });

  it('rejects a corrupt marker or orphan completion without inspecting or spawning', async () => {
    const f = await fixture();
    const path = join(f.paths.hardenedRoot, '.fresh-actual-prepared.json');
    await writeFile(path, 'malformed', { mode: 0o600 });
    await expect(runApprovedDevApi(f.root, false)).rejects.toThrow();
    expectNoStartup();
    await rm(path);
    await writeFile(join(f.paths.hardenedRoot, '.fresh-actual-completed.json'), JSON.stringify({ version: 1, id: '00000000-0000-4000-8000-000000000001' }), { mode: 0o600 });
    await expect(runApprovedDevApi(f.root, true)).rejects.toThrow();
    expectNoStartup();
  });

  it('preserves ordinary approved startup and completed marker with explicitly restored credential', async () => {
    const f = await fixture();
    await expect(runApprovedDevApi(f.root, false)).resolves.toBe(0);
    expect(preflight.assertRuntimeContainer).toHaveBeenCalledWith(f.root, runtime, f.paths.dataDirectory, 'running');
    expect(io.spawn).toHaveBeenCalledTimes(1);
    const prepared = await createFreshPreparationRecord(f.root, runtime, password);
    await recordFreshAttempt(f.root, { id: prepared.id, password });
    await recordFreshCompletion(f.root, { id: prepared.id, password });
    f.config.values.ACTUAL_SERVER_PASSWORD = 'restored-synthetic-password';
    await expect(runApprovedDevApi(f.root, true)).resolves.toBe(0);
    expect(io.spawn).toHaveBeenCalledTimes(2);
    vi.clearAllMocks();
    vi.stubEnv('ACTUAL_SERVER_PASSWORD', 'wrong-synthetic-password');
    await expect(runApprovedDevApi(f.root, true)).rejects.toThrow(/credencial exportada/);
    expectNoStartup();
  });
});
