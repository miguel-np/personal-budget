import type {RestoreRootIdentity} from './restore-physical-roots.js';
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { fdPath, sameFile, sameIdentity, verifyDirectory, type PrivateDirectory } from './maintenance-rotation-files.js';

const unavailable=()=>Error('Authenticated restore tree integrity could not be established.');
const fixtureEntries=10_000,fixtureBytes=128n*1024n*1024n,maxDepth=24;
export interface TreeEntry {readonly type:'file'|'directory';readonly stat:BigIntStats;readonly digest?:string;readonly size:bigint}
export type RestoreTree=ReadonlyMap<string,TreeEntry>;
interface Scan {entries:Map<string,TreeEntry>;bytes:bigint;maxEntries:number;maxBytes:bigint;cacheIdentity?:RestoreRootIdentity}
function owned(info:BigIntStats):boolean{
  return process.platform==='linux'&&info.uid===BigInt(process.getuid!())&&info.gid===BigInt(process.getgid!())&&
    info.ino>0n&&(info.mode&0o7022n)===0n;
}
function safeName(name:string):boolean{
  return name!=='.'&&name!=='..'&&name.length>0&&name.length<=255&&!/[\u0000-\u0020\u007f\\/]/u.test(name);
}
async function scanFile(path:string,canonical:string,relative:string,scan:Scan,before:BigIntStats):Promise<void>{
  if(!before.isFile()||!owned(before)||before.nlink!==1n||(before.mode&0o400n)===0n||before.size<0n)throw unavailable();
  scan.bytes+=before.size;if(scan.bytes>scan.maxBytes)throw unavailable();
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(!sameFile(before,await file.stat({bigint:true}))||await realpath(fdPath(file))!==canonical)throw unavailable();
    const hash=createHash('sha256');let bytes=0n;
    for await(const chunk of file.createReadStream({start:0,autoClose:false})){
      bytes+=BigInt(chunk.length);
      if(bytes>before.size)throw unavailable();
      hash.update(chunk);
    }
    if(bytes!==before.size||!sameFile(before,await file.stat({bigint:true}))||!sameFile(before,await lstat(path,{bigint:true})))throw unavailable();
    scan.entries.set(relative,{type:'file',stat:before,digest:hash.digest('hex'),size:bytes});
  }finally{await file.close();}
}
async function scanChild(path:string,canonical:string,relative:string,depth:number,scan:Scan,info:BigIntStats):Promise<void>{
  if(depth===0&&relative==='sdk-cache-v1'&&scan.cacheIdentity){
    const expected=scan.cacheIdentity;
    if(!info.isDirectory()||!owned(info)||(['dev','ino','uid','gid','mode'] as const).some(key=>String(info[key])!==expected[key]))throw unavailable();
    scan.entries.set(relative,{type:'directory',stat:info,size:0n});
  }else if(info.isDirectory())await scanDirectory(path,canonical,relative,depth+1,scan);
  else await scanFile(path,canonical,relative,scan,info);
}
async function scanDirectory(path:string,canonical:string,relative:string,depth:number,scan:Scan):Promise<void>{
  const before=await lstat(path,{bigint:true});
  if(depth>maxDepth||!before.isDirectory()||!owned(before)||(before.mode&0o700n)!==0o700n||await realpath(path)!==canonical)throw unavailable();
  const handle=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try{
    if(!sameFile(before,await handle.stat({bigint:true}))||await realpath(fdPath(handle))!==canonical)throw unavailable();
    scan.entries.set(relative,{type:'directory',stat:before,size:0n});
    const names=await opendir(fdPath(handle),{bufferSize:1});
    const seen=new Set<string>();
    try{
      for(;;){
        const entry=await names.read();if(!entry)break;
        const name=entry.name,childPath=join(fdPath(handle),name),childCanonical=join(canonical,name),child=relative?relative+'/'+name:name;
        if(!safeName(name)||seen.has(name)||child.length>512||scan.entries.size>=scan.maxEntries)throw unavailable();
        seen.add(name);
        const info=await lstat(childPath,{bigint:true});
        await scanChild(childPath,childCanonical,child,depth,scan,info);
      }
    }finally{await names.close();}
    if(!sameFile(before,await handle.stat({bigint:true}))||!sameFile(before,await lstat(path,{bigint:true})))throw unavailable();
  }finally{await handle.close();}
}
async function scanBoundedTree(anchor:PrivateDirectory,path:string,authenticated:boolean,cacheIdentity?:RestoreRootIdentity):Promise<RestoreTree>{
  const space=authenticated?await statfs(fdPath(anchor.handle),{bigint:true}):null;
  const capacity=space?space.blocks*space.bsize:fixtureBytes;
  const maxBytes=capacity<BigInt(Number.MAX_SAFE_INTEGER)?capacity:BigInt(Number.MAX_SAFE_INTEGER);
  const scan:Scan={entries:new Map(),bytes:0n,maxEntries:authenticated?20_000:fixtureEntries,maxBytes,...(cacheIdentity?{cacheIdentity}:{})};
  await scanDirectory(path,path,'',0,scan);
  return scan.entries;
}

/** Physical current-root readback only. No path is discovered or created
 * here; the caller must have opened the exact approved directory. */
export async function captureRestoreRoot(anchor:PrivateDirectory):Promise<RestoreTree>{
  await verifyDirectory(anchor);
  const tree=await scanBoundedTree(anchor,anchor.canonical,true);
  const root=tree.get('');
  if(!root||!sameIdentity(anchor.info,root.stat))throw unavailable();
  const identities=new Set<string>();
  for(const entry of tree.values()){
    const identity=entry.stat.dev+':'+entry.stat.ino;
    if(entry.stat.dev!==anchor.info.dev||identities.has(identity))throw unavailable();
    identities.add(identity);
  }
  await verifyDirectory(anchor);
  return tree;
}
/** Bounded, read-only capture of an authenticated private fixture tree. The
 * caller must establish the containing scratch and lease before reading. */
export async function captureRestoreTree(scratch:PrivateDirectory,path:string,authenticated=false):Promise<RestoreTree>{
  if(!path.startsWith(scratch.canonical+'/')||await realpath(path)!==path||
    path.split('/').some(part=>part==='.'||part==='..'))throw unavailable();
  const current=await lstat(scratch.canonical,{bigint:true});
  if(!sameIdentity(scratch.info,current)||!sameIdentity(scratch.info,await scratch.handle.stat({bigint:true})))throw unavailable();
  // The fixture limit is unchanged. For the already authenticated canonical
  // extraction, bound traversal by the actual filesystem and safe integer;
  // subsequent staged copies have their own available-space reserve.
  const tree=await scanBoundedTree(scratch,path,authenticated);
  if(!sameIdentity(scratch.info,await lstat(scratch.canonical,{bigint:true})))throw unavailable();
  return tree;
}
export function assertRestoreTree(expected:RestoreTree,observed:RestoreTree,identity:boolean):void{
  if(expected.size!==observed.size)throw unavailable();
  for(const [path,before] of expected){
    const after=observed.get(path);
    if(!after||after.type!==before.type||after.size!==before.size||after.digest!==before.digest)throw unavailable();
    // Renaming the root changes its ctime, but not its identity, bytes or
    // descendant identities. Copied application-state files use bytes only.
    if(identity&&!(path===''?sameIdentity(before.stat,after.stat):sameFile(before.stat,after.stat)))throw unavailable();
  }
}

/** Read-only legacy tree observation excluding the contents of the single
 * positively identified fresh SDK child. Child shape is independently
 * validated by the pinned SDK cache verifier; no arbitrary skip path. */
export async function captureRestoreLegacyWithSdkCache(anchor:PrivateDirectory,cacheIdentity:RestoreRootIdentity):Promise<RestoreTree>{
  await verifyDirectory(anchor);const tree=await scanBoundedTree(anchor,anchor.canonical,true,cacheIdentity),child=tree.get('sdk-cache-v1'),root=tree.get('');
  if(!root||!sameIdentity(anchor.info,root.stat)||!child||child.type!=='directory'||!sameIdentity(child.stat,await lstat(join(fdPath(anchor.handle),'sdk-cache-v1'),{bigint:true})))throw unavailable();
  const identities=new Set<string>();for(const entry of tree.values()){const id=entry.stat.dev+':'+entry.stat.ino;if(entry.stat.dev!==anchor.info.dev||identities.has(id))throw unavailable();identities.add(id);}
  await verifyDirectory(anchor);return tree;
}
