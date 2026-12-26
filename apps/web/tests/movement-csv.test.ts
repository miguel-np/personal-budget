import { describe, expect, it } from 'vitest';
import {
  buildCsvRecords, detectColumns, EMPTY_COLUMNS, ofxCommitCurrencyError, ofxCurrencyState, ofxPreviewRecords, ofxSourceOptions,
  type CsvOptions,
} from '../src/movement-csv.js';
import type { OfxParseResult } from '../src/ofx-import.js';

const categories = [{ id: 'cat-food', name: 'Comida' }, { id: 'cat-pay', name: 'Nómina' }] as never;
const options = (overrides: Partial<CsvOptions> = {}): CsvOptions => ({
  accountId: 'account-a',
  columns: { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2' },
  dateFormat: 'iso', decimalSeparator: ',', invertSign: false, ...overrides,
});

describe('detectColumns', () => {
  it('maps English and Spanish headers including optional source identifiers', () => {
    expect(detectColumns(['FECHA', 'Concepto', 'Importe', 'Notas'])).toEqual({
      date: '0', description: '1', amount: '2', debit: '', credit: '', category: '', sourceId: '',
    });
    expect(detectColumns(['Booking Date', 'Payee', 'Debit', 'Credit', 'Categoría', 'FITID'])).toMatchObject({
      date: '0', description: '1', debit: '2', credit: '3', category: '4', sourceId: '5', amount: '',
    });
    expect(detectColumns(['Operation ID', 'Date', 'Description', 'Amount']).sourceId).toBe('0');
  });
});

describe('buildCsvRecords', () => {
  it('rejects ambiguous normalized names regardless of category order and allows explicit unmapping', async () => {
    const row = ['2026-10-01', 'Compra', '-1,15', '  CAFÉ  '];
    const matching = [
      { id: 'group-a-cafe', name: 'Café' },
      { id: 'group-b-cafe', name: 'cafe\u0301' },
      { id: 'group-a-cafe', name: 'CAFÉ' },
    ] as unknown as Parameters<typeof buildCsvRecords>[1];
    const mapped = options({ columns: { ...options().columns, category: '3' } });
    for (const list of [matching, [...matching].reverse()]) {
      const result = await buildCsvRecords([row], list, mapped);
      expect(result.records).toEqual([]);
      expect(result.rejected).toEqual([{ rowNumber: 2, reason: 'varias categorías tienen ese nombre; corrige la categoría en el CSV o deja su columna sin asignar' }]);
    }
    const unambiguous = await buildCsvRecords([row], [matching[0]!, matching[2]!], mapped);
    const unmapped = await buildCsvRecords([row], matching, options());
    expect(unambiguous.records[0]?.category).toBe('group-a-cafe');
    expect(unmapped.records[0]).not.toHaveProperty('category');
    expect(unmapped.records[0]?.imported_id).toBe(unambiguous.records[0]?.imported_id);
  });

  it('uses deterministic account-scoped identities that survive row reordering and category changes', async () => {
    const rows = [
      ['2026-10-01', 'Café', '-1,15'],
      ['2026-10-02', 'Supermercado', '-20,00'],
    ];
    const first = await buildCsvRecords(rows, categories, options());
    const reordered = await buildCsvRecords([...rows].reverse(), categories, options());
    const withAddedRow = await buildCsvRecords([...rows, ['2026-10-03', 'Farmacia', '-5,00']], categories, options());
    const byPayee = (records: typeof first.records) => new Map(records.map((record) => [record.payee_name, record.imported_id]));
    expect(byPayee(reordered.records)).toEqual(byPayee(first.records));
    expect(byPayee(withAddedRow.records).get('Café')).toBe(byPayee(first.records).get('Café'));
    expect(byPayee(withAddedRow.records).get('Supermercado')).toBe(byPayee(first.records).get('Supermercado'));

    const categorized = await buildCsvRecords(
      [['2026-10-01', 'Café', '-1,15', 'Comida']],
      categories,
      options({ columns: { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2', category: '3' } }),
    );
    const uncategorized = await buildCsvRecords([['2026-10-01', 'Café', '-1,15']], categories, options());
    expect(categorized.records[0]?.imported_id).toBe(uncategorized.records[0]?.imported_id);
    expect(categorized.records[0]?.category).toBe('cat-food');

    const otherAccount = await buildCsvRecords(rows, categories, options({ accountId: 'account-b' }));
    expect(otherAccount.records[0]?.imported_id).not.toBe(first.records[0]?.imported_id);
  });

  it('prefers a normalized source identifier and does not expose its raw value in imported_id', async () => {
    const columns = { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2', sourceId: '3' };
    const rows = [['2026-10-01', 'Café', '-1,15', 'FITID-Private-123']];
    const first = await buildCsvRecords(rows, categories, options({ columns }));
    const trimmed = await buildCsvRecords([['2026-10-01', 'Café', '-1,15', ' FITID-Private-123 ']], categories, options({ columns }));
    const caseVariant = await buildCsvRecords([['2026-10-01', 'Café', '-1,15', 'fitid-private-123']], categories, options({ columns }));
    expect(first.records[0]?.imported_id).toBe(trimmed.records[0]?.imported_id);
    expect(first.records[0]?.imported_id).not.toBe(caseVariant.records[0]?.imported_id);
    expect(first.records[0]?.imported_id).not.toContain('FITID-Private-123');
  });

  it('keeps duplicate groups unresolved until the caller selects omit or keep', async () => {
    const rows = [
      ['2026-10-01', 'Café', '-1,15'],
      ['2026-10-01', 'Café', '-1,15'],
    ];
    const unresolved = await buildCsvRecords(rows, categories, options());
    expect(unresolved.duplicateGroups).toEqual([{ rowNumbers: [2, 3] }]);
    expect(unresolved.records).toHaveLength(1);

    const omitted = await buildCsvRecords(rows, categories, options(), 'omit');
    expect(omitted.records).toHaveLength(1);

    const single = await buildCsvRecords([rows[0]!], categories, options());
    expect(omitted.records[0]?.imported_id).toBe(single.records[0]?.imported_id);

    const kept = await buildCsvRecords(rows, categories, options(), 'keep');
    expect(kept.records[0]?.imported_id).toBe(single.records[0]?.imported_id);
    expect(kept.records).toHaveLength(2);
    expect(kept.records[0]?.imported_id).not.toBe(kept.records[1]?.imported_id);
    expect(kept.records.map((record) => record.imported_id)).toEqual([
      expect.stringMatching(/:copy:1$/),
      expect.stringMatching(/:copy:2$/),
    ]);
    const repeated = await buildCsvRecords(rows, categories, options(), 'keep');
    expect(repeated.records.map((record) => record.imported_id)).toEqual(kept.records.map((record) => record.imported_id));
  });

  it('rejects source-identity collisions with incompatible data instead of selecting one row', async () => {
    const columns = { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2', sourceId: '3' };
    const rows = [
      ['2026-10-01', 'Café', '-1,15', 'bank-id-1'],
      ['2026-10-02', 'Supermercado', '-20,00', 'bank-id-1'],
    ];
    const result = await buildCsvRecords(rows, categories, options({ columns }), 'keep');
    expect(result.records).toHaveLength(0);
    expect(result.rejected).toEqual([
      { rowNumber: 2, reason: 'colisión de identidad: el mismo identificador corresponde a datos distintos' },
      { rowNumber: 3, reason: 'colisión de identidad: el mismo identificador corresponde a datos distintos' },
    ]);
    expect(JSON.stringify(result.rejected)).not.toContain('bank-id-1');
    expect(JSON.stringify(result.rejected)).not.toContain('Supermercado');
  });

  it('rejects ambiguous repeated identifiers and duplicate source IDs with distinct payloads', async () => {
    const columns = { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2', sourceId: '3' };
    const rows = [
      ['2026-10-01', 'Café', '-1,15', 'source-1'],
      ['2026-10-01', 'Café', '-1,15', 'source-1'],
    ];
    const result = await buildCsvRecords(rows, categories, options({ columns }));
    expect(result.duplicateGroups).toEqual([{ rowNumbers: [2, 3] }]);
  });

  it('returns valid rows beside sanitized rejected rows, including ragged rows', async () => {
    const rows = [
      ['2026-10-01', 'Válido sintético', '-1,15'],
      ['2026-02-30', 'Fecha inválida', '-2,00'],
      ['2026-10-03', 'Importe inválido', '0,00'],
      ['2026-10-04', 'Descripción excesiva'.repeat(30), '-3,00'],
      ['2026-10-05'],
    ];
    const result = await buildCsvRecords(rows, categories, options());
    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.payee_name).toBe('Válido sintético');
    expect(result.rejected.map((entry) => entry.rowNumber)).toEqual([3, 4, 5, 6]);
    expect(result.rejected.some((entry) => entry.reason.includes('concepto'))).toBe(true);
    expect(JSON.stringify(result.rejected)).not.toContain('Descripción excesiva');
    expect(JSON.stringify(result.rejected)).not.toContain('-3,00');
  });

  it('enforces explicit column mapping, destination account, category matching and row width', async () => {
    await expect(buildCsvRecords([], categories, options({ accountId: '  ' }))).rejects.toThrow('cuenta destino');
    await expect(buildCsvRecords([], categories, options({ columns: EMPTY_COLUMNS }))).rejects.toThrow('fecha y concepto');
    await expect(buildCsvRecords([], categories, options({ columns: { ...EMPTY_COLUMNS, date: '0', description: '1' } }))).rejects.toThrow('columna de importe');

    const categorized = options({ columns: { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2', category: '3' } });
    const good = await buildCsvRecords([['2026-10-01', 'X', '-1,00', 'COMIDA']], categories, categorized);
    expect(good.records[0]?.category).toBe('cat-food');

    const badCategory = await buildCsvRecords([['2026-10-01', 'X', '-1,00', 'Ocio']], categories, categorized);
    expect(badCategory.records).toHaveLength(0);
    expect(badCategory.rejected).toEqual([{ rowNumber: 2, reason: 'categoría no reconocida' }]);

    const ragged = await buildCsvRecords([['2026-10-01', 'X', '-1,00'], ['2026-10-02', 'Y']], categories, options({ expectedColumns: 3 }));
    expect(ragged.records).toHaveLength(1);
    expect(ragged.rejected).toEqual([{ rowNumber: 3, reason: 'el número de columnas no coincide con la cabecera' }]);

    await expect(buildCsvRecords([['2026-10-01', 'X', '-1,00']], categories, options({
      columns: { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2', sourceId: '2' },
    }))).rejects.toThrow('cada campo a una columna distinta');
    await expect(buildCsvRecords([['2026-10-01', 'X', '-1,00', '-1,00']], categories, options({
      columns: { ...EMPTY_COLUMNS, date: '0', description: '1', amount: '2', debit: '3' },
    }))).rejects.toThrow('importe firmado o las columnas de cargo/abono');
  });

  it('converts signed minor units exactly and handles split debit/credit columns', async () => {
    const records = await buildCsvRecords([['2026-10-01', 'A', '-1,15']], categories, options());
    expect(records.records[0]?.amount).toBe(-115);
    const inverted = await buildCsvRecords([['2026-10-01', 'A', '-5,00']], categories, options({ invertSign: true }));
    expect(inverted.records[0]?.amount).toBe(500);

    const split = options({ columns: { ...EMPTY_COLUMNS, date: '0', description: '1', debit: '2', credit: '3' } });
    const amounts = await buildCsvRecords([
      ['2026-10-01', 'A', '10,00', ''],
      ['2026-10-02', 'B', '', '20,00'],
      ['2026-10-03', 'C', '-7,5', ''],
    ], categories, split);
    expect(amounts.records.map((record) => record.amount)).toEqual([-1_000, 2_000, -750]);

    const invalid = await buildCsvRecords([['2026-10-01', 'A', '1,00', '1,00']], categories, split);
    expect(invalid.rejected).toEqual([{ rowNumber: 2, reason: 'importe no válido' }]);
  });

  it('caps the number of submitted rows and rejects empty valid output', async () => {
    const empty = await buildCsvRecords([['2026-10-01', 'A', '0,00']], categories, options());
    expect(empty.records).toHaveLength(0);
    expect(empty.rejected).toHaveLength(1);
    const exact = Array.from({ length: 2_000 }, (_, i) => ['2026-10-01', 'n' + i, '1,00']);
    await expect(buildCsvRecords([...exact, ['2026-10-01', 'extra', '1,00']], categories, options())).rejects.toThrow('2.000 movimientos');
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
