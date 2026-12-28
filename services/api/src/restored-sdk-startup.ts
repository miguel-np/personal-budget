import {createHash} from 'node:crypto';
import {lstat,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {ActualBudgetAdapter,createActualApiContract,inspectEmptyRestoreCache,normalizeRestoreInventory,readVerifiedRestoreInventory,type ActualApiContract,type ActualRemoteBudgetRecord} from '@personal-budget/actual-adapter';
import {assertRestoredSdkStartupAuthority,type RestoredSdkStartupGrant} from './restored-sdk-startup-authority.js';
import {assertRestoredSdkCacheState} from './restored-sdk-cache-state.js';
import type {RestoredSdkAdmissionIdentity} from './restored-sdk-admission-authority.js';
import {assertExistingRestoredBudgetPartition} from './budget-state-migration.js';
import type {BudgetContextOptions} from './budget-context.js';
const unavailable=()=>Error('Exact restored SDK startup could not be established. Keep both gates fenced.');
const hash=/^[a-f0-9]{64}$/u;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const key=(id:string)=>createHash('sha256').update('personal-budget:actual:').update(id,'utf8').digest('hex');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
type Remote=ReturnType<typeof normalizeRestoreInventory>[number];
async function verifyRemote(api:ActualApiContract,rows:readonly Remote[]):Promise<void>{if(!equal(await readVerifiedRestoreInventory(api),rows))throw unavailable();}
async function verifyLocal(api:ActualApiContract,rows:readonly Remote[],selected?:Remote):Promise<string|null>{
  if(!api.getBudgets)throw unavailable();const all=await api.getBudgets();
  if(!Array.isArray(all)||all.length!==rows.length+(selected?1:0))throw unavailable();
  const echoes=all.filter(row=>row.state==='remote'),local=all.filter(row=>row.state!=='remote');
  if(echoes.length!==rows.length||rows.some(row=>echoes.filter(item=>item.cloudFileId===row.fileId&&item.groupId===row.groupId&&item.name===row.name).length!==1))throw unavailable();
  if(selected&&(local.length!==1||!local[0]?.id||local[0].state!==undefined||local[0].cloudFileId!==selected.fileId||local[0].groupId!==selected.groupId||local[0].name!==selected.name)||!selected&&local.length!==0)throw unavailable();
  return selected?local[0]!.id!:null;
}
function verifyGrantIdentity(options:BudgetContextOptions,grant:RestoredSdkStartupGrant):void{
  if(process.platform!=='linux'||typeof process.getuid!=='function'||typeof process.getgid!=='function'||!options.password||options.serverURL!=='http://127.0.0.1:5006')throw unavailable();
  const ids=[grant.ownerBootId,grant.operationId,grant.previousApiBootId,grant.freshApiBootId];
  if(ids.some(id=>!uuid.test(id))||new Set(ids).size!==4||[grant.previousContextKey,grant.previousMovementContext,grant.installedRecordHash,grant.enrollmentRecordHash,grant.inventoryDigest].some(value=>!hash.test(value))||grant.previousContextKey===grant.previousMovementContext||grant.installedRecordHash===grant.enrollmentRecordHash)throw unavailable();
}
async function verifyGrantPaths(options:BudgetContextOptions,grant:RestoredSdkStartupGrant):Promise<string>{
  const legacy=resolve(options.legacyStateDirectory),state=resolve(options.stateDirectory),cache=resolve(options.cacheDirectory);
  if(cache!==join(legacy,'sdk-cache-v1')||cache!==grant.cacheDirectory||state!==grant.stateDirectory||legacy!==grant.legacyDirectory||state===legacy||state.startsWith(legacy+'/')||legacy.startsWith(state+'/')||grant.probeDirectory===cache||grant.probeDirectory===legacy||grant.probeDirectory===state||grant.probeDirectory.startsWith(legacy+'/')||grant.probeDirectory.startsWith(state+'/')||(await Promise.all([legacy,state,cache,grant.probeDirectory].map(path=>realpath(path)))).some((path,index)=>path!==[legacy,state,cache,grant.probeDirectory][index]))throw unavailable();
  return cache;
}
async function checkedGrant(options:BudgetContextOptions,permit:unknown){
  const grant=await assertRestoredSdkStartupAuthority(permit);verifyGrantIdentity(options,grant);const cache=await verifyGrantPaths(options,grant);
  const checkIdentity=async()=>{const info=await lstat(cache,{bigint:true});const identity={dev:String(info.dev),ino:String(info.ino),uid:String(info.uid),gid:String(info.gid),mode:String(info.mode)};if(!info.isDirectory()||!equal(identity,grant.cacheIdentity))throw unavailable();};
  await checkIdentity();const keep=await inspectEmptyRestoreCache(cache);const recheck=async()=>{await checkIdentity();await keep();};
  const rows=normalizeRestoreInventory(grant.inventory);
  if(createHash('sha256').update(JSON.stringify(rows)).digest('hex')!==grant.inventoryDigest||new Set(rows.map(row=>key(row.fileId))).size!==rows.length)throw unavailable();
  const selected=rows.find(row=>key(row.fileId)===grant.previousContextKey);if(selected?.encryptKeyId)throw unavailable();
  if(selected)await assertExistingRestoredBudgetPartition(options.stateDirectory,key(selected.fileId));await recheck();
  return {rows,selected,recheck,inventoryDigest:grant.inventoryDigest,cacheIdentity:grant.cacheIdentity,startupIdentity:{ownerBootId:grant.ownerBootId,operationId:grant.operationId,freshApiBootId:grant.freshApiBootId,installedRecordHash:grant.installedRecordHash,enrollmentRecordHash:grant.enrollmentRecordHash}};
}
export interface RestoredSdkContextResult{readonly inventoryDigest:string;readonly rows:readonly ActualRemoteBudgetRecord[];readonly selected:ActualRemoteBudgetRecord|undefined;readonly adapter:ActualBudgetAdapter|null;readonly cacheLocalId:string|null;readonly assertCacheState:()=>Promise<void>;readonly startupIdentity:Pick<RestoredSdkAdmissionIdentity,'ownerBootId'|'operationId'|'freshApiBootId'|'installedRecordHash'|'enrollmentRecordHash'>;readonly activateOrdinary:()=>void}
export async function prepareRestoredSdkContext(options:BudgetContextOptions,permit:unknown):Promise<RestoredSdkContextResult>{
  const {rows,selected,recheck,inventoryDigest,cacheIdentity,startupIdentity}=await checkedGrant(options,permit);const api=createActualApiContract();
  if(!api.shutdownWithoutBudgetSync)throw unavailable();const config={serverURL:options.serverURL,password:options.password!,dataDir:resolve(options.cacheDirectory)};
  let cacheLocalId:string|null=null,admitted=false;
  const activateOrdinary=()=>{if(admitted)throw unavailable();admitted=true;};
  const verify=async(local?:Remote)=>{await recheck();await verifyRemote(api,rows);const observed=await verifyLocal(api,rows,local);if(local){if(cacheLocalId!==null&&cacheLocalId!==observed)throw unavailable();cacheLocalId=observed;}await recheck();};
  const assertCacheState=()=>assertRestoredSdkCacheState(config.dataDir,cacheIdentity,selected,cacheLocalId);
  const assertFresh=async()=>{await recheck();await inspectEmptyRestoreCache(config.dataDir);await recheck();};
  if(!selected){await assertFresh();try{await api.init(config);await verify();}finally{await api.shutdownWithoutBudgetSync();}await recheck();await assertCacheState();return {rows,selected:undefined,adapter:null,inventoryDigest,cacheLocalId:null,assertCacheState,startupIdentity,activateOrdinary};}
  let initialized=false,loaded=false;
  const guarded:ActualApiContract={...api,init:async(input)=>{if(admitted)return api.init(input);if(initialized||input.serverURL!==config.serverURL||input.password!==config.password||input.dataDir!==config.dataDir)throw unavailable();await assertFresh();await api.init(input);initialized=true;await verify();},downloadBudget:async(id)=>{if(admitted)return api.downloadBudget(id);if(!initialized||loaded||id!==selected.groupId)throw unavailable();await verify();await api.downloadBudget(id);await verify(selected);await assertCacheState();loaded=true;},sync:async()=>{if(admitted)return api.sync();if(!loaded)throw unavailable();await verify(selected);await assertCacheState();await api.sync();await verify(selected);await assertCacheState();},shutdown:()=>admitted?api.shutdown():api.shutdownWithoutBudgetSync!()};
  const adapter=new ActualBudgetAdapter({...config,budgetId:selected.groupId},guarded);
  try{const setup=await adapter.getSetupInfo();if(!loaded||!setup.budgetNameAvailable||setup.activeBudgetName!==selected.name.trim().slice(0,120))throw unavailable();await verify(selected);await assertCacheState();return {rows,selected,adapter,inventoryDigest,cacheLocalId,assertCacheState,startupIdentity,activateOrdinary};}catch(error){await adapter.closeWithoutBudgetSync();throw error;}
}
