import { parseCsvMoney, parseDate, type DateFormat } from './csv-import.js';
import type { OfxParseResult } from './ofx-import.js';
import { stableHash } from './movement-api.js';
import type { ImportRecord, ImportSourceOptions, MovementCategory } from './movement-types.js';

export interface CsvColumns {
  date: string;
  description: string;
  amount: string;
  debit: string;
  credit: string;
  category: string;
}
export const EMPTY_COLUMNS: CsvColumns = { date: '', description: '', amount: '', debit: '', credit: '', category: '' };

export type OfxCurrencyState = 'ok' | 'mismatch' | 'unverified';

function findHeader(headers: readonly string[], candidates: readonly string[]): string {
  const normalized = headers.map((header) => header.trim().toLocaleLowerCase('es'));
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
  };
}
function selectorValue(row: readonly string[], index: string): string {
  if (index === '') return '';
  return row[Number(index)]?.trim() ?? '';
}

export interface CsvOptions {
  readonly columns: CsvColumns;
  readonly dateFormat: DateFormat;
  readonly decimalSeparator: ',' | '.';
  readonly invertSign: boolean;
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
function rowRecord(
  row: readonly string[], rowNumber: number, options: CsvOptions, categoryMap: ReadonlyMap<string, string>, errors: string[],
): ImportRecord | null {
  const { columns } = options;
  const rawDate = selectorValue(row, columns.date);
  const parsedDate = parseDate(rawDate, options.dateFormat);
  const description = selectorValue(row, columns.description);
  const amountMinor = rowAmount(row, options);
  const rawCategory = selectorValue(row, columns.category);
  const matchedCategory = rawCategory ? categoryMap.get(rawCategory.toLocaleLowerCase('es')) : undefined;
  if (!parsedDate) errors.push('Fila ' + rowNumber + ': fecha "' + rawDate + '" no válida.');
  if (amountMinor === null || amountMinor === 0) errors.push('Fila ' + rowNumber + ': importe no válido.');
  if (!description) errors.push('Fila ' + rowNumber + ': falta el concepto.');
  if (rawCategory && !matchedCategory) errors.push('Fila ' + rowNumber + ': la categoría "' + rawCategory + '" no coincide con Actual Budget.');
  if (!parsedDate || amountMinor === null || amountMinor === 0 || !description || (rawCategory && !matchedCategory)) return null;
  const importedId = 'personal-budget-csv:' + stableHash(String(rowNumber) + '|' + parsedDate + '|' + amountMinor + '|' + description + '|' + (matchedCategory ?? ''));
  return {
    date: parsedDate,
    amount: amountMinor,
    payee_name: description.slice(0, 200),
    imported_payee: description.slice(0, 500),
    imported_id: importedId,
    ...(matchedCategory ? { category: matchedCategory } : {}),
  };
}
export function buildCsvRecords(csvRows: readonly (readonly string[])[], categories: readonly MovementCategory[], options: CsvOptions): ImportRecord[] {
  const { columns } = options;
  if (columns.date === '' || columns.description === '') throw new Error('Asigna las columnas de fecha y concepto.');
  if (columns.amount === '' && columns.debit === '' && columns.credit === '') throw new Error('Asigna una columna de importe o de cargo/abono.');
  const categoryMap = new Map(categories.map((category) => [category.name.trim().toLocaleLowerCase('es'), category.id]));
  const records: ImportRecord[] = [];
  const errors: string[] = [];
  for (const [index, row] of csvRows.entries()) {
    const record = rowRecord(row, index + 2, options, categoryMap, errors);
    if (record) records.push(record);
  }
  if (errors.length) throw new Error(errors.slice(0, 8).join(' ') + (errors.length > 8 ? ' Y ' + (errors.length - 8) + ' errores más.' : ''));
  if (records.length === 0) throw new Error('No hay movimientos válidos que importar.');
  if (records.length > 2_000) throw new Error('El CSV supera el máximo de 2.000 movimientos por importación.');
  return records;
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
