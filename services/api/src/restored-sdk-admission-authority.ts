import type {RestoredOwnedChildGrant} from '../../../scripts/maintenance-restored-api-provenance.mjs';
import type {RetiredRestoreAdmissionGrant,RestoredPolicyStartupGrant} from '../../../scripts/maintenance-restored-retired-provenance.mjs';
export interface RestoredSdkAdmissionIdentity{
 readonly ownerBootId:string;readonly operationId:string;readonly freshApiBootId:string;readonly installedRecordHash:string;readonly enrollmentRecordHash:string;
 readonly status:'configured'|'budget_selection_required';readonly contextKey:string|null;readonly inventoryDigest:string;readonly cacheLocalId:string|null;
}
type Ownership=Readonly<{ownerBootId:string;bootId:string;privatePort:number}>;
type Readiness=Readonly<{contextKey:string|null;movementContext:string|null;inventoryDigest:string;cacheLocalId:string|null}>;
const unavailable=()=>Error('Restored history and child admission could not be verified. Keep both gates fenced.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
declare const admissionBrand:unique symbol,policyBrand:unique symbol;
export interface RestoredSdkAdmissionAuthority{readonly [admissionBrand]:true}
export interface RestoredPolicyStartupAuthority{readonly [policyBrand]:true}
interface AdmissionBinding{readonly root:string;readonly ownership:Ownership;readonly startup:RestoredOwnedChildGrant;readonly grant:RetiredRestoreAdmissionGrant;readonly readiness:Readiness;readonly identity:RestoredSdkAdmissionIdentity;consumed:boolean}
interface PolicyBinding{readonly root:string;readonly ownership:Ownership;readonly grant:RestoredPolicyStartupGrant}
const admissions=new WeakMap<object,AdmissionBinding>(),policies=new WeakMap<object,PolicyBinding>();let admissionAttempted=false,policyAttempted=false;
async function verifyAdmission(root:string,ownership:Ownership,startup:RestoredOwnedChildGrant,input:unknown,readiness:Readiness){const module=await import('../../../scripts/maintenance-restored-retired-provenance.mjs');return module.verifyRetiredRestoreAdmission(root,ownership,startup,input,readiness);}
async function verifyPolicy(root:string,ownership:Ownership,input:unknown){const module=await import('../../../scripts/maintenance-restored-retired-provenance.mjs');return module.verifyRestoredPolicyStartup(root,ownership,input);}
/** Fixed child-local admission, after actual parent retired-history authority.
 * Raw matching objects or ordinary C1 messages cannot mint this permit. */
export async function prepareRestoredSdkAdmissionAuthority(root:string,ownership:Ownership,startup:RestoredOwnedChildGrant,input:unknown,readiness:Readiness):Promise<RestoredSdkAdmissionAuthority>{
 if(admissionAttempted)throw unavailable();admissionAttempted=true;const grant=await verifyAdmission(root,ownership,startup,input,readiness);
 const identity=Object.freeze({ownerBootId:startup.ownerBootId,operationId:startup.operationId,freshApiBootId:startup.freshApiBootId,installedRecordHash:startup.installedRecordHash,enrollmentRecordHash:startup.enrollmentRecordHash,status:grant.contextKey===null?'budget_selection_required' as const:'configured' as const,contextKey:grant.contextKey,inventoryDigest:grant.inventoryDigest,cacheLocalId:grant.cacheLocalId});
 const proof=Object.freeze(Object.create(null)) as RestoredSdkAdmissionAuthority;admissions.set(proof,{root,ownership:Object.freeze({...ownership}),startup,grant,readiness:Object.freeze({...readiness}),identity,consumed:false});return proof;
}
export async function assertRestoredSdkAdmissionAuthority(permit:unknown,identity:RestoredSdkAdmissionIdentity):Promise<void>{
 const b=permit&&typeof permit==='object'?admissions.get(permit):undefined;if(!b||b.consumed||!equal(b.identity,identity))throw unavailable();b.consumed=true;await verifyAdmission(b.root,b.ownership,b.startup,b.grant,b.readiness);
}
/** A later normal owned startup has a new boot and a separate validated
 * policy receipt; this does not authorize restoring or selecting a budget. */
export async function prepareRestoredPolicyStartupAuthority(root:string,ownership:Ownership,input:unknown):Promise<RestoredPolicyStartupAuthority>{
 if(policyAttempted)throw unavailable();policyAttempted=true;const grant=await verifyPolicy(root,ownership,input),proof=Object.freeze(Object.create(null)) as RestoredPolicyStartupAuthority;policies.set(proof,{root,ownership:Object.freeze({...ownership}),grant});return proof;
}
export async function assertRestoredPolicyStartupAuthority(root:string,permit:unknown):Promise<void>{const b=permit&&typeof permit==='object'?policies.get(permit):undefined;if(!b||b.root!==root)throw unavailable();await verifyPolicy(root,b.ownership,b.grant);}
