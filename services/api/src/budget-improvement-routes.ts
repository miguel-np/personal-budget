import { randomUUID } from 'node:crypto';
import { projectSavingsGoal, simulateBudgetImprovement } from '@personal-budget/finance-core';
import type { BudgetRepository } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { updateFinancialActionState } from './financial-actions-store.js';
import type { loadBudgetImprovementContext as loadBudgetImprovementContextType } from './budget-improvement-context.js';

type BudgetImprovementContext = Awaited<ReturnType<typeof loadBudgetImprovementContextType>>;
type SanitizedErrorResponse = {
  readonly statusCode: number;
  readonly body: { readonly error: { readonly code: string; readonly message: string } };
};

const BudgetImprovementPreferencesRequestSchema = z.object({
  goal: z.enum(['increase_monthly_margin', 'reduce_variable_spending', 'reach_savings_goal', 'free_cash_flow']),
  categories: z.array(z.object({
    categoryId: z.string().trim().min(1).max(128),
    classification: z.enum(['unclassified', 'essential', 'protected', 'flexible', 'reviewable']),
  }).strict()).max(500),
}).strict().superRefine((value, context) => {
  const ids = new Set<string>();
  value.categories.forEach((item, index) => {
    if (ids.has(item.categoryId)) context.addIssue({ code: 'custom', path: ['categories', index, 'categoryId'], message: 'Category preferences must be unique.' });
    ids.add(item.categoryId);
  });
});
const BudgetImprovementSimulationRequestSchema = z.object({
  periodMonths: z.union([z.literal(3), z.literal(6), z.literal(12)]).default(6),
  reductions: z.array(z.object({
    categoryId: z.string().trim().min(1).max(128),
    reductionPercent: z.number().int().min(1).max(100),
  }).strict()).max(100),
}).strict().superRefine((value, context) => {
  const ids = new Set<string>();
  value.reductions.forEach((item, index) => {
    if (ids.has(item.categoryId)) context.addIssue({ code: 'custom', path: ['reductions', index, 'categoryId'], message: 'A category can only appear once in a combined scenario.' });
    ids.add(item.categoryId);
  });
});
const BudgetImprovementScenarioRequestSchema = BudgetImprovementSimulationRequestSchema.extend({
  name: z.string().trim().min(1).max(80),
}).strict();
const BudgetImprovementDecisionRequestSchema = z.object({
  proposalId: z.string().trim().min(1).max(256),
  status: z.enum(['accepted', 'rejected', 'postponed']),
  periodMonths: z.union([z.literal(3), z.literal(6), z.literal(12)]).default(6),
}).strict();

export interface BudgetImprovementRoutesDependencies {
  readonly repository: Pick<BudgetRepository, 'listCategories'>;
  readonly config: Pick<AppConfig, 'actualDataDir'>;
  readonly loadBudgetImprovementContext: (
    periodMonths: 3 | 6 | 12,
  ) => Promise<BudgetImprovementContext>;
  readonly sanitizedErrorResponse: (error: unknown) => SanitizedErrorResponse;
}

export async function registerBudgetImprovementRoutes(
  app: FastifyInstance,
  dependencies: BudgetImprovementRoutesDependencies,
): Promise<void> {
  const {
    repository,
    config,
    loadBudgetImprovementContext,
    sanitizedErrorResponse,
  } = dependencies;

  app.get('/api/v1/budget-improvements', async (request, reply) => {
    try {
      const query = z.object({ periodMonths: z.coerce.number().int().pipe(z.union([z.literal(3), z.literal(6), z.literal(12)])).default(6) }).strict().parse(request.query);
      const context = await loadBudgetImprovementContext(query.periodMonths);
      return { data: context };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.put('/api/v1/budget-improvements/preferences', async (request, reply) => {
    try {
      const parsed = BudgetImprovementPreferencesRequestSchema.parse(request.body);
      const categories = await repository.listCategories();
      const validIds = new Set(categories.filter((category) => !category.isIncome).map((category) => category.id));
      if (parsed.categories.some((item) => !validIds.has(item.categoryId))) {
        return reply.code(400).send({ error: { code: 'INVALID_CATEGORY', message: 'Choose only expense categories from the configured Actual budget.' } });
      }
      const saved = await updateFinancialActionState(config.actualDataDir, (current) => ({
        state: {
          ...current,
          budgetImprovements: { ...current.budgetImprovements, goal: parsed.goal, categories: parsed.categories },
        },
        result: parsed,
      }));
      return { data: saved };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/budget-improvements/simulate', async (request, reply) => {
    try {
      const parsed = BudgetImprovementSimulationRequestSchema.parse(request.body);
      const context = await loadBudgetImprovementContext(parsed.periodMonths);
      const simulation = simulateBudgetImprovement(context.baseline, context.corePreferences, parsed.reductions);
      const goalImpacts = context.savingsGoals
        .filter((goal) => goal.status === 'active' && goal.projection !== null && goal.scopeMatches && goal.currencyMatches)
        .map((goal) => {
          // Treat simulated savings as both a reduction in the goal's monthly
          // expense assumption and an equal additional recurring contribution.
          // This lets projectSavingsGoal recalculate available cash after
          // commitments instead of pretending the new contribution was free.
          const estimatedMonthlySavingsAllocatedMinor = Math.min(
            simulation.estimatedMonthlySavingsMinor, Math.max(0, goal.monthlyExpenseMinor),
          );
          const scenarioMonthlyContributionMinor = goal.monthlyContributionMinor + estimatedMonthlySavingsAllocatedMinor;
          const scenarioMonthlyExpenseMinor = Math.max(0, goal.monthlyExpenseMinor - estimatedMonthlySavingsAllocatedMinor);
          if (!Number.isSafeInteger(scenarioMonthlyContributionMinor) || !Number.isSafeInteger(scenarioMonthlyExpenseMinor)) {
            throw new RangeError('Scenario monthly contribution or expense exceeds the supported integer range.');
          }
          const scenarioProjection = projectSavingsGoal({
            asOfDate: context.asOfDate,
            targetDate: goal.targetDate,
            targetAmountMinor: goal.targetAmountMinor,
            initialAmountMinor: goal.initialAmountMinor,
            monthlyContributionMinor: scenarioMonthlyContributionMinor,
            currency: goal.currency,
            monthlyIncomeMinor: goal.monthlyIncomeMinor,
            monthlyExpenseMinor: scenarioMonthlyExpenseMinor,
            commitments: context.commitments,
          });
          const currentRequired = goal.projection!.requiredMonthlyContributionMinor;
          const gapBefore = currentRequired === null ? null : Math.max(0, currentRequired - goal.monthlyContributionMinor);
          const gapAfter = currentRequired === null ? null : Math.max(0, currentRequired - scenarioMonthlyContributionMinor);
          return {
            goalId: goal.id, goalName: goal.name, targetDate: goal.targetDate, currency: goal.currency,
            baselineMonthlyContributionMinor: goal.monthlyContributionMinor,
            scenarioMonthlyContributionMinor,
            estimatedMonthlySavingsAllocatedMinor,
            requiredMonthlyContributionMinor: currentRequired,
            monthlyContributionGapBeforeMinor: gapBefore,
            monthlyContributionGapAfterMinor: gapAfter,
            baselineProjectedBalanceMinor: goal.projection!.projectedBalanceMinor,
            scenarioProjectedBalanceMinor: scenarioProjection.projectedBalanceMinor,
            projectedBalanceIncreaseMinor: scenarioProjection.projectedBalanceMinor - goal.projection!.projectedBalanceMinor,
            baselineProjectedProgressPercent: goal.projection!.projectedProgressPercent,
            scenarioProjectedProgressPercent: scenarioProjection.projectedProgressPercent,
            baselineEstimatedCompletionDate: goal.projection!.estimatedCompletionDate,
            scenarioEstimatedCompletionDate: scenarioProjection.estimatedCompletionDate,
            baselineAchievableUnderCashFlow: goal.projection!.achievableUnderCashFlow,
            scenarioAchievableUnderCashFlow: scenarioProjection.achievableUnderCashFlow,
            assumptions: [
              ...scenarioProjection.assumptions,
              'El ahorro simulado reduce el gasto mensual supuesto y se destina íntegramente a incrementar la aportación mensual de este objetivo; el usuario no ha reservado ni transferido dinero.',
            ],
            warnings: [
              ...scenarioProjection.warnings,
              ...(estimatedMonthlySavingsAllocatedMinor < simulation.estimatedMonthlySavingsMinor
                ? ['El ahorro simulado supera el gasto mensual configurado para este objetivo; el impacto se limita al gasto disponible y no asigna el excedente.']
                : []),
            ],
          };
        });
      return {
        data: {
          baseline: context.baseline, simulation, goalImpacts, goal: context.goal,
          accountScope: context.accountScope, warnings: context.warnings,
          comparison: {
            baselineMonthlySavingsMinor: context.baseline.monthlySavingsMinor,
            scenarioMonthlySavingsMinor: simulation.projectedMonthlySavingsMinor,
            improvementMonthlyMinor: simulation.estimatedMonthlySavingsMinor,
            referenceStartDate: context.baseline.startDate,
            referenceEndDate: context.baseline.endDate,
          },
        },
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/budget-improvements/scenarios', async (request, reply) => {
    try {
      const parsed = BudgetImprovementScenarioRequestSchema.parse(request.body);
      const context = await loadBudgetImprovementContext(parsed.periodMonths);
      const simulation = simulateBudgetImprovement(context.baseline, context.corePreferences, parsed.reductions);
      const scenario = {
        id: randomUUID(), name: parsed.name, startDate: context.baseline.startDate, endDate: context.baseline.endDate,
        currency: context.currency, accountScopeSignature: context.accountScopeSignature, reductions: parsed.reductions,
        estimatedMonthlySavingsMinor: simulation.estimatedMonthlySavingsMinor,
        estimatedAnnualSavingsMinor: simulation.estimatedAnnualSavingsMinor, createdAt: new Date().toISOString(),
      };
      const saved = await updateFinancialActionState(config.actualDataDir, (current) => ({
        state: {
          ...current,
          budgetImprovements: { ...current.budgetImprovements, scenarios: [scenario, ...current.budgetImprovements.scenarios].slice(0, 100) },
        },
        result: scenario,
      }));
      return reply.code(201).send({ data: saved });
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.patch('/api/v1/budget-improvements/decisions', async (request, reply) => {
    try {
      const parsed = BudgetImprovementDecisionRequestSchema.parse(request.body);
      const context = await loadBudgetImprovementContext(parsed.periodMonths);
      if (!context.proposals.some((proposal) => proposal.id === parsed.proposalId)) {
        return reply.code(409).send({ error: { code: 'STALE_PROPOSAL', message: 'The proposal no longer matches the current evidence. Refresh the analysis before recording a decision.' } });
      }
      const decision = { proposalId: parsed.proposalId, status: parsed.status, updatedAt: new Date().toISOString() };
      const saved = await updateFinancialActionState(config.actualDataDir, (current) => ({
        state: {
          ...current,
          budgetImprovements: {
            ...current.budgetImprovements,
            decisions: [decision, ...current.budgetImprovements.decisions.filter((item) => item.proposalId !== parsed.proposalId)].slice(0, 2_000),
          },
        },
        result: decision,
      }));
      return { data: saved };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.delete('/api/v1/budget-improvements/scenarios/:id', async (request, reply) => {
    try {
      const params = z.object({ id: z.string().uuid() }).strict().parse(request.params);
      const deleted = await updateFinancialActionState(config.actualDataDir, (current) => ({
        state: {
          ...current,
          budgetImprovements: {
            ...current.budgetImprovements,
            scenarios: current.budgetImprovements.scenarios.filter((scenario) => scenario.id !== params.id),
          },
        },
        result: current.budgetImprovements.scenarios.some((scenario) => scenario.id === params.id),
      }));
      return { data: { deleted } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}
