import { BudgetRepositoryError, normalizeCurrencyCode } from '@personal-budget/finance-core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { BudgetContextManager } from './budget-context.js';
import { MovementContextSchema, type MovementContext } from './movement-context.js';
import type { RequestAdmissionController } from './request-admission.js';
import { createPreviewConfirmations } from './preview-confirmations.js';

const Name = z.string().trim().min(1).max(100).refine(name => !/[\p{Cc}\p{Cf}]/u.test(name));
const Preview = z.object({ name: Name }).strict();
const Commit = z.object({ name: Name, reviewToken: z.uuid(), confirmed: z.literal(true) }).strict();
type Limiter = { consume(): { allowed: boolean; retryAfterSeconds: number } };

type Dependencies = {
  readonly budgetContext: BudgetContextManager;
  readonly requestAdmission: RequestAdmissionController;
  readonly movementContext: MovementContext;
  readonly budgetCurrency: string;
  readonly previewLimiter: Limiter;
  readonly commitLimiter: Limiter;
  readonly beforeBudgetSwitch?: () => Promise<void>;
};

function fail(reply: FastifyReply, statusCode: number, code: string, message: string) {
  return reply.code(statusCode).send({ error: { code, message } });
}

function creationError(reply: FastifyReply, error: unknown) {
  if (error instanceof BudgetRepositoryError) {
    if (error.code === 'BUDGET_CREATION_NOT_EMPTY') return fail(reply, 409, error.code, 'Ya existe un presupuesto local o en el servidor. No se creará otro durante la configuración inicial.');
    if (error.code === 'BUDGET_CREATION_PENDING') return fail(reply, 409, error.code, 'Hay una creación de presupuesto pendiente de comprobar. No vuelvas a crear el presupuesto.');
    if (error.code === 'BUDGET_CREATION_UNCERTAIN') return fail(reply, 502, error.code, 'No se pudo confirmar la creación completa. El presupuesto puede existir. No repitas la operación.');
  }
  return fail(reply, 503, 'BUDGET_CREATION_UNAVAILABLE', 'No se pudo comprobar un servidor local vacío y autenticado ni un directorio de datos nuevo. Se conservan los datos existentes.');
}

function rateLimited(reply: FastifyReply, limiter: Limiter) {
  const limit = limiter.consume();
  if (limit.allowed) return false;
  reply.header('retry-after', String(limit.retryAfterSeconds));
  fail(reply, 429, 'BUDGET_CREATION_RATE_LIMITED', 'Espera un momento antes de volver a revisar la creación del presupuesto.');
  return true;
}

export async function registerFirstBudgetRoutes(app: FastifyInstance, deps: Dependencies): Promise<void> {
  const { budgetContext, requestAdmission, movementContext } = deps;
  const confirmations = createPreviewConfirmations();
  const binding = (name: string, currency: string) => [name, currency, budgetContext.getActivationRevision()] as const;
  const currency = normalizeCurrencyCode(deps.budgetCurrency);

  app.post('/api/v1/budgets/additional', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const context = { expectedMovementContext: MovementContextSchema };
    const body = z.union([Preview.extend(context), Commit.extend(context)]).safeParse(request.body);
    if (!currency || !body.success) return fail(reply, 400, 'INVALID_REQUEST', 'Revisa el nombre del presupuesto.');
    const data = body.data;
    const commit = 'reviewToken' in data;
    if (rateLimited(reply, commit ? deps.commitLimiter : deps.previewLimiter)) return;
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      if (movementContext() !== data.expectedMovementContext) throw new Error();
      const input = { name: data.name, currency };
      const { snapshot } = await budgetContext.additionalBudget(input);
      const key = ['additional', data.expectedMovementContext, snapshot];
      if (!commit) {
        const reviewToken = confirmations.issue(key);
        if (!reviewToken) throw new Error();
        return { data: { ...input, reviewToken } };
      }
      if (!confirmations.consume(data.reviewToken, key)) throw new Error();
      await deps.beforeBudgetSwitch?.();
      const result = await budgetContext.additionalBudget(input, snapshot);
      return reply.code(201).send({ data: { key: result.key, name: input.name, active: true }, movementContext: movementContext() });
    } catch {
      return fail(reply, 409, 'ADDITIONAL_BUDGET_UNAVAILABLE', commit ?
        'No se pudo confirmar la creación. Reinicia y revisa la lista antes de continuar. No repitas el alta.' :
        'Comprueba que el nombre sea nuevo. Esta opción requiere una instalación local sin conexión inicial a otro archivo ni restauración restringida.');
    } finally { release?.(); }
  });

  app.post('/api/v1/budgets/recovery', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const body = z.union([z.strictObject({ preview: z.literal(true) }), z.strictObject({ confirmed: z.literal(true), reviewToken: z.uuid() })]).safeParse(request.body);
    if (!body.success) return fail(reply, 400, 'INVALID_REQUEST', 'Revisa la recuperación.');
    if (rateLimited(reply, deps.commitLimiter)) return;
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      const { name, snapshot } = await budgetContext.initialRecovery();
      const key = ['initial-recovery', snapshot];
      if ('preview' in body.data) {
        const reviewToken = confirmations.issue(key);
        if (!reviewToken) throw new Error();
        return { data: { name, reviewToken } };
      }
      if (!confirmations.consume(body.data.reviewToken, key)) throw new Error();
      await deps.beforeBudgetSwitch?.();
      await budgetContext.initialRecovery(snapshot);
      return { data: { recovered: true } };
    } catch {
      return fail(reply, 409, 'RECOVERY_UNAVAILABLE', 'No se pudo verificar una única configuración pendiente. Conserva los archivos y no repitas el alta.');
    } finally { release?.(); }
  });

  app.post('/api/v1/budgets/preview', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (rateLimited(reply, deps.previewLimiter)) return;
    const parsed = Preview.safeParse(request.body);
    if (!parsed.success) return fail(reply, 400, 'INVALID_REQUEST', 'Escribe un nombre de presupuesto válido.');
    if (!currency) return creationError(reply, new Error());
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      await budgetContext.inspectFirstBudgetCreation();
      const { name } = parsed.data;
      const reviewToken = confirmations.issue(binding(name, currency));
      if (!reviewToken) return fail(reply, 429, 'BUDGET_CREATION_RATE_LIMITED', 'Hay demasiadas revisiones pendientes.');
      return { data: { name, currency, reviewToken } };
    } catch (error) { return creationError(reply, error); }
    finally { release?.(); }
  });

  app.post('/api/v1/budgets', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (rateLimited(reply, deps.commitLimiter)) return;
    const parsed = Commit.safeParse(request.body);
    if (!parsed.success) return fail(reply, 400, 'INVALID_REQUEST', 'Revisa y confirma el presupuesto antes de crearlo.');
    if (!currency) return creationError(reply, new Error());
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      const { name, reviewToken } = parsed.data;
      if (!confirmations.consume(reviewToken, binding(name, currency))) return fail(reply, 409, 'BUDGET_CREATION_REVIEW_REQUIRED', 'La revisión ha cambiado, ha caducado o ya se utilizó.');
      await deps.beforeBudgetSwitch?.();
      const budget = await budgetContext.createFirstBudget({ name, currency });
      return reply.code(201).send({ data: budget, movementContext: movementContext() });
    } catch (error) { return creationError(reply, error); }
    finally { release?.(); }
  });
}
