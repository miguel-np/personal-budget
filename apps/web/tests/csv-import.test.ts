import { describe, expect, it } from 'vitest';
import {
  decodeCsvBytes, MAX_CSV_COLUMNS, MAX_CSV_DATA_ROWS, MAX_CSV_FIELD_LENGTH, MAX_CSV_FILE_BYTES,
  parseCsv, parseCsvMoney, parseDate,
} from '../src/csv-import.js';

describe('CSV parsing helpers', () => {
  it('handles UTF-8 BOM, CRLF, quoted delimiters and escaped quotes', () => {
    const source = '\uFEFFDate;Description;Notes\r\n2026-10-01;"Café; Madrid";"dijo ""hola"""\r\n';
    expect(parseCsv(source, ';')).toEqual([
      ['Date', 'Description', 'Notes'],
      ['2026-10-01', 'Café; Madrid', 'dijo "hola"'],
    ]);
  });

  it('keeps line breaks inside quoted fields', () => {
    const source = 'Date,Description\r\n2026-10-01,"línea uno\nlínea dos"\r\n';
    expect(parseCsv(source, ',')).toEqual([
      ['Date', 'Description'],
      ['2026-10-01', 'línea uno\nlínea dos'],
    ]);
  });

  it('rejects unmatched quotes, quotes inside unquoted fields and trailing content after quotes', () => {
    expect(() => parseCsv('Date;Description\n2026-10-01;"sin cerrar', ';'))
      .toThrow('El CSV contiene un campo entre comillas sin cerrar.');
    expect(() => parseCsv('a,b\nva"lor,2', ','))
      .toThrow('El CSV contiene comillas dentro de un campo no entrecomillado.');
    expect(() => parseCsv('a,b\n"valor"extra,2', ','))
      .toThrow('El CSV contiene caracteres después del cierre de un campo entre comillas.');
  });

  it('rejects input exceeding byte, row, column and field bounds', () => {
    expect(() => decodeCsvBytes(new Uint8Array(MAX_CSV_FILE_BYTES + 1))).toThrow('350 KB');
    const oversized = ['Date', ...Array.from({ length: MAX_CSV_DATA_ROWS + 1 }, (_, index) => String(index))].join('\n');
    expect(() => parseCsv(oversized, ';')).toThrow('2.000 filas de datos');
    expect(() => parseCsv(Array.from({ length: MAX_CSV_COLUMNS + 1 }, (_, index) => 'c' + index).join(';'), ';'))
      .toThrow('64 columnas');
    expect(() => parseCsv('Date;Description\n2026-10-01;' + 'x'.repeat(MAX_CSV_FIELD_LENGTH + 1), ';'))
      .toThrow('2.000 caracteres');
  });

  it('decodes UTF-8 strictly and rejects ambiguous UTF-16 or invalid byte sequences', () => {
    expect(decodeCsvBytes(new TextEncoder().encode('\uFEFFFecha;Concepto\n2026-10-01;Café'))).toContain('Fecha;Concepto');
    expect(() => decodeCsvBytes(new Uint8Array([0xff, 0xfe, 0x3c, 0x00]))).toThrow('UTF-16/UTF-32');
    expect(() => decodeCsvBytes(new Uint8Array([0xc3, 0x28]))).toThrow('UTF-8 válido');
  });

  it('normalizes decimal separators, thousands separators and parenthesized negatives', () => {
    expect(parseCsvMoney('-12,34', ',')).toBe(-1_234);
    expect(parseCsvMoney('1.234,56', ',')).toBe(123_456);
    expect(parseCsvMoney('1,234.56', '.')).toBe(123_456);
    expect(parseCsvMoney('(1.234,56)', ',')).toBe(-123_456);
    expect(parseCsvMoney('1.2.3', ',')).toBeNull();
    expect(parseCsvMoney('12.34', ',')).toBeNull();
    expect(parseCsvMoney('12,34', '.')).toBeNull();
    expect(parseCsvMoney('12,34,567.89', '.')).toBeNull();
    expect(parseCsvMoney('(-1,00)', ',')).toBeNull();
    expect(parseCsvMoney('importe-no-valido', ',')).toBeNull();
  });

  it('rejects values with excess precision, unbounded magnitude or stray characters, and keeps exact cents', () => {
    expect(parseCsvMoney('1,234', ',')).toBeNull();
    expect(parseCsvMoney('1.234', '.')).toBeNull();
    expect(parseCsvMoney('1e3', '.')).toBeNull();
    expect(parseCsvMoney('', ',')).toBeNull();
    expect(parseCsvMoney('1000000000000,01', ',')).toBeNull();
    expect(parseCsvMoney('1,15', ',')).toBe(115);
    expect(parseCsvMoney('0,29', ',')).toBe(29);
    expect(parseCsvMoney('-0,01', ',')).toBe(-1);
  });

  it('parses semicolon and tab delimiters and preserves ragged rows for explicit rejection', () => {
    expect(parseCsv('a;b\n1;2', ';')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2', '\t')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('Date,Amount\n', ',')).toEqual([['Date', 'Amount']]);
    expect(parseCsv('a,b,c\n1,2\n\n3,4,5,6', ',')).toEqual([['a', 'b', 'c'], ['1', '2'], ['3', '4', '5', '6']]);
  });

  it('rejects empty input and accepts exactly header plus 2,000 data rows', () => {
    expect(() => parseCsv('', ',')).toThrow('no contiene filas');
    expect(() => parseCsv('\n \n', ',')).toThrow('no contiene filas');
    const exact = ['Date', ...Array.from({ length: MAX_CSV_DATA_ROWS }, (_, index) => String(index))].join('\n');
    expect(parseCsv(exact, ',')).toHaveLength(MAX_CSV_DATA_ROWS + 1);
  });

  it('validates ISO, day-first and month-first dates including leap days', () => {
    expect(parseDate('2024-02-29', 'iso')).toBe('2024-02-29');
    expect(parseDate('29/02/2024', 'dmy')).toBe('2024-02-29');
    expect(parseDate('02/29/2024', 'mdy')).toBe('2024-02-29');
    expect(parseDate('29/02/2023', 'dmy')).toBeNull();
    expect(parseDate('31/04/2026', 'dmy')).toBeNull();
    expect(parseDate('2026-2-01', 'iso')).toBeNull();
  });
});
