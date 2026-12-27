import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import type { RestorePreservationOpenEvidence,RestoreMoveIntentEvidence,RestoreMoveResultEvidence,RestoreSwitchCompletionEvidence } from './approved-restore-journal-record.js';

type ExactSwitchScope=[root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,stageProof:unknown,preservationProof:unknown];
const unavailable=async():Promise<never>=>{
  throw Error('Approved atomic no-replace runtime is unavailable; preserve the restore journal, all roots and encrypted copies.');
};

/**
 * Deliberately dormant real move boundary. POSIX rename can replace an
 * existing empty directory, even after an absence observation. A future
 * audited, supported Linux no-replace primitive must bind exact live
 * owner/lease, journal intent, stage and preservation proofs before any
 * real directory movement. No fallback, external command, or issuer exists
 * here. Read-only topology observations are not move/durability authority.
 */
export const assertApprovedRestorePreservationOpen:(...scope:ExactSwitchScope)=>Promise<RestorePreservationOpenEvidence>=unavailable;
export const assertApprovedRestoreRootMoveIntent:(...scope:[...ExactSwitchScope,moveProof:unknown])=>Promise<RestoreMoveIntentEvidence>=unavailable;
export const assertApprovedRestoreRootMoveResult:(...scope:[...ExactSwitchScope,moveProof:unknown,resultProof:unknown])=>Promise<RestoreMoveResultEvidence>=unavailable;
export const assertApprovedRestoreCompletedSwitch:(...scope:[...ExactSwitchScope,completionProof:unknown])=>Promise<RestoreSwitchCompletionEvidence>=unavailable;

declare const preservationBrand:unique symbol,moveBrand:unique symbol,resultBrand:unique symbol,completionBrand:unique symbol;
export interface ApprovedRestorePreservationProof{readonly [preservationBrand]:true}
export interface ApprovedRestoreRootMoveProof{readonly [moveBrand]:true}
export interface ApprovedRestoreRootMoveResultProof{readonly [resultBrand]:true}
export interface ApprovedRestoreCompletedSwitchProof{readonly [completionBrand]:true}
type InitialSwitchScope=[root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,stageProof:unknown];
/** The eventual actual issuer consumes only an independently approved held
 * native helper, original exact owner/permit/stage and durable phase. Until
 * production provenance and that execution path are reviewed, no token is
 * minted by these entry points, including with structurally valid evidence. */
export const prepareApprovedRestorePreservation:(...scope:[...InitialSwitchScope,nativeHelper:unknown])=>Promise<ApprovedRestorePreservationProof>=unavailable;
export const prepareApprovedRestoreRootMove:(...scope:[...ExactSwitchScope,nativeHelper:unknown])=>Promise<ApprovedRestoreRootMoveProof>=unavailable;
export const executeApprovedRestoreRootMove:(...scope:[...ExactSwitchScope,nativeHelper:unknown,moveProof:unknown])=>Promise<ApprovedRestoreRootMoveResultProof>=unavailable;
export const prepareApprovedRestoreCompletedSwitch:(...scope:[...ExactSwitchScope,nativeHelper:unknown])=>Promise<ApprovedRestoreCompletedSwitchProof>=unavailable;
/** Revalidate the exact originally opened preserved anchor during later
 * movement, when it may contain old roots. This is not a new-open proof. */
export const assertApprovedRestorePreservationScope:(...scope:ExactSwitchScope)=>Promise<RestorePreservationOpenEvidence>=unavailable;
