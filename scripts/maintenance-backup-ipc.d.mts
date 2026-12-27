import type {ChildProcess} from 'node:child_process';
import type {BackupCreationAuthority,BackupCreationReservation,BackupCreationRuntime} from '../services/api/src/backup-creation.js';
import type {BackupCreationFilesystem} from '../services/api/src/backup-creation-filesystem.js';

export interface BackupIpcIdentity {
  readonly ownerBootId:string;readonly apiBootId:string;
  readonly parseAuthority:(input:unknown)=>BackupCreationAuthority;
  readonly parseReservation:(input:unknown)=>BackupCreationReservation;
}
export interface OwnedBackupChildIpc {readonly runtime:BackupCreationRuntime;close():void}
export interface OwnedBackupParentIpc {readonly state:string;enable():Promise<void>;close():void}
export interface BackupParentCallbacks extends Omit<BackupIpcIdentity,'ownerBootId'|'apiBootId'> {
  readonly readAuthority:()=>Promise<BackupCreationAuthority>;
  readonly afterReservation:(reservation:BackupCreationReservation)=>void;
  readonly deleteBackup?:(selection:unknown)=>Promise<boolean>;
}
export function createOwnedBackupChildIpc(options:BackupIpcIdentity&{readFilesystem:()=>Promise<BackupCreationFilesystem>;restoreEnabled?:boolean}):OwnedBackupChildIpc;
export function attachOwnedBackupParentIpc(child:ChildProcess,options:BackupIpcIdentity&BackupParentCallbacks):OwnedBackupParentIpc;
