import { formatMoney } from './finance-format.js';

const labels = {
  monthlyNetMinor: 'Flujo mensual estimado según medianas del periodo',
  incomeMinor: 'Ingresos', expenseMinor: 'Gastos', savingsMinor: 'Ahorro',
  priorExpenseMinor: 'Gasto anterior', expenseChangeMinor: 'Variación del gasto',
  reductionMinor: 'Reducción hipotética del 10 %', simulatedSavingsMinor: 'Ahorro simulado',
};
interface Period { startDate: string; endDate: string; temporalStatus: 'open' | 'ended' }
export interface Evidence {
  period: Period;
  previousPeriod?: Period;
  currency: string;
  coverage: { nonTransferCount: number; unconvertedCount: number; excludedTransferCount: number };
  metrics: (Partial<Record<keyof typeof labels, number>> & { operation: string; unavailable?: string[];
    candidateCount?: number; possibleFindingCount?: number; warnings?: string[]; omitted?: number;
    categories?: { label: string; amountMinor: number }[] })[];
}

export function AnalysisEvidence({ evidence }: { evidence: Evidence }) {
  const { period, previousPeriod, coverage } = evidence;
  return <section aria-label="Evidencia financiera">
    <h4>Importes calculados en este dispositivo</h4>
    <p>{period.startDate} – {period.endDate}{period.temporalStatus === 'open' ? ' · periodo abierto' : ''}</p>
    {previousPeriod && <p>Comparación con {previousPeriod.startDate} – {previousPeriod.endDate}</p>}
    <p>{coverage.nonTransferCount} movimientos · {coverage.excludedTransferCount} traspasos excluidos · {coverage.unconvertedCount} sin convertir. Cobertura sin verificar.</p>
    {evidence.metrics.map(item => <div key={item.operation}>
      {item.candidateCount !== undefined && <p>Posibles recurrencias en el periodo: {item.candidateCount}. El historial corto limita la detección.</p>}
      {item.possibleFindingCount !== undefined && <p>Indicios de duplicados o pequeños cargos repetidos: {item.possibleFindingCount}.</p>}
      {item.warnings?.map(warning => <p key={warning}>{warning}</p>)}
      {item.categories && <><h5>Gasto por categoría</h5>
        <ul>{item.categories.map((row, index) => <li key={index}>{row.label} · {formatMoney(row.amountMinor, evidence.currency)}</li>)}</ul>
        <p>Categorías omitidas: {item.omitted}</p></>}
      {item.unavailable ? <p>{item.operation === 'trend' ? 'Comparación' : 'Cálculo'} sin datos suficientes o con movimientos pendientes de conversión o clasificación.</p> :
        <dl>{(Object.keys(labels) as (keyof typeof labels)[]).map(key => {
          const value = item[key];
          return value === undefined ? null : <div key={key}><dt>{labels[key]}</dt><dd>{formatMoney(value, evidence.currency)}</dd></div>;
        })}</dl>}
    </div>)}
  </section>;
}
