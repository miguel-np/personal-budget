import { formatMoney } from './finance-format.js';
import type { PeriodMode } from './PeriodPanel.js';

interface SummaryLeadProps {
  readonly summary: {
    readonly startDate: string;
    readonly endDate: string;
    readonly incomeMinor: number;
    readonly expenseMinor: number;
    readonly savingsMinor: number;
    readonly savingsRatePercent: number | null;
    readonly transactionCount: number;
    readonly unconvertedTransactionCount: number;
  };
  readonly currency: string;
  readonly locale: string;
  readonly mode: PeriodMode;
  readonly scopeLabel: string;
}

function publicPeriod(start: string, end: string, locale: string, mode: PeriodMode): string {
  const first = new Date(start + 'T12:00:00Z');
  const last = new Date(end + 'T12:00:00Z');
  if (mode === 'year') return start.slice(0, 4);
  if (mode === 'month') return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  return start === end ? format.format(first) : format.formatRange(first, last);
}

function FlowIcon({ kind }: { kind: 'in' | 'out' | 'net' }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'in' ? <path d="M17 7 7 17m0-7v7h7" /> : kind === 'out' ? <path d="M7 17 17 7m-7 0h7v7" /> : <path d="M5 10h14M5 14h14" />}
  </svg>;
}

export function SummaryLead({ summary, currency, locale, mode, scopeLabel }: SummaryLeadProps) {
  const period = publicPeriod(summary.startDate, summary.endDate, locale, mode);
  const convertedCount = summary.transactionCount - summary.unconvertedTransactionCount;
  const amount = formatMoney(Math.abs(summary.savingsMinor), currency);
  const outcome = convertedCount <= 0 ? 'Sin movimientos consolidados'
    : summary.savingsMinor > 0 ? 'Ahorraste ' + amount
      : summary.savingsMinor < 0 ? 'Gastaste ' + amount + ' más de lo que ingresaste' : 'Ingresos y gastos equilibrados';
  const rate = summary.savingsRatePercent === null ? null
    : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(summary.savingsRatePercent / 100);
  const spendShare = convertedCount > 0 && summary.unconvertedTransactionCount === 0 &&
    summary.incomeMinor > 0 && summary.expenseMinor >= 0 && summary.savingsMinor >= 0 &&
    summary.expenseMinor + summary.savingsMinor === summary.incomeMinor
    ? summary.expenseMinor / summary.incomeMinor * 100 : null;
  const displayedMoney = (value: number) => convertedCount > 0 ? formatMoney(value, currency) : 'Sin datos';
  return (
    <article className="summary-lead" aria-labelledby="overview-heading">
      <div className="summary-lead-meta"><h2 id="overview-heading">Balance del periodo</h2><a href="#account-scope-heading">{scopeLabel}<span className="sr-only">. Cambiar cuentas incluidas</span></a></div>
      <p className="summary-lead-outcome">{outcome}</p>
      <p className="summary-lead-period">{period}{rate === null || convertedCount <= 0 ? null : <> · Tasa de ahorro: <strong>{rate}</strong></>}</p>
      {summary.unconvertedTransactionCount > 0 ? <p className="summary-lead-coverage">No se incluyen los movimientos sin conversión.</p> : null}
      {spendShare === null ? null : <div className="summary-lead-allocation" aria-hidden="true">
        <span className="summary-lead-spent" style={{ flexBasis: spendShare + '%' }} />
        <span className="summary-lead-saved" />
      </div>}
      <dl className="summary-lead-flow">
        <div><dt><FlowIcon kind="in" /> Ingresos</dt><dd>{displayedMoney(summary.incomeMinor)}</dd></div>
        <div><dt><FlowIcon kind="out" /> Gastos</dt><dd>{displayedMoney(summary.expenseMinor)}</dd></div>
        <div><dt><FlowIcon kind="net" /> Ahorro neto</dt><dd>{displayedMoney(summary.savingsMinor)}</dd></div>
      </dl>
    </article>
  );
}
