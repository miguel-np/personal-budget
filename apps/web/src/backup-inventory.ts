import { readMovementBudgetSnapshot, sameMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

export interface BackupEntry {
  label: string; sizeBytes: number; modifiedAt: string;
  checksum: 'present' | 'missing' | 'unsafe'; verification: 'not_verified';
}
export interface BackupInventory {
  availability: 'available' | 'unavailable'; complete: boolean;
  totalRecognized: number | null; otherCandidateCount: number | null; entries: BackupEntry[];
  key: 'present_structurally' | 'missing' | 'unsafe' | 'unknown'; operation: 'not_available_from_web' | 'create_available';
  creation?: { available: boolean; reason: CreationReason };
  restoration?: RestoreCapability;
}
export interface RestoreSelection { label: string; archiveSelectionId: string }
interface RestoreCapability { available: boolean; reason: string; selections: RestoreSelection[] }
const restoreReasons = new Set<unknown>(['ready','owner_unverified','budget_unavailable','key_unavailable','space_unavailable','maintenance_pending','inventory_unavailable','no_eligible_archive','unsupported']);
const restoreId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
function validRestoration(value: unknown): boolean {
  const item=record(value);
  if(!item||!exactKeys(item,['available','reason','selections'])||typeof item.available!=='boolean'||!restoreReasons.has(item.reason)||
    !Array.isArray(item.selections)||item.selections.length>100||item.available!==(item.reason==='ready')||
    item.available!==(item.selections.length>0))return false;
  const labels=new Set<string>(),ids=new Set<string>();
  for(const raw of item.selections){
    const row=record(raw);
    if(!row||!exactKeys(row,['label','archiveSelectionId'])||!canonicalLabel(row.label)||typeof row.archiveSelectionId!=='string'||
      !restoreId.test(row.archiveSelectionId)||labels.has(row.label)||ids.has(row.archiveSelectionId))return false;
    labels.add(row.label);ids.add(row.archiveSelectionId);
  }
  return true;
}
export function restoreSelections(value: BackupInventory | null): RestoreSelection[] {
  if(value?.availability!=='available'||!value.complete||value.totalRecognized!==value.entries.length||
    value.otherCandidateCount!==0||value.key!=='present_structurally'||value.restoration?.available!==true)return [];
  const labels=new Set(value.entries.filter(entry=>entry.checksum==='present').map(entry=>entry.label));
  return value.restoration.selections.every(row=>labels.has(row.label))?value.restoration.selections:[];
}
type CreationReason = 'ready' | 'owner_unverified' | 'budget_unavailable' | 'key_unavailable' | 'space_unavailable' | 'maintenance_pending' | 'unsupported';
const creationReasons = new Set<unknown>(['ready','owner_unverified','budget_unavailable','key_unavailable','space_unavailable','maintenance_pending','unsupported']);
function validCreation(value: unknown): boolean {
  const item = record(value);
  return Boolean(item && exactKeys(item,['available','reason']) && typeof item.available === 'boolean' &&
    creationReasons.has(item.reason) && item.available === (item.reason === 'ready'));
}
export function canCreateBackup(value: BackupInventory | null): boolean {
  return value?.availability === 'available' && value.operation === 'create_available' &&
    value.creation?.available === true && value.creation.reason === 'ready' &&
    (value.key === 'present_structurally' || (value.key === 'missing' && value.complete &&
      value.totalRecognized === 0 && value.otherCandidateCount === 0));
}
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}
const MAX_SCAN = 2_000;
function isCount(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_SCAN);
}
function isoUtc(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function canonicalLabel(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^personal-budget-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tar\.gz\.enc$/u.exec(value);
  return Boolean(match && isoUtc(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`));
}
function validEntry(value: unknown): value is BackupEntry {
  const item = record(value);
  return Boolean(item && exactKeys(item, ['label', 'sizeBytes', 'modifiedAt', 'checksum', 'verification']) && canonicalLabel(item.label) && typeof item.sizeBytes === 'number' && Number.isSafeInteger(item.sizeBytes) && item.sizeBytes > 0 && isoUtc(item.modifiedAt) && (item.checksum === 'present' || item.checksum === 'missing' || item.checksum === 'unsafe') && item.verification === 'not_verified');
}
function validInventoryStructure(value: Record<string, unknown>): boolean {
  return exactKeys(value, ['availability','complete','totalRecognized','otherCandidateCount','entries','key','operation', ...(Object.hasOwn(value,'creation') ? ['creation'] : []), ...(Object.hasOwn(value,'restoration') ? ['restoration'] : [])]) &&
    (value.availability === 'available' || value.availability === 'unavailable') && typeof value.complete === 'boolean' &&
    isCount(value.totalRecognized) && isCount(value.otherCandidateCount) && Array.isArray(value.entries) && value.entries.length <= 100 && value.entries.every(validEntry);
}
function validInventoryCapabilities(value: Record<string, unknown>): boolean {
  return (value.key === 'present_structurally' || value.key === 'missing' || value.key === 'unsafe' || value.key === 'unknown') &&
    (value.operation === 'not_available_from_web' || value.operation === 'create_available') &&
    (!Object.hasOwn(value,'creation') || validCreation(value.creation)) &&
    (!Object.hasOwn(value,'restoration') || validRestoration(value.restoration)) &&
    (value.operation === 'create_available') === (record(value.creation)?.available === true);
}
function validInventoryFields(value: Record<string, unknown>): value is Record<string, unknown> & BackupInventory {
  return validInventoryStructure(value) && validInventoryCapabilities(value);
}
function consistentInventory(value: BackupInventory): boolean {
  const { availability, complete, totalRecognized, otherCandidateCount, entries, key } = value;
  if (availability === 'unavailable') return !complete && totalRecognized === null && otherCandidateCount === null && entries.length === 0 && key === 'unknown';
  if (key === 'unknown' || (totalRecognized ?? entries.length) + (otherCandidateCount ?? 0) > MAX_SCAN) return false;
  if (new Set(entries.map(entry => entry.label)).size !== entries.length) return false;
  if (totalRecognized !== null && (entries.length !== Math.min(totalRecognized, 100) || otherCandidateCount === null)) return false;
  if (!complete) return true;
  return totalRecognized === entries.length && otherCandidateCount !== null && key !== 'unsafe' && entries.every(entry => entry.checksum !== 'unsafe');
}
export function parseBackupInventory(payload: unknown): BackupInventory | null {
  const body = record(payload);
  const value = body && exactKeys(body, ['data']) ? record(body.data) : null;
  if (!value || !validInventoryFields(value) || !consistentInventory(value)) return null;
  return value;
}
export class BackupBudgetChanged extends Error {}
export async function assertBudget(expected: MovementBudgetSnapshot | null, signal: AbortSignal): Promise<void> {
  if (!expected || !sameMovementBudgetSnapshot(expected, await readMovementBudgetSnapshot(signal))) throw new BackupBudgetChanged();
}
export async function readBackupInventory(budget: MovementBudgetSnapshot | null, signal: AbortSignal): Promise<BackupInventory> {
  await assertBudget(budget, signal);
  const response = await fetch('/api/v1/backups/status', { method: 'GET', cache: 'no-store', headers: { Accept: 'application/json' }, signal });
  if (!response.ok) throw new Error();
  const inventory = parseBackupInventory(await response.json().catch(() => null));
  if (!inventory) throw new Error();
  await assertBudget(budget, signal);
  return inventory;
}
