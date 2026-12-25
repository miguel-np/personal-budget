export interface MovementBudgetSnapshot {
  readonly key: string;
  readonly movementContext: string;
}

export function parseMovementBudgetSnapshot(value: unknown): MovementBudgetSnapshot | null {
  if (typeof value !== 'object' || value === null) return null;
  const body = value as { data?: { active?: boolean; key?: unknown }[]; movementContext?: unknown };
  const active = Array.isArray(body.data) ? body.data.filter(item => item?.active === true) : [];
  const key = active[0]?.key;
  const token = body.movementContext;
  if (active.length !== 1 || typeof key !== 'string' || typeof token !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(key) || !/^[a-f0-9]{64}$/u.test(token) || key === token) return null;
  return { key, movementContext: token };
}

export function sameMovementBudgetSnapshot(left: MovementBudgetSnapshot | null, right: MovementBudgetSnapshot | null): boolean {
  return left !== null && right !== null && left.key === right.key && left.movementContext === right.movementContext;
}

export type BeginMovementBudgetObservation = () => (snapshot: MovementBudgetSnapshot | null) => boolean;

export async function readMovementBudgetSnapshot(signal?: AbortSignal): Promise<MovementBudgetSnapshot | null> {
  const response = await fetch('/api/v1/budgets', { ...(signal ? { signal } : {}), cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error();
  return parseMovementBudgetSnapshot(await response.json().catch(() => null));
}
