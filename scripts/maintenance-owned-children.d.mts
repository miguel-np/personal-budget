import type {BackupParentCallbacks,OwnedBackupParentIpc} from './maintenance-backup-ipc.mjs';
import type { ChildProcess } from 'node:child_process';
import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
export interface ApiCapability { readonly bootId: string; readonly port: number; readonly key: string }
export interface OwnedApiController {
  readonly capability: ApiCapability;
  readonly state: string;
  start(selection?: { readonly kind: 'observe-current' } | { readonly kind: 'require-exact'; readonly key: string | null } | {readonly kind:'require-exact-fenced';readonly key:string;readonly operationId:string},policyReceipt?:RestoredPolicyStartupGrant): Promise<string | null>;
  verifyFenced(operationId:string,key:string):Promise<void>;
  admit(operationId:string,key:string):Promise<void>;
  attachBackupCreation(callbacks:BackupParentCallbacks):OwnedBackupParentIpc;
  drain(operationId: string): Promise<{ readonly contextKey: string | null; readonly creationPending: boolean;readonly movementContext:string|null }>;
  close(): Promise<void>;
  fence(): Promise<void>;
  abandon(): Promise<void>;
}
export interface OwnedFrontendController {
  readonly state: string;
  start(): Promise<void>;
  pause(operationId: string): Promise<void>;
  resume(candidate: ApiCapability): Promise<void>;
  status(status: unknown): Promise<void>;
  close(): Promise<void>;
}
export interface OwnedFrontendConfiguration {
  readonly frontendPort: number;
  readonly magicDnsOrigin: string | null;
  readonly localAccessToken: string | null;
  readonly allowedOrigins: readonly string[];
}
export interface OwnedRuntimePorts { readonly api: number; readonly frontend: number; readonly private: number }
declare const proofBrand: unique symbol;
export interface OwnedChildrenClosedProof { readonly [proofBrand]: true }
export function prepareOwnedApiChild(child: ChildProcess, ownerBootId: string, directPort: number, recordedPrivatePort?: number): Promise<OwnedApiController>;
export function prepareOwnedFrontendChild(child: ChildProcess, ownerBootId: string, frontendPort: number, configuration: OwnedFrontendConfiguration, initialApi: ApiCapability): OwnedFrontendController;
export function proveOwnedChildrenClosed(api: OwnedApiController, frontend: OwnedFrontendController, ownerBootId: string, ports: OwnedRuntimePorts): Promise<OwnedChildrenClosedProof>;
export function assertOwnedChildrenClosed(proof: unknown, ownerBootId: string, ports: OwnedRuntimePorts): Promise<void>;

declare const pausedProofBrand: unique symbol;
export interface OwnedApiPausedForBackupProof { readonly [pausedProofBrand]: true }
export function proveOwnedApiPausedForBackup(api:OwnedApiController,frontend:OwnedFrontendController,ownerBootId:string,operationId:string,ports:OwnedRuntimePorts):Promise<OwnedApiPausedForBackupProof>;
export function assertOwnedApiPausedForBackup(proof:unknown,ownerBootId:string,operationId:string,ports:OwnedRuntimePorts,apiBootId:string):Promise<void>;

export interface RestorePauseReview {
  readonly ownerBootId:string;readonly apiBootId:string;readonly operationId:string;
  readonly contextKey:string;readonly expectedMovementContext:string;
}
declare const restorePausedProofBrand:unique symbol;
export interface OwnedApiPausedForRestoreProof {readonly [restorePausedProofBrand]:true}
/** Exact operation closure evidence only; never authorizes a data mutation. */
export function pauseOwnedApiForRestore(root:string,lease:ActualRuntimeLockLease,api:OwnedApiController,frontend:OwnedFrontendController,review:RestorePauseReview):Promise<OwnedApiPausedForRestoreProof>;
/** Observer classification only; never successful closure evidence. */
export function isOwnedApiExpectedRestoreExit(api:OwnedApiController,ownerBootId:string,child:ChildProcess):boolean;
export function assertOwnedApiPausedForRestore(root:string,lease:ActualRuntimeLockLease,proof:unknown,review:RestorePauseReview):Promise<void>;

declare const fencedProofBrand:unique symbol;
export interface OwnedApiReadyForRotationProof {readonly [fencedProofBrand]:true}
export function proveOwnedApiReadyForRotation(api:OwnedApiController,frontend:OwnedFrontendController,ownerBootId:string,operationId:string,ports:OwnedRuntimePorts,key:string):Promise<OwnedApiReadyForRotationProof>;
export function assertOwnedApiReadyForRotation(proof:unknown,ownerBootId:string,operationId:string,ports:OwnedRuntimePorts,key:string,apiBootId:string):Promise<void>;

import type { RestoreIpcReview, OwnedRestoreParentCallbacks, attachOwnedRestoreParentIpc } from './maintenance-restore-ipc.js';
export function attachOwnedApiRestoreIpc(api:OwnedApiController,ownerBootId:string,callbacks:OwnedRestoreParentCallbacks):Promise<ReturnType<typeof attachOwnedRestoreParentIpc>>;
import type { BackupRestorationReservation } from '../services/api/src/backup-restoration.js';
export function assertOwnedApiRestoreReviewIdentity(api:OwnedApiController,ownerBootId:string):string;
export function consumeOwnedApiRestoreReviewRequest(api:OwnedApiController,ownerBootId:string,review:RestoreIpcReview,proof:unknown):Promise<void>;
export function consumeOwnedApiRestoreReservationDelivery(api:OwnedApiController,ownerBootId:string,reservation:BackupRestorationReservation,review:RestoreIpcReview,proof:unknown):Promise<void>;

import type {RestoredPolicyStartupGrant} from './maintenance-restored-retired-provenance.mjs';
import type { RestoreApiPrebindScope, ApprovedRestoreApiPrebind } from './approved-restore-api-prebind.js';
import type { RestoreReadiness } from './approved-restore-readiness.js';
import type { OwnerKernelGuard } from './maintenance-owner-kernel-lease.mjs';
declare const restoredControllerBrand:unique symbol;
export interface OwnedRestoredApiController {
  readonly [restoredControllerBrand]:true;
  readonly bootId:string;
  readonly privatePort:number;
  readonly state:string;
  fence():Promise<void>;
}
export function launchApprovedRestoredApiChild(scope:RestoreApiPrebindScope,prebindProof:ApprovedRestoreApiPrebind,guard:OwnerKernelGuard):Promise<OwnedRestoredApiController>;
export function assertApprovedRestoredApiFenced(scope:RestoreApiPrebindScope,prebindProof:ApprovedRestoreApiPrebind,controller:unknown):Promise<RestoreReadiness&{readonly inventoryDigest:string;readonly cacheLocalId:string|null}>;


import type {ApprovedRestorePostbindTopology} from './approved-restore-postbind-topology.js';
export function readApprovedRestoredApiTopologyProof(scope:RestoreApiPrebindScope,prebindProof:ApprovedRestoreApiPrebind,controller:unknown):ApprovedRestorePostbindTopology;

export function assertApprovedRestoredApiFencedAfterRetirement(root:string,lease:ActualRuntimeLockLease,controller:unknown,ownerBootId:string,operationId:string,freshApiBootId:string):Promise<RestoreReadiness&{readonly inventoryDigest:string;readonly cacheLocalId:string|null}>;
export function admitApprovedRestoredApi(root:string,lease:ActualRuntimeLockLease,retiredProof:unknown,controller:unknown):Promise<OwnedApiController>;

export function prepareOwnedRestoredPolicyStartup(root:string,lease:ActualRuntimeLockLease,api:OwnedApiController,ownerBootId:string):Promise<RestoredPolicyStartupGrant|undefined>;

export function readAdmittedRestoredApiChild(restoredController:unknown,api:OwnedApiController,ownerBootId:string):ChildProcess;

/** Failure-only exact private binding cleanup; no verified closure is returned. */
export function fenceAdmittedRestoredApi(restoredController:unknown,api:OwnedApiController):Promise<void>;
