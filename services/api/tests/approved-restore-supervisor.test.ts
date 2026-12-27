import { randomUUID } from 'node:crypto';
import { mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as RuntimeLock from '../../../scripts/actual-runtime-lock.mjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActualRuntimeLockLease, ApprovedRuntimeOwner } from '../../../scripts/actual-runtime-lock.mjs';
import type { OwnerKernelGuard } from '../../../scripts/maintenance-owner-kernel-lease.mjs';
import type { OwnedApiController, OwnedFrontendController } from '../../../scripts/maintenance-owned-children.mjs';
import type { OwnedRestoreParentCallbacks } from '../src/maintenance-restore-ipc.js';
import type { BackupRestorationReservation } from '../src/backup-restoration.js';
import { createApprovedMaintenanceOperationGate } from '../../../scripts/approved-maintenance-operation-gate.js';
import { createApprovedRestoreAcceptanceAuthority, createApprovedRestoreSupervisor, startOwnedApiWithVerifiedRestorePolicy } from '../../../scripts/maintenance-approved-restore-supervisor.js';

// Contract-only boundary doubles. The real supervisor must use exact owner
// leases and inherited controllers; native production admission is not mocked in acceptance.
const h=vi.hoisted(()=>{
  const trace:string[]=[],leases:object[]=[],ownerRecord=Object.freeze({ownerBootId:'fixture'}),owner={},parent={},guard={},receipt={},handoff={},restored={};
  const child={connected:true,disconnect:vi.fn(()=>{trace.push('fresh-disconnect');})};
  let lockFault:{root:string;generation:number;mode:'acquire'|'release'}|undefined;
  let callback:OwnedRestoreParentCallbacks|undefined,current:object|undefined,fail='',runtime:'available'|'selection_required'='available';
  const action=(name:string,value?:unknown)=>vi.fn(async()=>{trace.push(name);if(fail===name)throw Error('injected '+name);return value;});
  const old=Object.freeze({state:'ready',capability:{bootId:'12345678-1234-4234-8234-123456789abc',port:1234,key:'old-key'},fence:action('old-fence'),abandon:action('old-abandon'),start:action('old-start')});
  const fresh=Object.freeze({state:'ready',capability:{bootId:'22345678-1234-4234-8234-123456789abc',port:1234,key:'fresh-key'},fence:action('fresh-fence'),abandon:action('fresh-abandon'),start:action('fresh-start')});
  const frontend=Object.freeze({state:'paused',status:vi.fn(async(value:unknown)=>{trace.push('status:'+(value as {phase:string}).phase);}),resume:action('resume')});
  const bridge={enable:action('enable'),close:vi.fn(()=>{trace.push('bridge-close');})};
  const review={operationId:'fixture-operation',contextKey:'a',expectedMovementContext:'b'};
  const ledger={listSelections:action('list',[]),prepareReview:action('review',receipt),acceptUnderFreshLease:action('accept',receipt)};
  const finish=vi.fn(async(_root:unknown,lease:unknown,_permit:unknown,_guard:unknown,report:(phase:string)=>Promise<void>)=>{
    trace.push('finish');if(fail==='finish')throw Error('injected finish');
    expect(lease).toBe(leases.at(-1));for(const phase of ['safety-archiving','verifying-source','installing','restarting'])await report(phase);return handoff;
  });
  const admit=vi.fn(async(_root:unknown,lease:unknown)=>{expect(lease).toBe(leases.at(-1));trace.push('admit');if(fail==='admit')throw Error('injected admit');return {api:fresh,controller:restored,runtime};});
  const discard=vi.fn(async(root:unknown,exact:unknown)=>{expect(root).toBe('synthetic-private-fixture');expect(exact).toBe(handoff);trace.push('discard-fenced');});
  const readChild=vi.fn((controller:unknown,api:unknown)=>{expect(controller).toBe(restored);expect(api).toBe(fresh);trace.push('exact-child');if(fail==='readback')throw Error('injected readback');return child;});
  const fenceAdmitted=vi.fn(async(controller:unknown,api:unknown)=>{expect(controller).toBe(restored);expect(api).toBe(fresh);await fresh.fence();await fresh.abandon();child.disconnect();});
  return {trace,leases,ownerRecord,owner,parent,guard,receipt,handoff,restored,child,old,fresh,frontend,bridge,ledger,finish,admit,discard,readChild,fenceAdmitted,review,
    action,callback:()=>callback,setCallback:(next:OwnedRestoreParentCallbacks)=>{callback=next;},current:()=>current,setCurrent:(value:object)=>{current=value;},
    reset:()=>{trace.length=0;leases.length=0;current=old;callback=undefined;fail='';runtime='available';lockFault=undefined;},lockFault:()=>lockFault,setLockFault:(value:typeof lockFault)=>{lockFault=value;},failAt:(name:string)=>{fail=name;},setRuntime:(value:'available'|'selection_required')=>{runtime=value;}};
});
vi.mock('../../../scripts/hardened-candidate-fixture.js',()=>({assertPublishedAcceptanceRoot:h.action('fixture-root'),assertHardenedAcceptanceFixture:h.action('fixture-native',{mode:'published'})}));
vi.mock('../../../scripts/actual-runtime-lock.mjs',async original=>{
  const real=await original<typeof RuntimeLock>();
  return {assertApprovedRuntimeOwnerLease:h.action('owner',h.ownerRecord),
    withApprovedOwnedRuntimeLockLease:vi.fn(async(_root:unknown,owner:unknown,parent:unknown,fn:(lease:object)=>Promise<unknown>)=>{
      expect(owner).toBe(h.owner);expect(parent).toBe(h.parent);
      const generation=h.leases.length+1,fault=h.lockFault();
      if(!fault){const lease=Object.freeze({generation});h.leases.push(lease);return fn(lease);}
      if(!supportsLiveLease()){
        // Contract-double fault matrix on hosts that cannot acquire the real
        // POSIX lease. The actual unsupported-platform gate is asserted below.
        if(fault.generation===generation&&fault.mode==='acquire')throw Error('injected unsupported-host acquire failure');
        const lease=Object.freeze({generation});h.leases.push(lease);
        const result=await fn(lease);
        if(fault.generation===generation&&fault.mode==='release')throw Error('injected unsupported-host release failure');
        return result;
      }
      // Actual exclusive lock/finalizer in an isolated disposable root; the
      // owner/child authority remains an intentional boundary double.
      const path=join(fault.root,'.local','hardened','.runtime-operation.lock');
      if(fault.generation===generation&&fault.mode==='acquire')await writeFile(path,'foreign synthetic lock',{mode:0o600});
      return real.withActualRuntimeLockLease(fault.root,async lease=>{
        h.leases.push(lease);const result=await fn(lease);
        if(fault.generation===generation&&fault.mode==='release'){
          await rename(path,path+'.retained');await writeFile(path,'replacement synthetic lock',{mode:0o600});
        }
        return result;
      });
    })};
});
vi.mock('../../../scripts/maintenance-owned-children.mjs',()=>({
  attachOwnedApiRestoreIpc:vi.fn(async(_api:unknown,_owner:unknown,callback:OwnedRestoreParentCallbacks)=>{h.trace.push('attach-restore');h.setCallback(callback);return h.bridge;}),
  readAdmittedRestoredApiChild:h.readChild,fenceAdmittedRestoredApi:h.fenceAdmitted,
  prepareOwnedRestoredPolicyStartup:h.action('policy',h.receipt),
}));
vi.mock('../../../scripts/approved-restore-review.js',()=>({createApprovedRestoreReviewLedger:()=>h.ledger}));
vi.mock('../../../scripts/approved-restore-retirement-dispatch.js',()=>({finishApprovedRestoreUnderOriginalLease:h.finish,admitFinishedApprovedRestore:h.admit,discardFinishedApprovedRestore:h.discard}));
const supportsLiveLease=()=>typeof process.getuid==='function'&&typeof process.getgid==='function';
const root='synthetic-private-fixture',ownerBootId='32345678-1234-4234-8234-123456789abc';
beforeEach(()=>{vi.clearAllMocks();h.reset();});
async function fixture(){
  const authority=await createApprovedRestoreAcceptanceAuthority(root),gate=createApprovedMaintenanceOperationGate();
  const controller=createApprovedRestoreSupervisor({root,ownerBootId,owner:h.owner as ApprovedRuntimeOwner,parent:h.parent,guard:h.guard as OwnerKernelGuard,
    frontend:h.frontend as unknown as OwnedFrontendController,api:()=>h.current() as OwnedApiController,gate,
    adopt:(api,child)=>{expect(api).toBe(h.fresh);expect(child).toBe(h.child);h.trace.push('adopt');h.setCurrent(api);},
    attachBackup:async()=>{h.trace.push('attach-backup');},assertLaunchConfiguration:async()=>{h.trace.push('config');},onFailure:async()=>{h.trace.push('failure');}},authority);
  await controller.attach(h.old as unknown as OwnedApiController);return {controller,gate};
}
function accept(){
  const operationId=randomUUID(),contextKey='a'.repeat(64),expectedMovementContext='b'.repeat(64);
  const dir={dev:'1',ino:'7',uid:'1000',gid:'1000',mode:'16832'};
  const directories=Object.fromEntries(['root','local','hardened','backups','actual','appState','legacy'].map((name,index)=>[name,{...dir,ino:String(10+index)}]));
  const file=(ino:string,size:string)=>({...dir,ino,size,mode:'33152',nlink:'1',mtimeNs:'1',ctimeNs:'1'});
  const reservation={kind:'restore-full',operationId,ownerBootId,apiBootId:h.old.capability.bootId,contextKey,expectedMovementContext,runtimeFingerprint:'c'.repeat(64),maintenanceFingerprint:'d'.repeat(64),directories,keyExpectation:{kind:'existing',identity:file('20','32')},source:{source:{label:'personal-budget-20261226T120000Z-'+randomUUID()+'.tar.gz.enc',archive:file('21','64'),sidecar:file('22','112')},createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:64,schemaVersion:4,verification:'authenticated_same_approved_runtime',ciphertextDigest:'e'.repeat(64),manifestDigest:'f'.repeat(64),imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64'},safetyBackup:'required_verified_before_restore'} as unknown as BackupRestorationReservation;
  const review={operationId,kind:'restore-full',archiveSelectionId:randomUUID(),contextKey,expectedMovementContext} as const;
  h.callback()!.afterReservation(reservation,review,{} as never);return operationId;
}
describe('guarded dormant restore supervisor',()=>{
  it('claims once, finishes under original operation lease, admits under a distinct fresh lease, adopts exact child and reattaches before resume',async()=>{
    const {controller,gate}=await fixture();h.trace.length=0;const n=h.leases.length;const id=accept();expect(gate.available()).toBe(false);accept();await controller.settled();
    expect(gate.available()).toBe(true);expect(h.finish).toHaveBeenCalledOnce();expect(h.admit).toHaveBeenCalledOnce();
    expect(h.finish.mock.calls[0]?.[1]).toBe(h.leases[n]);expect(h.admit.mock.calls[0]?.[1]).toBe(h.leases[n+1]);
    expect(h.trace.indexOf('exact-child')).toBeLessThan(h.trace.indexOf('adopt'));expect(h.trace.indexOf('adopt')).toBeLessThan(h.trace.indexOf('attach-backup'));
    expect(h.trace.indexOf('attach-backup')).toBeLessThan(h.trace.lastIndexOf('attach-restore'));expect(h.trace.lastIndexOf('enable')).toBeLessThan(h.trace.indexOf('resume'));
    expect(controller.status()).toMatchObject({kind:'restore-full',operationId:id,phase:'complete',safetyArchive:'verified',restoredData:'installed_verified',runtime:'available'});
  });
  it('does not start while C1 owns the shared gate, and leaves no false completion',async()=>{
    const {controller,gate}=await fixture(),claim=gate.claim('create',randomUUID());accept();await controller.settled();expect(h.finish).not.toHaveBeenCalled();expect(controller.status()).toBeNull();gate.finish(claim,true);
  });
  it.each(['finish','admit'])('fences failure at %s permanently without resume or replay',async name=>{
    const {controller,gate}=await fixture();h.failAt(name);accept();await controller.settled();expect(controller.status()?.phase).toBe('failed');expect(controller.status()?.runtime).toBe('unknown');expect(gate.available()).toBe(false);expect(h.trace).toContain('failure');expect(h.trace).not.toContain('resume');accept();await controller.settled();expect(h.finish).toHaveBeenCalledOnce();
  });
  it.each([{generation:2,mode:'release'},{generation:3,mode:'acquire'},{generation:3,mode:'release'}] as const)('retains the exact child across lock $mode failure on generation $generation',async fault=>{
    const lockRoot=await realpath(await mkdtemp(join(tmpdir(),'pb-supervisor-lock-finalizer-')));
    try{
      await mkdir(join(lockRoot,'.local','hardened'),{recursive:true,mode:0o700});
      if(!supportsLiveLease()){
        const real=await vi.importActual<typeof RuntimeLock>('../../../scripts/actual-runtime-lock.mjs');
        const enter=vi.fn(async()=>undefined);
        await expect(real.withActualRuntimeLockLease(lockRoot,enter)).rejects.toThrow('A real canonical runtime root is required for a live lease.');
        expect(enter).not.toHaveBeenCalled();
        expect(await readdir(join(lockRoot,'.local','hardened'))).toEqual([]);
      }
      h.setLockFault({...fault,root:lockRoot});const {controller,gate}=await fixture();
      accept();await controller.settled();expect(controller.status()?.phase).toBe('failed');expect(gate.available()).toBe(false);
      expect(h.trace).not.toContain('resume');expect(h.trace).not.toContain('adopt');
      if(fault.generation===3&&fault.mode==='release'){
        expect(h.trace).toContain('fresh-fence');expect(h.trace).toContain('fresh-abandon');expect(h.trace).toContain('fresh-disconnect');expect(h.discard).not.toHaveBeenCalled();
      }else{expect(h.discard).toHaveBeenCalledExactlyOnceWith(root,h.handoff);expect(h.admit).not.toHaveBeenCalled();}
      if(supportsLiveLease())expect(await readFile(join(lockRoot,'.local','hardened','.runtime-operation.lock'),'utf8')).toMatch(/synthetic lock/u);
      else expect(await readdir(join(lockRoot,'.local','hardened'))).toEqual([]);
      accept();await controller.settled();expect(h.finish).toHaveBeenCalledOnce();
    }finally{await rm(lockRoot,{recursive:true,force:true});}
  });
  it('fences/disconnects the actual admitted child even when exact child-reference readback fails before adoption',async()=>{
    const {controller,gate}=await fixture();h.failAt('readback');accept();await controller.settled();
    expect(h.admit).toHaveBeenCalledOnce();expect(h.fenceAdmitted).toHaveBeenCalledExactlyOnceWith(h.restored,h.fresh);
    expect(h.trace).toContain('fresh-disconnect');expect(h.trace).not.toContain('adopt');expect(h.trace).not.toContain('resume');
    expect(controller.status()?.phase).toBe('failed');expect(gate.available()).toBe(false);accept();await controller.settled();expect(h.admit).toHaveBeenCalledOnce();
  });
  it('keeps selection_required distinct from an available selected ledger',async()=>{
    const {controller}=await fixture();h.setRuntime('selection_required');accept();await controller.settled();expect(controller.status()?.runtime).toBe('selection_required');
  });
  it('passes the verified policy receipt to exact child startup on the supplied owner lease without fallback',async()=>{
    const lease={} as ActualRuntimeLockLease;const api=h.old as unknown as OwnedApiController;
    await startOwnedApiWithVerifiedRestorePolicy(root,lease,api,ownerBootId,{kind:'observe-current'});
    expect(h.old.start).toHaveBeenCalledWith({kind:'observe-current'},h.receipt);
  });
});
