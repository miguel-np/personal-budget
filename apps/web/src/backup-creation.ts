import { assertBudget, canCreateBackup, readBackupInventory } from './backup-inventory.js';
import { readMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export function isBackupOperationId(value: unknown): value is string { return typeof value === 'string' && uuid.test(value); }
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  return Object.keys(item).length === keys.length && keys.every(key => Object.hasOwn(item,key)) ? item : null;
}
function envelope(value: unknown): unknown { return fields(value,['data'])?.data; }
export interface BackupReview {
  operationId: string; reviewToken: string; expiresInSeconds: 120;
  scope: 'all_actual_and_personal_budget'; key: 'existing' | 'will_create'; downtime: 'local_api_and_actual';
}
export type BackupPhase = 'locking'|'pausing'|'draining'|'stopping'|'archiving'|'restarting'|'resuming'|'complete'|'failed';
export interface LegacyBackupStatus {
  operationId: string; phase: BackupPhase; archive: 'not-started'|'unknown'|'verified'; runtime: 'unknown'|'available';
}
export interface RestoreStatus {
  kind: 'restore-full'; operationId: string;
  phase: 'locking'|'pausing'|'draining'|'stopping'|'safety-archiving'|'verifying-source'|'installing'|'restarting'|'resuming'|'complete'|'failed';
  safetyArchive: 'not-started'|'unknown'|'verified'; restoredData: 'not-started'|'unknown'|'installed_verified';
  runtime:'unknown'|'available'|'selection_required';
}
export type BackupStatus = LegacyBackupStatus | RestoreStatus;
function validRestoreFailure(safetyArchive: string, restoredData: string): boolean {
  return safetyArchive === 'verified' ? ['not-started','unknown','installed_verified'].includes(restoredData) :
    ['not-started','unknown'].includes(safetyArchive) && restoredData === 'not-started';
}
function validRestorePhase(phase: string, safetyArchive: string, restoredData: string, runtime: unknown): boolean {
  if (phase === 'complete') return safetyArchive === 'verified' && restoredData === 'installed_verified' && (runtime === 'available' || runtime === 'selection_required');
  if (runtime !== 'unknown') return false;
  if (phase === 'failed') return validRestoreFailure(safetyArchive, restoredData);
  if (['locking','pausing','draining','stopping'].includes(phase)) return safetyArchive === 'not-started' && restoredData === 'not-started';
  if (phase === 'safety-archiving') return safetyArchive === 'unknown' && restoredData === 'not-started';
  if (phase === 'verifying-source') return safetyArchive === 'verified' && restoredData === 'not-started';
  if (phase === 'installing') return safetyArchive === 'verified' && restoredData === 'unknown';
  return ['restarting','resuming'].includes(phase) && safetyArchive === 'verified' && restoredData === 'installed_verified';
}
function parseRestoreStatus(value: unknown): RestoreStatus | undefined {
  const item=fields(value,['kind','operationId','phase','safetyArchive','restoredData','runtime']);
  if(!item||item.kind!=='restore-full'||!isBackupOperationId(item.operationId)||typeof item.phase!=='string'||
    typeof item.restoredData!=='string'||typeof item.safetyArchive!=='string')return undefined;
  return validRestorePhase(item.phase, item.safetyArchive, item.restoredData, item.runtime) ? item as unknown as RestoreStatus : undefined;
}
export function parseBackupStatus(payload: unknown): BackupStatus | null | undefined {
  const value = envelope(payload);
  if (value === null) return null;
  if(fields(value,['kind','operationId','phase','safetyArchive','restoredData','runtime']))return parseRestoreStatus(value);
  const item = fields(value,['operationId','phase','archive','runtime']);
  if (!item || !isBackupOperationId(item.operationId) || typeof item.phase !== 'string' || typeof item.archive !== 'string') return undefined;
  if (item.phase === 'complete') return item.archive === 'verified' && item.runtime === 'available' ? item as unknown as LegacyBackupStatus : undefined;
  if (item.runtime !== 'unknown') return undefined;
  const valid = item.phase === 'failed' ? ['not-started','unknown','verified'].includes(item.archive) :
    item.phase === 'archiving' ? item.archive === 'unknown' :
      item.phase === 'restarting' || item.phase === 'resuming' ? item.archive === 'verified' :
        ['locking','pausing','draining','stopping'].includes(item.phase) && item.archive === 'not-started';
  return valid ? item as unknown as LegacyBackupStatus : undefined;
}
export async function isMaintenancePending(response: Response): Promise<boolean> {
  if (response.status !== 503) return false;
  const body = fields(await response.clone().json().catch(()=>undefined),['error']);
  const error = fields(body?.error,['code','message']);
  return error?.code === 'MAINTENANCE_PENDING' && typeof error.message === 'string';
}
export async function readBackupStatus(signal: AbortSignal): Promise<BackupStatus | null | undefined> {
  const response = await fetch('/api/v1/backups/maintenance-status',{ cache:'no-store',headers:{Accept:'application/json'},signal });
  return response.status === 200 ? parseBackupStatus(await response.json().catch(()=>undefined)) : undefined;
}
async function requestBackup(path: 'preview'|'commit', body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch('/api/v1/backups/create/'+path,{method:'POST',cache:'no-store',
    headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify(body),...(signal?{signal}:{})});
}
export async function previewBackup(budget: MovementBudgetSnapshot, signal: AbortSignal): Promise<BackupReview> {
  await assertBudget(budget,signal);
  const response = await requestBackup('preview',{expectedMovementContext:budget.movementContext},signal);
  const item = fields(envelope(await response.json().catch(()=>undefined)),['operationId','reviewToken','expiresInSeconds','scope','key','downtime']);
  if (response.status !== 200 || !item || !isBackupOperationId(item.operationId) || !isBackupOperationId(item.reviewToken) ||
    item.operationId === item.reviewToken || item.expiresInSeconds !== 120 || item.scope !== 'all_actual_and_personal_budget' ||
    item.downtime !== 'local_api_and_actual' || (item.key !== 'existing' && item.key !== 'will_create')) throw new Error();
  await assertBudget(budget,signal);
  return item as unknown as BackupReview;
}
export async function commitBackup(budget: MovementBudgetSnapshot, review: BackupReview): Promise<boolean> {
  const response = await requestBackup('commit',{expectedMovementContext:budget.movementContext,reviewToken:review.reviewToken,confirmed:true});
  const item = fields(envelope(await response.json().catch(()=>undefined)),['operationId','request']);
  return response.status === 202 && item?.operationId === review.operationId && item.request === 'submitted';
}
export async function proveNewBackupAvailable(signal: AbortSignal): Promise<boolean> {
  if (await readBackupStatus(signal) !== null) return false;
  const budget = await readMovementBudgetSnapshot(signal);
  return Boolean(budget && canCreateBackup(await readBackupInventory(budget,signal)) && await readBackupStatus(signal) === null);
}
