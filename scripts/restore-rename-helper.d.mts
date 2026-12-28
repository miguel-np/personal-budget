export function assertRestoreRenameCompilerPrerequisite():Promise<void>;
export function prepareApprovedRestoreRenameHelper(root:string,lease:unknown):Promise<unknown>;
export function verifyApprovedRestoreRenameHelper(root:string,lease:unknown,token:unknown):Promise<void>;
export function releaseApprovedRestoreRenameHelper(root:string,lease:unknown,token:unknown):Promise<void>;

declare const approvedRestoreRenameResultBrand:unique symbol;
export interface ApprovedRestoreRenameResult {readonly [approvedRestoreRenameResultBrand]:true}
export function executeApprovedRestoreRenameHelper(root:string,lease:unknown,artifactProof:unknown,permit:unknown,journal:unknown,intentProof:unknown):Promise<ApprovedRestoreRenameResult>;
export function assertApprovedRestoreRenameResult(root:string,lease:unknown,artifactProof:unknown,permit:unknown,journal:unknown,intentProof:unknown,result:unknown):Promise<void>;

export function executeSyntheticRestoreHistoryReceipt(root:string,lease:unknown,token:unknown,raw:unknown):Promise<number>;

import type {HistoryRetirementScope} from './approved-restore-history-retirement.js';
export function executeApprovedRestoreHistoryRelocation(root:string,lease:unknown,artifactProof:unknown,scope:HistoryRetirementScope):Promise<unknown>;
export function assertApprovedRestoreHistoryRenameResult(root:string,lease:unknown,artifactProof:unknown,scope:HistoryRetirementScope,result:unknown):Promise<void>;
