import { randomUUID } from 'node:crypto';
import { describe,expect,it,vi } from 'vitest';
import type { BackupCreationReservation } from '../src/backup-creation.js';
import type { OwnedApiController, OwnedFrontendController } from '../../../scripts/maintenance-owned-children.mjs';
import type { ApprovedRuntimeOwner } from '../../../scripts/actual-runtime-lock.mjs';
import { createApprovedBackupController } from '../../../scripts/maintenance-approved-backup.js';
import { createApprovedMaintenanceOperationGate,type ApprovedMaintenanceOperationGate } from '../../../scripts/approved-maintenance-operation-gate.js';

const h=vi.hoisted(()=>{const id=()=>globalThis.crypto.randomUUID();return {events:[] as string[],op:undefined as string|undefined,drift:false,failRestart:false,failRetire:false,
  ownerBootId:id(),apiBootId:id(),
  imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64' as const,ports:{api:3000,frontend:4173,private:52001},
  key:'a'.repeat(64),movement:'b'.repeat(64),lease:0};});
vi.mock('../../../scripts/actual-runtime-lock.mjs',()=>({
  withApprovedOwnedRuntimeLockLease:async(_root:unknown,_owner:unknown,_parent:unknown,fn:(lease:object)=>Promise<unknown>)=>{
    const n=++h.lease;h.events.push('lock:'+n);try{return await fn({n});}finally{h.events.push('release:'+n);}
  },
  assertApprovedRuntimeOwnerLease:async()=>({ownerBootId:h.ownerBootId,imageId:h.imageId,platform:h.platform,ports:h.ports,guard:{dev:'1',ino:'2'}}),
}));
vi.mock('../../../scripts/actual-runtime-preflight.js',()=>({
  readApprovedLocalConfig:async()=>({dataDirectory:'synthetic-fixture-directory'}),
  assertApprovedRuntime:async()=>({identity:{imageId:h.imageId,platform:h.platform}}),
  assertRuntimeContainer:async()=>undefined,inspectApprovedContainerHealth:async()=>true,
}));
vi.mock('../../../scripts/maintenance-journal-history.js',()=>({
  inspectRetiredMaintenanceClear:async()=>({kind:'clear',history:[]}),
  readApprovedCompletedSnapshot:async()=>{h.events.push('snapshot');return {};},
  archiveApprovedCompleted:async()=>{h.events.push('seal-history');return {};},
  retireApprovedCompleted:async()=>{h.events.push('retire-history');if(h.failRetire)throw Error('synthetic retirement fault');return {};},
}));
vi.mock('../../../scripts/maintenance-journal.js',()=>({
  createApprovedMaintenanceJournal:async()=>{h.events.push('intent');return {};},
  advanceMaintenanceJournal:async(_r:unknown,_l:unknown,_j:unknown,event:{kind:string})=>h.events.push(event.kind),
  inspectMaintenanceJournal:async()=>({kind:'record',record:{operationId:h.op,phase:'published',archiveStatus:'verified'}}),
}));
vi.mock('../../../scripts/actual-backup.js',()=>({
  publishApprovedSupervisedBackup:async()=>{h.events.push('publish');return {};},
  restartApprovedSupervisedBackup:async()=>{h.events.push('restart');if(h.failRestart)throw Error('synthetic restart fault');return {runtime:{identity:{imageId:h.imageId,platform:h.platform}}};},
}));
vi.mock('../../../scripts/full-restore-preflight.js',()=>({
  authenticateCompletedArchive:async()=>{h.events.push('authenticate');return {};},
  reauthenticateRetiredCompletedArchive:async()=>{h.events.push('reauth-retired');},
  recheckCompletedArchiveSources:async()=>{h.events.push('final-source-read');},
}));
vi.mock('../../../scripts/maintenance-owned-children.mjs',()=>({
  proveOwnedApiPausedForBackup:async()=>{h.events.push('pause-proof');return {};},
  proveOwnedApiReadyForRotation:async()=>{h.events.push('ready-proof');return {};},
}));
const dir={dev:'1',ino:'2',uid:'3',gid:'3',mode:'16832'};
const filesystem={available:true as const,key:'will_create' as const,keyExpectation:{kind:'absent' as const,empty:true as const,backupDirectory:dir},
  directories:{root:dir,local:dir,hardened:dir,backups:dir,actual:dir,appState:dir,legacy:dir},requiredBytes:'128'};
vi.mock('../src/backup-creation-filesystem.js',()=>({readBackupCreationFilesystemUnderOwnerLease:async()=>filesystem}));
function fixture(maintenanceGate?:ApprovedMaintenanceOperationGate){
  h.events=[];h.lease=0;h.drift=false;h.failRestart=false;h.failRetire=false;
  const old={capability:{bootId:h.apiBootId,port:h.ports.private,key:'c'.repeat(64)},state:'ready',
    drain:async()=>{h.events.push('drain');return {contextKey:h.key,creationPending:false,movementContext:h.drift?'e'.repeat(64):h.movement};},
    close:async()=>h.events.push('close-api'),attachBackupCreation:()=>({enable:async()=>h.events.push('enable-next'),close(){},state:'enabled'})} as unknown as OwnedApiController;
  const fresh={capability:{bootId:randomUUID(),port:h.ports.private,key:'d'.repeat(64)},state:'ready',
    admit:async()=>h.events.push('admit'),attachBackupCreation:()=>({enable:async()=>h.events.push('enable-next'),close(){},state:'enabled'})} as unknown as OwnedApiController;
  const frontend={pause:async()=>h.events.push('pause-web'),status:async(value:{phase:string})=>h.events.push('status:'+value.phase),
    resume:async()=>h.events.push('resume-web')} as unknown as OwnedFrontendController;
  let current=old;
  const controller=createApprovedBackupController({root:'synthetic-only',ownerBootId:h.ownerBootId,owner:{} as ApprovedRuntimeOwner,parent:{},
    ports:h.ports,frontend,api:()=>current,replaceApi:async()=>{h.events.push('fresh-fenced');current=fresh;return fresh;},
    onFailure:async()=>{h.events.push('fence-failed');},...(maintenanceGate?{maintenanceGate}:{})});
  async function reviewed(){
    const authority=await controller.readAuthority();
    if(!authority.available)throw Error('Expected fixture authority');
    h.op=randomUUID();
    const reservation:BackupCreationReservation={operationId:h.op,ownerBootId:h.ownerBootId,apiBootId:h.apiBootId,contextKey:h.key,
      expectedMovementContext:h.movement,runtimeFingerprint:authority.runtimeFingerprint,maintenanceFingerprint:authority.maintenanceFingerprint,
      key:filesystem.key,keyExpectation:filesystem.keyExpectation,directories:filesystem.directories};
    return reservation;
  }
  async function submit(){controller.afterReservation(await reviewed());await controller.settled();}
  return {controller,submit,reviewed};
}
describe('trusted parent backup orchestration synthetic dependencies',()=>{
  it('keeps new API and frontend fenced through both leases and authenticated history retirement',async()=>{
    const f=fixture();await f.submit();
    expect(h.events).toEqual(['lock:1','release:1','status:locking','lock:2','status:pausing','pause-web','status:draining','drain','status:stopping','close-api','pause-proof','intent','status:archiving','publish','status:restarting','restart','fresh-fenced','ready-proof','complete','release:2','lock:3','snapshot','authenticate','seal-history','retire-history','reauth-retired','final-source-read','release:3','status:resuming','admit','resume-web','enable-next','status:complete']);
  });
  it('seals new backup authority synchronously before normal shutdown',async()=>{
    const f=fixture();f.controller.sealForShutdown();
    expect(await f.controller.readAuthority()).toEqual({available:false,reason:'maintenance_pending'});
    expect(h.events).toEqual([]);
  });
  it('never creates intent, publishes or repeats with stale drained movement context',async()=>{
    const f=fixture();h.drift=true;await f.submit();
    expect(h.events).not.toContain('intent');expect(h.events).not.toContain('publish');expect(h.events).not.toContain('admit');expect(h.events).toContain('fence-failed');
  });
  it.each(['restart','retire'] as const)('preserves verified copy and never resumes on %s failure',async fault=>{
    const f=fixture();h.failRestart=fault==='restart';h.failRetire=fault==='retire';await f.submit();
    expect(h.events).toContain('publish');expect(h.events).not.toContain('admit');expect(h.events).not.toContain('resume-web');expect(h.events).toContain('status:failed');expect(h.events).toContain('fence-failed');
  });
});

it('shares the exact parent gate with restoration and never dispatches C1 while restore is claimed',async()=>{
  const gate=createApprovedMaintenanceOperationGate(),f=fixture(gate),reservation=await f.reviewed();
  const restore=gate.claim('restore-full',randomUUID());expect(restore).not.toBeNull();
  expect(await f.controller.readAuthority()).toEqual({available:false,reason:'maintenance_pending'});
  f.controller.afterReservation(reservation);await f.controller.settled();expect(h.events).not.toContain('publish');
  gate.finish(restore,true);expect(gate.available()).toBe(true);
});
it('releases the exact shared claim on successful C1 and seals it on uncertain failure',async()=>{
  const gate=createApprovedMaintenanceOperationGate(),f=fixture(gate);await f.submit();expect(gate.available()).toBe(true);
  const failedGate=createApprovedMaintenanceOperationGate(),failed=fixture(failedGate);h.failRestart=true;await failed.submit();expect(failedGate.available()).toBe(false);
});
