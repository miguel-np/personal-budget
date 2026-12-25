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
