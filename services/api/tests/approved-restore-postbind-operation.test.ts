import {randomUUID} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {activateApprovedRestoreOperationPostbind,assertApprovedRestoreOperationAfterBind,assertApprovedRestoreOperationAuthority,completeApprovedRestoreOperationPostbind,createApprovedRestoreReviewLedger,prepareApprovedRestoreOperationPostbind} from '../../../scripts/approved-restore-review.js';
import type {ActualRuntimeLockLease} from '../../../scripts/actual-runtime-lock.mjs';
import type {RestoreApiPrebindScope,ApprovedRestoreApiPrebind} from '../../../scripts/approved-restore-api-prebind.js';
import type {OwnedApiController,OwnedFrontendController,OwnedRestoredApiController} from '../../../scripts/maintenance-owned-children.mjs';
import type {ChildProcess} from 'node:child_process';
let appStateDirectory:string;
beforeEach(async()=>{appStateDirectory=await mkdtemp(join(tmpdir(),'pb-restore-postbind-intent-'));});
const seam=vi.hoisted(()=>({owner:vi.fn(),runtime:vi.fn(),inventory:vi.fn(),filesystem:vi.fn(),source:vi.fn(),continuity:vi.fn(),apiBoot:vi.fn(),pause:vi.fn(),old:vi.fn(),fresh:vi.fn(),prebind:vi.fn(),consumed:vi.fn()}));
vi.mock('../../../scripts/actual-runtime-lock.mjs',()=>({assertApprovedRuntimeOwnerLease:seam.owner}));
vi.mock('../../../scripts/actual-runtime-preflight.js',()=>({readApprovedLocalConfig:async()=>({dataDirectory:'synthetic',appState:appStateDirectory}),assertApprovedRuntime:seam.runtime,assertRuntimeContainer:vi.fn(),inspectApprovedContainerHealth:async()=>true}));
vi.mock('../../../scripts/maintenance-journal-history.js',()=>({inspectRetiredMaintenanceClear:async()=>({kind:'clear',history:[]})}));
vi.mock('../../../scripts/full-restore-preflight.js',()=>({prepareApprovedSelectedSourceReceipt:async()=>({receipt:{}}),describeApprovedSelectedSourceReceipt:seam.source,redeemApprovedSelectedSourceReceipt:seam.continuity,recheckApprovedSelectedSourceBytes:vi.fn()}));
vi.mock('../../../scripts/maintenance-owned-children.mjs',()=>({assertOwnedApiRestoreReviewIdentity:seam.apiBoot,consumeOwnedApiRestoreReviewRequest:vi.fn(),consumeOwnedApiRestoreReservationDelivery:vi.fn(),pauseOwnedApiForRestore:seam.pause,assertOwnedApiPausedForRestore:seam.old,assertApprovedRestoredApiFenced:seam.fresh}));
vi.mock('../../../scripts/approved-restore-api-prebind.js',()=>({assertApprovedRestoreApiPrebind:seam.prebind,assertApprovedRestoreApiPrebindConsumed:seam.consumed}));
vi.mock('../src/backup-inventory.js',()=>({readBackupInventory:seam.inventory}));
vi.mock('../src/backup-creation-filesystem.js',()=>({readBackupCreationFilesystemUnderOwnerLease:seam.filesystem}));
afterEach(async()=>{vi.resetAllMocks();await rm(appStateDirectory,{recursive:true,force:true});});
const root='/synthetic-never-accessed',reviewLease={} as ActualRuntimeLockLease,lease={} as ActualRuntimeLockLease;
const identity={dev:'1',ino:'1',uid:'1000',gid:'1000',mode:String(0o40700)};
function file(ino:string,size:string){return {...identity,ino,mode:String(0o100600),nlink:'1',size,mtimeNs:'1',ctimeNs:'1'};}
async function issued(){
  const ownerBootId=randomUUID(),apiBootId=randomUUID(),operationId=randomUUID(),freshApiBootId=randomUUID(),contextKey='a'.repeat(64),movement='b'.repeat(64);
  const runtime={imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64'},owner={ownerBootId,...runtime,guard:{dev:'1',ino:'2'},ports:{api:3000,frontend:4173,private:27111}};
  const label='personal-budget-20261226T120000Z-'+randomUUID()+'.tar.gz.enc',continuity={},pausedProof={},prebind={} as ApprovedRestoreApiPrebind,child={} as OwnedRestoredApiController,actualChild={} as ChildProcess;
  seam.owner.mockResolvedValue(owner);seam.runtime.mockResolvedValue({identity:runtime});seam.apiBoot.mockReturnValue(apiBootId);
  seam.inventory.mockResolvedValue({availability:'available',complete:true,totalRecognized:1,otherCandidateCount:0,key:'present_structurally',entries:[{label,checksum:'present',verification:'not_verified'}]});
  seam.filesystem.mockResolvedValue({available:true,key:'existing',keyExpectation:{kind:'existing',identity:file('2','32')},directories:{root:identity,local:identity,hardened:identity,backups:identity,actual:identity,appState:identity,legacy:identity}});
  seam.source.mockResolvedValue({source:{label,archive:file('3','100'),sidecar:file('4','80')},createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:100,schemaVersion:4,verification:'authenticated_same_approved_runtime',ciphertextDigest:'c'.repeat(64),manifestDigest:'d'.repeat(64),...runtime});seam.continuity.mockResolvedValue(continuity);seam.pause.mockResolvedValue(pausedProof);seam.old.mockResolvedValue(undefined);
  const ledger=createApprovedRestoreReviewLedger(root,ownerBootId,{} as OwnedApiController,{} as OwnedFrontendController),[selection]=await ledger.listSelections(reviewLease);
  const request={kind:'restore-full' as const,operationId,archiveSelectionId:selection!.archiveSelectionId,contextKey,expectedMovementContext:movement};
  const reservation=await ledger.prepareReview(reviewLease,request,{}),permit=await ledger.acceptUnderFreshLease(lease,reservation,request,{});
  const scope=[root,lease,permit,...Array.from({length:12},()=>Object.freeze({}))] as RestoreApiPrebindScope;
  seam.prebind.mockResolvedValue({operationId,ownerBootId,previousApiBootId:apiBootId,freshApiBootId,previousContextKey:contextKey,previousMovementContext:movement});
  const readiness={status:'configured',contextKey,movementContext:'e'.repeat(64),inventoryDigest:'f'.repeat(64),cacheLocalId:randomUUID()};
  seam.fresh.mockImplementation(async(input,token,candidate)=>{expect(input).toEqual(scope);expect(token).toBe(prebind);expect(candidate).toBe(child);return readiness;});
  seam.consumed.mockImplementation((input,token,candidate)=>{expect(input).toEqual(scope);expect(token).toBe(prebind);if(candidate!==actualChild)throw Error('wrong child');});
  return {scope,permit,prebind,child,reservation,continuity,pausedProof,readiness,actualChild};
}
describe('real private review operation with synthetic actual owner and child authority',()=>{
 it('monotonically retires old proof, binds fresh fenced child, rejects copied and repeated handoff',async()=>{
  const f=await issued(),old=await assertApprovedRestoreOperationAuthority(root,lease,f.permit);const handoff=await prepareApprovedRestoreOperationPostbind(f.scope,f.prebind);
  expect(old.reservation).toEqual(f.reservation);await expect(prepareApprovedRestoreOperationPostbind(f.scope,f.prebind)).rejects.toThrow();
  await expect(activateApprovedRestoreOperationPostbind(f.scope,f.prebind,{} as typeof handoff,f.actualChild)).rejects.toThrow();await expect(assertApprovedRestoreOperationAfterBind(f.scope,f.prebind,f.child)).rejects.toThrow();
  await activateApprovedRestoreOperationPostbind(f.scope,f.prebind,handoff,f.actualChild);seam.old.mockRejectedValue(Error('synthetic old ports now bound'));await expect(assertApprovedRestoreOperationAuthority(root,lease,f.permit)).rejects.toThrow();
  await completeApprovedRestoreOperationPostbind(f.scope,f.prebind,handoff,f.child);await expect(activateApprovedRestoreOperationPostbind(f.scope,f.prebind,handoff,f.actualChild)).rejects.toThrow();await expect(completeApprovedRestoreOperationPostbind(f.scope,f.prebind,handoff,f.child)).rejects.toThrow();await expect(assertApprovedRestoreOperationAfterBind(f.scope,f.prebind,{})).rejects.toThrow();
  const observed=await assertApprovedRestoreOperationAfterBind(f.scope,f.prebind,f.child);expect(observed.reservation).toBe(old.reservation);expect(observed.selectedContinuity).toBe(f.continuity);expect(observed.pausedProof).toBe(f.pausedProof);expect(observed.readiness).toEqual(f.readiness);
  seam.fresh.mockRejectedValueOnce(Error('synthetic fresh peer lost'));await expect(assertApprovedRestoreOperationAfterBind(f.scope,f.prebind,f.child)).rejects.toThrow();await expect(assertApprovedRestoreOperationAfterBind(f.scope,f.prebind,f.child)).rejects.toThrow();
 });
 it('cannot activate before genuine consumed child and poisons attempted handoff',async()=>{const f=await issued(),handoff=await prepareApprovedRestoreOperationPostbind(f.scope,f.prebind);await expect(activateApprovedRestoreOperationPostbind(f.scope,f.prebind,handoff,{} as ChildProcess)).rejects.toThrow();await expect(activateApprovedRestoreOperationPostbind(f.scope,f.prebind,handoff,f.actualChild)).rejects.toThrow();});
});
