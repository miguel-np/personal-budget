import {mkdtemp,mkdir,readdir,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it,vi} from 'vitest';
import {withActualRuntimeLockLease} from '../../../scripts/actual-runtime-lock.mjs';
import {initialApprovedRestoreStartupRecord,nextApprovedRestoreStartupRecord} from '../../../scripts/approved-restore-startup-record.js';
import {prepareApprovedRestoreFencedReadyMarkers,assertApprovedRestoreFencedReadyMarkers,readApprovedRestoreApiReadyMarkerScope} from '../../../scripts/approved-restore-fenced-ready-markers.js';
import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from '../../../scripts/approved-restore-api-prebind.js';
const mock=vi.hoisted(()=>({baseline:vi.fn(),authority:vi.fn(),pair:vi.fn()}));
vi.mock('../../../scripts/approved-restore-postbind-topology.js',()=>({readApprovedRestorePostbindTopologyBaseline:mock.baseline,assertApprovedRestorePostbindArchiveScope:mock.pair}));
vi.mock('../../../scripts/approved-restore-review.js',()=>({assertApprovedRestoreOperationAfterBind:mock.authority}));
const op='11111111-1111-4111-8111-111111111111',owner='22222222-2222-4222-8222-222222222222',old='33333333-3333-4333-8333-333333333333',fresh='44444444-4444-4444-8444-444444444444';
const h=(s:string)=>s.repeat(64),identity={dev:'1',ino:'7',uid:'1000',gid:'1000',mode:String(0o40700)};
describe.skipIf(process.platform!=='linux')('canonical fresh fenced markers under synthetic child/held-pair seam',()=>{
  it('writes exact API and fenced-ready records, rejects stale marker and one-use replay',async()=>{
    const root=await mkdtemp(join(tmpdir(),'pb-fenced-marker-test-')),hard=join(root,'.local','hardened');await mkdir(hard,{recursive:true,mode:0o700});
    const plan=initialApprovedRestoreStartupRecord({operationId:op,ownerBootId:owner,previousApiBootId:old,previousContextKey:h('1'),previousMovementContext:h('2'),installedRecordHash:h('3'),transcriptHash:h('4'),enrollmentIntentHash:h('5'),enrollmentCreatedHash:h('6'),containerId:h('a'),imageId:'sha256:'+h('b'),platform:'linux/amd64',actualIdentity:identity,cacheIdentity:{...identity,ino:'8'}});
    const record=nextApprovedRestoreStartupRecord(nextApprovedRestoreStartupRecord(plan,{kind:'actual-started',mountIdentity:identity}),{kind:'inventory-observed',inventoryHash:h('7'),previousBudget:'present'});
    mock.baseline.mockReturnValue({view:{freshApiBootId:fresh,inventoryDigest:h('7')},grant:{record}});
    mock.authority.mockResolvedValue({freshApiBootId:fresh,readiness:{inventoryDigest:h('7'),status:'configured',contextKey:h('1'),movementContext:h('8')}});
    mock.pair.mockImplementation(async(scope,prebind,controller,topology,marker)=>{if(marker)await readApprovedRestoreApiReadyMarkerScope(scope,prebind,controller,topology,marker);});
    try{await withActualRuntimeLockLease(root,async lease=>{
      const scope=[root,lease,...Array.from({length:13},()=>({}))] as unknown as RestoreApiPrebindScope,prebind={} as ApprovedRestoreApiPrebind,controller={},topology={};
      const proof=await prepareApprovedRestoreFencedReadyMarkers(scope,prebind,controller,topology);
      expect(await assertApprovedRestoreFencedReadyMarkers(scope,prebind,controller,topology,proof)).toMatchObject({phase:'fenced-ready',freshApiBootId:fresh,movementContext:h('8')});
      await expect(prepareApprovedRestoreFencedReadyMarkers(scope,prebind,controller,topology)).rejects.toThrow();
      await expect(assertApprovedRestoreFencedReadyMarkers(scope,prebind,{},topology,proof)).rejects.toThrow();
      const names=(await readdir(hard)).filter(name=>name.startsWith('.full-restore-preserved-startup-'));expect(names).toHaveLength(2);
      const path=join(hard,names.find(name=>name.endsWith('.api-started.json'))!);await writeFile(path,await readFile(path));
      await expect(assertApprovedRestoreFencedReadyMarkers(scope,prebind,controller,topology,proof)).rejects.toThrow();
    });}finally{vi.resetAllMocks();await rm(root,{recursive:true,force:true});}
  });
});
