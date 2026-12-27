import {mkdtemp,mkdir,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import type * as RuntimeLock from '../../../scripts/actual-runtime-lock.mjs';
import {withActualRuntimeLockLease} from '../../../scripts/actual-runtime-lock.mjs';
import {prepareApprovedRestoreInventoryProbe,assertApprovedRestoreInventoryProbe,readApprovedRestoreInventoryProbeGrant,readApprovedRestoreInventoryProbeGrantForMarker,releaseApprovedRestoreInventoryProbe,type RestoreInventoryProbeScope} from '../../../scripts/approved-restore-inventory-probe.js';
import {initialApprovedRestoreStartupRecord,nextApprovedRestoreStartupRecord} from '../../../scripts/approved-restore-startup-record.js';
import {prepareApprovedRestoreInventoryMarker,assertApprovedRestoreInventoryGrant,readApprovedRestoreInventoryMarkerScope} from '../../../scripts/approved-restore-inventory-marker.js';
import {prepareApprovedRestoreApiPrebind,assertApprovedRestoreApiPrebind,consumeApprovedRestoreApiPrebind,assertApprovedRestoreApiPrebindConsumed} from '../../../scripts/approved-restore-api-prebind.js';
import {restoredJournalNames} from '../../../scripts/maintenance-restored-api-provenance.mjs';
import type * as Actual from '@personal-budget/actual-adapter';
const seam=vi.hoisted(()=>({running:vi.fn(),inventory:vi.fn(),authority:vi.fn(),config:vi.fn(),contract:vi.fn(),init:vi.fn(),shutdown:vi.fn(),getRemoteBudgets:vi.fn(),verifySingleUserServer:vi.fn(),owner:vi.fn(),transcript:vi.fn()}));
vi.mock('../../../scripts/approved-restore-running-transition.js',()=>({assertApprovedRestoreRunningTransition:seam.running,assertApprovedRestoreRunningTransitionForInventory:seam.inventory}));
vi.mock('../../../scripts/actual-runtime-lock.mjs',async original=>({...await original<typeof RuntimeLock>(),assertApprovedRuntimeOwnerLease:seam.owner}));
vi.mock('../../../scripts/approved-restore-journal.js',()=>({readApprovedInstalledRestoreTranscript:seam.transcript}));
vi.mock('../../../scripts/approved-restore-review.js',()=>({assertApprovedRestoreOperationAuthority:seam.authority}));
vi.mock('../../../scripts/actual-runtime-preflight.js',()=>({readApprovedLocalConfig:seam.config}));
vi.mock('@personal-budget/actual-adapter',async original=>({...await original<typeof Actual>(),createActualApiContract:seam.contract}));
function controlledClock(){let offset=0;const wall=Date.now(),mono=Math.floor(performance.now()),a=vi.spyOn(Date,'now').mockImplementation(()=>wall+offset),b=vi.spyOn(performance,'now').mockImplementation(()=>mono+offset);return {advance:(ms:number)=>{offset+=ms;},restore:()=>{a.mockRestore();b.mockRestore();}};}
const roots:string[]=[];afterEach(async()=>{vi.resetAllMocks();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const hash=(n:number)=>n.toString(16).padStart(64,'0'),uuid=(n:string)=>n.repeat(8)+'-0000-4000-8000-'+n.repeat(12),identity={dev:'1',ino:'2',uid:'1000',gid:'1000',mode:String(0o40700)};
const row={fileId:uuid('7'),groupId:uuid('8'),name:'Synthetic',deleted:false,encryptKeyId:null};
async function fixture(fn:(scope:RestoreInventoryProbeScope,root:string)=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'pb-inventory-test-'));roots.push(root);await mkdir(join(root,'.local','hardened'),{recursive:true,mode:0o700});
  await withActualRuntimeLockLease(root,async lease=>{
    const base=initialApprovedRestoreStartupRecord({operationId:uuid('1'),ownerBootId:uuid('2'),previousApiBootId:uuid('3'),previousContextKey:hash(1),previousMovementContext:hash(2),installedRecordHash:hash(3),transcriptHash:hash(4),enrollmentIntentHash:hash(5),enrollmentCreatedHash:hash(6),containerId:hash(7),imageId:'sha256:'+hash(8),platform:'linux/amd64',actualIdentity:identity,cacheIdentity:{...identity,ino:'3'}});
    const record=nextApprovedRestoreStartupRecord(base,{kind:'actual-started',mountIdentity:identity});
    const scope=[root,lease,...Array.from({length:11},()=>Object.freeze({}))] as RestoreInventoryProbeScope;
    const authority={reservation:{contextKey:base.previousContextKey,operationId:base.operationId,ownerBootId:base.ownerBootId,apiBootId:base.previousApiBootId,expectedMovementContext:base.previousMovementContext},selectedContinuity:{},pausedProof:{}};
    seam.owner.mockResolvedValue({ownerBootId:base.ownerBootId,imageId:base.imageId,platform:base.platform,ports:{api:3000,frontend:4173,private:27111}});seam.transcript.mockResolvedValue({installedRecordHash:base.installedRecordHash,transcriptHash:base.transcriptHash});seam.running.mockResolvedValue({record});seam.authority.mockResolvedValue(authority);seam.config.mockResolvedValue({values:{ACTUAL_SERVER_URL:'http://127.0.0.1:5006',ACTUAL_SERVER_PASSWORD:'synthetic-never-real'}});seam.init.mockImplementation(async(input:{dataDir:string})=>{expect(input.dataDir.startsWith(join(await realpath(tmpdir()),'pb-restored-inventory-probe-'))).toBe(true);roots.push(input.dataDir);});seam.contract.mockReturnValue({init:seam.init,shutdownWithoutBudgetSync:seam.shutdown,getRemoteBudgets:seam.getRemoteBudgets,verifySingleUserServer:seam.verifySingleUserServer});seam.getRemoteBudgets.mockResolvedValue([row]);
    seam.inventory.mockImplementation(async(...args)=>{expect(args.slice(0,13)).toEqual(scope);await readApprovedRestoreInventoryMarkerScope(...args as Parameters<typeof readApprovedRestoreInventoryMarkerScope>);});
    await fn(scope,root);
  });
}
describe.skipIf(process.platform!=='linux')('private actual running inventory marker, synthetic authority and SDK only',()=>{
 it('read-only unselected probe, private rows, immutable marker and scoped grant',()=>fixture(async(scope,root)=>{
   const proof=await prepareApprovedRestoreInventoryProbe(...scope);const summary=await assertApprovedRestoreInventoryProbe(...scope,proof),grant=await readApprovedRestoreInventoryProbeGrant(...scope,proof);
   expect(summary.previousBudget).toBe('absent');expect(grant.inventory).toEqual([row]);expect(seam.getRemoteBudgets).toHaveBeenCalledTimes(2);expect(seam.shutdown).toHaveBeenCalledOnce();expect(await readdir(grant.probeDirectory)).toEqual([]);
   const marker=await prepareApprovedRestoreInventoryMarker(...scope,proof);const issued=await assertApprovedRestoreInventoryGrant(...scope,proof,marker);expect(issued.record.phase).toBe('inventory-observed');expect(issued.inventory).toEqual([row]);expect((await readdir(join(root,'.local','hardened'))).some(n=>n.endsWith('.inventory-observed.json'))).toBe(true);
   await expect(prepareApprovedRestoreInventoryMarker(...scope,proof)).rejects.toThrow();await expect(assertApprovedRestoreInventoryGrant(...scope,proof,{})).rejects.toThrow();await releaseApprovedRestoreInventoryProbe(...scope,proof);
 }));
 it('durably bound marker remains historical only after original observation expiry',()=>fixture(async(scope)=>{
   const clock=controlledClock();try{const probe=await prepareApprovedRestoreInventoryProbe(...scope),marker=await prepareApprovedRestoreInventoryMarker(...scope,probe);await expect(assertApprovedRestoreInventoryProbe(...scope,probe)).rejects.toThrow();clock.advance(121_000);const historical=await assertApprovedRestoreInventoryGrant(...scope,probe,marker);expect(historical.inventory).toEqual([row]);await expect(readApprovedRestoreInventoryProbeGrant(...scope,probe)).rejects.toThrow();await expect(assertApprovedRestoreInventoryGrant(...scope,probe,{})).rejects.toThrow();const foreign=[scope[0],{},...scope.slice(2)] as RestoreInventoryProbeScope;await expect(assertApprovedRestoreInventoryGrant(...foreign,probe,marker)).rejects.toThrow();expect(seam.getRemoteBudgets).toHaveBeenCalledTimes(2);await releaseApprovedRestoreInventoryProbe(...scope,probe);}finally{clock.restore();}
 }));
 it('historical inventory cannot be used with changed marker bytes or a foreign marker proof',()=>fixture(async(scope,root)=>{
   const clock=controlledClock();try{const probe=await prepareApprovedRestoreInventoryProbe(...scope),marker=await prepareApprovedRestoreInventoryMarker(...scope,probe);clock.advance(121_000);
   await expect(readApprovedRestoreInventoryProbeGrantForMarker(...scope,probe,{})).rejects.toThrow();const hard=join(root,'.local','hardened'),name=(await readdir(hard)).find(n=>n.endsWith('.inventory-observed.json'));if(!name)throw Error('Missing fixture marker');await writeFile(join(hard,name),'changed synthetic marker\n');
   await expect(readApprovedRestoreInventoryProbeGrantForMarker(...scope,probe,marker)).rejects.toThrow();await expect(prepareApprovedRestoreApiPrebind(...scope,probe,marker)).rejects.toThrow();expect(seam.getRemoteBudgets).toHaveBeenCalledTimes(2);
   }finally{clock.restore();}
 }));
 it('expired original observation cannot create a marker or issue another attempt',()=>fixture(async(scope,root)=>{
   const clock=controlledClock();try{const probe=await prepareApprovedRestoreInventoryProbe(...scope);clock.advance(120_000);await expect(prepareApprovedRestoreInventoryMarker(...scope,probe)).rejects.toThrow();await expect(prepareApprovedRestoreInventoryMarker(...scope,probe)).rejects.toThrow();expect((await readdir(join(root,'.local','hardened'))).some(n=>n.endsWith('.inventory-observed.json'))).toBe(false);await expect(readApprovedRestoreInventoryProbeGrant(...scope,probe)).rejects.toThrow();}finally{clock.restore();}
 }));
 it('late durable marker verification poisons the observation and retains evidence',()=>fixture(async(scope,root)=>{
   const clock=controlledClock();try{const probe=await prepareApprovedRestoreInventoryProbe(...scope),original=seam.inventory.getMockImplementation()!;seam.inventory.mockImplementationOnce(async(...args)=>{await original(...args);clock.advance(120_000);});await expect(prepareApprovedRestoreInventoryMarker(...scope,probe)).rejects.toThrow();expect((await readdir(join(root,'.local','hardened'))).some(n=>n.endsWith('.inventory-observed.json'))).toBe(true);expect(await readdir(seam.init.mock.calls[0]![0].dataDir)).toEqual([]);await expect(prepareApprovedRestoreInventoryMarker(...scope,probe)).rejects.toThrow();await expect(readApprovedRestoreInventoryProbeGrant(...scope,probe)).rejects.toThrow();}finally{clock.restore();}
 }));
 it('prebind reserves fresh boot, exact private grant and one-use actual inert child',()=>fixture(async(scope,root)=>{
   const probe=await prepareApprovedRestoreInventoryProbe(...scope),marker=await prepareApprovedRestoreInventoryMarker(...scope,probe),full=[...scope,probe,marker] as const;
   const clock=controlledClock();
   const proof=await prepareApprovedRestoreApiPrebind(...full),view=await assertApprovedRestoreApiPrebind(...full,proof);
   expect(view.selection).toEqual({kind:'selection-required'});expect(await assertApprovedRestoreApiPrebind(...full,proof)).toBe(view);
   const hard=join(root,'.local','hardened');await mkdir(join(hard,'.full-restore-journal'),{mode:0o700});
   for(const name of restoredJournalNames)await writeFile(join(hard,'.full-restore-journal',name),'synthetic only\n',{mode:0o600});
   for(const name of ['intent','actual-started'].map(p=>'.full-restore-preserved-startup-'+view.operationId+'.'+p+'.json').concat(['intent','created'].map(p=>'.full-restore-preserved-cache-'+view.operationId+'.'+p+'.json')))await writeFile(join(hard,name),'synthetic only\n',{mode:0o600});
   const child=spawn(process.execPath,['-e',"process.on('message',()=>{});process.on('disconnect',()=>process.exit(0));"],{stdio:['ignore','ignore','ignore','ipc']});const exited=once(child,'exit');
   try{clock.advance(121_000);expect(await assertApprovedRestoreApiPrebind(...full,proof)).toBe(view);expect(()=>assertApprovedRestoreApiPrebindConsumed(full as unknown as Parameters<typeof assertApprovedRestoreApiPrebindConsumed>[0],proof,child)).toThrow();const outcomes=await Promise.allSettled([consumeApprovedRestoreApiPrebind(...full,proof,child),consumeApprovedRestoreApiPrebind(...full,proof,child)]);expect(outcomes.filter(x=>x.status==='fulfilled')).toHaveLength(1);const result=outcomes.find(x=>x.status==='fulfilled');if(!result||result.status!=='fulfilled')throw Error('Missing synthetic receipt');const consumed=result.value;expect(consumed.view).toBe(view);expect(()=>assertApprovedRestoreApiPrebindConsumed(full as unknown as Parameters<typeof assertApprovedRestoreApiPrebindConsumed>[0],proof,child)).not.toThrow();expect(()=>assertApprovedRestoreApiPrebindConsumed(full as unknown as Parameters<typeof assertApprovedRestoreApiPrebindConsumed>[0],proof,{})).toThrow();expect(consumed.grant).toMatchObject({childPid:child.pid,parentPid:process.pid,operationId:view.operationId,freshApiBootId:view.freshApiBootId});expect(consumed.grant.journalRecords).toHaveLength(22);
    clock.advance(120_000);expect(()=>assertApprovedRestoreApiPrebindConsumed(full as unknown as Parameters<typeof assertApprovedRestoreApiPrebindConsumed>[0],proof,child)).toThrow();await expect(consumeApprovedRestoreApiPrebind(...full,proof,child)).rejects.toThrow();
   }finally{clock.restore();if(child.connected)child.disconnect();await exited;await releaseApprovedRestoreInventoryProbe(...scope,probe);}
 }));
 it('running authority unavailable before SDK or scratch',()=>fixture(async scope=>{seam.running.mockRejectedValueOnce(Error('denied'));await expect(prepareApprovedRestoreInventoryProbe(...scope)).rejects.toThrow();expect(seam.contract).not.toHaveBeenCalled();expect(seam.init).not.toHaveBeenCalled();}));
});
