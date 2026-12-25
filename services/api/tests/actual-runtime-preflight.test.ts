import { describe, expect, it } from 'vitest';
import { assertInspectedRuntimeContainer, assertLoadedApprovedImage, assertRuntimeComposeDocument, readInspectedRuntimeHealth } from '../../../scripts/actual-runtime-preflight.js';
import type { ValidatedActualRuntime } from '../../../scripts/actual-runtime-preflight.js';

const runtime: ValidatedActualRuntime = {
  identity: { variant: 'hardened', version: '26.12.0', imageId: 'sha256:' + 'a'.repeat(64), platform: 'linux/amd64' },
  image: 'ghcr.io/miguel-np/personal-budget-actual@sha256:' + 'b'.repeat(64),
  manifestDigest: 'sha256:' + 'c'.repeat(64),
  sourceCommit: 'd'.repeat(40),
  user: '1001:1001',
  containerName: 'personal-budget-actual',
  synthetic: false,
};
const dataDirectory = '/synthetic/.local/hardened/actual-server-data';
const environment = ['PATH=/usr/local/bin:/usr/bin', 'NODE_ENV=production'];
const entrypoint = ['/usr/local/bin/node', '/usr/local/lib/personal-budget/actual-entrypoint.mjs'];

function imageFixture() {
  return [{
    Id: runtime.identity.imageId, Os: 'linux', Architecture: 'amd64', RepoDigests: [runtime.image],
    Config: {
      User: '1000:1000', Entrypoint: entrypoint, Cmd: ['app.js'], Env: environment, WorkingDir: '/app',
      Labels: {
        'org.opencontainers.image.version': '26.12.0',
        'org.opencontainers.image.source': 'https://github.com/miguel-np/personal-budget',
        'org.opencontainers.image.revision': runtime.sourceCommit,
      },
    },
  }];
}

function containerFixture() {
  return {
    Image: runtime.identity.imageId, Name: '/personal-budget-actual',
    Config: { Image: runtime.image, User: runtime.user, Entrypoint: entrypoint, Cmd: ['app.js'],
      Env: [...environment].reverse(), WorkingDir: '/app',
      Healthcheck: { Test: ['CMD', 'node', '-e',
        "fetch('http://127.0.0.1:5006/').then((r)=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"],
        Interval: 10_000_000_000, Timeout: 5_000_000_000, Retries: 6, StartPeriod: 30_000_000_000 } },
    HostConfig: {
      ReadonlyRootfs: true, Privileged: false, RestartPolicy: { Name: 'no' },
      CapDrop: ['ALL'], CapAdd: null, SecurityOpt: ['no-new-privileges:true'],
      PortBindings: { '5006/tcp': [{ HostIp: '127.0.0.1', HostPort: '5006' }] },
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,nodev,size=64m' },
      Init: true, Memory: 1073741824, NanoCpus: 2000000000, PidsLimit: 512,
      NetworkMode: 'personal-budget-hardened_default', PidMode: '', IpcMode: 'private', UTSMode: '',
      PublishAllPorts: false, GroupAdd: null, Devices: [], DeviceRequests: null, DeviceCgroupRules: null, VolumesFrom: null,
    },
    Mounts: [{ Type: 'bind', Source: dataDirectory, Destination: '/data', RW: true, Propagation: 'rprivate' }],
    State: { Running: false },
  };
}

function check(container: unknown) {
  return assertInspectedRuntimeContainer([container], runtime, dataDirectory, assertLoadedApprovedImage(imageFixture(), runtime));
}

describe('approved Actual container execution identity', () => {
  it('accepts only the approved image configuration with expected local isolation', () => {
    const fixture = containerFixture();
    expect(check(fixture)).toBe('stopped');
    expect(check({ ...fixture, State: { Running: true } })).toBe('running');
  });

  it.each(['volume', 'tmpfs', 'image', 'bind'])('rejects a second %s over the runtime code', (type) => {
    const fixture = containerFixture();
    expect(() => check({ ...fixture, Mounts: [...fixture.Mounts, {
      Type: type, Source: '/synthetic/untrusted', Destination: '/app', RW: true, Propagation: 'rprivate',
    }] })).toThrow(/approved hardened runtime/);
  });

  it('rejects a changed data propagation mode or an additional tmpfs', () => {
    const fixture = containerFixture();
    expect(() => check({ ...fixture, Mounts: [{ ...fixture.Mounts[0], Propagation: 'rshared' }] })).toThrow(/approved hardened runtime/);
    expect(() => check({ ...fixture, HostConfig: { ...fixture.HostConfig, Tmpfs: {
      ...fixture.HostConfig.Tmpfs, '/usr/local/bin': 'rw',
    } } })).toThrow(/approved hardened runtime/);
  });

  it.each([
    { Tmpfs: { '/tmp': 'rw,exec,nosuid,nodev,size=64m' } }, { Init: false }, { Memory: 0 },
    { NanoCpus: 0 }, { PidsLimit: 0 }, { NetworkMode: 'host' }, { PidMode: 'host' },
    { IpcMode: 'host' }, { UTSMode: 'host' }, { PublishAllPorts: true }, { GroupAdd: ['0'] },
    { Devices: [{ PathOnHost: '/dev/synthetic' }] },
    { PortBindings: { '5006/tcp': [{ HostIp: '127.0.0.1', HostPort: '5006' }], '1234/tcp': [] } },
  ])('rejects different host isolation settings %j', (override) => {
    const fixture = containerFixture();
    expect(() => check({ ...fixture, HostConfig: { ...fixture.HostConfig, ...override } })).toThrow(/approved hardened runtime/);
  });

  it.each([
    ['NODE_OPTIONS=--require=/data/fixture.js', ...environment],
    ['LD_PRELOAD=/data/fixture.so', ...environment],
    [...environment, 'NODE_ENV=production'],
    [...environment, 'PATH=/data'],
    ['PATH=/data', environment[1]],
    [environment[0]],
  ])('rejects added, replaced, omitted or duplicated container environment %j', (...env) => {
    const fixture = containerFixture();
    expect(() => check({ ...fixture, Config: { ...fixture.Config, Env: env } })).toThrow(/approved.*runtime|runtime environment/);
  });

  it.each([undefined, 0, 5_000_000_000])('allows only the documented default health start interval %s', (StartInterval) => {
    const fixture = containerFixture();
    expect(check({ ...fixture, Config: { ...fixture.Config, Healthcheck: {
      ...fixture.Config.Healthcheck, StartInterval,
    } } })).toBe('stopped');
  });

  it.each([
    { Test: ['CMD-SHELL', 'true'] }, { Test: ['NONE'] }, { Test: ['CMD', 'node', '/data/unapproved.js'] },
    { Interval: 1 }, { Timeout: 1 }, { Retries: 1 }, { StartPeriod: 0 }, { StartInterval: 100 },
    { Unrecognized: true },
  ])('rejects an altered healthcheck %j', (override) => {
    const fixture = containerFixture();
    expect(() => check({ ...fixture, Config: { ...fixture.Config, Healthcheck: {
      ...fixture.Config.Healthcheck, ...override,
    } } })).toThrow(/approved hardened runtime/);
  });

  it('rejects an absent healthcheck', () => {
    const fixture = containerFixture();
    expect(() => check({ ...fixture, Config: { ...fixture.Config, Healthcheck: undefined } })).toThrow(/approved hardened runtime/);
  });

  it('rejects a different working directory', () => {
    const fixture = containerFixture();
    expect(() => check({ ...fixture, Config: { ...fixture.Config, WorkingDir: '/data' } })).toThrow(/approved hardened runtime/);
  });

  it('rejects malformed or duplicate image environment and missing working directory', () => {
    const fixture = imageFixture()[0]!;
    for (const env of [['BROKEN'], [...environment, 'PATH=/data']]) {
      expect(() => assertLoadedApprovedImage([{ ...fixture, Config: { ...fixture.Config, Env: env } }], runtime)).toThrow(/runtime environment/);
    }
    expect(() => assertLoadedApprovedImage([{ ...fixture, Config: { ...fixture.Config, WorkingDir: '' } }], runtime)).toThrow(/working directory/);
  });
});

describe('approved Actual runtime readiness', () => {
  it('distinguishes starting from healthy and rejects absent, unknown or unhealthy status', () => {
    const actual = containerFixture();
    expect(readInspectedRuntimeHealth([{ ...actual, State: { Running: true, Health: { Status: 'starting' } } }])).toBe(false);
    expect(readInspectedRuntimeHealth([{ ...actual, State: { Running: true, Health: { Status: 'healthy' } } }])).toBe(true);
    for (const health of [undefined, { Status: 'unhealthy' }, { Status: 'unknown' }]) {
      expect(() => readInspectedRuntimeHealth([{ ...actual, State: { Running: true, Health: health } }])).toThrow();
    }
    expect(() => readInspectedRuntimeHealth([{ ...actual, State: { Running: false, Health: { Status: 'healthy' } } }])).toThrow();
  });
});

function composeFixture() {
  return { image: runtime.image, platform: runtime.identity.platform, user: runtime.user, container_name: runtime.containerName,
    pull_policy: 'never', read_only: true, restart: 'no', init: true, cap_drop: ['ALL'], cap_add: [],
    security_opt: ['no-new-privileges:true'], tmpfs: ['/tmp:rw,noexec,nosuid,nodev,size=64m'], privileged: false,
    volumes: [{ type: 'bind', source: dataDirectory, target: '/data', bind: { create_host_path: false } }],
    ports: [{ host_ip: '127.0.0.1', target: 5006, published: '5006' }] };
}

describe('approved Actual effective Compose configuration', () => {
  it('accepts verified immutable service and explicit non-creating bind', () => {
    expect(() => assertRuntimeComposeDocument({ services: { actual: composeFixture() } }, runtime, dataDirectory)).not.toThrow();
  });
  it('allows omitted normalized bind only after verification of the committed source', () => {
    const actual = { ...composeFixture(), volumes: [{ type: 'bind', source: dataDirectory, target: '/data' }] };
    expect(() => assertRuntimeComposeDocument({ services: { actual } }, runtime, dataDirectory, true)).not.toThrow();
    expect(() => assertRuntimeComposeDocument({ services: { actual } }, runtime, dataDirectory)).toThrow(/approved hardened service/);
  });
  it.each([{ image: 'unapproved' }, { build: { context: '.' } }, { pull_policy: 'always' }, { privileged: true },
    { read_only: false }, { cap_add: ['SYS_ADMIN'] }, { init: false }, { command: ['other.js'] },
    { security_opt: [] }, { ports: [{ host_ip: '0.0.0.0', target: 5006, published: '5006' }] },
    { volumes: [{ type: 'bind', source: dataDirectory, target: '/data', bind: { create_host_path: true } }] }])
  ('rejects modified service %j even with source verification', (override) => {
    const actual = { ...composeFixture(), ...override };
    expect(() => assertRuntimeComposeDocument({ services: { actual } }, runtime, dataDirectory, true)).toThrow(/approved hardened service/);
  });
});
