import {createHash,randomUUID} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseRetiredRestoreAdmissionGrant,parseRestoredPolicyStartupGrant,verifyRetiredRestoreAdmission} from '../../../scripts/maintenance-restored-retired-provenance.mjs';
import {bindOwnedTransport} from '../../../scripts/maintenance-owner-transport.mjs';
import {describe,expect,it} from 'vitest';
import {parseRestoredOwnedChildGrant,restoredJournalNames,verifyRestoredOwnedChildProvenance} from '../../../scripts/maintenance-restored-api-provenance.mjs';
const hash=(n:number)=>n.toString(16).padStart(64,'0'),identity={dev:'1',ino:'7',uid:'1000',gid:'1000',mode:String(0o40700)};
function evidence(name:string,n:number){return {name,identity:{...identity,ino:String(n),mode:String(0o100600),nlink:'1',size:'48',mtimeNs:'1',ctimeNs:'1'},digest:hash(n)};}
function syntheticGrant(){const operationId=randomUUID(),inventory=[{fileId:randomUUID(),groupId:randomUUID(),name:'Synthetic',deleted:false,encryptKeyId:null}];const markers=['intent','actual-started','inventory-observed'].map(p=>'.full-restore-preserved-startup-'+operationId+'.'+p+'.json').concat(['intent','created'].map(p=>'.full-restore-preserved-cache-'+operationId+'.'+p+'.json')).map((n,i)=>evidence(n,i+2));
 return {version:1,kind:'restored-sdk-startup',historyDigest:null,ownerBootId:randomUUID(),operationId,previousApiBootId:randomUUID(),freshApiBootId:randomUUID(),previousContextKey:hash(1),previousMovementContext:hash(2),childPid:123,parentPid:124,installedRecordHash:hash(3),enrollmentRecordHash:hash(4),imageId:'sha256:'+hash(5),platform:'linux/amd64',cacheIdentity:identity,inventoryDigest:createHash('sha256').update(JSON.stringify(inventory)).digest('hex'),inventory,probeDirectory:'/tmp/pb-restored-inventory-probe-test01',markers,journalRecords:restoredJournalNames.map((name,i)=>evidence(name,100+i)),lock:evidence('.runtime-operation.lock',50)};}
describe('restored child private grant',()=>{
 it('strict parser accepts bounded structural grant yet no ordinary process authority',async()=>{const input=syntheticGrant(),g=parseRestoredOwnedChildGrant(input);expect(g).toEqual(input);expect(Object.isFrozen(g.markers[0]!.identity)).toBe(true);await expect(verifyRestoredOwnedChildProvenance('/untrusted',{ownerBootId:g.ownerBootId,bootId:g.freshApiBootId,privatePort:27111},g)).rejects.toThrow();});
 it.each([{historyDigest:undefined},{historyDigest:'invalid'},{kind:'backup'},{childPid:0},{previousMovementContext:hash(1)},{inventoryDigest:hash(8)},{extra:true},{markers:[]},{journalRecords:[]},{lock:undefined},{probeDirectory:'/wrong'}])('rejects malformed, incomplete or stale structural wire %s',patch=>expect(()=>parseRestoredOwnedChildGrant({...syntheticGrant(),...patch})).toThrow());
 it('rejects getter, bad marker path and repeated inventory',()=>{const input=syntheticGrant();Object.defineProperty(input,'childPid',{get:()=>123});expect(()=>parseRestoredOwnedChildGrant(input)).toThrow();const g=syntheticGrant();g.markers[0]!.name='/tmp/other';expect(()=>parseRestoredOwnedChildGrant(g)).toThrow();const r=syntheticGrant();r.inventory.push(r.inventory[0]!);r.inventoryDigest=createHash('sha256').update(JSON.stringify(r.inventory)).digest('hex');expect(()=>parseRestoredOwnedChildGrant(r)).toThrow();});
});

function waitMessage(child:ChildProcess,kind:string):Promise<Record<string,unknown>>{return new Promise((resolve,reject)=>{
 const timer=setTimeout(()=>finish(Error('Synthetic child acknowledgement timeout')),10000);
 const message=(value:Record<string,unknown>)=>{if(value.kind===kind)finish(undefined,value);else if(value.kind==='owned-api-failed')finish(Error('Synthetic child failed'));};
 const exit=()=>finish(Error('Synthetic child exited'));function finish(error?:Error,value?:Record<string,unknown>){clearTimeout(timer);child.off('message',message);child.off('exit',exit);if(error)reject(error);else resolve(value!);}child.on('message',message);child.once('exit',exit);
});}
describe.skipIf(process.platform!=='linux')('actual ephemeral restored child IPC; synthetic SDK callback only',()=>{
 it.each([true,false])('keeps restored API fenced and binds fresh prior-selection status=%s',async present=>{
  const raw=syntheticGrant(),movement=hash(80),key=createHash('sha256').update('personal-budget:actual:').update(raw.inventory[0]!.fileId).digest('hex');if(present)raw.previousContextKey=key;
  const uri=(p:string)=>pathToFileURL(resolve(p)).href;
  const source=[
   'import Fastify from '+JSON.stringify(uri('node_modules/fastify/fastify.js'))+';',
   'import {serveOwnedApiChild} from '+JSON.stringify(uri('scripts/maintenance-owned-api-lifecycle.mjs'))+';',
   "serveOwnedApiChild(async()=>{throw Error('ordinary startup forbidden');},0,async(trusted,_ownership,grant)=>{",
   'const active='+String(present)+'?grant.previousContextKey:null;',
   'const app=Fastify({serverFactory:trusted.serverFactory});trusted.installOuterAdmission(app);trusted.onMovementContext(()=>active?'+JSON.stringify(movement)+':null);',
   "app.get('/health',async()=>({status:'ok'}));const budgetContext={getActiveBudgetKey:()=>active,firstBudgetCreationPending:async()=>false};",
   "return {app,budgetContext,close:()=>app.close(),admitRestored:async(_grant,_ready)=>{},restoredReadiness:{contextKey:active,status:active?'configured':'budget_selection_required',cacheLocalId:active?'55555555-5555-4555-8555-555555555555':null,assertCacheState:async()=>{},",
   'inventoryDigest:grant.inventoryDigest,inventoryKeys:'+JSON.stringify([key])+'}};});'
  ].join('\n');
  const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',source],{cwd:resolve('.'),stdio:['ignore','ignore','inherit','ipc'],env:{PATH:process.env.PATH}}),exited=once(child,'exit');
  const transport=await bindOwnedTransport(child);
  try{const grant={...raw,childPid:child.pid!,parentPid:process.pid};const first=waitMessage(child,'owned-api-restored-ready');child.send({version:1,kind:'owned-api-start-restored',ownerBootId:grant.ownerBootId,bootId:grant.freshApiBootId,key:hash(100),privatePort:transport.port,grant});const result=await first;
   expect(result).toMatchObject({operationId:grant.operationId,bootId:grant.freshApiBootId,status:present?'configured':'budget_selection_required',contextKey:present?key:null,movementContext:present?movement:null,cacheLocalId:present?'55555555-5555-4555-8555-555555555555':null});
   const check=waitMessage(child,'owned-api-restored-fenced-ready');child.send({version:1,kind:'owned-api-admit',bootId:grant.freshApiBootId,operationId:grant.operationId});child.send({version:1,kind:'owned-api-check-restored-fenced',bootId:grant.freshApiBootId,operationId:grant.operationId});expect(await check).toEqual({...result,kind:'owned-api-restored-fenced-ready'});
   expect((await fetch('http://127.0.0.1:'+result.port+'/health')).status).toBe(503);
   const retired={version:1,kind:'retired-restore-admission',ownerBootId:grant.ownerBootId,operationId:grant.operationId,freshApiBootId:grant.freshApiBootId,retiredHistoryHash:hash(501),policyHash:hash(502),inventoryDigest:grant.inventoryDigest,contextKey:result.contextKey,movementContext:result.movementContext,cacheLocalId:result.cacheLocalId};
   const admitted=waitMessage(child,'owned-api-restored-admitted');child.send({version:1,kind:'owned-api-admit-restored',bootId:grant.freshApiBootId,operationId:grant.operationId,grant:retired});expect(await admitted).toEqual({...result,kind:'owned-api-restored-admitted'});expect(transport.open(child)).toBe(true);
   const stopId=randomUUID();await transport.pause();const drained=waitMessage(child,'backup-drained');child.send({version:1,kind:'owned-api-drain',bootId:grant.freshApiBootId,operationId:stopId});expect(await drained).toMatchObject({operationId:stopId});const closed=waitMessage(child,'backup-closed'),privateClosed=transport.close();child.send({version:1,kind:'owned-api-close',bootId:grant.freshApiBootId,operationId:stopId});expect(await closed).toMatchObject({operationId:stopId});await privateClosed;await exited;
  }finally{const closing=transport.close();if(child.connected)child.disconnect();await closing;await exited;}
 });
});

it('strict retired and routine policy receipts do not grant ordinary process authority',async()=>{const startup=parseRestoredOwnedChildGrant(syntheticGrant()),grant={version:1,kind:'retired-restore-admission',ownerBootId:startup.ownerBootId,operationId:startup.operationId,freshApiBootId:startup.freshApiBootId,retiredHistoryHash:hash(201),policyHash:hash(202),inventoryDigest:startup.inventoryDigest,contextKey:null,movementContext:null,cacheLocalId:null};expect(parseRetiredRestoreAdmissionGrant(grant)).toEqual(grant);expect(()=>parseRetiredRestoreAdmissionGrant({...grant,cacheLocalId:randomUUID()})).toThrow();expect(()=>parseRetiredRestoreAdmissionGrant({...grant,ownerBootId:grant.operationId})).toThrow();await expect(verifyRetiredRestoreAdmission('/untrusted',{ownerBootId:startup.ownerBootId,bootId:startup.freshApiBootId,privatePort:27111},startup,grant,grant)).rejects.toThrow();const regular={version:1,kind:'restored-cache-policy',ownerBootId:randomUUID(),apiBootId:randomUUID(),operationId:startup.operationId,retiredHistoryHash:hash(201),policyHash:hash(202),imageId:startup.imageId,platform:startup.platform,parentPid:123,childPid:124};expect(parseRestoredPolicyStartupGrant(regular)).toEqual(regular);expect(()=>parseRestoredPolicyStartupGrant({...regular,childPid:123})).toThrow();});
