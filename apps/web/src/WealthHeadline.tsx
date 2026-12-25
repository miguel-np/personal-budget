import type { ReactNode } from 'react';
import { FeedbackMessage } from './AsyncStates.js';
import { formatCivilDate } from './finance-format.js';
import { WealthBreakdown } from './WealthBreakdown.js';
import type { WealthSummary } from './wealth-types.js';

function money(amountMinor: number | null, currency: string): string {
  if (amountMinor === null) return 'No disponible';
  try { return new Intl.NumberFormat('es-ES', { style: 'currency', currency }).format(amountMinor / 100); }
  catch { return amountMinor.toLocaleString('es-ES') + ' unidades menores · ' + currency; }
}
function WealthHeadline({ summary }: { summary: WealthSummary | null }) {
  if (!summary) return <article className="panel"><h3>Patrimonio consolidado no disponible</h3><p>El cálculo necesita saldos clasificados y valoraciones externas vigentes que puedan convertirse a la divisa de análisis.</p></article>;
  return (
        <article className="panel wealth-summary" aria-labelledby="wealth-summary-heading">
          <div className="panel-heading"><div><h3 id="wealth-summary-heading" tabIndex={-1}>Patrimonio neto en {summary.currency}</h3><p className="wealth-coverage-date">Valorado a {formatCivilDate(summary.asOfDate)}</p></div><span className="status-chip">{summary.status === 'available' ? 'Cobertura completa' : 'Cobertura incompleta'}</span></div>
          <strong className="wealth-net-worth">{money(summary.netWorthMinor, summary.currency)}</strong>
          <WealthBreakdown summary={summary} format={money} />
          <p className="section-footnote">La liquidez se presenta separada del patrimonio: efectivo externo identificado {money(summary.liquidity.cashLikeExternalMinor, summary.currency)}. No se considera dinero disponible para gastar ni se infiere rentabilidad.</p>
          {summary.warnings.length ? <ul className="warning-list">{summary.warnings.map((item) => <li key={item}>{item}</li>)}</ul> : null}
        </article>
  );
}

export function WealthSummarySection({ loading, summaryUnavailable, wealthUnavailable, summary, retryAction }: {
  loading: boolean; summaryUnavailable: boolean; wealthUnavailable: boolean; summary: WealthSummary | null; retryAction: ReactNode;
}) {
  if (loading) return null;
  if (summaryUnavailable && !wealthUnavailable) {
    return <FeedbackMessage tone="error" title="No se ha podido consultar el patrimonio consolidado" action={retryAction}>El inventario y los justificantes siguen disponibles. Vuelve a consultar el cálculo sin modificar los datos.</FeedbackMessage>;
  }
  return <WealthHeadline summary={summary} />;
}
