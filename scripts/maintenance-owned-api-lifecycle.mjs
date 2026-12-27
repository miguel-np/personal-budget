import { createHash } from 'node:crypto';
import {parseRetiredRestoreAdmissionGrant,parseRestoredPolicyStartupGrant} from './maintenance-restored-retired-provenance.mjs';
import { parseRestoredOwnedChildGrant } from './maintenance-restored-api-provenance.mjs';
import { createOwnedApiTransport } from './maintenance-owned-api-transport.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const opaqueKey = /^[a-f0-9]{64}$/u;
const unavailable = () => new Error('Owned API lifecycle could not be verified.');
function exact(message, fields) {
  if (!message || typeof message !== 'object' || Object.getPrototypeOf(message) !== Object.prototype ||
      Reflect.ownKeys(message).length !== fields.length) return false;
  const descriptors = Object.getOwnPropertyDescriptors(message);
  return fields.every(key => Object.hasOwn(descriptors[key] ?? {}, 'value'));
}
function validSelection(selection) {
  if (exact(selection,['kind']) && selection.kind === 'observe-current') return true;
  if(exact(selection,['kind','key','operationId'])&&selection.kind==='require-exact-fenced')
    return typeof selection.key==='string'&&opaqueKey.test(selection.key)&&typeof selection.operationId==='string'&&uuid.test(selection.operationId);
  return exact(selection,['kind','key']) && selection.kind === 'require-exact' &&
    (selection.key === null || typeof selection.key === 'string' && opaqueKey.test(selection.key));
}
function validStart(message) {
  return exact(message, ['version','kind','ownerBootId','bootId','key','privatePort','selection']) && message.version === 1 &&
    message.kind === 'owned-api-start' && typeof message.ownerBootId === 'string' && uuid.test(message.ownerBootId) && typeof message.bootId === 'string' && uuid.test(message.bootId) &&
    typeof message.key === 'string' && opaqueKey.test(message.key) &&
    Number.isSafeInteger(message.privatePort) && message.privatePort > 0 && message.privatePort <= 65535 &&
    validSelection(message.selection);
}
function validRestoredStart(message){return exact(message,['version','kind','ownerBootId','bootId','key','privatePort','grant'])&&message.version===1&&message.kind==='owned-api-start-restored'&&typeof message.ownerBootId==='string'&&uuid.test(message.ownerBootId)&&typeof message.bootId==='string'&&uuid.test(message.bootId)&&typeof message.key==='string'&&opaqueKey.test(message.key)&&Number.isSafeInteger(message.privatePort)&&message.privatePort>0&&message.privatePort<=65535;}
function validPolicyStart(message){return exact(message,['version','kind','ownerBootId','bootId','key','privatePort','selection','policyGrant'])&&message.version===1&&message.kind==='owned-api-start-restored-policy'&&typeof message.ownerBootId==='string'&&uuid.test(message.ownerBootId)&&typeof message.bootId==='string'&&uuid.test(message.bootId)&&typeof message.key==='string'&&opaqueKey.test(message.key)&&Number.isSafeInteger(message.privatePort)&&message.privatePort>0&&message.privatePort<=65535&&validSelection(message.selection);}
function validRetiredAdmission(message,bootId){return exact(message,['version','kind','bootId','operationId','grant'])&&message.version===1&&message.kind==='owned-api-admit-restored'&&message.bootId===bootId&&typeof message.operationId==='string'&&uuid.test(message.operationId);}
function validOperation(message, kind, bootId) {
  return exact(message, ['version','kind','bootId','operationId']) && message.version === 1 &&
    message.kind === kind && message.bootId === bootId && typeof message.operationId === 'string' && uuid.test(message.operationId);
}
async function reselectExpectedContext(context, selection) {
  if (selection.kind === 'observe-current') return;
  const key = selection.key;
  if (await context.firstBudgetCreationPending()) throw unavailable();
  if (key === null) {
    if (context.getActiveBudgetKey() !== null) throw unavailable();
    return;
  }
  const budgets = await context.refreshBudgets();
  const matches = budgets.filter(budget => budget.key === key);
  if (matches.length !== 1) throw unavailable();
  if (context.getActiveBudgetKey() !== key) await context.switchBudget(key);
  if (await context.firstBudgetCreationPending() || context.getActiveBudgetKey() !== key) throw unavailable();
}
function contextKey(context) {
  const value = context.getActiveBudgetKey();
  if (value !== null && (typeof value !== 'string' || !opaqueKey.test(value))) throw unavailable();
  return value;
}
function validRestoredSelection(ready,key,movement,grant,expectedKeys){
  if(!expectedKeys.includes(grant.previousContextKey))return ready.status==='budget_selection_required'&&key===null&&movement===null;
  return ready.status==='configured'&&key===grant.previousContextKey&&typeof movement==='string'&&opaqueKey.test(movement)&&movement!==key&&movement!==grant.previousMovementContext;
}
function send(message) {
  return new Promise((resolve, reject) => {
    if (!process.connected || typeof process.send !== 'function') { reject(unavailable()); return; }
    process.send(message, error => error ? reject(unavailable()) : resolve());
  });
}

/** Internal child lifecycle; inherited IPC only. No listener until a strict
 * start message arrives. Production caller supplies the approved runtime
 * factory and canonical port, never browser data or configuration overrides.
 */
export function serveOwnedApiChild(createRuntime, port,createRestoredRuntime,createPolicyRuntime) {
  if (typeof process.send !== 'function' || !process.connected || typeof createRuntime !== 'function' ||
      !Number.isSafeInteger(port) || port < 0 || port > 65535) throw unavailable();
  let phase = 'waiting', bootId, operationId, fencedSelection, transport, runtime, movementContext, orphaned = false;
  let task = Promise.resolve(), closing, restoredGrant,restoredReceipt;
  const cleanupListeners = () => { process.off('message', onMessage); process.off('disconnect', disconnect); };
  function closeRuntime() {
    if (!runtime || !transport) return Promise.resolve();
    closing ??= (async () => {
      if (['open','fenced'].includes(transport.state) && !await transport.drain(30_000)) throw unavailable();
      if (transport.state !== 'drained') throw unavailable();
      await transport.close(runtime);
    })();
    return closing;
  }
  async function finishOrphan() {
    await closeRuntime();
    phase = 'closed'; cleanupListeners(); process.exitCode = 0;
  }
  async function fail() {
    phase = 'failed'; process.exitCode = 1;
    if (process.connected && bootId) await send({ version: 1, kind: 'owned-api-failed', bootId }).catch(() => undefined);
    // A best-effort graceful cleanup is not evidence of success. Never force
    // outstanding work to stop or emit a positive completion acknowledgement.
    try {
      await closeRuntime();
      cleanupListeners();
      if (process.connected) process.disconnect();
    } catch { /* parent must preserve unresolved owner state */ }
  }
  async function start(message) {
    phase = 'starting'; bootId = message.bootId;
    const restored=message.kind==='owned-api-start-restored',policy=message.kind==='owned-api-start-restored-policy';
    if(policy&&typeof createPolicyRuntime!=='function')throw unavailable();
    if(restored&&typeof createRestoredRuntime!=='function')throw unavailable();
    restoredGrant=restored?parseRestoredOwnedChildGrant(message.grant):undefined;
    if(restored&&(restoredGrant.ownerBootId!==message.ownerBootId||restoredGrant.freshApiBootId!==bootId))throw unavailable();
    fencedSelection=!restored&&message.selection.kind==='require-exact-fenced'?message.selection:undefined;
    transport = createOwnedApiTransport(Buffer.from(message.key, 'hex'), message.privatePort,Boolean(fencedSelection)||restored);
    const trustedRuntime=Object.freeze({...transport.trustedRuntime,onMovementContext(read){
      if(movementContext||typeof read!=='function')throw unavailable();
      movementContext=read;
    }});
    const ownership=Object.freeze({ownerBootId:message.ownerBootId,bootId,privatePort:message.privatePort});
    runtime=restored?await createRestoredRuntime(trustedRuntime,ownership,restoredGrant):policy?await createPolicyRuntime(trustedRuntime,ownership,parseRestoredPolicyStartupGrant(message.policyGrant)):await createRuntime(trustedRuntime,ownership);
    transport.bind(runtime.app);
    if (orphaned) { await finishOrphan(); return; }
    if(!restored)await reselectExpectedContext(runtime.budgetContext, message.selection);
    if (orphaned) { await finishOrphan(); return; }
    const address = await runtime.app.listen({ host: '127.0.0.1', port });
    if (orphaned) { await finishOrphan(); return; }
    if(restored){restoredReceipt=await readRestoredReadiness(Number(new URL(address).port));phase='restored-fenced-ready';await send({version:1,kind:'owned-api-restored-ready',...restoredReceipt});return;}
    phase = fencedSelection?'fenced-ready':'ready';
    await send({ version: 1, kind: 'owned-api-ready', bootId, port: Number(new URL(address).port), contextKey: contextKey(runtime.budgetContext) });
  }
  async function readRestoredReadiness(portNumber){
    const ready=runtime.restoredReadiness,key=contextKey(runtime.budgetContext),movement=movementContext?.()??null;
    if(!restoredGrant||!ready||transport.state!=='fenced'||await runtime.budgetContext.firstBudgetCreationPending()||key!==ready.contextKey||ready.inventoryDigest!==restoredGrant.inventoryDigest||!Array.isArray(ready.inventoryKeys))throw unavailable();
    const expectedKeys=restoredGrant.inventory.map(row=>createHash('sha256').update('personal-budget:actual:').update(row.fileId).digest('hex')).sort();
    if(JSON.stringify([...ready.inventoryKeys].sort())!==JSON.stringify(expectedKeys)||!validRestoredSelection(ready,key,movement,restoredGrant,expectedKeys))throw unavailable();
    if(key===null?ready.cacheLocalId!==null:typeof ready.cacheLocalId!=='string'||!uuid.test(ready.cacheLocalId))throw unavailable();
    if(typeof ready.assertCacheState!=='function')throw unavailable();await ready.assertCacheState();
    return {bootId,port:portNumber,operationId:restoredGrant.operationId,status:ready.status,contextKey:key,movementContext:movement,inventoryDigest:ready.inventoryDigest,cacheLocalId:ready.cacheLocalId};
  }
  async function verifyRestoredFenced(message){
    if(!restoredReceipt||message.operationId!==restoredReceipt.operationId)throw unavailable();const current=await readRestoredReadiness(restoredReceipt.port);
    if(JSON.stringify(current)!==JSON.stringify(restoredReceipt)||orphaned)throw unavailable();phase='restored-fenced-ready';await send({version:1,kind:'owned-api-restored-fenced-ready',...current});
  }
  async function admitRetiredRestored(message){
    if(!restoredReceipt||message.operationId!==restoredReceipt.operationId||typeof runtime.admitRestored!=='function')throw unavailable();
    const grant=parseRetiredRestoreAdmissionGrant(message.grant),current=await readRestoredReadiness(restoredReceipt.port);
    if(JSON.stringify(current)!==JSON.stringify(restoredReceipt)||grant.ownerBootId!==restoredGrant.ownerBootId||grant.freshApiBootId!==bootId||grant.operationId!==current.operationId||grant.contextKey!==current.contextKey||grant.movementContext!==current.movementContext||grant.inventoryDigest!==current.inventoryDigest||grant.cacheLocalId!==current.cacheLocalId||orphaned)throw unavailable();
    await runtime.admitRestored(grant,current);
    if(orphaned){await finishOrphan();return;}
    if(!transport.admit())throw unavailable();phase='ready';
    await send({version:1,kind:'owned-api-restored-admitted',...current});
  }
  async function verifyFenced(message,admit) {
    if(!fencedSelection||message.operationId!==fencedSelection.operationId||transport.state!=='fenced'||
       await runtime.budgetContext.firstBudgetCreationPending()||contextKey(runtime.budgetContext)!==fencedSelection.key)throw unavailable();
    if(orphaned){await finishOrphan();return;}
    if(admit){
      if(!transport.admit())throw unavailable();
      phase='ready';
    }else phase='fenced-ready';
    await send({version:1,kind:admit?'owned-api-admitted':'owned-api-fenced-ready',bootId,operationId:message.operationId,contextKey:fencedSelection.key});
  }
  async function drain(message) {
    phase = 'draining'; operationId = message.operationId;
    if (!await transport.drain(30_000)) throw unavailable();
    const creationPending = await runtime.budgetContext.firstBudgetCreationPending();
    const key = contextKey(runtime.budgetContext);
    const reviewed=movementContext?.()??null;
    if(reviewed!==null&&(!opaqueKey.test(reviewed)||reviewed===key))throw unavailable();
    phase = 'drained';
    if (orphaned) { await finishOrphan(); return; }
    await send({ version: 1, kind: 'owned-api-drained-context', bootId, operationId, contextKey: key, creationPending,movementContext:reviewed });
    await send({ version: 1, kind: 'backup-drained', operationId });
  }
  async function close() {
    phase = 'closing';
    await closeRuntime();
    phase = 'closed';
    if (!orphaned) await send({ version: 1, kind: 'backup-closed', operationId });
    cleanupListeners();
    if (process.connected) process.disconnect();
    process.exitCode = 0;
  }
  function dispatchRestoredControl(message) {
    if(phase!=='restored-fenced-ready')return false;
    if(validRetiredAdmission(message,bootId)){phase='admitting-restored';task=admitRetiredRestored(message).catch(fail);return true;}
    if(validOperation(message,'owned-api-check-restored-fenced',bootId)){phase='checking-restored-fenced';task=verifyRestoredFenced(message).catch(fail);return true;}
    return false;
  }
  function onMessage(message, socket) {
    if (socket) {
      if (['ready','fenced-ready','checking-fenced','restored-fenced-ready','checking-restored-fenced'].includes(phase)) transport.accept(message, socket);
      else socket.destroy?.();
      return;
    }
    if (phase === 'waiting' && (validStart(message)||validRestoredStart(message)||validPolicyStart(message))) {
      phase = 'starting'; task = start(message).catch(fail); return;
    }
    if(dispatchRestoredControl(message))return;
    if(phase==='fenced-ready'&&validOperation(message,'owned-api-check-fenced',bootId)){
      phase='checking-fenced';task=verifyFenced(message,false).catch(fail);return;
    }
    if(phase==='fenced-ready'&&validOperation(message,'owned-api-admit',bootId)){
      phase='admitting';task=verifyFenced(message,true).catch(fail);return;
    }
    if (phase === 'ready' && validOperation(message, 'owned-api-drain', bootId)) {
      phase = 'draining'; task = drain(message).catch(fail); return;
    }
    if (phase === 'drained' && validOperation(message, 'owned-api-close', bootId) && message.operationId === operationId) {
      phase = 'closing'; task = close().catch(fail);
    }
    // Unknown, repeated or stale messages never start another operation.
  }
  function disconnect() {
    orphaned = true;
    // The parent died: block future work and make a best-effort graceful
    // shutdown. An absent parent receives no positive completion evidence.
    void task.then(async () => {
      if (phase !== 'closed' && runtime && transport && !['failed','closing'].includes(phase)) {
        await finishOrphan();
      }
      cleanupListeners();
    }).catch(fail);
  }
  process.on('message', onMessage); process.once('disconnect', disconnect);
}
