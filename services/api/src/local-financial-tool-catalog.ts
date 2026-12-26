import { z } from 'zod';
import { projectLocalSummaryEvidence, type LocalSummaryEvidence } from './local-summary-evidence.js';

const summaryTool = Object.freeze({
  id: 'financial.summary.observed',
  version: 1,
  label: 'Resumen financiero observado',
  operation: 'read-only',
  input: 'precomputed-server-summary',
  classification: 'financial',
  distribution: 'internal-only',
  maxEvidenceItems: 1,
} as const);

const count = z.int().nonnegative();
const minor = z.int();
const definitions = {
  summary: ['ingresos, gastos y ahorro', { incomeMinor: minor, expenseMinor: minor, savingsMinor: minor }],
  spending: ['gasto', { expenseMinor: minor }],
  trend: ['variación frente al periodo anterior', { currentExpenseMinor: minor, priorExpenseMinor: minor, expenseChangeMinor: minor }],
  'reduce-spending-10': ['simular reducir el gasto un 10 %', { reductionMinor: count, simulatedSavingsMinor: minor }],
  categories: ['gastos por categoría', {
    categories: z.array(z.strictObject({ label: z.string().max(80), amountMinor: minor })).max(10), omitted: count,
  }],
  recurring: ['candidatos recurrentes', { candidateCount: count }],
  alerts: ['posibles duplicados y cargos menores repetidos', { possibleFindingCount: count }],
  'cash-flow': ['estimación mensual', { monthlyNetMinor: minor, warnings: z.array(z.string().max(512)).max(32) }],
} as const;

export type AnalysisOperation = keyof typeof definitions;
export const analysisOperations = Object.freeze(Object.keys(definitions) as AnalysisOperation[]);
export const localFinancialToolCatalog = Object.freeze(analysisOperations.map(operation => {
  const [description, fields] = definitions[operation];
  return Object.freeze({
    ...summaryTool, id: operation === 'summary' ? summaryTool.id : 'financial.' + operation,
    label: description, key: operation, operation: operation === 'reduce-spending-10' ? 'simulation' : 'read-only',
    input: operation === 'trend' ? 'two-periods' : 'current-period',
    output: z.union([
      z.strictObject({ operation: z.literal(operation), ...fields }),
      z.strictObject({ operation: z.literal(operation), unavailable: z.array(z.enum([
        'no-observations', 'incomplete-conversions', 'unclassified-inflow', 'missing-comparison', 'missing-source',
        'native-currency-required', 'cash-flow-period', 'cash-flow-empty-months',
      ])).min(1).max(3) }),
    ]),
  });
}));

export function validateMetric(operation: AnalysisOperation, metric: unknown) {
  const tool = localFinancialToolCatalog.find(item => item.key === operation);
  if (!tool?.output.safeParse(metric).success) throw new RangeError('Invalid financial metric');
}

const toolSelectionSchema = z.strictObject({
  id: z.literal(summaryTool.id),
  version: z.literal(summaryTool.version),
});

type PrecomputedSummary = Parameters<typeof projectLocalSummaryEvidence>[0] & {
  readonly coverage: { readonly period: Parameters<typeof projectLocalSummaryEvidence>[1] };
};

type SummaryToolResult =
  | { readonly status: 'ok'; readonly tool: typeof summaryTool; readonly evidence: LocalSummaryEvidence }
  | { readonly status: 'invalid-tool-selection' | 'incoherent-evidence' };

/** Pure internal dispatch over a server-computed summary. It cannot resolve scope or acquire data. */
export function projectLocalFinancialToolResult(
  selection: unknown, serverSummary: PrecomputedSummary,
): SummaryToolResult {
  if (!toolSelectionSchema.safeParse(selection).success) return { status: 'invalid-tool-selection' };
  const evidence = projectLocalSummaryEvidence(serverSummary, serverSummary.coverage.period);
  return evidence ? { status: 'ok', tool: summaryTool, evidence } : { status: 'incoherent-evidence' };
}
