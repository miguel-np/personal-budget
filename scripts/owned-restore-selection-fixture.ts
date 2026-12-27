import {normalizeRestoreInventory,type ActualBudgetFileRecord} from '../services/actual-adapter/src/index.js';
import {z} from 'zod';
const unavailable=()=>Error('Synthetic selection fixture does not have an exact added budget receipt. Preserve fixture and do not retry.');
function verifyLocalId(id:unknown,name:string,mode:'import'|'download'){
  // SDK 26.12 uses a name plus seven hex digits on import, a UUID on download.

  if(mode==='import'){
    if(!name.startsWith('Synthetic restore selection ')||!z.uuid().safeParse(name.slice('Synthetic restore selection '.length)).success||
      typeof id!=='string'||id.slice(0,-8)!==name.replaceAll(' ','-')||!/^-[a-f0-9]{7}$/u.test(id.slice(-8)))throw unavailable();
  }else if(!z.uuid().safeParse(id).success)throw unavailable();
}
/** Test fixture only. No product creation or selection authority. */
export function verifiedAddedSelectionFixture(before:unknown,after:unknown,localEchoes:readonly ActualBudgetFileRecord[],name:string,mode:'import'|'download'='download'){
  const previous=normalizeRestoreInventory(before),current=normalizeRestoreInventory(after);
  const remaining=current.filter(row=>previous.some(old=>old.fileId===row.fileId));
  if(previous.length!==1||current.length!==2||JSON.stringify(previous)!==JSON.stringify(remaining))throw unavailable();
  const added=current.find(row=>!previous.some(old=>old.fileId===row.fileId));
  if(!added||added.name!==name||added.encryptKeyId!==null||previous.some(row=>row.name===name))throw unavailable();
  const local=localEchoes.filter(row=>row.state!=='remote'),echoes=localEchoes.filter(row=>row.state==='remote');
  verifyLocalId(local[0]?.id,name,mode);
  if(local.length!==1||!local[0]||local[0].state!==undefined||local[0].encryptKeyId!=null||local[0].cloudFileId!==added.fileId||local[0].groupId!==added.groupId||local[0].name!==added.name||echoes.length!==current.length||current.some(row=>echoes.filter(echo=>echo.id===undefined&&echo.encryptKeyId===row.encryptKeyId&&echo.cloudFileId===row.fileId&&echo.groupId===row.groupId&&echo.name===row.name).length!==1))throw unavailable();
  return added;
}

import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import type * as ActualApiNamespace from '@actual-app/api';
import {createActualApiContract,inspectEmptyRestoreCache,readVerifiedRestoreInventory,type ActualApiContract} from '../services/actual-adapter/src/index.js';
import {assertHardenedAcceptanceFixture,assertPublishedAcceptanceRoot} from './hardened-candidate-fixture.js';
import {assertActualRuntimeLockHeld,inspectRuntimeOwnerPresence,withActualRuntimeLockLease} from './actual-runtime-lock.mjs';
import {assertSingleBudgetDirectory,verifyExistingLocalCandidate} from '../services/actual-adapter/src/existing-budget-download.js';
import {withNativeRunImportPersistence} from './first-budget-acceptance-sdk.js';

const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const key=(id:string)=>createHash('sha256').update('personal-budget:actual:').update(id,'utf8').digest('hex');
async function emptyLedger(api:ActualApiContract){
  if(!api.getPreferences||!api.q||!api.aqlQuery||(await api.getPreferences()).defaultCurrencyCode!=='EUR'||(await api.getAccounts()).length!==0||
    (await api.aqlQuery(api.q('transactions').select(['id']).limit(1))).data.length!==0)throw unavailable();
}
async function receipt(api:ActualApiContract,directory:string,before:unknown,name:string,mode:'import'|'download'){
  if(!api.getBudgets)throw unavailable();
  const initial=await api.getBudgets(),added=verifiedAddedSelectionFixture(before,await readVerifiedRestoreInventory(api),initial,name,mode);
  const localId=initial.find(row=>row.state!=='remote')?.id;
  if(!localId)throw unavailable();
  if(mode==='import')await assertSingleBudgetDirectory(directory,localId);
  else if((await verifyExistingLocalCandidate(api,directory,{cloudFileId:added.fileId,syncId:added.groupId,name:added.name})).localId!==localId)throw unavailable();
  const final=await api.getBudgets();
  if(!equal(verifiedAddedSelectionFixture(before,await readVerifiedRestoreInventory(api),final,name,mode),added)||
    final.find(row=>row.state!=='remote')?.id!==localId)throw unavailable();
  return {added,localId};
}
/** An explicitly fixture-only native SDK seed. The source archive predates
 * this new budget; the ordinary product first-only guard is never bypassed.
 * Do not retry if the one import or exact remote/local receipt is uncertain. */
export async function seedSelectionRequiredFixture(root:string,originalKey:string){
  await assertPublishedAcceptanceRoot(root);
  return withActualRuntimeLockLease(root,async lease=>{
    const assertLease=()=>assertActualRuntimeLockHeld(root,lease);
    await assertLease();
    const fixture=await assertHardenedAcceptanceFixture(root);
    if(fixture.mode!=='published'||await inspectRuntimeOwnerPresence(root)!=='absent')throw unavailable();
    const sdk=await import(fixture.sdkUrl) as typeof ActualApiNamespace;
    const password=process.env.ACTUAL_SERVER_PASSWORD;if(!password)throw unavailable();
    const name='Synthetic restore selection '+randomUUID(),base={serverURL:'http://127.0.0.1:5006',password};
    const stage=await mkdtemp(join(fixture.directory,'restore-selection-seed-')),verify=await mkdtemp(join(fixture.directory,'restore-selection-verify-'));
    const checkStage=await inspectEmptyRestoreCache(stage),checkVerify=await inspectEmptyRestoreCache(verify);
    const beforeAndAdded=await (async()=>{
      const api=withNativeRunImportPersistence(createActualApiContract(sdk));
      if(!api.shutdownWithoutBudgetSync||!api.getBudgets||!api.runImport||!api.setPreference)throw unavailable();
      await api.init({...base,dataDir:stage});
      try{
        const before=await readVerifiedRestoreInventory(api),echoes=await api.getBudgets();
        if(before.length!==1||key(before[0]!.fileId)!==originalKey||before[0]!.encryptKeyId!==null||echoes.length!==1||echoes[0]?.state!=='remote'||echoes[0].id!==undefined||echoes[0].encryptKeyId!==null||echoes[0].cloudFileId!==before[0]!.fileId||echoes[0].groupId!==before[0]!.groupId||echoes[0].name!==before[0]!.name)throw unavailable();
        await checkStage();await assertLease();
        await api.runImport(name,async()=>{await api.setPreference!('defaultCurrencyCode','EUR');});
        await assertLease();const verified=await receipt(api,stage,before,name,'import');await assertLease();
        await api.sync();await assertLease();if(!equal(await receipt(api,stage,before,name,'import'),verified))throw unavailable();await emptyLedger(api);
        await checkStage();await assertLease();return {before,...verified};
      }finally{await api.shutdownWithoutBudgetSync();}
    })();
    await assertLease();const {before,added,localId}=beforeAndAdded;
    const readback=createActualApiContract(sdk);if(!readback.shutdownWithoutBudgetSync)throw unavailable();
    await readback.init({...base,dataDir:verify});
    try{
      const current=await readVerifiedRestoreInventory(readback);
      if(!equal(current,normalizeRestoreInventory([...before,added])))throw unavailable();
      await assertLease();await checkVerify();await readback.downloadBudget(added.groupId);await assertLease();
      const verified=await receipt(readback,verify,before,name,'download');if(!equal(verified.added,added)||verified.localId===localId)throw unavailable();
      await emptyLedger(readback);await checkVerify();await assertLease();
    }finally{await readback.shutdownWithoutBudgetSync();}
    await assertLease();await assertPublishedAcceptanceRoot(root);await assertHardenedAcceptanceFixture(root);await assertLease();
    if(await inspectRuntimeOwnerPresence(root)!=='absent')throw unavailable();
    return Object.freeze({key:key(added.fileId),name});
  });
}
