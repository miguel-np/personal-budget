import { BudgetRepositoryError } from '@personal-budget/finance-core';
import { ZodError } from 'zod';
import { AccountScopeError } from './account-scope.js';
import { ImportBudgetChangedError } from './import-schemas.js';
import { MovementContextChangedError } from './movement-context.js';
import { InboxError } from './statement-inbox.js';

export function sanitizedErrorResponse(error: unknown): { statusCode: number; body: { error: { code: string; message: string } } } {
  if (error instanceof MovementContextChangedError) {
    return { statusCode: 409, body: { error: { code: 'MOVEMENT_CONTEXT_CHANGED', message: error.message } } };
  }
  if (error instanceof ImportBudgetChangedError) {
    return { statusCode: 409, body: { error: { code: 'IMPORT_BUDGET_CHANGED', message: error.message } } };
  }
  if (error instanceof InboxError) return { statusCode: error.status, body: { error: { code: error.code, message: error.message } } };
  if (error instanceof AccountScopeError) {
    return { statusCode: 400, body: { error: { code: error.code, message: error.message } } };
  }
  if (error instanceof ZodError) {
    return { statusCode: 400, body: { error: { code: 'INVALID_REQUEST', message: 'Request parameters are invalid.' } } };
  }
  if (error instanceof BudgetRepositoryError) {
    if (error.code === 'INVALID_INPUT') return { statusCode: 400, body: { error: { code: error.code, message: error.message } } };
    if (error.code === 'NOT_CONFIGURED') return { statusCode: 503, body: { error: { code: error.code, message: 'La conexión con el presupuesto local aún no está configurada.' } } };
    if (error.code === 'CLOSED') return { statusCode: 503, body: { error: { code: error.code, message: 'Se ha cerrado la conexión con el presupuesto local.' } } };
  }
  if (error instanceof RangeError || (error instanceof Error && error.name === 'InvalidPeriodError')) {
    return { statusCode: 400, body: { error: { code: 'INVALID_PERIOD', message: error.message } } };
  }
  return { statusCode: 502, body: { error: { code: 'UPSTREAM_FAILURE', message: 'The local finance service could not complete this request.' } } };
}

