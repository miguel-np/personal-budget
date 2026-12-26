import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFreshPreparationRecord, verifyFreshInitializationAdmission, recordFreshAttempt, recordFreshCompletion, assertFreshInitializationComplete } from '../../../scripts/actual-fresh-initialization.js';
import { enrollment, hardenedPaths, parseApprovedRuntimePolicy, selectApprovedRuntime } from '../../../scripts/actual-runtime-preflight.js';
import type { ApprovedLocalConfig } from '../../../scripts/actual-runtime-preflight.js';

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
  const root = await mkdtemp(join(tmpdir(), 'pb-fresh-actual-'));
  roots.push(root);
  const paths = hardenedPaths(root);
  await mkdir(join(root, '.local'), { mode: 0o700 });
  await mkdir(paths.hardenedRoot, { mode: 0o700 });
  for (const dir of [paths.dataDirectory, paths.legacyData, paths.appState, paths.backupDirectory]) await mkdir(dir, { mode: 0o700 });
  await writeFile(join(paths.hardenedRoot, '.prepared-runtime.json'), JSON.stringify(enrollment(runtime)), { mode: 0o600 });
  const config: ApprovedLocalConfig = { runtime, ...paths, values: { ACTUAL_SERVER_PASSWORD: password } };
  await writeFile(join(root, '.env'), 'ACTUAL_SERVER_PASSWORD=' + password + '\n', { mode: 0o600 });
  const prepared = await createFreshPreparationRecord(root, runtime, password);
  await writeFile(join(paths.hardenedRoot, '.runtime-operation.lock'), '{}', { mode: 0o600 });
  return { root, paths, config, prepared };
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true }))); });

describe.skipIf(process.platform !== 'linux')('fresh-only local admission', () => {
  it('requires exact prepared marker and empty data, persists attempt before start and completion', async () => {
    const f = await fixture();
    await expect(assertFreshInitializationComplete(f.root, f.config, {})).rejects.toThrow();
    const admission = await verifyFreshInitializationAdmission(f.root, f.config, {});
    expect(admission.password).toBe(password);
    expect(admission.id).toBe(f.prepared.id);
    await recordFreshAttempt(f.root, admission);
    await expect(verifyFreshInitializationAdmission(f.root, f.config, {})).rejects.toThrow();
    await expect(assertFreshInitializationComplete(f.root, f.config, {})).rejects.toThrow();
    await recordFreshCompletion(f.root, admission);
    await expect(assertFreshInitializationComplete(f.root, f.config, {})).resolves.toBeUndefined();
    // A completed marker must not block reading an explicitly restored original credential.
    const restored = { ...f.config, values: { ACTUAL_SERVER_PASSWORD: 'restored-synthetic-password' } };
    await expect(assertFreshInitializationComplete(f.root, restored, {})).resolves.toBeUndefined();
    await expect(assertFreshInitializationComplete(f.root, restored, { ACTUAL_SERVER_PASSWORD: password })).rejects.toThrow();
    await expect(verifyFreshInitializationAdmission(f.root, f.config, {})).rejects.toThrow();
    for (const name of (await readdir(f.paths.hardenedRoot)).filter(name => name.startsWith('.fresh-'))) {
      expect((await stat(join(f.paths.hardenedRoot, name))).mode & 0o777).toBe(0o600);
      expect(await readFile(join(f.paths.hardenedRoot, name), 'utf8')).not.toContain(password);
    }
  });

  it.each(['dataDirectory', 'legacyData', 'appState', 'backupDirectory'] as const)('rejects original data in %s without writing attempt', async dir => {
    const f = await fixture();
    await writeFile(join(f.paths[dir], 'keep'), 'synthetic');
    await expect(verifyFreshInitializationAdmission(f.root, f.config, {})).rejects.toThrow();
    expect(await readFile(join(f.paths[dir], 'keep'), 'utf8')).toBe('synthetic');
  });

  it('rejects inherited password mismatch, altered env, prior key and unexpected markers', async () => {
    const f = await fixture();
    await expect(verifyFreshInitializationAdmission(f.root, f.config, { ACTUAL_SERVER_PASSWORD: 'different' })).rejects.toThrow();
    await expect(verifyFreshInitializationAdmission(f.root, f.config, { NODE_DEBUG: 'http' })).rejects.toThrow(/depuración/);
    await writeFile(join(f.root, '.env'), 'ACTUAL_SERVER_PASSWORD=' + password + '\nACTUAL_SERVER_PASSWORD=other\n');
    await expect(verifyFreshInitializationAdmission(f.root, f.config, {})).rejects.toThrow();
    await writeFile(join(f.root, '.env'), 'ACTUAL_SERVER_PASSWORD=' + password + '\n');
    await writeFile(f.paths.keyFile, 'key');
    await expect(verifyFreshInitializationAdmission(f.root, f.config, {})).rejects.toThrow();
  });
});
