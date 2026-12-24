import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertAcceptanceDirectory, assertAcceptancePathShape } from '../../../scripts/hardened-candidate-fixture.js';

const root = '/synthetic/workspace';
const temporaryPaths: string[] = [];
afterEach(async () => {
  for (const path of temporaryPaths.splice(0)) await rm(path, { recursive: true, force: true });
});

describe.skipIf(process.platform !== 'linux')('hardened synthetic acceptance fixture', () => {
  it('rejects missing, external, nested, or redirected SDK paths before disk access', () => {
    const temp = '/runner/temp';
    const fixture = temp + '/actual-candidate-state.fixture/acceptance';
    expect(assertAcceptancePathShape({ RUNNER_TEMP: temp, ACTUAL_ACCEPTANCE_DIR: fixture }, root)).toBe(fixture);
    for (const path of ['', '/outside/actual-candidate-state.fixture/acceptance', fixture + '/nested', temp + '/state/acceptance']) {
      expect(() => assertAcceptancePathShape({ RUNNER_TEMP: temp, ACTUAL_ACCEPTANCE_DIR: path }, root)).toThrow(/disposable runner fixture/u);
    }
    expect(() => assertAcceptancePathShape({
      RUNNER_TEMP: temp, ACTUAL_ACCEPTANCE_DIR: fixture, ACTUAL_API_PACKAGE_DIR: '/other/sdk',
    }, root)).toThrow(/pinned workspace SDK/u);
  });

  async function fixture() {
    const temp = await mkdtemp(join(tmpdir(), 'pb-fixture-check-'));
    temporaryPaths.push(temp);
    const parent = join(temp, 'actual-candidate-state.fixture');
    await mkdir(parent, { mode: 0o700 });
    const directory = join(parent, 'acceptance');
    await mkdir(directory, { mode: 0o700 });
    const env = { RUNNER_TEMP: temp, ACTUAL_ACCEPTANCE_DIR: directory };
    return { temp, directory, env };
  }

  it('accepts a real disposable directory with ordinary synthetic cache entries', async () => {
    const { directory, env } = await fixture();
    await writeFile(join(directory, 'fixture.json'), '{}', { mode: 0o600 });
    await mkdir(join(directory, 'cache'), { mode: 0o700 });
    await expect(assertAcceptanceDirectory(env, root)).resolves.toBe(directory);
  });

  it('rejects a symlinked fixture directory or direct cache entry', async () => {
    const { temp, directory, env } = await fixture();
    const outside = join(temp, 'outside');
    await mkdir(outside, { mode: 0o700 });
    await symlink(outside, join(directory, 'redirected-cache'));
    await expect(assertAcceptanceDirectory(env, root)).rejects.toThrow(/Unexpected synthetic acceptance fixture entry/u);
    await rm(directory, { recursive: true });
    await symlink(outside, directory);
    await expect(assertAcceptanceDirectory(env, root)).rejects.toThrow(/real runner-owned/u);
  });
});
