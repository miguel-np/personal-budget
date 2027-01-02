import { isIsoDate, type ImportRecord } from '@personal-budget/finance-core';
import { z } from 'zod';

export const IdentifierSchema = z.string().trim().min(1).max(128);
export const TransactionUpdateSchema = z.object({
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date').optional(),
  amount: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer').refine((value) => value !== 0, 'amount cannot be zero').optional(),
  imported_payee: z.string().max(500).transform((value) => value.trim()).optional(),
  category: IdentifierSchema.nullable().optional(),
  notes: z.string().max(2_000).optional(),
  cleared: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one supported transaction field is required');

export const TransactionStructureUpdateSchema = z.object({
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date').optional(),
  amount: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer').refine((value) => value !== 0, 'amount cannot be zero').optional(),
  imported_payee: z.string().max(500).transform((value) => value.trim()).optional(),
  category: IdentifierSchema.nullable().optional(),
  notes: z.string().max(2_000).optional(),
  cleared: z.boolean().optional(),
  is_parent: z.boolean().optional(),
  subtransactions: z.array(z.object({
    id: IdentifierSchema,
    account: IdentifierSchema,
    date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date'),
    amount: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer'),
    parent_id: IdentifierSchema.nullable().optional(),
    is_child: z.boolean().optional(),
    is_parent: z.boolean().optional(),
    category: IdentifierSchema.nullable().optional(),
    notes: z.string().max(2_000).optional(),
  }).passthrough()).min(1).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one supported transaction field is required');


export const CategoryBatchSchema = z.array(z.object({
  transactionId: IdentifierSchema,
  categoryId: IdentifierSchema,
  accountId: IdentifierSchema,
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date'),
  expectedCategoryId: IdentifierSchema.nullable(),
}).strict()).min(1).max(200).superRefine((changes, context) => {
  const seen = new Set<string>();
  for (const [index, change] of changes.entries()) {
    if (seen.has(change.transactionId)) context.addIssue({ code: 'custom', path: [index, 'transactionId'], message: 'Transaction ids must be unique within a batch.' });
    seen.add(change.transactionId);
  }
});
export const ImportRecordSchema = z.object({
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date'),
  amount: z.number().int().safe(),
  payee_name: z.string().trim().max(500).optional(),
  imported_payee: z.string().trim().max(500).optional(),
  category: IdentifierSchema.optional(),
  notes: z.string().max(2_000).optional(),
  imported_id: z.string().trim().max(500).optional(),
  cleared: z.boolean().optional(),
}).strict();

export function omitUndefinedImportFields(
  record: z.infer<typeof ImportRecordSchema>,
): ImportRecord {
  return {
    date: record.date,
    amount: record.amount,
    ...(record.payee_name === undefined ? {} : { payee_name: record.payee_name }),
    ...(record.imported_payee === undefined ? {} : { imported_payee: record.imported_payee }),
    ...(record.category === undefined ? {} : { category: record.category }),
    ...(record.notes === undefined ? {} : { notes: record.notes }),
    ...(record.imported_id === undefined ? {} : { imported_id: record.imported_id }),
    ...(record.cleared === undefined ? {} : { cleared: record.cleared }),
  };
}
