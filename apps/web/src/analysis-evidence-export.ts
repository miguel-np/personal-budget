import { citedAnalysisMetrics, evidenceMoneyLabels, operationLabel,
  type Evidence, type EvidenceCoverage, type EvidencePeriodSnapshot } from './analysis-evidence.js';
import { serializeCsv } from './export-utils.js';
import { isCivilDate } from './finance-format.js';

const headers = [
  'referencia', 'cálculo', 'medida', 'categoría', 'valor', 'unidad', 'tipo',
  'inicio', 'fin', 'periodo_abierto', 'movimientos', 'sin_convertir', 'traspasos_excluidos',
  'comparación_inicio', 'comparación_fin', 'comparación_abierta', 'comparación_movimientos',
  'comparación_sin_convertir', 'comparación_traspasos_excluidos', 'cobertura', 'nota',
] as const;
const financialFields = Object.keys(evidenceMoneyLabels) as (keyof typeof evidenceMoneyLabels)[];
type CitedMetric = ReturnType<typeof citedAnalysisMetrics>[number];
type ValueKind = 'registrado' | 'comparación' | 'simulación' | 'referencia mensual' | 'indicio';
type Measure = { label: string; value: string; kind: ValueKind; unit: string; category?: string; note?: string };
type PeriodColumns = readonly [string, string, string, number | string, number | string, number | string];

function count(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function columns(period: EvidencePeriodSnapshot | undefined, coverage: EvidenceCoverage | undefined): PeriodColumns | null {
  if (!period || !coverage || !isCivilDate(period.startDate) || !isCivilDate(period.endDate) ||
    period.startDate > period.endDate || !['open', 'ended'].includes(period.temporalStatus) ||
    ![coverage.nonTransferCount, coverage.unconvertedCount, coverage.excludedTransferCount].every(count)) return null;
  return [period.startDate, period.endDate, period.temporalStatus === 'open' ? 'Sí' : 'No',
    coverage.nonTransferCount, coverage.unconvertedCount, coverage.excludedTransferCount];
}

function decimalFromCents(value: number): string {
  const digits = String(Math.abs(value)).padStart(3, '0');
  return (value < 0 ? '-' : '') + digits.slice(0, -2) + ',' + digits.slice(-2);
}

function valueKind(key: keyof typeof evidenceMoneyLabels): ValueKind {
  if (key === 'monthlyNetMinor') return 'referencia mensual';
  if (key === 'reductionMinor' || key === 'simulatedSavingsMinor') return 'simulación';
  return key === 'priorExpenseMinor' || key === 'expenseChangeMinor' ? 'comparación' : 'registrado';
}

function measureRows(metric: CitedMetric, currency: string): Measure[] {
  const monetary: Measure[] = financialFields.flatMap(key => {
    const value = metric[key];
    return value !== undefined && Number.isSafeInteger(value)
      ? [{ label: evidenceMoneyLabels[key], value: decimalFromCents(value), kind: valueKind(key), unit: currency }]
      : [];
  });
  const result = monetary.map(measure => ({ ...measure, note: measure.kind === 'referencia mensual' ? 'No es una previsión de saldo.' : '' }));
  for (const row of metric.categories?.slice(0, 10) ?? []) {
    if (typeof row.label !== 'string' || row.label.length > 80 || !Number.isSafeInteger(row.amountMinor)) continue;
    result.push({ label: 'Gasto por categoría', category: row.label, value: decimalFromCents(row.amountMinor),
      kind: 'registrado', unit: currency, note: count(metric.omitted) && metric.omitted > 0 ? 'Categorías omitidas: ' + metric.omitted : '' });
  }
  if (count(metric.candidateCount)) result.push({
    label: 'Posibles recurrencias', value: String(metric.candidateCount), kind: 'indicio', unit: 'patrones',
    note: 'No son cargos confirmados; un historial corto limita la detección.',
  });
  if (count(metric.possibleFindingCount)) result.push({
    label: 'Indicios de duplicados o pequeños cargos repetidos', value: String(metric.possibleFindingCount), kind: 'indicio',
    unit: 'indicios', note: 'No son cargos confirmados.',
  });
  return result;
}

const noComparison: PeriodColumns = ['', '', '', '', '', ''];

export function buildCitedEvidenceCsv(evidence: Evidence, ids?: readonly string[]) {
  const current = columns(evidence.period, evidence.coverage);
  if (!current || !/^[A-Z]{3}$/u.test(evidence.currency)) return null;
  const previous = columns(evidence.previousPeriod, evidence.previousCoverage);
  const rows = citedAnalysisMetrics(evidence, ids).flatMap(metric => {
    const comparison = metric.operation === 'trend';
    if (comparison && (!previous || previous[1] >= current[0])) return [];
    return measureRows(metric, evidence.currency).map(measure => [
      metric.evidenceId, operationLabel(metric.operation), measure.label, measure.category ?? '', measure.value, measure.unit, measure.kind,
      ...current, ...(comparison ? previous ?? noComparison : noComparison), 'Sin verificar', measure.note ?? '',
    ]);
  });
  if (!rows.length) return null;
  return {
    filename: 'personal-budget-evidencia-' + current[0] + '_a_' + current[1] + '.csv',
    rowCount: rows.length, csv: serializeCsv(headers, rows, [3]),
  };
}
