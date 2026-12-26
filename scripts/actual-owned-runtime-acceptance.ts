import { createHash,randomBytes } from 'node:crypto';
import type * as ActualApi from '@actual-app/api';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { checksumSidecarContents } from './backup-restore.js';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';
import { readApprovedLocalConfig, assertApprovedRuntime, assertRuntimeContainer } from './actual-runtime-preflight.js';
import { inspectRuntimeOwnerPresence, withActualRuntimeLock } from './actual-runtime-lock.mjs';
import { launchApprovedOwnedRuntime } from './maintenance-approved-parent.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const fixture=await assertHardenedAcceptanceFixture(root);
if(fixture.mode!=='published')throw Error('Owned runtime acceptance requires the approved published synthetic fixture.');
const original=await readApprovedLocalConfig(root);
const expected=JSON.parse(await readFile(join(fixture.directory,'expected-inventory.json'),'utf8')) as {syncId?:string;accountId?:string};
if(!expected.syncId||!expected.accountId)throw Error('Synthetic native inventory is unavailable.');
const sdk=await import(fixture.sdkUrl) as typeof ActualApi;
const password='ci-only-password-for-synthetic-acceptance';
if(process.env.ACTUAL_SERVER_PASSWORD!==password)throw Error('Synthetic credential required.');
const inboxPath=join(fixture.directory,'owned-runtime-inbox');
await mkdir(inboxPath,{mode:0o700});
const envPath=join(root,'.env');
const originalEnv=await readFile(envPath,'utf8');
if((originalEnv.match(/^APP_ACCESS_TOKEN=$/gmu)??[]).length!==1||
    (originalEnv.match(/^STATEMENT_INBOX_FOLDERS=\[\]$/gmu)??[]).length!==1)throw Error('Expected only disposable fixture configuration placeholders.');
const token=randomBytes(32).toString('hex');
const configuredEnv=originalEnv.replace(/^APP_ACCESS_TOKEN=$/mu,'APP_ACCESS_TOKEN='+token)
  .replace(/^STATEMENT_INBOX_FOLDERS=\[\]$/mu,'STATEMENT_INBOX_FOLDERS='+JSON.stringify([inboxPath]));

async function fetchJson(port:number,path:string,method='GET',body?:unknown,authorized=true) {
  const credential=port===4173?'Basic '+Buffer.from('budget:'+token).toString('base64'):'Bearer '+token;
  const response=await fetch('http://127.0.0.1:'+port+path,{
    method,redirect:'error',signal:AbortSignal.timeout(15_000),
    headers:{...(authorized?{authorization:credential}:{}),...(port===4173?{origin:'http://127.0.0.1:4173'}:{}),
      ...(body===undefined?{}:{'content-type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  return {status:response.status,body:await response.json() as {data:unknown;error?:{code:string};status?:string;movementContext?:string}};
}

async function verifyNativeOwnedApi() {
  const discovered=await fetchJson(3000,'/api/v1/budgets');
  if(discovered.status!==200)throw Error('Native owned API did not discover the synthetic budget.');
  const choices=discovered.body.data as {key:string;name:string;active:boolean}[];
  const match=choices.filter(choice=>choice.name==='Personal Budget Synthetic Update Acceptance');
  if(match.length!==1)throw Error('Native synthetic budget identity unavailable.');
  if(!match[0]!.active&&(await fetchJson(3000,'/api/v1/budgets/active','POST',{key:match[0]!.key})).status!==200)throw Error('Native synthetic budget selection failed.');
  const direct=await fetchJson(3000,'/api/v1/accounts');
  const forwarded=await fetchJson(4173,'/api/v1/accounts');
  const accounts=direct.body.data as {id:string}[];
  if(direct.status!==200||forwarded.status!==200||!accounts.some(account=>account.id===expected.accountId)||
    JSON.stringify(direct.body)!==JSON.stringify(forwarded.body))throw Error('Native owned Vite did not reach the same approved ledger.');
  if((await fetchJson(4173,'/api/v1/accounts','GET',undefined,false)).status!==401)throw Error('Native owned frontend authorization changed.');
  const inbox=await fetchJson(4173,'/api/v1/statement-inbox');
  const folders=(inbox.body.data as {folders:{id:string}[]}).folders;
  if(inbox.status!==200||folders.length!==1)throw Error('Native synthetic inbox unavailable.');
  const enabled=await fetchJson(4173,'/api/v1/statement-inbox/folders/'+folders[0]!.id+'/enable','POST',{});
  if(enabled.status!==200||!(enabled.body.data as {folders:{enabled:boolean}[]}).folders[0]?.enabled)throw Error('Native synthetic watcher was not authorized.');
  let excluded=false;
  try{await withActualRuntimeLock(root,async()=>{excluded=true;});}catch{/* active owner fence */}
  if(excluded)throw Error('Ordinary runtime lock bypassed the native owned launcher.');
}

async function hashFile(path:string):Promise<string>{
  const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');
}
async function archiveInventory():Promise<Map<string,string>>{
  const result=new Map<string,string>();
  const names=await readdir(original.backupDirectory);
  for(const name of names.filter(isCanonicalBackupArchiveName).sort()){
    const path=join(original.backupDirectory,name);
    const [archive,sidecar]=await Promise.all([lstat(path),lstat(path+'.sha256')]);
    if([archive,sidecar].some(info=>!info.isFile()||info.isSymbolicLink()||info.nlink!==1||(info.mode&0o777)!==0o600))throw Error('Native archive metadata invalid.');
    const digest=await hashFile(path);
    if(await readFile(path+'.sha256','utf8')!==checksumSidecarContents(path,digest))throw Error('Native archive checksum invalid.');
    result.set(name,digest);
  }
  if(names.length!==result.size*2)throw Error('Native backup directory contains unresolved files.');
  return result;
}
async function waitForWebBackup(operationId:string):Promise<void>{
  const deadline=Date.now()+10*60_000;
  while(Date.now()<deadline){
    const status=await fetchJson(4173,'/api/v1/backups/maintenance-status');
    const data=status.body.data as {operationId?:string;phase?:string;archive?:string;runtime?:string}|null;
    if(status.status!==200)throw Error('Native parent maintenance status unavailable.');
    if(data?.operationId===operationId){
      if(data.phase==='failed')throw Error('Native web backup failed before verified completion.');
      if(data.phase==='complete'&&data.archive==='verified'&&data.runtime==='available')return;
    }
    await wait(400);
  }
  throw Error('Native web backup did not settle in the bounded interval.');
}
async function verifyNativeWebBackup(previous:Map<string,string>,key:Buffer):Promise<Map<string,string>>{
  const discovery=await fetchJson(4173,'/api/v1/budgets');
  const expectedMovementContext=discovery.body.movementContext;
  if(discovery.status!==200||!expectedMovementContext||!/^[a-f0-9]{64}$/u.test(expectedMovementContext))throw Error('Native backup context unavailable.');
  const available=await fetchJson(4173,'/api/v1/backups/status');
  if(available.status!==200||(available.body.data as {operation?:string}).operation!=='create_available')throw Error('Native owned backup creation unavailable.');
  const preview=await fetchJson(4173,'/api/v1/backups/create/preview','POST',{expectedMovementContext});
  const review=preview.body.data as {operationId?:string;reviewToken?:string;scope?:string;key?:string};
  if(preview.status!==200||!review.operationId||!review.reviewToken||review.scope!=='all_actual_and_personal_budget'||review.key!=='existing')throw Error('Native backup preview mismatch.');
  const commit=await fetchJson(4173,'/api/v1/backups/create/commit','POST',{expectedMovementContext,reviewToken:review.reviewToken,confirmed:true});
  if(commit.status!==202||(commit.body.data as {operationId?:string;request?:string}).operationId!==review.operationId)throw Error('Native confirmed backup submission mismatch.');
  await waitForWebBackup(review.operationId);
  const archives=await archiveInventory();
  if(archives.size!==previous.size+1||[...previous].some(([name,digest])=>archives.get(name)!==digest)||!key.equals(await readFile(original.keyFile)))throw Error('Native copy changed an existing archive or original key.');
  const retired=join(root,'.local','hardened','.maintenance-history',review.operationId,'retired.json');
  if(!(await lstat(retired)).isFile())throw Error('Native completed history was not durably retired.');
  const accounts=await fetchJson(4173,'/api/v1/accounts');
  if(accounts.status!==200||!(accounts.body.data as {id:string}[]).some(account=>account.id===expected.accountId))throw Error('Native backup did not return to exact synthetic account.');
  return archives;
}

async function verifyRetiredOwner() {
  if(await inspectRuntimeOwnerPresence(root)!=='absent')throw Error('Native owned runtime did not retire its marker.');
  try{await lstat(join(root,'.local','hardened','.runtime-operation.lock'));throw Error('Native runtime lock retained unexpectedly.');}
  catch(error){if(!(error instanceof Error)||!('code' in error)||error.code!=='ENOENT')throw error;}
  const approvedRuntime=await assertApprovedRuntime(root,original.dataDirectory);
  await assertRuntimeContainer(root,approvedRuntime,original.dataDirectory,'running');
}

async function verifyFreshNativeSdk() {
  // Fresh SDK session after worker/context/inbox shutdown must still see the
  // exact synthetic identity, not a reconstructed or replaced account.
  const cache=join(fixture.directory,'owned-runtime-post-close');
  await mkdir(cache,{mode:0o700});
  await sdk.init({dataDir:cache,serverURL:'http://127.0.0.1:5006',password});
  try{
    await sdk.downloadBudget(expected.syncId!);
    if(!(await sdk.getAccounts()).some(account=>account.id===expected.accountId))throw Error('Native SDK lost synthetic account identity after graceful closure.');
  }finally{await sdk.shutdown();}
}

async function nativeOwnedLifecycle() {
  // Seed the canonical SDK cache with the independently verified synthetic
  // budget; native app discovery remains local-only. No fixture/user data is
  // accessed outside the explicitly guarded disposable published worktree.
  await sdk.init({dataDir:original.legacyData,serverURL:'http://127.0.0.1:5006',password});
  try {await sdk.downloadBudget(expected.syncId!);}
  finally{await sdk.shutdown();}
  await writeFile(envPath,configuredEnv,{mode:0o600});
  let runtime:Awaited<ReturnType<typeof launchApprovedOwnedRuntime>>|undefined;
  let closed=false;
  try {
    runtime=await launchApprovedOwnedRuntime();
    if(runtime.ports.api!==3000||runtime.ports.frontend!==4173)throw Error('Owned canonical ports differ.');
    await verifyNativeOwnedApi();
    // Existing published native roundtrip supplies the original authenticated key
    // and pair. Preserve both while proving two ordinary web copies in one owner.
    const originalKey=await readFile(original.keyFile);
    if(originalKey.length!==32)throw Error('Native original synthetic key unavailable.');
    const initialArchives=await archiveInventory();
    if(initialArchives.size!==1)throw Error('Native original synthetic archive unavailable.');
    const first=await verifyNativeWebBackup(initialArchives,originalKey);
    await verifyNativeWebBackup(first,originalKey);
    await runtime.shutdown();closed=true;
    await verifyRetiredOwner();
    await verifyFreshNativeSdk();
  }finally{
    if(runtime&&!closed){
      try{await runtime.shutdown();closed=true;}catch{/* preserve unresolved ownership, no forced termination */}
    }
    // Do not change configuration underneath unresolved live owner processes.
    if(closed||!runtime&&await inspectRuntimeOwnerPresence(root)==='absent')await writeFile(envPath,originalEnv,{mode:0o600});
  }
  process.stdout.write('PB_APPROVED_OWNED_RUNTIME_LIFECYCLE_OK\nPB_APPROVED_WEB_BACKUP_REPEAT_OK\n');
}
await nativeOwnedLifecycle();
