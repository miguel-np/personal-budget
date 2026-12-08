export type Delimiter = ',' | ';' | '\t';
export type DateFormat = 'iso' | 'dmy' | 'mdy';

export const MAX_CSV_FILE_BYTES = 350_000;
export const MAX_CSV_DATA_ROWS = 2_000;
export const MAX_CSV_COLUMNS = 64;
export const MAX_CSV_FIELD_LENGTH = 2_000;

export function decodeCsvBytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) throw new Error('El archivo CSV está vacío.');
  if (bytes.byteLength > MAX_CSV_FILE_BYTES) throw new Error('El CSV supera el límite de 350 KB.');
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff) ||
      (bytes[0] === 0x00 && bytes[1] === 0x00) || (bytes[0] === 0x00 && bytes[1] === 0x3c)) {
    throw new Error('El CSV debe estar codificado en UTF-8. Exporta el archivo de nuevo sin UTF-16/UTF-32.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('El CSV no contiene UTF-8 válido. Exporta el archivo como UTF-8; no se convertirá la codificación de forma implícita.');
  }
}

export function parseCsvMoney(raw: string, decimalSeparator: ',' | '.'): number | null {
  let value = raw.trim().replace(/[\s€$£]/g, '');
  if (!value) return null;
  const negativeByParentheses = value.startsWith('(') && value.endsWith(')');
  if (negativeByParentheses) {
    value = value.slice(1, -1);
    if (/^[+-]/.test(value)) return null;
  }
  const decimal = decimalSeparator === ',' ? ',' : '\\.';
  const grouping = decimalSeparator === ',' ? '\\.' : ',';
  const integer = '(?:\\d+|\\d{1,3}(?:' + grouping + '\\d{3})+)';
  const pattern = new RegExp('^[+-]?' + integer + '(?:' + decimal + '\\d{1,2})?$');
  if (!pattern.test(value)) return null;
  const normalized = decimalSeparator === ','
    ? value.replace(/\\./g, '').replace(',', '.')
    : value.replace(/,/g, '');
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || Math.abs(amount) > 1_000_000_000_000) return null;
  const minor = Math.round(amount * 100) * (negativeByParentheses ? -1 : 1);
  return Number.isSafeInteger(minor) ? minor : null;
}
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function parseDate(raw: string, format: DateFormat): string | null {
  const value = raw.trim();
  if (format === 'iso') return isValidIsoDate(value) ? value : null;
  const match = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/.exec(value);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const year = Number(match[3]);
  const day = format === 'dmy' ? first : second;
  const month = format === 'dmy' ? second : first;
  const date = [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
  return isValidIsoDate(date) ? date : null;
}
export function parseCsv(source: string, delimiter: Delimiter): string[][] {
  const text = source.replace(/^\uFEFF/, '');
  if (new TextEncoder().encode(text).byteLength > MAX_CSV_FILE_BYTES) throw new Error('El CSV supera el límite de 350 KB.');
  if (text.includes('\u0000')) throw new Error('El CSV contiene bytes nulos y se ha rechazado.');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let quoteClosed = false;

  const append = (value: string): void => {
    field += value;
    if (field.length > MAX_CSV_FIELD_LENGTH) throw new Error('El CSV contiene un campo que supera los 2.000 caracteres.');
  };
  const pushField = (): void => {
    if (row.length >= MAX_CSV_COLUMNS) throw new Error('El CSV supera el límite de 64 columnas.');
    row.push(field);
    field = '';
    quoteClosed = false;
  };
  const pushRow = (): void => {
    pushField();
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
    row = [];
    if (rows.length > MAX_CSV_DATA_ROWS + 1) throw new Error('El CSV supera el límite de 2.000 filas de datos.');
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          append('"');
          index += 1;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else {
        append(character);
      }
      continue;
    }
    if (quoteClosed && character !== delimiter && character !== '\n' && character !== '\r') {
      throw new Error('El CSV contiene caracteres después del cierre de un campo entre comillas.');
    }
    if (character === delimiter) {
      pushField();
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      pushRow();
    } else if (character === '"') {
      if (field.length !== 0) throw new Error('El CSV contiene comillas dentro de un campo no entrecomillado.');
      quoted = true;
    } else {
      append(character);
    }
  }
  if (quoted) throw new Error('El CSV contiene un campo entre comillas sin cerrar.');
  pushRow();
  if (rows.length === 0) throw new Error('El archivo CSV no contiene filas.');
  if (rows.length > MAX_CSV_DATA_ROWS + 1) throw new Error('El CSV supera el límite de 2.000 filas de datos.');
  return rows;
}
);
  if (!pattern.test(value)) return null;
  const normalized = decimalSeparator === ','
    ? value.replace(/\\./g, '').replace(',', '.')
    : value.replace(/,/g, '');
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || Math.abs(amount) > 1_000_000_000_000) return null;
  const minor = Math.round(amount * 100) * (negativeByParentheses ? -1 : 1);
  return Number.isSafeInteger(minor) ? minor : null;
}
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function parseDate(raw: string, format: DateFormat): string | null {
  const value = raw.trim();
  if (format === 'iso') return isValidIsoDate(value) ? value : null;
  const match = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/.exec(value);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const year = Number(match[3]);
  const day = format === 'dmy' ? first : second;
  const month = format === 'dmy' ? second : first;
  const date = [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
  return isValidIsoDate(date) ? date : null;
}
export function parseCsv(source: string, delimiter: Delimiter): string[][] {
  const text = source.replace(/^\uFEFF/, '');
  if (new TextEncoder().encode(text).byteLength > MAX_CSV_FILE_BYTES) throw new Error('El CSV supera el límite de 350 KB.');
  if (text.includes('\u0000')) throw new Error('El CSV contiene bytes nulos y se ha rechazado.');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let quoteClosed = false;

  const append = (value: string): void => {
    field += value;
    if (field.length > MAX_CSV_FIELD_LENGTH) throw new Error('El CSV contiene un campo que supera los 2.000 caracteres.');
  };
  const pushField = (): void => {
    if (row.length >= MAX_CSV_COLUMNS) throw new Error('El CSV supera el límite de 64 columnas.');
    row.push(field);
    field = '';
    quoteClosed = false;
  };
  const pushRow = (): void => {
    pushField();
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
    row = [];
    if (rows.length > MAX_CSV_DATA_ROWS + 1) throw new Error('El CSV supera el límite de 2.000 filas de datos.');
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          append('"');
          index += 1;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else {
        append(character);
      }
      continue;
    }
    if (quoteClosed && character !== delimiter && character !== '\n' && character !== '\r') {
      throw new Error('El CSV contiene caracteres después del cierre de un campo entre comillas.');
    }
    if (character === delimiter) {
      pushField();
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      pushRow();
    } else if (character === '"') {
      if (field.length !== 0) throw new Error('El CSV contiene comillas dentro de un campo no entrecomillado.');
      quoted = true;
    } else {
      append(character);
    }
  }
  if (quoted) throw new Error('El CSV contiene un campo entre comillas sin cerrar.');
  pushRow();
  if (rows.length === 0) throw new Error('El archivo CSV no contiene filas.');
  if (rows.length > MAX_CSV_DATA_ROWS + 1) throw new Error('El CSV supera el límite de 2.000 filas de datos.');
  return rows;
}
