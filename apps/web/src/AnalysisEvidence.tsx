import { useId } from 'react';
import { spendingMovementsLink } from './assistant-spending.js';
import { AnalysisCategoryEvidence } from './AnalysisCategoryEvidence.js';
import { formatCivilDate, formatMoney, isCivilDate } from './finance-format.js';
import { analysisCalculationTime, calculationTimeHint, citedAnalysisMetrics, evidenceMoneyLabels, isAnalysisEvidenceId, operationLabel, spendingComparisonNote,
  type Evidence, type EvidenceCoverage, type EvidencePeriodSnapshot } from './analysis-evidence.js';
export type { Evidence } from './analysis-evidence.js';

const unavailableLabels: Readonly<Record<string, string | undefined>> = {
  'no-observations': 'El periodo analizado no tiene ingresos o gastos registrados.',
  'incomplete-conversions': 'Hay movimientos pendientes de conversión en el periodo.',
  'unclassified-inflow': 'Hay entradas pendientes de clasificación en el periodo.',
  'cash-flow-period': 'La referencia mensual necesita meses naturales completos y cerrados.',
  'cash-flow-empty-months': 'Faltan movimientos en algún mes. No se toma ese mes como cero.',
  'native-currency-required': 'Este cálculo requiere movimientos en la divisa del informe.',
  'missing-source': 'No está disponible el detalle necesario.',
  'previous-no-observations': 'El periodo anterior no tiene ingresos o gastos registrados.',
  'previous-incomplete-conversions': 'Hay movimientos pendientes de conversión en el periodo anterior.',
  'previous-unclassified-inflow': 'Hay entradas pendientes de clasificación en el periodo anterior.',
  'missing-comparison': 'No hay cifras comparables del periodo anterior.',
};
function evidenceHeading(id: string | undefined) {
  return isAnalysisEvidenceId(id) ? 'assistant-evidence-' + id : undefined;
}

export function AnswerEvidenceLinks({ evidence, ids }: { evidence: Evidence; ids?: readonly string[] | undefined }) {
  const links = citedAnalysisMetrics(evidence, ids).map(metric => ({
    heading: 'assistant-evidence-' + metric.evidenceId, name: operationLabel(metric.operation),
  }));
  if (!links.length) return null;
  return <div className="assistant-evidence-links" role="group" aria-label="Cálculos citados en la respuesta">
    {links.map(link => <button key={link.heading} className="button secondary" type="button"
      onClick={() => document.getElementById(link.heading)?.focus()}>Ver evidencia: {link.name}</button>)}
  </div>;
}

function observedPeriodHref(period: EvidencePeriodSnapshot | undefined, coverage: EvidenceCoverage | undefined) {
  if (!period || !coverage || !Number.isSafeInteger(coverage.nonTransferCount) || coverage.nonTransferCount <= 0 ||
    !isCivilDate(period.startDate) || !isCivilDate(period.endDate) || period.startDate > period.endDate) return undefined;
  return spendingMovementsLink(period);
}

function EvidencePeriod({ label, period, coverage, href, linkLabel, linkHint }: {
  label: string; period: EvidencePeriodSnapshot; coverage?: EvidenceCoverage | undefined;
  href: string | undefined; linkLabel: string; linkHint: string;
}) {
  return <>
    <p>{label}: {formatCivilDate(period.startDate)} a {formatCivilDate(period.endDate)}{period.temporalStatus === 'open' ? ' · periodo abierto' : ''}</p>
    {coverage && <p>{coverage.nonTransferCount} movimientos · {coverage.excludedTransferCount} traspasos excluidos · {coverage.unconvertedCount} sin convertir. Cobertura sin verificar.</p>}
    {href && <p className="assistant-result-link"><a href={href} target="_blank" rel="noopener noreferrer"
      aria-describedby={linkHint}>{linkLabel}</a></p>}
  </>;
}

function UnavailableMetric({ item, currency }: { item: Evidence['metrics'][number]; currency: string }) {
  const trend = item.operation === 'trend';
  const observed = trend ? item.observedTrendExpense : undefined;
  const explanation = item.unavailable?.map(reason => Object.hasOwn(unavailableLabels, reason) ? unavailableLabels[reason] : undefined)
    .filter(Boolean).join(' ');
  return <>
    <p>{trend ? 'Comparación no disponible.' : 'Cálculo no disponible.'} {explanation}</p>
    {observed && Number.isSafeInteger(observed.expenseMinor) && <p>
      Gasto neto registrado en el periodo {observed.period === 'current' ? 'analizado' : 'anterior'}:{' '}
      <strong>{formatMoney(observed.expenseMinor, currency)}</strong>.
    </p>}
  </>;
}

export function AnalysisEvidence({ evidence, scope }: { evidence: Evidence; scope?: string | undefined }) {
  const { period, previousPeriod, coverage, previousCoverage } = evidence;
  const linkHint = useId();
  const calculated = analysisCalculationTime(evidence.calculatedAt);
  const currentHref = observedPeriodHref(period, coverage);
  const previousHref = observedPeriodHref(previousPeriod, previousCoverage);
  return <section aria-label="Evidencia financiera">
    <h4>Importes calculados en este dispositivo</h4>
    {calculated && <p>Cálculo local: <time dateTime={calculated.iso}>{calculated.label}</time>. {calculationTimeHint}</p>}
    <p>Cuentas del análisis: {scope || 'ámbito no indicado'}. Divisa: {evidence.currency}.</p>
    <EvidencePeriod label="Periodo analizado" period={period} coverage={coverage}
      href={currentHref} linkLabel="Revisar movimientos del periodo" linkHint={linkHint} />
    {previousPeriod && <EvidencePeriod label="Periodo anterior" period={previousPeriod} coverage={previousCoverage}
      href={previousHref} linkLabel="Revisar movimientos del periodo anterior" linkHint={linkHint} />}
    {(currentHref || previousHref) && <p id={linkHint} className="section-footnote">
      Se abre en otra pestaña con las cuentas guardadas en ese momento. La lista puede incluir traspasos y otras operaciones no usadas en el cálculo.
    </p>}
    {evidence.metrics.map(item => <div key={item.evidenceId ?? item.operation}>
      {item.evidenceId && <h5 id={evidenceHeading(item.evidenceId)} tabIndex={-1}>{operationLabel(item.operation)}</h5>}
      {item.candidateCount !== undefined && <p>Posibles recurrencias en el periodo: {item.candidateCount}. El historial corto limita la detección.</p>}
      {item.possibleFindingCount !== undefined && <p>Indicios de duplicados o pequeños cargos repetidos: {item.possibleFindingCount}.</p>}
      {item.warnings?.map(warning => <p key={warning}>{warning}</p>)}
      {item.categories && <>{!item.evidenceId && <h5>Gasto por categoría</h5>}
        <AnalysisCategoryEvidence categories={item.categories} currency={evidence.currency} omitted={item.omitted}
          movementPeriod={currentHref ? period : undefined} movementHint={linkHint} /></>}
      {item.operation === 'trend' && !item.unavailable && <p className="section-footnote">
        {spendingComparisonNote}
      </p>}
      {item.unavailable ? <UnavailableMetric item={item} currency={evidence.currency} /> :
        <dl>{(Object.keys(evidenceMoneyLabels) as (keyof typeof evidenceMoneyLabels)[]).map(key => {
          const value = item[key];
          return value === undefined ? null : <div key={key}><dt>{evidenceMoneyLabels[key]}</dt><dd>{formatMoney(value, evidence.currency)}</dd></div>;
        })}</dl>}
    </div>)}
  </section>;
}
