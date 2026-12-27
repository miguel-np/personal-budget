import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {assertApprovedRestoreStartupTransition,readApprovedRestoreStartupTransitionRecord,readApprovedRestoreStartupTransitionRecordAfterStart,readApprovedRestoreStartupTransitionRecordAfterBind,type StartupMarkerScope} from './approved-restore-startup-transition.js';
import {assertApprovedRestoreCacheEnrollmentForStartup,type PrivateCacheMarkerEvidence} from './approved-restore-cache-enrollment.js';
import {encodeApprovedRestoreStartupRecord,type ApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';
import {cacheMarkerEvidence,type StartupMarkerTopology} from './restore-cache-enrollment-topology.js';
import {closeRotationHandles,fdPath,metadata,openMaintenanceParents,openPrivateFile,readPrivateBytes,verifyRotationScope,writeExclusivePrivateFile} from './maintenance-rotation-files.js';

declare const markerBrand:unique symbol,admissionBrand:unique symbol;
export interface ApprovedRestoreStartupMarker{readonly [markerBrand]:true}
export interface ApprovedRestoreRestartAdmission{readonly [admissionBrand]:true}
const unavailable=()=>Error('Exact approved restore startup marker unavailable. Keep gates fenced; no retry is authorized.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
interface Binding{readonly scope:StartupMarkerScope;readonly record:ApprovedRestoreStartupRecord;readonly marker:PrivateCacheMarkerEvidence;readonly bytes:Buffer;ready:boolean;failed:boolean;busy:boolean;admission?:ApprovedRestoreRestartAdmission}
const markers=new WeakMap<object,Binding>(),admissions=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function bound(scope:StartupMarkerScope,proof:unknown){const b=proof&&typeof proof==='object'?markers.get(proof):undefined;if(!b||b.failed||!b.scope.every((x,i)=>scope[i]===x))throw unavailable();return b;}
/** Active writer's exact immutable record only, no raw filename or generic
 * exception; can be called during its own post-fsync pair verification. */
async function readMarker(scope:StartupMarkerScope,b:Binding,record:ApprovedRestoreStartupRecord):Promise<StartupMarkerTopology>{
  const [root,lease]=scope;
  if(!equal(record,b.record))throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),file=await openPrivateFile(join(fdPath(parents.hardened.handle),b.marker.name),BigInt(b.bytes.length),handles),bytes=await readPrivateBytes(file);
    if(!bytes.equals(b.bytes)||!equal(cacheMarkerEvidence(b.marker.name,file.info,bytes),b.marker))throw unavailable();
    await verifyRotationScope(root,lease,parents);return {record:structuredClone(b.record),marker:structuredClone(b.marker)};
  }finally{await closeRotationHandles(handles);}
}
export async function readApprovedRestoreStartupMarkerScope(...args:[...StartupMarkerScope,markerProof:unknown]):Promise<StartupMarkerTopology>{
  const scope=args.slice(0,10) as StartupMarkerScope,b=bound(scope,args[10]);
  return readMarker(scope,b,await readApprovedRestoreStartupTransitionRecord(...scope));
}
async function verify(scope:StartupMarkerScope,proof:unknown,b:Binding){
  await readApprovedRestoreStartupMarkerScope(...scope,proof);
  await assertApprovedRestoreCacheEnrollmentForStartup(...scope,proof);
  return structuredClone(b.record);
}
/** Only actual original approved startup transition may write once. Partial
 * or uncertain marker is retained and ordinary activation remains fenced. */
export async function prepareApprovedRestoreStartupMarker(...scope:StartupMarkerScope):Promise<ApprovedRestoreStartupMarker>{
  const transition=scope[9];if(!transition||typeof transition!=='object'||attempted.has(transition))throw unavailable();
  const record=await assertApprovedRestoreStartupTransition(...scope);if(attempted.has(transition))throw unavailable();attempted.add(transition);
  const [root,lease]=scope,handles:FileHandle[]=[];let binding:Binding|undefined;
  try{
    const parents=await openMaintenanceParents(root,lease,handles),name='.full-restore-preserved-startup-'+record.operationId+'.intent.json',bytes=Buffer.from(encodeApprovedRestoreStartupRecord(record)),path=join(fdPath(parents.hardened.handle),name);
    if(await metadata(path)||!equal(record,await assertApprovedRestoreStartupTransition(...scope)))throw unavailable();
    await verifyRotationScope(root,lease,parents);
    const marker=cacheMarkerEvidence(name,await writeExclusivePrivateFile(path,bytes),bytes);await parents.hardened.handle.sync();
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreStartupMarker;
    binding={scope:[...scope],record,marker,bytes,ready:false,failed:false,busy:false};markers.set(proof,binding);
    await verify(scope,proof,binding);binding.ready=true;return proof;
  }catch(error){if(binding)binding.failed=true;throw error;}finally{try{await closeRotationHandles(handles);}catch(error){if(binding)binding.failed=true;throw error;}}
}
export async function assertApprovedRestoreStartupMarker(...args:[...StartupMarkerScope,markerProof:unknown]):Promise<ApprovedRestoreStartupRecord>{
  const scope=args.slice(0,10) as StartupMarkerScope,proof=args[10],b=bound(scope,proof);if(!b.ready||b.busy)throw unavailable();b.busy=true;
  try{return await verify(scope,proof,b);}catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}
/** One-use restart admission, distinct from actual start execution. It does
 * not accept a user-supplied container ID or permit a second attempt. */
export async function prepareApprovedRestoreRestartAdmission(...args:[...StartupMarkerScope,markerProof:unknown]):Promise<ApprovedRestoreRestartAdmission>{
  const scope=args.slice(0,10) as StartupMarkerScope,marker=args[10],b=bound(scope,marker);
  if(b.admission||!b.ready||b.busy)throw unavailable();await assertApprovedRestoreStartupMarker(...scope,marker);if(b.admission)throw unavailable();
  const admission=Object.freeze(Object.create(null)) as ApprovedRestoreRestartAdmission;b.admission=admission;admissions.set(admission,b);return admission;
}
export async function assertApprovedRestoreRestartAdmission(...args:[...StartupMarkerScope,markerProof:unknown,admissionProof:unknown]):Promise<ApprovedRestoreStartupRecord>{
  const scope=args.slice(0,10) as StartupMarkerScope,marker=args[10],proof=args[11],b=bound(scope,marker);
  if(!proof||typeof proof!=='object'||admissions.get(proof)!==b||b.admission!==proof)throw unavailable();return assertApprovedRestoreStartupMarker(...scope,marker);
}

/** Read-only continuation of the exact admitted original marker after start.
 * Actual mounted process proof is separately mandatory for any running claim. */
export async function readApprovedRestoreStartupMarkerAfterStart(...args:[...StartupMarkerScope,markerProof:unknown,admissionProof:unknown]):Promise<StartupMarkerTopology>{
  const scope=args.slice(0,10) as StartupMarkerScope,b=bound(scope,args[10]),proof=args[11];
  if(!b.ready||!proof||typeof proof!=='object'||admissions.get(proof)!==b||b.admission!==proof)throw unavailable();
  return readMarker(scope,b,await readApprovedRestoreStartupTransitionRecordAfterStart(...scope));
}

export async function readApprovedRestoreStartupMarkerAfterBind(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown):Promise<StartupMarkerTopology>{
  const original=scope.slice(0,10) as StartupMarkerScope,b=bound(original,scope[10]),proof=scope[11];
  if(!b.ready||!proof||typeof proof!=='object'||admissions.get(proof)!==b||b.admission!==proof)throw unavailable();
  return readMarker(original,b,await readApprovedRestoreStartupTransitionRecordAfterBind(scope,prebind,controller));
}
