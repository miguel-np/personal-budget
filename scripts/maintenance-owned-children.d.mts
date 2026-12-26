import type {BackupParentCallbacks,OwnedBackupParentIpc} from './maintenance-backup-ipc.mjs';
import type { ChildProcess } from 'node:child_process';
export interface ApiCapability { readonly bootId: string; readonly port: number; readonly key: string }
export interface OwnedApiController {
  readonly capability: ApiCapability;
  readonly state: string;
  start(selection?: { readonly kind: 'observe-current' } | { readonly kind: 'require-exact'; readonly key: string | null } | {readonly kind:'require-exact-fenced';readonly key:string;readonly operationId:string}): Promise<string | null>;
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

declare const fencedProofBrand:unique symbol;
export interface OwnedApiReadyForRotationProof {readonly [fencedProofBrand]:true}
export function proveOwnedApiReadyForRotation(api:OwnedApiController,frontend:OwnedFrontendController,ownerBootId:string,operationId:string,ports:OwnedRuntimePorts,key:string):Promise<OwnedApiReadyForRotationProof>;
export function assertOwnedApiReadyForRotation(proof:unknown,ownerBootId:string,operationId:string,ports:OwnedRuntimePorts,key:string,apiBootId:string):Promise<void>;
