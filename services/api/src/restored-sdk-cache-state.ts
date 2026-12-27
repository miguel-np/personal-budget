import {constants,type BigIntStats} from 'node:fs';
import {lstat,open,readdir,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import type {ActualRemoteBudgetRecord} from '@personal-budget/actual-adapter';
import type {RestoredSdkStartupGrant} from './restored-sdk-startup-authority.js';
const unavailable=()=>Error('Exact restored SDK cache state unavailable. Keep both gates fenced.');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const filenames=new Set(['metadata.json','db.sqlite','db.sqlite-wal','db.sqlite-shm','db.sqlite-journal','cache.sqlite','cache.sqlite-wal','cache.sqlite-shm','cache.sqlite-journal']);
const identity=(s:BigIntStats)=>({dev:String(s.dev),ino:String(s.ino),uid:String(s.uid),gid:String(s.gid),mode:String(s.mode)});
const same=(a:BigIntStats,b:BigIntStats)=>JSON.stringify(identity(a))===JSON.stringify(identity(b));
const full=(a:BigIntStats,b:BigIntStats)=>same(a,b)&&a.size===b.size&&a.nlink===b.nlink&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
function own(s:BigIntStats,root:BigIntStats){return s.dev===root.dev&&s.uid===root.uid&&s.gid===root.gid&&s.ino>0n&&(s.mode&0o7022n)===0n;}
async function verifyMetadata(path:string,before:BigIntStats,localId:string,selected:ActualRemoteBudgetRecord){
  if(before.size<2n||before.size>64n*1024n)throw unavailable();
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(!full(before,await fd.stat({bigint:true}))||await realpath('/proc/self/fd/'+fd.fd)!==path)throw unavailable();
    const bytes=Buffer.alloc(Number(before.size));const {bytesRead}=await fd.read(bytes,0,bytes.length,0);
    if(bytesRead!==bytes.length||!full(before,await fd.stat({bigint:true}))||!full(before,await lstat(path,{bigint:true})))throw unavailable();
    const v=JSON.parse(bytes.toString('utf8')) as Record<string,unknown>;
    if(!v||v.id!==localId||v.cloudFileId!==selected.fileId||v.groupId!==selected.groupId||v.budgetName!==selected.name||v.encryptKeyId!==null)throw unavailable();
  }finally{await fd.close();}
}
async function checkRoot(cache:string,expected:RestoredSdkStartupGrant['cacheIdentity']):Promise<BigIntStats>{
  if(process.platform!=='linux'||typeof process.getuid!=='function'||typeof process.getgid!=='function')throw unavailable();
  const root=await lstat(cache,{bigint:true});
  if(!root.isDirectory()||root.uid!==BigInt(process.getuid())||root.gid!==BigInt(process.getgid())||root.mode!==0o40700n||JSON.stringify(identity(root))!==JSON.stringify(expected)||await realpath(cache)!==cache)throw unavailable();
  return root;
}
async function verifySelectedCacheFiles(dir:string,names:readonly string[],root:BigIntStats,localId:string,selected:ActualRemoteBudgetRecord){
  if(!names.includes('metadata.json')||!names.includes('db.sqlite')||names.some(name=>!filenames.has(name)))throw unavailable();
  for(const name of names){const path=join(dir,name),info=await lstat(path,{bigint:true});
    if(!info.isFile()||!own(info,root)||info.nlink!==1n||await realpath(path)!==path)throw unavailable();
    if(name==='metadata.json')await verifyMetadata(path,info,localId,selected);
    if(name==='db.sqlite'&&info.size===0n)throw unavailable();}
}
async function verifySelectedCache(cache:string,root:BigIntStats,entries:readonly string[],selected:ActualRemoteBudgetRecord,localId:string|null){
  if(!localId||!uuid.test(localId)||entries.length!==1||entries[0]!==localId)throw unavailable();
  const dir=join(cache,localId),before=await lstat(dir,{bigint:true});
  if(!before.isDirectory()||!own(before,root)||await realpath(dir)!==dir)throw unavailable();
  const names=await readdir(dir);await verifySelectedCacheFiles(dir,names,root,localId,selected);
  if(!same(before,await lstat(dir,{bigint:true}))||JSON.stringify(names)!==JSON.stringify(await readdir(dir)))throw unavailable();
}
/** Private cache shape only, never a proof of restored ledger amounts. */
export async function assertRestoredSdkCacheState(cache:string,expected:RestoredSdkStartupGrant['cacheIdentity'],selected:ActualRemoteBudgetRecord|undefined,localId:string|null):Promise<void>{
  const root=await checkRoot(cache,expected),entries=await readdir(cache);
  if(selected)await verifySelectedCache(cache,root,entries,selected,localId);else if(localId!==null||entries.length!==0)throw unavailable();
  if(!same(root,await lstat(cache,{bigint:true}))||JSON.stringify(entries)!==JSON.stringify(await readdir(cache)))throw unavailable();
}
