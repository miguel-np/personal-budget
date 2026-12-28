import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { BackupCreation, type BackupCreationAuthority } from '../src/backup-creation.js';
import { BackupRestoration, parseRestoreArchiveSelections, RestorationError } from '../src/backup-restoration.js';
import { registerBackupCreationRoutes } from '../src/backup-creation-routes.js';
import { registerBackupRestorationRoutes } from '../src/backup-restoration-routes.js';
import { registerBackupInventoryRoute } from '../src/backup-inventory-route.js';
import { unavailableBackupInventory, type BackupInventory } from '../src/backup-inventory.js';
import type { BackupCreationFilesystem } from '../src/backup-creation-filesystem.js';

const h=(digit:string)=>digit.repeat(64);
const uuid=(digit:string)=>digit.repeat(8)+'-0000-4000-8000-'+digit.repeat(12);
const directory=(ino:string)=>({dev:'1',ino,uid:'1000',gid:'1000',mode:'16832'});
const directories={root:directory('1'),local:directory('2'),hardened:directory('3'),backups:directory('4'),actual:directory('5'),appState:directory('6'),legacy:directory('7')};
const file=(ino:string,size:string)=>({...directory(ino),mode:'33152',nlink:'1',size,mtimeNs:'1',ctimeNs:'1'});
const candidate={label:'personal-budget-20261226T120000Z-'+uuid('9')+'.tar.gz.enc',archive:file('8','64'),sidecar:file('9','32')};
const key=file('10','32');
const authenticated={source:candidate,createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:64,schemaVersion:4,verification:'authenticated_same_approved_runtime',ciphertextDigest:h('1'),manifestDigest:h('2'),imageId:'sha256:'+h('3'),platform:'linux/amd64' as const};
const inventory:BackupInventory={availability:'available',complete:true,totalRecognized:1,otherCandidateCount:0,key:'present_structurally',operation:'not_available_from_web',
  entries:[{label:candidate.label,sizeBytes:64,modifiedAt:authenticated.createdAt,checksum:'present',verification:'not_verified'}]};
const empty:BackupInventory={...inventory,key:'missing',totalRecognized:0,entries:[]};
const initialFs:BackupCreationFilesystem={available:true,key:'existing',keyExpectation:{kind:'existing',identity:key},directories,requiredBytes:'1024'};
const absentFs:BackupCreationFilesystem={available:true,key:'will_create',keyExpectation:{kind:'absent',empty:true,backupDirectory:directories.backups},directories,requiredBytes:'1024'};
const initialAuthority:BackupCreationAuthority={available:true,reason:'ready',runtimeFingerprint:h('c'),maintenanceFingerprint:h('d')};
const movement=h('b');
const apps:ReturnType<typeof Fastify>[]=[];
afterEach(async()=>{vi.useRealTimers();await Promise.all(apps.splice(0).map(app=>app.close()));});
function controllerFixture(){
  const readBudget=vi.fn(async()=>({key:h('a'),movementContext:movement}));
  const readAuthority=vi.fn<()=>Promise<BackupCreationAuthority>>(async()=>initialAuthority);
  const readFilesystem=vi.fn<()=>Promise<BackupCreationFilesystem>>(async()=>initialFs);
  const afterResponse=vi.fn();
  const runtime={ownerBootId:uuid('2'),apiBootId:uuid('3'),readAuthority,readFilesystem,afterResponse};
  const creation=new BackupCreation(runtime,readBudget);
  const restoreRuntime={imageId:authenticated.imageId,platform:authenticated.platform,readCandidates:vi.fn(async()=>[candidate]),verifySource:vi.fn(async()=>authenticated),afterResponse:vi.fn()};
  const restoration=new BackupRestoration(creation,restoreRuntime);
  return {creation,restoration,runtime,restoreRuntime,readBudget,readAuthority,readFilesystem};
}
async function routes(options:{create?:boolean;restore?:boolean;reader?:boolean}={}){
  const f=controllerFixture(),app=Fastify();apps.push(app);
  const read=vi.fn(async()=>inventory),active=vi.fn(async()=>true);
  await registerBackupInventoryRoute(app,options.reader===false?undefined:read,active,options.create===false?undefined:f.creation,options.restore===false?undefined:f.restoration);
  await registerBackupCreationRoutes(app,f.creation);
  await registerBackupRestorationRoutes(app,f.restoration);
  const status=(query='')=>app.inject({url:'/api/v1/backups/status'+query});
  const post=(kind:'create'|'restore',phase:'preview'|'commit',payload:unknown,query='')=>app.inject({method:'POST',url:'/api/v1/backups/'+kind+'/'+phase+query,payload:payload as object});
  const postCommitLive=async(kind:'create'|'restore',payload:unknown)=>{
    const base=await app.listen({host:'127.0.0.1',port:0});
    const response=await fetch(base+'/api/v1/backups/'+kind+'/commit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
    return {status:response.status,data:await response.json()};
  };
  return {...f,app,read,active,status,post,postCommitLive};
}
const createBody={expectedMovementContext:movement};
function assertNoDelivery(f:ReturnType<typeof controllerFixture>){
  expect(f.runtime.afterResponse).not.toHaveBeenCalled();expect(f.restoreRuntime.afterResponse).not.toHaveBeenCalled();
}
it('metadata-only inventory reports unsupported, missing key, stale context and malformed queries without granting an operation',async()=>{
  const unsupported=await routes({reader:false});expect((await unsupported.status()).json().data).toEqual(unavailableBackupInventory());expect(unsupported.active).not.toHaveBeenCalled();
  const readOnly=await routes({create:false,restore:false});expect((await readOnly.status()).json().data).toEqual(inventory);
  const f=await routes();
  expect((await f.status('?path=/private')).statusCode).toBe(400);expect(f.read).not.toHaveBeenCalled();
  f.active.mockRejectedValueOnce(Error('private path'));expect((await f.status()).statusCode).toBe(503);
  f.active.mockResolvedValueOnce(false);expect((await f.status()).statusCode).toBe(503);
  f.read.mockRejectedValueOnce(Error('private path'));
  const failed=await f.status();expect(failed.json().data.creation).toEqual({available:false,reason:'unsupported'});expect(failed.body).not.toContain('private path');
  for(const unsafe of [{...empty,complete:false},{...empty,totalRecognized:1},{...empty,otherCandidateCount:1},{...inventory,key:'unsafe' as const}]){
    f.read.mockResolvedValueOnce(unsafe);expect((await f.status()).json().data.creation).toEqual({available:false,reason:'key_unavailable'});
  }
  f.read.mockResolvedValueOnce(empty);
  expect((await f.status()).json().data.creation).toEqual({available:false,reason:'key_unavailable'});
  f.read.mockResolvedValueOnce(empty);f.readFilesystem.mockResolvedValue(absentFs);
  const available=await f.status();expect(available.json().data.creation).toEqual({available:true,reason:'ready'});expect(available.json().data.restoration.available).toBe(false);assertNoDelivery(f);
});
it('portable HTTP creation and restore contracts reject malformed fields, queries and stale context before dispatch',async()=>{
  const f=await routes();
  for(const kind of ['create','restore'] as const){
    const body=kind==='create'?createBody:{...createBody,archiveSelectionId:uuid('9')};
    for(const payload of [{...body,path:'/private'},{...body,expectedMovementContext:'invalid'}])expect((await f.post(kind,'preview',payload)).statusCode).toBe(400);
    expect((await f.post(kind,'preview',body,'?unexpected=true')).statusCode).toBe(400);
    for(const payload of [{...createBody,reviewToken:uuid('9'),confirmed:false},{...createBody,reviewToken:'invalid',confirmed:true},{...createBody,reviewToken:uuid('9'),confirmed:true,path:'/private'}])expect((await f.post(kind,'commit',payload)).statusCode).toBe(400);
    expect((await f.post(kind,'commit',{...createBody,reviewToken:uuid('9'),confirmed:true},'?unexpected=true')).statusCode).toBe(400);
    expect((await f.post(kind,'commit',{...createBody,reviewToken:uuid('9'),confirmed:true})).statusCode).toBe(409);
  }
  expect((await f.post('create','preview',{expectedMovementContext:h('e')})).json().error.code).toBe('MOVEMENT_CONTEXT_CHANGED');
  const id=(await f.status()).json().data.restoration.selections[0].archiveSelectionId;
  expect((await f.post('restore','preview',{expectedMovementContext:h('e'),archiveSelectionId:id})).json().error.code).toBe('MOVEMENT_CONTEXT_CHANGED');
  assertNoDelivery(f);
});
it('portable creation review delivers only the exact response and keeps both actions blocked afterward',async()=>{
  const f=await routes({restore:false});
  const preview=await f.post('create','preview',createBody);
  expect(preview.statusCode).toBe(200);expect(preview.headers['cache-control']).toBe('no-store');
  const value=preview.json().data;
  assertNoDelivery(f);
  const committed=await f.postCommitLive('create',{...createBody,reviewToken:value.reviewToken,confirmed:true});
  expect(committed.status).toBe(202);expect(committed.data.data).toEqual({operationId:value.operationId,request:'submitted'});
  await vi.waitFor(()=>expect(f.runtime.afterResponse).toHaveBeenCalledOnce());
  expect((await f.post('create','commit',{...createBody,reviewToken:value.reviewToken,confirmed:true})).statusCode).toBe(409);
  expect((await f.status()).json().data.creation).toEqual({available:false,reason:'maintenance_pending'});
  expect(f.restoreRuntime.afterResponse).not.toHaveBeenCalled();
});
it('portable restoration review cannot replay and only reports an accepted response, not completion',async()=>{
  const f=await routes();
  const id=(await f.status()).json().data.restoration.selections[0].archiveSelectionId;
  const preview=await f.post('restore','preview',{...createBody,archiveSelectionId:id});
  expect(preview.statusCode).toBe(200);expect(preview.headers['cache-control']).toBe('no-store');
  const value=preview.json().data;expect(value.source).toEqual({createdAt:authenticated.createdAt,sizeBytes:64,schemaVersion:4,verification:'authenticated_same_approved_runtime'});
  assertNoDelivery(f);
  const payload={...createBody,reviewToken:value.reviewToken,confirmed:true};
  const committed=await f.postCommitLive('restore',payload);expect(committed.status).toBe(202);expect(committed.data.data).toEqual({operationId:value.operationId,request:'submitted'});
  await vi.waitFor(()=>expect(f.restoreRuntime.afterResponse).toHaveBeenCalledOnce());
  expect((await f.post('restore','commit',payload)).statusCode).toBe(409);
  const status=(await f.status()).json().data;
  expect(status.creation).toEqual({available:false,reason:'maintenance_pending'});
  expect(status.restoration).toEqual({available:false,reason:'maintenance_pending',selections:[]});
  expect(f.runtime.afterResponse).not.toHaveBeenCalled();
});
it('HTTP route sanitizes unrecognized failures, preserving typed restoration errors',async()=>{
  const f=await routes();
  vi.spyOn(f.creation,'preview').mockRejectedValueOnce(Error('private source /path'));
  vi.spyOn(f.creation,'reserve').mockRejectedValueOnce(Error('private source /path'));
  vi.spyOn(f.restoration,'preview').mockRejectedValueOnce(new RestorationError(422,'RESTORE_SOURCE_NOT_VERIFIED','No se pudo verificar.'));
  vi.spyOn(f.restoration,'reserve').mockRejectedValueOnce(Error('private source /path'));
  for(const kind of ['create','restore'] as const){
    const preview=await f.post(kind,'preview',kind==='create'?createBody:{...createBody,archiveSelectionId:uuid('9')});
    expect(preview.statusCode).toBe(kind==='create'?503:422);expect(preview.body).not.toContain('/path');
    const commit=await f.post(kind,'commit',{...createBody,reviewToken:uuid('9'),confirmed:true});
    expect(commit.statusCode).toBe(503);expect(commit.body).not.toContain('/path');
  }
  assertNoDelivery(f);
});
it('controller detects malformed, changing or unavailable authority and filesystem before any review',async()=>{
  const f=controllerFixture();
  f.readBudget.mockRejectedValueOnce(Error('private'));expect(await f.creation.capability()).toEqual({available:false,reason:'budget_unavailable'});
  f.readAuthority.mockRejectedValueOnce(Error('private'));expect(await f.creation.capability()).toEqual({available:false,reason:'owner_unverified'});
  f.readAuthority.mockResolvedValueOnce({available:false,reason:'space_unavailable'});expect(await f.creation.capability()).toEqual({available:false,reason:'space_unavailable'});
  f.readFilesystem.mockRejectedValueOnce(Error('private'));expect(await f.creation.capability()).toEqual({available:false,reason:'unsupported'});
  f.readFilesystem.mockResolvedValueOnce({available:true} as never);expect(await f.creation.capability()).toEqual({available:false,reason:'unsupported'});
  f.readFilesystem.mockResolvedValueOnce({available:false,reason:'key_unavailable'});expect(await f.creation.capability()).toEqual({available:false,reason:'key_unavailable'});
  f.readFilesystem.mockResolvedValueOnce({...absentFs,keyExpectation:{kind:'absent',empty:true,backupDirectory:directory('99')}});expect(await f.creation.capability()).toEqual({available:false,reason:'key_unavailable'});
  f.readAuthority.mockResolvedValueOnce(initialAuthority).mockResolvedValueOnce({...initialAuthority,maintenanceFingerprint:h('e')});expect(await f.creation.capability()).toEqual({available:false,reason:'owner_unverified'});
  assertNoDelivery(f);
});
it.each(['runtime','key','context','expiry','owner','api'] as const)('creation confirmation is consumed if %s drifts, with no dispatch or retained false success',async kind=>{
  const f=controllerFixture();
  const preview=await f.creation.preview(movement);
  if(kind==='runtime')f.readAuthority.mockResolvedValue({...initialAuthority,runtimeFingerprint:h('e')});
  if(kind==='key')f.readFilesystem.mockResolvedValue(absentFs);
  if(kind==='context')f.readBudget.mockResolvedValue({key:h('a'),movementContext:h('e')});
  if(kind==='expiry'){vi.spyOn(performance,'now').mockReturnValue(1e12);}
  if(kind==='owner')f.runtime.ownerBootId=uuid('8');
  if(kind==='api')f.runtime.apiBootId=uuid('8');
  await expect(f.creation.reserve(movement,preview.reviewToken)).rejects.toThrow();
  await expect(f.creation.reserve(movement,preview.reviewToken)).rejects.toMatchObject({code:'BACKUP_CREATION_REVIEW_REQUIRED'});
  expect(f.creation.pending()).toBe(false);assertNoDelivery(f);
});
it('private opaque selections reject duplicate labels and IDs, malformed date and unknown shape',()=>{
  const row={label:candidate.label,archiveSelectionId:uuid('7')};
  expect(parseRestoreArchiveSelections([row])).toEqual([row]);expect(Object.isFrozen(parseRestoreArchiveSelections([row])[0])).toBe(true);
  for(const invalid of [null,[row,row],[row,{...row,archiveSelectionId:uuid('8')}],[row,{...row,label:candidate.label.replace('20261226','20261225')}],[{...row,label:row.label.replace('20261226','20260230')}],[{...row,path:'/private'}],[{...row,archiveSelectionId:'bad'}]]){
    expect(()=>parseRestoreArchiveSelections(invalid)).toThrow();
  }
});
