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
  metrics: (Partial<Record<keyof typeof labels, number>> & { operation: string; unavailable?: readonly string[];
    candidateCount?: number; possibleFindingCount?: number; warnings?: string[]; omitted?: number;
    categories?: { label: string; amountMinor: number }[] })[];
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
    {evidence.metrics.map(item => <div key={item.operation}>
      {item.candidateCount !== undefined && <p>Posibles recurrencias en el periodo: {item.candidateCount}. El historial corto limita la detección.</p>}
      {item.possibleFindingCount !== undefined && <p>Indicios de duplicados o pequeños cargos repetidos: {item.possibleFindingCount}.</p>}
      {item.warnings?.map(warning => <p key={warning}>{warning}</p>)}
      {item.categories && <><h5>Gasto por categoría</h5>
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
