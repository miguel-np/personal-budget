import { MAX_OFX_FILE_BYTES, MAX_OFX_RECORDS, OFX_ENCODING_PROBE_BYTES, decodeOfxBytes, parseOfx, type OfxParseResult } from './ofx-import.js';

// Deliberately a closed bank/card statement grammar, not a general QFX
// converter. Aggregates always have explicit end tags, and SGML alone may omit
// known leaf end tags. Existing OFX acceptance and identity remain unchanged.
const grammar: Readonly<Record<string, readonly string[]>> = {
  OFX: ['SIGNONMSGSRSV1', 'BANKMSGSRSV1', 'CREDITCARDMSGSRSV1'],
  SIGNONMSGSRSV1: ['SONRS'],
  SONRS: ['STATUS', 'DTSERVER', 'LANGUAGE', 'FI', 'DTPROFUP', 'DTACCTUP'],
  FI: ['ORG', 'FID'],
  STATUS: ['CODE', 'SEVERITY', 'MESSAGE'],
  BANKMSGSRSV1: ['STMTTRNRS'],
  CREDITCARDMSGSRSV1: ['CCSTMTTRNRS'],
  STMTTRNRS: ['TRNUID', 'STATUS', 'STMTRS'],
  CCSTMTTRNRS: ['TRNUID', 'STATUS', 'CCSTMTRS'],
  STMTRS: ['CURDEF', 'BANKACCTFROM', 'BANKTRANLIST', 'LEDGERBAL', 'AVAILBAL'],
  CCSTMTRS: ['CURDEF', 'CCACCTFROM', 'BANKTRANLIST', 'LEDGERBAL', 'AVAILBAL'],
  BANKACCTFROM: ['BANKID', 'BRANCHID', 'ACCTID', 'ACCTTYPE'],
  CCACCTFROM: ['ACCTID'],
  BANKTRANLIST: ['DTSTART', 'DTEND', 'STMTTRN'],
  STMTTRN: ['TRNTYPE', 'DTPOSTED', 'TRNAMT', 'FITID', 'NAME', 'MEMO', 'CHECKNUM', 'REFNUM'],
  LEDGERBAL: ['BALAMT', 'DTASOF'],
  AVAILBAL: ['BALAMT', 'DTASOF'],
};
const headerFields = new Set(['OFXHEADER','DATA','VERSION','SECURITY','ENCODING','CHARSET','COMPRESSION','OLDFILEUID','NEWFILEUID']);
const transactionTypes = new Set(['CREDIT','DEBIT','INT','DIV','FEE','SRVCHG','DEP','ATM','POS','XFER','CHECK','PAYMENT','CASH','DIRECTDEP','DIRECTDEBIT','REPEATPMT','OTHER']);
const accountTypes = new Set(['CHECKING','SAVINGS','MONEYMRKT','CREDITLINE','CD']);
let currencyCodes: Set<string> | undefined;
function recognizedCurrency(code: string): boolean {
  if (typeof Intl.supportedValuesOf !== 'function') return false;
  currencyCodes ??= new Set(Intl.supportedValuesOf('currency'));
  return currencyCodes.has(code);
}

interface Element {
  readonly tag: string;
  readonly children: Element[];
  text: string;
}
function unsupported(): never {
  throw new Error('El QFX no corresponde al perfil compatible de un único extracto bancario o de tarjeta. Exporta OFX o CSV desde tu banco; no cambies la extensión del archivo.');
}
function readHeaderFields(clean: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of clean.split(/\r?\n/u)) {
    const match = /^([A-Z][A-Z0-9_-]*):[ \t]*([A-Z0-9_.-]+)[ \t]*$/u.exec(line.trim());
    if (!match || !headerFields.has(match[1]!) || values.has(match[1]!)) unsupported();
    values.set(match[1]!, match[2]!);
  }
  if (values.get('OFXHEADER') !== '100' || values.get('DATA') !== 'OFXSGML' ||
      !['102', '103'].includes(values.get('VERSION') ?? '') ||
      values.get('SECURITY') !== 'NONE' ||
      (values.has('COMPRESSION') && values.get('COMPRESSION') !== 'NONE')) unsupported();
  return values;
}
function headerAsciiOnly(values: Map<string, string>): boolean {
  const charset = values.get('CHARSET');
  const encoding = values.get('ENCODING');
  const ansi = ['1252', 'CP1252', 'WINDOWS-1252', 'ANSI'].includes(charset ?? '');
  const ascii = ['USASCII', 'US-ASCII', 'ASCII'].includes(charset ?? '');
  if (encoding && !['USASCII', 'US-ASCII', 'ASCII', 'UTF-8', 'UTF8'].includes(encoding)) unsupported();
  if (charset && !ansi && !ascii && !['UTF-8', 'UTF8', 'NONE'].includes(charset)) unsupported();
  if (['UTF-8','UTF8'].includes(encoding ?? '') && (ansi || ascii)) unsupported();
  return ascii || (!ansi && charset !== 'UTF-8' && charset !== 'UTF8' && ['USASCII','US-ASCII','ASCII'].includes(encoding ?? ''));
}
function checkHeader(prefix: string): { xml: boolean; asciiOnly: boolean } {
  const clean = prefix.trim();
  if (!clean) return { xml: true, asciiOnly: false };
  if (/^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"(?:UTF-8|US-ASCII)"|'(?:UTF-8|US-ASCII)'))?\s*\?>$/u.test(clean)) {
    return { xml: true, asciiOnly: clean.includes('US-ASCII') };
  }
  return { xml: false, asciiOnly: headerAsciiOnly(readHeaderFields(clean)) };
}

function checkLeaf(raw: string): void {
  if (raw.includes('<') || raw.includes(']]>') || /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/u.test(raw)) unsupported();
  for (const entity of raw.matchAll(/&#(x[0-9a-fA-F]+|\d+);/gu)) {
    const token = entity[1]!;
    const point = token.startsWith('x') ? Number.parseInt(token.slice(1), 16) : Number.parseInt(token, 10);
    if (!Number.isInteger(point) || point > 0x10ffff || (point < 0x20 && ![9, 10, 13].includes(point)) ||
        (point >= 0x7f && point <= 0x9f) || (point >= 0xd800 && point <= 0xdfff) ||
        point === 0xfffe || point === 0xffff || point === 0xfffd) unsupported();
  }
}
function aggregate(tag: string): boolean { return Object.hasOwn(grammar, tag); }
function consumeText(stack: Element[], text: string, closing: string | null, xml: boolean): void {
  const top = stack.at(-1);
  if (!top || aggregate(top.tag)) {
    if (text.trim()) unsupported();
    return;
  }
  checkLeaf(text);
  top.text = text.trim();
  if (closing !== top.tag) {
    if (xml) unsupported();
    stack.pop();
  }
}
function appendElement(parent: Element | undefined, element: Element): void {
  if (!parent || !grammar[parent.tag]?.includes(element.tag) ||
      (element.tag !== 'STMTTRN' && parent.children.some(child => child.tag === element.tag))) unsupported();
  parent.children.push(element);
}
function parseTree(markup: string, xml: boolean): Element {
  const stack: Element[] = [];
  let root: Element | null = null;
  let cursor = 0;
  let transactions = 0;
  for (const token of markup.matchAll(/<(\/?)([A-Z][A-Z0-9]*)>/gu)) {
    const closing = token[1] === '/';
    const tag = token[2]!;
    consumeText(stack, markup.slice(cursor, token.index), closing ? tag : null, xml);
    cursor = token.index! + token[0].length;
    if (closing) {
      if (stack.pop()?.tag !== tag) unsupported();
      continue;
    }
    const node: Element = { tag, children: [], text: '' };
    if (!root) {
      if (tag !== 'OFX') unsupported();
      root = node;
    } else appendElement(stack.at(-1), node);
    if (tag === 'STMTTRN' && ++transactions > MAX_OFX_RECORDS) unsupported();
    stack.push(node);
  }
  if (!root || stack.length !== 0 || markup.slice(cursor).trim() || transactions === 0) unsupported();
  return root;
}

function child(node: Element, tag: string): Element | undefined { return node.children.find(item => item.tag === tag); }
function required(node: Element, tag: string): Element { return child(node, tag) ?? unsupported(); }
function text(node: Element, tag: string): string | undefined { return child(node, tag)?.text; }
function identifier(value: string | undefined): void {
  if (!value || !/^[A-Za-z0-9._:/-]{1,500}$/u.test(value)) unsupported();
}
function verifyStatus(node: Element): void {
  const status = child(node, 'STATUS');
  if (status && (text(status, 'CODE') !== '0' || text(status, 'SEVERITY') !== 'INFO')) unsupported();
}
function verifyAccount(statement: Element, bank: boolean): void {
  const account = required(statement, bank ? 'BANKACCTFROM' : 'CCACCTFROM');
  identifier(text(account, 'ACCTID'));
  if (!bank) return;
  identifier(text(account, 'BANKID'));
  const branch = text(account, 'BRANCHID');
  const accountType = text(account, 'ACCTTYPE');
  if (branch !== undefined) identifier(branch);
  if (accountType !== undefined && !accountTypes.has(accountType)) unsupported();
}
function civilDate(raw: string | undefined): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})(?:\.\d+)?(?:\[([+-]?\d{1,2})(?::[A-Za-z]{1,5})?\])?)?$/u.exec(raw ?? '');
  if (!match) return null;
  // Unlike the existing OFX civil-day normalization, this narrower profile
  // must not accept a malformed timestamp that happens to contain a valid day.
  if (Number(match[4] ?? 0) > 23 || Number(match[5] ?? 0) > 59 || Number(match[6] ?? 0) > 59 ||
      Math.abs(Number(match[7] ?? 0)) > 14) unsupported();
  const date = match[1] + '-' + match[2] + '-' + match[3];
  const time = new Date(date + 'T00:00:00Z');
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === date ? date : null;
}
function verifyTransactions(list: Element): number {
  const rows = list.children.filter(item => item.tag === 'STMTTRN');
  const start = text(list, 'DTSTART');
  const end = text(list, 'DTEND');
  const startDate = civilDate(start);
  const endDate = civilDate(end);
  if ((start !== undefined || end !== undefined) && (!startDate || !endDate || startDate > endDate)) unsupported();
  for (const row of rows) {
    const type = text(row, 'TRNTYPE');
    const fitid = text(row, 'FITID');
    const posted = civilDate(text(row, 'DTPOSTED'));
    if (type !== undefined && !transactionTypes.has(type)) unsupported();
    if (fitid !== undefined && fitid !== '') identifier(fitid);
    if (posted && startDate && endDate && (posted < startDate || posted > endDate)) unsupported();
  }
  return rows.length;
}
function verifyBalances(statement: Element): void {
  for (const tag of ['LEDGERBAL', 'AVAILBAL']) {
    const balance = child(statement, tag);
    if (!balance) continue;
    const value = text(balance, 'BALAMT');
    if (!value || !/^[+-]?\d+(?:\.\d{1,2})?$/u.test(value) || !civilDate(text(balance, 'DTASOF'))) unsupported();
  }
}
function verifyStatement(root: Element): { currency: string; transactions: number } {
  const signon = child(root, 'SIGNONMSGSRSV1');
  if (signon) verifyStatus(required(signon, 'SONRS'));
  const bank = child(root, 'BANKMSGSRSV1');
  const card = child(root, 'CREDITCARDMSGSRSV1');
  if (Boolean(bank) === Boolean(card)) unsupported();
  const response = bank ? required(bank, 'STMTTRNRS') : required(card!, 'CCSTMTTRNRS');
  verifyStatus(response);
  const statement = required(response, bank ? 'STMTRS' : 'CCSTMTRS');
  const currency = required(statement, 'CURDEF').text;
  if (statement.children[0]?.tag !== 'CURDEF' || !recognizedCurrency(currency)) unsupported();
  verifyAccount(statement, Boolean(bank));
  verifyBalances(statement);
  const transactions = verifyTransactions(required(statement, 'BANKTRANLIST'));
  return { currency, transactions };
}

/** Strict compatible QFX uses the exact existing OFX normalization and IDs. */
export function parseQfx(input: string): OfxParseResult {
  const source = input.replace(/^\uFEFF/u, '');
  if (!source || source.length > MAX_OFX_FILE_BYTES || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff\ufffd\ufffe\uffff]/u.test(source)) unsupported();
  const start = source.indexOf('<OFX>');
  if (start < 0 || start + '<OFX>'.length > OFX_ENCODING_PROBE_BYTES) unsupported();
  const { xml, asciiOnly } = checkHeader(source.slice(0, start));
  if (asciiOnly && /[^\x00-\x7f]/u.test(source)) unsupported();
  const tree = parseTree(source.slice(start), xml);
  const evidence = verifyStatement(tree);
  const result = parseOfx(source);
  if (result.currencyCode !== evidence.currency || result.controlCurrencyCode !== evidence.currency ||
      result.records.length + result.rejected.length + result.duplicateRecords !== evidence.transactions) unsupported();
  return { ...result, compatibleQfx: true };
}

/** Verify the complete ASCII header is in the existing OFX decoder's byte
 * probe before choosing a declared character encoding. Never guess a late
 * declaration or change the legacy OFX decoder's behavior. */
export function parseQfxBytes(bytes: Uint8Array): OfxParseResult {
  const probe = bytes.subarray(0, OFX_ENCODING_PROBE_BYTES);
  // Windows-1252 is single-byte; the root index therefore corresponds to the
  // raw byte offset, regardless of the declaration not yet interpreted.
  const root = new TextDecoder('windows-1252').decode(probe).indexOf('<OFX>');
  if (root < 0) unsupported();
  const bom = probe[0] === 0xef && probe[1] === 0xbb && probe[2] === 0xbf ? 3 : 0;
  if (probe.subarray(bom, root).some(byte => byte > 0x7f)) unsupported();
  return parseQfx(decodeOfxBytes(bytes));
}
