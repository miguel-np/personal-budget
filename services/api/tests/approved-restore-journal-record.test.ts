import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { initialApprovedRestoreRecord, nextApprovedRestoreRecord, encodeApprovedRestoreRecord, decodeApprovedRestoreRecord, validApprovedRestoreTransition,canonicalApprovedRestoreSwitchProgress,restoreMoveOrder,type ApprovedRestoreRecord } from '../../../scripts/approved-restore-journal-record.js';

import { projectRestoreArchiveReferences } from '../../../scripts/backup-retention-restore-references.js';

const sourceName='personal-budget-20261226T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c01.tar.gz.enc';
const safetyName='personal-budget-20261226T130000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c02.tar.gz.enc';
const intent={
  operationId:randomUUID(),
  ownerBootId:randomUUID(),
  apiBootId:randomUUID(),
  contextKey:'1'.repeat(64),movementContextHash:'2'.repeat(64),reservationHash:'3'.repeat(64),
  imageId:'sha256:'+'4'.repeat(64),platform:'linux/amd64',
  selected:{name:sourceName,digest:'5'.repeat(64),manifestHash:'6'.repeat(64),sizeBytes:1234},
};
const prepared={digest:'7'.repeat(64),manifestHash:'8'.repeat(64)};
const directory=(ino:number,dev='1')=>({dev,ino:String(ino),uid:'1000',gid:'1000',mode:String(0o40700)});
const tree=(ino:number)=>({identity:directory(ino),treeHash:String(ino).padStart(64,'0'),contentHash:String(ino+10).padStart(64,'0')});
const preserved={actual:tree(1),appState:tree(2),legacy:tree(3)};
const stage={rootIdentity:directory(4),actual:tree(5),appState:tree(6),legacy:tree(7)};
function verifiedSafety(){
  let record=initialApprovedRestoreRecord(intent);
  record=nextApprovedRestoreRecord(record,{kind:'plan',name:safetyName});
  record=nextApprovedRestoreRecord(record,{kind:'prepare',...prepared});
  record=nextApprovedRestoreRecord(record,{kind:'publish',name:safetyName,digest:prepared.digest,sizeBytes:4321});
  return nextApprovedRestoreRecord(record,{kind:'verify'});
}
const switchStart=()=>nextApprovedRestoreRecord(nextApprovedRestoreRecord(nextApprovedRestoreRecord(verifiedSafety(),{kind:'plan-install',preserved}),{kind:'record-staged',stage}),{kind:'begin-switch'});
const anchorEvidence={hardenedRootIdentity:directory(20),preservedRootIdentity:directory(21)};
const order=[['preserve','actual'],['preserve','appState'],['preserve','legacy'],['install','actual'],['install','appState'],['install','legacy']] as const;
const sourceFor=(action:'preserve'|'install',root:'actual'|'appState'|'legacy')=>action==='preserve'?preserved[root]:stage[root];
const moved=(action:'preserve'|'install',root:'actual'|'appState'|'legacy')=>({...sourceFor(action,root),treeHash:'f'+sourceFor(action,root).treeHash.slice(1)});
describe('approved restore journal record grammar (not mutation authority)',()=>{
  it('distinguishes publication from verified safety and cannot authorize install or restart',()=>{
    const start=initialApprovedRestoreRecord(intent);
    const plan=nextApprovedRestoreRecord(start,{kind:'plan',name:safetyName});
    const ready=nextApprovedRestoreRecord(plan,{kind:'prepare',...prepared});
    const pair=nextApprovedRestoreRecord(ready,{kind:'publish',name:safetyName,digest:prepared.digest,sizeBytes:4321});
    const verified=nextApprovedRestoreRecord(pair,{kind:'verify'});
    expect([start,plan,ready,pair,verified].map(record=>record.phase)).toEqual(['intent','safety-planned','safety-prepared','safety-published','safety-verified']);
    expect(pair.safetyStatus).toBe('published-unverified');
    expect(verified.safetyStatus).toBe('verified');
    expect(verified.installedData).toBe('not-started');
    expect(verified.runtime).toBe('not-started');
    expect(decodeApprovedRestoreRecord(encodeApprovedRestoreRecord(verified))).toEqual(verified);
    expect(()=>nextApprovedRestoreRecord(verified,{kind:'install'})).toThrow();
    expect(()=>nextApprovedRestoreRecord(verified,{kind:'restart'})).toThrow();
  });
  it('rejects source reuse, forged pair size/digest, skipped phases and replay',()=>{
    const start=initialApprovedRestoreRecord(intent);
    expect(()=>nextApprovedRestoreRecord(start,{kind:'plan',name:sourceName})).toThrow();
    expect(()=>nextApprovedRestoreRecord(start,{kind:'verify'})).toThrow();
    const plan=nextApprovedRestoreRecord(start,{kind:'plan',name:safetyName});
    expect(()=>nextApprovedRestoreRecord(plan,{kind:'prepare',digest:intent.selected.digest,manifestHash:prepared.manifestHash})).toThrow();
    const ready=nextApprovedRestoreRecord(plan,{kind:'prepare',...prepared});
    for(const input of [{kind:'publish',name:sourceName,digest:prepared.digest,sizeBytes:4321},
      {kind:'publish',name:safetyName,digest:'9'.repeat(64),sizeBytes:4321},
      {kind:'publish',name:safetyName,digest:prepared.digest,sizeBytes:0}])expect(()=>nextApprovedRestoreRecord(ready,input)).toThrow();
    const pair=nextApprovedRestoreRecord(ready,{kind:'publish',name:safetyName,digest:prepared.digest,sizeBytes:4321});
    const uncertain=nextApprovedRestoreRecord(pair,{kind:'uncertain'});
    expect(uncertain.safety).toEqual(pair.safety);
    expect(uncertain.safetyStatus).toBe('published-unverified');
    expect(()=>nextApprovedRestoreRecord(uncertain,{kind:'verify'})).toThrow();
    expect(validApprovedRestoreTransition(pair,{...uncertain,contextKey:'a'.repeat(64)})).toBe(false);
  });
  it('records immutable old roots, actual staged witness and switching uncertainty before any live effect',()=>{
    const verified=verifiedSafety();
    const planned=nextApprovedRestoreRecord(verified,{kind:'plan-install',preserved});
    const staged=nextApprovedRestoreRecord(planned,{kind:'record-staged',stage});
    const switching=nextApprovedRestoreRecord(staged,{kind:'begin-switch'});
    expect([planned.phase,staged.phase,switching.phase]).toEqual(['install-planned','install-staged','install-switching']);
    expect(planned.install).toEqual({preserved,stage:null});
    expect(staged.install).toEqual({preserved,stage});
    expect(staged.installedData).toBe('not-started');
    expect(switching.installedData).toBe('unknown');
    expect(switching.runtime).toBe('not-started');
    expect(switching.selected).toEqual(verified.selected);
    expect(switching.safety).toEqual(verified.safety);
    expect(decodeApprovedRestoreRecord(encodeApprovedRestoreRecord(switching))).toEqual(switching);
    const uncertain=nextApprovedRestoreRecord(switching,{kind:'uncertain'});
    expect(uncertain.install).toEqual(switching.install);
    expect(uncertain.installedData).toBe('unknown');
    expect(()=>nextApprovedRestoreRecord(uncertain,{kind:'begin-switch'})).toThrow();
    expect(()=>nextApprovedRestoreRecord(switching,{kind:'installed'})).toThrow();
  });
  it('rejects unsafe aliases, cross-device roots, extra paths and forged transitions',()=>{
    const verified=verifiedSafety();
    expect(()=>nextApprovedRestoreRecord(verified,{kind:'begin-switch'})).toThrow();
    expect(()=>nextApprovedRestoreRecord(verified,{kind:'plan-install',preserved:{...preserved,appState:preserved.actual}})).toThrow();
    expect(()=>nextApprovedRestoreRecord(verified,{kind:'plan-install',preserved:{...preserved,legacy:{...preserved.legacy,path:'/unsafe'}}})).toThrow();
    const planned=nextApprovedRestoreRecord(verified,{kind:'plan-install',preserved});
    expect(()=>nextApprovedRestoreRecord(planned,{kind:'begin-switch'})).toThrow();
    for(const invalid of [{...stage,actual:preserved.actual},{...stage,rootIdentity:directory(4,'2')},{...stage,legacy:{...stage.legacy,identity:{...stage.legacy.identity,mode:String(0o40777)}}}]){
      expect(()=>nextApprovedRestoreRecord(planned,{kind:'record-staged',stage:invalid})).toThrow();
    }
    const staged=nextApprovedRestoreRecord(planned,{kind:'record-staged',stage});
    expect(validApprovedRestoreTransition(planned,{...staged,install:{preserved:{...preserved,actual:tree(8)},stage}})).toBe(false);
    expect(validApprovedRestoreTransition(planned,{...staged,selected:{...verified.selected,digest:'a'.repeat(64)}})).toBe(false);
    expect(()=>nextApprovedRestoreRecord(staged,{kind:'record-staged',stage})).toThrow();
    expect(()=>decodeApprovedRestoreRecord(JSON.stringify({...staged,installedData:'verified'})+'\n')).toThrow();
  });
  it('journals preservation-open and each exact move intent/result in preserve-all then install-all order',()=>{
    let record=nextApprovedRestoreRecord(switchStart(),{kind:'open-preservation',...anchorEvidence});
    expect(record.phase).toBe('preservation-open');
    expect(record.switchProgress?.moves).toEqual([]);
    expect(Object.isFrozen(restoreMoveOrder)&&restoreMoveOrder.every(Object.isFrozen)).toBe(true);
    expect(canonicalApprovedRestoreSwitchProgress(record.install!,record.switchProgress)).toEqual(record.switchProgress);
    for(const [action,root] of order){
      const intent=nextApprovedRestoreRecord(record,{kind:'begin-root-move',...anchorEvidence,action,root,source:sourceFor(action,root)});
      expect(intent.switchProgress?.moves.at(-1)).toMatchObject({action,root,source:sourceFor(action,root),result:null});
      expect(intent.installedData).toBe('unknown');
      const result=nextApprovedRestoreRecord(intent,{kind:'record-root-move',result:{destination:moved(action,root),sourceAbsent:true,parentsSynced:true}});
      expect(result.switchProgress?.moves.at(-1)?.result).toEqual({destination:moved(action,root),sourceAbsent:true,parentsSynced:true});
      expect(validApprovedRestoreTransition(intent,result)).toBe(true);
      expect(decodeApprovedRestoreRecord(encodeApprovedRestoreRecord(result))).toEqual(result);
      record=result;
    }
    expect(record.sequence).toBe(20);
    expect(record.installedData).toBe('unknown');
    const completion={live:{actual:moved('install','actual'),appState:moved('install','appState'),legacy:moved('install','legacy')},
      preserved:{actual:moved('preserve','actual'),appState:moved('preserve','appState'),legacy:moved('preserve','legacy')},stageEmpty:true,parentsSynced:true,sdkCache:'pristine-confirmed'};
    expect(()=>nextApprovedRestoreRecord(record,{kind:'verify-install',completion:{...completion,sdkCache:'unknown'}})).toThrow();
    const verified=nextApprovedRestoreRecord(record,{kind:'verify-install',completion});
    expect(verified.phase).toBe('install-verified');
    expect(verified.installedData).toBe('verified-under-lock');
    expect(verified.runtime).toBe('not-started');
    expect(verified.switchProgress?.completion).toEqual(completion);
    expect(()=>nextApprovedRestoreRecord(verified,{kind:'restart'})).toThrow();
  });
  it('projects both protected archive references only from a complete replayed transcript',()=>{
    const records:ApprovedRestoreRecord[]=[initialApprovedRestoreRecord(intent)];
    const append=(event:unknown)=>records.push(nextApprovedRestoreRecord(records.at(-1),event));
    append({kind:'plan',name:safetyName});append({kind:'prepare',...prepared});append({kind:'publish',name:safetyName,digest:prepared.digest,sizeBytes:4321});append({kind:'verify'});
    append({kind:'plan-install',preserved});append({kind:'record-staged',stage});append({kind:'begin-switch'});append({kind:'open-preservation',...anchorEvidence});
    for(const [action,root] of order){append({kind:'begin-root-move',...anchorEvidence,action,root,source:sourceFor(action,root)});append({kind:'record-root-move',result:{destination:moved(action,root),sourceAbsent:true,parentsSynced:true}});}
    append({kind:'verify-install',completion:{live:{actual:moved('install','actual'),appState:moved('install','appState'),legacy:moved('install','legacy')},
      preserved:{actual:moved('preserve','actual'),appState:moved('preserve','appState'),legacy:moved('preserve','legacy')},stageEmpty:true,parentsSynced:true,sdkCache:'pristine-confirmed'}});
    const bytes=records.map(record=>encodeApprovedRestoreRecord(record));
    expect(bytes).toHaveLength(22);
    expect(projectRestoreArchiveReferences(bytes)).toMatchObject({operationId:intent.operationId,references:[
      {kind:'selected',archiveName:sourceName,digest:intent.selected.digest,manifestHash:intent.selected.manifestHash,sizeBytes:intent.selected.sizeBytes},
      {kind:'mandatory-safety',archiveName:safetyName,digest:prepared.digest,manifestHash:prepared.manifestHash,sizeBytes:4321}]});
    expect(()=>projectRestoreArchiveReferences(bytes.slice(0,-1))).toThrow();
    const swapped=[...bytes];[swapped[4],swapped[5]]=[swapped[5]!,swapped[4]!];expect(()=>projectRestoreArchiveReferences(swapped)).toThrow();
    const changedSource=[...bytes];changedSource[2]=encodeApprovedRestoreRecord({...records[2]!,selected:{...records[2]!.selected,name:'personal-budget-20261226T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c09.tar.gz.enc'}});
    expect(()=>projectRestoreArchiveReferences(changedSource)).toThrow();
    const changedSafety=[...bytes];changedSafety[4]=encodeApprovedRestoreRecord({...records[4]!,safety:{...records[4]!.safety!,name:'personal-budget-20261226T130000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c10.tar.gz.enc'}});
    expect(()=>projectRestoreArchiveReferences(changedSafety)).toThrow();
  });
  it('rejects aliases, out-of-order moves, pending replay, forged result or optimistic completion',()=>{
    const switching=switchStart();
    expect(()=>nextApprovedRestoreRecord(switching,{kind:'open-preservation',hardenedRootIdentity:anchorEvidence.hardenedRootIdentity,preservedRootIdentity:preserved.actual.identity})).toThrow();
    const opened=nextApprovedRestoreRecord(switching,{kind:'open-preservation',...anchorEvidence});
    const first={kind:'begin-root-move',...anchorEvidence,action:'preserve',root:'actual',source:preserved.actual};
    expect(()=>nextApprovedRestoreRecord(opened,{...first,action:'install',source:stage.actual})).toThrow();
    expect(()=>nextApprovedRestoreRecord(opened,{...first,hardenedRootIdentity:directory(22)})).toThrow();
    const pending=nextApprovedRestoreRecord(opened,first);
    expect(()=>nextApprovedRestoreRecord(pending,first)).toThrow();
    for(const result of [
      {destination:{...moved('preserve','actual'),identity:directory(22)},sourceAbsent:true,parentsSynced:true},
      {destination:{...moved('preserve','actual'),contentHash:'a'.repeat(64)},sourceAbsent:true,parentsSynced:true},
      {destination:moved('preserve','actual'),sourceAbsent:false,parentsSynced:true},
      {destination:moved('preserve','actual'),sourceAbsent:true,parentsSynced:false},
    ])expect(()=>nextApprovedRestoreRecord(pending,{kind:'record-root-move',result})).toThrow();
    const result=nextApprovedRestoreRecord(pending,{kind:'record-root-move',result:{destination:moved('preserve','actual'),sourceAbsent:true,parentsSynced:true}});
    expect(()=>nextApprovedRestoreRecord(result,{kind:'verify-install',completion:{live:preserved,preserved,stageEmpty:true,parentsSynced:true,sdkCache:'pristine-confirmed'}})).toThrow();
    const uncertain=nextApprovedRestoreRecord(pending,{kind:'uncertain'});
    expect(uncertain.switchProgress).toEqual(pending.switchProgress);
    expect(uncertain.installedData).toBe('unknown');
    expect(()=>nextApprovedRestoreRecord(uncertain,{kind:'record-root-move',result:{destination:moved('preserve','actual'),sourceAbsent:true,parentsSynced:true}})).toThrow();
  });
  it('does not accept opaque authority claims or noncanonical persisted records',()=>{
    expect(()=>initialApprovedRestoreRecord({...intent,ownerBootId:intent.operationId})).toThrow();
    expect(()=>initialApprovedRestoreRecord({...intent,selected:{...intent.selected,name:'../archive'}})).toThrow();
    expect(()=>initialApprovedRestoreRecord({...intent,key:'secret'})).toThrow();
    const start=initialApprovedRestoreRecord(intent);
    expect(()=>decodeApprovedRestoreRecord(encodeApprovedRestoreRecord(start).trim())).toThrow();
    expect(()=>decodeApprovedRestoreRecord(JSON.stringify({...start,phase:'safety-verified'})+'\n')).toThrow();
    expect(()=>decodeApprovedRestoreRecord(JSON.stringify({...start,authority:'confirmed-by-client'})+'\n')).toThrow();
  });
});
