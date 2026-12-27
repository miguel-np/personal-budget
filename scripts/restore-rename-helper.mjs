import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readFile, readlink, realpath, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { assertActualRuntimeLockHeld } from './actual-runtime-lock.mjs';
import { assertSyntheticKernelRoot } from './maintenance-owner-kernel-lease.mjs';

const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const sourcePath=join(projectRoot,'scripts','native','restore-rename-noreplace.c');
const sourceDigest='f36eb18ffd55be7b5117323b679d22f73f5247cb4006554d80fcdb6bb0341d97';
const binaryName='restore-rename-noreplace', sourceName=binaryName+'.c';
const subprocess=promisify(execFile);
const toolEnv=Object.freeze({PATH:'/usr/bin:/bin',LC_ALL:'C'});
const bindings=new WeakMap();
const unavailable=()=>Error('Native restore helper is unconfirmed. Preserve files; no directory move is authorized.');
const prerequisite=()=>Error('The approved Linux compiler prerequisite could not be verified. No restore was attempted.');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const supported=()=>process.platform==='linux'&&['x64','arm64'].includes(process.arch)&&Boolean(process.getuid?.())&&Boolean(process.getgid?.());
const sameIdentity=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode;
const sameFile=(a,b)=>sameIdentity(a,b)&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;

async function readonlyUsr(){
  const mounts=await readFile('/proc/self/mountinfo','utf8');
  return mounts.split('\n').some(line=>{const fields=line.split(' ');return fields[4]==='/usr'&&fields[5]?.split(',').includes('ro');});
}
function trustedUid(info,path,mapped){
  return info.uid===0n||(mapped&&(path==='/'||info.uid!==BigInt(process.getuid())));
}
async function trustedSystemParents(mapped){
  for(const path of ['/','/usr','/usr/bin']){
    const info=await lstat(path,{bigint:true});
    if(!info.isDirectory()||!trustedUid(info,path,mapped)||(info.mode&0o022n)!==0n||await realpath(path)!==path)throw prerequisite();
  }
}
function compilerName(name){
  const prefix=process.arch==='x64'?'x86_64-linux-gnu':'aarch64-linux-gnu';
  return name==='gcc'||/^gcc-[0-9]{1,3}$/u.test(name)||new RegExp('^'+prefix+'-gcc-[0-9]{1,3}$','u').test(name);
}
async function trustedCompilerPath(mapped){
  let path='/usr/bin/gcc';
  for(let depth=0;depth<5;depth++){
    const info=await lstat(path,{bigint:true});
    if(dirname(path)!=='/usr/bin'||!compilerName(basename(path))||!trustedUid(info,path,mapped))throw prerequisite();
    if(info.isSymbolicLink()){
      path=resolve('/usr/bin',await readlink(path));
      continue;
    }
    if(!info.isFile()||(info.mode&0o6022n)!==0n||(info.mode&0o111n)===0n||await realpath(path)!==path)throw prerequisite();
    return {path,info};
  }
  throw prerequisite();
}
async function assertCompilerPackage(compiler){
  const dpkg='/usr/bin/dpkg-query',info=await lstat(dpkg,{bigint:true});
  if(!info.isFile()||info.uid!==0n||(info.mode&0o6022n)!==0n||(info.mode&0o111n)===0n||await realpath(dpkg)!==dpkg)throw prerequisite();
  const opts={env:toolEnv,timeout:3_000,maxBuffer:4096,encoding:'utf8'};
  const owner=await subprocess(dpkg,['-S',compiler.path],{...opts,timeout:20_000});
  const suffix=': '+compiler.path+'\n';
  if(!owner.stdout.endsWith(suffix))throw prerequisite();
  const qualified=owner.stdout.slice(0,-suffix.length);
  const packageName=qualified.split(':')[0];
  const architecture=process.arch==='x64'?'amd64':'arm64';
  const target=process.arch==='x64'?'x86-64-linux-gnu':'aarch64-linux-gnu';
  if(!new RegExp('^gcc-[0-9]{1,3}(?:-'+target+')?$','u').test(packageName)||
    (qualified!==packageName&&qualified!==packageName+':'+architecture))throw prerequisite();
  const status=await subprocess(dpkg,['-W','-f=\${db:Status-Abbrev} \${Package}\\n',qualified],opts);
  if(status.stdout!=='ii  '+packageName+'\n'||!sameFile(info,await lstat(dpkg,{bigint:true})))throw prerequisite();
}
async function compiler(synthetic){
  try{
    if(!supported())throw prerequisite();
    const mapped=synthetic&&await readonlyUsr();
    await trustedSystemParents(mapped);
    const result=await trustedCompilerPath(mapped);
    if(!synthetic||result.info.uid===0n)await assertCompilerPackage(result);
    return result;
  }catch{throw prerequisite();}
}
export async function assertRestoreRenameCompilerPrerequisite(){
  await compiler(false);
}

async function privateDir(path){
  const info=await lstat(path,{bigint:true});
  if(!info.isDirectory()||info.uid!==BigInt(process.getuid())||info.gid!==BigInt(process.getgid())||
    (info.mode&0o7777n)!==0o700n||info.ino===0n||await realpath(path)!==path)throw unavailable();
  return info;
}
async function assertScope(root,lease,synthetic){
  if(!supported()||(!synthetic&&root!==projectRoot))throw unavailable();
  await assertActualRuntimeLockHeld(root,lease);
  if(synthetic)await assertSyntheticKernelRoot(root);
  return privateDir(join(root,'.local'));
}
async function readExact(handle,info,max){
  if(info.size<=0n||info.size>BigInt(max))throw unavailable();
  const bytes=Buffer.alloc(Number(info.size));
  for(let offset=0;offset<bytes.length;){
    const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
    if(bytesRead<=0)throw unavailable();
    offset+=bytesRead;
  }
  if(!sameFile(info,await handle.stat({bigint:true})))throw unavailable();
  return bytes;
}
async function readSource(){
  const before=await lstat(sourcePath,{bigint:true});
  if(!before.isFile()||before.uid!==BigInt(process.getuid())||(before.mode&0o6022n)!==0n||
    before.nlink!==1n||await realpath(sourcePath)!==sourcePath)throw unavailable();
  const handle=await open(sourcePath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const bytes=await readExact(handle,before,16_384);
    if(!sameFile(before,await lstat(sourcePath,{bigint:true}))||hash(bytes)!==sourceDigest)throw unavailable();
    return bytes;
  }finally{await handle.close();}
}
function privateFile(info,mode){
  return info.isFile()&&info.uid===BigInt(process.getuid())&&info.gid===BigInt(process.getgid())&&
    info.nlink===1n&&info.ino!==0n&&(info.mode&0o7777n)===mode;
}
function nativeElf(bytes){
  return bytes.length>=64&&bytes[0]===0x7f&&bytes.subarray(1,4).toString('ascii')==='ELF'&&
    bytes[4]===2&&bytes[5]===1&&bytes[6]===1&&[2,3].includes(bytes.readUInt16LE(16))&&
    bytes.readUInt16LE(18)===(process.arch==='x64'?62:183);
}
async function openArtifact(path,mode,max){
  const before=await lstat(path,{bigint:true});
  if(!privateFile(before,mode)||await realpath(path)!==path)throw unavailable();
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const bytes=await readExact(handle,before,max);
    if(!sameFile(before,await lstat(path,{bigint:true})))throw unavailable();
    return {path,handle,info:before,digest:hash(bytes),bytes};
  }catch(error){await handle.close();throw error;}
}
async function compile(tool,dir,input,target){
  await subprocess(tool.path,['-std=c17','-O2','-Wall','-Wextra','-Werror','-fstack-protector-strong',
    '-D_FORTIFY_SOURCE=2','-fPIE','-pie','-Wl,-z,relro,-z,now','-Wl,-z,noexecstack','-o',target,input],
    {cwd:dir,env:toolEnv,timeout:30_000,maxBuffer:8192});
  if(!sameFile(tool.info,await lstat(tool.path,{bigint:true})))throw unavailable();
  const output=await lstat(target,{bigint:true});
  if(!output.isFile()||output.uid!==BigInt(process.getuid())||output.gid!==BigInt(process.getgid())||
    output.nlink!==1n||(output.mode&0o6022n)!==0n||await realpath(target)!==target)throw unavailable();
  const handle=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(!sameFile(output,await handle.stat({bigint:true})))throw unavailable();
    await handle.chmod(0o500);
  }finally{await handle.close();}
}
const descriptorPath=anchor=>'/proc/self/fd/'+anchor.handle.fd;
async function prepare(root,lease,synthetic){
  const local=await assertScope(root,lease,synthetic);
  const tool=await compiler(synthetic),source=await readSource();
  const handles=[];
  let copied,binary;
  try{
    const localAnchor=await anchorDirectory(join(root,'.local'),handles);
    if(!sameIdentity(local,localAnchor.info))throw unavailable();
    const temporary=await mkdtemp(join(descriptorPath(localAnchor),'.restore-native-helper-'));
    const dir=join(root,'.local',basename(temporary));
    const directoryAnchor=await anchorDirectory(dir,handles);
    if(await realpath(temporary)!==dir)throw unavailable();
    const input=join(dir,sourceName),target=join(dir,binaryName);
    await writeFile(input,source,{flag:'wx',mode:0o400});
    copied=await openArtifact(input,0o400n,16_384);
    if(copied.digest!==sourceDigest)throw unavailable();
    await compile(tool,dir,input,target);
    binary=await openArtifact(target,0o500n,4_194_304);
    if(!nativeElf(binary.bytes))throw unavailable();
    const token=Object.freeze(Object.create(null));
    const binding={root,lease,synthetic,local,dir,localAnchor,directoryAnchor,copied,binary};
    await verifyBinding(binding);
    bindings.set(token,binding);
    return token;
  }catch{
    await Promise.allSettled([copied?.handle.close(),binary?.handle.close(),...handles.reverse().map(handle=>handle.close())]);
    // Preserve unconfirmed build files. Never recursively remove an
    // artifact whose exact identity and contents were not established.
    throw unavailable();
  }
}
async function verifyArtifact(artifact,mode,max,path=artifact.path){
  const current=await lstat(path,{bigint:true});
  if(!privateFile(current,mode)||!sameFile(artifact.info,current)||await realpath(path)!==artifact.path||
    hash(await readExact(artifact.handle,artifact.info,max))!==artifact.digest||
    !sameFile(artifact.info,await lstat(path,{bigint:true})))throw unavailable();
}
const relativeBuildDirectory=binding=>join(descriptorPath(binding.localAnchor),basename(binding.dir));
async function verifyBuildDirectory(binding,names){
  const local=await assertScope(binding.root,binding.lease,binding.synthetic);
  if(!sameIdentity(binding.local,local))throw unavailable();
  await verifyMoveAnchor(binding.localAnchor);
  await verifyMoveAnchor(binding.directoryAnchor);
  const path=relativeBuildDirectory(binding);
  if(!sameIdentity(binding.directoryAnchor.info,await lstat(path,{bigint:true}))||await realpath(path)!==binding.dir||
    (await readdir(descriptorPath(binding.directoryAnchor))).sort().join('|')!==[...names].sort().join('|'))throw unavailable();
}
async function verifyBinding(binding){
  await verifyBuildDirectory(binding,[binaryName,sourceName]);
  await readSource();
  await verifyArtifact(binding.copied,0o400n,16_384);
  await verifyArtifact(binding.binary,0o500n,4_194_304);
  await assertActualRuntimeLockHeld(binding.root,binding.lease);
}
function getBinding(root,lease,token,synthetic){
  const binding=bindings.get(token);
  if(!binding||binding.root!==root||binding.lease!==lease||binding.synthetic!==synthetic||binding.executing)throw unavailable();
  return binding;
}
async function verify(root,lease,token,synthetic){
  await verifyBinding(getBinding(root,lease,token,synthetic));
}
async function removeArtifact(binding,artifact,mode,max,names){
  await verifyBuildDirectory(binding,names);
  const path=join(descriptorPath(binding.directoryAnchor),basename(artifact.path));
  await verifyArtifact(artifact,mode,max,path);
  await unlink(path);
}
function closeBuildHandles(binding){
  return Promise.allSettled([binding.copied.handle.close(),binding.binary.handle.close(),
    binding.directoryAnchor.handle.close(),binding.localAnchor.handle.close()]);
}
async function release(root,lease,token,synthetic){
  const binding=getBinding(root,lease,token,synthetic);
  binding.executing=true;
  try{
    await verifyBinding(binding);
    await removeArtifact(binding,binding.copied,0o400n,16_384,[sourceName,binaryName]);
    await removeArtifact(binding,binding.binary,0o500n,4_194_304,[binaryName]);
    await verifyBuildDirectory(binding,[]);
    await rmdir(relativeBuildDirectory(binding));
  }finally{
    bindings.delete(token);
    const closed=await closeBuildHandles(binding);
    if(closed.some(result=>result.status==='rejected'))throw unavailable();
  }
}
export const prepareApprovedRestoreRenameHelper=(root,lease)=>prepare(root,lease,false);
export const verifyApprovedRestoreRenameHelper=(root,lease,token)=>verify(root,lease,token,false);
export const releaseApprovedRestoreRenameHelper=(root,lease,token)=>release(root,lease,token,false);
export const prepareSyntheticRestoreRenameHelper=(root,lease)=>prepare(root,lease,true);
export const verifySyntheticRestoreRenameHelper=(root,lease,token)=>verify(root,lease,token,true);
export const releaseSyntheticRestoreRenameHelper=(root,lease,token)=>release(root,lease,token,true);


const moveNames=Object.freeze({actual:['actual-server-data','staged-actual'],appState:['app-state','staged-app'],legacy:['actual-api','staged-legacy']});
const operationUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const decimalId=/^(?:0|[1-9][0-9]{0,19})$/u;
function exactData(value,names){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||Reflect.ownKeys(value).length!==names.length)throw unavailable();
  const fields=Object.getOwnPropertyDescriptors(value);
  if(names.some(name=>!Object.hasOwn(fields[name]??{},'value')))throw unavailable();
  return Object.fromEntries(names.map(name=>[name,fields[name].value]));
}
function moveRequest(raw){
  const value=exactData(raw,['operationId','kind','transition','source']);
  const source=exactData(value.source,['dev','ino']);
  if(typeof value.operationId!=='string'||!operationUuid.test(value.operationId)||
    typeof value.kind!=='string'||!Object.hasOwn(moveNames,value.kind)||
    !['preserve','install'].includes(value.transition)||typeof source.dev!=='string'||!decimalId.test(source.dev)||
    typeof source.ino!=='string'||source.ino==='0'||!decimalId.test(source.ino))throw unavailable();
  return {...value,source};
}
async function anchorDirectory(path,handles){
  const info=await privateDir(path);
  const handle=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  handles.push(handle);
  const anchor={path,info,handle};
  await verifyMoveAnchor(anchor);
  return anchor;
}
async function verifyMoveAnchor(anchor){
  if(!sameIdentity(anchor.info,await privateDir(anchor.path))||
    !sameIdentity(anchor.info,await anchor.handle.stat({bigint:true}))||
    await realpath('/proc/self/fd/'+anchor.handle.fd)!==anchor.path)throw unavailable();
}
async function optionalMetadata(path){
  try{return await lstat(path,{bigint:true});}
  catch(error){if(error?.code==='ENOENT')return null;throw error;}
}
function sameOptional(a,b){return a===null||b===null?a===b:sameFile(a,b);}
function moveArgs(request,scope,source){
  return [request.transition,request.operationId,moveNames[request.kind][0],
    ...[...scope,source].flatMap(value=>[String(value.info.dev),String(value.info.ino)])];
}
async function executeDescriptor(binding,args,scope){
  try{
    return await new Promise(resolve=>{
      const child=spawn('/proc/self/fd/6',args,{env:toolEnv,shell:false,stdio:['ignore','ignore','ignore',
        ...scope.map(anchor=>anchor.handle.fd),binding.binary.handle.fd]});
      let interrupted=false;
      const timer=setTimeout(()=>{interrupted=true;try{child.kill('SIGKILL');}catch{/* Keep waiting for exact child closure. */}},5_000);
      child.once('error',()=>{interrupted=true;});
      // Do not release inherited directories or the lease before exact child
      // closure, including a timed-out child. An unconfirmed result is never retried.
      child.once('close',(code,signal)=>{
        clearTimeout(timer);
        resolve(!interrupted&&signal===null&&[0,10,11,12,13].includes(code)?code:13);
      });
    });
  }catch{return 13;}
}
async function moveScope(binding,request,handles){
  const hard=join(binding.root,'.local','hardened');
  const scope=[
    await anchorDirectory(hard,handles),
    await anchorDirectory(join(hard,'.full-restore-review-'+request.operationId),handles),
    await anchorDirectory(join(hard,'.full-restore-preserved-'+request.operationId),handles)
  ];
  if(scope.some(anchor=>anchor.info.dev!==scope[0].info.dev)||new Set(scope.map(anchor=>anchor.info.ino)).size!==3)throw unavailable();
  const [live,staged]=moveNames[request.kind],preserving=request.transition==='preserve';
  const from=join(scope[preserving?0:1].path,preserving?live:staged);
  const to=join(scope[preserving?2:0].path,live);
  const info=await privateDir(from);
  if(String(info.dev)!==request.source.dev||String(info.ino)!==request.source.ino||
    info.dev!==scope[0].info.dev||scope.some(anchor=>anchor.info.ino===info.ino))throw unavailable();
  return {scope,from,to,source:{info},destination:await optionalMetadata(to)};
}
async function verifyMoveResult(move,code){
  for(const anchor of move.scope)await verifyMoveAnchor(anchor);
  const [source,destination]=await Promise.all([optionalMetadata(move.from),optionalMetadata(move.to)]);
  if(code===0)return source===null&&destination!==null&&sameIdentity(move.source.info,destination)?0:13;
  if(code===13||source===null||!sameIdentity(move.source.info,source)||!sameOptional(move.destination,destination))return 13;
  if(code===10&&destination===null)return 13;
  return code;
}
async function executeHeldMove(binding,request){
  const handles=[];
  let attempted=false,outcome,preconditionFailure;
  try{
    await verifyBinding(binding);
    const move=await moveScope(binding,request,handles);
    for(const anchor of move.scope)await verifyMoveAnchor(anchor);
    await verifyBinding(binding);
    attempted=true;
    const result=await executeDescriptor(binding,moveArgs(request,move.scope,move.source),move.scope);
    await verifyBinding(binding);
    outcome=await verifyMoveResult(move,result);
  }catch(error){
    if(attempted)outcome=13;
    else preconditionFailure=error;
  }
  const closed=await Promise.allSettled(handles.reverse().map(handle=>handle.close()));
  if(closed.some(result=>result.status==='rejected')){
    if(attempted)return 13;
    throw unavailable();
  }
  if(preconditionFailure)throw preconditionFailure;
  return outcome;
}
/** Synthetic-only native held descriptor witness. There is deliberately no
 * approved execution entry until the genuine journal issues per-root authority.
 * The caller supplies no filesystem path, executable path or parent descriptor. */
export async function executeSyntheticRestoreRenameHelper(root,lease,token,raw){
  const request=moveRequest(raw),binding=getBinding(root,lease,token,true);
  binding.executing=true;
  let result;
  try{
    result=await executeHeldMove(binding,request);
    return result;
  }finally{
    binding.executing=false;
    if(result===13){
      // Unknown completion: close the owned executable proof, preserve all
      // artifacts and data; even another synthetic use must build a new proof.
      bindings.delete(token);
      await closeBuildHandles(binding);
    }
  }
}
