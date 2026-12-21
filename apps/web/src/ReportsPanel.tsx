import { ReportHicp } from './ReportHicp.js';
import { lazy, Suspense } from 'react';
import { EmptyState, LoadingState } from './AsyncStates.js';
import { ReportCategoryCpi } from './ReportCategoryCpi.js';
import { hasReportedAmounts, reportComparison, reportOpenPeriodNotice } from './report-comparison.js';
import { SignedAmountBar } from './SignedAmountBar.js';
import { CategoryBars } from './CategoryBars.js';
import { formatCivilDate, formatMoney, getFinanceLocale } from './finance-format.js';
import type { ReportExportPanelProps } from './ReportExportPanel.js';
import './reports-editorial.css';

const ReportExportPanel = lazy(() => import('./ReportExportPanel.js').then((module) => ({ default: module.ReportExportPanel })));
type ReportSummary = ReportExportPanelProps['current'];

function reportWindow(period: ReportExportPanelProps['period']): string {
  return formatCivilDate(period.startDate) + ' a ' + formatCivilDate(period.endDate);
}

function SpendingChange({ current, previous }: { current: ReportSummary; previous: ReportSummary }) {
  if (!previous.expenseMinor) return <p className="report-comparison-note">Sin gasto en el periodo anterior: no hay un porcentaje de variación comparable.</p>;
  const percent = ((current.expenseMinor - previous.expenseMinor) / Math.abs(previous.expenseMinor)) * 100;
  const label = percent > 0 ? 'Aumentó' : percent < 0 ? 'Disminuyó' : 'No cambió';
  const maximumFractionDigits = 1;
  const formatter = new Intl.NumberFormat(getFinanceLocale(), { maximumFractionDigits });
  const displayed = formatter.format(Math.abs(percent));
  const renderedChange = displayed === formatter.format(0)
    ? ' menos del ' + formatter.format(10 ** -maximumFractionDigits) + ' %'
    : ' un ' + displayed + ' %';
  return <p className="report-comparison-note">Gasto frente al periodo anterior: <strong>{label}{percent ? renderedChange : ''}</strong>.</p>;
}

function ReportComparison({ current, previous, periodNotice }: { current: ReportSummary; previous: ReportSummary; periodNotice: string | null }) {
  const { notice, currentNote, previousNote } = reportComparison(current, previous);
  const displayAmount = (value: number, summary: ReportSummary) =>
    hasReportedAmounts(summary) ? formatMoney(value, summary.currency) : 'No disponible';
  const metrics = [
    { label: 'Ingresos', current: current.incomeMinor, previous: previous.incomeMinor },
    { label: 'Gastos', current: current.expenseMinor, previous: previous.expenseMinor },
    { label: 'Ahorro neto', current: current.savingsMinor, previous: previous.savingsMinor },
  ];
  return (
    <article className="panel report-comparison">
      <h3>Periodo actual y anterior</h3>
      {notice ? <p className="report-comparison-note">{notice}</p> : null}
      {currentNote ? <p className="report-comparison-note"><strong>Actual:</strong> {currentNote}</p> : null}
      {previousNote ? <p className="report-comparison-note"><strong>Anterior:</strong> {previousNote}</p> : null}
      {periodNotice ? <p className="form-alert">{periodNotice}</p> : null}
      {!notice ? <SpendingChange current={current} previous={previous} /> : null}
      {!notice ? <p className="report-comparison-note">Barras a la misma escala dentro de cada fila; los negativos quedan a la izquierda del cero.</p> : null}
      <dl className="report-comparison-rows">
        {metrics.map((metric) => {
          const delta = metric.current - metric.previous;
          return <div className="comparison-row" key={metric.label}>
            <dt>{metric.label}</dt>
            <dd><span>Actual:</span><strong>{displayAmount(metric.current, current)}</strong>{!notice ? <SignedAmountBar value={metric.current} values={[metric.current, metric.previous]} /> : null}</dd>
            <dd><span>Anterior:</span><strong>{displayAmount(metric.previous, previous)}</strong>{!notice ? <SignedAmountBar value={metric.previous} values={[metric.current, metric.previous]} tone="previous" /> : null}</dd>
            {!notice ? <dd><span>Diferencia:</span><strong>{delta > 0 ? '+' : ''}{formatMoney(delta, current.currency)}</strong></dd> : null}
          </div>;
        })}
      </dl>
    </article>
  );
}

export function ReportsPanel({ current, previous, period, comparisonPeriod, scopeLabel }: Omit<ReportExportPanelProps, 'current' | 'previous' | 'periodNotice'> & {
  current: ReportSummary | null; previous: ReportSummary | null; scopeLabel: string | undefined;
}) {
  const periodNotice = reportOpenPeriodNotice(period.endDate, comparisonPeriod.endDate);
  const scopesDiffer = current && previous && reportComparison(current, previous).reason === 'different-accounts';
  return (
    <section className="content-section reports-page" aria-labelledby="reports-heading">
      <div className="section-heading"><h2 id="reports-heading">Informes del periodo</h2></div>
      {current && previous ? <>
        <dl className="report-context">
          <div><dt>Periodo actual</dt><dd>{reportWindow(period)}</dd></div>
          <div><dt>Periodo anterior</dt><dd>{reportWindow(comparisonPeriod)}</dd></div>
          <div><dt>{scopesDiffer ? 'Cuentas del periodo actual' : 'Cuentas del análisis'}</dt><dd>{current.accountScope?.label ?? scopeLabel ?? 'Ámbito configurado'} · {current.currency}</dd></div>
        </dl>
        <nav className="reports-jump-links" aria-label="En esta página">
          <a href="#account-scope-heading">Cambiar cuentas del análisis</a><a href="#reports-export-heading">Ir a exportar</a>
        </nav>
        <ReportComparison current={current} previous={previous} periodNotice={periodNotice} />
        {current.warnings.length ? <section className="panel report-warnings" aria-labelledby="report-warnings-heading">
          <h3 id="report-warnings-heading">Avisos sobre los datos</h3><ul>{current.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </section> : null}
        <article className="panel report-distribution"><h3>Gasto por categoría</h3>
          <CategoryBars explore totals={current.expensesByCategory} currency={current.currency} periodLabel={reportWindow(period)} />
        </article>
        <ReportCategoryCpi key={JSON.stringify(current.accountScope?.accountIds ?? [])} />
        <ReportHicp />
        <details className="report-method"><summary>Cómo se comparan los periodos</summary>
          <p>Se compara el periodo elegido con el anterior del mismo tipo. Los traspasos internos no se suman como ingresos ni gastos. Si los periodos usan cuentas distintas, falta actividad registrada o falta alguna conversión, no se calcula la variación.</p>
        </details>
        <Suspense fallback={<LoadingState compact />}><ReportExportPanel current={current} previous={previous} period={period} comparisonPeriod={comparisonPeriod} periodNotice={periodNotice} /></Suspense>
      </> : <EmptyState title="No hay datos suficientes" body="El informe necesita un presupuesto configurado y datos devueltos por Actual Budget." />}
    </section>
  );
}
