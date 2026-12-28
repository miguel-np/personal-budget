import { lstat,opendir,realpath } from 'node:fs/promises';
import { z } from 'zod';
import type { ActualApiContract } from './actual-api-contract.js';
import { ActualAdapterError } from './actual-adapter-error.js';

export const restoreInventoryUnavailable=()=>new ActualAdapterError('UPSTREAM_FAILURE','Restored server inventory could not be verified.');
const providerId=z.string().uuid().refine(value=>value===value.toLowerCase());
const row=z.object({
  fileId:providerId,groupId:providerId,name:z.string().min(1).max(100),
  deleted:z.literal(false),encryptKeyId:z.string().min(1).max(128).nullable(),
}).strict();
// Actual's pinned ADMIN list has a 1000-record limit. At this limit
// omission of the previous budget cannot be treated as proof of absence.
const listing=z.array(row).max(999);

function supportedRestoreInventoryPlatform():boolean{
  return process.platform==='linux'&&typeof process.getuid==='function'&&typeof process.getgid==='function';
}
async function observedIdentity(path:string){
  if(!supportedRestoreInventoryPlatform())throw restoreInventoryUnavailable();
  const info=await lstat(path,{bigint:true});
  if(!info.isDirectory()||info.isSymbolicLink()||await realpath(path)!==path||
    info.uid!==BigInt(process.getuid!())||info.gid!==BigInt(process.getgid!())||(info.mode&0o777n)!==0o700n)throw restoreInventoryUnavailable();
  return {dev:info.dev,ino:info.ino};
}
export async function inspectEmptyRestoreCache(path:string):Promise<()=>Promise<void>>{
  const before=await observedIdentity(path);
  const dir=await opendir(path,{bufferSize:1});
  try{if(await dir.read()!==null)throw restoreInventoryUnavailable();}
  finally{await dir.close();}
  const recheck=async()=>{
    const now=await observedIdentity(path);
    if(now.dev!==before.dev||now.ino!==before.ino)throw restoreInventoryUnavailable();
  };
  await recheck();
  return recheck;
}

export function normalizeRestoreInventory(value:unknown){
  const result=listing.safeParse(value);
  if(!result.success)throw restoreInventoryUnavailable();
  const files=result.data;
  if(new Set(files.map(item=>item.fileId)).size!==files.length||
     new Set(files.map(item=>item.groupId)).size!==files.length)throw restoreInventoryUnavailable();
  return files.sort((a,b)=>a.fileId.localeCompare(b.fileId));
}
/** Only the positive authenticated server inventory. Never use merged
 * getBudgets() (it may mask remote errors or expose stale local files). */
export async function readVerifiedRestoreInventory(api:ActualApiContract){
  if(!api.verifySingleUserServer||!api.getRemoteBudgets)throw restoreInventoryUnavailable();
  try{
    await api.verifySingleUserServer();
    const before=normalizeRestoreInventory(await api.getRemoteBudgets());
    await api.verifySingleUserServer();
    const after=normalizeRestoreInventory(await api.getRemoteBudgets());
    if(JSON.stringify(before)!==JSON.stringify(after))throw restoreInventoryUnavailable();
    return Object.freeze(after);
  }catch{throw restoreInventoryUnavailable();}
}

export async function readRestoreServerFileIds(api:ActualApiContract):Promise<readonly string[]>{
  return Object.freeze((await readVerifiedRestoreInventory(api)).map(item=>item.fileId));
}

/** One isolated, unselected SDK session. The caller must be a dedicated fresh
 * child; this function confers no installed proof or authority to activate. */
export async function inspectRestoreServerFileIds(config:{readonly serverURL:string;readonly dataDir:string;readonly password:string},api:ActualApiContract):Promise<readonly string[]>{
  if(!supportedRestoreInventoryPlatform()||config.serverURL!=='http://127.0.0.1:5006'||!config.password||!api.shutdownWithoutBudgetSync)throw restoreInventoryUnavailable();
  const recheck=await inspectEmptyRestoreCache(config.dataDir);
  let ids:readonly string[];
  try{
    await api.init(config);
    ids=await readRestoreServerFileIds(api);
    await recheck();
  }finally{
    try{await api.shutdownWithoutBudgetSync();}
    catch{throw restoreInventoryUnavailable();}
  }
  await recheck();
  return ids;
}
