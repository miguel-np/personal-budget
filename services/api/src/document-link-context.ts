import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { BudgetContextManager } from './budget-context.js';

export const DocumentLinkContextSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export type DocumentLinkContext = () => string | null;

export const documentLinkContextChanged = {
  error: {
    code: 'DOCUMENT_LINK_CONTEXT_CHANGED',
    message: 'El presupuesto activo ha cambiado o no se puede comprobar. Vuelve a cargar la aplicación y revisa los vínculos antes de guardar.',
  },
} as const;

// A per-instance freshness value, not an authorization credential. Call under the
// existing HTTP admission lease, which excludes budget discovery and activation.
export function createDocumentLinkContext(manager?: Pick<BudgetContextManager, 'getActiveBudgetKey' | 'getActivationRevision'>): DocumentLinkContext {
  const instance = randomUUID();
  return () => {
    const key = manager?.getActiveBudgetKey() ?? null;
    if (manager && key === null) return null;
    return createHash('sha256').update(JSON.stringify([instance, key, manager?.getActivationRevision() ?? 0])).digest('hex');
  };
}
