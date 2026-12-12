import { buildCsvRecords, decodeCsvBytes, decodeOfxBytes, parseCsv, parseOfx } from '@personal-budget/statement-import';
import type { BudgetCategory, ImportRecord } from '@personal-budget/finance-core';
import { z } from 'zod';
import { InboxError } from './statement-inbox.js';

const column = z.string().regex(/^(?:|0|[1-9]\d?)$/);
export const InboxOptionsSchema = z.discriminatedUnion('format', [
  z.object({
    format: z.literal('csv'), delimiter: z.enum([',', ';', '\t']), decimalSeparator: z.enum([',', '.']),
    dateFormat: z.enum(['iso', 'dmy', 'mdy']), invertSign: z.boolean(),
    columns: z.object({ date: column, description: column, amount: column, debit: column, credit: column, category: column, sourceId: column }).strict(),
    duplicatePolicy: z.enum(['omit', 'keep']).nullable(), validOnlyAcknowledged: z.boolean(),
  }).strict(),
  z.object({ format: z.literal('ofx'), rejectedAcknowledged: z.boolean() }).strict(),
]);
export type InboxOptions = z.infer<typeof InboxOptionsSchema>;

function invalid(): never {
  throw new InboxError('INBOX_VALIDATION_FAILED', 'El extracto, sus opciones o los movimientos no coinciden. Revisa el archivo y vuelve a previsualizar.', 422);
}
function canonical(records: readonly ImportRecord[]): string[] {
  return records.map((record) => JSON.stringify({
    date: record.date, amount: record.amount, payee_name: record.payee_name?.trim() ?? null,
    imported_payee: record.imported_payee?.trim() ?? null, category: record.category?.trim() ?? null,
    notes: record.notes ?? null, imported_id: record.imported_id?.trim() ?? null,
  })).sort();
}
export async function validateInboxStatement(
  bytes: Buffer, format: 'csv' | 'ofx', options: InboxOptions | undefined, accountId: string,
  records: readonly ImportRecord[], categories: readonly BudgetCategory[],
  sourceFormat: 'ofx' | undefined, sourceCurrencyCode: string | undefined,
): Promise<void> {
  if (!options || options.format !== format) invalid();
  try {
    let expected: readonly ImportRecord[];
    if (options.format === 'csv') {
      if (sourceFormat) invalid();
      const table = parseCsv(decodeCsvBytes(bytes), options.delimiter);
      if (table.length < 2) invalid();
      const columns = table[0]!.length;
      if (Object.values(options.columns).some((value) => value !== '' && Number(value) >= columns)) invalid();
      const result = await buildCsvRecords(table.slice(1), categories, {
        accountId, expectedColumns: columns, columns: options.columns,
        dateFormat: options.dateFormat, decimalSeparator: options.decimalSeparator, invertSign: options.invertSign,
      }, options.duplicatePolicy);
      if (result.rejected.length && !options.validOnlyAcknowledged) invalid();
      if (result.duplicateGroups.length && !options.duplicatePolicy) invalid();
      expected = result.records;
    } else {
      if (sourceFormat !== 'ofx') invalid();
      const result = parseOfx(decodeOfxBytes(bytes));
      if (result.rejected.length && !options.rejectedAcknowledged) invalid();
      if ((result.currencyCode ?? undefined) !== sourceCurrencyCode) invalid();
      expected = result.records;
    }
    if (!expected.length || JSON.stringify(canonical(records)) !== JSON.stringify(canonical(expected))) invalid();
  } catch (error) {
    if (error instanceof InboxError) throw error;
    invalid();
  }
}
