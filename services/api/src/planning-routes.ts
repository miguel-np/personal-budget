import { randomUUID } from 'node:crypto';
import {
  detectRecurringCandidates,
  recurringGroupKey,
  estimatePlanningCashFlow,
  expandCommitmentOccurrences,
  normalizeTransactions,
  projectSavingsGoal,
} from '@personal-budget/finance-core';
import type { BudgetRepository, BudgetTransaction, PlanningCommitment } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AccountScopePreference } from './account-scope.js';
import { AccountScopePreferenceSchema, resolveAccountScope } from './account-scope.js';
import type { AppConfig } from './config.js';
import type { CurrencyPreferences } from './currency-preferences.js';
import {
  PlanningCommitmentInputSchema,
  PlanningGoalInputSchema,
  readPlanningData,
  resetPlanningData,
  StoredPlanningCommitmentSchema,
  StoredPlanningGoalSchema,
  updatePlanningData,
} from './planning-store.js';
import type { StoredPlanningCommitment } from './planning-store.js';
import { registerDebtPlannerRoutes } from './debt-planner-routes.js';

const PlanningMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must use YYYY-MM.');
const SafeMinorAmountSchema = z.number().int().refine(
  Number.isSafeInteger,
  'Amounts must be safe integers in minor currency units.',
);
const PlanningStatusRequestSchema = z.object({ status: z.enum(['active', 'paused']) }).strict();
const PlanningScenarioRequestSchema = z.object({
  monthlyContributionMinor: SafeMinorAmountSchema.nonnegative(),
  monthlyIncomeMinor: SafeMinorAmountSchema,
  monthlyExpenseMinor: SafeMinorAmountSchema.nonnegative(),
}).strict();
const DeletePlanningDataRequestSchema = z.object({ confirmation: z.literal('DELETE_PLANNING_DATA') }).strict();

const CommitmentContextSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  scope: AccountScopePreferenceSchema,
}).strict();
const CommitmentWriteRequestSchema = PlanningCommitmentInputSchema.extend({
  expectedContext: CommitmentContextSchema.optional(),
});
const COMMITMENT_CONTEXT_CONFLICT = {
  error: {
    code: 'PLANNING_CONTEXT_CHANGED',
    message: 'Han cambiado las cuentas o la divisa del análisis. No se ha guardado el compromiso.',
  },
};

type SanitizedErrorResponse = {
  readonly statusCode: number;
  readonly body: { readonly error: { readonly code: string; readonly message: string } };
};
type AccountDescriptor = { readonly id: string; readonly currencyCode?: string | null };
type MonthPeriod = { readonly startDate: string; readonly endDate: string };

export interface PlanningRoutesDependencies {
  readonly repository: BudgetRepository;
  readonly config: AppConfig;
  readonly currencyPreferences: () => Promise<CurrencyPreferences>;
  readonly accountScopePreference: () => Promise<AccountScopePreference>;
  readonly transactionsForAccounts: (
    accounts: readonly AccountDescriptor[],
    startDate: string,
    endDate: string,
    preferences: CurrencyPreferences,
  ) => Promise<readonly BudgetTransaction[]>;
  readonly convertTransactionsForAnalysis: (
    transactions: readonly BudgetTransaction[],
    preferences: CurrencyPreferences,
  ) => { readonly transactions: readonly BudgetTransaction[]; readonly warnings: readonly string[] };
  readonly planningMonthPeriod: (month: string) => MonthPeriod;
  readonly shiftPlanningMonth: (month: string, offset: number) => string;
  readonly planningScopeMatches: (saved: AccountScopePreference, current: AccountScopePreference) => boolean;
  readonly toPlanningCommitment: (item: StoredPlanningCommitment) => PlanningCommitment;
  readonly validateGoalWindow: (targetDate: string, asOfDate: string) => void;
  readonly sanitizedErrorResponse: (error: unknown) => SanitizedErrorResponse;
}

export async function registerPlanningRoutes(
  app: FastifyInstance,
  dependencies: PlanningRoutesDependencies,
): Promise<void> {
  const {
    repository,
    config,
    currencyPreferences,
    accountScopePreference,
    transactionsForAccounts,
    convertTransactionsForAnalysis,
    planningMonthPeriod,
    shiftPlanningMonth,
    planningScopeMatches,
    toPlanningCommitment,
    validateGoalWindow,
    sanitizedErrorResponse,
  } = dependencies;

  app.get('/api/v1/planning', async (request, reply) => {
    try {
      const query = z.object({ month: PlanningMonthSchema.optional() }).strict().parse(request.query);
      const asOfDate = new Date().toISOString().slice(0, 10);
      const month = query.month ?? asOfDate.slice(0, 7);
      const monthPeriod = planningMonthPeriod(month);
      const [stored, accounts, categories, preferences, preference] = await Promise.all([
        readPlanningData(config.actualDataDir), repository.listAccounts(), repository.listCategories(),
        currencyPreferences(), accountScopePreference(),
      ]);
      const scope = resolveAccountScope(accounts, preference);
      const historyStartDate = shiftPlanningMonth(asOfDate.slice(0, 7), -11) + '-01';
      const historyTransactions = await transactionsForAccounts(scope.accounts, historyStartDate, asOfDate, preferences);
      const convertedHistory = convertTransactionsForAnalysis(historyTransactions, preferences);
      const estimate = estimatePlanningCashFlow(convertedHistory.transactions, categories, {
        currency: preferences.displayCurrency, startDate: historyStartDate, endDate: asOfDate,
      });
      const eligibleCommitments = stored.commitments.filter((item) =>
        item.status === 'active' && item.currency === preferences.displayCurrency &&
        planningScopeMatches(item.scope, preference),
      ).map(toPlanningCommitment);
      const goals = stored.goals.map((goal) => {
        const scopeMatches = planningScopeMatches(goal.scope, preference);
        const currencyMatches = goal.currency === preferences.displayCurrency;
        const planningWarnings: string[] = [];
        if (!scopeMatches) planningWarnings.push('El ámbito de cuentas guardado ha cambiado. Edita el objetivo para revisar y confirmar el nuevo ámbito antes de recalcularlo.');
        if (!currencyMatches) planningWarnings.push('La divisa de análisis ha cambiado. Edita el objetivo y revisa los importes antes de recalcularlo en la nueva divisa.');
        if (goal.targetDate <= asOfDate) planningWarnings.push('La fecha objetivo ya ha pasado; edita el objetivo para establecer una nueva fecha.');
        const projection = goal.status === 'active' && scopeMatches && currencyMatches && goal.targetDate > asOfDate
          ? projectSavingsGoal({
              asOfDate, targetDate: goal.targetDate, targetAmountMinor: goal.targetAmountMinor,
              initialAmountMinor: goal.initialAmountMinor, monthlyContributionMinor: goal.monthlyContributionMinor,
              currency: preferences.displayCurrency,
              monthlyIncomeMinor: goal.monthlyIncomeMinor ?? estimate.monthlyIncomeMinor,
              monthlyExpenseMinor: goal.monthlyExpenseMinor ?? estimate.monthlyExpenseMinor,
              commitments: eligibleCommitments,
            })
          : null;
        return { ...goal, scopeMatches, currencyMatches, projection, planningWarnings };
      });

      const manualOccurrences = expandCommitmentOccurrences(eligibleCommitments, monthPeriod.startDate, monthPeriod.endDate)
        .map((item) => ({
          id: item.id + '@' + item.occurrenceDate, source: 'manual_commitment' as const,
          title: item.title, date: item.occurrenceDate, amountMinor: item.amountMinor,
          direction: item.direction, frequency: item.frequency, currency: item.currency,
          status: item.status, notes: item.notes ?? '',
        }));

      let actualItems: Array<Record<string, unknown>> = [];
      let actualItemWarnings: string[] = [];
      const scheduledTransactions = await transactionsForAccounts(scope.accounts, monthPeriod.startDate, monthPeriod.endDate, preferences);
      const convertedScheduled = convertTransactionsForAnalysis(scheduledTransactions, preferences);
      actualItemWarnings = [...convertedScheduled.warnings];
      const categoriesById = new Map(categories.map((category) => [category.id, category]));
      const originalPayees = new Map(convertedScheduled.transactions.map((transaction) => [
        transaction.id,
        typeof transaction.payee_name === 'string' ? transaction.payee_name.trim() : '',
      ]));
      actualItems = normalizeTransactions(convertedScheduled.transactions)
        .filter((entry) => entry.date > asOfDate && entry.date >= monthPeriod.startDate && entry.date <= monthPeriod.endDate && !entry.isTransfer)
        .filter((entry) => entry.amountMinor < 0 || (entry.amountMinor > 0 && Boolean(entry.categoryId && categoriesById.get(entry.categoryId)?.isIncome)))
        .map((entry) => ({
          id: 'actual:' + entry.id, source: 'actual_transaction',
          title: originalPayees.get(entry.id) || entry.payeeLabel || 'Movimiento registrado',
          date: entry.date, amountMinor: Math.abs(entry.amountMinor),
          direction: entry.amountMinor < 0 ? 'expense' : 'income', frequency: 'once',
          frequencyLabel: 'Único · registrado en Actual', currency: preferences.displayCurrency,
          status: 'registered', notes: 'Movimiento ya registrado en Actual Budget; esta vista no lo modifica.',
        }));

      const recurringCandidates = detectRecurringCandidates(historyTransactions, {
        startDate: historyStartDate, endDate: asOfDate,
      });
      const candidateItems: Array<Record<string, unknown>> = [];
      for (const candidate of recurringCandidates) {
        const interval = candidate.estimatedIntervalDays;
        if (!interval || interval < 1 || !candidate.lastDate || candidate.meanAbsoluteAmountMinor <= 0) continue;
        const nextDate = new Date(candidate.lastDate + 'T00:00:00.000Z');
        nextDate.setUTCDate(nextDate.getUTCDate() + Math.round(interval));
        let attempts = 0;
        while ((nextDate.toISOString().slice(0, 10) <= asOfDate || nextDate.toISOString().slice(0, 10) < monthPeriod.startDate) && attempts < 100) {
          nextDate.setUTCDate(nextDate.getUTCDate() + Math.round(interval));
          attempts += 1;
        }
        const date = nextDate.toISOString().slice(0, 10);
        if (date < monthPeriod.startDate || date > monthPeriod.endDate || date <= asOfDate) continue;
        candidateItems.push({
          id: 'candidate:' + recurringGroupKey(candidate) + '@' + date, source: 'recurring_candidate',
          title: candidate.payeeVariants[0] ?? candidate.payee, date,
          accountId: candidate.accountId, categoryId: candidate.categoryId,
          amountMinor: Math.round(candidate.meanAbsoluteAmountMinor), direction: 'expense',
          frequency: candidate.estimatedFrequency ?? 'estimated', frequencyLabel: 'Candidato · ' + (candidate.estimatedFrequency ?? 'cadencia estimada'),
          currency: candidate.currencyCode, status: 'candidate',
          notes: 'Estimación estadística sin confirmar. No se añade a las proyecciones ni crea un compromiso automáticamente.',
        });
      }

      const calendarItems: Array<Record<string, unknown>> = [
        ...manualOccurrences.map((item) => ({ ...item, frequencyLabel: item.frequency, scopeMatches: true })),
        ...actualItems,
        ...candidateItems,
      ];
      calendarItems.sort((left, right) =>
        String(left.date).localeCompare(String(right.date)) ||
        String(left.source).localeCompare(String(right.source)) ||
        String(left.title).localeCompare(String(right.title)),
      );
      return {
        data: {
          asOfDate, month, currency: preferences.displayCurrency,
          accountScope: scope.metadata,
          history: estimate,
          goals,
          commitments: stored.commitments.map((item) => ({
            ...item,
            scopeMatches: planningScopeMatches(item.scope, preference),
            currencyMatches: item.currency === preferences.displayCurrency,
          })),
          calendarItems,
          warnings: [...convertedHistory.warnings, ...estimate.warnings, ...actualItemWarnings],
          notes: [
            'Los datos de objetivos y compromisos se guardan localmente en planning-data.json, separados de las transacciones de Actual Budget.',
            'Los compromisos manuales activos y compatibles con la divisa y el ámbito se incluyen en las proyecciones; los candidatos y los movimientos reales futuros se muestran en la agenda con su origen y no se convierten automáticamente en compromisos manuales.',
            'El ámbito de cuentas y la divisa usados para crear cada registro se guardan como referencia. Si cambian, el registro se excluye de la proyección hasta que se edite y confirme de nuevo.',
          ],
        },
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/planning/goals', async (request, reply) => {
    try {
      const body = PlanningGoalInputSchema.parse(request.body);
      const asOfDate = new Date().toISOString().slice(0, 10);
      validateGoalWindow(body.targetDate, asOfDate);
      const [preferences, scope] = await Promise.all([currencyPreferences(), accountScopePreference()]);
      const now = new Date().toISOString();
      const goal = StoredPlanningGoalSchema.parse({
        ...body,
        monthlyIncomeMinor: body.monthlyIncomeMinor ?? null,
        monthlyExpenseMinor: body.monthlyExpenseMinor ?? null,
        id: randomUUID(), currency: preferences.displayCurrency,
        scope: { mode: scope.mode, accountIds: [...scope.accountIds].sort() },
        status: 'active', createdAt: now, updatedAt: now,
      });
      const saved = await updatePlanningData(config.actualDataDir, (current) => {
        if (current.goals.length >= 100) throw new RangeError('No se pueden guardar más de 100 objetivos.');
        return { data: { ...current, goals: [...current.goals, goal] }, result: goal };
      });
      return reply.code(201).send({ data: saved });
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.put('/api/v1/planning/goals/:id', async (request, reply) => {
    try {
      const params = z.object({ id: z.string().uuid() }).strict().parse(request.params);
      const body = PlanningGoalInputSchema.parse(request.body);
      const asOfDate = new Date().toISOString().slice(0, 10);
      validateGoalWindow(body.targetDate, asOfDate);
      const [preferences, scope] = await Promise.all([currencyPreferences(), accountScopePreference()]);
      const now = new Date().toISOString();
      const result = await updatePlanningData(config.actualDataDir, (current) => {
        const index = current.goals.findIndex((item) => item.id === params.id);
        if (index < 0) return { data: current, result: null };
        const existing = current.goals[index]!;
        const updated = StoredPlanningGoalSchema.parse({
          ...body,
          monthlyIncomeMinor: body.monthlyIncomeMinor ?? null,
          monthlyExpenseMinor: body.monthlyExpenseMinor ?? null,
          id: existing.id, currency: preferences.displayCurrency,
          scope: { mode: scope.mode, accountIds: [...scope.accountIds].sort() },
          status: existing.status, createdAt: existing.createdAt, updatedAt: now,
        });
        const goals = [...current.goals];
        goals[index] = updated;
        return { data: { ...current, goals }, result: updated };
      });
      if (!result) return reply.code(404).send({ error: { code: 'PLANNING_GOAL_NOT_FOUND', message: 'No existe ese objetivo de planificación local.' } });
      return { data: result };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/planning/goals/:id/simulate', async (request, reply) => {
    try {
      const params = z.object({ id: z.string().uuid() }).strict().parse(request.params);
      const scenario = PlanningScenarioRequestSchema.parse(request.body);
      const [stored, preferences, currentScope] = await Promise.all([
        readPlanningData(config.actualDataDir), currencyPreferences(), accountScopePreference(),
      ]);
      const goal = stored.goals.find((item) => item.id === params.id);
      if (!goal) return reply.code(404).send({ error: { code: 'PLANNING_GOAL_NOT_FOUND', message: 'No existe ese objetivo de planificación local.' } });
      const asOfDate = new Date().toISOString().slice(0, 10);
      if (goal.status !== 'active') return reply.code(409).send({ error: { code: 'PLANNING_GOAL_PAUSED', message: 'Reanuda el objetivo antes de comparar escenarios.' } });
      if (!planningScopeMatches(goal.scope, currentScope) || goal.currency !== preferences.displayCurrency) {
        return reply.code(409).send({ error: { code: 'PLANNING_CONTEXT_CHANGED', message: 'El ámbito de cuentas o la divisa ha cambiado. Edita el objetivo y confirma el contexto actual antes de simular.' } });
      }
      validateGoalWindow(goal.targetDate, asOfDate);
      const commitments = stored.commitments.filter((item) =>
        item.status === 'active' && item.currency === goal.currency && planningScopeMatches(item.scope, currentScope),
      ).map(toPlanningCommitment);
      const projection = projectSavingsGoal({
        asOfDate, targetDate: goal.targetDate, targetAmountMinor: goal.targetAmountMinor,
        initialAmountMinor: goal.initialAmountMinor, currency: goal.currency,
        monthlyContributionMinor: scenario.monthlyContributionMinor,
        monthlyIncomeMinor: scenario.monthlyIncomeMinor,
        monthlyExpenseMinor: scenario.monthlyExpenseMinor,
        commitments,
      });
      return { data: { saved: false, label: 'Escenario personalizado (no guardado)', inputs: scenario, projection } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.patch('/api/v1/planning/goals/:id/status', async (request, reply) => {
    try {
      const params = z.object({ id: z.string().uuid() }).strict().parse(request.params);
      const body = PlanningStatusRequestSchema.parse(request.body);
      const result = await updatePlanningData(config.actualDataDir, (current) => {
        const existing = current.goals.find((item) => item.id === params.id);
        if (!existing) return { data: current, result: null };
        const updated = StoredPlanningGoalSchema.parse({ ...existing, status: body.status, updatedAt: new Date().toISOString() });
        return { data: { ...current, goals: current.goals.map((item) => item.id === params.id ? updated : item) }, result: updated };
      });
      if (!result) return reply.code(404).send({ error: { code: 'PLANNING_GOAL_NOT_FOUND', message: 'No existe ese objetivo de planificación local.' } });
      return { data: result };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.delete('/api/v1/planning/goals/:id', async (request, reply) => {
    try {
      const params = z.object({ id: z.string().uuid() }).strict().parse(request.params);
      const result = await updatePlanningData(config.actualDataDir, (current) => {
        const exists = current.goals.some((item) => item.id === params.id);
        return { data: { ...current, goals: current.goals.filter((item) => item.id !== params.id) }, result: exists };
      });
      if (!result) return reply.code(404).send({ error: { code: 'PLANNING_GOAL_NOT_FOUND', message: 'No existe ese objetivo de planificación local.' } });
      return { data: { id: params.id, deleted: true } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/planning/commitments', async (request, reply) => {
    try {
      const { expectedContext, ...body } = CommitmentWriteRequestSchema.parse(request.body);
      const asOfDate = new Date().toISOString().slice(0, 10);
      if (body.frequency === 'once' && body.date <= asOfDate) throw new RangeError('Un compromiso puntual debe tener una fecha futura.');
      const [preferences, scope] = await Promise.all([currencyPreferences(), accountScopePreference()]);
      if (expectedContext && (expectedContext.currency !== preferences.displayCurrency || !planningScopeMatches(expectedContext.scope, scope))) {
        return reply.code(409).send(COMMITMENT_CONTEXT_CONFLICT);
      }
      const now = new Date().toISOString();
      const commitment = StoredPlanningCommitmentSchema.parse({
        ...body, id: randomUUID(), currency: preferences.displayCurrency,
        scope: { mode: scope.mode, accountIds: [...scope.accountIds].sort() },
        status: 'active', createdAt: now, updatedAt: now,
      });
      const saved = await updatePlanningData(config.actualDataDir, (current) => {
        if (current.commitments.length >= 500) throw new RangeError('No se pueden guardar más de 500 compromisos.');
        return { data: { ...current, commitments: [...current.commitments, commitment] }, result: commitment };
      });
      return reply.code(201).send({ data: saved });
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.put('/api/v1/planning/commitments/:id', async (request, reply) => {
    try {
      const params = z.object({ id: z.string().uuid() }).strict().parse(request.params);
      const { expectedContext, ...body } = CommitmentWriteRequestSchema.parse(request.body);
      const asOfDate = new Date().toISOString().slice(0, 10);
      if (body.frequency === 'once' && body.date <= asOfDate) throw new RangeError('Un compromiso puntual debe tener una fecha futura.');
      const [preferences, scope] = await Promise.all([currencyPreferences(), accountScopePreference()]);
      if (expectedContext && (expectedContext.currency !== preferences.displayCurrency || !planningScopeMatches(expectedContext.scope, scope))) {
        return reply.code(409).send(COMMITMENT_CONTEXT_CONFLICT);
      }
      const now = new Date().toISOString();
      const result = await updatePlanningData(config.actualDataDir, (current) => {
        const existing = current.commitments.find((item) => item.id === params.id);
        if (!existing) return { data: current, result: null };
        const updated = StoredPlanningCommitmentSchema.parse({
          ...body, id: existing.id, currency: preferences.displayCurrency,
          scope: { mode: scope.mode, accountIds: [...scope.accountIds].sort() },
          status: existing.status, createdAt: existing.createdAt, updatedAt: now,
        });
        return { data: { ...current, commitments: current.commitments.map((item) => item.id === params.id ? updated : item) }, result: updated };
      });
      if (!result) return reply.code(404).send({ error: { code: 'PLANNING_COMMITMENT_NOT_FOUND', message: 'No existe ese compromiso de planificación local.' } });
      return { data: result };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.patch('/api/v1/planning/commitments/:id/status', async (request, reply) => {
    try {
      const params = z.object({ id: z.string().uuid() }).strict().parse(request.params);
      const body = PlanningStatusRequestSchema.parse(request.body);
      const result = await updatePlanningData(config.actualDataDir, (current) => {
        const existing = current.commitments.find((item) => item.id === params.id);
        if (!existing) return { data: current, result: null };
        const updated = StoredPlanningCommitmentSchema.parse({ ...existing, status: body.status, updatedAt: new Date().toISOString() });
        return { data: { ...current, commitments: current.commitments.map((item) => item.id === params.id ? updated : item) }, result: updated };
      });
      if (!result) return reply.code(404).send({ error: { code: 'PLANNING_COMMITMENT_NOT_FOUND', message: 'No existe ese compromiso de planificación local.' } });
      return { data: result };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.delete('/api/v1/planning/commitments/:id', async (request, reply) => {
    try {
      const params = z.object({ id: z.string().uuid() }).strict().parse(request.params);
      const result = await updatePlanningData(config.actualDataDir, (current) => {
        const exists = current.commitments.some((item) => item.id === params.id);
        return { data: { ...current, commitments: current.commitments.filter((item) => item.id !== params.id) }, result: exists };
      });
      if (!result) return reply.code(404).send({ error: { code: 'PLANNING_COMMITMENT_NOT_FOUND', message: 'No existe ese compromiso de planificación local.' } });
      return { data: { id: params.id, deleted: true } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/planning/reset', async (request, reply) => {
    try {
      DeletePlanningDataRequestSchema.parse(request.body);
      await resetPlanningData(config.actualDataDir);
      return { data: { deleted: true, goals: 0, commitments: 0, debts: 0 } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  await registerDebtPlannerRoutes(app, {
    dataDirectory: () => config.actualDataDir,
    sanitizedErrorResponse,
  });
}
