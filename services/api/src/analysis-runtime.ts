import { localFinancialToolCatalog } from './local-financial-tool-catalog.js';
import { projectBrowserAnalysisEvidence } from './analysis-browser-evidence.js';
import type { createPreviewConfirmations } from './preview-confirmations.js';
import { collectEvidence } from './analysis-rounds.js';
import { createHash } from 'node:crypto';
import { calculateSummary, normalizeTransactions } from '@personal-budget/finance-core';
import { resolveAccountScope } from './account-scope.js';
import { AiProviderCancelledError, AiProviderUnavailableError } from './ai-provider.js';
import { planSchema } from './analysis-tools.js';
import type { AssistantRoutesDependencies } from './assistant-routes.js';
import { privateAnalysis } from './private-analysis.js';

interface Interval { startDate: string; endDate: string }
export interface AnalysisQuery extends Interval {
  model: string;
  question: string;
  followUp?: { id: string; question: string; operations: string[] } | undefined;
  previousStartDate?: string | undefined;
  previousEndDate?: string | undefined;
  accountId?: string | undefined;
}

export const planInstructions = 'Devuelve únicamente JSON {"operations":["summary"]}. Elige de una a cuatro operaciones sin repetir: ' +
  localFinancialToolCatalog.map(tool => tool.key + ' (' + tool.label + ')').join(', ') + '. No añadas argumentos.';

export function parsePlan(text: string) {
  try {
    if (Buffer.byteLength(text) <= 512) return planSchema.parse(JSON.parse(text));
  } catch {
    // Do not propagate provider content or validation details.
  }
  throw new AiProviderUnavailableError();
}

function assertAnalysisActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new AiProviderCancelledError();
}

function orderedAccounts<T extends { id: string }>(accounts: readonly T[]): T[] {
  return accounts.toSorted((left, right) => left.id === right.id ? 0 : left.id < right.id ? -1 : 1);
}

async function currentScope(query: AnalysisQuery, deps: AssistantRoutesDependencies, signal?: AbortSignal) {
  const { previousStartDate, previousEndDate, startDate, endDate } = query;
  if (startDate > endDate || (previousStartDate === undefined) !== (previousEndDate === undefined) ||
      (previousStartDate && previousEndDate && (previousStartDate > previousEndDate || previousEndDate >= startDate))) {
    throw new AnalysisScopeChangedError();
  }
  assertAnalysisActive(signal);
  const activation = deps.budgetActivationRevision();
  const accounts = await deps.repository.listAccounts();
  assertAnalysisActive(signal);
  // Observe the active preferences after the potentially slower ledger read.
  // Read the account scope last; these are observations, not an atomic revision.
  const preferences = await deps.currencyPreferences();
  assertAnalysisActive(signal);
  const preference = await deps.accountScopePreference();
  assertAnalysisActive(signal);
  if (activation !== deps.budgetActivationRevision()) throw new AnalysisScopeChangedError();
  const scope = resolveAccountScope(accounts, preference, query.accountId);
  const scopedAccounts = orderedAccounts(scope.accounts);
  const canonicalPreference = { ...preference, accountIds: preference.accountIds.toSorted() };
  const grant = {
    startDate: query.previousStartDate ?? query.startDate, endDate: query.endDate,
    budgetKey: deps.config.actualBudgetId ?? 'local-instance',
    currency: preferences.displayCurrency, modelId: query.model,
    accountIds: scopedAccounts.map(account => account.id),
    scopeRevision: createHash('sha256').update(JSON.stringify([activation, startDate, endDate, previousStartDate, previousEndDate,
      canonicalPreference, preferences, scopedAccounts])).digest('hex'),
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
  followUps?: ReturnType<typeof createPreviewConfirmations>,
) {
  query = Object.freeze({ ...query });
  const signal = AbortSignal.any([caller, AbortSignal.timeout(60_000)]);
  const assertActive = () => assertAnalysisActive(signal);
  assertActive();
  const { scope, preferences, grant } = await currentScope(query, deps, signal);
  assertActive();
  if (confirmed && confirmed.revision !== previewRevision(query, grant, confirmed.plan, confirmed.reviewInstance)) {
    throw new AnalysisScopeChangedError();
  }
  const prior = query.followUp;
  if (prior && (confirmed || !followUps?.consume(prior.id, [grant, prior.question, prior.operations]))) {
    throw new AnalysisScopeChangedError();
  }
  const question = prior ? JSON.stringify({
    previousQuestion: prior.question, previousOperations: prior.operations, currentQuestion: query.question,
  }) : query.question;
  let live = grant;
  const refresh = async () => {
    assertActive();
    live = (await currentScope(query, deps, signal)).grant;
    assertActive();
    if (JSON.stringify(live) !== JSON.stringify(grant)) {
      if (confirmed) throw new AnalysisScopeChangedError();
      throw new AiProviderUnavailableError();
    }
  };
  const run = privateAnalysis(() => live, query.previousStartDate ? ['summary', 'comparison'] : ['summary'], signal, refresh);
  let rowsLeft = 50_000;
  let entriesLeft = 50_000;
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
      rowsLeft -= rows.length;
      if (rowsLeft < 0) throw new AiProviderUnavailableError();
      const transactions = rows.filter(row => row.date >= startDate && row.date <= endDate);
      const entries = normalizeTransactions(transactions, { includeOpeningBalances: true });
      const accounts = new Set(grant.accountIds);
      entriesLeft -= entries.length;
      if (entriesLeft < 0 || entries.some(entry =>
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
    const plan = confirmed?.plan ?? (provider && parsePlan(await run.turn(provider, question, planInstructions)));
    if (!plan) throw new AiProviderUnavailableError();
    const current = await read('summary');
    const { summary, source } = current;
    const { evidence, calculatedAt, previous, validation } = await collectEvidence(plan, current,
      async () => query.previousStartDate ? (await read('comparison')).summary : undefined,
      provider ? async (instructions, evidenceText) => {
        await refresh();
        return run.turn(provider, question, instructions, evidenceText);
      } : undefined, deps.config.aiAnalysisMaxTurns ?? 4, localFinancialToolCatalog.map(tool => tool.key));
    await refresh();
    const browserResult = () => ({
      evidence: { ...projectBrowserAnalysisEvidence(evidence, summary, source.categories, previous), calculatedAt },
      accountScope: { ...scope.metadata, effectiveMode: query.accountId === undefined ? scope.metadata.mode : 'selected' as const },
    });
    if (!provider) return { data: browserResult() };
    const operations = evidence.metrics.map(metric => metric.operation);
    const id = followUps?.issue([grant, query.question, operations]);
    return { data: { provider: provider.id, model: query.model, ...browserResult(), ...validation,
      ...(id ? { continuation: { id, operations } } : {}) } };
  } finally {
    run.revoke();
  }
}
