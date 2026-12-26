import { analysisCalculationTime, calculationTimeHint, citedAnalysisMetrics, evidenceMoneyLabels, operationLabel, spendingComparisonNote,
  type Evidence, type EvidenceCoverage, type EvidencePeriodSnapshot } from './analysis-evidence.js';
import { escapeHtml, serializeCsv } from './export-utils.js';
import { formatCivilDate, isCivilDate } from './finance-format.js';

const headers = [
  'referencia', 'cálculo', 'medida', 'categoría', 'valor', 'unidad', 'tipo',
  'inicio', 'fin', 'periodo_abierto', 'movimientos', 'sin_convertir', 'traspasos_excluidos',
  'comparación_inicio', 'comparación_fin', 'comparación_abierta', 'comparación_movimientos',
  'comparación_sin_convertir', 'comparación_traspasos_excluidos', 'cobertura', 'nota', 'calculado_en_utc',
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

const monthlyReferenceWarnings = [
  'El historial cubre menos de tres meses naturales; la mediana puede no representar el comportamiento habitual.',
  'Los ingresos mensuales observados son cero o negativos; no se puede asumir capacidad de ahorro positiva.',
] as const;

function monthlyReferenceNote(warnings: readonly string[] | undefined): string {
  return ['No es una previsión de saldo.', ...monthlyReferenceWarnings.filter(note => warnings?.includes(note))].join(' ');
}

function measureRows(metric: CitedMetric, currency: string): Measure[] {
  const result: Measure[] = financialFields.flatMap(key => {
    const value = metric[key];
    return value !== undefined && Number.isSafeInteger(value)
      ? [{ label: evidenceMoneyLabels[key], value: decimalFromCents(value), kind: valueKind(key), unit: currency,
        note: key === 'monthlyNetMinor' ? monthlyReferenceNote(metric.warnings) :
          metric.operation === 'trend' && key === 'expenseChangeMinor' ? spendingComparisonNote : '' }]
      : [];
  });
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

interface EvidenceReportRow extends Measure {
  evidenceId: string;
  operation: string;
  previous: PeriodColumns | null;
}

function buildEvidenceReport(evidence: Evidence, ids?: readonly string[]) {
  const current = columns(evidence.period, evidence.coverage);
  if (!current || !/^[A-Z]{3}$/u.test(evidence.currency)) return null;
  const previous = columns(evidence.previousPeriod, evidence.previousCoverage);
  const rows: EvidenceReportRow[] = citedAnalysisMetrics(evidence, ids).flatMap(metric => {
    const comparison = metric.operation === 'trend';
    if (comparison && (!previous || previous[1] >= current[0])) return [];
    return measureRows(metric, evidence.currency).map(measure => ({
      ...measure, evidenceId: metric.evidenceId, operation: operationLabel(metric.operation), previous: comparison ? previous : null,
    }));
  });
  return rows.length ? { current, previous: rows.some(row => row.previous) ? previous : null, rows } : null;
}

type LocalScopeLabel = 'Cuentas seleccionadas' | 'Todas las cuentas abiertas';
type CitedScopeLabel = LocalScopeLabel | 'Ámbito no indicado';

function scopeLabel(scopeMode: unknown): LocalScopeLabel | null {
  return scopeMode === 'selected' ? 'Cuentas seleccionadas' : scopeMode === 'all' ? 'Todas las cuentas abiertas' : null;
}

function buildEvidenceCsv(evidence: Evidence, ids: readonly string[] | undefined, scope: CitedScopeLabel) {
  const report = buildEvidenceReport(evidence, ids);
  if (!report) return null;
  const { current, rows } = report;
  const calculated = analysisCalculationTime(evidence.calculatedAt);
  const csv = serializeCsv([...headers, 'ámbito de cuentas'], rows.map(row => [
    row.evidenceId, row.operation, row.label, row.category ?? '', row.value, row.unit, row.kind,
    ...current, ...(row.previous ?? noComparison), 'Sin verificar', row.note ?? '', calculated?.iso ?? '',
    scope,
  ]), [3]);
  return { filename: 'personal-budget-evidencia-' + current[0] + '_a_' + current[1] + '.csv', rowCount: rows.length, csv };
}

export function buildCitedEvidenceCsv(evidence: Evidence, ids?: readonly string[], effectiveMode?: unknown) {
  const scope = scopeLabel(effectiveMode) ?? 'Ámbito no indicado';
  const report = buildEvidenceCsv(evidence, ids, scope);
  return report ? { ...report, scope } : null;
}

export function buildLocalAnalysisCsv(evidence: Evidence, scopeMode: unknown) {
  const scope = scopeLabel(scopeMode);
  if (!scope) return null;
  const hasObservations = (coverage: EvidenceCoverage | undefined) =>
    coverage && count(coverage.nonTransferCount) && coverage.nonTransferCount > 0 && coverage.unconvertedCount === 0;
  if (!hasObservations(evidence.coverage)) return null;
  const ids = evidence.metrics.flatMap(metric => metric.evidenceId && !metric.unavailable &&
    (metric.operation !== 'trend' || hasObservations(evidence.previousCoverage)) ? [metric.evidenceId] : []);
  const report = buildEvidenceCsv(evidence, ids, scope);
  return report ? { ...report, scope } : null;
}

function printPeriod(label: string, period: PeriodColumns): string {
  const [start, end, open, movements, unconverted, transfers] = period;
  const dates = formatCivilDate(start) + ' a ' + formatCivilDate(end);
  return '<div><strong>' + escapeHtml(label) + ':</strong> ' + escapeHtml(dates) +
    (open === 'Sí' ? ' · periodo abierto' : '') + '<br>' +
    escapeHtml(movements) + ' movimientos · ' + escapeHtml(unconverted) + ' sin convertir · ' +
    escapeHtml(transfers) + ' traspasos excluidos.</div>';
}

function printMeasure(row: EvidenceReportRow): string {
  const label = row.category ? row.label + ': ' + row.category : row.label;
  const note = row.note ? '<br><small>' + escapeHtml(row.note) + '</small>' : '';
  return '<tr><th scope="row">' + escapeHtml(label) + note + '</th><td>' + escapeHtml(row.operation) +
    '<br><small>' + escapeHtml(row.evidenceId) + '</small></td><td>' + escapeHtml(row.kind) +
    '</td><td class="numeric">' + escapeHtml(row.value) + ' ' + escapeHtml(row.unit) + '</td></tr>';
}

export function buildCitedEvidencePrint(evidence: Evidence, ids?: readonly string[], effectiveMode?: unknown) {
  const report = buildEvidenceReport(evidence, ids);
  if (!report) return null;
  const title = 'Cifras citadas por el Asistente';
  const scope = scopeLabel(effectiveMode) ?? 'Ámbito no indicado';
  const comparison = report.previous ? printPeriod('Periodo anterior', report.previous) : '';
  const calculated = analysisCalculationTime(evidence.calculatedAt);
  const calculation = calculated ? '<p>Cálculo local: <time datetime="' + escapeHtml(calculated.iso) + '">' +
    escapeHtml(calculated.label) + '</time>. ' + escapeHtml(calculationTimeHint) + '</p>' : '';
  const body = '<h1>' + title + '</h1><p class="muted">Personal Budget · Divisa de análisis: ' +
    escapeHtml(evidence.currency) + '</p><p>Ámbito de cuentas: ' + escapeHtml(scope) + '</p><div class="metadata">' + printPeriod('Periodo analizado', report.current) +
    comparison + '</div>' + calculation + '<p class="notice">Cobertura sin verificar. La ausencia de una cifra no significa que sea cero.</p>' +
    '<table><caption>Cálculos citados en la respuesta</caption><thead><tr><th scope="col">Medida</th>' +
    '<th scope="col">Cálculo y referencia</th><th scope="col">Tipo de cifra</th><th scope="col">Valor</th>' +
    '</tr></thead><tbody>' + report.rows.map(printMeasure).join('') + '</tbody></table>' +
    '<p class="footer">Contiene cifras privadas. No incluye nombres ni identificadores de cuentas, movimientos ni el texto de la consulta.</p>';
  return { title, body };
}
