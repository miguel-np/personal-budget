import {execFileSync} from 'node:child_process';
import {accessSync,constants,lstatSync,readdirSync,realpathSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {digestValue,scannerReference} from './native-ci-environment.mjs';
import {readObservation,trustedSystemFile,sameRecords,sameStat} from './native-ci-file-observation.mjs';

const error=()=>Error('Docker observation unavailable.');
const token=x=>typeof x==='string'&&/^[A-Za-z0-9._+-]{1,128}$/u.test(x);
const maxProgram=256*1024*1024;
const pluginDirs=['/usr/local/lib/docker/cli-plugins','/usr/local/libexec/docker/cli-plugins','/usr/lib/docker/cli-plugins','/usr/libexec/docker/cli-plugins'];
function absent(path){
  try{lstatSync(path);return false;}catch(e){if(e?.code==='ENOENT')return true;throw error();}
}
export function effectiveExecutable(pathValue,name){
  if(typeof pathValue!=='string'||pathValue.length>8192)throw error();
  for(const entry of pathValue.split(':')){
    if(!isAbsolute(entry))throw error();
    const path=join(entry,name);
    try{accessSync(path,constants.X_OK);}catch(e){if(e?.code==='ENOENT'||e?.code==='ENOTDIR'||e?.code==='EACCES')continue;throw error();}
    if(!lstatSync(path).isDirectory())return realpathSync.native(path);
  }
  throw error();
}
function guardDockerConfig(env){
  if(Object.keys(env).some(key=>/^(?:DOCKER_|COMPOSE_|LD_)/u.test(key))||
     !isAbsolute(env.HOME)||realpathSync.native(env.HOME)!==env.HOME)throw error();
  readObservation(env.HOME,process.getuid(),{directory:true,full:false});
  const home=join(env.HOME,'.docker');
  if(!absent(home))readObservation(home,process.getuid(),{directory:true});
  // Do not read a potential credential/config file or execute any user plugin.
  if(!absent(join(home,'config.json'))||!absent(join(home,'cli-plugins')))throw error();
}
function pluginInventory(){
  const dirs=pluginDirs.map(path=>readObservation(path,0,{directory:true,optional:true}));
  const plugins=[];
  for(const dir of dirs){
    if(!dir.info)continue;
    const entries=readdirSync(dir.path).sort();
    if(entries.length>128)throw error();
    for(const entry of entries.filter(name=>name.startsWith('docker-'))){
      if(!/^docker-[a-z0-9][a-z0-9-]{0,62}$/u.test(entry))throw error();
      const path=join(dir.path,entry),name=entry.slice(7);
      if(!['compose','buildx'].includes(name)||plugins.some(plugin=>plugin.name===name))throw error();
      const info=readObservation(path,0).info,digest=trustedSystemFile(path,maxProgram,true);
      if(!sameStat(info,readObservation(path,0).info))throw error();
      plugins.push({name,path,digest,info});
    }
  }
  if(!plugins.some(plugin=>plugin.name==='compose')||!sameRecords(dirs,pluginDirs.map(path=>readObservation(path,0,{directory:true,optional:true}))))throw error();
  return {dirs,plugins};
}
export function projectComposePlugin(rows,verified){
  if(!Array.isArray(rows)||rows.length>128)throw error();
  const matches=rows.filter(row=>row?.Name==='compose'),allowed=verified.filter(row=>row.name==='compose');
  if(matches.length!==1||allowed.length!==1||matches[0].Path!==allowed[0].path||!token(matches[0].Version))throw error();
  return {digest:allowed[0].digest,version:matches[0].Version};
}
export function projectScannerImage(data,arch){
  if(data.architecture!==arch||data.os!=='linux'||!/^sha256:[a-f0-9]{64}$/u.test(data.id)||
     !Array.isArray(data.digests)||data.digests.length>32||
     !data.digests.includes('aquasec/trivy@'+scannerReference.split('@')[1]))throw error();
  return {reference:scannerReference,imageId:data.id,architecture:arch};
}
function projectVersion(row,arch){
  const keys=['Version','ApiVersion','GitCommit','Os','Arch'];
  if(!row||!keys.every(key=>token(row[key]))||row.Os!=='linux'||row.Arch!==arch)throw error();
  return keys.map(key=>row[key]);
}
function versionComponents(rows){
  if(!Array.isArray(rows)||rows.length>16)throw error();
  const selected=['Engine','containerd','runc','docker-init'].map(name=>{
    const matches=rows.filter(row=>row?.Name===name);
    if(matches.length!==1||!token(matches[0].Version)||!token(matches[0].Details?.GitCommit))throw error();
    return [name,matches[0].Version,matches[0].Details.GitCommit];
  });
  return selected;
}
// Fixed metadata subprocess environment; the actual ambient Docker resolution
// is checked separately below. This observation is not the runtime's PATH.
export function dockerCommandEnvironment(env){return {HOME:env.HOME,PATH:'/usr/bin:/bin',LC_ALL:'C'};}
function command(env,args){
  return execFileSync('/usr/bin/docker',args,{env:dockerCommandEnvironment(env),encoding:'utf8',timeout:15_000,maxBuffer:128*1024,stdio:['ignore','pipe','pipe']}).trim();
}
function scannerImage(env,arch){
  const rows=command(env,['--context','default','image','inspect','--format','{{json .Id}}\n{{json .Architecture}}\n{{json .Os}}\n{{json .RepoDigests}}',scannerReference]).split('\n').map(line=>JSON.parse(line));
  if(rows.length!==4)throw error();
  return projectScannerImage({id:rows[0],architecture:rows[1],os:rows[2],digests:rows[3]},arch);
}
/** Only the existing local hosted Docker endpoint, and only after checking
 * all configured plugin search locations. No pull, package install or mutation. */
export function observeDocker(env,arch,phase){
  guardDockerConfig(env);
  if(effectiveExecutable(env.PATH,'docker')!=='/usr/bin/docker')throw error();
  const programs=['/usr/bin/docker','/usr/bin/dockerd'].map(path=>({path,info:readObservation(path,0).info,digest:trustedSystemFile(path,maxProgram,true)}));
  const before=pluginInventory(),plugins=before.plugins;
  if(command(env,['context','show'])!=='default'||command(env,['--context','default','context','inspect','default','--format','{{.Endpoints.docker.Host}}'])!=='unix:///var/run/docker.sock')throw error();
  const version=JSON.parse(command(env,['--context','default','version','--format','{{json .}}']));
  const compose=projectComposePlugin(JSON.parse(command(env,['--context','default','info','--format','{{json .ClientInfo.Plugins}}'])),plugins);
  const composeVersion=command(env,['--context','default','compose','version','--short']);
  if(!token(composeVersion)||composeVersion.replace(/^v/u,'')!==compose.version.replace(/^v/u,''))throw error();
  const driver=JSON.parse(command(env,['--context','default','info','--format','{{json .Driver}}']));
  if(!token(driver))throw error();
  const scanner=phase==='after'?scannerImage(env,arch):null;
  guardDockerConfig(env);
  const after=pluginInventory();
  const projected=plugins.map(({name,path,digest})=>({name,path,digest}));
  if(!sameRecords(before.dirs,after.dirs)||plugins.length!==after.plugins.length||plugins.some((plugin,index)=>{
    const other=after.plugins[index];return plugin.name!==other.name||plugin.path!==other.path||plugin.digest!==other.digest||!sameStat(plugin.info,other.info);
  })||programs.some(({path,info,digest})=>digest!==trustedSystemFile(path,maxProgram,true)||!sameStat(info,readObservation(path,0).info)))throw error();
  const docker=digestValue({client:programs[0].digest,daemon:programs[1].digest,plugins:projected,compose,driver,clientVersion:projectVersion(version.Client,arch),server:projectVersion(version.Server,arch),components:versionComponents(version.Server.Components)});
  return {docker,scanner};
}
