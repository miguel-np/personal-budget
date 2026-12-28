import type {RestoredOwnedChildGrant} from './maintenance-restored-api-provenance.mjs';
export interface RetiredRestoreAdmissionGrant{readonly version:1;readonly kind:'retired-restore-admission';readonly ownerBootId:string;readonly operationId:string;readonly freshApiBootId:string;readonly retiredHistoryHash:string;readonly policyHash:string;readonly inventoryDigest:string;readonly contextKey:string|null;readonly movementContext:string|null;readonly cacheLocalId:string|null}
export interface RestoredPolicyStartupGrant{readonly version:1;readonly kind:'restored-cache-policy';readonly ownerBootId:string;readonly apiBootId:string;readonly operationId:string;readonly retiredHistoryHash:string;readonly policyHash:string;readonly imageId:string;readonly platform:'linux/amd64'|'linux/arm64';readonly parentPid:number;readonly childPid:number}
type Ownership=Readonly<{ownerBootId:string;bootId:string;privatePort:number}>;
export function parseRetiredRestoreAdmissionGrant(input:unknown):RetiredRestoreAdmissionGrant;
export function verifyRetiredRestoreAdmission(root:string,ownership:Ownership,startup:RestoredOwnedChildGrant,input:unknown,readiness:Readonly<{contextKey:string|null;movementContext:string|null;inventoryDigest:string;cacheLocalId:string|null}>):Promise<RetiredRestoreAdmissionGrant>;
export function parseRestoredPolicyStartupGrant(input:unknown):RestoredPolicyStartupGrant;
export function verifyRestoredPolicyStartup(root:string,ownership:Ownership,input:unknown):Promise<RestoredPolicyStartupGrant>;
