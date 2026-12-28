import {createHash} from 'node:crypto';
import {readdirSync,realpathSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {hashObservedFile,readObservation,sameRecords} from './native-ci-file-observation.mjs';

const error=()=>Error('Package fingerprint unavailable.');
const maxNames=100_000,maxLists=20_000,maxFile=32*1024*1024,maxBytes=256*1024*1024;
function names(path,max=maxNames){
  const entries=readdirSync(path).sort();
  if(entries.length>max)throw error();
  return entries;
}
function capture(root,uid){
  const db=join(root,'var/lib/dpkg'),info=join(db,'info'),updates=join(db,'updates'),triggers=join(db,'triggers');
  const observe=(path,options)=>readObservation(path,uid,options);
  const ancestors=['','usr','usr/bin','var','var/lib'].map(path=>observe(join(root,path),{directory:true,full:false}));
  const dirs=[db,info,updates].map(path=>observe(path,{directory:true}));
  const optional=path=>observe(path,{optional:true});
  if(names(updates).length)throw error();
  const pending=optional(join(info,'format.new'));
  if(pending.info)throw error();
  const status=observe(join(db,'status'));
  if(status.info.size===0n)throw error();
  const files=[status,optional(join(db,'diversions')),optional(join(db,'arch')),optional(join(info,'format')),pending];
  const lists=names(info).filter(name=>name.endsWith('.list'));
  if(!lists.length||lists.length>maxLists||lists.some(name=>!(/^[a-z0-9][a-z0-9+.-]*(?::[a-z0-9-]+)?\.list$/u.test(name))))throw error();
  files.push(...lists.map(name=>observe(join(info,name))));
  const triggerDir=observe(triggers,{directory:true,optional:true});
  const triggerNames=triggerDir.info?names(triggers):[];
  if(triggerNames.some(name=>!(/^[A-Za-z0-9][A-Za-z0-9+._:-]{0,255}$/u.test(name))))throw error();
  files.push(...triggerNames.map(name=>observe(join(triggers,name))));
  if(names(updates).length||!sameRecords(dirs,dirs.map(({path})=>observe(path,{directory:true})))||
     !sameRecords([triggerDir],[observe(triggers,{directory:true,optional:true})]))throw error();
  return {files,records:[...ancestors,...dirs,triggerDir,...files],triggerPresent:Boolean(triggerDir.info)};
}
/** Read-only cross-host content observation; never a lock or package authority. */
export function observePackageFingerprint(root,ownerUid){
  try{
    if(process.platform!=='linux'||!Number.isSafeInteger(ownerUid)||ownerUid<0||root!==resolve(root)||realpathSync.native(root)!==root)throw error();
    const before=capture(root,ownerUid);
    let bytes=0;
    const hash=createHash('sha256');
    hash.update(JSON.stringify(['triggers',before.triggerPresent])+'\n');
    for(const entry of before.files){
      const size=entry.info?.size??0n;
      if(size<0n||size>BigInt(maxFile)||(bytes+=Number(size))>maxBytes)throw error();
      const digest=entry.info?hashObservedFile(entry,maxFile):null;
      hash.update(JSON.stringify([relative(root,entry.path),digest])+'\n');
    }
    if(!sameRecords(before.records,capture(root,ownerUid).records))throw error();
    return hash.digest('hex');
  }catch{throw error();}
}
