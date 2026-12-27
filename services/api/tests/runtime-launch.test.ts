import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRuntimeLaunch, resolveRuntimeLaunchEnvironment } from '../src/runtime-launch.js';

const approved = {
  PERSONAL_BUDGET_RUNTIME_MODE: 'approved', ACTUAL_SERVER_URL: 'http://127.0.0.1:5006',
  ACTUAL_SERVER_DATA_DIR: './.local/hardened/actual-server-data',
  ACTUAL_DATA_DIR: './.local/hardened/actual-api', APP_STATE_DIR: './.local/hardened/app-state',
  APP_HOST: '127.0.0.1', APP_PORT: '3000', ACTUAL_RUNTIME_PLATFORM: 'linux/amd64', ACTUAL_RUNTIME_USER: '1000:1000',
};
describe('API launcher admission', () => {
  it('requires exact approved paths and local enrolled identity, not only a launch marker', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'pb-approved-launch-')));
    try {
      await expect(resolveRuntimeLaunchEnvironment({}, root)).rejects.toThrow(/approved local or development launcher/);
      await expect(resolveRuntimeLaunchEnvironment(approved, root)).rejects.toThrow(/enrollment/);
      await expect(resolveRuntimeLaunchEnvironment({ ...approved, ACTUAL_DATA_DIR: './.local/actual-api' }, root)).rejects.toThrow(/approved local launcher/);
      await expect(resolveRuntimeLaunchEnvironment({ ...approved, ACTUAL_IMAGE: 'legacy-fixture' }, root)).rejects.toThrow(/approved local launcher/);
      await expect(resolveRuntimeLaunchEnvironment({ ...approved, DOCKER_HOST: 'tcp://127.0.0.1:2375' }, root)).rejects.toThrow(/approved local launcher/);
      await expect(resolveRuntimeLaunchEnvironment({ ...approved, ACTUAL_SERVER_URL: 'http://127.0.0.1:5007' }, root)).rejects.toThrow(/approved local launcher/);
      const hardened = join(root, '.local', 'hardened');
      const data = join(hardened, 'actual-server-data');
      const descriptorDir = join(root, 'infrastructure', 'actual');
      await mkdir(data, { recursive: true, mode: 0o700 });
      await mkdir(descriptorDir, { recursive: true, mode: 0o700 });
      const reference = 'ghcr.io/miguel-np/personal-budget-actual@sha256:' + 'a'.repeat(64);
      const sourceCommit = 'b'.repeat(40);
      const imageId = 'sha256:' + 'c'.repeat(64);
      await writeFile(join(descriptorDir, 'approved-runtime.json'), JSON.stringify({
        schemaVersion: 1, actualVersion: '26.12.0', reference, sourceCommit, platforms: { 'linux/amd64': { imageId } },
      }), { mode: 0o600 });
      await writeFile(join(hardened, '.prepared-runtime.json'), JSON.stringify({
        schemaVersion: 1, reference, sourceCommit, imageId, platform: 'linux/amd64', user: '1000:1000',
      }), { mode: 0o600 });
      const marker = join(data, '.personal-budget-hardened-runtime');
      await writeFile(marker, 'personal-budget-actual:26.12.0-hardened\n', { mode: 0o600 });
      await expect(resolveRuntimeLaunchEnvironment(approved, root)).resolves.toEqual(approved);
      const restoreJournal=join(hardened,'.full-restore-journal');
      await writeFile(restoreJournal,'partial synthetic restore',{mode:0o600});
      await expect(resolveRuntimeLaunchEnvironment(approved,root)).rejects.toThrow(/restauración sin confirmar/i);
      await expect(resolveRuntimeLaunch(approved,root)).rejects.toThrow(/restauración sin confirmar/i);
      expect(await readFile(restoreJournal,'utf8')).toBe('partial synthetic restore');
      await rm(restoreJournal);
      const preservedRoot=join(hardened,'.full-restore-preserved-synthetic');
      await mkdir(preservedRoot,{mode:0o700});
      await expect(resolveRuntimeLaunchEnvironment(approved,root)).rejects.toThrow(/restauración sin confirmar/i);
      await rm(preservedRoot,{recursive:true});
      const retainedStage=join(hardened,'.full-restore-review-c0d3d5c1-c734-41aa-b098-0f76e3888c01');
      await mkdir(retainedStage,{mode:0o700});
      await expect(resolveRuntimeLaunchEnvironment(approved,root)).rejects.toThrow(/restauración sin confirmar/i);
      await rm(retainedStage,{recursive:true});
      await expect(resolveRuntimeLaunchEnvironment(approved,root)).resolves.toEqual(approved);
      await mkdir(join(hardened, 'backups'), { mode: 0o700 });
      const launcher = await resolveRuntimeLaunch({ ...approved, BACKUP_DIR: '/untrusted-path' }, root);
      expect(launcher.backupInventory).toBeTypeOf('function');
      const inventory = await launcher.backupInventory!();
      if (process.platform === 'linux' && process.getuid?.() && process.getgid?.()) {
        expect(inventory).toMatchObject({ availability: 'available', complete: true, entries: [], key: 'missing' });
      } else {
        expect(inventory).toMatchObject({ availability: 'unavailable', complete: false, entries: [], key: 'unknown' });
      }
      if (process.platform === 'linux') {
        const id = '00000000-0000-4000-8000-000000000001';
        const preparedPath = join(hardened, '.fresh-actual-prepared.json');
        await writeFile(preparedPath, JSON.stringify({
          version: 1, id, passwordHash: 'd'.repeat(64),
          runtime: { schemaVersion: 1, reference, sourceCommit, imageId, platform: 'linux/amd64', user: '1000:1000' },
        }), { mode: 0o600 });
        await expect(resolveRuntimeLaunchEnvironment(approved, root)).rejects.toThrow(/primera instalación/);
        await expect(resolveRuntimeLaunch(approved, root)).rejects.toThrow(/primera instalación/);
        await writeFile(join(hardened, '.fresh-actual-attempted.json'), JSON.stringify({ version: 1, id }), { mode: 0o600 });
        await expect(resolveRuntimeLaunchEnvironment(approved, root)).rejects.toThrow(/primera instalación/);
        await writeFile(join(hardened, '.fresh-actual-completed.json'), JSON.stringify({ version: 1, id }), { mode: 0o600 });
        await writeFile(join(root, '.env'), 'ACTUAL_SERVER_PASSWORD=restored-synthetic\n', { mode: 0o600 });
        await expect(resolveRuntimeLaunchEnvironment(approved, root)).rejects.toThrow(/credencial/);
        await expect(resolveRuntimeLaunchEnvironment({ ...approved, ACTUAL_SERVER_PASSWORD: 'wrong-synthetic' }, root)).rejects.toThrow(/credencial/);
        const restored = { ...approved, ACTUAL_SERVER_PASSWORD: 'restored-synthetic' };
        await expect(resolveRuntimeLaunchEnvironment(restored, root)).resolves.toEqual(restored);
        await chmod(join(root, '.env'), 0o644);
        await expect(resolveRuntimeLaunchEnvironment(restored, root)).rejects.toThrow(/privado/);
        await rm(join(root, '.env'));
        await expect(resolveRuntimeLaunchEnvironment(restored, root)).rejects.toThrow(/credencial/);
        await writeFile(join(root, '.env'), 'ACTUAL_SERVER_PASSWORD=restored-synthetic\n', { mode: 0o600 });
        await writeFile(preparedPath, 'corrupt', { mode: 0o600 });
        await expect(resolveRuntimeLaunchEnvironment(restored, root)).rejects.toThrow(/primera instalación/);
      }
      await writeFile(marker, 'unknown-fixture\n');
      await expect(resolveRuntimeLaunchEnvironment(approved, root)).rejects.toThrow(/enrollment/);
    } finally { await rm(root, { force: true, recursive: true }); }
  });

  it('keeps lifecycle mode disconnected and strips inherited credentials and providers', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'personal-budget-runtime-lifecycle-')));
    const cache = join(root, 'cache');
    const state = join(root, 'state');
    try {
      await mkdir(cache, { mode: 0o700 });
      await mkdir(state, { mode: 0o700 });
      const isolated = {
        NODE_ENV: 'test', PERSONAL_BUDGET_RUNTIME_MODE: 'isolated', PERSONAL_BUDGET_ISOLATED_ROOT: root,
        ACTUAL_DATA_DIR: cache, APP_STATE_DIR: state, ACTUAL_SERVER_URL: 'http://127.0.0.1:9', APP_HOST: '127.0.0.1', APP_PORT: '3000',
        ACTUAL_SERVER_PASSWORD: 'synthetic-not-used', ACTUAL_BUDGET_ID: 'synthetic-not-used',
        OPENAI_API_KEY: 'synthetic-not-used', APP_ACCESS_TOKEN: 'synthetic-not-used', AI_ENABLED: 'true', WEB_SEARCH_ENABLED: 'true',
      };
      const resolved = await resolveRuntimeLaunchEnvironment(isolated, root);
      expect((await resolveRuntimeLaunch(isolated, root)).backupInventory).toBeUndefined();
      expect(resolved).toEqual({ NODE_ENV: 'test', APP_HOST: '127.0.0.1', APP_PORT: '3000',
        ACTUAL_SERVER_URL: 'http://127.0.0.1:9', ACTUAL_BUDGET_ID: '', ACTUAL_SERVER_PASSWORD: '',
        ACTUAL_DATA_DIR: cache, APP_STATE_DIR: state, AI_ENABLED: 'false', WEB_SEARCH_ENABLED: 'false' });
      await expect(resolveRuntimeLaunchEnvironment({ ...isolated, ACTUAL_SERVER_URL: 'http://127.0.0.1:5006' }, root)).rejects.toThrow(/disconnected/);
      await expect(resolveRuntimeLaunchEnvironment({ ...isolated, APP_STATE_DIR: cache }, root)).rejects.toThrow(/disconnected/);
      if (process.platform !== 'win32') {
        await rm(state, { recursive: true });
        await symlink(cache, state);
        await expect(resolveRuntimeLaunchEnvironment(isolated, root)).rejects.toThrow(/private real fixture directories/);
      }
    } finally { await rm(root, { force: true, recursive: true }); }
  });
});
