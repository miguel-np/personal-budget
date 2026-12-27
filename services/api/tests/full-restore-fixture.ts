import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, symlink, writeFile, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import { resolveApprovedRuntimeForHost } from '../../../scripts/actual-runtime-preflight.js';
import { HARDENED_IMAGE, HARDENED_MARKER, type HardenedRuntimeIdentity } from '../../../scripts/actual-runtime-provenance.js';
import { checksumSidecarContents, type BackupManifest } from '../../../scripts/backup-restore.js';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';

export const execute = promisify(execFile);
export const roots: string[] = [];
export const archiveName = 'personal-budget-20261226T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c03.tar.gz.enc';
export const context = { bootId:'bc5a01d0-77ec-49d5-8223-a35624e19b3b', contextHash:'a'.repeat(64) };
export const date = '2026-12-26T12:00:00.000Z';
export const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const partition = 'a'.repeat(64);
async function fixtureRoot(rotation: boolean) {
  const root=await mkdtemp(join(tmpdir(),rotation?'pb-maintenance-rotation-':'pb-full-restore-preflight-'));roots.push(root);
  return root;
}
async function rotationMarker(hardened:string,rotation:boolean) {
  if(rotation) await writeFile(join(hardened,'.maintenance-rotation-fixture'),'personal-budget-synthetic-rotation-v1\n',{mode:0o600});
}
async function fixtureManifest(manifest:BackupManifest,kind:string,state:string,actual:string) {
  if(kind==='installation')return addInstallationFixture(manifest,state,actual);
  if(kind==='installation-legacy')return addLegacyInstallationFixture(await addInstallationFixture(manifest,state,actual),state);
  return kind==='legacy'?{...manifest,schemaVersion:3,actualServerData:{root:'actual-server-data'}}:manifest;
}
async function addInstallationFixture(manifest:BackupManifest,state:string,actual:string):Promise<BackupManifest>{
    const second='b'.repeat(64),secondDir=join(state,'budgets',second);
    await mkdir(join(secondDir,'documents'),{recursive:true,mode:0o700});
    await writeFile(join(secondDir,'.personal-budget-context.json'),JSON.stringify({version:1,budgetKey:second}),{mode:0o600});
    const inbox=Buffer.from(JSON.stringify({version:1,salt:'a'.repeat(64),entries:[
      {id:'c0d3d5c1-c734-41aa-b098-0f76e3888c11',folderId:'b'.repeat(64),name:'synthetic.csv',format:'csv',size:10,digest:'c'.repeat(64),status:'prepared',needsReview:false,previewHash:'d'.repeat(64)},
      {id:'c0d3d5c1-c734-41aa-b098-0f76e3888c12',folderId:'b'.repeat(64),name:'synthetic-imported.csv',format:'csv',size:10,digest:'e'.repeat(64),status:'imported',needsReview:false,previewHash:'f'.repeat(64)}
    ]}));
    await writeFile(join(secondDir,'statement-inbox.json'),inbox,{mode:0o600});
    const original=manifest.personalBudgetState;

    await mkdir(join(actual,'nested'),{mode:0o700});
    await writeFile(join(actual,'nested','binary'),Buffer.from([0,1,2,255]),{mode:0o600});
    await writeFile(join(actual,'nested','empty'),'',{mode:0o600});
    return {...manifest,personalBudgetState:{...original,budgets:[...original.budgets!,{key:second,directory:'budgets/'+second,
      files:[{name:'statement-inbox.json',sizeBytes:inbox.length,sha256:hash(inbox)}],documents:{directory:'documents',files:[]}}],legacyOwnerBudgetKey:partition}};
}
async function addLegacyInstallationFixture(manifest:BackupManifest,state:string):Promise<BackupManifest>{
  const legacy=join(state,'legacy'),preferences=Buffer.from(JSON.stringify({theme:'light'}));
  const documentId='c0d3d5c1-c734-41aa-b098-0f76e3888c13',fileName=documentId+'.pdf',document=Buffer.from('%PDF-1.4\nSelected synthetic legacy document\n');
  const index=Buffer.from(JSON.stringify({version:1,documents:[{id:documentId,fileName,displayName:'Selected legacy document',
    mediaType:'application/pdf',sizeBytes:document.length,sha256:hash(document),addedAt:date,links:[]}]}));
  await writeFile(join(legacy,'app-preferences.json'),preferences,{mode:0o600});
  await writeFile(join(legacy,'documents-index.json'),index,{mode:0o600});
  await writeFile(join(legacy,'documents',fileName),document,{mode:0o600});
  return {...manifest,personalBudgetState:{...manifest.personalBudgetState,legacy:{directory:'legacy',files:[
    {name:'app-preferences.json',sizeBytes:preferences.length,sha256:hash(preferences)},
    {name:'documents-index.json',sizeBytes:index.length,sha256:hash(index)}],documents:{directory:'documents',files:[{fileName,sizeBytes:document.length,sha256:hash(document)}]}}}};
}
export async function fixture(kind = 'good', rotation = false) {
  const root=await fixtureRoot(rotation);
  const hardened=join(root,'.local','hardened'),backups=join(hardened,'backups');
  await mkdir(backups,{recursive:true,mode:0o700});
  await mkdir(join(root,'infrastructure','actual'),{recursive:true,mode:0o700});
  for(const name of ['compose.yaml','infrastructure/actual/approved-runtime.json']) {
    await writeFile(join(root,name),await readFile(resolve(name)),{mode:0o600});
  }
  await writeFile(join(hardened,'.full-restore-preflight-fixture'),'personal-budget-synthetic-full-restore-preflight-v1\n',{mode:0o600});
  await rotationMarker(hardened,rotation);
  const contextFile=join(hardened,'.full-restore-preflight-context.json');
  await writeFile(contextFile,JSON.stringify(context),{mode:0o600});
  const runtime=(await resolveApprovedRuntimeForHost(root)).identity;
  const source=join(root,'fixture-source'),bundle=join(source,'personal-budget-backup');
  const actual=join(bundle,'actual-server-data'),state=join(bundle,'personal-budget-state');
  const budget=join(state,'budgets',partition),legacy=join(state,'legacy');
  await mkdir(actual,{recursive:true,mode:0o700});
  await mkdir(join(budget,'documents'),{recursive:true,mode:0o700});
  await mkdir(join(legacy,'documents'),{recursive:true,mode:0o700});
  await writeFile(join(actual,HARDENED_MARKER),HARDENED_IMAGE+'\n',{mode:0o600});
  await writeFile(join(actual,'synthetic-volume'),'private synthetic fixture only',{mode:0o600});
  await writeFile(join(budget,'.personal-budget-context.json'),JSON.stringify({version:1,budgetKey:partition}),{mode:0o600});
  const preferences=Buffer.from(JSON.stringify({theme:'dark'}));
  await writeFile(join(budget,'app-preferences.json'),preferences,{mode:0o600});
  const documentId='c0d3d5c1-c734-41aa-b098-0f76e3888c09',fileName=documentId+'.pdf';
  const document=Buffer.from('%PDF-1.4\nSynthetic fixture only\n');
  const index=Buffer.from(JSON.stringify({version:1,documents:[{id:documentId,fileName,displayName:'Synthetic document',
    mediaType:'application/pdf',sizeBytes:document.length,sha256:hash(document),addedAt:date,links:[]}]}));
  await writeFile(join(budget,'documents-index.json'),index,{mode:0o600});
  await writeFile(join(budget,'documents',fileName),kind==='document-hash'?Buffer.concat([document.subarray(0,-1),Buffer.from('x')]):document,{mode:0o600});
  const sourceIdentity:HardenedRuntimeIdentity={...runtime,
    ...(kind==='image'?{imageId:'sha256:'+'f'.repeat(64)}:{}),
    ...(kind==='platform'?{platform:runtime.platform==='linux/amd64'?'linux/arm64':'linux/amd64'}:{})};
  const manifest:BackupManifest={format:'personal-budget-backup',schemaVersion:4,createdAt:date,
    actualServerData:{root:'actual-server-data',runtime:sourceIdentity},personalBudgetState:{root:'personal-budget-state',
      legacy:{directory:'legacy',files:[],documents:{directory:'documents',files:[]}},budgets:[{key:partition,directory:'budgets/'+partition,
        files:[{name:'app-preferences.json',sizeBytes:preferences.length,sha256:kind==='manifest-hash'?'f'.repeat(64):hash(preferences)},{name:'documents-index.json',sizeBytes:index.length,sha256:hash(index)}],documents:{directory:'documents',files:[{fileName,sizeBytes:document.length,sha256:hash(document)}]}}],
      legacyOwnerBudgetKey:null},exclusions:[]};
  const actualManifest=await fixtureManifest(manifest,kind,state,actual);
  await writeFile(join(bundle,'backup-manifest.json'),JSON.stringify(actualManifest,null,2)+'\n',{mode:0o600});
  if(kind==='symlink')await symlink('/tmp',join(actual,'unsafe-link'));
  if(kind==='readonly-dir'){
    const blocked=join(actual,'blocked');await mkdir(blocked,{mode:0o700});
    await writeFile(join(blocked,'file'),'synthetic',{mode:0o600});await chmod(blocked,0o500);
  }
  if(kind==='expanded'||kind==='raw-expanded'){await writeFile(join(actual,'oversized-sparse'),'',{mode:0o600});await truncate(join(actual,'oversized-sparse'),129*1024*1024);}
  const tar=join(source,'fixture.tar.gz');
  await execute('tar',[...(kind==='raw-expanded'?[]:['--sparse']),'-czf',tar,'-C',source,'personal-budget-backup']);
  if(kind==='readonly-dir')await chmod(join(actual,'blocked'),0o700);
  const archive=join(backups,archiveName),keyFile=join(hardened,'backup-key.bin');
  const key=randomBytes(32);
  await encryptBackupFile(tar,archive,key);
  const ciphertext=await readFile(archive),digest=hash(ciphertext);
  await writeFile(archive+'.sha256',checksumSidecarContents(archiveName,digest),{mode:0o600});
  await writeFile(keyFile,kind==='wrong-key'?randomBytes(32):key,{mode:0o600});key.fill(0);
  if(kind==='bad-sidecar')await writeFile(archive+'.sha256',checksumSidecarContents(archiveName,digest).trim()+' extra\n');
  if(kind==='tamper'||kind==='tamper-rehash'){
    const bad=Buffer.from(ciphertext);bad[30]=bad[30]!^1;await writeFile(archive,bad);
    if(kind==='tamper-rehash')await writeFile(archive+'.sha256',checksumSidecarContents(archiveName,hash(bad)));
  }
  return {root,hardened,backups,archive,keyFile,contextFile, runtime, manifestHash:hash(Buffer.from(JSON.stringify(actualManifest,null,2)+'\n'))};
}
export async function evidence(f:Awaited<ReturnType<typeof fixture>>){
  return Promise.all([f.archive,f.archive+'.sha256',f.keyFile,f.contextFile].map(path=>readFile(path)));
}
export async function noScratch(f:Awaited<ReturnType<typeof fixture>>){
  const names=await readdir(f.hardened);
  expect(names.filter(name=>name.startsWith('.full-restore-review-'))).toEqual([]);
  expect(names).not.toContain('actual-server-data');expect(names).not.toContain('app-state');
}
