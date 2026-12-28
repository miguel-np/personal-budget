import {join} from 'node:path';
import type {RestoredOwnedChildGrant} from '../../../scripts/maintenance-restored-api-provenance.mjs';
import type { ActualRemoteBudgetRecord } from '@personal-budget/actual-adapter';
export interface RestoredSdkStartupGrant{
 readonly ownerBootId:string;readonly operationId:string;readonly previousApiBootId:string;readonly freshApiBootId:string;
 readonly previousContextKey:string;readonly previousMovementContext:string;
 readonly installedRecordHash:string;readonly enrollmentRecordHash:string;
 readonly cacheDirectory:string;readonly stateDirectory:string;readonly legacyDirectory:string;readonly probeDirectory:string;
 readonly cacheIdentity:{readonly dev:string;readonly ino:string;readonly uid:string;readonly gid:string;readonly mode:string};
 readonly inventoryDigest:string;readonly inventory:readonly ActualRemoteBudgetRecord[];
}
const unavailable=()=>Error('Restored SDK startup authority unavailable. Preserve all copies and keep both gates fenced.');
declare const authorityBrand:unique symbol;
export interface RestoredSdkStartupAuthority{readonly [authorityBrand]:true}
type Ownership={readonly ownerBootId:string;readonly bootId:string;readonly privatePort:number};
interface Binding{readonly root:string;readonly ownership:Ownership;readonly wire:RestoredOwnedChildGrant;consumed:boolean}
const bindings=new WeakMap<object,Binding>();let enrolled=false;
async function verify(root:string,ownership:Ownership,input:unknown){const module=await import('../../../scripts/maintenance-restored-api-provenance.mjs');return module.verifyRestoredOwnedChildProvenance(root,ownership,input);}
export async function prepareRestoredSdkStartupAuthority(root:string,ownership:Ownership,input:unknown):Promise<RestoredSdkStartupAuthority>{
 if(enrolled)throw unavailable();const wire=await verify(root,ownership,input);if(enrolled)throw unavailable();enrolled=true;
 const proof=Object.freeze(Object.create(null)) as RestoredSdkStartupAuthority;bindings.set(proof,{root,ownership:Object.freeze({...ownership}),wire,consumed:false});return proof;
}
function get(permit:unknown):Binding{const binding=permit&&typeof permit==='object'?bindings.get(permit):undefined;if(!binding||binding.consumed)throw unavailable();return binding;}
export async function assertRestoredSdkStartupScope(root:string,permit:unknown):Promise<void>{const b=get(permit);if(b.root!==root)throw unavailable();await verify(root,b.ownership,b.wire);}
export async function assertRestoredSdkStartupAuthority(permit:unknown):Promise<RestoredSdkStartupGrant>{
 const b=get(permit);b.consumed=true;const g=await verify(b.root,b.ownership,b.wire),legacy=join(b.root,'.local','hardened','actual-api');
 return Object.freeze({ownerBootId:g.ownerBootId,operationId:g.operationId,previousApiBootId:g.previousApiBootId,freshApiBootId:g.freshApiBootId,previousContextKey:g.previousContextKey,previousMovementContext:g.previousMovementContext,installedRecordHash:g.installedRecordHash,enrollmentRecordHash:g.enrollmentRecordHash,cacheDirectory:join(legacy,'sdk-cache-v1'),stateDirectory:join(b.root,'.local','hardened','app-state'),legacyDirectory:legacy,probeDirectory:g.probeDirectory,cacheIdentity:g.cacheIdentity,inventoryDigest:g.inventoryDigest,inventory:g.inventory});
}
