import { localIsoDate } from './finance-format.js';

interface Coverage {
  currency: string;
  transactionCount: number;
  unconvertedTransactionCount?: number;
  accountScope?: { accountIds: readonly string[] };
}

type PeriodCoverage = 'observed' | 'no-activity' | 'missing-conversions' | 'unknown';
type ComparisonReason = Exclude<PeriodCoverage, 'observed'> | 'different-currencies' | 'different-accounts';

const explanations: Record<ComparisonReason, string> = {
  'different-accounts': 'Los periodos usan cuentas distintas. No se calcula la variación.',
  'different-currencies': 'Los periodos usan divisas distintas. No se calcula la variación.',
  'no-activity': 'Al menos un periodo no tiene ingresos ni gastos registrados. No se calcula la variación.',
  'missing-conversions': 'Hay movimientos sin convertir. Los importes solo recogen movimientos consolidados; no se calcula la variación.',
  unknown: 'No se conoce la cobertura de todos los movimientos. No se calcula la variación.',
};

function coverage(summary: Coverage): PeriodCoverage {
  if (summary.transactionCount === 0) return 'no-activity';
  const excluded = summary.unconvertedTransactionCount;
  if (!Number.isSafeInteger(summary.transactionCount) || summary.transactionCount < 0 ||
    excluded === undefined || !Number.isSafeInteger(excluded) || excluded < 0 || excluded > summary.transactionCount) {
    return 'unknown';
  }
  return excluded > 0 ? 'missing-conversions' : 'observed';
}

function coverageNote(state: PeriodCoverage, count: number, excluded: number | undefined): string | null {
  switch (state) {
    case 'no-activity': return 'No hay ingresos ni gastos registrados; la ausencia de datos no equivale a cero.';
    case 'missing-conversions': return count === excluded ? 'No hay importes consolidados por falta de conversiones.' : 'Importes parciales: faltan conversiones.';
    case 'unknown': return 'No se conoce la cobertura.';
    default: return null;
  }
}

export function hasReportedAmounts(summary: Pick<Coverage, 'transactionCount' | 'unconvertedTransactionCount'>): boolean {
  return summary.transactionCount !== 0 && summary.transactionCount !== summary.unconvertedTransactionCount;
}

function differentAccounts(current: Coverage, previous: Coverage): boolean {
  const actual = current.accountScope?.accountIds;
  const prior = previous.accountScope?.accountIds;
  if (!Array.isArray(actual) || !Array.isArray(prior)) return false;
  const left = new Set(actual);
  const right = new Set(prior);
  return left.size !== right.size || [...left].some(id => !right.has(id));
}

export function canCompareReportMetric(comparison: ReturnType<typeof reportComparison>, isCount: boolean): boolean {
  return comparison.reason === null || (isCount && comparison.reason !== 'different-accounts');
}

export function reportComparison(current: Coverage, previous: Coverage) {
  const sameCurrency = current.currency.trim().toUpperCase() === previous.currency.trim().toUpperCase();
  const currentCoverage = coverage(current);
  const previousCoverage = coverage(previous);
  const reason = differentAccounts(current, previous) ? 'different-accounts' as const
    : !sameCurrency ? 'different-currencies' as const
    : (['no-activity', 'missing-conversions', 'unknown'] as const).find((state) => state === currentCoverage || state === previousCoverage) ?? null;
  return {
    sameCurrency,
    reason,
    notice: reason ? explanations[reason] : null,
    currentNote: coverageNote(currentCoverage, current.transactionCount, current.unconvertedTransactionCount),
    previousNote: coverageNote(previousCoverage, previous.transactionCount, previous.unconvertedTransactionCount),
  };
}

export function reportOpenPeriodNotice(endDate: string, previousEndDate: string, today = localIsoDate()): string | null {
  const currentOpen = endDate > today;
  const previousOpen = previousEndDate > today;
  if (!currentOpen && !previousOpen) return null;
  const timing = currentOpen && previousOpen ? 'Ambos periodos terminan después de hoy.'
    : currentOpen ? 'El periodo actual termina después de hoy.' : 'El periodo anterior termina después de hoy.';
  return timing + ' El informe usa las fechas elegidas y no ajusta la comparación por los días transcurridos. Para comparar periodos cerrados, elige fechas que ya hayan terminado.';
}

export function reportWarnings(
  current: readonly string[], previous: readonly string[],
  comparison: ReturnType<typeof reportComparison>, periodNotice: string | null,
): string[] {
  return [...new Set([...current, ...previous,
    ...(comparison.notice ? [comparison.notice] : []),
    ...(comparison.currentNote ? ['Actual: ' + comparison.currentNote] : []),
    ...(comparison.previousNote ? ['Anterior: ' + comparison.previousNote] : []),
    ...(periodNotice ? [periodNotice] : []),
  ])];
}

interface ReportMetricSummary {
  incomeMinor: number;
  expenseMinor: number;
  savingsMinor: number;
  savingsRatePercent: number | null;
  uncategorizedOutflowMinor: number;
  unclassifiedInflowMinor: number;
  transactionCount: number;
  unconvertedTransactionCount?: number;
  excludedTransferCount: number;
}

export function reportMetrics(current: ReportMetricSummary, previous: ReportMetricSummary): readonly {
  label: string; current: number | null; previous: number | null; unit: 'amount' | 'percent' | 'count';
}[] {
  const currentKnown = hasReportedAmounts(current);
  const previousKnown = hasReportedAmounts(previous);
  const amount = (label: string, actual: number, prior: number) => ({
    label, current: currentKnown ? actual : null, previous: previousKnown ? prior : null, unit: 'amount' as const,
  });
  return [
    amount('Ingresos', current.incomeMinor, previous.incomeMinor),
    amount('Gastos', current.expenseMinor, previous.expenseMinor),
    amount('Ahorro neto', current.savingsMinor, previous.savingsMinor),
    { label: 'Tasa de ahorro', current: current.savingsRatePercent, previous: previous.savingsRatePercent, unit: 'percent' },
    amount('Gasto sin categoría', current.uncategorizedOutflowMinor, previous.uncategorizedOutflowMinor),
    amount('Ingreso sin categoría', current.unclassifiedInflowMinor, previous.unclassifiedInflowMinor),
    { label: 'Movimientos del periodo', current: current.transactionCount, previous: previous.transactionCount, unit: 'count' },
    { label: 'Movimientos sin conversión', current: current.unconvertedTransactionCount ?? null, previous: previous.unconvertedTransactionCount ?? null, unit: 'count' },
    { label: 'Traspasos excluidos', current: current.excludedTransferCount, previous: previous.excludedTransferCount, unit: 'count' },
  ];
}
