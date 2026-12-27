import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, statfs, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createAppStateRestoreService } from './actual-backup-state-restore.js';
import type { ExtractedBackupBundle } from './backup-bundle-validation.js';
import { MAX_STATE_FILE_BYTES, migrateStatementInboxForRestore, type BackupManifest } from './backup-restore.js';
import { assertHardenedDataDirectory } from './actual-runtime-provenance.js';
import { closeRotationHandles, fdPath, metadata, openMaintenanceParents, privateDirectory, sameFile, verifyDirectory, verifyRotationScope, type PrivateDirectory } from './maintenance-rotation-files.js';
import { assertRestoreTree, captureRestoreTree, type RestoreTree } from './restore-tree-witness.js';
import { assertPristineRestoreSdkCache } from './restore-sdk-cache-policy.js';
import { restoreOperationNames } from './restore-physical-roots.js';

const unavailable=()=>Error('Private staged restore image could not be verified. Preserve the encrypted copies and original key.');
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const isMissing=(error:unknown)=>Boolean(error&&typeof error==='object'&&'code' in error&&error.code==='ENOENT');

async function expectedBudgetImage(source:string,tree:RestoreTree,manifest:BackupManifest):Promise<RestoreTree>{
  const expected=new Map(tree);
  for(const partition of manifest.personalBudgetState.budgets!){
    const inbox=partition.files.find(file=>file.name==='statement-inbox.json');
    if(!inbox)continue;
    const relative=partition.key+'/statement-inbox.json',original=tree.get(relative);
    if(!original||original.type!=='file'||original.digest!==inbox.sha256||original.size!==BigInt(inbox.sizeBytes)||
      original.size>BigInt(MAX_STATE_FILE_BYTES))throw unavailable();
    const path=join(source,relative);
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      if(!sameFile(original.stat,await file.stat({bigint:true}))||await realpath(fdPath(file))!==path)throw unavailable();
      const bytes=await file.readFile();
      if(digest(bytes)!==original.digest||!sameFile(original.stat,await file.stat({bigint:true}))||
        !sameFile(original.stat,await lstat(path,{bigint:true})))throw unavailable();
      const migrated=Buffer.from(JSON.stringify(migrateStatementInboxForRestore(JSON.parse(bytes.toString('utf8')) as unknown),null,2)+'\n');
      expected.set(relative,{...original,digest:digest(migrated),size:BigInt(migrated.length)});
    }finally{await file.close();}
  }
  return expected;
}
function treeSize(tree:RestoreTree):bigint{
  return [...tree.values()].reduce((total,entry)=>total+entry.size,0n);
}
async function assertOwnerMarker(app:string,manifest:BackupManifest):Promise<void>{
  const path=join(app,'.legacy-state-owner.json'),owner=manifest.personalBudgetState.legacyOwnerBudgetKey??null;
  if(owner===null){if(await metadata(path))throw unavailable();return;}
  const bytes=Buffer.from(JSON.stringify({version:1,budgetKey:owner})+'\n');
  const info=await lstat(path,{bigint:true});
  if(!info.isFile()||info.nlink!==1n||info.size!==BigInt(bytes.length))throw unavailable();
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(!sameFile(info,await file.stat({bigint:true}))||await realpath(fdPath(file))!==path||
      !(await file.readFile()).equals(bytes)||!sameFile(info,await file.stat({bigint:true}))||
      !sameFile(info,await lstat(path,{bigint:true})))throw unavailable();
  }finally{await file.close();}
}
async function assertRawManifest(bundle:string,expected:string):Promise<void>{
  const path=join(bundle,'backup-manifest.json'),before=await lstat(path,{bigint:true});
  if(!before.isFile()||before.nlink!==1n||before.size<=0n||before.size>BigInt(Number.MAX_SAFE_INTEGER))throw unavailable();
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(!sameFile(before,await file.stat({bigint:true}))||await realpath(fdPath(file))!==path)throw unavailable();
    const hash=createHash('sha256');let size=0n;
    for await(const chunk of file.createReadStream({start:0,autoClose:false})){
      size+=BigInt(chunk.length);if(size>before.size)throw unavailable();hash.update(chunk);
    }
    if(size!==before.size||hash.digest('hex')!==expected||!sameFile(before,await file.stat({bigint:true}))||
      !sameFile(before,await lstat(path,{bigint:true})))throw unavailable();
  }finally{await file.close();}
}
async function safeDirectory(path:string):Promise<void>{
  const info=await lstat(path);
  if(!info.isDirectory()||info.isSymbolicLink()||await realpath(path)!==path)throw unavailable();
}

/** Private transformation only. Caller owns the freshly authenticated
 * extraction and must prove lease/source/safety authority independently.
 * No live path, restart, removal or install permission is returned. */
export async function verifyCanonicalRestoreStage(root:string,lease:unknown,scratch:PrivateDirectory,extracted:ExtractedBackupBundle,authenticated:boolean,manifestHash:string,operationId?:string):Promise<void>{
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles);
    await verifyRotationScope(root,lease,parents,[scratch]);
    const ownName=operationId===undefined?/^\.full-restore-review-[A-Za-z0-9]{6}$/u.test(basename(scratch.canonical)):
      basename(scratch.canonical)===restoreOperationNames(operationId).stage;
    if(dirname(scratch.canonical)!==parents.hardened.canonical||!ownName||
      dirname(extracted.stage)!==scratch.canonical||!/^\.personal-budget-restore-stage-[A-Za-z0-9]{6}$/u.test(basename(extracted.stage))||
      extracted.bundle!==join(extracted.stage,'personal-budget-backup')||extracted.manifest.schemaVersion!==4)throw unavailable();
    const stage=await privateDirectory(join(fdPath(scratch.handle),basename(extracted.stage)),extracted.stage,handles);
    await assertRawManifest(extracted.bundle,manifestHash);
    const actual=join(scratch.canonical,'staged-actual'),app=join(scratch.canonical,'staged-app'),legacy=join(scratch.canonical,'staged-legacy');
    for(const path of [actual,app,legacy])if(await metadata(path))throw unavailable();
    const raw=join(extracted.bundle,'actual-server-data'),state=join(extracted.bundle,'personal-budget-state');
    const capture=(path:string)=>captureRestoreTree(scratch,path,authenticated);
    const expectedActual=await capture(raw);
    const rawBudgets=await capture(join(state,'budgets')),expectedLegacy=await capture(join(state,'legacy'));
    const expectedBudgets=await expectedBudgetImage(join(state,'budgets'),rawBudgets,extracted.manifest);
    const space=await statfs(fdPath(scratch.handle),{bigint:true});
    const reserve=treeSize(expectedBudgets)+treeSize(expectedLegacy)+treeSize(rawBudgets)+
      65_536n*BigInt(expectedBudgets.size+expectedLegacy.size)+16n*1024n*1024n;
    if(space.bavail*space.bsize<reserve)throw unavailable();
    await verifyDirectory(stage);await verifyRotationScope(root,lease,parents,[scratch]);
    await rename(raw,actual);
    await assertHardenedDataDirectory(actual,false);
    assertRestoreTree(expectedActual,await capture(actual),true);
    await mkdir(app,{mode:0o700});await mkdir(legacy,{mode:0o700});
    const service=createAppStateRestoreService({appDataDir:app,legacyDataDir:legacy,appStateRoot:'personal-budget-state',
      assertDirectory:safeDirectory,isMissing});
    await service.installAppState(extracted.bundle,extracted.manifest);
    assertRestoreTree(expectedBudgets,await capture(join(app,'budgets')),false);
    const stagedLegacy=await capture(legacy);
    assertRestoreTree(expectedLegacy,stagedLegacy,false);
    assertPristineRestoreSdkCache(stagedLegacy);
    await assertOwnerMarker(app,extracted.manifest);
    const application=await capture(app);
    const expectedNames=new Set([...expectedBudgets.keys()].map(name=>'budgets'+(name?'/'+name:'')));
    expectedNames.add('');
    if(extracted.manifest.personalBudgetState.legacyOwnerBudgetKey)expectedNames.add('.legacy-state-owner.json');
    if(application.size!==expectedNames.size||[...application.keys()].some(name=>!expectedNames.has(name)))throw unavailable();
    assertRestoreTree(expectedActual,await capture(actual),true);
    await assertRawManifest(extracted.bundle,manifestHash);
    await verifyDirectory(stage);await verifyRotationScope(root,lease,parents,[scratch]);
  }finally{await closeRotationHandles(handles);}
}
