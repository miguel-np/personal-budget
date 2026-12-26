import { parseCsvMoney, parseDate, type DateFormat } from './csv-import.js';
import type { OfxParseResult } from './ofx-import.js';
import { stableDigest } from './stable-digest.js';
import type { ImportRecord, ImportSourceOptions, MovementCategory } from './types.js';

export interface CsvColumns {
  date: string;
  description: string;
  amount: string;
  debit: string;
  credit: string;
  category: string;
  sourceId: string;
}
export const EMPTY_COLUMNS: CsvColumns = { date: '', description: '', amount: '', debit: '', credit: '', category: '', sourceId: '' };

export type OfxCurrencyState = 'ok' | 'mismatch' | 'unverified';
export type CsvDuplicatePolicy = 'omit' | 'keep';
export interface CsvRejectedRow {
  readonly rowNumber: number;
  readonly reason: string;
}
export interface CsvDuplicateGroup {
  readonly rowNumbers: readonly number[];
}
export interface CsvBuildResult {
  readonly records: readonly ImportRecord[];
  readonly rejected: readonly CsvRejectedRow[];
  readonly duplicateGroups: readonly CsvDuplicateGroup[];
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');
}
function normalizeSourceId(value: string): string {
  return value.normalize('NFKC').trim();
}
function findHeader(headers: readonly string[], candidates: readonly string[]): string {
  const normalized = headers.map(normalizeText);
  const index = normalized.findIndex((header) => candidates.some((candidate) => header === candidate || header.includes(candidate)));
  return index >= 0 ? String(index) : '';
}
export function detectColumns(headerRow: readonly string[]): CsvColumns {
  return {
    date: findHeader(headerRow, ['date', 'fecha', 'booking date', 'transaction date']),
    description: findHeader(headerRow, ['description', 'concepto', 'concept', 'payee', 'beneficiario', 'counterparty', 'merchant']),
    amount: findHeader(headerRow, ['amount', 'importe', 'monto', 'amount eur']),
    debit: findHeader(headerRow, ['debit', 'cargo', 'debe', 'outflow']),
    credit: findHeader(headerRow, ['credit', 'abono', 'haber', 'inflow']),
    category: findHeader(headerRow, ['category', 'categoría', 'categoria']),
    sourceId: findHeader(headerRow, ['fitid', 'transaction id', 'transactionid', 'operation id', 'movement id', 'id de operación', 'id movimiento', 'reference id']),
  };
}
function selectorValue(row: readonly string[], index: string): string {
  if (index === '') return '';
  return row[Number(index)]?.trim() ?? '';
}

export interface CsvOptions {
  readonly accountId: string;
  readonly expectedColumns?: number;
  readonly columns: CsvColumns;
  readonly dateFormat: DateFormat;
  readonly decimalSeparator: ',' | '.';
  readonly invertSign: boolean;
}

interface Candidate {
  readonly rowNumber: number;
  readonly identityKey: string;
  readonly payloadSignature: string;
  readonly record: Omit<ImportRecord, 'imported_id'>;
}
function splitAmount(row: readonly string[], columns: CsvColumns, separator: ',' | '.'): number | null {
  const debitText = selectorValue(row, columns.debit);
  const creditText = selectorValue(row, columns.credit);
  const debit = debitText ? parseCsvMoney(debitText, separator) : 0;
  const credit = creditText ? parseCsvMoney(creditText, separator) : 0;
  if (debit === null || credit === null) return null;
  if (debitText && creditText && debit !== 0 && credit !== 0) return null;
  if (credit !== 0) return Math.abs(credit);
  if (debit !== 0) return -Math.abs(debit);
  return null;
}
function rowAmount(row: readonly string[], options: CsvOptions): number | null {
  const { columns, decimalSeparator } = options;
  if (columns.amount === '') return splitAmount(row, columns, decimalSeparator);
  const parsedAmount = parseCsvMoney(selectorValue(row, columns.amount), decimalSeparator);
  if (parsedAmount === null) return null;
  return options.invertSign ? -parsedAmount : parsedAmount;
}
function rowCandidate(
  row: readonly string[], rowNumber: number, options: CsvOptions, categoryMap: ReadonlyMap<string, string | null>,
): { candidate?: Candidate; rejected: readonly string[] } {
  const { columns } = options;
  const rejected: string[] = [];
  if (options.expectedColumns !== undefined && row.length !== options.expectedColumns) {
    return { rejected: ['el número de columnas no coincide con la cabecera'] };
  }
  const parsedDate = parseDate(selectorValue(row, columns.date), options.dateFormat);
  const description = selectorValue(row, columns.description);
  const amountMinor = rowAmount(row, options);
  const rawCategory = selectorValue(row, columns.category);
  const matchedCategory = rawCategory ? categoryMap.get(normalizeText(rawCategory)) : undefined;
  const sourceId = selectorValue(row, columns.sourceId);
  if (!parsedDate) rejected.push('fecha no válida');
  if (amountMinor === null || amountMinor === 0) rejected.push('importe no válido');
  if (!description) rejected.push('falta el concepto');
  if (description.length > 500) rejected.push('el concepto supera los 500 caracteres');
  if (sourceId.length > 500) rejected.push('el identificador de origen supera los 500 caracteres');
  if (matchedCategory === null) rejected.push('varias categorías tienen ese nombre; corrige la categoría en el CSV o deja su columna sin asignar');
  else if (rawCategory && !matchedCategory) rejected.push('categoría no reconocida');
  if (rejected.length || !parsedDate || amountMinor === null || amountMinor === 0) return { rejected };

  const normalizedDescription = normalizeText(description);
  const normalizedSourceId = normalizeSourceId(sourceId);
  const identityKey = normalizedSourceId
    ? JSON.stringify([options.accountId, 'source', normalizedSourceId])
    : JSON.stringify([options.accountId, 'content', parsedDate, amountMinor, normalizedDescription]);
  // Category is deliberately part of the payload signature, not identity. A
  // category remapping must not mint a new transaction ID, but conflicting
  // categories for the same source identity must be reviewed rather than chosen.
  const payloadSignature = JSON.stringify([parsedDate, amountMinor, description, matchedCategory ?? null]);
  return {
    candidate: {
      rowNumber,
      identityKey,
      payloadSignature,
      record: {
        date: parsedDate,
        amount: amountMinor,
        payee_name: description.slice(0, 200),
        imported_payee: description,
        ...(matchedCategory ? { category: matchedCategory } : {}),
      },
    },
    rejected: [],
  };
}

function validateCsvOptions(options: CsvOptions): void {
  const { columns } = options;
  if (!options.accountId.trim()) throw new Error('Selecciona una cuenta destino antes de analizar el CSV.');
  if (columns.date === '' || columns.description === '') throw new Error('Asigna las columnas de fecha y concepto.');
  if (columns.amount === '' && columns.debit === '' && columns.credit === '') throw new Error('Asigna una columna de importe o de cargo/abono.');
  if (columns.amount !== '' && (columns.debit !== '' || columns.credit !== '')) {
    throw new Error('Asigna el importe firmado o las columnas de cargo/abono, pero no ambas opciones.');
  }
  const mappedColumns = [columns.date, columns.description, columns.amount, columns.debit, columns.credit, columns.category, columns.sourceId].filter(Boolean);
  if (new Set(mappedColumns).size !== mappedColumns.length) {
    throw new Error('Asigna cada campo a una columna distinta; no reutilices una columna para varios datos.');
  }
}

function collectCsvCandidates(
  csvRows: readonly (readonly string[])[],
  categories: readonly MovementCategory[],
  options: CsvOptions,
): { candidates: Candidate[]; rejected: CsvRejectedRow[] } {
  const categoryMap = new Map<string, string | null>();
  for (const { id, name } of categories) {
    const key = normalizeText(name);
    const previous = categoryMap.get(key);
    categoryMap.set(key, previous === undefined || previous === id ? id : null);
  }
  const candidates: Candidate[] = [];
  const rejected: CsvRejectedRow[] = [];
  for (const [index, row] of csvRows.entries()) {
    const rowNumber = index + 2;
    const parsed = rowCandidate(row, rowNumber, options, categoryMap);
    if (parsed.candidate) candidates.push(parsed.candidate);
    else rejected.push({ rowNumber, reason: parsed.rejected.join('; ') });
  }
  return { candidates, rejected };
}

function groupCsvCandidates(
  candidates: readonly Candidate[],
  rejected: CsvRejectedRow[],
): { accepted: Candidate[]; duplicateGroups: CsvDuplicateGroup[] } {
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const group = groups.get(candidate.identityKey) ?? [];
    group.push(candidate);
    groups.set(candidate.identityKey, group);
  }
  const duplicateGroups: CsvDuplicateGroup[] = [];
  const accepted: Candidate[] = [];
  for (const group of groups.values()) {
    if (group.some((candidate) => candidate.payloadSignature !== group[0]!.payloadSignature)) {
      rejected.push(...group.map((candidate) => ({
        rowNumber: candidate.rowNumber,
        reason: 'colisión de identidad: el mismo identificador corresponde a datos distintos',
      })));
      continue;
    }
    if (group.length > 1) {
      duplicateGroups.push({ rowNumbers: group.map((candidate) => candidate.rowNumber).sort((a, b) => a - b) });
    }
    accepted.push(...group);
  }
  return { accepted, duplicateGroups };
}

async function digestCsvCandidates(
  candidates: readonly Candidate[],
  rejected: CsvRejectedRow[],
): Promise<{ validCandidates: Candidate[]; digestByIdentity: Map<string, string> }> {
  const digestByIdentity = new Map<string, string>();
  const identityByDigest = new Map<string, string>();
  const collidedDigests = new Set<string>();
  for (const candidate of candidates) {
    let digest = digestByIdentity.get(candidate.identityKey);
    if (!digest) {
      digest = await stableDigest(candidate.identityKey);
      digestByIdentity.set(candidate.identityKey, digest);
    }
    const previousIdentity = identityByDigest.get(digest);
    if (previousIdentity !== undefined && previousIdentity !== candidate.identityKey) collidedDigests.add(digest);
    else identityByDigest.set(digest, candidate.identityKey);
  }
  const validCandidates = candidates.filter((candidate) => {
    const digest = digestByIdentity.get(candidate.identityKey)!;
    if (!collidedDigests.has(digest)) return true;
    rejected.push({ rowNumber: candidate.rowNumber, reason: 'colisión de identificador: revisa esta fila antes de importar' });
    return false;
  });
  return { validCandidates, digestByIdentity };
}

function createCsvImportRecords(
  candidates: readonly Candidate[],
  duplicateGroups: readonly CsvDuplicateGroup[],
  digestByIdentity: ReadonlyMap<string, string>,
  duplicatePolicy: CsvDuplicatePolicy | null,
): ImportRecord[] {
  const records: ImportRecord[] = [];
  const duplicateRows = new Set(duplicateGroups.flatMap((group) => group.rowNumbers));
  const emitted = new Set<string>();
  const occurrence = new Map<string, number>();
  for (const candidate of candidates) {
    const identity = candidate.identityKey;
    const isDuplicateGroup = duplicateRows.has(candidate.rowNumber);
    if (isDuplicateGroup && duplicatePolicy !== 'keep' && emitted.has(identity)) continue;
    const copyNumber = (occurrence.get(identity) ?? 0) + 1;
    occurrence.set(identity, copyNumber);
    const baseId = 'personal-budget-csv:' + digestByIdentity.get(identity)!;
    const importedId = baseId + ':copy:' + (isDuplicateGroup && duplicatePolicy === 'keep' ? copyNumber : 1);
    if (emitted.has(identity) && !isDuplicateGroup) continue;
    records.push({ ...candidate.record, imported_id: importedId });
    emitted.add(identity);
  }
  return records;
}

export async function buildCsvRecords(
  csvRows: readonly (readonly string[])[],
  categories: readonly MovementCategory[],
  options: CsvOptions,
  duplicatePolicy: CsvDuplicatePolicy | null = null,
): Promise<CsvBuildResult> {
  if (csvRows.length > 2_000) throw new Error('El CSV supera el máximo de 2.000 movimientos por importación.');
  validateCsvOptions(options);
  const collected = collectCsvCandidates(csvRows, categories, options);
  const grouped = groupCsvCandidates(collected.candidates, collected.rejected);
  const digested = await digestCsvCandidates(grouped.accepted, collected.rejected);
  const records = createCsvImportRecords(digested.validCandidates, grouped.duplicateGroups, digested.digestByIdentity, duplicatePolicy);
  if (records.length > 2_000) throw new Error('El CSV supera el máximo de 2.000 movimientos por importación.');
  return {
    records,
    rejected: collected.rejected.sort((a, b) => a.rowNumber - b.rowNumber),
    duplicateGroups: grouped.duplicateGroups,
  };
}

export function ofxCurrencyState(parsed: OfxParseResult, selectedCurrency: string): OfxCurrencyState {
  if (!parsed.currencyCode || !selectedCurrency) return 'unverified';
  return parsed.currencyCode === selectedCurrency ? 'ok' : 'mismatch';
}
export function ofxSourceOptions(parsed: OfxParseResult, state: OfxCurrencyState, acknowledged: boolean): ImportSourceOptions {
  return {
    sourceFormat: 'ofx',
    ...(parsed.currencyCode ? { sourceCurrencyCode: parsed.currencyCode } : {}),
    allowUnverifiedCurrency: state === 'unverified' && acknowledged,
  };
}
export function ofxPreviewRecords(parsed: OfxParseResult | null, selectedCurrency: string, acknowledged: boolean): ImportRecord[] {
  if (!parsed) throw new Error('Carga primero un archivo OFX válido.');
  if (parsed.records.length === 0) throw new Error('El OFX no contiene operaciones importables. Revisa los registros rechazados.');
  const state = ofxCurrencyState(parsed, selectedCurrency);
  if (state === 'mismatch') {
    throw new Error('La divisa del extracto (' + parsed.currencyCode + ') no coincide con la divisa nativa de la cuenta destino (' + selectedCurrency + '). No se ha escrito ningún cambio.');
  }
  if (state === 'unverified' && !acknowledged) {
    throw new Error('No se ha podido verificar la divisa de origen. Confirma explícitamente que el extracto corresponde a la cuenta y divisa destino antes de continuar.');
  }
  return parsed.records.map((record) => ({ ...record }));
}
// Returns an error message when the OFX currency check fails at commit time.
export function ofxCommitCurrencyError(parsed: OfxParseResult | null, selectedCurrency: string, acknowledged: boolean): string | null {
  if (!parsed || !parsed.records.length) throw new Error('El archivo OFX ya no contiene registros validados. Vuelve a cargarlo.');
  const state = ofxCurrencyState(parsed, selectedCurrency);
  if (state === 'mismatch') return 'La divisa del extracto ya no coincide con la cuenta destino. No se ha escrito ningún cambio.';
  if (state === 'unverified' && !acknowledged) return 'Debes confirmar la divisa del extracto antes de importar.';
  return null;
}
