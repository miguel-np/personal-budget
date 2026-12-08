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
export async function stableDigest(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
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
export type ImportFailureOutcome = 'rejected' | 'partial' | 'unknown';

export class ImportRequestError extends Error {
  public constructor(
    message: string,
    public readonly outcome: ImportFailureOutcome,
    public readonly result?: ImportResult,
  ) {
    super(message);
    this.name = 'ImportRequestError';
  }
}

function importResultFrom(value: unknown): ImportResult | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  const counts = [candidate.added, candidate.updated, candidate.errors];
  if (!counts.every((count) => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)) return undefined;
  const added = candidate.added as number;
  const updated = candidate.updated as number;
  const errors = candidate.errors as number;
  return {
    added,
    updated,
    errors,
    submitted: typeof candidate.submitted === 'number' && Number.isSafeInteger(candidate.submitted)
      ? candidate.submitted : added + updated + errors,
    dryRun: candidate.dryRun === true,
  };
}

export async function sendImport(
  path: '/api/v1/import/preview' | '/api/v1/import/commit',
  accountId: string,
  records: readonly ImportRecord[],
  sourceOptions?: ImportSourceOptions,
): Promise<ImportResult> {
  const committing = path.endsWith('/commit');
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ accountId, records, ...(sourceOptions ?? {}) }),
    });
  } catch {
    throw new ImportRequestError(
      committing
        ? 'No se recibió una respuesta de la confirmación. El resultado de la escritura es incierto; no vuelvas a enviarla sin revisar Actual.'
        : 'No se ha podido contactar con la API local para previsualizar la importación.',
      committing ? 'unknown' : 'rejected',
    );
  }

  let payload: ApiResponse<ImportResult> & { result?: unknown };
  try {
    payload = await response.json() as ApiResponse<ImportResult> & { result?: unknown };
  } catch {
    throw new ImportRequestError(
      committing
        ? 'La respuesta de confirmación no se pudo interpretar. El resultado de la escritura es incierto; revisa Actual antes de continuar.'
        : 'La API local no devolvió una respuesta válida para la previsualización.',
      committing ? 'unknown' : 'rejected',
    );
  }

  if (!response.ok) {
    const partialResult = importResultFrom(payload.result);
    const outcome: ImportFailureOutcome = committing && partialResult
      ? 'partial'
      : committing && (response.status >= 500 || response.status === 408)
        ? 'unknown'
        : 'rejected';
    const fallback = outcome === 'partial'
      ? 'Actual informó de un resultado parcial. Revisa los movimientos afectados antes de volver a confirmar.'
      : outcome === 'unknown'
        ? 'El resultado de la confirmación es incierto. Revisa Actual antes de volver a enviar.'
        : 'La API local rechazó la importación.';
    throw new ImportRequestError(payload.error?.message ?? fallback, outcome, partialResult);
  }

  const result = importResultFrom(payload.data);
  if (!result) {
    throw new ImportRequestError(
      committing
        ? 'Actual pudo recibir la escritura, pero no se obtuvo un resultado verificable. Revisa Actual antes de volver a enviar.'
        : 'La API local no devolvió una previsualización verificable.',
      committing ? 'unknown' : 'rejected',
    );
  }
  if (committing && result.errors > 0) {
    throw new ImportRequestError('Actual informó de errores durante la confirmación. Revisa el resultado y los movimientos en Actual antes de continuar.', 'partial', result);
  }
  return result;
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
