import { projectBrowserAnalysisEvidence } from './analysis-browser-evidence.js';
import { answerInstructions, identifyAnalysisEvidence, validatedAnalysisAnswer } from './analysis-answer.js';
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

export const planInstructions = 'Devuelve únicamente JSON {"operations":["summary"]}. Elige de una a cuatro operaciones sin repetir: categories (gastos por categoría), recurring (candidatos recurrentes), alerts (posibles duplicados y cargos menores repetidos), cash-flow (estimación mensual), summary (ingresos, gastos y ahorro), spending (gasto), trend (variación frente al periodo anterior), reduce-spending-10 (simular reducir el gasto un 10 %). No añadas argumentos.';

export function parsePlan(text: string) {
  try {
    if (Buffer.byteLength(text) <= 512) return planSchema.parse(JSON.parse(text));
  } catch {
    // Do not propagate provider content or validation details.
  }
  throw new AiProviderUnavailableError();
}

async function currentScope(query: AnalysisQuery, deps: AssistantRoutesDependencies) {
  const { previousStartDate, previousEndDate, startDate, endDate } = query;
  if (startDate > endDate || (previousStartDate === undefined) !== (previousEndDate === undefined) ||
      (previousStartDate && previousEndDate && (previousStartDate > previousEndDate || previousEndDate >= startDate))) {
    throw new AnalysisScopeChangedError();
  }
  const activation = deps.budgetActivationRevision();
  const [accounts, preference, preferences] = await Promise.all([
    deps.repository.listAccounts(), deps.accountScopePreference(), deps.currencyPreferences(),
  ]);
  if (activation !== deps.budgetActivationRevision()) throw new AnalysisScopeChangedError();
  const scope = resolveAccountScope(accounts, preference, query.accountId);
  const grant = {
    startDate: query.previousStartDate ?? query.startDate, endDate: query.endDate,
    budgetKey: deps.config.actualBudgetId ?? 'local-instance',
    currency: preferences.displayCurrency, modelId: query.model,
    accountIds: scope.accounts.map(account => account.id),
    scopeRevision: createHash('sha256').update(JSON.stringify([activation, startDate, endDate, previousStartDate, previousEndDate, preference, preferences, scope.accounts])).digest('hex'),
  };
  return { scope, preferences, grant };
}

type AnalysisPlan = ReturnType<typeof parsePlan>;
type ScopeGrant = Awaited<ReturnType<typeof currentScope>>['grant'];
export class AnalysisScopeChangedError extends Error {}

function previewRevision(query: AnalysisQuery, grant: ScopeGrant, plan: AnalysisPlan, reviewInstance: string) {
  return createHash('sha256').update(JSON.stringify([
    reviewInstance, grant, query.startDate, query.endDate, query.previousStartDate, query.previousEndDate, plan.operations,
  ])).digest('hex');
}

export async function previewAnalysis(query: AnalysisQuery, deps: AssistantRoutesDependencies, plan: AnalysisPlan, reviewInstance: string) {
  const { scope, grant } = await currentScope(query, deps);
  return { accountScope: scope.metadata, currency: grant.currency, revision: previewRevision(query, grant, plan, reviewInstance) };
}

export async function runAnalysis(
  query: AnalysisQuery, deps: AssistantRoutesDependencies, caller: AbortSignal,
  confirmed?: { plan: AnalysisPlan; revision: string; reviewInstance: string },
) {
  query = Object.freeze({ ...query });
  const signal = AbortSignal.any([caller, AbortSignal.timeout(60_000)]);
  function assertActive() {
    if (signal.aborted) throw new AiProviderCancelledError();
  }
  assertActive();
  const { scope, preferences, grant } = await currentScope(query, deps);
  assertActive();
  if (confirmed && confirmed.revision !== previewRevision(query, grant, confirmed.plan, confirmed.reviewInstance)) {
    throw new AnalysisScopeChangedError();
  }
  let live = grant;
  const refresh = async () => {
    assertActive();
    live = (await currentScope(query, deps)).grant;
    assertActive();
    if (JSON.stringify(live) !== JSON.stringify(grant)) {
      if (confirmed) throw new AnalysisScopeChangedError();
      throw new AiProviderUnavailableError();
    }
  };
  const run = privateAnalysis(() => live, query.previousStartDate ? ['summary', 'comparison'] : ['summary'], signal, refresh);
  async function read(tool: 'summary' | 'comparison') {
    const startDate = tool === 'summary' ? query.startDate : query.previousStartDate;
    const endDate = tool === 'summary' ? query.endDate : query.previousEndDate;
    if (!startDate || !endDate) throw new AnalysisScopeChangedError();
    await refresh();
    return run.read(tool, async () => {
      const categories = await deps.repository.listCategories();
      await refresh();
      const rows = await deps.transactionsForAccounts(scope.accounts, startDate, endDate, preferences);
      await refresh();
      if (rows.length > 50_000) throw new AiProviderUnavailableError();
      const transactions = rows.filter(row => row.date >= startDate && row.date <= endDate);
      const entries = normalizeTransactions(transactions, { includeOpeningBalances: true });
      const accounts = new Set(grant.accountIds);
      if (entries.length > 50_000 || entries.some(entry =>
        !accounts.has(entry.accountId) || entry.date < startDate || entry.date > endDate)) {
        throw new AiProviderUnavailableError();
      }
      const summary = calculateSummary(entries, categories, {
        startDate, endDate, currency: grant.currency, exchangeRates: preferences.exchangeRates,
      });
      return { summary, source: { transactions, categories, accountScope: scope.metadata } };
    });
  }
  try {
    const provider = confirmed ? undefined : deps.aiProviderRegistry.getForTask('financial-assistant', 'ollama');
    const plan = confirmed?.plan ?? (provider && parsePlan(await run.turn(provider, query.question, planInstructions)));
    if (!plan) throw new AiProviderUnavailableError();
    const { summary, source } = await read('summary');
    const previous = plan.operations.includes('trend') && query.previousStartDate && query.previousEndDate
      ? await read('comparison') : undefined;
    const calculatedAt = new Date().toISOString();
    const evidence = identifyAnalysisEvidence(executeAnalysisPlan(plan, summary, previous?.summary,
      calculatedAt.slice(0, 10), source));
    await refresh();
    const browserResult = () => ({
      evidence: { ...projectBrowserAnalysisEvidence(evidence, summary, source.categories, previous?.summary), calculatedAt },
      accountScope: { ...scope.metadata, effectiveMode: query.accountId === undefined ? scope.metadata.mode : 'selected' as const },
    });
    if (!provider) return { data: browserResult() };
    const proposedAnswer = await run.turn(provider, query.question, answerInstructions, JSON.stringify(evidence));
    const validated = validatedAnalysisAnswer(proposedAnswer, evidence);
    await refresh();
    return { data: { provider: provider.id, model: query.model, ...browserResult(), ...validated } };
  } finally {
    run.revoke();
  }
}
