import { describe, expect, it } from 'vitest';
import { parseOfx, parseQfx, parseQfxBytes, decodeOfxBytes } from '../src/ofx-import.js';

const header = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\nCHARSET:1252\n\n';
const transaction = '<STMTTRN><TRNTYPE>DEBIT\n<DTPOSTED>20261012\n<TRNAMT>-12.50\n<FITID>synthetic-fitid\n<NAME>Compra sintética\n<MEMO>Nota sintética\n</STMTTRN>';
const source = header + '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR\n<BANKACCTFROM><BANKID>synthetic-bank\n<BRANCHID>01\n<ACCTID>synthetic-account\n</BANKACCTFROM><BANKTRANLIST>' + transaction + '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
const xml = '<?xml version="1.0" encoding="UTF-8"?><OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>GBP</CURDEF><CCACCTFROM><ACCTID>synthetic-card</ACCTID></CCACCTFROM><BANKTRANLIST><DTSTART>20261001</DTSTART><DTEND>20261031</DTEND><STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261012</DTPOSTED><TRNAMT>-0.01</TRNAMT><FITID>synthetic-card-fitid</FITID><NAME>Card &amp; test</NAME></STMTTRN></BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>';

describe('strict compatible QFX profile', () => {
  it('uses the exact same OFX record identity, civil date and signed hundredths', () => {
    const bytes = Uint8Array.from(source, character => character.charCodeAt(0));
    const text = decodeOfxBytes(bytes);
    const parsed = parseQfx(text);
    expect(parsed.records).toEqual(parseOfx(text).records);
    expect(parsed.records[0]).toMatchObject({ date: '2026-10-12', amount: -1250, payee_name: 'Compra sintética' });
    expect(parsed.currencyCode).toBe('EUR');
    expect(parsed.controlCurrencyCode).toBe('EUR');
  });

  it('allows SGML 1.03 and explicitly closed XML single card statements', () => {
    expect(parseQfx(source.replace('VERSION:102', 'VERSION:103')).records).toEqual(parseOfx(source).records);
    const result = parseQfx(xml);
    expect(result.records).toEqual(parseOfx(xml).records);
    expect(result.records[0]).toMatchObject({ amount: -1, payee_name: 'Card & test' });
    expect(result.currencyCode).toBe('GBP');
  });

  it('preserves identical duplicate policy and valid-only diagnostics for ordinary invalid records', () => {
    const repeated = source.replace(transaction, transaction + transaction);
    expect(parseQfx(repeated).duplicateRecords).toBe(1);
    expect(parseQfx(repeated).records).toHaveLength(1);
    expect(() => parseQfx(source.replace(transaction, transaction + transaction.replace('-12.50', '-13.50')))).toThrow(/FITID/);
    const invalid = transaction.replace('20261012', '20260230').replace('synthetic-fitid', 'another-fitid');
    expect(parseQfx(source.replace(transaction, transaction + invalid)).rejected).toHaveLength(1);
  });

  it.each([
    ['CSV masquerading as QFX', 'date;amount\n2026-10-12;12.50'],
    ['missing account', source.replace(/<BANKACCTFROM>[\s\S]*?<\/BANKACCTFROM>/, '')],
    ['missing bank ID', source.replace('<BANKID>synthetic-bank\n', '')],
    ['missing currency', source.replace('<CURDEF>EUR\n', '')],
    ['unknown currency', source.replace('CURDEF>EUR', 'CURDEF>ZZZ')],
    ['delimiter in account', source.replace('synthetic-account', 'synthetic|account')],
    ['proprietary sign-on', source.replace('<OFX>', '<OFX><INTU.BID>999\n')],
    ['proprietary transaction', source.replace('<MEMO>', '<INTU.BID>999\n<MEMO>')],
    ['correction', source.replace('<MEMO>', '<CORRECTFITID>previous\n<MEMO>')],
    ['pending', source.replace('<STMTTRN>', '<STMTTRNP>')],
    ['foreign currency', source.replace('<MEMO>', '<ORIGCURRENCY>GBP\n<MEMO>')],
    ['outside account statement', source.replace(transaction, '').replace('</OFX>', transaction + '</OFX>')],
    ['nested record', source.replace(transaction, '<STMTTRN>' + transaction + '</STMTTRN>')],
    ['multiple statements', source.replace('</BANKMSGSRSV1>', '<STMTTRNRS><STMTRS></STMTRS></STMTTRNRS></BANKMSGSRSV1>')],
    ['duplicate field', source.replace('<TRNAMT>', '<TRNAMT>99\n<TRNAMT>')],
    ['unbalanced aggregate', source.replace('</BANKTRANLIST>', '')],
    ['trailing markup', source + '<OFX></OFX>'],
    ['duplicate header', source.replace('VERSION:102', 'VERSION:103\nVERSION:102')],
    ['contradictory encoding', source.replace('SECURITY:NONE', 'SECURITY:NONE\nENCODING:UTF-8')],
    ['non-ASCII under ASCII declaration', source.replace('CHARSET:1252', 'CHARSET:USASCII')],
    ['malformed XML declaration', xml.replace('<?xml', '<?XML')],
    ['invalid timestamp', xml.replace('20261012', '20261012999999')],
    ['malformed balance metadata', source.replace('</STMTRS>', '<LEDGERBAL><BALAMT>invalid\n<DTASOF>20261012\n</LEDGERBAL></STMTRS>')],
    ['XML unclosed leaf', xml.replace('</ACCTID>', '')],
    ['attribute', xml.replace('<CURDEF>', '<CURDEF code="EUR">')],
    ['entity in account', xml.replace('synthetic-card</ACCTID>', 'synthetic&#124;card</ACCTID>')],
    ['unknown XML entity', xml.replace('&amp;', '&unknown;')],
    ['date outside declared interval', xml.replace('20261012', '20261112')],
    ['DTD', xml.replace('<OFX>', '<!DOCTYPE OFX [<!ENTITY x "x">]><OFX>')],
    ['investment', source.replace('BANKMSGSRSV1', 'INVSTMTMSGSRSV1')],
  ])('rejects %s without fallback', (_label, text) => {
    expect(() => parseQfx(text)).toThrow();
  });
});

describe('QFX byte-level encoding admission', () => {
  const longHeader = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\nOLDFILEUID:' + 'A'.repeat(4100) + '\nCHARSET:1252\n\n';
  const markup = source.slice(source.indexOf('<OFX>')).replace('Compra sintética', 'Compra é');
  it('does not silently decode UTF-8 before a late declared Windows-1252 header', () => {
    const bytes = new TextEncoder().encode(longHeader + markup);
    // The existing OFX decoder cannot see the late declaration, and therefore
    // interprets the two UTF-8 bytes differently from the declared code page.
    expect(decodeOfxBytes(bytes)).toContain('Compra é');
    expect(parseOfx(decodeOfxBytes(bytes)).records[0]?.payee_name).toBe('Compra é');
    expect(() => parseQfx(decodeOfxBytes(bytes))).toThrow();
    expect(() => parseQfxBytes(bytes)).toThrow();
  });
  it('accepts a fully visible declared Windows-1252 header exactly at the byte boundary, never beyond it', () => {
    const prefix = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\nOLDFILEUID:';
    const suffix = '\nCHARSET:1252\n\n';
    const padding = 4091 - prefix.length - suffix.length;
    const valid = prefix + 'A'.repeat(padding) + suffix + markup;
    const byteString = (value: string) => Uint8Array.from(value, character => character.charCodeAt(0));
    expect(parseQfxBytes(byteString(valid)).records[0]?.payee_name).toBe('Compra é');
    expect(() => parseQfxBytes(byteString(prefix + 'A'.repeat(padding + 1) + suffix + markup))).toThrow();
  });

  it('accepts UTF-8 BOM XML and rejects non-ASCII header bytes', () => {
    const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(xml)]);
    expect(parseQfxBytes(bom).records).toEqual(parseOfx(xml).records);
    const invalid = Uint8Array.from(source.replace('SECURITY:NONE', 'SECURITY:NONE\nOLDFILEUID:é'), character => character.charCodeAt(0));
    expect(() => parseQfxBytes(invalid)).toThrow();
  });
});
