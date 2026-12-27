import type {HistoryRetirementScope} from './approved-restore-history-retirement.js';
import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import {createHash} from 'node:crypto';
import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {assertApprovedRestoreRestartAdmission,readApprovedRestoreStartupMarkerAfterStart,readApprovedRestoreStartupMarkerAfterBind} from './approved-restore-startup-marker.js';
import type {StartupMarkerScope} from './approved-restore-startup-transition.js';
import type {ApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';
import {assertApprovedRuntime,assertRuntimeContainer,existingActualContainer,inspectApprovedContainerHealth,readApprovedLocalConfig,runApprovedDocker,type ValidatedActualRuntime} from './actual-runtime-preflight.js';
import {HARDENED_IMAGE,HARDENED_MARKER} from './actual-runtime-provenance.js';
import {directoryIdentity} from './restore-physical-roots.js';
import {closeRotationHandles,fdPath,openMaintenanceParents,openPrivateFile,privateDirectory,readPrivateBytes,verifyDirectory,verifyPrivateFile,verifyRotationScope,type PrivateDirectory,type PrivateFile,type MaintenanceParents} from './maintenance-rotation-files.js';
export type RunningExecutionScope=[...StartupMarkerScope,startupMarkerProof:unknown,restartAdmissionProof:unknown];
declare const expectationBrand:unique symbol,mountedBrand:unique symbol;
export interface ApprovedRestoreMountExpectation{readonly [expectationBrand]:true}
export interface ApprovedRestoreMountedActual{readonly [mountedBrand]:true}
const unavailable=()=>Error('Exact restored Actual mount/process unavailable. Preserve all roots, keep gates fenced and do not retry.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const stateSchema=z.object({id:z.string().regex(/^[a-f0-9]{64}$/u),running:z.boolean(),pid:z.number().int().nonnegative(),startedAt:z.string().max(64),restartCount:z.number().int().nonnegative()}).strict();
type State=z.infer<typeof stateSchema>;
const format='{"id":{{json .Id}},"running":{{json .State.Running}},"pid":{{json .State.Pid}},"startedAt":{{json .State.StartedAt}},"restartCount":{{json .RestartCount}}}';
const probe="const fs=require('node:fs'),crypto=require('node:crypto');const root=fs.lstatSync('/data',{bigint:true}),path='/data/.personal-budget-hardened-runtime',before=fs.lstatSync(path,{bigint:true});const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const file=fs.fstatSync(fd,{bigint:true});const keys=['dev','ino','uid','gid','mode','size','nlink','mtimeNs','ctimeNs'];if(!root.isDirectory()||!file.isFile()||file.nlink!==1n||file.size<1n||file.size>256n||keys.some(k=>file[k]!==before[k]))throw Error('mount');const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd,{bigint:true}),named=fs.lstatSync(path,{bigint:true});if(keys.some(k=>after[k]!==file[k]||named[k]!==file[k]))throw Error('marker');const id=(s,n)=>Object.fromEntries(n.map(k=>[k,String(s[k])]));process.stdout.write(JSON.stringify({root:id(root,keys.slice(0,5)),marker:id(file,keys),digest:crypto.createHash('sha256').update(bytes).digest('hex')})+'\\n');}finally{fs.closeSync(fd);}";
interface Binding{readonly scope:RunningExecutionScope;readonly record:ApprovedRestoreStartupRecord;readonly runtime:ValidatedActualRuntime;readonly parents:MaintenanceParents;readonly root:PrivateDirectory;readonly marker:PrivateFile;readonly stopped:State;readonly handles:FileHandle[];running?:State;failed:boolean;busy:boolean;mounted?:ApprovedRestoreMountedActual}
const expectations=new WeakMap<object,Binding>(),mounted=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function exact(scope:RunningExecutionScope,proof:unknown){const b=proof&&typeof proof==='object'?expectations.get(proof):undefined;if(!b||b.failed||!b.scope.every((x,i)=>scope[i]===x))throw unavailable();return b;}
async function state(root:string,id:string):Promise<State>{
  const result=await runApprovedDocker(root,['container','inspect','--format',format,id]);let parsed:unknown;try{parsed=JSON.parse(result.stdout);}catch{throw unavailable();}
  const value=stateSchema.safeParse(parsed);if(!value.success||value.data.id!==id||value.data.running!==(value.data.pid>0))throw unavailable();return value.data;
}
function stats(file:PrivateFile){return {...directoryIdentity(file.info),size:String(file.info.size),nlink:String(file.info.nlink),mtimeNs:String(file.info.mtimeNs),ctimeNs:String(file.info.ctimeNs)};}
async function verifyHost(b:Binding){
  const [root,lease]=b.scope;
  await verifyRotationScope(root,lease,b.parents,[b.root]);await verifyDirectory(b.root);await verifyPrivateFile(b.marker);
  const bytes=await readPrivateBytes(b.marker);if(!bytes.equals(Buffer.from(HARDENED_IMAGE+'\n'))||!equal(directoryIdentity(b.root.info),b.record.actualIdentity))throw unavailable();return {root:directoryIdentity(b.root.info),marker:stats(b.marker),digest:hash(bytes)};
}
/** Before any fixed container start. Hold original restored host mount and
 * marker descriptors and exact stopped container generation. */
export async function prepareApprovedRestoreMountExpectation(...scope:RunningExecutionScope):Promise<ApprovedRestoreMountExpectation>{
  const admission=scope[11];if(!admission||typeof admission!=='object'||attempted.has(admission))throw unavailable();attempted.add(admission);
  const record=await assertApprovedRestoreRestartAdmission(...scope),[root,lease]=scope,handles:FileHandle[]=[];
  try{
    const config=await readApprovedLocalConfig(root),runtime=await assertApprovedRuntime(root,config.dataDirectory);
    if(config.dataDirectory!==join(root,'.local','hardened','actual-server-data')||runtime.identity.imageId!==record.imageId||runtime.identity.platform!==record.platform||await existingActualContainer(root)!==record.containerId)throw unavailable();
    await assertRuntimeContainer(root,runtime,config.dataDirectory,'stopped');const stopped=await state(root,record.containerId);if(stopped.running)throw unavailable();
    const parents=await openMaintenanceParents(root,lease,handles),data=await privateDirectory(join(fdPath(parents.hardened.handle),'actual-server-data'),config.dataDirectory,handles),marker=await openPrivateFile(join(fdPath(data.handle),HARDENED_MARKER),256n,handles);
    const b:Binding={scope:[...scope],record,runtime,parents,root:data,marker,stopped,handles,failed:false,busy:false};
    await verifyHost(b);if(!equal(record,await assertApprovedRestoreRestartAdmission(...scope))||!equal(await state(root,record.containerId),stopped))throw unavailable();await verifyHost(b);
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreMountExpectation;expectations.set(proof,b);return proof;
  }catch(error){await closeRotationHandles(handles);throw error;}
}
type AfterBind={readonly scope:RestoreApiPrebindScope;readonly prebind:ApprovedRestoreApiPrebind;readonly controller:unknown;readonly history?:HistoryRetirementScope};
async function running(b:Binding,after?:AfterBind):Promise<State>{
  const [root]=b.scope,record=b.record;
  const readMarker=async()=>after?.history?{record:await (await import('./approved-restore-history-retirement.js')).readApprovedRestoreRetiredStartupIntent(after.history)}:after?readApprovedRestoreStartupMarkerAfterBind(after.scope,after.prebind,after.controller):readApprovedRestoreStartupMarkerAfterStart(...b.scope);
  const marker=await readMarker();if(!equal(marker.record,record)||await existingActualContainer(root)!==record.containerId)throw unavailable();
  await assertRuntimeContainer(root,b.runtime,b.root.canonical,'running');
  if(!(await inspectApprovedContainerHealth(root,b.runtime,b.root.canonical)))throw unavailable();
  const generation=await state(root,record.containerId);
  if(!generation.running||generation.restartCount!==b.stopped.restartCount||!Number.isFinite(Date.parse(generation.startedAt))||!Number.isFinite(Date.parse(b.stopped.startedAt))||Date.parse(generation.startedAt)<=Date.parse(b.stopped.startedAt)||b.running&&!equal(generation,b.running))throw unavailable();
  const expected=await verifyHost(b),result=await runApprovedDocker(root,['container','exec',record.containerId,'/usr/local/bin/node','-e',probe]);
  let actual:unknown;try{actual=JSON.parse(result.stdout);}catch{throw unavailable();}
  if(!equal(actual,expected)||!equal((await readMarker()).record,record)||!equal(await state(root,record.containerId),generation))throw unavailable();
  if(!equal(await verifyHost(b),expected))throw unavailable();return generation;
}
export async function verifyApprovedRestoreMountedActual(...args:[...RunningExecutionScope,expectation:unknown]):Promise<ApprovedRestoreMountedActual>{
  const scope=args.slice(0,12) as RunningExecutionScope,b=exact(scope,args[12]);if(b.busy||b.mounted)throw unavailable();b.busy=true;
  try{const generation=await running(b);b.running=generation;if(!equal(await running(b),generation))throw unavailable();const proof=Object.freeze(Object.create(null)) as ApprovedRestoreMountedActual;b.mounted=proof;mounted.set(proof,b);return proof;}
  catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}
export async function assertApprovedRestoreMountedActual(...args:[...RunningExecutionScope,expectation:unknown,mountedProof:unknown]){
  const scope=args.slice(0,12) as RunningExecutionScope,b=exact(scope,args[12]),proof=args[13];if(!proof||typeof proof!=='object'||mounted.get(proof)!==b||b.mounted!==proof||b.busy)throw unavailable();b.busy=true;
  try{const generation=await running(b);return Object.freeze({containerId:b.record.containerId,imageId:b.record.imageId,platform:b.record.platform,mountIdentity:b.record.actualIdentity,processIdentity:{pid:generation.pid,startedAt:generation.startedAt,restartCount:generation.restartCount}});}
  catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}
export async function releaseApprovedRestoreMountExpectation(...args:[...RunningExecutionScope,expectation:unknown]):Promise<void>{
  const scope=args.slice(0,12) as RunningExecutionScope,proof=args[12],b=proof&&typeof proof==='object'?expectations.get(proof):undefined;
  if(!b||b.busy||!b.scope.every((x,i)=>scope[i]===x))throw unavailable();expectations.delete(proof as object);b.failed=true;await closeRotationHandles(b.handles);
}

/** Last exact held mount/marker and original stopped generation check,
 * immediately before the single fixed start command. */
export async function assertApprovedRestoreMountExpectationBeforeStart(...args:[...RunningExecutionScope,expectation:unknown]):Promise<void>{
  const scope=args.slice(0,12) as RunningExecutionScope,b=exact(scope,args[12]);
  if(b.busy||b.mounted||b.running||!equal(b.record,await assertApprovedRestoreRestartAdmission(...scope))||
    !equal(await state(scope[0],b.record.containerId),b.stopped))throw unavailable();
  await verifyHost(b);
}

/** Same mounted original running generation, now using only the actual fresh
 * fenced controller and exact original transcript after private bind. */
export async function assertApprovedRestoreMountedActualAfterBind(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,expectation:unknown,mountedProof:unknown){
  const original=scope.slice(0,12) as RunningExecutionScope,b=exact(original,expectation);
  if(!mountedProof||typeof mountedProof!=='object'||mounted.get(mountedProof)!==b||b.mounted!==mountedProof||b.busy)throw unavailable();b.busy=true;
  try{const generation=await running(b,{scope,prebind,controller});return Object.freeze({containerId:b.record.containerId,imageId:b.record.imageId,platform:b.record.platform,mountIdentity:b.record.actualIdentity,processIdentity:{pid:generation.pid,startedAt:generation.startedAt,restartCount:generation.restartCount}});}
  catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}

/** Same retained original mount/generation after exact active records were
 * retired, using only the actual private history writer's canonical copy. */
export async function assertApprovedRestoreMountedActualAfterRetirement(args:HistoryRetirementScope,expectation:unknown,mountedProof:unknown){
  const [scope,prebind,controller]=args,original=scope.slice(0,12) as RunningExecutionScope,b=exact(original,expectation);
  if(!mountedProof||typeof mountedProof!=='object'||mounted.get(mountedProof)!==b||b.mounted!==mountedProof||b.busy)throw unavailable();b.busy=true;
  try{const generation=await running(b,{scope,prebind,controller,history:args});return Object.freeze({containerId:b.record.containerId,imageId:b.record.imageId,platform:b.record.platform,mountIdentity:b.record.actualIdentity,processIdentity:{pid:generation.pid,startedAt:generation.startedAt,restartCount:generation.restartCount}});}
  catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}

/** Fresh lease final admission rechecks same retained original process and
 * live mount without reusing the expired old owner lease. The caller must
 * first establish genuine retired admission and exact fresh owner. */
export async function assertApprovedRestoreMountedAfterFreshLease(root:string,lease:unknown,args:HistoryRetirementScope,expectation:unknown,mountedProof:unknown){
  const [scope]=args,original=scope.slice(0,12) as RunningExecutionScope,b=exact(original,expectation);
  if(root!==scope[0]||lease===scope[1]||!mountedProof||typeof mountedProof!=='object'||mounted.get(mountedProof)!==b||b.mounted!==mountedProof||!b.running||b.busy)throw unavailable();b.busy=true;
  try{
    const {assertApprovedRuntimeOwnerLease}=await import('./actual-runtime-lock.mjs');await assertApprovedRuntimeOwnerLease(root,lease,b.record.ownerBootId);
    if(await existingActualContainer(root)!==b.record.containerId)throw unavailable();await assertRuntimeContainer(root,b.runtime,b.root.canonical,'running');
    if(!await inspectApprovedContainerHealth(root,b.runtime,b.root.canonical)||!equal(await state(root,b.record.containerId),b.running))throw unavailable();
    await verifyDirectory(b.root);await verifyPrivateFile(b.marker);const bytes=await readPrivateBytes(b.marker);
    const expected={root:directoryIdentity(b.root.info),marker:stats(b.marker),digest:hash(bytes)},observed=await runApprovedDocker(root,['container','exec',b.record.containerId,'/usr/local/bin/node','-e',probe]);
    if(!equal(JSON.parse(observed.stdout),expected)||!equal(await state(root,b.record.containerId),b.running))throw unavailable();
    await assertApprovedRuntimeOwnerLease(root,lease,b.record.ownerBootId);await verifyDirectory(b.root);await verifyPrivateFile(b.marker);
    return Object.freeze({containerId:b.record.containerId,mountIdentity:b.record.actualIdentity,processIdentity:{pid:b.running.pid,startedAt:b.running.startedAt,restartCount:b.running.restartCount}});
  }catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}
