import { strict as assert } from 'node:assert';
import {completedRestoreSteps,restoreAcceptanceEvent,restoreProofErrorKind} from './restore-proof-diagnostics.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { assertHardenedAcceptanceFixture, assertPublishedAcceptanceRoot } from './hardened-candidate-fixture.js';
import { readApprovedLocalConfig, assertApprovedRuntime, assertRuntimeContainer } from './actual-runtime-preflight.js';
import { inspectRuntimeOwnerPresence } from './actual-runtime-lock.mjs';
import { launchApprovedRestoreAcceptanceRuntime } from './maintenance-approved-parent.mjs';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { checksumSidecarContents } from './backup-restore.js';
import { decodeApprovedRestoreHistoryRecord } from './approved-restore-history-record.js';
import { decodeApprovedRestoreStartupRecord } from './approved-restore-startup-record.js';
import { seedSelectionRequiredFixture } from './owned-restore-selection-fixture.js';
import { restoreAcceptanceEnvironment } from './owned-restore-fixture-environment.js';
import { finishRestoreFixtureEnvironment, holdRestoreFixtureEnvironment, type HeldRestoreFixtureEnvironment } from './owned-restore-fixture-file.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
let phase='fixture',subphase='outer';
let lastObservation:Record<string,unknown>|undefined,lastRepeated='';
const fixturePhases=new Set(['capability','deny-stale-context-review','explicit-later-budget','explicit-restored-budget','fixture','fresh-explicit-later-budget','fresh-owner-policy-restart','initial-owned-start','outer','restore-with-former-budget-absent','restored-ledger-and-preservation','retained-archive-observation','retention-candidate-copy','retire-first-owner','retire-fourth-owner','retire-second-owner','retire-third-owner','retire-unused-review-owner','review-confirm-and-restore','seed-distinct-later-budget','selection-required-fresh-owner','selection-required-preservation','source-copy','subsequent-copy','synthetic-mutations']);

function diagnostic(event:Record<string,unknown>){try{process.stderr.write('PB_RESTORE_ACCEPTANCE_TRACE '+JSON.stringify(event)+'\n');}catch{/* evidence output must not change actual fixture behavior */}}
function observed(stage:string,response:{status:number;body?:{error?:{code:string};data?:unknown}},expectedOperationId?:string){
  subphase=stage;const safe={...restoreAcceptanceEvent(stage,response),...(expectedOperationId?{expectedOperation:(response.body?.data as {operationId?:unknown}|null)?.operationId===expectedOperationId}:{})},encoded=JSON.stringify(safe);lastObservation=safe;
  const repeat=stage==='poll'||stage==='capability';if(!repeat||encoded!==lastRepeated){diagnostic(safe);if(repeat)lastRepeated=encoded;}
}
async function tracedRequest<T extends {status:number;body?:{error?:{code:string};data?:unknown}}>(stage:string,action:()=>Promise<T>,expectedOperationId?:string){
  subphase=stage;try{const result=await action();observed(stage,result,expectedOperationId);return result;}catch(error){diagnostic({stage,errorKind:restoreProofErrorKind(error)});throw error;}
}
const failure=()=>Error('Published synthetic supervised restore acceptance failed ['+phase+']; preserve the owned fixture and its archives.');
const contextPattern=/^[a-f0-9]{64}$/u;
const origin='http://127.0.0.1:4173';
const token=randomBytes(32).toString('hex');
const fixture=await assertHardenedAcceptanceFixture(root);
if(fixture.mode!=='published')throw failure();
const approved=await readApprovedLocalConfig(root);
const expected=JSON.parse(await readFile(join(fixture.directory,'expected-inventory.json'),'utf8')) as {accountId?:string;transactionIds?:string[]};
if(!expected.accountId||!Array.isArray(expected.transactionIds)||!expected.transactionIds.length)throw failure();
const accountId=expected.accountId,transactionIds=new Set(expected.transactionIds);
const envPath=join(root,'.env'),originalEnv=await readFile(envPath,'utf8');
// The published fixture authenticates the synthetic env credential. Bind it
// explicitly to the private file because the isolated restore probe reads only
// the approved configuration, not the ambient inherited credential.
const configuredEnv=restoreAcceptanceEnvironment(originalEnv,token,process.env.ACTUAL_SERVER_PASSWORD);

type JsonBody={data?:unknown;movementContext?:string|null;pagination?:{total:number};error?:{code:string}};
async function request(path:string,method='GET',body?:unknown,timeout=15_000,authorized=true){
  const response=await fetch(origin+path,{method,redirect:'error',signal:AbortSignal.timeout(timeout),headers:{origin,
    ...(authorized?{authorization:'Basic '+Buffer.from('budget:'+token).toString('base64')}:{}),...(body===undefined?{}:{'content-type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,body:await response.json() as JsonBody};
}
function ok<T>(response:Awaited<ReturnType<typeof request>>,status=200):T{
  if(response.status!==status||response.body.data===undefined)throw failure();return response.body.data as T;
}
interface Choice{key:string;name:string;active:boolean}
async function selectExpected(requireExplicit:boolean){
  const query=await request('/api/v1/budgets'),choices=ok<Choice[]>(query);
  const matches=choices.filter(choice=>choice.name==='Personal Budget Synthetic Update Acceptance');
  if(matches.length!==1||!contextPattern.test(matches[0]!.key))throw failure();
  const selected=matches[0]!;
  if(requireExplicit&&(choices.some(choice=>choice.active)||query.body.movementContext!==null))throw failure();
  if(!selected.active)ok(await request('/api/v1/budgets/active','POST',{key:selected.key}));
  return selected.key;
}
async function movementContext(){
  const budgets=await request('/api/v1/budgets');if(budgets.status!==200||!budgets.body.movementContext||!contextPattern.test(budgets.body.movementContext))throw failure();
  return budgets.body.movementContext;
}
interface Account{id:string;name:string;currentBalanceMinor:number|null;currencyCode:string|null;closed:boolean}
interface Transaction{id:string;account:string;date:string;amount:number;notes?:string|null;category?:string|null;is_split_child?:boolean;is_parent?:boolean;transfer_id?:string|null}
async function snapshot(id?:string){
  const accounts=ok<Account[]>(await request('/api/v1/accounts')),account=accounts.find(item=>item.id===accountId);
  if(!account||typeof account.currentBalanceMinor!=='number'||!Number.isSafeInteger(account.currentBalanceMinor)||account.closed)throw failure();
  const rows=ok<Transaction[]>(await request('/api/v1/transactions?accountId='+encodeURIComponent(accountId)+'&startDate=2026-01-01&endDate=2026-01-31&limit=200'));
  const transaction=id?rows.find(row=>row.id===id):rows.find(row=>transactionIds.has(row.id)&&!row.is_split_child&&!row.is_parent&&!row.transfer_id&&Number.isSafeInteger(row.amount)&&row.amount!==0);
  if(!transaction||transaction.account!==accountId)throw failure();
  return {account:{id:account.id,name:account.name,balance:account.currentBalanceMinor,currency:account.currencyCode},
    transaction:{id:transaction.id,account:transaction.account,date:transaction.date,amount:transaction.amount,notes:transaction.notes??null,category:transaction.category??null}};
}
async function hashFile(path:string){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
async function archives(){
  const names=(await readdir(approved.backupDirectory)).sort(),result=new Map<string,string>();
  for(const name of names.filter(isCanonicalBackupArchiveName)){
    const path=join(approved.backupDirectory,name);
    for(const entry of [path,path+'.sha256']){const info=await lstat(entry);if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||(info.mode&0o777)!==0o600)throw failure();}
    const digest=await hashFile(path);if(await readFile(path+'.sha256','utf8')!==checksumSidecarContents(path,digest))throw failure();result.set(name,digest);
  }
  if(names.length!==result.size*2)throw failure();return result;
}
function exactlyOneNew(before:Map<string,string>,after:Map<string,string>){
  if(after.size!==before.size+1||[...before].some(([name,digest])=>after.get(name)!==digest))throw failure();
  return [...after.keys()].find(name=>!before.has(name))!;
}
interface Status{operationId?:string;kind?:string;phase?:string;archive?:string;safetyArchive?:string;restoredData?:string;runtime?:string}
function verifyCompletion(status:Status,kind:'create'|'restore-full',restoreRuntime:'available'|'selection_required'){
  if(kind==='create'&&status.archive==='verified'&&status.runtime==='available')return;
  if(kind==='restore-full'&&status.kind===kind&&status.safetyArchive==='verified'&&status.restoredData==='installed_verified'&&status.runtime===restoreRuntime)return;
  throw failure();
}
async function waitForOperation(id:string,kind:'create'|'restore-full',restoreRuntime:'available'|'selection_required'='available'){
  const start=performance.now(),deadline=start+(kind==='restore-full'?40:10)*60_000;
  let lastProgress=start,completed=0;
  while(performance.now()<deadline&&performance.now()-lastProgress<10*60_000){
    const response=kind==='restore-full'?await tracedRequest('poll',()=>request('/api/v1/backups/maintenance-status'),id):await request('/api/v1/backups/maintenance-status');
    const status=ok<Status|null>(response);
    if(status?.operationId===id){
      if(kind==='restore-full'&&status.kind===kind){
        const steps=completedRestoreSteps(id);
        if(steps>completed){completed=steps;lastProgress=performance.now();}
      }
      if(status.phase==='failed')throw failure();
      if(status.phase==='complete')return verifyCompletion(status,kind,restoreRuntime);
    }
    await wait(400);
  }
  if(kind==='restore-full')diagnostic({stage:'poll',reason:'deadline-reached',completed,last:lastObservation});
  throw failure();
}
interface Capability{creation?:{available:boolean};restoration?:{available:boolean;selections:{label:string;archiveSelectionId:string}[]}}
async function waitForCapability(kind:'creation'|'restoration'){
  const deadline=Date.now()+15_000;
  while(Date.now()<deadline){const response=kind==='restoration'?await tracedRequest('capability',()=>request('/api/v1/backups/status')):await request('/api/v1/backups/status');const status=ok<Capability>(response);if(status[kind]?.available)return status;await wait(100);}
  throw failure();
}
async function makeBackup(before:Map<string,string>,key:Buffer){
  await waitForCapability('creation');const expectedMovementContext=await movementContext();
  const review=ok<{operationId:string;reviewToken:string;key:string}>(await request('/api/v1/backups/create/preview','POST',{expectedMovementContext}));
  if(review.key!=='existing'||!review.operationId||!review.reviewToken)throw failure();
  const commit=ok<{operationId:string;request:string}>(await request('/api/v1/backups/create/commit','POST',{expectedMovementContext,reviewToken:review.reviewToken,confirmed:true}),202);
  if(commit.operationId!==review.operationId||commit.request!=='submitted')throw failure();
  await waitForOperation(review.operationId,'create');const after=await archives();const added=exactlyOneNew(before,after);
  if(!key.equals(await readFile(approved.keyFile)))throw failure();return {after,added};
}
async function mutateAfterCopy(before:Awaited<ReturnType<typeof snapshot>>){
  const expectedMovementContext=await movementContext(),name='Synthetic after-copy '+randomUUID();
  const rename={accountId,name,expectedMovementContext};
  const review=ok<{reviewToken:string;name:string}>(await request('/api/v1/accounts/rename/preview','POST',rename));
  if(review.name!==name||!review.reviewToken)throw failure();
  ok(await request('/api/v1/accounts/rename','POST',{...rename,reviewToken:review.reviewToken,confirmed:true}));
  const transaction=before.transaction,amount=transaction.amount+(transaction.amount>0?37:-37),notes='Synthetic after-copy '+randomUUID();
  ok(await request('/api/v1/transactions/'+encodeURIComponent(transaction.id),'PUT',{accountId,startDate:'2026-01-01',endDate:'2026-01-31',changes:{amount,notes}}));
  const changed=await snapshot(transaction.id);
  if(changed.account.name!==name||changed.transaction.amount!==amount||changed.transaction.notes!==notes||changed.account.balance!==before.account.balance+amount-transaction.amount)throw failure();
  return changed;
}
const rootNames=['actual-server-data','app-state','actual-api'] as const;
async function rootIdentities(directory:string){
  return Promise.all(rootNames.map(async name=>{const info=await lstat(join(directory,name),{bigint:true});if(!info.isDirectory()||info.isSymbolicLink())throw failure();return {name,dev:String(info.dev),ino:String(info.ino)};}));
}
async function confirmRestore(source:string,restoreRuntime:'available'|'selection_required'='available'){
  subphase='capability';const available=await waitForCapability('restoration'),selections=available.restoration!.selections.filter(row=>row.label===source);
  if(selections.length!==1)throw failure();const expectedMovementContext=await movementContext();
  const review=ok<{operationId:string;reviewToken:string;scope:string;source:{schemaVersion:number;verification:string};safetyBackup:string}>(await tracedRequest('preview',()=>request('/api/v1/backups/restore/preview','POST',{expectedMovementContext,archiveSelectionId:selections[0]!.archiveSelectionId},210_000)));
  if(review.scope!=='replace_all_actual_and_personal_budget'||review.source.schemaVersion!==4||review.source.verification!=='authenticated_same_approved_runtime'||review.safetyBackup!=='required_verified_before_restore'||!review.reviewToken||!review.operationId)throw failure();
  const payload={expectedMovementContext,reviewToken:review.reviewToken};
  if((await tracedRequest('declined-confirmation',()=>request('/api/v1/backups/restore/commit','POST',{...payload,confirmed:false}))).status!==400)throw failure();
  const commit=ok<{operationId:string;request:string}>(await tracedRequest('commit',()=>request('/api/v1/backups/restore/commit','POST',{...payload,confirmed:true})),202);
  if(commit.operationId!==review.operationId||commit.request!=='submitted')throw failure();
  if((await tracedRequest('unauth-status',()=>request('/api/v1/backups/maintenance-status','GET',undefined,15_000,false))).status!==401)throw failure();
  await waitForOperation(review.operationId,'restore-full',restoreRuntime);
  const replay=()=>tracedRequest('replay',()=>request('/api/v1/backups/restore/commit','POST',{...payload,confirmed:true}));
  // Without an active budget the global selection guard runs before the
  // review ledger. Also exercise the ledger once selection is explicit.
  if(restoreRuntime==='selection_required')assertBudgetNotSelected(await replay());
  return {operationId:review.operationId,async verifyReplay(){
    const denied=await replay();
    if(denied.status!==409||denied.body.error?.code!=='RESTORE_REVIEW_REQUIRED')throw failure();
  }};
}
function assertBudgetNotSelected(response:Awaited<ReturnType<typeof request>>){
  if(response.status!==503||response.body.error?.code!=='BUDGET_NOT_SELECTED')throw failure();
}
async function verifyRetiredRoots(operationId:string,before:Awaited<ReturnType<typeof rootIdentities>>){
  const hardened=join(root,'.local','hardened'),history=join(hardened,'.full-restore-history',operationId);
  const record=decodeApprovedRestoreHistoryRecord(await readFile(join(history,'05-retirement-sealed.json'),'utf8'));
  if(record.operationId!==operationId||record.phase!=='retirement-sealed')throw failure();
  assert.deepEqual(await rootIdentities(join(history,'preserved')),before);
  const after=await rootIdentities(hardened);if(after.some((entry,index)=>entry.dev===before[index]!.dev&&entry.ino===before[index]!.ino))throw failure();
  for(const path of [join(hardened,'actual-api','sdk-cache-v1')]){const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink())throw failure();}
  const marker=JSON.parse(await readFile(join(hardened,'actual-api','.personal-budget-restored-sdk-cache.json'),'utf8')) as {operationId?:string;selection?:string};
  if(marker.operationId!==operationId||marker.selection!=='explicit-only')throw failure();
}
async function verifyStoppedOwner(){
  if(await inspectRuntimeOwnerPresence(root)!=='absent')throw failure();
  const runtime=await assertApprovedRuntime(root,approved.dataDirectory);await assertRuntimeContainer(root,runtime,approved.dataDirectory,'running');
}
async function assertSelectionRequired(operationId:string,oldKey:string,originalKey:string){
  const history=join(root,'.local','hardened','.full-restore-history',operationId);
  const ready=decodeApprovedRestoreStartupRecord(await readFile(join(history,'startup-04-fenced-ready.json'),'utf8'));
  if(ready.previousContextKey!==oldKey||ready.previousBudget!=='absent'||ready.status!=='budget_selection_required'||ready.contextKey!==null||ready.movementContext!==null)throw failure();
  const cache=join(root,'.local','hardened','actual-api','sdk-cache-v1');if((await readdir(cache)).length!==0)throw failure();
  const budgets=await request('/api/v1/budgets'),choices=ok<Choice[]>(budgets);
  if(budgets.body.movementContext!==null||choices.length!==1||choices[0]?.key!==originalKey||choices[0].active||(await readdir(cache)).length!==0)throw failure();
  const refused=await request('/api/v1/budgets/active','POST',{key:oldKey});
  if(refused.status!==400||(await readdir(cache)).length!==0)throw failure();
  assertBudgetNotSelected(await request('/api/v1/accounts'));
  const refreshed=await request('/api/v1/budgets');if(refreshed.body.movementContext!==null||ok<Choice[]>(refreshed).some(choice=>choice.active))throw failure();
}
async function selectSeededBudget(seed:{key:string;name:string},originalKey:string){
  const listing=await request('/api/v1/budgets'),choices=ok<Choice[]>(listing);
  if(listing.body.movementContext!==null||choices.length!==2||choices.some(choice=>choice.active)||!choices.some(choice=>choice.key===originalKey)||!choices.some(choice=>choice.key===seed.key&&choice.name===seed.name))throw failure();
  ok(await request('/api/v1/budgets/active','POST',{key:seed.key}));
  const active=ok<Choice[]>(await request('/api/v1/budgets')).filter(choice=>choice.active);
  if(active.length!==1||active[0]?.key!==seed.key||ok<Account[]>(await request('/api/v1/accounts')).length!==0)throw failure();
}
async function refuseStaleFixtureReview(source:string,oldKey:string,newKey:string){
  const before=await archives(),roots=await rootIdentities(join(root,'.local','hardened'));
  subphase='capability';const available=await waitForCapability('restoration'),selections=available.restoration!.selections.filter(row=>row.label===source);
  if(selections.length!==1)throw failure();const expectedMovementContext=await movementContext();
  const review=ok<{operationId:string;reviewToken:string}>(await tracedRequest('preview',()=>request('/api/v1/backups/restore/preview','POST',{expectedMovementContext,archiveSelectionId:selections[0]!.archiveSelectionId},210_000)));
  if(!review.operationId||!review.reviewToken)throw failure();
  const payload={expectedMovementContext,reviewToken:review.reviewToken,confirmed:true};
  ok(await request('/api/v1/budgets/active','POST',{key:newKey}));
  if(await movementContext()===expectedMovementContext)throw failure();
  const denied=await tracedRequest('commit',()=>request('/api/v1/backups/restore/commit','POST',payload));
  if(denied.status!==409||!['MOVEMENT_CONTEXT_CHANGED','RESTORE_REVIEW_REQUIRED'].includes(denied.body.error?.code??''))throw failure();
  ok(await request('/api/v1/budgets/active','POST',{key:oldKey}));
  const replay=await tracedRequest('replay',()=>request('/api/v1/backups/restore/commit','POST',payload));
  if(replay.status!==409||replay.body.error?.code!=='RESTORE_REVIEW_REQUIRED')throw failure();
  const status=ok<Status|null>(await request('/api/v1/backups/maintenance-status'));
  if(status?.operationId===review.operationId)throw failure();
  assert.deepEqual(await archives(),before);assert.deepEqual(await rootIdentities(join(root,'.local','hardened')),roots);
}
async function observeRetainedArchiveFixture(runtime:Awaited<ReturnType<typeof launchApprovedRestoreAcceptanceRuntime>>,candidate:string,source:string,safety:string,survivor:string,key:Buffer){
  await waitForCapability('creation');const before=await archives();
  const observation=await runtime.observeRetentionForAcceptance(candidate,survivor);
  assert.deepEqual(observation,{kind:'synthetic-retention-approved-owner-observation',history:'physically-retained',protectedSourceSafety:'present',candidateC1:'matched',survivor:'authenticated-compatible',age:'synthetic-15-day-boundary',identityHash:observation.identityHash,contextAuthority:'not-issued',deletionAuthority:'not-issued'});
  if(!contextPattern.test(observation.identityHash))throw failure();
  const denied=/Unconfirmed published synthetic retention observation/u;
  await assert.rejects(runtime.observeRetentionForAcceptance(source,survivor),denied);
  await assert.rejects(runtime.observeRetentionForAcceptance(safety,survivor),denied);
  assert.deepEqual(await archives(),before);if(!key.equals(await readFile(approved.keyFile)))throw failure();
}
async function nativeAcceptance(){
  await assertPublishedAcceptanceRoot(root);
  const key=await readFile(approved.keyFile);if(key.length!==32){key.fill(0);throw failure();}
  let runtime:Awaited<ReturnType<typeof launchApprovedRestoreAcceptanceRuntime>>|undefined,configuration:HeldRestoreFixtureEnvironment|undefined,successful=false;
  try{
    if(await inspectRuntimeOwnerPresence(root)!=='absent')throw failure();
    await readApprovedLocalConfig(root);
    configuration=await holdRestoreFixtureEnvironment(root,originalEnv,configuredEnv);
    if(await inspectRuntimeOwnerPresence(root)!=='absent')throw failure();
    await configuration.install();
    const bound=await readApprovedLocalConfig(root);
    await configuration.verifyInstalled();
    if(bound.values.ACTUAL_SERVER_PASSWORD!==process.env.ACTUAL_SERVER_PASSWORD||
      bound.values.APP_ACCESS_TOKEN!==token)throw failure();
    phase='initial-owned-start';runtime=await launchApprovedRestoreAcceptanceRuntime();const budgetKey=await selectExpected(false);
    phase='retention-candidate-copy';const before=await snapshot(),expiry=await makeBackup(await archives(),key);
    phase='source-copy';const source=await makeBackup(expiry.after,key);
    phase='synthetic-mutations';await mutateAfterCopy(before);const roots=await rootIdentities(join(root,'.local','hardened'));
    phase='review-confirm-and-restore';const {operationId,verifyReplay}=await confirmRestore(source.added);await verifyReplay();
    phase='restored-ledger-and-preservation';
    assert.deepEqual(await snapshot(before.transaction.id),before);
    await verifyRetiredRoots(operationId,roots);
    const after=await archives(),safety=exactlyOneNew(source.after,after);if(!key.equals(await readFile(approved.keyFile)))throw failure();
    phase='retire-first-owner';await runtime.shutdown();runtime=undefined;await verifyStoppedOwner();
    phase='fresh-owner-policy-restart';await assertPublishedAcceptanceRoot(root);runtime=await launchApprovedRestoreAcceptanceRuntime();
    if(await selectExpected(true)!==budgetKey)throw failure();assert.deepEqual(await snapshot(before.transaction.id),before);
    phase='subsequent-copy';const subsequent=await makeBackup(after,key);assert.deepEqual(await snapshot(before.transaction.id),before);
    phase='retained-archive-observation';await observeRetainedArchiveFixture(runtime,expiry.added,source.added,safety,subsequent.added,key);
    process.stdout.write('PB_APPROVED_OWNED_RETENTION_OBSERVATION_OK\n');
    phase='retire-second-owner';await runtime.shutdown();runtime=undefined;await verifyStoppedOwner();
    process.stdout.write('PB_APPROVED_OWNED_RESTORE_SELECTED_OK\n');
    phase='seed-distinct-later-budget';const seed=await seedSelectionRequiredFixture(root,budgetKey);
    phase='explicit-later-budget';runtime=await launchApprovedRestoreAcceptanceRuntime();await selectSeededBudget(seed,budgetKey);
    phase='deny-stale-context-review';await refuseStaleFixtureReview(source.added,seed.key,budgetKey);
    process.stdout.write('PB_APPROVED_OWNED_RESTORE_STALE_REVIEW_DENIED_OK\n');
    // The parent intentionally retains an unused authenticated receipt until
    // expiry. Close this unaccepted owner normally rather than retrying or
    // bypassing its review ledger. The fresh owner must explicitly select B.
    phase='retire-unused-review-owner';await runtime.shutdown();runtime=undefined;await verifyStoppedOwner();
    phase='fresh-explicit-later-budget';runtime=await launchApprovedRestoreAcceptanceRuntime();await selectSeededBudget(seed,budgetKey);
    const beforeSelection=await archives(),laterRoots=await rootIdentities(join(root,'.local','hardened'));
    phase='restore-with-former-budget-absent';const {operationId:secondOperation,verifyReplay:verifySecondReplay}=await confirmRestore(source.added,'selection_required');
    if(secondOperation===operationId)throw failure();
    phase='selection-required-preservation';await verifyRetiredRoots(secondOperation,laterRoots);
    await assertSelectionRequired(secondOperation,seed.key,budgetKey);
    const secondAfter=await archives();exactlyOneNew(beforeSelection,secondAfter);if(!key.equals(await readFile(approved.keyFile)))throw failure();
    const priorHistory=join(root,'.local','hardened','.full-restore-history',operationId);
    assert.deepEqual(await rootIdentities(join(priorHistory,'preserved')),roots);
    phase='explicit-restored-budget';if(await selectExpected(true)!==budgetKey)throw failure();assert.deepEqual(await snapshot(before.transaction.id),before);
    await verifySecondReplay();
    phase='retire-third-owner';await runtime.shutdown();runtime=undefined;await verifyStoppedOwner();
    phase='selection-required-fresh-owner';runtime=await launchApprovedRestoreAcceptanceRuntime();
    if(await selectExpected(true)!==budgetKey)throw failure();assert.deepEqual(await snapshot(before.transaction.id),before);
    phase='retire-fourth-owner';await runtime.shutdown();runtime=undefined;await verifyStoppedOwner();
    assert.deepEqual(await archives(),secondAfter);successful=true;
  }catch(error){
    // Emit only the fixed proof subphase and whitelisted response semantics
    // before waiting for a potentially still-active, unsafe-to-interrupt owner.
    diagnostic({stage:subphase,fixturePhase:fixturePhases.has(phase)?phase:'other',reason:'acceptance-failed',errorKind:restoreProofErrorKind(error),last:lastObservation});throw error;
  }finally{
    key.fill(0);
    if(runtime){
      diagnostic({stage:'shutdown',edge:'start'});
      const pending=setTimeout(()=>diagnostic({stage:'shutdown',edge:'still-pending'}),30_000);pending.unref();
      try{await runtime.shutdown();diagnostic({stage:'shutdown',edge:'done'});}catch{diagnostic({stage:'shutdown',edge:'unresolved'});/* preserve all synthetic files */}finally{clearTimeout(pending);}
    }
    await finishRestoreFixtureEnvironment(configuration,async()=>await inspectRuntimeOwnerPresence(root)==='absent',successful);
  }
}
try{await nativeAcceptance();process.stdout.write('PB_APPROVED_OWNED_RESTORE_SELECTION_REQUIRED_OK\n');}catch{throw failure();}
