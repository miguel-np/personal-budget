import { createHash,randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat,readFile,readdir,writeFile } from 'node:fs/promises';
import { dirname,join,resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { assertPublishedAcceptanceRoot } from './hardened-candidate-fixture.js';
import { assertFreshInitializationComplete } from './actual-fresh-initialization.js';
import { assertApprovedRuntime,assertRuntimeContainer,readApprovedLocalConfig } from './actual-runtime-preflight.js';
import { inspectRuntimeOwnerPresence } from './actual-runtime-lock.mjs';
import { launchApprovedOwnedRuntime } from './maintenance-approved-parent.mjs';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { checksumSidecarContents } from './backup-restore.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
await assertPublishedAcceptanceRoot(root);
// The workflow's fixed synthetic credential only authorizes the disposable
// runner fixture. This separate genuinely fresh installation uses the private
// generated credential in its existing .env, never the older fixture secret.
delete process.env.ACTUAL_SERVER_PASSWORD;
// This fresh, creation-only launcher must not opt its production SDK child
// into the separate test-only restore transport.
delete process.env.PB_PUBLISHED_ACCEPTANCE;
const config=await readApprovedLocalConfig(root);
await assertFreshInitializationComplete(root,config);
const actual=await assertApprovedRuntime(root,config.dataDirectory);
await assertRuntimeContainer(root,actual,config.dataDirectory,'running');
if((await readdir(config.backupDirectory)).length||(await readdir(config.appState)).length||(await readdir(config.legacyData)).length)throw Error('Fresh synthetic source must be positively empty.');
async function requireAbsent(path:string) {
  try{await lstat(path);throw Error('Expected positively absent fresh key.');}
  catch(error){if(!(error instanceof Error)||!('code' in error)||error.code!=='ENOENT')throw error;}
}
await requireAbsent(config.keyFile);
const envPath=join(root,'.env');
const originalEnv=await readFile(envPath,'utf8');
if((originalEnv.match(/^APP_ACCESS_TOKEN=$/gmu)??[]).length!==1)throw Error('Expected fresh synthetic token placeholder.');
const token=randomBytes(32).toString('hex');

async function api(path:string,body?:unknown){
  const response=await fetch('http://127.0.0.1:4173'+path,{method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(20_000),
    headers:{authorization:'Basic '+Buffer.from('budget:'+token).toString('base64'),origin:'http://127.0.0.1:4173',
      ...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,body:await response.json() as {data:unknown;movementContext?:string}};
}
const budgetName='Fresh disposable web-backup acceptance';
async function createFirstBudget():Promise<{key:string;movementContext:string}>{
  const empty=await api('/api/v1/budgets');
  if(empty.status!==200||!Array.isArray(empty.body.data)||empty.body.data.length!==0)throw Error('Fresh native inventory must contain no budget.');
  const preview=await api('/api/v1/budgets/preview',{name:budgetName});
  const review=preview.body.data as {name?:string;reviewToken?:string};
  if(preview.status!==200||review.name!==budgetName||!review.reviewToken)throw Error('Fresh native budget preview unavailable.');
  const created=await api('/api/v1/budgets',{name:budgetName,reviewToken:review.reviewToken,confirmed:true});
  const data=created.body.data as {key?:string;name?:string};
  if(created.status!==201||data.name!==budgetName||!data.key||!created.body.movementContext)throw Error('Fresh native budget not confirmed.');
  return {key:data.key,movementContext:created.body.movementContext};
}
async function waitForCopy(operationId:string):Promise<void>{
  const deadline=Date.now()+10*60_000;
  while(Date.now()<deadline){
    const status=await api('/api/v1/backups/maintenance-status');
    const data=status.body.data as {operationId?:string;phase?:string;archive?:string;runtime?:string}|null;
    if(status.status!==200)throw Error('Fresh native parent status unavailable.');
    if(data?.operationId===operationId){
      if(data.phase==='failed')throw Error('Fresh native first backup not verified.');
      if(data.phase==='complete'&&data.archive==='verified'&&data.runtime==='available')return;
    }
    await wait(400);
  }
  throw Error('Fresh native first backup did not settle.');
}
async function verifyFirstPair(operationId:string):Promise<void>{
  const names=await readdir(config.backupDirectory),archiveName=names.find(isCanonicalBackupArchiveName);
  if(names.length!==2||!archiveName||!names.includes(archiveName+'.sha256'))throw Error('Fresh native backup did not create exactly one encrypted pair.');
  const archive=join(config.backupDirectory,archiveName);
  for(const path of [archive,archive+'.sha256',config.keyFile]){
    const stat=await lstat(path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||(stat.mode&0o777)!==0o600)throw Error('Fresh native backup permissions invalid.');
  }
  if((await lstat(config.keyFile)).size!==32)throw Error('Fresh native key size invalid.');
  const hash=createHash('sha256');for await(const chunk of createReadStream(archive))hash.update(chunk);
  if(await readFile(archive+'.sha256','utf8')!==checksumSidecarContents(archive,hash.digest('hex')))throw Error('Fresh native archive checksum invalid.');
  if(!(await lstat(join(root,'.local','hardened','.maintenance-history',operationId,'retired.json'))).isFile())throw Error('Fresh native history not durably retired.');
}
async function firstWebCopy(budget:{key:string;movementContext:string}):Promise<void>{
  const preview=await api('/api/v1/backups/create/preview',{expectedMovementContext:budget.movementContext});
  const review=preview.body.data as {operationId?:string;reviewToken?:string;key?:string;scope?:string};
  if(preview.status!==200||review.key!=='will_create'||review.scope!=='all_actual_and_personal_budget'||!review.reviewToken||!review.operationId)throw Error('Fresh native first-key preview not confirmed.');
  await requireAbsent(config.keyFile);
  if((await readdir(config.backupDirectory)).length)throw Error('Fresh native preview wrote backup data.');
  const commit=await api('/api/v1/backups/create/commit',{expectedMovementContext:budget.movementContext,reviewToken:review.reviewToken,confirmed:true});
  if(commit.status!==202||(commit.body.data as {operationId?:string}).operationId!==review.operationId)throw Error('Fresh native first backup submission mismatch.');
  await waitForCopy(review.operationId);
  await verifyFirstPair(review.operationId);
  const discovered=await api('/api/v1/budgets');
  const current=discovered.body.data as {key:string;name:string;active:boolean}[];
  if(discovered.status!==200||current.length!==1||current[0]?.key!==budget.key||current[0].name!==budgetName||!current[0].active)throw Error('Fresh native backup lost budget identity.');
}
await writeFile(envPath,originalEnv.replace(/^APP_ACCESS_TOKEN=$/mu,'APP_ACCESS_TOKEN='+token),{mode:0o600});
let runtime:Awaited<ReturnType<typeof launchApprovedOwnedRuntime>>|undefined;
let closed=false;
const originalNodeEnv=process.env.NODE_ENV;
try{
  // The protected runner guard and positive empty-fixture checks have already
  // passed. Use the real SDK's normal metadata persistence in the owned API
  // child, including the first budget's original runImport and fresh readback.
  // Pinned Actual 26.12 savePrefs skips metadata writes in NODE_ENV=test.
  process.env.NODE_ENV='production';
  runtime=await launchApprovedOwnedRuntime();
  await firstWebCopy(await createFirstBudget());
  await runtime.shutdown();closed=true;
  if(await inspectRuntimeOwnerPresence(root)!=='absent')throw Error('Fresh native owner marker retained.');
}finally{
  try{
    if(runtime&&!closed){try{await runtime.shutdown();closed=true;}catch{/* preserve unresolved ownership */}}
    if(closed||!runtime&&await inspectRuntimeOwnerPresence(root)==='absent')await writeFile(envPath,originalEnv,{mode:0o600});
  }finally{
    if(originalNodeEnv===undefined)delete process.env.NODE_ENV;
    else process.env.NODE_ENV=originalNodeEnv;
  }
}
process.stdout.write('PB_APPROVED_WEB_BACKUP_FIRST_KEY_OK\n');
