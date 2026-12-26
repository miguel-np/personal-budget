declare const runtimeLockLeaseBrand: unique symbol;

/** Opaque same-process lease; exists only while the original callback runs. */
export interface ActualRuntimeLockLease {
  readonly [runtimeLockLeaseBrand]: true;
}

export function withActualRuntimeLock<T>(root: string, operation: () => Promise<T>): Promise<T>;
export function withActualRuntimeLockLease<T>(root: string, operation: (lease: ActualRuntimeLockLease) => Promise<T>): Promise<T>;
export function assertActualRuntimeLockHeld(root: string, lease: unknown): Promise<void>;

declare const syntheticOwnerBrand: unique symbol;
export interface SyntheticRuntimeOwner { readonly [syntheticOwnerBrand]: true }
export function claimSyntheticRuntimeOwner(root: string, lease: unknown, parent: object, runtime: { imageId: string; platform: string }): Promise<SyntheticRuntimeOwner>;
export function withSyntheticOwnedRuntimeLockLease<T>(root: string, owner: unknown, parent: object, operation: (lease: ActualRuntimeLockLease) => Promise<T>): Promise<T>;
export function attachSyntheticRuntimeChildren(root: string, lease: unknown, owner: SyntheticRuntimeOwner, parent: object, children: import('node:child_process').ChildProcess[]): Promise<readonly number[]>;
export function closeSyntheticRuntimeChildren(root: string, lease: unknown, owner: SyntheticRuntimeOwner, parent: object): Promise<void>;
export function retireSyntheticRuntimeOwner(root: string, lease: unknown, owner: SyntheticRuntimeOwner, parent: object): Promise<void>;
export function abandonSyntheticRuntimeOwner(root: string, owner: SyntheticRuntimeOwner, parent: object): Promise<void>;
export function inspectRuntimeOwnerPresence(root: string): Promise<'absent' | 'unresolved'>;

import type { OwnerKernelGuard } from './maintenance-owner-kernel-lease.mjs';
import type { ApprovedOwnerMarkerV2 } from './maintenance-approved-owner-marker.mjs';
declare const approvedOwnerBrand: unique symbol;
export interface ApprovedRuntimeOwner { readonly [approvedOwnerBrand]: true }
export type OwnerMarkerInput = Pick<ApprovedOwnerMarkerV2,'ownerBootId'|'imageId'|'platform'|'ports'>;
export function claimApprovedRuntimeOwner(root:string,lease:ActualRuntimeLockLease,parent:object,guard:OwnerKernelGuard,input:OwnerMarkerInput):Promise<ApprovedRuntimeOwner>;
export function claimSyntheticKernelRuntimeOwner(root:string,lease:ActualRuntimeLockLease,parent:object,guard:OwnerKernelGuard,input:OwnerMarkerInput):Promise<ApprovedRuntimeOwner>;
export function withApprovedOwnedRuntimeLockLease<T>(root:string,owner:unknown,parent:object,operation:(lease:ActualRuntimeLockLease)=>Promise<T>):Promise<T>;
export function withSyntheticKernelOwnedRuntimeLockLease<T>(root:string,owner:unknown,parent:object,operation:(lease:ActualRuntimeLockLease)=>Promise<T>):Promise<T>;
export function abandonKernelRuntimeOwner(root:string,owner:unknown,parent:object):Promise<void>;
declare const recoveryReviewBrand: unique symbol;
export interface RuntimeOwnerRecoveryReview { readonly [recoveryReviewBrand]: true }
export function prepareApprovedRuntimeOwnerRecovery(root:string,input:unknown):Promise<RuntimeOwnerRecoveryReview>;
export function prepareSyntheticKernelRuntimeOwnerRecovery(root:string,input:unknown):Promise<RuntimeOwnerRecoveryReview>;
export function recoverApprovedRuntimeOwner(root:string,input:unknown):Promise<{readonly kind:'owner-reconciled'}>;
export function recoverSyntheticKernelRuntimeOwner(root:string,input:unknown):Promise<{readonly kind:'owner-reconciled'}>;
export function retireApprovedRuntimeOwner(root:string,lease:ActualRuntimeLockLease,owner:ApprovedRuntimeOwner,parent:object,proof:unknown):Promise<void>;

export function assertApprovedRuntimeOwnerLease(root:string,lease:unknown,ownerBootId:string):Promise<ApprovedOwnerMarkerV2>;
