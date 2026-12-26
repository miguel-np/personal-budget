export const MAX_OFX_FILE_BYTES = 350_000;
export const MAX_OFX_RECORDS = 2_000;
export const OFX_ENCODING_PROBE_BYTES = 4096;
const MAX_TEXT_FIELD_LENGTH = 500;

export interface OfxImportRecord {
  date: string;
  amount: number;
  payee_name: string;
  imported_payee?: string;
  notes?: string;
  imported_id: string;
}

export interface OfxParseResult {
  readonly compatibleQfx?: true;
  readonly profile: 'OFX SGML 1.02' | 'OFX SGML 1.03' | 'OFX XML 2.x';
  readonly currencyCode: string | null;
  readonly controlCurrencyCode: string | null;
  readonly records: OfxImportRecord[];
  readonly rejected: string[];
  readonly duplicateRecords: number;
  readonly warnings: string[];
  readonly omittedFields: string[];
}

function fail(message: string): never {
  throw new Error(message);
}

function unsupportedUnicodeSignature(bytes: Uint8Array): boolean {
  return (bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes[0] === 0xfe && bytes[1] === 0xff) ||
    (bytes[0] === 0x00 && bytes[1] === 0x00) ||
    (bytes[0] === 0x00 && bytes[1] === 0x3c);
}

/**
 * Decodes an OFX byte stream based only on its declared charset. The initial
 * header is ASCII-compatible in the supported SGML profiles. No replacement
 * characters are silently introduced into financial descriptions.
 */
export function decodeOfxBytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) fail('El archivo OFX está vacío.');
  if (bytes.byteLength > MAX_OFX_FILE_BYTES) {
    fail('El archivo OFX supera el límite de 350 KB.');
  }
  if (unsupportedUnicodeSignature(bytes)) {
    fail('La codificación UTF-16/UTF-32 no está admitida. Exporta el extracto como UTF-8 o Windows-1252 declarado.');
  }

  const sample = new TextDecoder('windows-1252').decode(bytes.subarray(0, Math.min(bytes.byteLength, OFX_ENCODING_PROBE_BYTES)));
  const ofxStart = sample.search(/<OFX\b/i);
  const header = (ofxStart >= 0 ? sample.slice(0, ofxStart) : sample).replace(/^\uFEFF/, '');
  const charset = header.match(/^\s*CHARSET\s*:\s*([^\r\n]+)/im)?.[1]?.trim().toUpperCase();
  const xmlEncoding = sample.match(/<\?xml\b[^?]*\bencoding\s*=\s*["']([^"']+)["'][^?]*\?>/i)?.[1]?.trim().toUpperCase();

  if (xmlEncoding && !['UTF-8', 'UTF8', 'US-ASCII', 'ASCII'].includes(xmlEncoding)) {
    fail('El OFX XML debe usar UTF-8 o ASCII; no se ha convertido la codificación de forma implícita.');
  }
  if (charset && ['1252', 'CP1252', 'WINDOWS-1252', 'ANSI'].includes(charset)) {
    return new TextDecoder('windows-1252', { fatal: true }).decode(bytes);
  }
  if (charset && !['UTF-8', 'UTF8', 'USASCII', 'US-ASCII', 'ASCII', 'NONE'].includes(charset)) {
    fail('La codificación CHARSET declarada por el OFX no está admitida.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('El OFX no contiene texto UTF-8 válido para su codificación declarada.');
  }
}

function extractTagValues(source: string, tag: string, xml: boolean): string[] {
  const pattern = new RegExp(
    `<${tag}\\b[^>]*>([\\s\\S]*?)(?:</${tag}\\s*>|(?=\\s*<)|$)`,
    'gi',
  );
  return [...source.matchAll(pattern)].map((match) => decodeText(match[1] ?? '', xml).trim());
}

function decodeText(raw: string, xml: boolean): string {
  if (xml && /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-f]+;)/i.test(raw)) {
    fail('El documento XML contiene una entidad de texto no admitida.');
  }
  return raw.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (entity) => {
    const name = entity.slice(1, -1).toLowerCase();
    const named: Record<string, string> = {
      amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    };
    if (name in named) return named[name]!;
    const codePoint = name.startsWith('#x')
      ? Number.parseInt(name.slice(2), 16)
      : Number.parseInt(name.slice(1), 10);
    if (
      !Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      fail('El documento contiene una referencia de carácter no válida.');
    }
    return String.fromCodePoint(codePoint);
  }).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function readTag(source: string, tag: string, xml: boolean): string | undefined {
  const values = extractTagValues(source, tag, xml);
  if (values.length > 1) fail('El registro OFX repite un campo que debe ser único.');
  return values[0];
}

function countTags(source: string, expression: RegExp): number {
  return [...source.matchAll(expression)].length;
}

function readCurrencyCode(source: string, xml: boolean): string | null {
  const values = extractTagValues(source, 'CURDEF', xml);
  const currencies = [...new Set(values.map((value) => value.toUpperCase()))];
  if (currencies.length > 1) fail('El extracto OFX mezcla varias divisas; esta variante no se puede importar con seguridad.');
  if (values.length > 1) fail('El extracto OFX repite la declaración de divisa y se ha rechazado por ambigüedad.');
  const currencyCode = currencies[0] ?? null;
  if (currencyCode && !/^[A-Z]{3}$/.test(currencyCode)) fail('La divisa CURDEF del OFX no tiene un código de tres letras válido.');
  return currencyCode;
}

// A file-level CURDEF is not enough if the amount could be outside its statement or follow a local currency override.
function readControlCurrency(source: string, xml: boolean, transactionCount: number, currencyCode: string | null): string | null {
  if (!currencyCode || /<(?:[\w.-]+:)?(?:ORIGCURRENCY|CURRENCY|CURRATE|CURSYM)\b/i.test(source)) return null;
  const markup = xml ? source.replace(/^\s*<\?xml\b[^?]*\?>/i, '') : source;
  if (/<[!?]/.test(markup) || countTags(source, /<(?:STMTRS|CCSTMTRS)\b/gi) !== 1) return null;
  const statement = /<(STMTRS|CCSTMTRS)\b[^>]*>([\s\S]*?)<\/\1\s*>/i.exec(source)?.[2];
  if (!statement || !/^\s*<CURDEF\s*>/i.test(statement) || countTags(statement, /<STMTTRN\b/gi) !== transactionCount ||
      countTags(statement, /<\/STMTTRN\s*>/gi) !== transactionCount ||
      countTags(statement, /<STMTTRN\b[^>]*>[\s\S]*?<\/STMTTRN\s*>/gi) !== transactionCount) return null;
  const declarationArea = statement.slice(0, statement.search(/<STMTTRN\b/i));
  try {
    return readCurrencyCode(declarationArea, xml) === currencyCode ? currencyCode : null;
  } catch {
    // This optional presentation check must not change OFX import acceptance.
    return null;
  }
}

function recordOfxValidationFailure(error: unknown, index: number, rejected: string[]): void {
  if (!(error instanceof Error)) throw error;
  if (/entidad de texto|referencia de carácter|campo de texto/.test(error.message)) {
    rejected.push(`Registro ${index + 1}: campo de texto no válido o demasiado largo.`);
    return;
  }
  if (/campo que debe ser único/.test(error.message)) {
    rejected.push(`Registro ${index + 1}: contiene un campo OFX repetido o ambiguo.`);
    return;
  }
  throw error;
}

function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** OFX dates are parsed as civil dates, without locale-dependent or timezone shifts. */
function parseOfxDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = /^(\d{4})(\d{2})(\d{2})(?:\d{6}(?:\.\d+)?(?:\[[+-]?\d{1,2}(?::[A-Za-z]{1,5})?\])?)?$/.exec(raw.trim());
  if (!match) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  return isValidIsoDate(date) ? date : null;
}

/** OFX TRNAMT uses a decimal point; commas, exponents and excess precision are ambiguous. */
function parseOfxAmount(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  try {
    const integerPart = BigInt(match[2]!);
    const fractionalPart = BigInt((match[3] ?? '').padEnd(2, '0') || '0');
    const absolute = integerPart * 100n + fractionalPart;
    if (absolute === 0n || absolute > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const amount = Number(absolute) * (match[1] === '-' ? -1 : 1);
    return Number.isSafeInteger(amount) ? amount : null;
  } catch {
    return null;
  }
}

function stableHash(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}

function boundedText(value: string | undefined, max: number): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  if (value.length > max) fail('Un campo de texto del OFX supera el límite admitido.');
  return value;
}

function selectProfile(source: string): { xml: boolean; profile: OfxParseResult['profile'] } {
  if (/<!\s*(?:DOCTYPE|ENTITY|\[CDATA)\b/i.test(source)) {
    fail('El documento incluye DTD, entidades personalizadas o CDATA no admitidos.');
  }
  if (/<INTU\.[A-Z0-9_.-]+\b/i.test(source)) fail('El archivo contiene extensiones QFX/Intuit no admitidas.');
  const ofxStart = source.search(/<OFX\b/i);
  if (ofxStart < 0) fail('El archivo no contiene un documento OFX reconocible.');
  const header = source.slice(0, ofxStart);
  if (/OFXHEADER\s*:/i.test(header)) {
    const fields = new Map<string, string>();
    for (const line of header.split(/\r?\n/)) {
      const match = /^\s*([A-Z][A-Z0-9_-]*)\s*:\s*([^\r\n]*)/i.exec(line);
      if (match) fields.set(match[1]!.toUpperCase(), match[2]!.trim().toUpperCase());
    }
    if (fields.get('OFXHEADER') !== '100' || fields.get('DATA') !== 'OFXSGML') {
      fail('Solo se admite OFX SGML con OFXHEADER:100 y DATA:OFXSGML.');
    }
    const version = fields.get('VERSION');
    if (version === '102') return { xml: false, profile: 'OFX SGML 1.02' };
    if (version === '103') return { xml: false, profile: 'OFX SGML 1.03' };
    fail('Versión OFX SGML no admitida. Se admiten las versiones 1.02 y 1.03.');
  }
  if (!/^\s*(?:<\?xml\b[^?]*\?>\s*)?<OFX\b/i.test(source)) {
    fail('El formato no corresponde a OFX SGML 1.02/1.03 ni a OFX XML.');
  }
  if (!/<\/OFX\s*>\s*$/i.test(source)) fail('El documento OFX XML está incompleto o malformado.');
  if (/<!\s*(?:DOCTYPE|ENTITY|\[CDATA)\b/i.test(source)) {
    fail('El documento incluye DTD, entidades personalizadas o CDATA no admitidos.');
  }
  return { xml: true, profile: 'OFX XML 2.x' };
}

interface OfxRecordCandidate {
  date: string;
  amount: number;
  fitId: string;
  payee: string;
  importedPayee: string;
  memo: string | undefined;
  checkNumber: string | undefined;
  referenceNumber: string | undefined;
  notes: string;
}

function parseRecordCandidate(block: string, xml: boolean, index: number, rejected: string[]): OfxRecordCandidate | null {
  const date = parseOfxDate(readTag(block, 'DTPOSTED', xml));
  const amount = parseOfxAmount(readTag(block, 'TRNAMT', xml));
  const fitId = boundedText(readTag(block, 'FITID', xml), MAX_TEXT_FIELD_LENGTH);
  const name = boundedText(readTag(block, 'NAME', xml), MAX_TEXT_FIELD_LENGTH);
  const memo = boundedText(readTag(block, 'MEMO', xml), MAX_TEXT_FIELD_LENGTH);
  const checkNumber = boundedText(readTag(block, 'CHECKNUM', xml), 100);
  const referenceNumber = boundedText(readTag(block, 'REFNUM', xml), 200);
  if (!date) { rejected.push(`Registro ${index + 1}: fecha DTPOSTED ausente o inválida.`); return null; }
  if (amount === null) { rejected.push(`Registro ${index + 1}: TRNAMT ausente, cero, ambiguo o fuera de rango.`); return null; }
  if (!fitId) { rejected.push(`Registro ${index + 1}: falta FITID; no se puede garantizar la deduplicación.`); return null; }
  const payee = name || memo || '';
  if (!payee.trim()) { rejected.push(`Registro ${index + 1}: falta NAME y MEMO; no se puede identificar el concepto.`); return null; }
  if (payee.length > 200) { rejected.push(`Registro ${index + 1}: el concepto supera los 200 caracteres admitidos.`); return null; }
  const importedPayee = [name, memo && memo !== name ? memo : undefined].filter(Boolean).join(' — ');
  if (importedPayee.length > MAX_TEXT_FIELD_LENGTH) { rejected.push(`Registro ${index + 1}: NAME y MEMO combinados superan el límite de texto.`); return null; }
  const notes = [
    memo && name && memo !== name ? `Memo: ${memo}` : '',
    checkNumber ? `Cheque: ${checkNumber}` : '',
    referenceNumber ? `Referencia: ${referenceNumber}` : '',
  ].filter(Boolean).join(' · ');
  if (notes.length > 2_000) { rejected.push(`Registro ${index + 1}: los metadatos adicionales superan el límite admitido.`); return null; }
  return { date, amount, fitId, payee, importedPayee, memo, checkNumber, referenceNumber, notes };
}

function parseRecords(blocks: readonly RegExpMatchArray[], xml: boolean, accountIdentity: string) {
  const records: OfxImportRecord[] = [];
  const rejected: string[] = [];
  const signatures = new Map<string, string>();
  let duplicateRecords = 0;
  let recordsWithoutMemo = 0;
  for (const [index, blockMatch] of blocks.entries()) {
    try {
      const candidate = parseRecordCandidate(blockMatch[1] ?? '', xml, index, rejected);
      if (!candidate) continue;
      const { date, amount, fitId, payee, importedPayee, memo, checkNumber, referenceNumber, notes } = candidate;
      const identityKey = `${accountIdentity}|FITID:${fitId}`;
      const signature = [date, amount, payee, memo ?? '', checkNumber ?? '', referenceNumber ?? ''].join('\u001f');
      const prior = signatures.get(identityKey);
      if (prior !== undefined) {
        if (prior !== signature) fail('El OFX repite un FITID con datos distintos; se rechaza el archivo completo para evitar conciliaciones ambiguas.');
        duplicateRecords += 1;
        continue;
      }
      signatures.set(identityKey, signature);
      if (!memo) recordsWithoutMemo += 1;
      records.push({
        date, amount, payee_name: payee, imported_payee: importedPayee,
        imported_id: 'personal-budget-ofx:' + stableHash(identityKey),
        ...(notes ? { notes } : {}),
      });
    } catch (error) {
      recordOfxValidationFailure(error, index, rejected);
    }
  }
  return { records, rejected, duplicateRecords, recordsWithoutMemo };
}

export function parseOfx(input: string): OfxParseResult {
  if (input.length === 0) fail('El archivo OFX está vacío.');
  if (input.length > MAX_OFX_FILE_BYTES) fail('El archivo OFX supera el límite de 350 KB.');
  const source = input.replace(/^\uFEFF/, '');
  if (source.includes('\u0000')) fail('El OFX contiene bytes nulos y se ha rechazado.');
  const { xml, profile } = selectProfile(source);

  const opens = countTags(source, /<STMTTRN\b/gi);
  const closes = countTags(source, /<\/STMTTRN\s*>/gi);
  if (opens === 0) fail('No se encontraron operaciones STMTTRN en el extracto OFX.');
  if (opens > MAX_OFX_RECORDS) fail('El OFX supera el máximo de 2.000 operaciones.');
  if (opens !== closes) fail('El OFX contiene bloques STMTTRN incompletos o malformados.');

  const currencyCode = readCurrencyCode(source, xml);

  const accountBlocks = [
    ...source.matchAll(/<BANKACCTFROM\b[^>]*>([\s\S]*?)<\/BANKACCTFROM\s*>/gi),
    ...source.matchAll(/<CCACCTFROM\b[^>]*>([\s\S]*?)<\/CCACCTFROM\s*>/gi),
  ];
  if (accountBlocks.length > 1) {
    fail('El archivo contiene varias cuentas de origen; separa el extracto antes de importarlo.');
  }
  const accountBlock = accountBlocks[0]?.[1] ?? '';
  const bankId = readTag(accountBlock, 'BANKID', xml) ?? '';
  const branchId = readTag(accountBlock, 'BRANCHID', xml) ?? '';
  const sourceAccountId = readTag(accountBlock, 'ACCTID', xml) ?? '';
  const accountIdentity = [bankId, branchId, sourceAccountId].join('|');

  const blocks = [...source.matchAll(/<STMTTRN\b[^>]*>([\s\S]*?)<\/STMTTRN\s*>/gi)];
  const { records, rejected, duplicateRecords, recordsWithoutMemo } = parseRecords(blocks, xml, accountIdentity);

  const warnings: string[] = [];
  if (!currencyCode) warnings.push('El OFX no declara CURDEF; comprueba manualmente que la divisa coincide con la cuenta destino. No se aplicará conversión.');
  if (!sourceAccountId.trim()) warnings.push('El archivo no identifica de forma fiable la cuenta de origen; la cuenta destino debe seleccionarse manualmente.');
  if (recordsWithoutMemo > 0) warnings.push(`${recordsWithoutMemo} operación(es) no incluyen MEMO; se importará únicamente el concepto disponible.`);
  if (duplicateRecords > 0) warnings.push(`${duplicateRecords} operación(es) repetidas dentro del mismo archivo se han omitido.`);

  return {
    profile,
    currencyCode,
    controlCurrencyCode: readControlCurrency(source, xml, opens, currencyCode),
    records,
    rejected,
    duplicateRecords,
    warnings,
    omittedFields: [
      'Categorías: OFX no ofrece una categoría estándar por movimiento; Actual podrá aplicar sus reglas locales.',
      'Saldos del extracto y metadatos de estado de cuenta: no se importan como movimientos.',
    ],
  };
}
