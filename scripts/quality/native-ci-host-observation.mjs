import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,readSync,readlinkSync,realpathSync,statfsSync,writeFileSync} from 'node:fs';
import {release,version} from 'node:os';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {bindEnvironmentSnapshot,digestValue,environmentBinding} from './native-ci-environment.mjs';
import {effectiveExecutable,observeDocker} from './native-ci-docker-observation.mjs';
import {hashObservedFile,readObservation,sameStat,trustedSystemFile} from './native-ci-file-observation.mjs';
import {observePackageFingerprint} from './native-ci-package-fingerprint.mjs';

const error=()=>Error('Host observation unavailable.');
const token=x=>typeof x==='string'&&/^[A-Za-z0-9._+-]{1,128}$/u.test(x);
const toolEnv={PATH:'/usr/bin:/bin',LC_ALL:'C'},maxProgram=256*1024*1024;
function fixedCommand(path,args){
  return execFileSync(path,args,{env:toolEnv,encoding:'utf8',timeout:10_000,maxBuffer:8192,stdio:['ignore','pipe','pipe']}).trim();
}
function boundedText(path,max){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try{
    const chunks=[];let total=0;
    for(;;){
      const buffer=Buffer.alloc(64*1024),count=readSync(fd,buffer);
      if(!count)break;
      total+=count;if(total>max)throw error();chunks.push(buffer.subarray(0,count));
    }
    return Buffer.concat(chunks).toString('utf8');
  }finally{closeSync(fd);}
}
export function projectExt4Mount(fdInfo,mounts,magic){
  if(magic!==0xef53n)throw error();
  const ids=[...fdInfo.matchAll(/^mnt_id:[ \t]+([1-9][0-9]*)$/gmu)];
  if(ids.length!==1)throw error();
  const records=mounts.split('\n').filter(line=>line.startsWith(ids[0][1]+' '));
  if(records.length!==1)throw error();
  const [before,after,...extra]=records[0].split(' - ');
  if(extra.length||!after)throw error();
  const mounted=before.split(' ')[5]?.split(','),filesystem=after.split(' ');
  if(filesystem[0]!=='ext4'||!mounted?.includes('rw')||!filesystem[2]?.split(',').includes('rw'))throw error();
  return 'ext4-rw';
}
function observeMount(path){
  if(!isAbsolute(path)||realpathSync.native(path)!==path)throw error();
  const before=lstatSync(path,{bigint:true});
  if(!before.isDirectory()||before.uid!==BigInt(process.getuid())||(before.mode&0o022n)!==0n)throw error();
  const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try{
    if(!sameStat(before,fstatSync(fd,{bigint:true}),false))throw error();
    const descriptor='/proc/self/fd/'+fd;
    const fdInfo=boundedText('/proc/self/fdinfo/'+fd,8192),mounts=boundedText('/proc/self/mountinfo',1024*1024);
    const type=projectExt4Mount(fdInfo,mounts,statfsSync(descriptor,{bigint:true}).type);
    if(!sameStat(before,fstatSync(fd,{bigint:true}),false)||!sameStat(before,lstatSync(path,{bigint:true}),false)||
       fdInfo!==boundedText('/proc/self/fdinfo/'+fd,8192)||mounts!==boundedText('/proc/self/mountinfo',1024*1024))throw error();
    return type;
  }finally{closeSync(fd);}
}
function systemAlias(path,allowed){
  for(let i=0;i<8;i++){
    if(!allowed(path))throw error();
    const info=lstatSync(path,{bigint:true});
    if(info.uid!==0n)throw error();
    if(info.isSymbolicLink()){
      if(realpathSync.native(dirname(path))!==dirname(path))throw error();
      readObservation(dirname(path),0,{directory:true,full:false});
      path=resolve(dirname(path),readlinkSync(path));continue;
    }
    if(!info.isFile()||realpathSync.native(path)!==path)throw error();
    return path;
  }
  throw error();
}
export function projectCompilerPath(kind,path,target){
  if(path!==resolve(path)||!['x86_64-linux-gnu','aarch64-linux-gnu'].includes(target))throw error();
  const gccRoot='/usr/lib/gcc/'+target+'/',libraryRoot='/usr/lib/'+target+'/';
  const name=basename(path);
  const internal=(kind==='cc1'||kind==='collect2'||kind==='libgcc.a'||kind==='crtbeginS.o'||kind==='crtendS.o')&&
    path.startsWith(gccRoot)&&/^[0-9]{1,3}$/u.test(dirname(path).slice(gccRoot.length))&&name===kind;
  const command=(kind==='as'||kind==='ld')&&(dirname(path)==='/usr/bin'||dirname(path)==='/usr/'+target+'/bin')&&
    [kind,target+'-'+kind,target+'-'+kind+'.bfd',kind+'.bfd'].includes(name);
  const library=['libc.so','libc.so.6','Scrt1.o','crti.o','crtn.o'].includes(kind)&&dirname(path)+'/'===libraryRoot&&name===kind;
  if(!internal&&!command&&!library)throw error();
  return path;
}
function compilerOutput(gcc,kind,target,program){
  const raw=fixedCommand(gcc,[program?'-print-prog-name='+kind:'-print-file-name='+kind]);
  const normalized=isAbsolute(raw)?resolve(raw):program&&raw===kind&&['as','ld'].includes(kind)?'/usr/bin/'+kind:'';
  const allowed=path=>{try{return projectCompilerPath(kind,path,target)===path;}catch{return false;}};
  return systemAlias(normalized,allowed);
}
function gccDigest(target){
  const names=new Set(['gcc']);
  const allowed=path=>dirname(path)==='/usr/bin'&&(names.has(basename(path))||new RegExp('^(?:'+target+'-)?gcc-[0-9]{1,3}$','u').test(basename(path)));
  const gcc=systemAlias('/usr/bin/gcc',allowed),digest=trustedSystemFile(gcc,maxProgram,true);
  const reportedTarget=fixedCommand(gcc,['-dumpmachine']),reportedVersion=fixedCommand(gcc,['-dumpfullversion','-dumpversion']);
  if(reportedTarget!==target||!/^\d+\.\d+(?:\.\d+)?$/u.test(reportedVersion))throw error();
  const programs=['cc1','collect2','as','ld'].map(kind=>{
    const path=compilerOutput(gcc,kind,target,true);return [kind,trustedSystemFile(path,maxProgram,true)];
  });
  const libraries=['libc.so','libc.so.6','libgcc.a','Scrt1.o','crti.o','crtbeginS.o','crtendS.o','crtn.o'].map(kind=>{
    const path=compilerOutput(gcc,kind,target,false);return [kind,trustedSystemFile(path,maxProgram)];
  });
  if(gcc!==systemAlias('/usr/bin/gcc',allowed)||digest!==trustedSystemFile(gcc,maxProgram,true))throw error();
  return digestValue({target,reportedVersion,digest,programs,libraries});
}
function hostedToolFile(path,max){
  const info=lstatSync(path,{bigint:true}),uid=Number(info.uid);
  if(![0,process.getuid()].includes(uid))throw error();
  const parents=[];let current=dirname(path);
  for(;;){
    const owner=Number(lstatSync(current,{bigint:true}).uid);
    if(![0,process.getuid()].includes(owner))throw error();
    parents.push(readObservation(current,owner,{directory:true,full:false}));
    if(current===dirname(current))break;current=dirname(current);
  }
  const before=readObservation(path,uid),digest=hashObservedFile(before,max);
  if(parents.some(record=>!sameStat(record.info,lstatSync(record.path,{bigint:true}),false)))throw error();
  return digest;
}
function nodeToolchain(env){
  const base='/opt/hostedtoolcache/node/26.15.1/'+process.arch,node=join(base,'bin/node'),npm=join(base,'lib/node_modules/npm/bin/npm-cli.js'),manifest=join(base,'lib/node_modules/npm/package.json');
  if(env.RUNNER_TOOL_CACHE!=='/opt/hostedtoolcache'||process.version!=='v26.15.1'||process.execPath!==node||
     effectiveExecutable(env.PATH,'node')!==node||effectiveExecutable(env.PATH,'npm')!==npm)throw error();
  const nodeHash=hostedToolFile(node,maxProgram),npmHash=hostedToolFile(npm,1024*1024),manifestHash=hostedToolFile(manifest,1024*1024);
  const bytes=readFileSync(manifest);
  if(createHash('sha256').update(bytes).digest('hex')!==manifestHash||JSON.parse(bytes.toString('utf8')).version!=='12.2.3')throw error();
  return {node:digestValue({version:process.version,binary:nodeHash}),npm:digestValue({version:'12.2.3',cli:npmHash,manifest:manifestHash})};
}
function ownerPackages(){
  const flock=trustedSystemFile('/usr/bin/flock',maxProgram,true),dpkg=trustedSystemFile('/usr/bin/dpkg-query',maxProgram,true);
  const flockVersion=fixedCommand('/usr/bin/flock',['--version']),dpkgVersion=fixedCommand('/usr/bin/dpkg-query',['--version']);
  if(!/^flock from util-linux \d+\.\d+(?:\.\d+)?$/u.test(flockVersion)||!dpkgVersion.startsWith('Debian dpkg-query package management program version '))throw error();
  const database=observePackageFingerprint('/',0);
  if(flock!==trustedSystemFile('/usr/bin/flock',maxProgram,true)||dpkg!==trustedSystemFile('/usr/bin/dpkg-query',maxProgram,true))throw error();
  return digestValue({flock,dpkg,flockVersion,dpkgVersion,database});
}
function hostIdentity(env){
  if(process.platform!=='linux'||!['x64','arm64'].includes(process.arch)||!process.getuid?.()||!process.getgid?.()||
     env.CI!=='true'||env.GITHUB_ACTIONS!=='true'||env.RUNNER_ENVIRONMENT!=='github-hosted'||env.GITHUB_REPOSITORY!=='miguel-np/personal-budget'||
     env.GITHUB_WORKSPACE!==process.cwd()||env.RUNNER_OS!=='Linux'||env.RUNNER_ARCH!==(process.arch==='x64'?'X64':'ARM64')||
     !token(env.ImageOS)||!token(env.ImageVersion)||!token(release()))throw error();
  return {runner:digestValue({environment:'github-hosted',arch:process.arch,imageOS:env.ImageOS,imageVersion:env.ImageVersion,kernel:release(),kernelVersion:version()}),
    os:trustedSystemFile('/usr/lib/os-release',128*1024)};
}
export function collectHostSnapshot(env,phase){
  const binding=environmentBinding(env,process.arch);
  let reason='host';
  try{
    const host=hostIdentity(env);
    reason='filesystem';const filesystem=digestValue([observeMount(env.GITHUB_WORKSPACE),observeMount(env.RUNNER_TEMP)]);
    reason='toolchain';const toolchain=nodeToolchain(env),compiler=gccDigest(process.arch==='x64'?'x86_64-linux-gnu':'aarch64-linux-gnu');
    reason='package';const packages=ownerPackages();
    reason='docker';const {docker,scanner}=observeDocker(env,process.arch==='x64'?'amd64':'arm64',phase);
    return bindEnvironmentSnapshot(binding,phase,{...host,filesystem,...toolchain,compiler,ownerPackages:packages,docker},scanner);
  }catch{return bindEnvironmentSnapshot(binding,phase,null,null,reason);}
}
function writeCapture(phase,output){
  const env=process.env,dir=dirname(output);
  if(!['before','after'].includes(phase)||basename(output)!==phase+'.json'||
     dirname(dir)!==env.RUNNER_TEMP||!/^pb-native-observe\.[A-Za-z0-9]{6}$/u.test(basename(dir)))throw error();
  const info=readObservation(dir,process.getuid(),{directory:true}).info;
  if((info.mode&0o777n)!==0o700n)throw error();
  writeFileSync(output,JSON.stringify(collectHostSnapshot(env,phase))+'\n',{flag:'wx',mode:0o600});
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{const [,,phase,output,...extra]=process.argv;if(extra.length||!output)throw error();writeCapture(phase,output);}
  catch{process.stderr.write('Native environment observation unavailable. No reuse evidence.\n');process.exitCode=1;}
}
