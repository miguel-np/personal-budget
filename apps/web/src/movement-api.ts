import type {
  ImportRecord, ImportResult, ImportSourceOptions, MovementAccount, TransferRequestPayload, TransferResult,
} from './movement-types.js';

interface ApiResponse<T> {
  data?: T;
  error?: { code?: string; message?: string };
}

export function localToday(): string {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
export function newIdentifier(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? 'personal-budget-manual:' + crypto.randomUUID()
    : 'personal-budget-manual:' + Date.now().toString(36) + ':' + Math.random().toString(36).slice(2);
}
export function stableHash(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return (first >>> 0).toString(36) + (second >>> 0).toString(36);
}
export function parseMoney(raw: string): number | null {
  let value = raw.trim().replace(/[\s€$£]/g, '');
  if (!value) return null;
  if (value.startsWith('(') && value.endsWith(')')) value = '-' + value.slice(1, -1);
  if (value.includes(',') && value.includes('.')) {
    if (value.lastIndexOf(',') > value.lastIndexOf('.')) value = value.replace(/\./g, '').replace(',', '.');
    else value = value.replace(/,/g, '');
  } else if (value.includes(',')) {
    value = value.replace(',', '.');
  }
  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1_000_000_000_000) return null;
  const minor = Math.round(amount * 100);
  return Number.isSafeInteger(minor) && minor !== 0 ? minor : null;
}
export function accountCurrency(account: MovementAccount | undefined): string {
  return (account?.currencyCode ?? account?.nativeCurrencyCode)?.trim().toUpperCase() ?? '';
}
export function accountNativeCurrency(account: MovementAccount | undefined): string {
  return (account?.nativeCurrencyCode ?? account?.currencyCode)?.trim().toUpperCase() ?? '';
}
export async function sendImport(
  path: '/api/v1/import/preview' | '/api/v1/import/commit',
  accountId: string,
  records: readonly ImportRecord[],
  sourceOptions?: ImportSourceOptions,
): Promise<ImportResult> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ accountId, records, ...(sourceOptions ?? {}) }),
  });
  const payload = await response.json().catch(() => ({})) as ApiResponse<ImportResult>;
  if (!response.ok) throw new Error(payload.error?.message ?? 'La API local rechazó la importación.');
  if (!payload.data) throw new Error('La API local no devolvió un resultado verificable.');
  return payload.data;
}
export async function sendTransfer(path: '/api/v1/transfers/preview' | '/api/v1/transfers/commit', request: TransferRequestPayload): Promise<TransferResult> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(request),
  });
  const payload = await response.json().catch(() => ({})) as ApiResponse<TransferResult>;
  if (!response.ok) throw new Error(payload.error?.message ?? 'La API local rechazó la transferencia.');
  if (!payload.data) throw new Error('La API local no devolvió una previsualización verificable de la transferencia.');
  return payload.data;
}
