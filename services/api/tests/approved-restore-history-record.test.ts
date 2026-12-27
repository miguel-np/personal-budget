import {describe,expect,it} from 'vitest';
import {approvedRestoreHistoryFileNames,initialApprovedRestoreHistoryRecord,nextApprovedRestoreHistoryRecord,encodeApprovedRestoreHistoryRecord,decodeApprovedRestoreHistoryRecord,historyRecordHash} from '../../../scripts/approved-restore-history-record.js';
const op='11111111-1111-4111-8111-111111111111',owner='22222222-2222-4222-8222-222222222222',old='33333333-3333-4333-8333-333333333333',fresh='44444444-4444-4444-8444-444444444444';
const h=(s:string)=>s.repeat(64),dir=(ino:number)=>({dev:'1',ino:String(ino),uid:'1000',gid:'1000',mode:String(0o40700)});
const file=(name:string,ino:number)=>({name,identity:{...dir(ino),mode:String(0o100600),nlink:'1',size:'100',mtimeNs:'1',ctimeNs:'1'},digest:h('9')});
function input(){return {operationId:op,ownerBootId:owner,previousApiBootId:old,freshApiBootId:fresh,installedRecordHash:h('1'),transcriptHash:h('2'),inventoryHash:h('3'),selectedDigest:h('4'),safetyDigest:h('5'),imageId:'sha256:'+h('a'),platform:'linux/amd64',contextKey:h('6'),movementContext:h('7'),hardenedRootIdentity:dir(1),historyRootIdentity:dir(2),historyOperationIdentity:dir(3),preservedRootIdentity:dir(4),stageRootIdentity:dir(5),legacy:dir(6),appState:dir(7),cache:dir(8),preserved:{actual:{identity:dir(9),treeHash:h('8'),contentHash:h('9')},appState:{identity:dir(10),treeHash:h('8'),contentHash:h('9')},legacy:{identity:dir(11),treeHash:h('8'),contentHash:h('9')}},fence:file('.full-restore-preserved-retirement-'+op+'.intent.json',12),copies:approvedRestoreHistoryFileNames(op).map((name,i)=>({source:file(name.source,20+2*i),destination:file(name.destination,21+2*i)}))};}
describe('canonical full restore history grammar',()=>{
 it('binds immutable history files and explicit phase order into final seal',()=>{
  let r=initialApprovedRestoreHistoryRecord(input());expect(r.copies).toHaveLength(29);
  for(const phase of ['relocation-intent','preservation-retained','active-retirement-intent','active-retired','retirement-sealed'] as const){const prior=historyRecordHash(encodeApprovedRestoreHistoryRecord(r));r=nextApprovedRestoreHistoryRecord(r,phase);expect(r.previousHash).toBe(prior);}
  expect(decodeApprovedRestoreHistoryRecord(encodeApprovedRestoreHistoryRecord(r))).toEqual(r);expect(()=>nextApprovedRestoreHistoryRecord(r,'retirement-sealed')).toThrow();
 });
 it('refuses aliases, substituted fixed names/digests and phase jumps',()=>{
  const a=input();a.copies[0]!.destination.identity=a.copies[0]!.source.identity;expect(()=>initialApprovedRestoreHistoryRecord(a)).toThrow();
  const b=input();b.copies[0]!.destination.name='elsewhere';expect(()=>initialApprovedRestoreHistoryRecord(b)).toThrow();
  const r=initialApprovedRestoreHistoryRecord(input());expect(()=>nextApprovedRestoreHistoryRecord(r,'retirement-sealed')).toThrow();
 });
});

import {lstat,mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {directoryIdentity} from '../../../scripts/restore-physical-roots.js';
import {priorRestoreHistoryDigest} from '../../../scripts/approved-restore-history-readback.js';

it.runIf(process.platform==='linux'&&process.getuid?.()!==0)('binds only sealed prior operations to the restored child',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'pb-history-')));
 const history=join(root,'.full-restore-history'),entry=join(history,op),seal=join(entry,'05-retirement-sealed.json');
 try{
  expect(await priorRestoreHistoryDigest(root,fresh)).toBeNull();
  await mkdir(entry,{recursive:true,mode:0o700});
  const identity=directoryIdentity(await lstat(history,{bigint:true}));
  const data=JSON.parse(JSON.stringify(input(),(k,v)=>['dev','uid','gid'].includes(k)?identity[k as 'dev'|'uid'|'gid']:v));
  data.historyRootIdentity=identity;data.historyOperationIdentity=directoryIdentity(await lstat(entry,{bigint:true}));
  let r=initialApprovedRestoreHistoryRecord(data);
  await writeFile(seal,encodeApprovedRestoreHistoryRecord(r),{mode:0o600});
  await expect(priorRestoreHistoryDigest(root,fresh)).rejects.toThrow();
  for(const phase of ['relocation-intent','preservation-retained','active-retirement-intent','active-retired','retirement-sealed'] as const)r=nextApprovedRestoreHistoryRecord(r,phase);
  const bytes=encodeApprovedRestoreHistoryRecord(r);await writeFile(seal,bytes);
  expect(await priorRestoreHistoryDigest(root,fresh)).toBe(historyRecordHash(JSON.stringify([[op,historyRecordHash(bytes)]])));
  await expect(priorRestoreHistoryDigest(root,op)).rejects.toThrow();
  await mkdir(join(history,'unexpected'));
  await expect(priorRestoreHistoryDigest(root,fresh)).rejects.toThrow();
 }finally{await rm(root,{recursive:true,force:true});}
});
