import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { evaluateBudgetAlertRules, isIsoDate } from '@personal-budget/finance-core';
import type { BudgetAlertCategory, BudgetAlertRule, BudgetRepository } from '@personal-budget/finance-core';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { readFinancialActionState, updateFinancialActionState } from './financial-actions-store.js';

export const PlanningMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must use YYYY-MM.');
export const SafeMinorAmountSchema = z.number().int().refine(Number.isSafeInteger, 'Amounts must be safe integers in minor currency units.');

const BudgetAlertRulesRequestSchema = z.object({
  rules: z.array(z.object({
    id: z.string().uuid().optional(),
    categoryId: z.string().trim().min(1).max(128),
    metric: z.enum(['percent_used', 'remaining_minor', 'overspend_minor', 'overspend_percent']),
    threshold: SafeMinorAmountSchema.nonnegative().max(1_000_000_000_000),
    enabled: z.boolean().default(true),
  }).strict().superRefine((rule, context) => {
    if ((rule.metric === 'percent_used' || rule.metric === 'overspend_percent') && (rule.threshold < 1 || rule.threshold > 500)) {
      context.addIssue({ code: 'custom', path: ['threshold'], message: 'Percentage threshold must be between 1 and 500.' });
    }
    if (rule.metric === 'overspend_minor' && rule.threshold < 1) {
      context.addIssue({ code: 'custom', path: ['threshold'], message: 'Overspend threshold must be greater than zero.' });
    }
  })).max(500),
}).strict().superRefine((value, context) => {
  const keys = new Set<string>();
  value.rules.forEach((rule, index) => {
    const key = rule.categoryId + ':' + rule.metric;
    if (keys.has(key)) context.addIssue({ code: 'custom', path: ['rules', index], message: 'Only one active rule per category and metric is supported.' });
    keys.add(key);
  });
});
const BudgetAlertEventDecisionSchema = z.object({
  ruleId: z.string().uuid(),
  categoryId: z.string().trim().min(1).max(128),
  month: PlanningMonthSchema,
  status: z.enum(['dismissed', 'snoozed']),
  snoozedUntil: z.string().refine(isIsoDate).optional(),
}).strict().superRefine((value, context) => {
  if (value.status === 'snoozed' && !value.snoozedUntil) context.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'Choose an expiry date when postponing an alert.' });
  if (value.status === 'dismissed' && value.snoozedUntil) context.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'Dismissed alerts cannot include a snooze expiry.' });
});

export interface BudgetAlertRouteDependencies {
  readonly repository: BudgetRepository;
  readonly config: AppConfig;
  readonly sanitizedErrorResponse: (error: unknown) => { statusCode: number; body: { error: { code: string; message: string } } };
  readonly addCivilDays: (date: string, days: number) => string;
  readonly civilDateInTimeZone: (timeZone: string, instant?: Date) => string;
}

export async function registerBudgetAlertRoutes(app: FastifyInstance, dependencies: BudgetAlertRouteDependencies): Promise<void> {
  const { repository, config, sanitizedErrorResponse, addCivilDays, civilDateInTimeZone } = dependencies;

  app.get('/api/v1/budget-alerts', async (request, reply) => {
    try {
      const query = z.object({ month: PlanningMonthSchema.optional() }).strict().parse(request.query);
      const asOfDate = civilDateInTimeZone('UTC');
      const month = query.month ?? asOfDate.slice(0, 7);
      if (typeof repository.getBudgetMonth !== 'function') {
        return reply.code(503).send({ error: { code: 'BUDGET_QUERY_NOT_SUPPORTED', message: 'The configured local adapter does not support budget queries.' } });
      }
      const allocationSourceAvailable = typeof repository.getBudgetAllocations === 'function';
      const [budget, categories, allocations, actionState] = await Promise.all([
        repository.getBudgetMonth(month), repository.listCategories(),
        allocationSourceAvailable ? repository.getBudgetAllocations!(month) : Promise.resolve(null),
        readFinancialActionState(config.actualDataDir),
      ]);
      const categoriesById = new Map(categories.map((category) => [category.id, category]));
      const allocationsByCategory = new Map((allocations ?? []).map((allocation) => [allocation.categoryId, allocation.amountMinor]));
      const budgetCategories: BudgetAlertCategory[] = budget.categoryGroups.flatMap((group) =>
        (group.categories ?? []).map((category) => {
          const metadata = categoriesById.get(category.id);
          const explicitAllocation = allocationsByCategory.get(category.id);
          const budgetedMinor = allocationSourceAvailable
            ? (explicitAllocation ?? 0)
            : category.budgeted === undefined || category.budgeted === null ? null : category.budgeted;
          const state: BudgetAlertCategory['state'] = allocationSourceAvailable
            ? explicitAllocation === undefined ? 'unbudgeted' : explicitAllocation === 0 ? 'zero' : 'budgeted'
            : category.budgeted === undefined ? 'unbudgeted' : category.budgeted === null ? 'unknown' : category.budgeted === 0 ? 'zero' : 'budgeted';
          return {
            categoryId: category.id,
            categoryName: metadata?.name ?? category.name,
            budgetedMinor,
            spentMinor: category.spent === undefined || category.spent === null ? null : Math.abs(category.spent),
            availableMinor: category.balance ?? null,
            state,
            hidden: category.hidden ?? group.hidden ?? false,
          };
        }),
      ).filter((item) => !item.hidden);
      const rules = actionState.budgetAlerts.rules;
      const crossingAlerts = evaluateBudgetAlertRules(rules, budgetCategories, month);
      const alerts = crossingAlerts.flatMap((alert) => {
        const eventId = createHash('sha256').update([alert.ruleId, alert.categoryId, month].join('|')).digest('hex').slice(0, 32);
        const decision = actionState.budgetAlerts.events.find((event) => event.id === eventId);
        if (decision?.status === 'dismissed') return [];
        if (decision?.status === 'snoozed' && decision.snoozedUntil && decision.snoozedUntil >= asOfDate) return [];
        return [{ ...alert, eventId, status: 'active' as const, currency: config.budgetCurrency }];
      });
      return {
        data: {
          month, evaluatedAt: new Date().toISOString(), currency: config.budgetCurrency, rules, alerts,
          categories: budgetCategories.filter((item) => !item.hidden),
          warnings: [
            'El presupuesto mensual de Actual se expone por categoría y no por cuenta; las alertas usan el mismo ámbito presupuestario global que la pantalla Presupuestos, sin inferir un reparto por cuentas.',
            ...(allocationSourceAvailable ? [] : ['El adaptador no distingue de forma fiable una asignación explícita de cero de una asignación ausente; las reglas omiten esos estados desconocidos.']),
            ...(budgetCategories.some((item) => item.state === 'unbudgeted' || item.state === 'unknown') ? ['Las categorías sin presupuesto explícito o con importe desconocido no generan alertas de consumo.'] : []),
          ],
        },
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.put('/api/v1/budget-alerts/rules', async (request, reply) => {
    try {
      const parsed = BudgetAlertRulesRequestSchema.parse(request.body);
      const categories = await repository.listCategories();
      const expenseIds = new Set(categories.filter((category) => !category.isIncome).map((category) => category.id));
      if (parsed.rules.some((rule) => !expenseIds.has(rule.categoryId))) {
        return reply.code(400).send({ error: { code: 'INVALID_CATEGORY', message: 'Alert rules must target existing expense categories.' } });
      }
      const rules: BudgetAlertRule[] = parsed.rules.map((rule) => ({
        id: rule.id ?? randomUUID(), categoryId: rule.categoryId, metric: rule.metric,
        threshold: rule.threshold, enabled: rule.enabled,
      }));
      const saved = await updateFinancialActionState(config.actualDataDir, (current) => ({
        state: {
          ...current,
          budgetAlerts: {
            rules,
            events: current.budgetAlerts.events.filter((event) => {
              const previous = current.budgetAlerts.rules.find((rule) => rule.id === event.ruleId);
              const replacement = rules.find((rule) => rule.id === event.ruleId);
              return Boolean(previous && replacement && previous.categoryId === replacement.categoryId && previous.metric === replacement.metric && previous.threshold === replacement.threshold && previous.enabled === replacement.enabled);
            }),
          },
        },
        result: rules,
      }));
      return { data: saved };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.patch('/api/v1/budget-alerts/events/:eventId', async (request, reply) => {
    try {
      const params = z.object({ eventId: z.string().regex(/^[a-f0-9]{32}$/) }).strict().parse(request.params);
      const parsed = BudgetAlertEventDecisionSchema.parse(request.body);
      const expectedId = createHash('sha256').update([parsed.ruleId, parsed.categoryId, parsed.month].join('|')).digest('hex').slice(0, 32);
      if (expectedId !== params.eventId) return reply.code(400).send({ error: { code: 'INVALID_ALERT_EVENT', message: 'Alert event identity does not match its rule, category and period.' } });
      const today = civilDateInTimeZone('UTC');
      if (parsed.status === 'snoozed' && (!parsed.snoozedUntil || parsed.snoozedUntil <= today || parsed.snoozedUntil > addCivilDays(today, 90))) {
        return reply.code(400).send({ error: { code: 'INVALID_SNOOZE', message: 'Snooze expiry must be between tomorrow and 90 days from today.' } });
      }
      const saved = await updateFinancialActionState(config.actualDataDir, (current) => {
        if (!current.budgetAlerts.rules.some((rule) => rule.id === parsed.ruleId)) {
          throw new Error('The alert rule no longer exists.');
        }
        const event = {
          id: params.eventId, ruleId: parsed.ruleId, categoryId: parsed.categoryId,
          month: parsed.month, status: parsed.status,
          ...(parsed.snoozedUntil === undefined ? {} : { snoozedUntil: parsed.snoozedUntil }),
          updatedAt: new Date().toISOString(),
        };
        return {
          state: {
            ...current,
            budgetAlerts: {
              ...current.budgetAlerts,
              events: [event, ...current.budgetAlerts.events.filter((item) => item.id !== params.eventId)].slice(0, 2_000),
            },
          },
          result: event,
        };
      });
      return { data: saved };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}
