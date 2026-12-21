import type { PlanningData } from './goals-model.js';

export interface CommitmentContext {
  currency: string;
  scope: { mode: 'all' | 'selected'; accountIds: readonly string[] };
}
export type CommitmentContextStatus = 'ready' | 'checking' | 'changed' | 'unavailable';

export function commitmentContextFor(data: PlanningData | undefined): CommitmentContext | null {
  if (!data || !/^[A-Z]{3}$/.test(data.currency)) return null;
  const { mode, accountIds } = data.accountScope;
  if (mode === 'all') return { currency: data.currency, scope: { mode, accountIds: [] } };
  if (mode !== 'selected' || !Array.isArray(accountIds) ||
      !accountIds.every((id) => typeof id === 'string' && id.length > 0) ||
      new Set(accountIds).size !== accountIds.length) return null;
  return { currency: data.currency, scope: { mode, accountIds: [...accountIds].sort() } };
}

export function commitmentContextStatus(current: CommitmentContext | null, origin: CommitmentContext | null, pending: readonly boolean[]): CommitmentContextStatus {
  if (pending.some(Boolean)) return 'checking';
  if (!current) return 'unavailable';
  if (origin && (origin.currency !== current.currency || origin.scope.mode !== current.scope.mode ||
      origin.scope.accountIds.length !== current.scope.accountIds.length ||
      origin.scope.accountIds.some((id, index) => id !== current.scope.accountIds[index]))) return 'changed';
  return 'ready';
}
