import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import type { ActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import type { OwnedApiController,OwnedFrontendController } from '../../../scripts/maintenance-owned-children.mjs';
import { createApprovedRestoreReviewLedger } from '../../../scripts/approved-restore-review.js';
import { pauseOwnedApiForRestore } from '../../../scripts/maintenance-owned-children.mjs';
import { prepareApprovedSelectedSourceReceipt, redeemApprovedSelectedSourceReceipt } from '../../../scripts/full-restore-preflight.js';
let appStateDirectory:string;
beforeEach(async()=>{appStateDirectory=await mkdtemp(join(tmpdir(),'pb-restore-review-intent-'));vi.clearAllMocks();});
afterEach(async()=>{await rm(appStateDirectory,{recursive:true,force:true});});

// Narrow state-machine test, not an actual owner or installation acceptance.
const f=vi.hoisted(()=>{
  const ownerBootId='12345678-1234-4234-8234-123456789abc',apiBootId='22345678-1234-4234-8234-123456789abc';
  const imageId='sha256:'+'1'.repeat(64),platform='linux/amd64';
  const label='personal-budget-20261226T120000Z-32345678-1234-4234-8234-123456789abc.tar.gz.enc';
  const dir={dev:'1',ino:'7',uid:'1000',gid:'1000',mode:String(0o40700)};
  const file=(ino:string,size:string)=>({...dir,ino,mode:String(0o100600),nlink:'1',size,mtimeNs:'1',ctimeNs:'1'});
  const directories=Object.fromEntries(['root','local','hardened','backups','actual','appState','legacy'].map((name,index)=>[name,{...dir,ino:String(10+index)}]));
  const source={source:{label,archive:file('21','64'),sidecar:file('22','112')},createdAt:'2026-12-26T12:00:00.000Z',
    sizeBytes:64,schemaVersion:4,verification:'authenticated_same_approved_runtime',ciphertextDigest:'e'.repeat(64),manifestDigest:'f'.repeat(64),imageId,platform};
  const guard={},ports={},owner={ownerBootId,imageId,platform,guard,ports};
  const receipt={},continuity={},paused={};
  return {ownerBootId,apiBootId,imageId,platform,label,owner,receipt,continuity,paused,source,directories,keyExpectation:{kind:'existing',identity:file('20','32')}};
});
vi.mock('../../../scripts/actual-runtime-lock.mjs',()=>({assertApprovedRuntimeOwnerLease:vi.fn(async()=>f.owner)}));
vi.mock('../../../scripts/actual-runtime-preflight.js',()=>({
  readApprovedLocalConfig:vi.fn(async()=>({dataDirectory:'fixture',appState:appStateDirectory})),
  assertApprovedRuntime:vi.fn(async()=>({identity:{imageId:f.imageId,platform:f.platform}})),
  assertRuntimeContainer:vi.fn(async()=>undefined),inspectApprovedContainerHealth:vi.fn(async()=>true),
}));
vi.mock('../../../scripts/maintenance-journal-history.js',()=>({inspectRetiredMaintenanceClear:vi.fn(async()=>({kind:'clear',history:[]}))}));
vi.mock('../../../scripts/full-restore-preflight.js',()=>({
  prepareApprovedSelectedSourceReceipt:vi.fn(async()=>({receipt:f.receipt})),
  describeApprovedSelectedSourceReceipt:vi.fn(async()=>f.source),
  redeemApprovedSelectedSourceReceipt:vi.fn(async()=>f.continuity),
  recheckApprovedSelectedSourceBytes:vi.fn(async()=>undefined),
}));
vi.mock('../../../scripts/maintenance-owned-children.mjs',()=>({
  assertOwnedApiRestoreReviewIdentity:vi.fn(()=>f.apiBootId),
  consumeOwnedApiRestoreReviewRequest:vi.fn(async()=>undefined),consumeOwnedApiRestoreReservationDelivery:vi.fn(async()=>undefined),
  pauseOwnedApiForRestore:vi.fn(async()=>f.paused),assertOwnedApiPausedForRestore:vi.fn(async()=>undefined),
}));
vi.mock('../src/backup-inventory.js',()=>({
  readBackupInventory:vi.fn(async()=>({availability:'available',complete:true,totalRecognized:1,otherCandidateCount:0,key:'present_structurally',
    entries:[{label:f.label,sizeBytes:64,checksum:'present',verification:'not_verified'}]})),
}));
vi.mock('../src/backup-creation-filesystem.js',()=>({
  readBackupCreationFilesystemUnderOwnerLease:vi.fn(async()=>({available:true,key:'existing',directories:f.directories,keyExpectation:f.keyExpectation})),
}));
it('only unused review expires; retired selection cannot replay, fresh review remains one-use and accepted is terminal',async()=>{
  const ledger=createApprovedRestoreReviewLedger('isolated-fixture',f.ownerBootId,{} as OwnedApiController,{} as OwnedFrontendController);
  const reviewLease={} as ActualRuntimeLockLease,acceptLease={} as ActualRuntimeLockLease;
  const now=performance.now.bind(performance);let offset=0;
  const clock=vi.spyOn(performance,'now').mockImplementation(()=>now()+offset);
  const review=(archiveSelectionId:string)=>({kind:'restore-full' as const,operationId:randomUUID(),archiveSelectionId,contextKey:'a'.repeat(64),expectedMovementContext:'b'.repeat(64)});
  try{
    const first=(await ledger.listSelections(reviewLease))[0];if(!first)throw new Error("Missing initial synthetic selection");const old=review(first.archiveSelectionId);
    await ledger.prepareReview(reviewLease,old,{});
    await expect(ledger.listSelections(reviewLease)).rejects.toThrow();
    offset+=121_000;
    const second=(await ledger.listSelections(reviewLease))[0];if(!second)throw new Error("Missing refreshed synthetic selection");
    expect(second.archiveSelectionId).not.toBe(first.archiveSelectionId);
    await expect(ledger.prepareReview(reviewLease,old,{})).rejects.toThrow();
    const third=(await ledger.listSelections(reviewLease))[0];if(!third)throw new Error("Missing fresh synthetic selection");const fresh=review(third.archiveSelectionId);
    const reservation=await ledger.prepareReview(reviewLease,fresh,{});
    await ledger.acceptUnderFreshLease(acceptLease,reservation,fresh,{});
    offset+=121_000;
    await expect(ledger.listSelections(reviewLease)).rejects.toThrow();
    await expect(ledger.prepareReview(reviewLease,fresh,{})).rejects.toThrow();
    await expect(ledger.acceptUnderFreshLease(acceptLease,reservation,fresh,{})).rejects.toThrow();
  }finally{clock.mockRestore();}
});

async function recordAttachedFixture(){
  const cloudFileId=randomUUID(),syncId=randomUUID(),budgetKey=createHash('sha256').update('personal-budget:actual:').update(cloudFileId).digest('hex');
  const path=join(appStateDirectory,'.first-budget-creation.json');
  const bytes=JSON.stringify({version:2,kind:'existing-budget',id:randomUUID(),status:'completed',budgetKey,identity:{cloudFileId,syncId,name:'Synthetic attached'},localId:randomUUID(),currency:'EUR'})+'\n';
  await writeFile(path,bytes,{mode:0o600});return {path,bytes};
}
function syntheticLedger(){return createApprovedRestoreReviewLedger('isolated-fixture',f.ownerBootId,{} as OwnedApiController,{} as OwnedFrontendController);}
function reviewFor(archiveSelectionId:string){return {kind:'restore-full' as const,operationId:randomUUID(),archiveSelectionId,contextKey:'a'.repeat(64),expectedMovementContext:'b'.repeat(64)};}
it('refuses newly observed existing attachment before authenticating a restore selection or listing restore actions',async()=>{
  const ledger=syntheticLedger(),lease={} as ActualRuntimeLockLease;
  const [selection]=await ledger.listSelections(lease);const marker=await recordAttachedFixture();
  await expect(ledger.prepareReview(lease,reviewFor(selection!.archiveSelectionId),{})).rejects.toThrow(/initial budget intent/iu);
  expect(prepareApprovedSelectedSourceReceipt).not.toHaveBeenCalled();
  await expect(ledger.listSelections(lease)).rejects.toThrow(/initial budget intent/iu);
  expect(await readFile(marker.path,'utf8')).toBe(marker.bytes);
  expect(pauseOwnedApiForRestore).not.toHaveBeenCalled();
});
it('rechecks newly observed attachment at acceptance before pausing the old API',async()=>{
  const ledger=syntheticLedger(),lease={} as ActualRuntimeLockLease,fresh={} as ActualRuntimeLockLease;
  const [selection]=await ledger.listSelections(lease);const review=reviewFor(selection!.archiveSelectionId);
  const reservation=await ledger.prepareReview(lease,review,{});const marker=await recordAttachedFixture();
  await expect(ledger.acceptUnderFreshLease(fresh,reservation,review,{})).rejects.toThrow(/initial budget intent/iu);
  expect(pauseOwnedApiForRestore).not.toHaveBeenCalled();expect(await readFile(marker.path,'utf8')).toBe(marker.bytes);
});

it.each(['timely-long','late-consent','late-reauth'] as const)('keeps acceptance one-use and never pauses after the bounded fresh-lease deadline: %s',async mode=>{
  const ledger=syntheticLedger(),lease={} as ActualRuntimeLockLease,fresh={} as ActualRuntimeLockLease;
  const now=performance.now.bind(performance);let offset=0;
  const clock=vi.spyOn(performance,'now').mockImplementation(()=>now()+offset);
  try{
    const [selection]=await ledger.listSelections(lease),review=reviewFor(selection!.archiveSelectionId);
    const reservation=await ledger.prepareReview(lease,review,{});
    offset=mode==='late-consent'?121_000:119_000;
    vi.mocked(redeemApprovedSelectedSourceReceipt).mockImplementationOnce(async()=>{offset+=mode==='late-reauth'?181_000:130_000;return f.continuity as never;});
    const result=ledger.acceptUnderFreshLease(fresh,reservation,review,{});
    if(mode==='timely-long'){expect(Object.keys(await result)).toEqual([]);expect(pauseOwnedApiForRestore).toHaveBeenCalledOnce();}
    else{await expect(result).rejects.toThrow();expect(pauseOwnedApiForRestore).not.toHaveBeenCalled();}
    expect(redeemApprovedSelectedSourceReceipt).toHaveBeenCalledTimes(mode==='late-consent'?0:1);
    await expect(ledger.acceptUnderFreshLease(fresh,reservation,review,{})).rejects.toThrow();
  }finally{clock.mockRestore();}
});
