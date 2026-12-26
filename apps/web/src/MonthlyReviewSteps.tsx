import { formatMoney } from './finance-format.js';

interface MonthlyReviewStepsProps {
  period: { periodType: 'weekly' | 'monthly'; complete: boolean };
  summary: { currency: string; uncategorizedOutflowMinor: number; unconvertedTransactionCount: number };
  disabled: boolean;
  onOpenUncategorized: () => void;
  onCompare: () => void;
}

export function MonthlyReviewSteps({ period, summary, disabled, onOpenUncategorized, onCompare }: MonthlyReviewStepsProps) {
  if (period.periodType !== 'monthly') return null;
  const unconverted = summary.unconvertedTransactionCount;
  return <section className="panel periodic-review-overview monthly-review-steps" aria-labelledby="monthly-review-steps">
    <h3 id="monthly-review-steps">Pasos para revisar el mes</h3>
    <p className="setting-hint">{period.complete ? 'Mes finalizado. Comprueba los pendientes antes de dar por revisadas las cifras.'
      : 'Mes en curso. Puedes avanzar la revisión y repetirla al final del mes.'}</p>
    <ol>
      <li>
        <strong>Revisa los movimientos sin categoría</strong>
        <p>{summary.uncategorizedOutflowMinor > 0
          ? 'Salidas sin categoría incluidas en el cálculo: ' + formatMoney(summary.uncategorizedOutflowMinor, summary.currency) + '.'
          : 'Consulta los movimientos sin categoría del periodo.'}</p>
        <button type="button" className="button secondary" disabled={disabled} onClick={onOpenUncategorized}>Ver movimientos sin categoría</button>
      </li>
      <li>
        <strong>Comprueba las conversiones</strong>
        <p>{unconverted > 0 ? 'Movimientos excluidos por falta de conversión: ' + unconverted + '.' : 'El cálculo no señala movimientos sin conversión.'}</p>
        {unconverted > 0 ? <a href="#review-financial-summary">Ver cobertura del mes</a> : null}
      </li>
      <li>
        <strong>Compara con el periodo anterior</strong>
        <p>Consulta ingresos, gastos y ahorro con el periodo equivalente.</p>
        <button type="button" className="button secondary" disabled={disabled} onClick={onCompare}>Abrir informe del periodo</button>
      </li>
    </ol>
  </section>;
}
