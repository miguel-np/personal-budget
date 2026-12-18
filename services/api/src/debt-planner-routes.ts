import { randomUUID } from 'node:crypto';
import { compareDebtRepaymentStrategies, compareMortgageReviews } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DebtInputSchema,
  readPlanningData,
  StoredDebtSchema,
  updatePlanningData,
} from './planning-store.js';

function decimal(places: number) {
  const pattern = places === 2 ? /^\d{1,9}(?:[.,]\d{1,2})?$/u : /^-?\d{1,2}(?:[.,]\d{1,3})?$/u;
  return z.string().trim().regex(pattern).transform(value => {
    const [whole, fraction = ''] = value.split(/[.,]/u);
    return Number(whole + fraction.padEnd(places, '0'));
  });
}

const reviewPoint = z.object({
  referenceMonth: z.string().length(7), published: z.string().length(10), review: z.string().length(10),
  euribor: decimal(3), nominal: decimal(3), spread: decimal(3), payment: decimal(2),
}).strict().transform(({ payment, ...rest }) => ({ ...rest, paymentMinor: payment }));

const DebtIdSchema = z.object({ id: z.string().uuid() }).strict();
const DebtStatusSchema = z.object({ status: z.enum(['active', 'archived']) }).strict();
const DebtSimulationSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  monthlyExtraMinor: z.number().int().nonnegative().refine(Number.isSafeInteger),
  startMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  horizonMonths: z.number().int().min(1).max(600),
  hybridFirstDebtId: z.string().uuid().nullable(),
}).strict();

type SanitizedErrorResponse = {
  readonly statusCode: number;
  readonly body: { readonly error: { readonly code: string; readonly message: string } };
};

export interface DebtPlannerRoutesDependencies {
  readonly dataDirectory: () => string;
  readonly sanitizedErrorResponse: (error: unknown) => SanitizedErrorResponse;
}

export async function registerDebtPlannerRoutes(
  app: FastifyInstance,
  dependencies: DebtPlannerRoutesDependencies,
): Promise<void> {
  const { dataDirectory, sanitizedErrorResponse } = dependencies;

  app.post('/api/v1/planning/mortgage-reviews', async (request, reply) => {
    const input = z.object({ first: reviewPoint, last: reviewPoint }).strict().safeParse(request.body);
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date());
    const data = input.success && compareMortgageReviews(input.data.first, input.data.last, today);
    if (!data) return reply.code(400).send({ error: 'Revisa las fechas, cuotas y tipos introducidos.' });
    return { data };
  });

  app.get('/api/v1/planning/debts', async (_request, reply) => {
    try {
      const stored = await readPlanningData(dataDirectory());
      return { data: { debts: stored.debts } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/planning/debts', async (request, reply) => {
    try {
      const body = DebtInputSchema.parse(request.body);
      const now = new Date().toISOString();
      const debt = StoredDebtSchema.parse({
        ...body, id: randomUUID(), status: 'active', createdAt: now, updatedAt: now,
      });
      const saved = await updatePlanningData(dataDirectory(), (current) => {
        if (current.debts.length >= 100) throw new RangeError('No se pueden guardar más de 100 deudas.');
        return { data: { ...current, debts: [...current.debts, debt] }, result: debt };
      });
      return reply.code(201).send({ data: saved });
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.put('/api/v1/planning/debts/:id', async (request, reply) => {
    try {
      const params = DebtIdSchema.parse(request.params);
      const body = DebtInputSchema.parse(request.body);
      const now = new Date().toISOString();
      const result = await updatePlanningData(dataDirectory(), (current) => {
        const existing = current.debts.find((item) => item.id === params.id);
        if (!existing) return { data: current, result: null };
        const updated = StoredDebtSchema.parse({
          ...body, id: existing.id, status: existing.status,
          createdAt: existing.createdAt, updatedAt: now,
        });
        return { data: { ...current, debts: current.debts.map((item) => item.id === params.id ? updated : item) }, result: updated };
      });
      if (!result) return reply.code(404).send({ error: { code: 'DEBT_NOT_FOUND', message: 'No existe esa deuda en la planificación local.' } });
      return { data: result };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.patch('/api/v1/planning/debts/:id/status', async (request, reply) => {
    try {
      const params = DebtIdSchema.parse(request.params);
      const body = DebtStatusSchema.parse(request.body);
      const result = await updatePlanningData(dataDirectory(), (current) => {
        const existing = current.debts.find((item) => item.id === params.id);
        if (!existing) return { data: current, result: null };
        const updated = StoredDebtSchema.parse({ ...existing, status: body.status, updatedAt: new Date().toISOString() });
        return { data: { ...current, debts: current.debts.map((item) => item.id === params.id ? updated : item) }, result: updated };
      });
      if (!result) return reply.code(404).send({ error: { code: 'DEBT_NOT_FOUND', message: 'No existe esa deuda en la planificación local.' } });
      return { data: result };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/planning/debts/simulate', async (request, reply) => {
    try {
      const body = DebtSimulationSchema.parse(request.body);
      const stored = await readPlanningData(dataDirectory());
      const debts = stored.debts
        .filter((item) => item.status === 'active' && item.currency === body.currency)
        .map((item) => ({
          id: item.id, name: item.name, currency: item.currency,
          balanceMinor: item.balanceMinor, annualAprBps: item.annualAprBps,
          minimumPaymentMinor: item.minimumPaymentMinor, rateChanges: item.rateChanges, capitalizedFees: item.capitalizedFees,
        }));
      if (debts.length === 0) {
        return reply.code(409).send({
          error: { code: 'NO_ACTIVE_DEBTS', message: 'No hay deudas activas en la divisa seleccionada.' },
        });
      }
      const comparison = compareDebtRepaymentStrategies({
        debts, currency: body.currency, startMonth: body.startMonth,
        monthlyExtraMinor: body.monthlyExtraMinor, horizonMonths: body.horizonMonths,
      }, body.hybridFirstDebtId);
      return { data: { ...comparison, debts } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}
