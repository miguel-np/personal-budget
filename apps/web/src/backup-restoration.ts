import { assertBudget, type RestoreSelection } from './backup-inventory.js';
import { isBackupOperationId } from './backup-creation.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';

export interface RestoreReview {
  operationId: string; reviewToken: string; expiresInSeconds:120; archiveSelectionId:string;
  scope:'replace_all_actual_and_personal_budget';
  source:{createdAt:string;sizeBytes:number;schemaVersion:4;verification:'authenticated_same_approved_runtime'};
  safetyBackup:'required_verified_before_restore';downtime:'local_api_and_actual';
}
function fields(value:unknown,keys:readonly string[]):Record<string,unknown>|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const row=value as Record<string,unknown>;
  return Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key))?row:null;
}
async function request(path:'preview'|'commit',body:unknown,signal?:AbortSignal):Promise<Response>{
  return fetch('/api/v1/backups/restore/'+path,{method:'POST',cache:'no-store',headers:{Accept:'application/json','Content-Type':'application/json'},
    body:JSON.stringify(body),...(signal?{signal}:{})});
}
function validRestoreSource(source:Record<string,unknown>,sizeBytes:number):boolean{
  return source.schemaVersion===4&&source.verification==='authenticated_same_approved_runtime'&&
    typeof source.createdAt==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(source.createdAt)&&
    Number.isFinite(Date.parse(source.createdAt))&&new Date(source.createdAt).toISOString()===source.createdAt&&
    typeof source.sizeBytes==='number'&&Number.isSafeInteger(source.sizeBytes)&&source.sizeBytes>0&&source.sizeBytes===sizeBytes;
}
export async function previewRestore(budget:MovementBudgetSnapshot,selection:RestoreSelection,sizeBytes:number,signal:AbortSignal):Promise<RestoreReview>{
  await assertBudget(budget,signal);
  const response=await request('preview',{expectedMovementContext:budget.movementContext,archiveSelectionId:selection.archiveSelectionId},signal);
  const item=fields(fields(await response.json().catch(()=>undefined),['data'])?.data,['operationId','reviewToken','expiresInSeconds','archiveSelectionId','scope','source','safetyBackup','downtime']);
  const source=fields(item?.source,['createdAt','sizeBytes','schemaVersion','verification']);
  if(response.status!==200||!item||!source||!isBackupOperationId(item.operationId)||!isBackupOperationId(item.reviewToken)||
    new Set([item.operationId,item.reviewToken,selection.archiveSelectionId]).size!==3||item.archiveSelectionId!==selection.archiveSelectionId||
    item.expiresInSeconds!==120||item.scope!=='replace_all_actual_and_personal_budget'||item.safetyBackup!=='required_verified_before_restore'||
    item.downtime!=='local_api_and_actual'||!validRestoreSource(source,sizeBytes))throw new Error();
  await assertBudget(budget,signal);
  return item as unknown as RestoreReview;
}
export async function commitRestore(budget:MovementBudgetSnapshot,review:RestoreReview):Promise<boolean>{
  const response=await request('commit',{expectedMovementContext:budget.movementContext,reviewToken:review.reviewToken,confirmed:true});
  const item=fields(fields(await response.json().catch(()=>undefined),['data'])?.data,['operationId','request']);
  return response.status===202&&item?.operationId===review.operationId&&item.request==='submitted';
}
