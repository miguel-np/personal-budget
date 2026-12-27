import {execFileSync} from 'node:child_process';
import {lstat,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it,vi} from 'vitest';
import {withActualRuntimeLockLease} from '../../../scripts/actual-runtime-lock.mjs';
import {HARDENED_IMAGE,HARDENED_MARKER} from '../../../scripts/actual-runtime-provenance.js';
import {directoryIdentity} from '../../../scripts/restore-physical-roots.js';
import {initialApprovedRestoreStartupRecord} from '../../../scripts/approved-restore-startup-record.js';
import {prepareApprovedRestoreMountExpectation,assertApprovedRestoreMountExpectationBeforeStart,verifyApprovedRestoreMountedActual,assertApprovedRestoreMountedActual,releaseApprovedRestoreMountExpectation,type RunningExecutionScope} from '../../../scripts/approved-restore-mounted-actual.js';
const mock=vi.hoisted(()=>({admission:vi.fn(),after:vi.fn(),config:vi.fn(),approved:vi.fn(),container:vi.fn(),identity:vi.fn(),health:vi.fn(),docker:vi.fn()}));
vi.mock('../../../scripts/approved-restore-startup-marker.js',()=>({assertApprovedRestoreRestartAdmission:mock.admission,readApprovedRestoreStartupMarkerAfterStart:mock.after}));
vi.mock('../../../scripts/actual-runtime-preflight.js',()=>({readApprovedLocalConfig:mock.config,assertApprovedRuntime:mock.approved,assertRuntimeContainer:mock.container,existingActualContainer:mock.identity,inspectApprovedContainerHealth:mock.health,runApprovedDocker:mock.docker}));
const id='a'.repeat(64),imageId='sha256:'+'b'.repeat(64),h=(value:string)=>value.repeat(64);
async function fixture(scenario:'exact'|'wrong-mount'|'restart'){
  const root=await mkdtemp(join(tmpdir(),'pb-mounted-actual-test-')),data=join(root,'.local','hardened','actual-server-data'),other=join(root,'other');
  try{
    await mkdir(data,{recursive:true,mode:0o700});await mkdir(other,{mode:0o700});
    for(const dir of [data,other])await writeFile(join(dir,HARDENED_MARKER),HARDENED_IMAGE+'\n',{mode:0o600});
    const actualIdentity=directoryIdentity(await lstat(data,{bigint:true}));
    const record=initialApprovedRestoreStartupRecord({operationId:'11111111-1111-4111-8111-111111111111',ownerBootId:'22222222-2222-4222-8222-222222222222',previousApiBootId:'33333333-3333-4333-8333-333333333333',previousContextKey:h('1'),previousMovementContext:h('2'),installedRecordHash:h('3'),transcriptHash:h('4'),enrollmentIntentHash:h('5'),enrollmentCreatedHash:h('6'),containerId:id,imageId,platform:'linux/amd64',actualIdentity,cacheIdentity:{...actualIdentity,ino:String(BigInt(actualIdentity.ino)+1n)}});
    const runtime={identity:{imageId,platform:'linux/amd64'}};let started=false;
    mock.admission.mockResolvedValue(record);mock.after.mockResolvedValue({record});mock.config.mockResolvedValue({runtime,dataDirectory:data});mock.approved.mockResolvedValue(runtime);mock.container.mockResolvedValue(undefined);mock.identity.mockResolvedValue(id);mock.health.mockResolvedValue(true);
    mock.docker.mockImplementation(async(_root:string,args:string[])=>{
      if(args[1]==='inspect'){expect(args[0]).toBe('container');expect(args[4]).toBe(id);return {stdout:JSON.stringify({id,running:started,pid:started?42:0,startedAt:started?'2026-12-27T11:00:00Z':'2026-12-27T10:00:00Z',restartCount:started&&scenario==='restart'?1:0}),stderr:''};}
      expect(args.slice(0,5)).toEqual(['container','exec',id,'/usr/local/bin/node','-e']);
      // Execute the fixed production read-only probe on the disposable local
      // fixture, replacing ONLY its container mount path in this test seam.
      const target=scenario==='wrong-mount'?other:data;
      return {stdout:execFileSync(process.execPath,['-e',args[5]!.replaceAll('/data',target)],{encoding:'utf8'}),stderr:''};
    });
    await withActualRuntimeLockLease(root,async lease=>{
      const scope=[root,lease,{},{},{},{},{},{},{},{},{},{}] as RunningExecutionScope;
      const proof=await prepareApprovedRestoreMountExpectation(...scope);
      try{
        await assertApprovedRestoreMountExpectationBeforeStart(...scope,proof);started=true;
        if(scenario!=='exact'){await expect(verifyApprovedRestoreMountedActual(...scope,proof)).rejects.toThrow();return;}
        const mounted=await verifyApprovedRestoreMountedActual(...scope,proof),observed=await assertApprovedRestoreMountedActual(...scope,proof,mounted);
        expect(observed).toMatchObject({containerId:id,mountIdentity:actualIdentity,processIdentity:{pid:42,restartCount:0}});
        await expect(assertApprovedRestoreMountedActual(...scope,proof,{})).rejects.toThrow();
      }finally{await releaseApprovedRestoreMountExpectation(...scope,proof);}
    });
  }finally{vi.resetAllMocks();await rm(root,{recursive:true,force:true});}
}
describe.skipIf(process.platform!=='linux')('fixed mount and running generation with synthetic Docker transport',()=>{
  it.each(['exact','wrong-mount','restart'] as const)('checks actual read-only probe, exact process and mount: %s',scenario=>fixture(scenario));
});
