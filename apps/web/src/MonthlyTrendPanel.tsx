import { useId, type KeyboardEvent } from 'react';
import { EmptyState, LoadingState } from './AsyncStates.js';
import { formatMoney } from './finance-format.js';
import type { Summary } from './summary-response.js';

function scrollTrendByArrow(event: KeyboardEvent<HTMLDivElement>): void {
  const region = event.currentTarget;
  if (event.target !== region || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      region.scrollWidth <= region.clientWidth || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
  // A native animated arrow scroll can finish after Tab and undo the sticky-column focus reveal.
  event.preventDefault();
  region.scrollBy({ left: event.key === 'ArrowRight' ? 40 : -40, behavior: 'instant' });
}

function revealFocusedTrend(button: HTMLButtonElement): void {
  // Native focus scrolling does not account for the sticky month column.
  requestAnimationFrame(() => {
    if (document.activeElement !== button || !button.matches(':focus-visible')) return;
    const region = button.closest<HTMLElement>('.trend-table-wrap');
    const month = button.closest('tr')?.querySelector('th[scope="row"]');
    if (!region || !month || region.scrollWidth <= region.clientWidth) return;
    const bounds = region.getBoundingClientRect();
    const control = button.getBoundingClientRect();
    const left = Math.max(bounds.left, month.getBoundingClientRect().right) + 4;
    const right = bounds.right - 4;
    const delta = control.left < left ? control.left - left : control.right > right ? control.right - right : 0;
    if (delta !== 0) region.scrollBy({ left: delta, behavior: 'instant' });
  });
}


export function MonthlyTrendPanel({ points, currency, loading, error }: { points: readonly { month: string; summary: Summary }[]; currency: string; loading: boolean; error: string }) {
  const id = useId();
  const maxValue = Math.max(1, ...points.flatMap((point) => [
    Math.max(0, point.summary.incomeMinor),
    Math.max(0, point.summary.expenseMinor),
  ]));
  return (
    <article className="panel monthly-trend-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">HISTÓRICO</p><h3>Tendencia mensual de ingresos, gastos y ahorro</h3></div>
        <span className="muted-label">{points.length ? points.length + ' meses' : 'Sin datos'}</span>
      </div>
      {loading && points.length === 0 ? <LoadingState /> : null}
      {error ? <p className="form-alert error" role="alert">{error}</p> : null}
      {!loading && !error && points.length === 0 ? <EmptyState title="Tendencia no disponible" body="No hay meses para comparar en este momento." /> : null}
      {points.length ? <p className="setting-hint trend-interaction-hint">Pulsa una gráfica o desliza la tabla para ver los importes.</p> : null}
      {points.length ? (
        <div className="trend-table-wrap" role="region" aria-label="Tabla de tendencia mensual; desplázate horizontalmente para ver todas las columnas" tabIndex={0} onKeyDown={scrollTrendByArrow}>
          <table className="trend-table">
            <caption className="sr-only">Tendencia mensual de ingresos, gastos y ahorro</caption>
            <thead><tr><th scope="col">Mes</th><th scope="col">Comparación visual</th><th scope="col">Ingresos</th><th scope="col">Gastos</th><th scope="col">Ahorro neto</th></tr></thead>
            <tbody>{points.map((point) => {
              const label = new Intl.DateTimeFormat('es-ES', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(point.month + '-01T00:00:00.000Z'));
              const income = Math.max(0, point.summary.incomeMinor);
              const expense = Math.max(0, point.summary.expenseMinor);
              return (
                <tr key={point.month}>
                  <th scope="row">{label}</th>
                  <td>
                    <button className="trend-trigger" type="button" aria-label={'Ver importes de ' + label} popoverTarget={id + point.month} onFocus={(event) => revealFocusedTrend(event.currentTarget)}>
                      <span className="trend-bars" role="img" aria-label={point.month + ': ingresos ' + formatMoney(income, currency) + ', gastos ' + formatMoney(expense, currency) + ', ahorro ' + formatMoney(point.summary.savingsMinor, currency)}>
                        <span className="trend-label">I</span><span className="trend-track"><span className="income" style={{ width: income / maxValue * 100 + '%' }} /></span>
                        <span className="trend-label">G</span><span className="trend-track"><span className="expense" style={{ width: expense / maxValue * 100 + '%' }} /></span>
                        <span className="trend-label">A</span><span className="trend-track"><span className={point.summary.savingsMinor < 0 ? 'expense' : 'income'} style={{ width: Math.min(100, Math.abs(point.summary.savingsMinor) / maxValue * 100) + '%' }} /></span>
                      </span>
                    </button>
                    <div className="trend-tooltip" id={id + point.month} popover="auto">
                      <strong>{label}</strong>
                      <span>Ingresos <b>{formatMoney(point.summary.incomeMinor, currency)}</b></span>
                      <span>Gastos <b>{formatMoney(point.summary.expenseMinor, currency)}</b></span>
                      <span>Ahorro <b>{formatMoney(point.summary.savingsMinor, currency)}</b></span>
                    </div>
                  </td>
                  <td className="trend-number income-text">{formatMoney(point.summary.incomeMinor, currency)}</td>
                  <td className="trend-number expense-text">{formatMoney(point.summary.expenseMinor, currency)}</td>
                  <td className={'trend-number ' + (point.summary.savingsMinor < 0 ? 'expense-text' : 'income-text')}>{formatMoney(point.summary.savingsMinor, currency)}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      ) : null}
      <p className="section-footnote">Los traspasos internos se excluyen del resumen; no se mezclan importes de divisas distintas.</p>
    </article>
  );
}
