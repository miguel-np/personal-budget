import { join, resolve } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { HARDENED_COMMAND, HARDENED_ENTRYPOINT, HARDENED_IMAGE } from '../../../scripts/hardened-candidate-actual-runtime-provenance.js';
import { assertCandidateCliEnvironment, assertInspectedRuntimeContainer, assertLocalDockerContext, buildCandidateDockerArguments, assertRuntimeComposeDocument, assertSyntheticBackupPathShape, assertSyntheticRuntimeEnvironment } from '../../../scripts/hardened-candidate-actual-runtime-preflight.js';

const root = resolve('synthetic-workspace');
const runner = resolve('synthetic-runner');
const directory = join(runner, 'actual-candidate.XAb012');
const env: NodeJS.ProcessEnv = {
  CI: 'true', GITHUB_ACTIONS: 'true', NODE_ENV: 'test',
  GITHUB_WORKSPACE: root, COMPOSE_FILE: join(root, 'infrastructure/actual/compose.synthetic.yaml'),
  COMPOSE_PROJECT_NAME: 'personal-budget-actual-candidate-ci', ACTUAL_IMAGE: HARDENED_IMAGE,
  ACTUAL_CANDIDATE_SCANNED_ID: 'sha256:' + 'a'.repeat(64), ACTUAL_CANDIDATE_ARCHITECTURE: 'amd64',
  ACTUAL_CANDIDATE_USER: '1001:1001', RUNNER_TEMP: runner,
  ACTUAL_SERVER_URL: 'http://127.0.0.1:5006',
  ACTUAL_CANDIDATE_DATA_DIR: directory, ACTUAL_SERVER_DATA_DIR: directory,
};

describe('synthetic hardened runtime admission', () => {
  it('rejects a non-CI invocation before inspecting local configuration and refuses a local .env', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'hardened-candidate-cli-'));
    const candidateEnv = { ...env, GITHUB_WORKSPACE: checkout, COMPOSE_FILE: join(checkout, 'infrastructure/actual/compose.synthetic.yaml') };
    try {
      expect(() => assertCandidateCliEnvironment(checkout, {})).toThrow(/approved hardened runtime/);
      expect(() => assertCandidateCliEnvironment(checkout, candidateEnv)).not.toThrow();
      await writeFile(join(checkout, '.env'), 'SYNTHETIC=never-read');
      expect(() => assertCandidateCliEnvironment(checkout, candidateEnv)).toThrow(/without a local .env/);
    } finally { await rm(checkout, { recursive: true, force: true }); }
  });
  it.each([
    { DOCKER_HOST: 'tcp://external.example:2375' },
    { DOCKER_CONTEXT: 'remote' }, { DOCKER_DEFAULT_PLATFORM: 'linux/arm64' },
    { DOCKER_CONFIG: '/other/docker' }, { DOCKER_TLS_VERIFY: '1' },
    { COMPOSE_ENV_FILES: '/other/.env' }, { COMPOSE_PROFILES: 'unexpected' },
    { COMPOSE_PATH_SEPARATOR: ':' }, { COMPOSE_DISABLE_ENV_FILE: '1' },
    { DOCKER_HOST: '' },
  ])('refuses unexpected Docker and Compose overrides before local inspection', (override) => {
    expect(() => assertSyntheticRuntimeEnvironment({ ...env, ...override }, root, directory))
      .toThrow(/Unexpected Docker or Compose environment override/);
    expect(() => assertCandidateCliEnvironment(root, { ...env, ...override }))
      .toThrow(/Unexpected Docker or Compose environment override/);
  });
  it('requires the default local Unix socket and rejects remote or alternate contexts', () => {
    expect(() => assertLocalDockerContext('default\n', 'unix:///var/run/docker.sock\n')).not.toThrow();
    for (const [context, endpoint] of [
      ['remote', 'unix:///var/run/docker.sock'],
      ['default', 'tcp://external.example:2375'],
      ['default', 'ssh://other-machine'], ['default', 'unix:///run/user/1001/docker.sock'],
      ['default', 'npipe:////./pipe/docker_engine'], ['default', ''],
    ]) expect(() => assertLocalDockerContext(context!, endpoint!)).toThrow(/default local Docker socket/);
  });
  it('forces the default context and explicit isolated Compose file and project', () => {
    expect(buildCandidateDockerArguments(root, ['compose', 'ps', 'actual'])).toEqual([
      '--context', 'default', 'compose', '--file', join(root, 'infrastructure/actual/compose.synthetic.yaml'),
      '--project-name', 'personal-budget-actual-candidate-ci', 'ps', 'actual',
    ]);
    expect(buildCandidateDockerArguments(root, ['image', 'inspect', HARDENED_IMAGE]))
      .toEqual(['--context', 'default', 'image', 'inspect', HARDENED_IMAGE]);
  });
  it('accepts only the exact disposable synthetic contract', () => {
    const runtime = assertSyntheticRuntimeEnvironment(env, root, directory);
    expect(runtime.identity).toEqual({ variant: 'hardened', version: '26.12.0', imageId: env.ACTUAL_CANDIDATE_SCANNED_ID, platform: 'linux/amd64' });
    expect(runtime.synthetic).toBe(true);
    expect(() => assertSyntheticRuntimeEnvironment({}, root, directory)).toThrow(/approved hardened runtime/);
  });
  it.each([
    { CI: 'false' }, { NODE_ENV: 'production' }, { GITHUB_ACTIONS: 'false' },
    { COMPOSE_FILE: join(root, 'compose.yaml') }, { COMPOSE_PROJECT_NAME: 'default' },
    { ACTUAL_IMAGE: 'actualbudget/actual-server:26.12.0' },
    { ACTUAL_IMAGE: 'actualbudget/actual-server:26.10.0' }, { ACTUAL_CANDIDATE_USER: '0:0' },
    { ACTUAL_SERVER_URL: 'https://external.example' }, { ACTUAL_CANDIDATE_ARCHITECTURE: '386' }, { ACTUAL_CANDIDATE_SCANNED_ID: 'sha256:abc' },
    { ACTUAL_SERVER_DATA_DIR: join(runner, 'actual-candidate.Other') },
  ])('rejects altered admission context', (value) => {
    expect(() => assertSyntheticRuntimeEnvironment({ ...env, ...value }, root, directory)).toThrow();
  });
  it('rejects nested data paths outside the exact disposable directory', () => {
    const nested = join(directory, 'other');
    expect(() => assertSyntheticRuntimeEnvironment({ ...env, ACTUAL_CANDIDATE_DATA_DIR: nested, ACTUAL_SERVER_DATA_DIR: nested }, root, nested)).toThrow(/disposable runner directory/);
  });
  it('requires all state, backup and key paths to belong to disposable runner directories', () => {
    const stateRoot = join(runner, 'actual-candidate-state.Abc012');
    const archiveRoot = join(runner, 'actual-candidate-state.Def345');
    const paths = { legacyData: join(stateRoot, 'legacy'), appState: join(stateRoot, 'state'),
      backupDirectory: join(archiveRoot, 'backups'), keyFile: join(archiveRoot, 'backup-key.bin') };
    const configured = { ...env, ACTUAL_DATA_DIR: paths.legacyData, APP_STATE_DIR: paths.appState,
      BACKUP_DIR: paths.backupDirectory, BACKUP_ENCRYPTION_KEY_FILE: paths.keyFile };
    expect(() => assertSyntheticBackupPathShape(configured, paths)).not.toThrow();
    const outside = join(root, 'state');
    expect(() => assertSyntheticBackupPathShape({ ...configured, APP_STATE_DIR: outside }, { ...paths, appState: outside }))
      .toThrow(/disposable runner state directories/);
    const wrongKey = join(stateRoot, 'backup-key.bin');
    expect(() => assertSyntheticBackupPathShape({ ...configured, BACKUP_ENCRYPTION_KEY_FILE: wrongKey }, { ...paths, keyFile: wrongKey }))
      .toThrow(/ownership paths do not match/);
  });
  it('rejects an altered Compose service even with the expected tag', () => {
    const runtime = assertSyntheticRuntimeEnvironment(env, root, directory);
    const service = {
      image: HARDENED_IMAGE, platform: 'linux/amd64', pull_policy: 'never', container_name: runtime.containerName,
      user: runtime.user, read_only: true, cap_drop: ['ALL'],
      volumes: [{ type: 'bind', source: directory, target: '/data', bind: { create_host_path: false } }],
      ports: [{ target: 5006, published: '5006', host_ip: '127.0.0.1', protocol: 'tcp' }],
    };
    expect(() => assertRuntimeComposeDocument({ services: { actual: service } }, runtime, directory)).not.toThrow();
    const mount = { type: 'bind', source: directory, target: '/data' };
    const omitted = { services: { actual: { ...service, volumes: [mount] } } };
    expect(() => assertRuntimeComposeDocument(omitted, runtime, directory)).toThrow(/does not match/);
    expect(() => assertRuntimeComposeDocument(omitted, runtime, directory, true)).not.toThrow();
    expect(() => assertRuntimeComposeDocument({ services: { actual: { ...service, volumes: [{ ...mount, bind: {} }] } } }, runtime, directory, true)).not.toThrow();
    for (const bind of [null, { create_host_path: true }, { create_host_path: null }]) {
      expect(() => assertRuntimeComposeDocument({ services: { actual: { ...service, volumes: [{ ...mount, bind }] } } }, runtime, directory, true))
        .toThrow(/does not match/);
    }
    for (const change of [
      { build: { context: './infrastructure/actual/runtime' } }, { pull_policy: 'build' },
      { entrypoint: ['node'] }, { command: ['other.js'] }, { platform: 'linux/arm64' },
      { read_only: false }, { user: '0:0' }, { cap_drop: [] },
      { volumes: [{ type: 'bind', source: runner, target: '/data' }] },
      { ports: [{ target: 5006, published: '5006', host_ip: '0.0.0.0', protocol: 'tcp' }] },
    ]) expect(() => assertRuntimeComposeDocument({ services: { actual: { ...service, ...change } } }, runtime, directory)).toThrow(/does not match/);
  });
  it('rejects a stopped or mismatched container and checks hardening configuration', () => {
    const runtime = assertSyntheticRuntimeEnvironment(env, root, directory);
    const fields = [runtime.identity.imageId, 'true', runtime.user, '/' + runtime.containerName, 'bind:' + directory,
      'true', '["ALL"]', 'null', '["no-new-privileges:true"]', HARDENED_ENTRYPOINT, HARDENED_COMMAND];
    expect(() => assertInspectedRuntimeContainer(fields.join('|'), runtime, directory, 'running')).not.toThrow();
    expect(() => assertInspectedRuntimeContainer(fields.join('|'), runtime, directory, 'stopped-or-absent')).toThrow(/does not match/);
    for (const [index, value] of [[0, 'sha256:' + 'b'.repeat(64)], [1, 'false'], [2, '0:0'], [4, 'bind:' + runner], [5, 'false'], [6, '[]'], [7, '["DAC_OVERRIDE"]'], [8, '[]'], [9, '["node"]'], [10, '["other.js"]']] as const) {
      const altered = [...fields];
      altered[index] = value;
      expect(() => assertInspectedRuntimeContainer(altered.join('|'), runtime, directory, 'running')).toThrow(/does not match/);
    }
  });
});
