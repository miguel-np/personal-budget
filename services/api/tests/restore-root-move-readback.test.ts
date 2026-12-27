import { mkdir,readFile,rename,rm,utimes,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileHandle } from 'node:fs/promises';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { HARDENED_IMAGE,HARDENED_MARKER } from '../../../scripts/actual-runtime-provenance.js';
import { extractAndValidateBackup } from '../../../scripts/backup-bundle-validation.js';
import { buildPhysicalRestoreStage,syncPhysicalRestoreStage } from '../../../scripts/physical-restore-stage.js';
import { closeRotationHandles,fdPath,metadata,openMaintenanceParents,privateDirectory } from '../../../scripts/maintenance-rotation-files.js';
import { directoryIdentity,observeFixedRestoreRoots,physicalTreeWitness,restoreOperationNames,restoreRootNames,type RestorePhysicalTree,type RestoreRootKind,type RestorePreservedRoots,type RestoreStagedRoots } from '../../../scripts/restore-physical-roots.js';
import { assertRestoreTree,captureRestoreRoot } from '../../../scripts/restore-tree-witness.js';
import { fixture,roots,evidence } from './full-restore-fixture.js';

const operation='c0d3d5c1-c734-41aa-b098-0f76e3888c11';
type Movement={readonly action:'preserve'|'install';readonly root:RestoreRootKind;readonly source:RestorePhysicalTree;result:null|{destination:RestorePhysicalTree;sourceAbsent:true;parentsSynced:true}};
type Plan={preserved:RestorePreservedRoots;stage:RestoreStagedRoots};
const kinds=['actual','appState','legacy'] as const;
const stagedNames={actual:'staged-actual',appState:'staged-app',legacy:'staged-legacy'} as const;
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
async function ready(test:(args:{f:Awaited<ReturnType<typeof fixture>>;lease:unknown;plan:Plan;progress:{hardenedRootIdentity:ReturnType<typeof directoryIdentity>;preservedRootIdentity:ReturnType<typeof directoryIdentity>;moves:Movement[];completion:null|{live:RestorePreservedRoots;preserved:RestorePreservedRoots;stageEmpty:true;parentsSynced:true;sdkCache:'pristine-confirmed'}}})=>Promise<void>){
  const f=await fixture('installation');
  for(const name of Object.values(restoreRootNames))await mkdir(join(f.hardened,name),{mode:0o700});
  await writeFile(join(f.hardened,restoreRootNames.actual,HARDENED_MARKER),HARDENED_IMAGE+'\n',{mode:0o600});
  for(const kind of kinds)await writeFile(join(f.hardened,restoreRootNames[kind],'prior-'+kind),'old '+kind,{mode:0o600});
  await withActualRuntimeLockLease(f.root,async lease=>{
    const handles:FileHandle[]=[];
    try{
      const names=restoreOperationNames(operation),prior=await observeFixedRestoreRoots(f.root,lease,operation);
      const parents=await openMaintenanceParents(f.root,lease,handles);
      const path=join(f.hardened,names.stage);
      await mkdir(path,{mode:0o700});const scratch=await privateDirectory(path,path,handles);
      const key=await readFile(f.keyFile);
      let extracted:Awaited<ReturnType<typeof extractAndValidateBackup>>;
      try{extracted=await extractAndValidateBackup(f.root,f.archive,key,scratch.canonical,true);}finally{key.fill(0);}
      const staged=await buildPhysicalRestoreStage(f.root,lease,operation,scratch,extracted,f.manifestHash,prior);
      await rm(extracted.stage,{recursive:true});
      await syncPhysicalRestoreStage(f.root,lease,operation,scratch,prior,staged);
      const preservedPath=join(f.hardened,names.preserved);
      await mkdir(preservedPath,{mode:0o700});const preserved=await privateDirectory(preservedPath,preservedPath,handles);
      await parents.hardened.handle.sync();
      const plan={preserved:prior,stage:staged};
      const progress={hardenedRootIdentity:directoryIdentity(parents.hardened.info),preservedRootIdentity:directoryIdentity(preserved.info),moves:[] as Movement[],completion:null as null|{live:RestorePreservedRoots;preserved:RestorePreservedRoots;stageEmpty:true;parentsSynced:true;sdkCache:'pristine-confirmed'}};
      await test({f,lease,plan,progress});
    }finally{await closeRotationHandles(handles);}
  });
}
/** Test-local cooperating-owner rename rehearsal only. No production move
 * uses POSIX rename, which can overwrite an empty destination directory. */
async function fixtureRename(f:Awaited<ReturnType<typeof fixture>>,lease:unknown,move:Movement):Promise<RestorePhysicalTree>{
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(f.root,lease,handles),names=restoreOperationNames(operation);
    const stage=await privateDirectory(join(f.hardened,names.stage),join(f.hardened,names.stage),handles);
    const preserved=await privateDirectory(join(f.hardened,names.preserved),join(f.hardened,names.preserved),handles);
    const from=move.action==='preserve'?parents.hardened:stage,to=move.action==='preserve'?preserved:parents.hardened;
    const sourceName=move.action==='preserve'?restoreRootNames[move.root]:stagedNames[move.root],targetName=restoreRootNames[move.root];
    const source=await privateDirectory(join(fdPath(from.handle),sourceName),join(from.canonical,sourceName),handles);
    const before=await captureRestoreRoot(source);
    expect(physicalTreeWitness(before)).toEqual(move.source);
    expect(await metadata(join(fdPath(to.handle),targetName))).toBeNull();
    await rename(join(fdPath(from.handle),sourceName),join(fdPath(to.handle),targetName));
    const destination=await privateDirectory(join(fdPath(to.handle),targetName),join(to.canonical,targetName),handles);
    const after=await captureRestoreRoot(destination);
    assertRestoreTree(before,after,true); // root rename changes ctime; descendants stay exact.
    await from.handle.sync();await to.handle.sync();
    expect(await metadata(join(fdPath(from.handle),sourceName))).toBeNull();
    return physicalTreeWitness(after);
  }finally{await closeRotationHandles(handles);}
}
describe.skipIf(process.platform!=='linux')('read-only fixed full restore movement observations',()=>{
  it('distinguishes each pending before/after state and the exact six recorded moves without live authority',async()=>{
    await ready(async({f,lease,plan,progress})=>{
      const before=await evidence(f);
      const {inspectRestoreMoveProgress}=await import('../../../scripts/restore-root-move-readback.js');
      expect((await inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).state).toBe('exact_recorded');
      for(const action of ['preserve','install'] as const)for(const kind of kinds){
        const move:Movement={action,root:kind,source:action==='preserve'?plan.preserved[kind]:plan.stage[kind],result:null};
        progress.moves.push(move);
        expect((await inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).state).toBe('pending_before');
        const destination=await fixtureRename(f,lease,move);
        expect((await inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).state).toBe('pending_after_unverified');
        move.result={destination,sourceAbsent:true,parentsSynced:true};
        expect((await inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).state).toBe('exact_recorded');
      }
      const result=await inspectRestoreMoveProgress(f.root,lease,operation,plan,progress);
      expect(result.next).toBeNull();
      const completed=(action:'preserve'|'install'):RestorePreservedRoots=>Object.fromEntries(progress.moves
        .filter(move=>move.action===action).map(move=>[move.root,move.result!.destination])) as unknown as RestorePreservedRoots;
      progress.completion={live:completed('install'),preserved:completed('preserve'),stageEmpty:true,parentsSynced:true,sdkCache:'pristine-confirmed'};
      expect((await inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).state).toBe('exact_recorded');
      for(const kind of kinds)expect(await readFile(join(f.hardened,restoreOperationNames(operation).preserved,restoreRootNames[kind],'prior-'+kind),'utf8')).toBe('old '+kind);
      expect(await readFile(join(f.hardened,restoreRootNames.actual,'nested','binary'))).toEqual(Buffer.from([0,1,2,255]));
      expect(await evidence(f)).toEqual(before);
    });
  });
  it('binds a read-only before/after observation to the exact pending intent and descendant identities',async()=>{
    await ready(async({f,lease,plan,progress})=>{
      const {observeRestoreMoveBefore,recheckObservedRestoreMoveBefore,observeRestoreMoveAfter,recheckObservedRestoreMoveAfter,releaseRestoreMoveObservation}
        =await import('../../../scripts/restore-root-move-observation.js');
      const observed=await observeRestoreMoveBefore(f.root,lease,operation,plan,progress);
      const move:Movement={action:'preserve',root:'actual',source:plan.preserved.actual,result:null};
      try{
        expect(await recheckObservedRestoreMoveBefore(f.root,lease,observed,progress)).toEqual({action:'preserve',root:'actual',source:move.source,
          hardenedRootIdentity:progress.hardenedRootIdentity,preservedRootIdentity:progress.preservedRootIdentity});
        await expect(recheckObservedRestoreMoveBefore(f.root,lease,{...observed},progress)).rejects.toThrow();
        await expect(recheckObservedRestoreMoveBefore(f.root,{},observed,progress)).rejects.toThrow();
        await expect(observeRestoreMoveAfter(f.root,lease,observed,progress)).rejects.toThrow();
      }finally{await releaseRestoreMoveObservation(f.root,lease,observed);}
      await expect(recheckObservedRestoreMoveBefore(f.root,lease,observed,progress)).rejects.toThrow();
      const next=await observeRestoreMoveBefore(f.root,lease,operation,plan,progress);
      try{
        progress.moves.push(move);
        await recheckObservedRestoreMoveBefore(f.root,lease,next,progress);
        const destination=await fixtureRename(f,lease,move);
        expect(await observeRestoreMoveAfter(f.root,lease,next,progress)).toEqual(destination);
        // Observation cannot claim parent fsync or confer actual move authority.
        await expect(observeRestoreMoveAfter(f.root,lease,next,progress)).rejects.toThrow();
        expect(await recheckObservedRestoreMoveAfter(f.root,lease,next,progress)).toEqual(destination);
        const path=join(f.hardened,restoreOperationNames(operation).preserved,restoreRootNames.actual,'prior-actual');
        const bytes=await readFile(path);await writeFile(path,bytes);
        await expect(recheckObservedRestoreMoveAfter(f.root,lease,next,progress)).rejects.toThrow();
        await expect(recheckObservedRestoreMoveAfter(f.root,lease,next,progress)).rejects.toThrow();
      }finally{await releaseRestoreMoveObservation(f.root,lease,next);}
    });
  });
  it('does not accept an unrecorded moved tree with same content but replaced descendant',async()=>{
    await ready(async({f,lease,plan,progress})=>{
      const {observeRestoreMoveBefore,observeRestoreMoveAfter,releaseRestoreMoveObservation}
        =await import('../../../scripts/restore-root-move-observation.js');
      const {inspectRestoreMoveProgress}=await import('../../../scripts/restore-root-move-readback.js');
      const observed=await observeRestoreMoveBefore(f.root,lease,operation,plan,progress);
      try{
        const move:Movement={action:'preserve',root:'actual',source:plan.preserved.actual,result:null};
        progress.moves.push(move);
        await fixtureRename(f,lease,move);
        const path=join(f.hardened,restoreOperationNames(operation).preserved,restoreRootNames.actual,'prior-actual');
        const bytes=await readFile(path);await rm(path);await writeFile(path,bytes,{mode:0o600});
        expect((await inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).state).toBe('pending_after_unverified');
        await expect(observeRestoreMoveAfter(f.root,lease,observed,progress)).rejects.toThrow();
        expect(await readFile(path)).toEqual(bytes);
      }finally{await releaseRestoreMoveObservation(f.root,lease,observed);}
    });
  });
  it('allows only the moved root ctime change, not unrelated root metadata drift',async()=>{
    await ready(async({f,lease,plan,progress})=>{
      const {observeRestoreMoveBefore,observeRestoreMoveAfter,releaseRestoreMoveObservation}
        =await import('../../../scripts/restore-root-move-observation.js');
      const observed=await observeRestoreMoveBefore(f.root,lease,operation,plan,progress);
      try{
        const move:Movement={action:'preserve',root:'actual',source:plan.preserved.actual,result:null};
        progress.moves.push(move);
        await fixtureRename(f,lease,move);
        const path=join(f.hardened,restoreOperationNames(operation).preserved,restoreRootNames.actual);
        await utimes(path,new Date('2020-01-01'),new Date('2020-01-01'));
        await expect(observeRestoreMoveAfter(f.root,lease,observed,progress)).rejects.toThrow();
      }finally{await releaseRestoreMoveObservation(f.root,lease,observed);}
    });
  });
  it('rejects a matching but non-pristine replacement SDK cache witness',async()=>{
    await ready(async({f,lease,plan,progress})=>{
      const {inspectRestoreMoveProgress}=await import('../../../scripts/restore-root-move-readback.js');
      const legacy=join(f.hardened,restoreOperationNames(operation).stage,'staged-legacy'),handles:FileHandle[]=[];
      await mkdir(join(legacy,'old-sdk-budget'),{mode:0o700});
      await writeFile(join(legacy,'old-sdk-budget','metadata.json'),'synthetic stale SDK metadata',{mode:0o600});
      try{
        const witness=physicalTreeWitness(await captureRestoreRoot(await privateDirectory(legacy,legacy,handles)));
        const forgedPlan={...plan,stage:{...plan.stage,legacy:witness}};
        await expect(inspectRestoreMoveProgress(f.root,lease,operation,forgedPlan,progress)).rejects.toThrow();
        expect(await readFile(join(legacy,'old-sdk-budget','metadata.json'),'utf8')).toBe('synthetic stale SDK metadata');
      }finally{await closeRotationHandles(handles);}
    });
  });
  it('rejects foreign destination, out-of-order move and physical ABA after a recorded result',async()=>{
    await ready(async({f,lease,plan,progress})=>{
      const {inspectRestoreMoveProgress}=await import('../../../scripts/restore-root-move-readback.js');
      progress.moves.push({action:'install',root:'actual',source:plan.stage.actual,result:null});
      await expect(inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).rejects.toThrow();
      progress.moves.length=0;
      const move:Movement={action:'preserve',root:'actual',source:plan.preserved.actual,result:null};
      progress.moves.push(move);
      const preserved=join(f.hardened,restoreOperationNames(operation).preserved,restoreRootNames.actual);
      await mkdir(preserved,{mode:0o700});
      await expect(inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).rejects.toThrow();
      await rm(preserved,{recursive:true});
      move.result={destination:await fixtureRename(f,lease,move),sourceAbsent:true,parentsSynced:true};
      const file=join(preserved,'prior-actual'),bytes=await readFile(file);await writeFile(file,bytes);
      await expect(inspectRestoreMoveProgress(f.root,lease,operation,plan,progress)).rejects.toThrow();
      expect(await readFile(file)).toEqual(bytes);
    });
  });
});
