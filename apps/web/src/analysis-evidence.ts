import { formatCivilDate } from './finance-format.js';

export const spendingComparisonNote = 'La diferencia compara los importes registrados. No se ajusta por el número de días.';

export const evidenceMoneyLabels = {
  monthlyNetMinor: 'Referencia mensual: ingresos medianos menos gastos medianos (gastos no negativos)',
  incomeMinor: 'Ingresos', expenseMinor: 'Gastos', savingsMinor: 'Ahorro',
  currentExpenseMinor: 'Gasto neto del periodo analizado',
  priorExpenseMinor: 'Gasto neto del periodo anterior', expenseChangeMinor: 'Diferencia de gasto neto',
  reductionMinor: 'Reducción hipotética del 10 %', simulatedSavingsMinor: 'Ahorro simulado',
};
export interface EvidencePeriodSnapshot { startDate: string; endDate: string; temporalStatus: 'open' | 'ended' }
export interface EvidenceCoverage { nonTransferCount: number; unconvertedCount: number; excludedTransferCount: number }
export interface Evidence {
  period: EvidencePeriodSnapshot;
  previousPeriod?: EvidencePeriodSnapshot;
  currency: string;
  calculatedAt?: string;
  coverage: EvidenceCoverage;
  previousCoverage?: EvidenceCoverage;
  metrics: (Partial<Record<keyof typeof evidenceMoneyLabels, number>> & { operation: string; evidenceId?: string; unavailable?: readonly string[];
    observedTrendExpense?: { period: 'current' | 'previous'; expenseMinor: number };
    candidateCount?: number; possibleFindingCount?: number; warnings?: string[]; omitted?: number;
    categories?: { label: string; amountMinor: number; movementCategoryId?: string }[] })[];
}

export function analysisCalculationTime(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return null;
  const time = new Date(value);
  if (!Number.isFinite(time.getTime()) || time.toISOString() !== value) return null;
  return { iso: value, label: formatCivilDate(value.slice(0, 10)) + ' · ' + value.slice(11, 16) + ' UTC' };
}

export const calculationTimeHint = 'No indica cuándo se actualizaron los movimientos.';

const operationLabels: Readonly<Record<string, string | undefined>> = {
  summary: 'Resumen del periodo', spending: 'Gasto neto', trend: 'Comparación de gasto', 'reduce-spending-10': 'Simulación de reducción',
  categories: 'Gasto por categoría', recurring: 'Posibles recurrencias', alerts: 'Indicios de cargos repetidos', 'cash-flow': 'Referencia mensual',
};
export function operationLabel(operation: string) {
  return Object.hasOwn(operationLabels, operation) ? operationLabels[operation] ?? 'Cálculo' : 'Cálculo';
}
export function isAnalysisEvidenceId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
}

export function citedAnalysisMetrics(evidence: Evidence, ids?: readonly string[]) {
  return [...new Set(ids?.slice(0, 4) ?? [])].flatMap(id => {
    if (!isAnalysisEvidenceId(id)) return [];
    const metric = evidence.metrics.find(item => item.evidenceId === id && !item.unavailable);
    return metric ? [{ ...metric, evidenceId: id }] : [];
  });
}
