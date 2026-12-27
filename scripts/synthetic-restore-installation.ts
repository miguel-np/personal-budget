import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createAppStateRestoreService } from './actual-backup-state-restore.js';
import { type ExtractedBackupBundle } from './backup-bundle-validation.js';
import { migrateStatementInboxForRestore, type BackupManifest } from './backup-restore.js';
import { assertHardenedDataDirectory } from './actual-runtime-provenance.js';
import { closeRotationHandles, fdPath, openMaintenanceParents, openPrivateFile, privateDirectory, readPrivateBytes, verifyRotationScope, type PrivateDirectory } from './maintenance-rotation-files.js';
import { assertRestoreTree, captureRestoreTree, type RestoreTree } from './restore-tree-witness.js';

const unavailable=()=>Error('Synthetic restore staging integrity could not be established.');
const priorKey='f'.repeat(64),legacyExtra='unmanaged-sdk-cache',appExtra='unmanaged-app-root';
const sentinel=Buffer.from('prior synthetic state\n');
const oldMarker=Buffer.from(JSON.stringify({version:1,budgetKey:priorKey})+'\n');
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
export interface SyntheticRestoreInstallationWitness {
  readonly scope:'synthetic_private_staging_only';readonly actualBytes:'verified';
  readonly applicationState:'verified';readonly previousSyntheticState:'preserved';
  readonly safetyArchive:'not_created';readonly runtime:'not_started';
}
async function assertFixture(root:string,lease:unknown,scratch:PrivateDirectory,extracted:ExtractedBackupBundle,handles:FileHandle[]){
  if(process.platform!=='linux'||dirname(root)!==await realpath(tmpdir())||!/^pb-full-restore-preflight-[A-Za-z0-9]{6}$/u.test(basename(root)))throw unavailable();
  const fixtureRoot=await privateDirectory(root,root,handles);
  const parents=await openMaintenanceParents(root,lease,handles);
  const marker=await openPrivateFile(join(fdPath(parents.hardened.handle),'.full-restore-preflight-fixture'),128n,handles);
  if((await readPrivateBytes(marker)).toString('utf8')!=='personal-budget-synthetic-full-restore-preflight-v1\n')throw unavailable();
  if(dirname(scratch.canonical)!==parents.hardened.canonical||!/^\.full-restore-review-[A-Za-z0-9]{6}$/u.test(basename(scratch.canonical)))throw unavailable();
  if(dirname(extracted.stage)!==scratch.canonical||!/^\.personal-budget-restore-stage-[A-Za-z0-9]{6}$/u.test(basename(extracted.stage))||
    extracted.bundle!==join(extracted.stage,'personal-budget-backup')||extracted.manifest.schemaVersion!==4)throw unavailable();
  await verifyRotationScope(root,lease,parents,[fixtureRoot,scratch]);
  return async()=>{await verifyRotationScope(root,lease,parents,[fixtureRoot,scratch]);};
}
function without(tree:RestoreTree,name:string):RestoreTree{
  const result=new Map(tree);if(!result.delete(name))throw unavailable();return result;
}
async function expectedBudgets(scratch:PrivateDirectory,source:string,manifest:BackupManifest):Promise<RestoreTree>{
  const expected=new Map(await captureRestoreTree(scratch,source));
  for(const partition of manifest.personalBudgetState.budgets!){
    const entry=partition.files.find(file=>file.name==='statement-inbox.json');
    if(!entry)continue;
    const relative=partition.key+'/statement-inbox.json',original=expected.get(relative);
    const bytes=await readFile(join(source,relative));
    if(!original||original.type!=='file'||original.digest!==hash(bytes)||entry.sha256!==original.digest)throw unavailable();
    const migrated=Buffer.from(JSON.stringify(migrateStatementInboxForRestore(JSON.parse(bytes.toString('utf8')) as unknown),null,2)+'\n');
    expected.set(relative,{...original,digest:hash(migrated),size:BigInt(migrated.length)});
  }
  return expected;
}
async function oldApplicationFixture(app:string,legacy:string):Promise<void>{
  const partition=join(app,'budgets',priorKey);
  await mkdir(join(partition,'documents'),{recursive:true,mode:0o700});
  await mkdir(join(legacy,'documents'),{recursive:true,mode:0o700});
  for(const path of [join(partition,'app-preferences.json'),join(legacy,'app-preferences.json'),join(legacy,legacyExtra),join(app,appExtra)])
    await writeFile(path,sentinel,{flag:'wx',mode:0o600});
  for(const path of [join(app,'.legacy-state-owner.json'),join(partition,'.personal-budget-context.json')])
    await writeFile(path,oldMarker,{flag:'wx',mode:0o600});
}
async function assertBytes(path:string,expected:Buffer):Promise<void>{
  const info=await lstat(path);
  if(!info.isFile()||info.isSymbolicLink()||info.size!==expected.length||!(await readFile(path)).equals(expected))throw unavailable();
}
async function assertOwnerMarker(app:string,manifest:BackupManifest):Promise<void>{
  const owner=manifest.personalBudgetState.legacyOwnerBudgetKey??null;
  const path=join(app,'.legacy-state-owner.json');
  if(owner===null){
    const exists=await lstat(path).then(()=>true,error=>{if(error?.code==='ENOENT')return false;throw error;});
    if(exists)throw unavailable();
  }else await assertBytes(path,Buffer.from(JSON.stringify({version:1,budgetKey:owner})+'\n'));
}
async function verifySyntheticApp(scratch:PrivateDirectory,extracted:ExtractedBackupBundle):Promise<void>{
  const app=join(scratch.canonical,'installed-app'),legacy=join(scratch.canonical,'installed-legacy'),safety=join(scratch.canonical,'previous-app');
  const source=join(extracted.bundle,'personal-budget-state');
  const service=createAppStateRestoreService({appDataDir:app,legacyDataDir:legacy,appStateRoot:'personal-budget-state',
    assertDirectory:async path=>{const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink())throw unavailable();},
    isMissing:error=>Boolean(error&&typeof error==='object'&&'code' in error&&error.code==='ENOENT')});
  await oldApplicationFixture(app,legacy);
  const expected=await expectedBudgets(scratch,join(source,'budgets'),extracted.manifest);
  const expectedLegacy=await captureRestoreTree(scratch,join(source,'legacy'));
  const priorBudgets=await captureRestoreTree(scratch,join(app,'budgets'));
  const priorLegacy=without(await captureRestoreTree(scratch,legacy),legacyExtra);
  await service.snapshotAppState(safety);
  const verifyPrevious=async()=>{
    assertRestoreTree(priorBudgets,await captureRestoreTree(scratch,join(safety,'budgets')),false);
    assertRestoreTree(priorLegacy,await captureRestoreTree(scratch,join(safety,'legacy')),false);
    await assertBytes(join(safety,'.legacy-state-owner.json'),oldMarker);
  };
  await verifyPrevious();
  await service.installAppState(extracted.bundle,extracted.manifest);
  assertRestoreTree(expected,await captureRestoreTree(scratch,join(app,'budgets')),false);
  assertRestoreTree(expectedLegacy,without(await captureRestoreTree(scratch,legacy),legacyExtra),false);
  await assertOwnerMarker(app,extracted.manifest);
  await assertBytes(join(legacy,legacyExtra),sentinel);await assertBytes(join(app,appExtra),sentinel);
  await verifyPrevious();
}
async function verifySyntheticActual(scratch:PrivateDirectory,extracted:ExtractedBackupBundle):Promise<void>{
  const source=join(extracted.bundle,'actual-server-data'),target=join(scratch.canonical,'installed-actual'),prior=join(scratch.canonical,'previous-actual');
  const expected=await captureRestoreTree(scratch,source);
  await mkdir(target,{mode:0o700});await writeFile(join(target,'prior-synthetic-file'),sentinel,{flag:'wx',mode:0o600});
  const old=await captureRestoreTree(scratch,target);
  await rename(target,prior);
  await rename(source,target);
  assertRestoreTree(expected,await captureRestoreTree(scratch,target),true);
  assertRestoreTree(old,await captureRestoreTree(scratch,prior),true);
  await assertHardenedDataDirectory(target,false);
}
/** Only the existing authenticated synthetic preview's private scratch may be
 * rehearsed. No real directory, container, safety-copy publication or API is used. */
export async function verifySyntheticStagedInstallation(root:string,lease:unknown,scratch:PrivateDirectory,extracted:ExtractedBackupBundle):Promise<SyntheticRestoreInstallationWitness>{
  const handles:FileHandle[]=[];
  try{
    const assertScope=await assertFixture(root,lease,scratch,extracted,handles);
    await verifySyntheticActual(scratch,extracted);
    await assertScope();
    await verifySyntheticApp(scratch,extracted);
    await assertScope();
    return Object.freeze({scope:'synthetic_private_staging_only',actualBytes:'verified',applicationState:'verified',
      previousSyntheticState:'preserved',safetyArchive:'not_created',runtime:'not_started'});
  }finally{await closeRotationHandles(handles);}
}
