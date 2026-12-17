import { answerInstructions, validatedAnalysisAnswer } from './analysis-answer.js';
import { createHash } from 'node:crypto';
import { calculateSummary, normalizeTransactions } from '@personal-budget/finance-core';
import { resolveAccountScope } from './account-scope.js';
import { AiProviderCancelledError, AiProviderUnavailableError } from './ai-provider.js';
import { executeAnalysisPlan, planSchema } from './analysis-tools.js';
import type { AssistantRoutesDependencies } from './assistant-routes.js';
import { privateAnalysis } from './private-analysis.js';

interface Interval { startDate: string; endDate: string }
export interface AnalysisQuery extends Interval {
  model: string;
  question: string;
  previousStartDate?: string | undefined;
  previousEndDate?: string | undefined;
  accountId?: string | undefined;
}

export const planInstructions = 'Devuelve únicamente JSON {"operations":["summary"]}. Elige una o varias operaciones sin repetir: summary (ingresos, gastos y ahorro), spending (gasto), trend (variación frente al periodo anterior), reduce-spending-10 (simular reducir el gasto un 10 %). No añadas argumentos.';

export function parsePlan(text: string) {
  try {
    if (Buffer.byteLength(text) <= 512) return planSchema.parse(JSON.parse(text));
  } catch {
    // Do not propagate provider content or validation details.
  }
  throw new AiProviderUnavailableError();
}

async function currentScope(query: AnalysisQuery, deps: AssistantRoutesDependencies) {
  const [accounts, preference, preferences] = await Promise.all([
    deps.repository.listAccounts(), deps.accountScopePreference(), deps.currencyPreferences(),
  ]);
  const scope = resolveAccountScope(accounts, preference, query.accountId);
  const grant = {
    startDate: query.previousStartDate ?? query.startDate, endDate: query.endDate,
    budgetKey: deps.config.actualBudgetId ?? 'local-instance',
    currency: preferences.displayCurrency, modelId: query.model,
    accountIds: scope.accounts.map(account => account.id),
    scopeRevision: createHash('sha256').update(JSON.stringify([preference, preferences, scope.accounts])).digest('hex'),
  };
  return { scope, preferences, grant };
}

type AnalysisPlan = ReturnType<typeof parsePlan>;
type ScopeGrant = Awaited<ReturnType<typeof currentScope>>['grant'];
export class AnalysisScopeChangedError extends Error {}

function previewRevision(query: AnalysisQuery, grant: ScopeGrant, plan: AnalysisPlan) {
  return createHash('sha256').update(JSON.stringify([
    grant, query.startDate, query.endDate, query.previousStartDate, query.previousEndDate, plan.operations,
  ])).digest('hex');
}

export async function previewAnalysis(query: AnalysisQuery, deps: AssistantRoutesDependencies, plan: AnalysisPlan) {
  const { scope, grant } = await currentScope(query, deps);
  return { accountScope: scope.metadata, currency: grant.currency, revision: previewRevision(query, grant, plan) };
}

export async function runAnalysis(
  query: AnalysisQuery, deps: AssistantRoutesDependencies, caller: AbortSignal,
  confirmed?: { plan: AnalysisPlan; revision: string },
) {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(60_000)]);
  const { scope, preferences, grant } = await currentScope(query, deps);
  if (confirmed && confirmed.revision !== previewRevision(query, grant, confirmed.plan)) {
    throw new AnalysisScopeChangedError();
  }
  let live = grant;
  const run = privateAnalysis(() => live, ['summary'], signal);
  const refresh = async () => {
    live = (await currentScope(query, deps)).grant;
    if (signal.aborted) throw new AiProviderCancelledError();
    if (JSON.stringify(live) !== JSON.stringify(grant)) {
      if (confirmed) throw new AnalysisScopeChangedError();
      throw new AiProviderUnavailableError();
    }
  };
  async function read({ startDate, endDate }: Interval) {
    await refresh();
    return run.read('summary', async () => {
      const categories = await deps.repository.listCategories();
      await refresh();
      const transactions = await deps.transactionsForAccounts(scope.accounts, startDate, endDate, preferences);
      await refresh();
      if (transactions.length > 50_000) throw new AiProviderUnavailableError();
      return calculateSummary(normalizeTransactions(transactions), categories, {
        startDate, endDate, currency: grant.currency, exchangeRates: preferences.exchangeRates,
      });
    });
  }
  try {
    const provider = confirmed ? undefined : deps.aiProviderRegistry.getForTask('financial-assistant', 'ollama');
    const plan = confirmed?.plan ?? (provider && parsePlan(await run.turn(provider, query.question, planInstructions)));
    if (!plan) throw new AiProviderUnavailableError();
    const summary = await read(query);
    const previous = plan.operations.includes('trend') && query.previousStartDate && query.previousEndDate
      ? await read({ startDate: query.previousStartDate, endDate: query.previousEndDate }) : undefined;
    const evidence = executeAnalysisPlan(plan, summary, previous, new Date().toISOString().slice(0, 10));
    await refresh();
    if (!provider) return { data: { evidence, accountScope: scope.metadata } };
    const proposedAnswer = await run.turn(provider, query.question, answerInstructions, JSON.stringify(evidence));
    const answer = validatedAnalysisAnswer(proposedAnswer, evidence);
    await refresh();
    return { data: { provider: provider.id, model: query.model, evidence, answer, accountScope: scope.metadata } };
  } finally {
    run.revoke();
  }
}
