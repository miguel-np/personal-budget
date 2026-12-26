import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareHardenedSetup, renderHardenedEnvironment } from '../../../scripts/setup-hardened-actual.js';
import { enrollment, hardenedPaths, parseApprovedRuntimePolicy, selectApprovedRuntime } from '../../../scripts/actual-runtime-preflight.js';
import type { ApprovedLocalConfig } from '../../../scripts/actual-runtime-preflight.js';

const template = await readFile(resolve('.env.example'), 'utf8');
const roots: string[] = [];
const policy = parseApprovedRuntimePolicy({
  schemaVersion: 1, actualVersion: '26.12.0', sourceCommit: 'a'.repeat(40),
  reference: 'ghcr.io/miguel-np/personal-budget-actual@sha256:' + 'b'.repeat(64),
  composeSha256: 'c'.repeat(64),
  platforms: { 'linux/amd64': { imageId: 'sha256:' + 'd'.repeat(64), manifestDigest: 'sha256:' + 'e'.repeat(64) } },
});
const runtime = selectApprovedRuntime(policy, 'linux/amd64', '1000:1000');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-approved-setup-'));
  roots.push(root);
  await writeFile(join(root, '.env.example'), template);
  const paths = hardenedPaths(root);
  const config: ApprovedLocalConfig = { runtime, ...paths, values: {} };
  const deps = {
    resolveRuntime: vi.fn(async () => runtime),
    readConfig: vi.fn(async () => config),
    assertPrepared: vi.fn(async () => undefined),
    assertPaths: vi.fn(async () => undefined),
    assertData: vi.fn(async () => undefined),
    existing: vi.fn(async (): Promise<string | null> => null),
    inspect: vi.fn(async (): Promise<'absent' | 'running' | 'stopped'> => 'absent'),
    pull: vi.fn(async () => undefined),
    assertRuntime: vi.fn(async () => runtime),
  };
  return { root, paths, deps };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('approved setup admission', () => {
  it('requires an immutable published reference and native platform identities', () => {
    expect(() => parseApprovedRuntimePolicy({ ...policy, reference: 'APPROVED_HARDENED_REFERENCE' })).toThrow(/immutable/);
    expect(() => selectApprovedRuntime(policy, 'linux/arm64', '1000:1000')).toThrow(/not approved/);
    expect(() => selectApprovedRuntime(policy, 'linux/amd64', '0:0')).toThrow(/not approved/);
  });
  it('renders only the two approved runtime template fields', () => {
    const rendered = renderHardenedEnvironment(template, '/fixture', runtime);
    expect(rendered).toContain('ACTUAL_RUNTIME_PLATFORM=linux/amd64');
    expect(rendered).toContain('ACTUAL_RUNTIME_USER=1000:1000');
    expect(() => renderHardenedEnvironment(template + '\nACTUAL_IMAGE=legacy-fixture\n', '/fixture', runtime)).toThrow(/not the approved/);
    expect(() => renderHardenedEnvironment(template.replace('ACTUAL_DATA_DIR=./.local/hardened/actual-api', 'ACTUAL_DATA_DIR=.\\.local\\hardened\\actual-api'), '/fixture', runtime)).toThrow(/not the approved/);
    expect(() => renderHardenedEnvironment(template.replace('ACTUAL_RUNTIME_USER=', 'ACTUAL_RUNTIME_USER=0:0'), '/fixture', runtime)).toThrow(/template/);
  });
});

describe.skipIf(process.platform !== 'linux')('approved setup on a disposable directory', () => {
  it('prepares only after a validated pull, keeps private files, and never starts a service', async () => {
    const { root, paths, deps } = await fixture();
    deps.pull.mockImplementationOnce(async () => { expect(await readdir(root)).toEqual(['.env.example']); });
    expect(await prepareHardenedSetup(root, deps)).toBe('prepared');
    expect((await stat(join(root, '.env'))).mode & 0o777).toBe(0o600);
    expect((await stat(paths.hardenedRoot)).mode & 0o777).toBe(0o700);
    expect(JSON.parse(await readFile(join(paths.hardenedRoot, '.prepared-runtime.json'), 'utf8'))).toEqual(enrollment(runtime));
    for (const dir of [paths.dataDirectory, paths.legacyData, paths.appState, paths.backupDirectory]) expect(await readdir(dir)).toEqual([]);
    const previous = await readFile(join(root, '.env'), 'utf8');
    expect(await prepareHardenedSetup(root, deps)).toBe('preserved');
    expect(await readFile(join(root, '.env'), 'utf8')).toBe(previous);
  });

  it('refuses setup of an existing approved installation while a runtime owner marker is unresolved', async () => {
    const {root,paths,deps}=await fixture();
    await prepareHardenedSetup(root,deps);
    const previous=await readFile(join(root,'.env'),'utf8');
    const marker=join(paths.hardenedRoot,'.runtime-owner.json');
    await writeFile(marker,'synthetic unresolved owner',{mode:0o600});
    deps.pull.mockClear();
    await expect(prepareHardenedSetup(root,deps)).rejects.toThrow(/owner/i);
    expect(deps.pull).not.toHaveBeenCalled();
    expect(await readFile(marker,'utf8')).toBe('synthetic unresolved owner');
    expect(await readFile(join(root,'.env'),'utf8')).toBe(previous);
  });

  it('keeps old local files intact and does not pull an image', async () => {
    const { root, deps } = await fixture();
    await mkdir(join(root, '.local'), { mode: 0o700 });
    await writeFile(join(root, '.local', 'legacy-fixture'), 'keep');
    await expect(prepareHardenedSetup(root, deps)).rejects.toThrow(/previous local installation/);
    expect(await readFile(join(root, '.local', 'legacy-fixture'), 'utf8')).toBe('keep');
    expect(deps.pull).not.toHaveBeenCalled();
    await writeFile(join(root, '.env'), 'ACTUAL_IMAGE=legacy-fixture\n');
    deps.readConfig.mockRejectedValueOnce(new Error('not the approved hardened installation'));
    await expect(prepareHardenedSetup(root, deps)).rejects.toThrow(/not the approved/);
    expect(await readFile(join(root, '.env'), 'utf8')).toBe('ACTUAL_IMAGE=legacy-fixture\n');
    expect(deps.pull).not.toHaveBeenCalled();
  });

  it('rejects a symbolic local directory without following it', async () => {
    const { root, deps } = await fixture();
    const target = await mkdtemp(join(tmpdir(), 'pb-other-'));
    roots.push(target);
    await writeFile(join(target, 'untouched'), 'keep');
    await symlink(target, join(root, '.local'));
    await expect(prepareHardenedSetup(root, deps)).rejects.toThrow(/not a private regular directory/);
    expect(await readFile(join(target, 'untouched'), 'utf8')).toBe('keep');
    expect(deps.pull).not.toHaveBeenCalled();
  });

  it('does not prepare or overwrite anything if the image pull fails or an existing container is found', async () => {
    const { root, deps } = await fixture();
    deps.existing.mockResolvedValueOnce('f'.repeat(64));
    await expect(prepareHardenedSetup(root, deps)).rejects.toThrow(/existing Actual container/);
    expect(deps.pull).not.toHaveBeenCalled();
    deps.pull.mockRejectedValueOnce(new Error('image identity differs'));
    await expect(prepareHardenedSetup(root, deps)).rejects.toThrow(/image identity differs/);
    expect(await readdir(root)).toEqual(['.env.example']);
  });

  it('resumes only a previously enrolled, still-empty prepared layout', async () => {
    const { root, paths, deps } = await fixture();
    await prepareHardenedSetup(root, deps);
    await rm(join(root, '.env'));
    expect(await prepareHardenedSetup(root, deps)).toBe('prepared');
    await rm(join(root, '.env'));
    await writeFile(join(paths.dataDirectory, 'untouched'), 'keep');
    deps.pull.mockClear();
    await expect(prepareHardenedSetup(root, deps)).rejects.toThrow(/Existing data/);
    expect(await readFile(join(paths.dataDirectory, 'untouched'), 'utf8')).toBe('keep');
    expect(deps.pull).not.toHaveBeenCalled();
  });
});

describe.skipIf(process.platform !== 'linux')('explicit preparation for first initialization', () => {
  it('creates new unique private credentials and never re-enrolls existing .env', async () => {
    vi.stubEnv('ACTUAL_SERVER_PASSWORD', undefined);
    try {
      const first = await fixture();
      const second = await fixture();
      await prepareHardenedSetup(first.root, first.deps, true);
      await prepareHardenedSetup(second.root, second.deps, true);
      const firstEnv = await readFile(join(first.root, '.env'), 'utf8');
      const secondEnv = await readFile(join(second.root, '.env'), 'utf8');
      const secret = /^ACTUAL_SERVER_PASSWORD=([a-f0-9]{64})$/mu.exec(firstEnv)?.[1];
      expect(secret).toBeDefined();
      expect(secondEnv).not.toContain(secret);
      expect((await stat(join(first.root, '.env'))).mode & 0o777).toBe(0o600);
      const marker = await readFile(join(first.paths.hardenedRoot, '.fresh-actual-prepared.json'), 'utf8');
      expect(marker).not.toContain(secret);
      await expect(prepareHardenedSetup(first.root, first.deps, true)).rejects.toThrow(/Ya existe/);
      expect(await readFile(join(first.root, '.env'), 'utf8')).toBe(firstEnv);
    } finally { vi.unstubAllEnvs(); }
  });

  it('rejects exported credentials, old prepared layout and malformed template without changing files', async () => {
    const f = await fixture();
    vi.stubEnv('ACTUAL_SERVER_PASSWORD', 'exported-synthetic');
    try {
      await expect(prepareHardenedSetup(f.root, f.deps, true)).rejects.toThrow(/contraseña exportada/);
      expect(await readdir(f.root)).toEqual(['.env.example']);
    } finally { vi.unstubAllEnvs(); }
    const original = template.replace('ACTUAL_SERVER_PASSWORD=', 'ACTUAL_SERVER_PASSWORD=existing');
    expect(() => renderHardenedEnvironment(original, f.root, runtime, 'a'.repeat(64))).toThrow(/password template/);
    await prepareHardenedSetup(f.root, f.deps);
    await rm(join(f.root, '.env'));
    await expect(prepareHardenedSetup(f.root, f.deps, true)).rejects.toThrow(/instalación nueva/);
  });
});
