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
    ...(typeof candidate.manualReviewToken === 'string' ? { manualReviewToken: candidate.manualReviewToken } : {}),
  };
}

type ImportPayload = ApiResponse<ImportResult> & { result?: unknown };

async function postImportRequest(
  path: '/api/v1/import/preview' | '/api/v1/import/commit',
  accountId: string,
  records: readonly ImportRecord[],
  sourceOptions?: ImportSourceOptions,
): Promise<Response> {
  const committing = path.endsWith('/commit');
  try {
    return await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ accountId, records, ...(sourceOptions ?? {}) }),
    });
  } catch {
    const message = committing
      ? 'No se recibió una respuesta de la confirmación. El resultado de la escritura es incierto; no vuelvas a enviarla sin revisar los movimientos del presupuesto.'
      : 'No se ha podido contactar con la API local para previsualizar la importación.';
    throw new ImportRequestError(message, committing ? 'unknown' : 'rejected');
  }
}

async function readImportPayload(response: Response, committing: boolean): Promise<ImportPayload> {
  try {
    return await response.json() as ImportPayload;
  } catch {
    const message = committing
      ? 'La respuesta de confirmación no se pudo interpretar. El resultado de la escritura es incierto; revisa los movimientos del presupuesto antes de continuar.'
      : 'La API local no devolvió una respuesta válida para la previsualización.';
    throw new ImportRequestError(message, committing ? 'unknown' : 'rejected');
  }
}

function importHttpFailure(response: Response, payload: ImportPayload, committing: boolean): ImportRequestError {
  const partialResult = importResultFrom(payload.result);
  let outcome: ImportFailureOutcome = 'rejected';
  let fallback = 'La API local rechazó la importación.';
  if (committing && partialResult) {
    outcome = 'partial';
    fallback = 'Solo se ha confirmado una parte de la operación. Revisa los movimientos afectados antes de volver a confirmar.';
  } else if (committing && (response.status >= 500 || response.status === 408)) {
    outcome = 'unknown';
    fallback = 'El resultado de la confirmación es incierto. Revisa los movimientos del presupuesto antes de volver a enviar.';
  }
  return new ImportRequestError(payload.error?.message ?? fallback, outcome, partialResult);
}

function verifiedImportResult(payload: ImportPayload, committing: boolean): ImportResult {
  const result = importResultFrom(payload.data);
  if (!result) {
    const message = committing
      ? 'No se pudo comprobar el resultado. Es posible que se hayan guardado cambios. Revisa los movimientos del presupuesto antes de volver a enviar.'
      : 'La API local no devolvió una previsualización verificable.';
    throw new ImportRequestError(message, committing ? 'unknown' : 'rejected');
  }
  if (committing && result.errors > 0) {
    throw new ImportRequestError(
      'Se produjeron errores al confirmar. Revisa el resultado y los movimientos del presupuesto antes de continuar.',
      'partial',
      result,
    );
  }
  return result;
}

export class ImportBudgetChangedError extends Error {}

export class MovementContextChangedError extends Error {}

export function requireMovementContext(value: string | null): string {
  if (value === null || !/^[a-f0-9]{64}$/u.test(value)) throw new MovementContextChangedError();
  return value;
}

export async function sendImport(
  path: '/api/v1/import/preview' | '/api/v1/import/commit',
  accountId: string,
  records: readonly ImportRecord[],
  sourceOptions?: ImportSourceOptions,
): Promise<ImportResult> {
  const committing = path.endsWith('/commit');
  const response = await postImportRequest(path, accountId, records, sourceOptions);
  const payload = await readImportPayload(response, committing);
  if (response.status === 409 && payload.error?.code === 'IMPORT_BUDGET_CHANGED') throw new ImportBudgetChangedError();
  if (response.status === 409 && payload.error?.code === 'MOVEMENT_CONTEXT_CHANGED') throw new MovementContextChangedError();
  if (!response.ok) throw importHttpFailure(response, payload, committing);
  return verifiedImportResult(payload, committing);
}
export async function sendTransfer(path: '/api/v1/transfers/preview' | '/api/v1/transfers/commit', request: TransferRequestPayload): Promise<TransferResult> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(request),
  });
  const payload = await response.json().catch(() => ({})) as ApiResponse<TransferResult>;
  if (response.status === 409 && payload.error?.code === 'MOVEMENT_CONTEXT_CHANGED') throw new MovementContextChangedError();
  if (!response.ok) throw new Error(payload.error?.message ?? 'La API local rechazó la transferencia.');
  if (!payload.data) throw new Error('La API local no devolvió una previsualización verificable de la transferencia.');
  return payload.data;
}
