import { formatCivilDate, formatMoney } from './finance-format.js';

const labels = {
  monthlyNetMinor: 'Referencia mensual: ingresos medianos menos gastos medianos (gastos no negativos)',
  incomeMinor: 'Ingresos', expenseMinor: 'Gastos', savingsMinor: 'Ahorro',
  priorExpenseMinor: 'Gasto anterior', expenseChangeMinor: 'Variación del gasto',
  reductionMinor: 'Reducción hipotética del 10 %', simulatedSavingsMinor: 'Ahorro simulado',
};
const unavailableLabels: Readonly<Record<string, string | undefined>> = {
  'no-observations': 'El periodo no tiene ingresos o gastos registrados.',
  'incomplete-conversions': 'Hay movimientos pendientes de conversión en el periodo.',
  'unclassified-inflow': 'Hay entradas pendientes de clasificación en el periodo.',
  'cash-flow-period': 'La referencia mensual necesita meses naturales completos y cerrados.',
  'cash-flow-empty-months': 'Faltan movimientos en algún mes. No se toma ese mes como cero.',
  'native-currency-required': 'Este cálculo requiere movimientos en la divisa del informe.',
  'missing-source': 'No está disponible el detalle necesario.',
  'missing-comparison': 'No hay cifras comparables del periodo anterior.',
};
interface Period { startDate: string; endDate: string; temporalStatus: 'open' | 'ended' }
interface Coverage { nonTransferCount: number; unconvertedCount: number; excludedTransferCount: number }
export interface Evidence {
  period: Period;
  previousPeriod?: Period;
  currency: string;
  coverage: Coverage;
  previousCoverage?: Coverage;
  metrics: (Partial<Record<keyof typeof labels, number>> & { operation: string; evidenceId?: string; unavailable?: readonly string[];
    candidateCount?: number; possibleFindingCount?: number; warnings?: string[]; omitted?: number;
    categories?: { label: string; amountMinor: number }[] })[];
}

const operationLabels: Readonly<Record<string, string | undefined>> = {
  summary: 'Resumen del periodo', spending: 'Gasto neto', trend: 'Comparación de gasto', 'reduce-spending-10': 'Simulación de reducción',
  categories: 'Gasto por categoría', recurring: 'Posibles recurrencias', alerts: 'Indicios de cargos repetidos', 'cash-flow': 'Referencia mensual',
};
function operationLabel(operation: string) {
  return Object.hasOwn(operationLabels, operation) ? operationLabels[operation] ?? 'Cálculo' : 'Cálculo';
}
function evidenceHeading(id: string | undefined) {
  return id && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id)
    ? 'assistant-evidence-' + id : undefined;
}

export function AnswerEvidenceLinks({ evidence, ids }: { evidence: Evidence; ids?: readonly string[] | undefined }) {
  const links = [...new Set(ids?.slice(0, 4) ?? [])].flatMap(id => {
    const metric = evidence.metrics.find(item => item.evidenceId === id && !item.unavailable);
    if (!metric) return [];
    const heading = evidenceHeading(metric.evidenceId);
    return heading ? [{ heading, name: operationLabel(metric.operation) }] : [];
  });
  if (!links.length) return null;
  return <div className="assistant-evidence-links" role="group" aria-label="Cálculos citados en la respuesta">
    {links.map(link => <button key={link.heading} className="button secondary" type="button"
      onClick={() => document.getElementById(link.heading)?.focus()}>Ver evidencia: {link.name}</button>)}
  </div>;
}

function EvidencePeriod({ label, period, coverage }: { label: string; period: Period; coverage?: Coverage | undefined }) {
  return <>
    <p>{label}: {formatCivilDate(period.startDate)} a {formatCivilDate(period.endDate)}{period.temporalStatus === 'open' ? ' · periodo abierto' : ''}</p>
    {coverage && <p>{coverage.nonTransferCount} movimientos · {coverage.excludedTransferCount} traspasos excluidos · {coverage.unconvertedCount} sin convertir. Cobertura sin verificar.</p>}
  </>;
}

export function AnalysisEvidence({ evidence, scope }: { evidence: Evidence; scope?: string | undefined }) {
  const { period, previousPeriod, coverage, previousCoverage } = evidence;
  return <section aria-label="Evidencia financiera">
    <h4>Importes calculados en este dispositivo</h4>
    <p>Cuentas del análisis: {scope || 'ámbito no indicado'}. Divisa: {evidence.currency}.</p>
    <EvidencePeriod label="Periodo analizado" period={period} coverage={coverage} />
    {previousPeriod && <EvidencePeriod label="Periodo anterior" period={previousPeriod} coverage={previousCoverage} />}
    {evidence.metrics.map(item => <div key={item.evidenceId ?? item.operation}>
      {item.evidenceId && <h5 id={evidenceHeading(item.evidenceId)} tabIndex={-1}>{operationLabel(item.operation)}</h5>}
      {item.candidateCount !== undefined && <p>Posibles recurrencias en el periodo: {item.candidateCount}. El historial corto limita la detección.</p>}
      {item.possibleFindingCount !== undefined && <p>Indicios de duplicados o pequeños cargos repetidos: {item.possibleFindingCount}.</p>}
      {item.warnings?.map(warning => <p key={warning}>{warning}</p>)}
      {item.categories && <>{!item.evidenceId && <h5>Gasto por categoría</h5>}
        <ul>{item.categories.map((row, index) => <li key={index}>{row.label} · {formatMoney(row.amountMinor, evidence.currency)}</li>)}</ul>
        <p>Categorías omitidas: {item.omitted}</p></>}
      {item.unavailable ? <p>{item.operation === 'trend' ? 'Comparación no disponible.' : 'Cálculo no disponible.'}{' '}
        {item.unavailable.map(reason => Object.hasOwn(unavailableLabels, reason) ? unavailableLabels[reason] : undefined).filter(Boolean).join(' ')}</p> :
        <dl>{(Object.keys(labels) as (keyof typeof labels)[]).map(key => {
          const value = item[key];
          return value === undefined ? null : <div key={key}><dt>{labels[key]}</dt><dd>{formatMoney(value, evidence.currency)}</dd></div>;
        })}</dl>}
    </div>)}
  </section>;
}
