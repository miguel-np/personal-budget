import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BudgetContextManager } from './budget-context.js';
import type { RequestAdmissionController } from './request-admission.js';
import { createMovementContext, type MovementContext } from './movement-context.js';
import { registerFirstBudgetRoutes } from './first-budget-routes.js';
import { registerExistingBudgetRoutes } from './existing-budget-routes.js';

interface SanitizedErrorResponse {
  readonly statusCode: number;
  readonly body: { readonly error: { readonly code: string; readonly message: string } };
}
interface BudgetRoutesDependencies {
  readonly budgetContext?: BudgetContextManager;
  readonly requestAdmission: RequestAdmissionController;
  readonly budgetCurrency: string;
  readonly beforeBudgetSwitch?: () => Promise<void>;
  readonly budgetStateDirectory?: () => string;
  readonly sanitizedErrorResponse: (error: unknown) => SanitizedErrorResponse;
}

export class FixedWindowRateLimiter {
  private windowStartedAt = 0;
  private requests = 0;
  public constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}
  public consume(now = Date.now()): { readonly allowed: boolean; readonly retryAfterSeconds: number } {
    if (now - this.windowStartedAt >= this.windowMs || now < this.windowStartedAt) {
      this.windowStartedAt = now;
      this.requests = 0;
    }
    if (this.requests >= this.maxRequests) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((this.windowStartedAt + this.windowMs - now) / 1_000)),
      };
    }
    this.requests += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** Local-only budget discovery and context transition endpoints with explicit rate limits. */
export async function registerBudgetRoutes(
  app: FastifyInstance,
  dependencies: BudgetRoutesDependencies,
): Promise<MovementContext> {
  const { budgetContext, requestAdmission, sanitizedErrorResponse } = dependencies;
  const movementContext = createMovementContext(budgetContext);
  if (!budgetContext) return movementContext;

  const listRateLimiter = new FixedWindowRateLimiter(60, 60_000);
  const switchRateLimiter = new FixedWindowRateLimiter(5, 60_000);

  app.addHook('preHandler', async (request, reply) => {
    const pathname = request.url.split('?', 1)[0];
    if (!budgetContext.hasActiveBudget &&
        pathname !== '/health' && pathname !== '/ready' &&
        pathname !== '/api/v1/budgets' && pathname !== '/api/v1/budgets/active' && pathname !== '/api/v1/budgets/preview' &&
        pathname !== '/api/v1/budgets/recovery' && pathname !== '/api/v1/budgets/existing' && pathname !== '/api/v1/budgets/existing/preview' && pathname !== '/api/v1/setup') {
      return reply.code(503).send({
        error: {
          code: 'BUDGET_NOT_SELECTED',
          message: 'Selecciona un presupuesto local antes de consultar sus datos.',
        },
      });
    }
  });

  app.get('/api/v1/budgets', async (_request, reply) => {
    const limit = listRateLimiter.consume();
    if (!limit.allowed) {
      return reply.code(429).header('retry-after', String(limit.retryAfterSeconds)).send({
        error: { code: 'BUDGET_LIST_RATE_LIMITED', message: 'Se han realizado demasiadas consultas de presupuestos locales. Espera y vuelve a intentarlo.' },
      });
    }
    let release: (() => void) | null = null;
    let previous: string | null = null;
    try {
      release = await requestAdmission.beginExclusive();
      previous = dependencies.budgetStateDirectory?.() ?? null;
      const data = await budgetContext.refreshBudgets();
      reply.header('cache-control', 'no-store');
      return { data, movementContext: movementContext(), ...(await budgetContext.firstBudgetCreationPending() ? { creationPending: true } : {}) };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode >= 500 ? 503 : normalized.statusCode).send(
        normalized.statusCode >= 500
          ? { error: { code: 'BUDGET_DISCOVERY_FAILED', message: 'No se pudieron consultar los presupuestos locales.' } }
          : normalized.body,
      );
    } finally {
      try {
        if (previous !== null && previous !== dependencies.budgetStateDirectory?.()) await dependencies.beforeBudgetSwitch?.();
      } finally { release?.(); }
    }
  });

  app.post('/api/v1/budgets/active', async (request, reply) => {
    const limit = switchRateLimiter.consume();
    if (!limit.allowed) {
      return reply.code(429).header('retry-after', String(limit.retryAfterSeconds)).send({
        error: { code: 'BUDGET_SWITCH_RATE_LIMITED', message: 'Se han realizado demasiados cambios de presupuesto. Espera antes de volver a intentarlo.' },
      });
    }
    const parsed = z.object({ key: z.string().regex(/^[a-f0-9]{64}$/) }).strict().safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'INVALID_BUDGET_SELECTION', message: 'La selección de presupuesto no es válida.' } });
    }
    let release: (() => void) | null = null;
    try {
      release = await requestAdmission.beginExclusive();
      if (await budgetContext.firstBudgetCreationPending()) return reply.code(409).send({
        error: { code: 'BUDGET_CREATION_PENDING', message: 'Hay una creación de presupuesto pendiente de comprobar. No se cambiará el presupuesto activo.' },
      });
      await dependencies.beforeBudgetSwitch?.();
      const active = await budgetContext.switchBudget(parsed.data.key);
      return { data: active };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode >= 500 ? 503 : normalized.statusCode).send(
        normalized.statusCode >= 500
          ? { error: { code: 'BUDGET_SWITCH_FAILED', message: 'No se pudo completar el cambio de presupuesto. Se ha conservado el contexto anterior cuando ha sido posible.' } }
          : normalized.body,
      );
    } finally {
      release?.();
    }
  });
  await registerFirstBudgetRoutes(app, {
    budgetContext, requestAdmission, movementContext, budgetCurrency: dependencies.budgetCurrency,
    previewLimiter: listRateLimiter, commitLimiter: switchRateLimiter,
    ...(dependencies.beforeBudgetSwitch ? { beforeBudgetSwitch: dependencies.beforeBudgetSwitch } : {}),
  });
  await registerExistingBudgetRoutes(app, {
    budgetContext, requestAdmission, movementContext, previewLimiter: listRateLimiter, commitLimiter: switchRateLimiter,
    ...(dependencies.beforeBudgetSwitch ? { beforeBudgetSwitch: dependencies.beforeBudgetSwitch } : {}),
  });
  return movementContext;
}
