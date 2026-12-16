import { z } from 'zod';

const identifier = z.string().min(1).max(128).refine((value) => value.trim() === value);
const identifierSet = (minimum: number, maximum: number) => z.array(identifier).min(minimum).max(maximum)
  .refine((values) => new Set(values).size === values.length)
  .transform((values) => values.toSorted());

const scopeSchema = z.strictObject({
  origin: z.literal('backend-effective-scope'),
  destination: z.literal('local'),
  budgetKey: identifier,
  accountIds: identifierSet(1, 200),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  scopeRevision: identifier,
  purpose: identifier,
  connectionId: identifier,
  modelId: identifier,
}).refine(({ startDate, endDate }) => startDate <= endDate);

const issueSchema = z.strictObject({
  scope: scopeSchema,
  tools: identifierSet(1, 32),
  lifetimeMs: z.number().int().min(1).max(600_000),
  maxReads: z.number().int().min(1).max(32),
});

type Scope = z.output<typeof scopeSchema>;

export type LocalReadDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'inactive' | 'context-changed' | 'tool-not-allowed' | 'limit-reached' };

interface LocalAnalysisPermission {
  consumeRead(currentEffectiveScope: unknown, toolId: unknown): LocalReadDecision;
  revoke(): void;
}

function sameScope(issued: Scope, current: Scope): boolean {
  const keys = [
    'budgetKey', 'currency', 'startDate', 'endDate', 'scopeRevision', 'purpose', 'connectionId', 'modelId',
  ] as const;
  return keys.every((key) => issued[key] === current[key]) &&
    issued.accountIds.length === current.accountIds.length &&
    issued.accountIds.every((accountId, index) => accountId === current.accountIds[index]);
}

// Internal only: the issuer and the current snapshot must come from the backend,
// not a request payload. This permission never authorizes model or network output.
export function issueLocalAnalysisPermission(
  effectiveGrant: unknown,
  clock: () => number = () => performance.now(),
): LocalAnalysisPermission | undefined {
  const parsed = issueSchema.safeParse(effectiveGrant);
  if (!parsed.success) return undefined;
  const { scope, tools, lifetimeMs, maxReads } = parsed.data;
  const issuedAt = clock();
  const expiresAt = issuedAt + lifetimeMs;
  if (!Number.isFinite(expiresAt) || issuedAt < 0 || issuedAt >= expiresAt) return undefined;
  const state = { activeScope: scope as Scope | undefined, previousTime: issuedAt, reads: 0 };
  const allowedTools = new Set(tools);
  const revoke = () => { state.activeScope = undefined; };

  return Object.freeze({
    revoke,
    consumeRead(currentEffectiveScope: unknown, toolId: unknown): LocalReadDecision {
      const activeScope = state.activeScope;
      if (!activeScope) return { allowed: false, reason: 'inactive' };
      const now = clock();
      if (!Number.isFinite(now) || now < state.previousTime || now >= expiresAt) {
        revoke();
        return { allowed: false, reason: 'inactive' };
      }
      state.previousTime = now;
      const current = scopeSchema.safeParse(currentEffectiveScope);
      if (!current.success || !sameScope(activeScope, current.data)) {
        revoke();
        return { allowed: false, reason: 'context-changed' };
      }
      if (typeof toolId !== 'string' || !allowedTools.has(toolId)) {
        return { allowed: false, reason: 'tool-not-allowed' };
      }
      if (state.reads >= maxReads) return { allowed: false, reason: 'limit-reached' };
      state.reads += 1;
      return { allowed: true };
    },
  });
}
