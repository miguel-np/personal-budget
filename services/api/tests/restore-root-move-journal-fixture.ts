import { lstat,mkdir,open,readFile,realpath,readdir,rename,writeFile,type FileHandle } from 'node:fs/promises';
import { basename,dirname,join } from 'node:path';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { expect,vi } from 'vitest';
import type { ActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { recordApprovedRestorePreservationOpen,beginApprovedRestoreRootMove,assertApprovedRestoreRootMoveIntentJournal,
  recordApprovedRestoreRootMove,recordApprovedRestoreInstalled,assertApprovedRestoreSwitchProgress,inspectApprovedRestoreJournal,readApprovedInstalledRestoreTranscript } from '../../../scripts/approved-restore-journal.js';
import { restoreMoveOrder,type RestorePreservedRoots,type RestoreStagedRoots } from '../../../scripts/approved-restore-journal-record.js';
import { inspectRestoreMoveProgress } from '../../../scripts/restore-root-move-readback.js';
import { directoryIdentity,physicalTreeWitness,restoreRootNames,restoreOperationNames } from '../../../scripts/restore-physical-roots.js';
import { assertPristineRestoreSdkCache } from '../../../scripts/restore-sdk-cache-policy.js';
import { assertRestoreTree,captureRestoreRoot } from '../../../scripts/restore-tree-witness.js';
import { privateDirectory,closeRotationHandles } from '../../../scripts/maintenance-rotation-files.js';

type Mock=ReturnType<typeof vi.fn>;
interface FixtureOptions {
  root:string;lease:ActualRuntimeLockLease;operationId:string;permit:unknown;journal:unknown;safetyProof:unknown;stageProof:unknown;
  preserved:RestorePreservedRoots;staged:RestoreStagedRoots;partialResult:boolean;
  mocks:{authority:Mock;preservationOpen:Mock;moveIntent:Mock;moveResult:Mock;completed:Mock};
}
type Writer=Readonly<Parameters<typeof assertApprovedRestoreSwitchProgress>>;
function journalReads(start:number):number{
  return vi.mocked(open).mock.calls.slice(start).filter(([path])=>/\/\d{2}-[^/]+\.json$/u.test(String(path))).length;
}
async function checkCompoundPending(writer:Writer,proof:unknown,expected:unknown):Promise<void>{
  const journal=await import('../../../scripts/approved-restore-journal.js');
  const start=vi.mocked(open).mock.calls.length;
  const progress=await assertApprovedRestoreSwitchProgress(...writer);
  expect(await assertApprovedRestoreRootMoveIntentJournal(...writer,proof)).toEqual(expected);
  const oldReads=journalReads(start),next=vi.mocked(open).mock.calls.length;
  const read=await journal.assertApprovedRestorePendingMoveJournal(...writer,proof);
  expect(read).toEqual({intent:expected,install:progress.install,progress:progress.progress});
  expect(oldReads).toBe(20);expect(journalReads(next)).toBe(10);
}
async function checkMovementProjection(writer:Writer,preOpen:boolean):Promise<void>{
  const journal=await import('../../../scripts/approved-restore-journal.js');
  const scoped:Writer=preOpen?[writer[0],writer[1],writer[2],writer[3],writer[4],writer[5],undefined]:writer;
  const expected=await assertApprovedRestoreSwitchProgress(...scoped);
  const start=vi.mocked(open).mock.calls.length;
  const read=await journal.assertApprovedRestoreMovementJournal(...writer);
  expect(read).toEqual(expected);expect(journalReads(start)).toBe(preOpen?8:9);
}
async function rejectLateJournalDrift(writer:Writer,authority:Mock,hardened:string):Promise<void>{
  const journal=await import('../../../scripts/approved-restore-journal.js'),path=join(hardened,'.full-restore-journal');
  const [first]=await readdir(path),record=join(path,first!),bytes=await readFile(record),original=authority.getMockImplementation();
  if(!original||typeof original!=='function')throw Error('Missing synthetic authority');
  const check=(...args:unknown[])=>Reflect.apply(original,undefined,args);
  authority.mockImplementationOnce(check).mockRejectedValueOnce(Error('late synthetic owner refusal'));
  await expect(journal.assertApprovedRestoreMovementJournal(...writer)).rejects.toThrow('late synthetic owner refusal');
  authority.mockImplementationOnce(check).mockImplementationOnce(async(...args)=>{
    await writeFile(record,bytes);return check(...args);
  });
  await expect(journal.assertApprovedRestoreMovementJournal(...writer)).rejects.toThrow();
  expect(await readFile(record)).toEqual(bytes);
}
const stagedNames={actual:'staged-actual',appState:'staged-app',legacy:'staged-legacy'} as const;
async function syncDirectory(path:string):Promise<void>{const handle=await open(path,'r');try{await handle.sync();}finally{await handle.close();}}
async function capture(path:string){
  const handles:FileHandle[]=[];
  try{return await captureRestoreRoot(await privateDirectory(path,path,handles));}
  finally{await closeRotationHandles(handles);}
}
async function witness(path:string){return physicalTreeWitness(await capture(path));}
/** Cooperating-owner synthetic fixture only, NOT a production mover or
 * atomic no-replace implementation. Every physical operation is constrained
 * to this newly created isolated backup-engine fixture root. */
export async function rehearseRootMoveJournal(options:FixtureOptions):Promise<void>{
  const {root,lease,operationId,permit,journal,safetyProof,stageProof,preserved,staged,mocks}=options;
  if(dirname(root)!==await realpath(tmpdir())||!/^pb-canonical-backup-engine-[A-Za-z0-9]+$/u.test(basename(root)))throw Error('Not a synthetic move fixture');
  const hardened=join(root,'.local','hardened'),names=restoreOperationNames(operationId);
  const old=join(hardened,names.preserved),stage=join(hardened,names.stage);
  await mkdir(old,{mode:0o700});await syncDirectory(hardened);
  const anchors={hardenedRootIdentity:directoryIdentity(await lstat(hardened,{bigint:true})),preservedRootIdentity:directoryIdentity(await lstat(old,{bigint:true}))};
  const preservationProof=Object.freeze(Object.create(null)),scope=[root,lease,permit,journal,safetyProof,stageProof,preservationProof] as const;
  const writer=[root,lease,journal,permit,safetyProof,stageProof,preservationProof] as const;
  function exactScope(args:readonly unknown[]):void{
    if(!scope.every((value,index)=>value===args[index]))throw Error('Wrong synthetic move scope');
  }
  mocks.preservationOpen.mockImplementation(async(...args)=>{exactScope(args);expect(await readdir(old)).toEqual([]);return anchors;});
  await checkMovementProjection(writer,true);
  await recordApprovedRestorePreservationOpen(...writer);
  await checkMovementProjection(writer,false);
  const plan={preserved,stage:staged};
  async function progress(){
    const read=await assertApprovedRestoreSwitchProgress(...writer);
    if(!read.progress)throw Error('Missing durable synthetic move progress');
    return read.progress;
  }
  for(const [index,step] of restoreMoveOrder.entries()){
    const source=step.action==='preserve'?preserved[step.root]:staged[step.root],moveProof=Object.freeze(Object.create(null));
    const intent={...anchors,...step,source};
    mocks.moveIntent.mockImplementation(async(...args)=>{
      exactScope(args);if(args[7]!==moveProof)throw Error('Wrong synthetic move proof');
      const observed=await inspectRestoreMoveProgress(root,lease,operationId,plan,await progress());
      expect(observed).toEqual({state:'exact_recorded',next:step});
      return intent;
    });
    await beginApprovedRestoreRootMove(...writer,moveProof);
    expect(await assertApprovedRestoreRootMoveIntentJournal(...writer,moveProof)).toEqual(intent);
    if(index===0)await checkCompoundPending(writer,moveProof,intent);
    await expect(assertApprovedRestoreRootMoveIntentJournal(...writer,{})).rejects.toThrow();
    expect((await inspectRestoreMoveProgress(root,lease,operationId,plan,await progress())).state).toBe('pending_before');
    const fromParent=step.action==='preserve'?hardened:stage,toParent=step.action==='preserve'?old:hardened;
    const from=join(fromParent,step.action==='preserve'?restoreRootNames[step.root]:stagedNames[step.root]);
    const to=join(toParent,restoreRootNames[step.root]);
    const beforeTree=await capture(from);expect(physicalTreeWitness(beforeTree)).toEqual(source);
    await expect(lstat(to)).rejects.toMatchObject({code:'ENOENT'});
    await rename(from,to);await syncDirectory(fromParent);await syncDirectory(toParent);
    const afterTree=await capture(to);assertRestoreTree(beforeTree,afterTree,true);
    const destination=physicalTreeWitness(afterTree),result={destination,sourceAbsent:true,parentsSynced:true} as const;
    expect(destination.identity).toEqual(source.identity);expect(destination.contentHash).toBe(source.contentHash);
    expect((await inspectRestoreMoveProgress(root,lease,operationId,plan,await progress())).state).toBe('pending_after_unverified');
    const resultProof=Object.freeze(Object.create(null));
    mocks.moveResult.mockImplementation(async(...args)=>{
      exactScope(args);if(args[7]!==moveProof||args[8]!==resultProof)throw Error('Wrong synthetic result proof');
      expect((await inspectRestoreMoveProgress(root,lease,operationId,plan,await progress())).state).toBe('pending_after_unverified');
      expect(await witness(to)).toEqual(destination);await expect(lstat(from)).rejects.toMatchObject({code:'ENOENT'});
      return result;
    });
    if(options.partialResult&&index===0){
      const fs=await vi.importActual<typeof FsPromises>('node:fs/promises');
      let interrupted=false;
      vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
        const file=await fs.open(path,flags,mode);
        if(String(path).endsWith('/10-install-moving.json')&&!interrupted){
          interrupted=true;await file.writeFile('partial synthetic move result');await file.sync();await file.close();throw Error('interrupted result');
        }
        return file;
      });
      await expect(recordApprovedRestoreRootMove(...writer,moveProof,resultProof)).rejects.toThrow();
      await expect(recordApprovedRestoreRootMove(...writer,moveProof,resultProof)).rejects.toThrow();
      expect(await witness(to)).toEqual(destination);
      expect(await readdir(old)).toEqual(['actual-server-data']);
      expect(await readdir(stage)).toHaveLength(3);
      expect(interrupted).toBe(true);
      expect(await readFile(join(hardened,'.full-restore-journal','10-install-moving.json'),'utf8')).toBe('partial synthetic move result');
      expect(await readFile(join(old,'actual-server-data','synthetic-data'),'utf8')).toBe('current synthetic ledger sentinel');
      await expect(lstat(join(hardened,'actual-server-data'))).rejects.toMatchObject({code:'ENOENT'});
      return;
    }
    await recordApprovedRestoreRootMove(...writer,moveProof,resultProof);
    expect((await progress()).moves.at(-1)?.result).toEqual(result);
    expect((await inspectRestoreMoveProgress(root,lease,operationId,plan,await progress())).state).toBe('exact_recorded');
  }
  const completionProof=Object.freeze(Object.create(null));
  mocks.completed.mockImplementation(async(...args)=>{
    exactScope(args);if(args[7]!==completionProof)throw Error('Wrong synthetic completion proof');
    expect(await inspectRestoreMoveProgress(root,lease,operationId,plan,await progress())).toEqual({state:'exact_recorded',next:null});
    expect(await readdir(stage)).toEqual([]);
    const cachePath=join(hardened,'actual-api'),cacheHandles:FileHandle[]=[];
    try{assertPristineRestoreSdkCache(await captureRestoreRoot(await privateDirectory(cachePath,cachePath,cacheHandles)));}
    finally{await closeRotationHandles(cacheHandles);}
    return {live:{actual:await witness(join(hardened,'actual-server-data')),appState:await witness(join(hardened,'app-state')),legacy:await witness(join(hardened,'actual-api'))},
      preserved:{actual:await witness(join(old,'actual-server-data')),appState:await witness(join(old,'app-state')),legacy:await witness(join(old,'actual-api'))},
      stageEmpty:true,parentsSynced:true,sdkCache:'pristine-confirmed'};
  });
  await recordApprovedRestoreInstalled(...writer,completionProof);
  expect((await progress()).completion?.sdkCache).toBe('pristine-confirmed');
  expect(await inspectApprovedRestoreJournal(root,lease,journal)).toMatchObject({phase:'install-verified',installedData:'verified-under-lock',runtime:'not-started'});
  const transcript=await readApprovedInstalledRestoreTranscript(...scope,completionProof);
  expect(transcript.records).toHaveLength(22);
  expect(transcript.record).toEqual(transcript.records.at(-1));
  expect(transcript.installedRecordHash).toMatch(/^[a-f0-9]{64}$/u);
  expect(transcript.transcriptHash).toMatch(/^[a-f0-9]{64}$/u);
  await expect(readApprovedInstalledRestoreTranscript(...scope,{})).rejects.toThrow();
  await rejectLateJournalDrift(writer,mocks.authority,hardened);
}
