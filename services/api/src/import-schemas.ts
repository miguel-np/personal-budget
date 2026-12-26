import { isIsoDate } from '@personal-budget/finance-core';
import { z } from 'zod';
import { InboxOptionsSchema } from './statement-validation.js';
import { assertExpectedMovementContext, MovementContextSchema } from './movement-context.js';

const ImportRecordSchema = z.object({
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date.'),
  amount: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer.').refine((amount) => amount !== 0, 'amount cannot be zero.'),
  payee_name: z.string().trim().min(1).max(200),
  imported_payee: z.string().trim().max(500).optional(),
  category: z.string().trim().min(1).max(128).optional(),
  notes: z.string().max(2_000).optional(),
  imported_id: z.string().trim().min(1).max(500),
}).strict();
export const ImportRequestSchema = z.object({
  expectedBudgetKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expectedMovementContext: MovementContextSchema.optional(),
  accountId: z.string().trim().min(1).max(128),
  sourceFormat: z.literal('ofx').optional(),
  sourceCurrencyCode: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'sourceCurrencyCode must be an ISO-style currency code.').optional(),
  allowUnverifiedCurrency: z.boolean().optional().default(false),
  inboxId: z.string().uuid().optional(),
  manualStatement: z.boolean().default(false),
  manualReviewToken: z.string().uuid().optional(),
  reviewAcknowledged: z.boolean().optional().default(false),
  inboxOptions: InboxOptionsSchema.optional(),
  records: z.array(ImportRecordSchema).min(1).max(2_000),
}).strict().superRefine((request, context) => {
  if ((request.manualStatement || request.manualReviewToken) && (!request.expectedMovementContext || request.inboxId)) {
    context.addIssue({ code: 'custom', path: ['manualStatement'], message: 'A manual statement requires an active movement context and no inbox ID.' });
  }
  if (request.sourceFormat !== 'ofx' && (request.sourceCurrencyCode !== undefined || request.allowUnverifiedCurrency)) {
    context.addIssue({
      code: 'custom',
      path: ['sourceFormat'],
      message: 'OFX currency metadata requires sourceFormat=ofx.',
    });
  }
});
export class ImportBudgetChangedError extends Error {
  constructor() {
    super('El presupuesto activo ha cambiado o no se puede verificar. No se ha escrito ningún movimiento. Vuelve a previsualizar en el presupuesto correcto.');
  }
}

// Call under the HTTP admission lease, before inbox work or adapter reads.
// Discovery, setup and switching acquire exclusive admission before changing the adapter.
export function parseImportRequest(body: unknown, activeBudgetKey: string | null | undefined, movementContext: string | null = null) {
  const request = ImportRequestSchema.parse(body);
  if (request.expectedBudgetKey !== undefined && request.expectedBudgetKey !== activeBudgetKey) {
    throw new ImportBudgetChangedError();
  }
  assertExpectedMovementContext(request.expectedMovementContext, movementContext);
  return request;
}

export const TransferRequestSchema = z.object({
  expectedMovementContext: MovementContextSchema.optional(),
  sourceAccountId: z.string().trim().min(1).max(128),
  destinationAccountId: z.string().trim().min(1).max(128),
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date.'),
  amountMinor: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer.').positive().max(Number.MAX_SAFE_INTEGER),
  notes: z.string().max(2_000).optional(),
  importedId: z.string().trim().min(1).max(500),
}).strict();

export function parseTransferRequest(body: unknown, movementContext: string | null) {
  const request = TransferRequestSchema.parse(body);
  assertExpectedMovementContext(request.expectedMovementContext, movementContext);
  return request;
}
