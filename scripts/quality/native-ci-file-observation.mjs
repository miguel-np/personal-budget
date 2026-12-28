import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {dirname,resolve} from 'node:path';

export const unavailableFile=()=>Error('File observation unavailable.');
export function sameStat(a,b,full=true){
  if(!a||!b)return a===b;
  return a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode&&
    (!full||(a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs));
}
export function readObservation(path,uid,{directory=false,optional=false,full=true}={}){
  let info;
  try{info=lstatSync(path,{bigint:true});}
  catch(error){if(optional&&error?.code==='ENOENT')return {path,info:null,full};throw unavailableFile();}
  if(info.uid!==BigInt(uid)||(info.mode&0o022n)!==0n||BigInt.asUintN(64,info.ino)===0n||
     !(directory?info.isDirectory():info.isFile()&&info.nlink>0n)||realpathSync.native(path)!==path)throw unavailableFile();
  return {path,info,full};
}
export function sameRecords(a,b){
  return a.length===b.length&&a.every((record,index)=>record.path===b[index].path&&record.full===b[index].full&&sameStat(record.info,b[index].info,record.full));
}
export function hashObservedFile(record,maxBytes){
  const before=record.info;
  if(!before||before.size<0n||before.size>BigInt(maxBytes))throw unavailableFile();
  const fd=openSync(record.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(!sameStat(before,fstatSync(fd,{bigint:true})))throw unavailableFile();
    const hash=createHash('sha256'),buffer=Buffer.alloc(64*1024);
    let offset=0;
    while(offset<Number(before.size)){
      const count=readSync(fd,buffer,0,Math.min(buffer.length,Number(before.size)-offset),offset);
      if(count<=0)throw unavailableFile();
      hash.update(buffer.subarray(0,count));offset+=count;
    }
    if(readSync(fd,buffer,0,1,offset)!==0||!sameStat(before,fstatSync(fd,{bigint:true}))||!sameStat(before,lstatSync(record.path,{bigint:true})))throw unavailableFile();
    return hash.digest('hex');
  }finally{closeSync(fd);}
}
export function trustedSystemFile(path,maxBytes,executable=false){
  if(path!==resolve(path))throw unavailableFile();
  const parents=[];let current=dirname(path);
  for(;;){
    parents.push(readObservation(current,0,{directory:true,full:false}));
    if(current===dirname(current))break;
    current=dirname(current);
  }
  const file=readObservation(path,0);
  if(executable&&((file.info.mode&0o111n)===0n||(file.info.mode&0o6000n)!==0n))throw unavailableFile();
  const digest=hashObservedFile(file,maxBytes);
  if(!sameRecords(parents,parents.map(({path:parent})=>readObservation(parent,0,{directory:true,full:false}))))throw unavailableFile();
  return digest;
}
