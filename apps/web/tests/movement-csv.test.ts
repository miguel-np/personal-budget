import { describe, expect, it } from 'vitest';
import {
  buildCsvRecords, detectColumns, EMPTY_COLUMNS, ofxCommitCurrencyError, ofxCurrencyState, ofxPreviewRecords, ofxSourceOptions,
  type CsvOptions,
} from '../src/movement-csv.js';
import type { OfxParseResult } from '../src/ofx-import.js';

const categories = [{ id: 'cat-food', name: 'Comida' }, { id: 'cat-pay', name: 'Nómina' }] as never;
const options = (overrides: Partial<CsvOptions> = {}): CsvOptions => ({
  columns: { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2' },
  dateFormat: 'iso', decimalSeparator: ',', invertSign: false, ...overrides,
});

describe('detectColumns', () => {
  it('maps English and Spanish headers case-insensitively and leaves unknown ones empty', () => {
    expect(detectColumns(['FECHA', 'Concepto', 'Importe', 'Notas'])).toEqual({
      date: '0', description: '1', amount: '2', debit: '', credit: '', category: '',
    });
    expect(detectColumns(['Booking Date', 'Payee', 'Debit', 'Credit', 'Categoría'])).toMatchObject({
      date: '0', description: '1', debit: '2', credit: '3', category: '4', amount: '',
    });
  });
});

describe('buildCsvRecords', () => {
  it('builds exact minor-unit records with stable ids that depend on row, sign and content', () => {
    const rows = [['2026-10-01', 'Café', '-1,15'], ['2026-10-01', 'Café', '-1,15']];
    const records = buildCsvRecords(rows, categories, options());
    expect(records.map((r) => r.amount)).toEqual([-115, -115]);
    expect(records[0]!.imported_id).not.toBe(records[1]!.imported_id);
    expect(buildCsvRecords(rows, categories, options())[0]!.imported_id).toBe(records[0]!.imported_id);
    expect(buildCsvRecords([['2026-10-01', 'Café', '1,15']], categories, options())[0]!.imported_id)
      .not.toBe(buildCsvRecords([['2026-10-01', 'Café', '-1,15']], categories, options())[0]!.imported_id);
  });

  it('inverts the sign only for a single amount column', () => {
    expect(buildCsvRecords([['2026-10-01', 'X', '-5,00']], categories, options({ invertSign: true }))[0]!.amount).toBe(500);
  });

  it('derives sign from debit/credit columns and rejects rows with both or neither', () => {
    const split = options({ columns: { ...EMPTY_COLUMNS, date: '0', description: '1', debit: '2', credit: '3' } });
    const records = buildCsvRecords([['2026-10-01', 'A', '10,00', ''], ['2026-10-02', 'B', '', '20,00'], ['2026-10-03', 'C', '-7,5', '']], categories, split);
    expect(records.map((r) => r.amount)).toEqual([-1_000, 2_000, -750]);
    expect(() => buildCsvRecords([['2026-10-01', 'A', '1,00', '1,00']], categories, split)).toThrow('Fila 2: importe no válido');
    expect(() => buildCsvRecords([['2026-10-01', 'A', '', '']], categories, split)).toThrow('Fila 2: importe no válido');
  });

  it('honours the declared decimal separator and rejects zero, 3 decimals and bad dates with row numbers', () => {
    expect(buildCsvRecords([['2026-10-01', 'X', '1,234.56']], categories, options({ decimalSeparator: '.' }))[0]!.amount).toBe(123_456);
    const rows = [['2026-10-01', 'ok', '1,00'], ['2026-02-30', 'bad date', '1,00'], ['2026-10-01', 'zero', '0,00'], ['2026-10-01', 'prec', '1,234'], ['2026-10-01', '', '1,00']];
    expect(() => buildCsvRecords(rows, categories, options())).toThrow(/Fila 3: fecha "2026-02-30" no válida\..*Fila 4: importe no válido\..*Fila 5: importe no válido\..*Fila 6: falta el concepto\./);
  });

  it('treats ambiguous 03/04/2026 according to the chosen format', () => {
    const row = [['03/04/2026', 'X', '1,00']];
    expect(buildCsvRecords(row, categories, options({ dateFormat: 'dmy' }))[0]!.date).toBe('2026-04-03');
    expect(buildCsvRecords(row, categories, options({ dateFormat: 'mdy' }))[0]!.date).toBe('2026-03-04');
  });

  it('tolerates short rows by reporting them instead of crashing', () => {
    expect(() => buildCsvRecords([['2026-10-01']], categories, options())).toThrow(/falta el concepto.*importe no válido|importe no válido.*falta el concepto/);
  });

  it('matches categories case-insensitively and rejects unknown ones', () => {
    const withCategory = options({ columns: { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2', category: '3' } });
    expect(buildCsvRecords([['2026-10-01', 'X', '-1,00', 'COMIDA']], categories, withCategory)[0]!.category).toBe('cat-food');
    expect(() => buildCsvRecords([['2026-10-01', 'X', '-1,00', 'Ocio']], categories, withCategory)).toThrow('la categoría "Ocio" no coincide');
  });

  it('requires column mapping, rows, and caps errors and size', () => {
    expect(() => buildCsvRecords([], categories, options({ columns: EMPTY_COLUMNS }))).toThrow('fecha y concepto');
    expect(() => buildCsvRecords([], categories, options({ columns: { ...EMPTY_COLUMNS, date: '0', description: '1' } }))).toThrow('columna de importe');
    expect(() => buildCsvRecords([], categories, options())).toThrow('No hay movimientos válidos');
    const bad = Array.from({ length: 10 }, () => ['x', 'y', '1,00']);
    expect(() => buildCsvRecords(bad, categories, options())).toThrow(/Y 2 errores más\.$/);
    const exact = Array.from({ length: 2_000 }, (_, i) => ['2026-10-01', 'n' + i, '1,00']);
    expect(buildCsvRecords(exact, categories, options())).toHaveLength(2_000);
    expect(() => buildCsvRecords([...exact, ['2026-10-01', 'extra', '1,00']], categories, options())).toThrow('2.000 movimientos');
  });

  it('truncates long descriptions to the API limits', () => {
    const [record] = buildCsvRecords([['2026-10-01', 'a'.repeat(600), '1,00']], categories, options());
    expect(record!.payee_name).toHaveLength(200);
    expect(record!.imported_payee).toHaveLength(500);
  });
});

describe('OFX currency gating', () => {
  const parsed = (currencyCode?: string, count = 1): OfxParseResult => ({
    ...(currencyCode ? { currencyCode } : {}),
    records: Array.from({ length: count }, (_, i) => ({ date: '2026-10-01', amount: -100, payee_name: 'p', imported_id: 'id' + i })),
  } as never);

  it('classifies ok / mismatch / unverified', () => {
    expect(ofxCurrencyState(parsed('EUR'), 'EUR')).toBe('ok');
    expect(ofxCurrencyState(parsed('USD'), 'EUR')).toBe('mismatch');
    expect(ofxCurrencyState(parsed(), 'EUR')).toBe('unverified');
    expect(ofxCurrencyState(parsed('EUR'), '')).toBe('unverified');
  });

  it('blocks previews on mismatch or unacknowledged unverified currency and copies records otherwise', () => {
    expect(() => ofxPreviewRecords(null, 'EUR', false)).toThrow('Carga primero');
    expect(() => ofxPreviewRecords(parsed('EUR', 0), 'EUR', false)).toThrow('no contiene operaciones');
    expect(() => ofxPreviewRecords(parsed('USD'), 'EUR', true)).toThrow('no coincide');
    expect(() => ofxPreviewRecords(parsed(), 'EUR', false)).toThrow('No se ha podido verificar');
    const source = parsed();
    const out = ofxPreviewRecords(source, 'EUR', true);
    expect(out).toEqual(source.records);
    expect(out[0]).not.toBe(source.records[0]);
  });

  it('re-checks at commit time', () => {
    expect(() => ofxCommitCurrencyError(null, 'EUR', true)).toThrow('Vuelve a cargarlo');
    expect(ofxCommitCurrencyError(parsed('USD'), 'EUR', true)).toContain('ya no coincide');
    expect(ofxCommitCurrencyError(parsed(), 'EUR', false)).toContain('confirmar');
    expect(ofxCommitCurrencyError(parsed(), 'EUR', true)).toBeNull();
    expect(ofxCommitCurrencyError(parsed('EUR'), 'EUR', false)).toBeNull();
  });

  it('only allows unverified currency when acknowledged', () => {
    expect(ofxSourceOptions(parsed(), 'unverified', true)).toEqual({ sourceFormat: 'ofx', allowUnverifiedCurrency: true });
    expect(ofxSourceOptions(parsed('EUR'), 'ok', true)).toEqual({ sourceFormat: 'ofx', sourceCurrencyCode: 'EUR', allowUnverifiedCurrency: false });
  });
});
