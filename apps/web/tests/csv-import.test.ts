import { describe, expect, it } from 'vitest';
import { parseCsv, parseCsvMoney, parseDate } from '../src/csv-import.js';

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

  it('rejects unmatched quotes and input exceeding the row limit', () => {
    expect(() => parseCsv('Date;Description\n2026-10-01;"sin cerrar', ';'))
      .toThrow('El CSV contiene un campo entre comillas sin cerrar.');
    const oversized = ['Date', ...Array.from({ length: 2_001 }, (_, index) => String(index))].join('\n');
    expect(() => parseCsv(oversized, ';')).toThrow('El CSV supera el límite de 2.000 filas de datos.');
  });

  it('normalizes decimal separators, thousands separators and parenthesized negatives', () => {
    expect(parseCsvMoney('-12,34', ',')).toBe(-1_234);
    expect(parseCsvMoney('1.234,56', ',')).toBe(123_456);
    expect(parseCsvMoney('1,234.56', '.')).toBe(123_456);
    expect(parseCsvMoney('(1.234,56)', ',')).toBe(-123_456);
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

  it('parses semicolon and tab delimiters, header-only files and ragged rows without dropping cells', () => {
    expect(parseCsv('a;b\n1;2', ';')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2', '\t')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('Date,Amount\n', ',')).toEqual([['Date', 'Amount']]);
    expect(parseCsv('a,b,c\n1,2\n\n3,4,5,6', ',')).toEqual([['a', 'b', 'c'], ['1', '2'], ['3', '4', '5', '6']]);
  });

  it('rejects empty input and accepts exactly 2,001 rows (header plus 2,000)', () => {
    expect(() => parseCsv('', ',')).toThrow('no contiene filas');
    expect(() => parseCsv('\n \n', ',')).toThrow('no contiene filas');
    const exact = ['Date', ...Array.from({ length: 2_000 }, (_, index) => String(index))].join('\n');
    expect(parseCsv(exact, ',')).toHaveLength(2_001);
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
