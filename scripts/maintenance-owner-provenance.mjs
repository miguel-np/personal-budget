import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readSync,readdirSync,realpathSync} from 'node:fs';
import {join} from 'node:path';

// Read-only package provenance observation. It is not owner or kernel-lock
// authority. Production uses only '/', uid 0 and the two fixed programs; a
// disposable package database can exercise these checks without owning a guard.
const unavailable=()=>Error('Exact owner package prerequisite changed. Preserve existing files.');
const maxLists=20_000,maxEntries=100_000,maxProgramBytes=8n*1024n*1024n;
function identity(a,b){return a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode;}
function unchanged(a,b,full){
  if(!a||!b)return a===b;
  return identity(a,b)&&(!full||(a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs));
}
function trusted(info,uid,directory){
  // Linux ino_t is unsigned. Node can report high-bit overlayfs inodes as
  // signed BigInts. Compare the original bits unchanged in identity().
  return info.uid===uid&&BigInt.asUintN(64, info.ino)>0n&&(info.mode&0o022n)===0n&&(directory?info.isDirectory():info.isFile()&&info.nlink>0n);
}
function observe(path,uid,{directory=false,optional=false,full=true,program=false}={}){
  let info;
  try{info=lstatSync(path,{bigint:true});}catch(error){if(optional&&error?.code==='ENOENT')return {path,info:null,full};throw error;}
  if(!trusted(info,uid,directory)||(directory||program)&&realpathSync.native(path)!==path||
    program&&((info.mode&0o111n)===0n||info.size<1n||info.size>maxProgramBytes))throw unavailable();
  return {path,info,full};
}
function sameRecords(a,b){return a.length===b.length&&a.every((entry,index)=>entry.path===b[index].path&&entry.full===b[index].full&&unchanged(entry.info,b[index].info,entry.full));}
function layout(root){
  const db=join(root,'var','lib','dpkg'),info=join(db,'info'),updates=join(db,'updates');
  return {ancestors:[root,join(root,'usr'),join(root,'usr','bin'),join(root,'var'),join(root,'var','lib')],db,info,updates,
    programs:[join(root,'usr','bin','flock'),join(root,'usr','bin','dpkg-query')]};
}
function packageLists(info, uid, baseline) {
  const names = readdirSync(info);
  if (names.length > maxEntries) throw unavailable();
  const lists = names.filter(name => name.endsWith('.list')).sort();
  if (lists.length > maxLists) throw unavailable();
  if (!baseline) {
    return lists.map(name => ({ name, ...observe(join(info, name), uid) }));
  }

  // Reuse only the immutable path strings. Re-enumerate the directory and
  // check every file against the original full identity on every proof.
  if (lists.length !== baseline.length) throw unavailable();
  for (const [index, expected] of baseline.entries()) {
    if (lists[index] !== expected.name) throw unavailable();
    const current = lstatSync(expected.path, { bigint: true });
    if (!trusted(current, uid, false) || !unchanged(expected.info, current, true)) throw unavailable();
  }
  return baseline;
}
function triggerRecords(db,uid){
  const directory=observe(join(db,'triggers'),uid,{directory:true,optional:true});
  if(!directory.info)return [directory];
  const names=readdirSync(directory.path).sort();if(names.length>maxEntries)throw unavailable();
  const files=names.map(name=>observe(join(directory.path,name),uid));
  if(!sameRecords([directory],[observe(directory.path,uid,{directory:true})]))throw unavailable();
  return [directory,...files];
}
function capture(paths,uid,baselineLists){
  const ancestors=paths.ancestors.map(path=>observe(path,uid,{directory:true,full:false}));
  const dbDirectories=[paths.db,paths.info,paths.updates].map(path=>observe(path,uid,{directory:true}));
  const programs=paths.programs.map(path=>observe(path,uid,{program:true}));
  if(readdirSync(paths.updates).length!==0)throw unavailable();
  const formatUpdate=observe(join(paths.info,'format.new'),uid,{optional:true});if(formatUpdate.info)throw unavailable();
  // dpkg-query's info database format and modstatdb trigger state are also
  // inputs, including their absence. An interrupted format update is unsafe.
  const database=[observe(join(paths.db,'status'),uid),observe(join(paths.db,'diversions'),uid,{optional:true}),observe(join(paths.db,'arch'),uid,{optional:true}),
    observe(join(paths.info,'format'),uid,{optional:true}),formatUpdate,...triggerRecords(paths.db,uid)];
  const lists=packageLists(paths.info,uid,baselineLists);
  // Detect a concurrent directory/index transition during the observation.
  if(!sameRecords(dbDirectories,dbDirectories.map(({path})=>observe(path,uid,{directory:true})))||readdirSync(paths.updates).length!==0)throw unavailable();
  if(!sameRecords(ancestors,ancestors.map(({path})=>observe(path,uid,{directory:true,full:false}))))throw unavailable();
  return {ancestors,programs,lists,records:[...ancestors,...dbDirectories,...database,...programs]};
}
function hashExactProgram(program,fd){
  const before=fstatSync(fd,{bigint:true});
  if(!unchanged(program.info,before,true)||!unchanged(program.info,lstatSync(program.path,{bigint:true}),true))throw unavailable();
  const bytes=Buffer.alloc(Number(before.size));let offset=0;
  while(offset<bytes.length){const count=readSync(fd,bytes,offset,bytes.length-offset,offset);if(count<=0)throw unavailable();offset+=count;}
  if(!unchanged(before,fstatSync(fd,{bigint:true}),true)||!unchanged(before,lstatSync(program.path,{bigint:true}),true))throw unavailable();
  return createHash('sha256').update(bytes).digest('hex');
}
function closeAll(fds){
  let failure=false;
  for(const fd of fds.splice(0)){try{closeSync(fd);}catch{failure=true;}}
  if(failure)throw unavailable();
}
/** An immutable baseline is private to the returned observation. Any observed
 * drift, IO failure or close poisons it permanently; no refresh or fallback.
 * Full stat includes inode and kernel ctime, not merely spoofable mtime.
 * Root-owned package data/OS loader is trusted; this is not a rooted-host or
 * concurrent package-manager CAS guarantee. No external query is authorized. */
export function openOwnerPackageProvenance(root,ownerUid){
  if(process.platform!=='linux'||typeof root!=='string'||!Number.isSafeInteger(ownerUid)||ownerUid<0||realpathSync.native(root)!==root)throw unavailable();
  const uid=BigInt(ownerUid),paths=layout(root),fds=[];
  let poisoned=false,hashes,baseline;
  try{
    baseline=capture(paths,uid);
    for(const program of baseline.programs)fds.push(openSync(program.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK));
    hashes=baseline.programs.map((program,index)=>hashExactProgram(program,fds[index]));
    if(!sameRecords(baseline.records,capture(paths,uid,baseline.lists).records))throw unavailable();
  }catch{closeAll(fds);throw unavailable();}
  function assertUsable(){if(poisoned)throw unavailable();}
  function verifyPrograms(){
    assertUsable();
    try{
      const expected=baseline.ancestors.slice(0,3),read=()=>expected.map(({path})=>observe(path,uid,{directory:true,full:false}));
      if(!sameRecords(expected,read())||!baseline.programs.every((program,index)=>hashExactProgram(program,fds[index])===hashes[index])||!sameRecords(expected,read()))throw unavailable();
    }catch{poisoned=true;throw unavailable();}
  }
  function verify(){
    assertUsable();
    try{
      if(!sameRecords(baseline.records,capture(paths,uid,baseline.lists).records))throw unavailable();
      verifyPrograms();
    }catch{poisoned=true;throw unavailable();}
  }
  return Object.freeze({verify,verifyPrograms,assertUsable,poison(){poisoned=true;},close(){poisoned=true;closeAll(fds);}});
}
