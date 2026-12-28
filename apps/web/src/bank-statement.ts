/** Restricted single-account formats, converted in memory for the existing CSV review. */
type Statement = { text: string; currency: string | null; dateFormat: 'dmy' | 'iso'; hint: string };
function table(rows: string[][]) {
  if (!rows.length || rows.length > 2000) throw new Error('Elige un único extracto con entre 1 y 2000 operaciones.');
  return [['Fecha', 'Concepto', 'Importe', 'Transaction ID'], ...rows].map(row =>
    row.map(cell => '"' + cell.replaceAll('"', '""') + '"').join(';')).join('\n');
}
function unsupported(): never {
  throw new Error('Extracto no compatible. Usa un archivo de una sola cuenta sin desgloses, o elige CSV u OFX.');
}
export function readQif(text: string): Statement {
  const lines = text.trim().split(/\r\n?|\n/);
  if (!/^!Type:(Bank|Cash|CCard)$/iu.test(lines.shift() ?? '')) unsupported();
  const rows: string[][] = [];
  let fields = new Map<string,string>();
  for (const raw of lines) {
    if (!raw.trim()) continue;
    if (raw === '^') {
      const date = fields.get('D') ?? '';
      const money = fields.get('T') ?? fields.get('U') ?? '';
      const description = [fields.get('P'), fields.get('M')].filter(Boolean).join(' · ');
      if (!/^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/.test(date) || !description ||
          !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(money) ||
          (fields.has('U') && fields.get('U') !== money) || fields.get('L')?.includes('[')) unsupported();
      rows.push([date.replace(/[.-]/g, '/'), description, money.replaceAll(',', ''), '']);
      fields = new Map();
    } else {
      const key = raw.charAt(0);
      if (!'DTUPMLCN'.includes(key) || fields.has(key)) unsupported();
      fields.set(key, raw.slice(1).trim());
    }
  }
  if (fields.size) unsupported();
  return { text: table(rows), dateFormat: 'dmy', currency: null,
    hint: 'QIF convertido a tabla. Comprueba día/mes o mes/día y divisa. Solo se importan fecha, concepto, nota como parte del concepto e importe.' };
}
export function readCamt(text: string): Statement {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) unsupported();
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const root = doc.documentElement;
  const namespace = root.namespaceURI;
  if (root.localName !== 'Document' || !namespace || !/^urn:iso:std:iso:20022:tech:xsd:camt\.053\.001\.\d{2}$/.test(namespace) ||
      doc.getElementsByTagName('parsererror').length || [...doc.getElementsByTagName('*')].some(item => item.namespaceURI !== namespace)) unsupported();
  function one(parent: Element, key: string): Element {
    const matches = [...parent.children].filter(node => node.localName === key);
    return matches.length === 1 ? matches[0]! : unsupported();
  }
  function value(node: Element) { return node.textContent?.trim() || unsupported(); }
  const statement = one(one(root, 'BkToCstmrStmt'), 'Stmt');
  const currency = value(one(one(statement, 'Acct'), 'Ccy'));
  if (!/^[A-Z]{3}$/.test(currency)) unsupported();
  const entries = [...statement.children].filter(node => node.localName === 'Ntry');
  if (entries.length !== doc.getElementsByTagNameNS(namespace, 'Ntry').length) unsupported();
  const rows = entries.map(item => {
    const amount = one(item, 'Amt');
    const direction = value(one(item, 'CdtDbtInd'));
    const date = value(one(item, 'BookgDt'));
    const details = item.getElementsByTagNameNS(namespace, 'TxDtls');
    if (details.length > 1 || amount.getAttribute('Ccy') !== currency || !/^\d+(?:\.\d{1,2})?$/.test(value(amount)) ||
        !['DBIT','CRDT'].includes(direction) || value(one(item, 'Sts')) !== 'BOOK' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) unsupported();
    const description = [...item.getElementsByTagNameNS(namespace, 'Ustrd')].map(value).join(' ') ||
      value(one(item, 'AddtlNtryInf'));
    const ref = [...item.children].find(node => node.localName === 'AcctSvcrRef')?.textContent?.trim();
    return [date, description, (direction === 'DBIT' ? '-' : '') + value(amount), ref && ref !== 'NOTPROVIDED' ? ref : ''];
  });
  return { text: table(rows), currency, dateFormat: 'iso', hint: 'CAMT.053 convertido a tabla. Solo se incluyen apuntes contabilizados. Comprueba el destino en ' + currency + '.' };
}
