import { createHash } from 'node:crypto';
import { describe,expect,it } from 'vitest';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { initialBackupExpirationRecord,nextBackupExpirationRecord,encodeBackupExpirationRecord,decodeBackupExpirationRecord,inspectBackupExpirationTranscript,backupExpirationRecordName } from '../../../scripts/backup-expiration-record.js';

const uuid=(n:number)=>`12345678-1234-4234-8234-${String(n).padStart(12,'0')}`;
const h=(n:number)=>n.toString(16).padStart(64,'0');
const imageId='sha256:'+h(1),platform='linux/amd64' as const;
const name=(n:number)=>`personal-budget-20270201T120000Z-${uuid(n)}.tar.gz.enc`;
const dir=(ino:number)=>({dev:'1',ino:String(ino),uid:'1000',gid:'1000',mode:String(0o40700)});
const file=(ino:number,size:number)=>({...dir(ino),mode:String(0o100600),nlink:'1' as const,size:String(size),mtimeNs:'101',ctimeNs:'102'});
const sidecar=(archiveName:string,digest:string,ino:number)=>{
  const bytes=checksumSidecarContents(archiveName,digest);
  return {identity:file(ino,Buffer.byteLength(bytes)),digest:createHash('sha256').update(bytes).digest('hex')};
};
const pair=(n:number,createdAt:string)=>({archiveName:name(n),createdAt,digest:h(n+100),manifestHash:h(n+200),archive:file(n+20,1234),sidecar:sidecar(name(n),h(n+100),n+21)});
function input(){
  const candidate=pair(10,'2026-12-26T12:00:00.000Z'),survivor=pair(20,'2027-01-09T12:00:00.000Z');
  return {operationId:uuid(1),ownerBootId:uuid(2),apiBootId:uuid(3),contextKey:h(2),movementContextHash:h(3),imageId,platform,
    reviewedAt:'2027-01-10T12:00:00.000Z',policy:{kind:'automatic-15-days' as const,version:1,digest:h(4)},
    hardenedRoot:dir(1),backupDirectory:dir(2),key:{identity:file(3,32),digest:h(5)},candidate,survivor,
    retiredOperationId:uuid(4),graph:{scope:'retired-no-active-pending' as const,scopeDigest:h(6),inventoryDigest:h(7),
      maintenance:[{operationId:uuid(4),chainDigest:h(8),archiveName:candidate.archiveName,digest:candidate.digest,manifestHash:candidate.manifestHash,imageId,platform},
        {operationId:uuid(5),chainDigest:h(9),archiveName:survivor.archiveName,digest:survivor.digest,manifestHash:survivor.manifestHash,imageId,platform}],
      restores:[{operationId:uuid(6),historyHash:h(10),kind:'mandatory-safety' as const,archiveName:name(60),digest:h(160),manifestHash:h(260),imageId,platform},
        {operationId:uuid(6),historyHash:h(10),kind:'selected' as const,archiveName:name(61),digest:h(161),manifestHash:h(261),imageId,platform}]},
    evidenceHash:h(11)};
}
const stage=()=>{const {candidate}=input();return {directory:dir(4),archive:{...candidate.archive,ctimeNs:'103'},sidecar:{...candidate.sidecar.identity,ctimeNs:'104'},sourceAbsent:true,parentsSynced:true};};
function chain(){
  const records=[initialBackupExpirationRecord(input())];
  const phases=['stage-intent','pair-staged','remove-intent','archive-removed','sidecar-removed','expiration-sealed'] as const;
  for(const [index,phase] of phases.entries())records.push(nextBackupExpirationRecord(records.at(-1),{phase,evidenceHash:h(index+20),...(phase==='pair-staged'?{stage:stage()}:{})}));
  return records;
}
describe('immutable expiration attestation grammar (no deletion authority)',()=>{
  it('replays exact canonical phases and never issues permission or a resume instruction',()=>{
    const records=chain(),bytes=records.map(encodeBackupExpirationRecord);
    expect(records.map(backupExpirationRecordName)).toEqual(['00-intent.json','01-stage-intent.json','02-pair-staged.json','03-remove-intent.json','04-archive-removed.json','05-sidecar-removed.json','06-expiration-sealed.json']);
    expect(bytes.map(decodeBackupExpirationRecord)).toEqual(records);
    for(let i=1;i<bytes.length;i++)expect(inspectBackupExpirationTranscript(bytes.slice(0,i))).toMatchObject({state:'incomplete-preserve',resume:'never',deletionAuthority:'not-issued'});
    expect(inspectBackupExpirationTranscript(bytes)).toMatchObject({state:'sealed-record-only',resume:'never',deletionAuthority:'not-issued'});
    expect(()=>nextBackupExpirationRecord(records.at(-1),{phase:'stage-intent',evidenceHash:h(99)})).toThrow();
    expect(()=>backupExpirationRecordName({...records[0],phase:'../../outside'})).toThrow();
  });
  it('binds authenticated manifest date, not filename age, and rejects under-15-days and future survivor',()=>{
    expect(initialBackupExpirationRecord(input()).candidate.createdAt).toBe('2026-12-26T12:00:00.000Z');
    const early=input();early.reviewedAt='2027-01-10T11:59:59.999Z';expect(()=>initialBackupExpirationRecord(early)).toThrow();
    const future=input();future.survivor.createdAt='2027-01-11T12:00:00.000Z';expect(()=>initialBackupExpirationRecord(future)).toThrow();
    const old=input();old.survivor.createdAt='2026-12-25T12:00:00.000Z';expect(()=>initialBackupExpirationRecord(old)).toThrow();
    for(const createdAt of ['1969-12-31T23:59:59.999Z','2026-02-30T12:00:00.000Z','2026-12-26T12:00:00Z']){const invalid=input();invalid.candidate.createdAt=createdAt;expect(()=>initialBackupExpirationRecord(invalid)).toThrow();}
  });
  it('refuses missing, substituted or duplicate C1 references and any protected restore source or safety match',()=>{
    const missing=input();missing.graph.maintenance.shift();expect(()=>initialBackupExpirationRecord(missing)).toThrow();
    const changed=input();changed.graph.maintenance[0]!.manifestHash=h(99);expect(()=>initialBackupExpirationRecord(changed)).toThrow();
    const duplicate=input();duplicate.graph.maintenance[1]!.archiveName=duplicate.candidate.archiveName;expect(()=>initialBackupExpirationRecord(duplicate)).toThrow();
    for(const kind of ['selected','mandatory-safety'] as const){
      const byName=input();byName.graph.restores.find(ref=>ref.kind===kind)!.archiveName=byName.candidate.archiveName;expect(()=>initialBackupExpirationRecord(byName)).toThrow();
      const byDigest=input();byDigest.graph.restores.find(ref=>ref.kind===kind)!.digest=byDigest.candidate.digest;expect(()=>initialBackupExpirationRecord(byDigest)).toThrow();
    }
    const partial=input();partial.graph.restores.pop();expect(()=>initialBackupExpirationRecord(partial)).toThrow();
    const conflicting=input();conflicting.graph.restores[1]!.historyHash=h(99);expect(()=>initialBackupExpirationRecord(conflicting)).toThrow();
    const reused=input();reused.graph.restores.forEach(ref=>{ref.operationId=reused.retiredOperationId;});expect(()=>initialBackupExpirationRecord(reused)).toThrow();
    const survivorMismatch=input();survivorMismatch.graph.maintenance[1]!.digest=h(99);expect(()=>initialBackupExpirationRecord(survivorMismatch)).toThrow();
    const restoreSurvivorMismatch=input();restoreSurvivorMismatch.graph.restores[1]!.archiveName=restoreSurvivorMismatch.survivor.archiveName;expect(()=>initialBackupExpirationRecord(restoreSurvivorMismatch)).toThrow();
  });
  it.each(['maintenance','restore'] as const)('rejects a fresh expiration operation colliding with retained %s history',kind=>{
    const value=input(),operationId=kind==='maintenance'?value.graph.maintenance[1]!.operationId:value.graph.restores[0]!.operationId;
    expect(()=>initialBackupExpirationRecord({...value,operationId})).toThrow();
  });
  it('refuses non-distinct survivor, pair/key identity aliases, forged sidecar and noncanonical files',()=>{
    const same=input();same.survivor={...same.candidate};expect(()=>initialBackupExpirationRecord(same)).toThrow();
    const aliases=input();aliases.survivor.archive={...aliases.candidate.archive};expect(()=>initialBackupExpirationRecord(aliases)).toThrow();
    const wrongKey=input();wrongKey.key.identity.size='33';expect(()=>initialBackupExpirationRecord(wrongKey)).toThrow();
    const tamper=input();tamper.candidate.sidecar.digest=h(99);expect(()=>initialBackupExpirationRecord(tamper)).toThrow();
    const nameOnly=input();nameOnly.candidate.archiveName+='.deleting';expect(()=>initialBackupExpirationRecord(nameOnly)).toThrow();
    const linked=input();expect(()=>initialBackupExpirationRecord({...linked,candidate:{...linked.candidate,archive:{...linked.candidate.archive,nlink:'2'}}})).toThrow();
    expect(()=>initialBackupExpirationRecord({...input(),path:'/tmp/user'})).toThrow();
  });
  it('refuses stage aliases, drift, phase jumps, replay and any attempts to resume uncertain progress',()=>{
    const start=initialBackupExpirationRecord(input());
    expect(()=>nextBackupExpirationRecord(start,{phase:'pair-staged',stage:stage(),evidenceHash:h(20)})).toThrow();
    const prepared=nextBackupExpirationRecord(start,{phase:'stage-intent',evidenceHash:h(20)});
    for(const invalid of [{...stage(),archive:{...stage().archive,ino:'42'}},{...stage(),sidecar:{...stage().sidecar,size:'99'}},{...stage(),directory:input().backupDirectory},{...stage(),sourceAbsent:false}])expect(()=>nextBackupExpirationRecord(prepared,{phase:'pair-staged',stage:invalid,evidenceHash:h(21)})).toThrow();
    expect(()=>nextBackupExpirationRecord(prepared,{phase:'stage-intent',evidenceHash:h(21)})).toThrow();
    const records=chain();
    for(let i=0;i<records.length-1;i++){
      const uncertain=nextBackupExpirationRecord(records[i],{phase:'uncertain',evidenceHash:h(99)});
      expect(inspectBackupExpirationTranscript([...records.slice(0,i+1),uncertain].map(encodeBackupExpirationRecord))).toMatchObject({state:'incomplete-preserve',resume:'never',deletionAuthority:'not-issued'});
      expect(()=>nextBackupExpirationRecord(uncertain,{phase:'expiration-sealed',evidenceHash:h(100)})).toThrow();
      expect(()=>encodeBackupExpirationRecord({...uncertain,stage:uncertain.sequence<3?stage():null})).toThrow();
    }
  });
  it('rejects intermediate substitutions, repeated proof hashes, duplicate and reordered records and noncanonical bytes',()=>{
    const records=chain(),bytes=records.map(encodeBackupExpirationRecord);
    const changed=[...records];changed[2]={...changed[2]!,contextKey:h(90)};
    expect(()=>inspectBackupExpirationTranscript(changed.map(encodeBackupExpirationRecord))).toThrow();
    expect(()=>inspectBackupExpirationTranscript([bytes[0]!,bytes[1]!,bytes[1]!])).toThrow();
    expect(()=>inspectBackupExpirationTranscript([bytes[0]!,bytes[2]!])).toThrow();
    expect(()=>decodeBackupExpirationRecord(bytes[0]!.replace('"version":1','"version":1,"version":1'))).toThrow();
    const repeated=records.slice(0,2);repeated.push(nextBackupExpirationRecord(repeated[1],{phase:'pair-staged',stage:stage(),evidenceHash:repeated[0]!.evidenceHash}));
    expect(()=>inspectBackupExpirationTranscript(repeated.map(encodeBackupExpirationRecord))).toThrow();
  });
});
