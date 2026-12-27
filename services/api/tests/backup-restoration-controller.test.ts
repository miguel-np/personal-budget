import {describe,expect,it,vi} from 'vitest';
import {BackupCreation,type BackupCreationAuthority} from '../src/backup-creation.js';
import {BackupRestoration,parseBackupRestorationReservation} from '../src/backup-restoration.js';
import type {BackupInventory} from '../src/backup-inventory.js';
import type {BackupCreationFilesystem} from '../src/backup-creation-filesystem.js';

const h=(digit:string)=>digit.repeat(64);
const uuid=(digit:string)=>digit.repeat(8)+'-0000-4000-8000-'+digit.repeat(12);
const directory=(ino:string)=>({dev:'1',ino,uid:'1000',gid:'1000',mode:'16832'});
const directories={root:directory('1'),local:directory('2'),hardened:directory('3'),backups:directory('4'),actual:directory('5'),appState:directory('6'),legacy:directory('7')};
const file=(ino:string,size:string)=>({...directory(ino),mode:'33152',nlink:'1',size,mtimeNs:'1',ctimeNs:'1'});
const candidate={label:'personal-budget-20261226T120000Z-'+uuid('9')+'.tar.gz.enc',archive:file('8','64'),sidecar:file('9','32')};
const key=file('10','32');
const authenticated={source:candidate,createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:64,schemaVersion:4,
  verification:'authenticated_same_approved_runtime',ciphertextDigest:h('1'),manifestDigest:h('2'),imageId:'sha256:'+h('3'),platform:'linux/amd64' as const};
const inventory:BackupInventory={availability:'available',complete:true,totalRecognized:1,otherCandidateCount:0,key:'present_structurally',operation:'not_available_from_web',
  entries:[{label:candidate.label,sizeBytes:64,modifiedAt:authenticated.createdAt,checksum:'present',verification:'not_verified'}]};
const valid=()=>({kind:'restore-full',operationId:uuid('1'),ownerBootId:uuid('2'),apiBootId:uuid('3'),contextKey:h('a'),expectedMovementContext:h('b'),
  runtimeFingerprint:h('c'),maintenanceFingerprint:h('d'),directories,keyExpectation:{kind:'existing',identity:key},source:authenticated,safetyBackup:'required_verified_before_restore'});

describe('private restore reservation structural contract (all platforms)',()=>{
  it('accepts only exact immutable metadata, not authority to restore',()=>{
    const source=structuredClone(valid()),parsed=parseBackupRestorationReservation(source);
    expect(parsed).toEqual(source);expect(Object.isFrozen(parsed.source.source.archive)).toBe(true);
    source.source.source.archive.ino='99';expect(parsed.source.source.archive.ino).toBe('8');
  });
  it.each([
    {operationId:uuid('2')},{expectedMovementContext:h('a')},{safetyBackup:'optional'},
    {source:{...authenticated,source:{...candidate,label:'personal-budget-20260230T120000Z-'+uuid('9')+'.tar.gz.enc'}}},
    {source:{...authenticated,source:{...candidate,label:'personal-budget-20261301T120000Z-'+uuid('9')+'.tar.gz.enc'}}},
    {source:{...authenticated,source:{...candidate,archive:{...candidate.archive,ino:'0'}}}},
    {source:{...authenticated,source:{...candidate,archive:{...candidate.archive,size:'0'}}}},
    {source:{...authenticated,source:{...candidate,archive:{...candidate.archive,mode:'16832'}}}},
    {source:{...authenticated,source:{...candidate,archive:{...candidate.archive,mode:'33188'}}}},
    {source:{...authenticated,source:{...candidate,archive:{...candidate.archive,mode:'33024'}}}},
    {source:{...authenticated,source:{...candidate,archive:{...candidate.archive,uid:'1001'}}}},
    {source:{...authenticated,source:{...candidate,archive:{...candidate.archive,gid:'1001'}}}},
    {source:{...authenticated,source:{...candidate,sidecar:{...candidate.sidecar,size:'4097'}}}},
    {source:{...authenticated,source:{...candidate,sidecar:{...candidate.sidecar,ino:candidate.archive.ino}}}},
    {source:{...authenticated,source:{...candidate,sidecar:{...candidate.sidecar,ino:key.ino}}}},
    {source:{...authenticated,sizeBytes:65}},{source:{...authenticated,createdAt:'2026-02-30T12:00:00.000Z'}},
    {source:{...authenticated,createdAt:'2026-12-26T12:00:00Z'}},{source:{...authenticated,createdAt:'2026-13-26T12:00:00.000Z'}},
    {keyExpectation:{kind:'existing',identity:{...key,mode:'33024'}}},{keyExpectation:{kind:'existing',identity:{...key,uid:'1001'}}},
  ])('refuses inconsistent metadata: %j',patch=>{
    expect(()=>parseBackupRestorationReservation({...valid(),...patch})).toThrow('Invalid trusted restore reservation.');
  });
  it('rejects nested getters and symbols without executing code',()=>{
    let read=false;const input=structuredClone(valid());
    Object.defineProperty(input.source,'ciphertextDigest',{enumerable:true,get(){read=true;return h('1');}});
    expect(()=>parseBackupRestorationReservation(input)).toThrow();expect(read).toBe(false);
    expect(()=>parseBackupRestorationReservation({...valid(),[Symbol('foreign')]:true})).toThrow();
  });
});

function fixture(){
  let current={key:h('a'),movementContext:h('b')};
  let filesystem:BackupCreationFilesystem={available:true,key:'existing',keyExpectation:{kind:'existing',identity:key},directories,requiredBytes:'1024'};
  let authority:BackupCreationAuthority={available:true,reason:'ready',runtimeFingerprint:h('c'),maintenanceFingerprint:h('d')};
  const runtime={ownerBootId:uuid('2'),apiBootId:uuid('3'),readAuthority:async()=>authority,readFilesystem:async()=>filesystem,afterResponse:vi.fn()};
  const creation=new BackupCreation(runtime,async()=>current);
  const restoreRuntime={imageId:authenticated.imageId,platform:authenticated.platform,readCandidates:vi.fn(async()=>[candidate]),
    verifySource:vi.fn(async()=>authenticated),afterResponse:vi.fn()};
  const controller=new BackupRestoration(creation,restoreRuntime);
  return {controller,creation,runtime,restoreRuntime,changeContext:()=>{current={...current,movementContext:h('e')};},
    changeFs:(value:BackupCreationFilesystem)=>{filesystem=value;},changeAuthority:(value:BackupCreationAuthority)=>{authority=value;}};
}
async function review(f:ReturnType<typeof fixture>){
  const capability=await f.controller.capability(inventory);expect(capability.available).toBe(true);
  return f.controller.preview(h('b'),capability.selections[0]!.archiveSelectionId);
}
describe('synthetic restore controller across platforms (no filesystem, no owner or actual restore)',()=>{
  it('reviews, reserves, and delivers exact receipt once; no replay',async()=>{
    const f=fixture(),preview=await review(f);
    expect(preview.safetyBackup).toBe('required_verified_before_restore');
    const reserved=await f.controller.reserve(h('b'),preview.reviewToken);
    expect(f.restoreRuntime.afterResponse).not.toHaveBeenCalled();
    f.controller.deliverAfterResponse({...reserved});expect(f.restoreRuntime.afterResponse).not.toHaveBeenCalled();
    f.controller.deliverAfterResponse(reserved);f.controller.deliverAfterResponse(reserved);
    expect(f.restoreRuntime.afterResponse).toHaveBeenCalledExactlyOnceWith(reserved);
    expect((await f.controller.capability(inventory)).reason).toBe('maintenance_pending');
    await expect(f.controller.reserve(h('b'),preview.reviewToken)).rejects.toMatchObject({code:'RESTORE_REVIEW_REQUIRED'});
  });
  it.each([
    {availability:'unavailable'},{complete:false},{totalRecognized:0},{otherCandidateCount:1},{entries:[...inventory.entries,...inventory.entries],totalRecognized:2},
    {entries:[{...inventory.entries[0]!,sizeBytes:0}]},{entries:[{...inventory.entries[0]!,label:'arbitrary'}]},
    {entries:[{...inventory.entries[0]!,sizeBytes:3.5}]},{key:'unknown'},{entries:[{...inventory.entries[0]!,checksum:'missing'}]},
  ])('refuses incomplete or unsafe inventory before metadata lookup: %j',async(patch)=>{
    const f=fixture();expect((await f.controller.capability({...inventory,...patch} as BackupInventory)).available).toBe(false);
    expect(f.restoreRuntime.readCandidates).not.toHaveBeenCalled();
  });
  it('rejects unowned, duplicate, malformed and stale candidate metadata; no verification',async()=>{
    for(const rows of [[candidate,candidate],[{...candidate,archive:{...candidate.archive,uid:'1001'}}],
      [{...candidate,sidecar:{...candidate.sidecar,gid:'1001'}}],[{...candidate,archive:{...candidate.archive,size:'63'}}],
      [{...candidate,sidecar:{...candidate.sidecar,size:'4097'}}],[{...candidate,label:'personal-budget-20261226T120000Z-'+uuid('8')+'.tar.gz.enc'}],
      null,new Array(1)]){
      const f=fixture();f.restoreRuntime.readCandidates.mockResolvedValueOnce(rows as never);
      expect((await f.controller.capability(inventory)).available).toBe(false);expect(f.restoreRuntime.verifySource).not.toHaveBeenCalled();
    }
  });
  it('refuses missing key, owner mismatch, invalid runtime and context drift',async()=>{
    const missing=fixture();missing.changeFs({available:true,key:'will_create',keyExpectation:{kind:'absent',empty:true,backupDirectory:directories.backups},directories,requiredBytes:'1024'});
    expect((await missing.controller.capability(inventory)).reason).toBe('key_unavailable');
    const unavailable=fixture();unavailable.changeAuthority({available:false,reason:'owner_unverified'});
    expect((await unavailable.controller.capability(inventory)).reason).toBe('owner_unverified');
    const runtime=fixture();runtime.restoreRuntime.imageId='sha256:'+h('f');
    expect((await runtime.controller.capability(inventory)).reason).toBe('owner_unverified');
    const stale=fixture(),capability=await stale.controller.capability(inventory);stale.changeContext();
    await expect(stale.controller.preview(h('b'),capability.selections[0]!.archiveSelectionId)).rejects.toMatchObject({code:'MOVEMENT_CONTEXT_CHANGED'});
    expect(stale.restoreRuntime.verifySource).not.toHaveBeenCalled();
  });
  it('consumes selection on failure and refuses source or receipt drift rather than repeat',async()=>{
    const f=fixture(),capability=await f.controller.capability(inventory),id=capability.selections[0]!.archiveSelectionId;
    f.restoreRuntime.verifySource.mockResolvedValueOnce({...authenticated,manifestDigest:'invalid'});
    await expect(f.controller.preview(h('b'),id)).rejects.toMatchObject({code:'RESTORE_SOURCE_NOT_VERIFIED'});
    await expect(f.controller.preview(h('b'),id)).rejects.toMatchObject({code:'RESTORE_REVIEW_REQUIRED'});
    expect(f.restoreRuntime.verifySource).toHaveBeenCalledOnce();
    const drift=fixture(),preview=await review(drift);
    drift.restoreRuntime.verifySource.mockResolvedValueOnce({...authenticated,ciphertextDigest:h('7')});
    await expect(drift.controller.reserve(h('b'),preview.reviewToken)).rejects.toMatchObject({code:'RESTORE_REVIEW_REQUIRED'});
    expect(drift.restoreRuntime.afterResponse).not.toHaveBeenCalled();expect(drift.creation.pending()).toBe(false);
  });
  it('does not deliver after a different owner boot or replay a failed parent dispatch',async()=>{
    const stale=fixture(),preview=await review(stale),reserved=await stale.controller.reserve(h('b'),preview.reviewToken);
    stale.runtime.ownerBootId=uuid('8');stale.controller.deliverAfterResponse(reserved);expect(stale.restoreRuntime.afterResponse).not.toHaveBeenCalled();
    const failed=fixture(),preview2=await review(failed),reserved2=await failed.controller.reserve(h('b'),preview2.reviewToken);
    failed.restoreRuntime.afterResponse.mockImplementation(()=>{throw Error('synthetic');});
    failed.controller.deliverAfterResponse(reserved2);failed.controller.deliverAfterResponse(reserved2);
    expect(failed.restoreRuntime.afterResponse).toHaveBeenCalledOnce();
  });
});
