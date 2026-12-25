import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { BudgetContextManager } from './budget-context.js';

export const MovementContextSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export type MovementContext = () => string | null;

// Process-local freshness value, not an authorization credential. Call under
// the existing admission lease or the exclusive budget-discovery transition.
export function createMovementContext(manager?: Pick<BudgetContextManager, 'getActiveBudgetKey' | 'getActivationRevision'>): MovementContext {
  const instance = randomUUID();
  return () => {
    const key = manager?.getActiveBudgetKey() ?? null;
    if (key === null) return null;
    return createHash('sha256').update(JSON.stringify([instance, key, manager?.getActivationRevision() ?? 0])).digest('hex');
  };
}

export class MovementContextChangedError extends Error {
  constructor() {
    super('El presupuesto activo ha cambiado o no se puede comprobar. No se ha escrito ningún movimiento con esta solicitud. Recarga la aplicación y revisa el presupuesto antes de previsualizar de nuevo.');
  }
}

// Older API clients may omit the condition. An opted-in request never falls
// back to the currently active budget when its context cannot be verified.
export function assertExpectedMovementContext(expected: string | undefined, current: string | null): void {
  if (expected !== undefined && expected !== current) throw new MovementContextChangedError();
}
