import { mkdtemp, mkdir, copyFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runOfflineBudgetMonthChild } from '../../../scripts/budget-month-acceptance-child.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture(childSource: string) {
  const root = await mkdtemp(join(tmpdir(), 'pb-budget-stdio-'));
  roots.push(root);
  const scripts = join(root, 'scripts');
  const parent = join(root, 'acceptance');
  await mkdir(scripts, { mode: 0o700 }); await mkdir(parent, { mode: 0o700 });
  const disposable = await mkdtemp(join(parent, 'budget-month-'));
  await copyFile(fileURLToPath(new URL('../../../scripts/deny-network-budget-month-synthetic.py', import.meta.url)), join(scripts, 'deny-network-budget-month-synthetic.py'));
  await writeFile(join(scripts, 'budget-month-offline-fixture.mjs'), childSource, { mode: 0o600 });
  const run = () => runOfflineBudgetMonthChild(root, disposable, 'envelope', 'synthetic-only');
  const assertClean = async () => { expect(await readdir(parent)).toEqual([disposable.split('/').at(-1)]); };
  return { run, assertClean };
}

describe.skipIf(process.platform !== 'linux')('offline budget acceptance process transport', () => {
  it('uses the real network denial guard without a socket-backed stdio carrier', async () => {
    const { run, assertClean } = await fixture(`
      import assert from 'node:assert/strict';
      import { readdir } from 'node:fs/promises';
      import { fstatSync } from 'node:fs';
      import { createServer } from 'node:net';
      assert.deepEqual(await readdir(process.argv[2]), []);
      assert([1, 2].every(fd => { const info = fstatSync(fd); return info.isFile() && (info.mode & 0o777) === 0o600; }));
      await new Promise((resolve, reject) => {
        const server = createServer();
        server.once('error', error => error.code === 'EPERM' ? resolve() : reject(error));
        server.once('listening', () => { server.close(); reject(new Error('unexpected network capability')); });
        server.listen(0, '127.0.0.1');
      });
      console.log('PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: ' + process.argv[3]);
      console.log('PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: ' + process.argv[3]);
    `);
    await expect(run()).resolves.toBeUndefined();
    await assertClean();
  });
  it.each(['', 'PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: tracking'])('requires the exact category proof marker: %s', async categoryMarker => {
    const { run, assertClean } = await fixture(`
      console.log('PB_BUDGET_MONTH_STAGE: monthly-readback');
      console.log('PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: envelope');
      console.log(${JSON.stringify(categoryMarker)});
    `);
    await expect(run()).rejects.toMatchObject({ stage: 'monthly-readback' });
    await assertClean();
  });
  it('reports only fixed stages after an unsuccessful child even when it printed a success marker', async () => {
    const { run, assertClean } = await fixture(`
      console.log('PB_BUDGET_MONTH_STAGE: sdk-initialized');
      console.log('PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: envelope');
      console.log('PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: envelope');
      console.error('private synthetic diagnostic');
      process.exitCode = 1;
    `);
    await expect(run()).rejects.toMatchObject({ stage: 'sdk-initialized', message: 'Offline synthetic budget acceptance failed at sdk-initialized.' });
    await assertClean();
  });
  it('refuses oversized output rather than reading or returning its text', async () => {
    const { run, assertClean } = await fixture(`
      console.log('PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: envelope');
      console.log('PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: envelope');
      console.error('x'.repeat(1024 * 1024));
    `);
    await expect(run()).rejects.toMatchObject({ stage: 'capture' });
    await assertClean();
  });
});
