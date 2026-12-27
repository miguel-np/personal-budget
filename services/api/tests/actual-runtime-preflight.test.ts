import type * as FileSystem from 'node:fs/promises';
import type * as ChildProcesses from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import { inspectApprovedContainerHealth, assertInspectedRuntimeContainer, assertLoadedApprovedImage, assertRuntimeComposeDocument, readInspectedRuntimeHealth, assertExactStoppedRuntimeContainer } from '../../../scripts/actual-runtime-preflight.js';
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

// Windows reports group/other write bits even on a private temporary file.
// Model Linux source modes only for this Docker command double.
vi.mock('node:fs/promises',async original=>{
  const fs=await original<typeof FileSystem>();
  return {...fs,lstat:async(path:string)=>{
    const info=await fs.lstat(path);
    if(process.platform==='win32'&&/pb-stopped-command-/.test(path))info.mode &= ~0o022;
    return info;
  }};
});
const commandCalls=vi.hoisted(()=>vi.fn<(args:string[])=>string>());
vi.mock('node:child_process',async original=>{
  const actual=await original<typeof ChildProcesses>();
  return {...actual,execFile:(_command:string,args:string[],_options:unknown,callback:(error:Error|null,result?:{stdout:string;stderr:string})=>void)=>{
    try{callback(null,{stdout:commandCalls(args),stderr:''});}catch(error){callback(error as Error);}
  }};
});
const originalId='f'.repeat(64),otherId='e'.repeat(64);
const commandRoots:string[]=[];
afterEach(async()=>{commandCalls.mockReset();vi.unstubAllEnvs();await Promise.all(commandRoots.splice(0).map(path=>rm(path,{recursive:true,force:true})));});
async function stoppedFixture(){
  vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);
  const root=await realpath(await mkdtemp(join(tmpdir(),'pb-stopped-command-')));commandRoots.push(root);
  const compose='services:\n  actual:\n    volumes:\n      - bind:\n          create_host_path: false\n';
  await mkdir(join(root,'infrastructure','actual'),{recursive:true});
  await writeFile(join(root,'compose.yaml'),compose);
  await writeFile(join(root,'infrastructure','actual','approved-runtime.json'),JSON.stringify({
    schemaVersion:1,actualVersion:'26.12.0',sourceCommit:runtime.sourceCommit,reference:runtime.image,
    composeSha256:createHash('sha256').update(compose).digest('hex'),
    platforms:{[runtime.identity.platform]:{imageId:runtime.identity.imageId,manifestDigest:runtime.manifestDigest}}
  }));
  const path=join(root,'.local','hardened','actual-server-data'),base=containerFixture();
  const stopped={...base,Id:originalId,Config:{...base.Config,Labels:{'com.docker.compose.project':'personal-budget-hardened','com.docker.compose.service':'actual'}},
    Mounts:[{...base.Mounts[0],Source:path}]};
  const calls:string[][]=[];
  let composeId=originalId,finalId=originalId,inspected:unknown=[stopped],image:unknown=imageFixture();
  commandCalls.mockImplementation(args=>{
    if(args[0]==='context'&&args[1]==='show')return 'default\n';
    if(args[0]==='--context'&&args[2]==='context')return 'unix:///var/run/docker.sock\n';
    expect(args.slice(0,2)).toEqual(['--context','default']);
    const command=args.slice(2);calls.push(command);
    if(command[0]==='compose'){
      expect(command.slice(1,7)).toEqual(['--file',join(root,'compose.yaml'),'--project-name','personal-budget-hardened','--env-file',join(root,'.env')]);
      expect(command.slice(7)).toEqual(['ps','--all','--quiet','--no-trunc','actual']);
      return composeId+'\n';
    }
    if(command[0]==='image'){expect(command).toEqual(['image','inspect',runtime.image]);return JSON.stringify(image);}
    if(command[1]==='inspect'){expect(command).toEqual(['container','inspect',originalId]);return typeof inspected==='string'?inspected:JSON.stringify(inspected);}
    expect(command).toEqual(['container','ls','-a','--filter','name=^/personal-budget-actual$','--format','{{.ID}}','--no-trunc']);return finalId+'\n';
  });
  return {root,path,calls,stopped,check:(id=originalId)=>assertExactStoppedRuntimeContainer(root,runtime,path,id),
    setCompose:(id:string)=>{composeId=id;},setFinal:(id:string)=>{finalId=id;},setInspected:(value:unknown)=>{inspected=value;},setImage:(value:unknown)=>{image=value;}};
}
describe('repeated exact stopped container read-only proof (command double)',()=>{
  it('uses compose membership, exact pinned image, exact inspected stopped original and final named container without two duplicate initial name listings',async()=>{
    const f=await stoppedFixture();await expect(f.check()).resolves.toBeUndefined();
    expect(f.calls.map(command=>command.slice(0,2))).toEqual([['compose','--file'],['image','inspect'],['container','inspect'],['container','ls']]);
    // All four selected operations still individually verify local Docker context and endpoint.
    expect(commandCalls).toHaveBeenCalledTimes(12);
  });
  it('checks health and the captured running container in one full inspection',async()=>{
    const f=await stoppedFixture();
    const check=()=>inspectApprovedContainerHealth(f.root,runtime,f.path,originalId);
    const running={...f.stopped,State:{Running:true,Health:{Status:'healthy'}}};
    f.setInspected([running]);
    await expect(check()).resolves.toBe(true);
    expect(f.calls.map(command=>command.slice(0,2))).toEqual([['container','ls'],['compose','--file'],['image','inspect'],['container','inspect']]);
    f.setInspected([{...running,Id:otherId}]);
    await expect(check()).rejects.toThrow(/identity/);
    f.setInspected([running]);f.setFinal(otherId);
    await expect(check()).rejects.toThrow(/identity/);
  });
  it.each(['compose-different','compose-multiple','wrong-inspected-id','wrong-name','wrong-project','wrong-service','running','mount-drift','host-drift','malformed-inspect','multiple-inspect','image-drift','final-replacement','final-absent','final-malformed','compose-source','invalid-id'] as const)('rejects %s without avoiding exact proof',async failure=>{
    const f=await stoppedFixture(),item=f.stopped;
    if(failure==='compose-different')f.setCompose(otherId);
    if(failure==='compose-multiple')f.setCompose(originalId+'\n'+otherId);
    if(failure==='wrong-inspected-id')f.setInspected([{...item,Id:otherId}]);
    if(failure==='wrong-name')f.setInspected([{...item,Name:'/other'}]);
    if(failure==='wrong-project')f.setInspected([{...item,Config:{...item.Config,Labels:{...item.Config.Labels,'com.docker.compose.project':'other'}}}]);
    if(failure==='wrong-service')f.setInspected([{...item,Config:{...item.Config,Labels:{...item.Config.Labels,'com.docker.compose.service':'other'}}}]);
    if(failure==='running')f.setInspected([{...item,State:{Running:true}}]);
    if(failure==='mount-drift')f.setInspected([{...item,Mounts:[{...item.Mounts[0],Source:'/different'}]}]);
    if(failure==='host-drift')f.setInspected([{...item,HostConfig:{...item.HostConfig,Privileged:true}}]);
    if(failure==='malformed-inspect')f.setInspected('{');
    if(failure==='multiple-inspect')f.setInspected([item,item]);
    if(failure==='image-drift')f.setImage([{...imageFixture()[0],Id:'sha256:'+otherId}]);
    if(failure==='final-replacement')f.setFinal(otherId);
    if(failure==='final-absent')f.setFinal('');
    if(failure==='final-malformed')f.setFinal(originalId+'\n'+otherId);
    if(failure==='compose-source')await writeFile(join(f.root,'compose.yaml'),'changed\n');
    await expect(f.check(failure==='invalid-id'?'../../other':originalId)).rejects.toThrow();
    if(failure==='invalid-id')expect(commandCalls).not.toHaveBeenCalled();
  });
});
