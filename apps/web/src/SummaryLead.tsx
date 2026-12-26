import { formatMoney, isCivilDate, localIsoDate } from './finance-format.js';
import { useRef, type MouseEvent } from 'react';
import type { Summary, SummaryEmptyScope } from './summary-response.js';
import { reviewDestination } from './review-navigation.js';
import type { PeriodMode } from './PeriodPanel.js';

interface SummaryLeadProps {
  readonly summary: Summary;
  readonly emptyScope: SummaryEmptyScope | null;
  readonly onNavigate: (event: MouseEvent<HTMLAnchorElement>, target: string) => void;
  readonly currency: string;
  readonly locale: string;
  readonly mode: PeriodMode;
  readonly scopeLabel: string;
  readonly firstSummaryScope: SummaryEmptyScope | null;
  readonly onDismissWelcome: () => void;
}

function publicPeriod(start: string, end: string, locale: string, mode: PeriodMode): string {
  const first = new Date(start + 'T12:00:00Z');
  const last = new Date(end + 'T12:00:00Z');
  if (mode === 'year') return start.slice(0, 4);
  if (mode === 'month') return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  return start === end ? format.format(first) : format.formatRange(first, last);
}

function summaryOutcome(convertedCount: number, savingsMinor: number, currency: string) {
  if (convertedCount <= 0) return 'Sin movimientos consolidados';
  if (savingsMinor === 0) return 'Ingresos y gastos incluidos coinciden';
  const label = savingsMinor > 0 ? 'Ahorro neto registrado: ' : 'Diferencia registrada: ';
  return <>{label}<strong className={savingsMinor > 0 ? 'summary-outcome-positive' : 'summary-outcome-negative'}>{formatMoney(savingsMinor, currency)}</strong></>;
}

function includesCurrentDay(start: string, end: string): boolean {
  const today = localIsoDate();
  return isCivilDate(start) && isCivilDate(end) && start <= today && today <= end;
}

function conversionNote(hasMissingConversions: boolean, convertedCount: number): string {
  if (!hasMissingConversions) return '';
  return convertedCount > 0
    ? 'Importes parciales: no incluyen movimientos sin convertir.'
    : 'No se incluyen los movimientos sin conversión.';
}

function matchesReportScope(summary: Summary, scope: SummaryLeadProps['emptyScope']): boolean {
  const reported = summary.accountScope;
  if (!scope?.accounts.length || !Array.isArray(reported?.accountIds) || reported.mode !== scope.mode) return false;
  const active = new Set(scope.accounts.map(({ id }) => id));
  const included = summary.coverage?.accounts;
  return reported.accountIds.length === active.size && new Set(reported.accountIds).size === active.size &&
    reported.accountIds.every((id) => active.has(id)) &&
    included?.includedCount === active.size && included.unknownCurrencyCount === 0;
}

function isObservedEmpty(summary: Summary, scope: SummaryLeadProps['emptyScope']): boolean {
  const observed = summary.coverage?.transactions;
  return matchesReportScope(summary, scope) && observed?.observedCount === 0 && observed.unconvertedCount === 0 &&
    observed.excludedTransferCount === 0 && summary.transactionCount === 0 &&
    summary.unconvertedTransactionCount === 0 && summary.excludedTransferCount === 0;
}

function SummaryGuide({ summary, emptyScope, firstSummaryScope, offerNextAction, onNavigate, onDismissWelcome }:
  Pick<SummaryLeadProps, 'summary' | 'emptyScope' | 'firstSummaryScope' | 'onNavigate' | 'onDismissWelcome'> & {
    readonly offerNextAction: boolean;
  }) {
  const matchesWelcome = matchesReportScope(summary, firstSummaryScope) && matchesReportScope(summary, emptyScope);
  const suggestReview = matchesWelcome && summary.transactionCount > 0 && summary.unconvertedTransactionCount === 0
    && summary.coverage?.transactions.unconvertedCount === 0;
  const showWelcome = matchesWelcome && (offerNextAction || suggestReview);
  if (!showWelcome && !offerNextAction) return null;
  return (
    <div className="summary-lead-empty">
      {showWelcome ? <p><strong>Configuración guardada.</strong>{suggestReview ? ' Puedes revisar los avisos del periodo sin modificar tus movimientos.' : null}</p> : null}
      {offerNextAction ? <p>Puedes añadir un movimiento o importar un extracto de tu banco.</p> : null}
      <div className="button-row summary-guide-actions">
        {offerNextAction ? <a className="button secondary" href="/movements" onClick={(event) => onNavigate(event, '/movements')}>Ir a Movimientos</a> : null}
        {suggestReview ? <a className="button secondary" href="#decision-priorities-heading">Ver qué merece atención</a> : null}
        {showWelcome ? <button className="text-button summary-guide-dismiss" type="button" onClick={onDismissWelcome}>Cerrar bienvenida</button> : null}
      </div>
    </div>
  );
}

function CoverageLink({ count }: { count: number }) {
  if (count <= 0) return null;
  return <div className="summary-lead-meta">
    <a href="#summary-coverage-heading">Ver cobertura · {count} {count === 1 ? 'movimiento' : 'movimientos'} sin conversión</a>
  </div>;
}

export function SummaryLead({ summary, currency, locale, mode, scopeLabel, emptyScope, firstSummaryScope, onDismissWelcome, onNavigate }: SummaryLeadProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const period = publicPeriod(summary.startDate, summary.endDate, locale, mode);
  const convertedCount = summary.transactionCount - summary.unconvertedTransactionCount;
  const empty = isObservedEmpty(summary, emptyScope);
  const offerNextAction = empty && isCivilDate(summary.startDate) && summary.startDate <= localIsoDate();
  const outcome = empty ? 'No se encontraron movimientos en las cuentas incluidas' : summaryOutcome(convertedCount, summary.savingsMinor, currency);
  const partial = summary.unconvertedTransactionCount > 0;
  const coverage = conversionNote(partial, convertedCount);
  const current = includesCurrentDay(summary.startDate, summary.endDate);
  const rateLabel = partial ? 'Tasa de ahorro sobre importes incluidos' : 'Tasa de ahorro';
  const rate = summary.savingsRatePercent === null ? null
    : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(summary.savingsRatePercent / 100);
  const spendShare = convertedCount > 0 && !partial &&
    summary.incomeMinor > 0 && summary.expenseMinor >= 0 && summary.savingsMinor >= 0 &&
    summary.expenseMinor + summary.savingsMinor === summary.incomeMinor
    ? summary.expenseMinor / summary.incomeMinor * 100 : null;
  const review = reviewDestination(summary.startDate, summary.endDate, localIsoDate());
  const displayedMoney = (value: number) => convertedCount > 0 ? formatMoney(value, currency) : 'Sin datos';
  return (
    <article className="summary-lead" aria-labelledby="overview-heading">
      <div className="summary-lead-meta"><h2 id="overview-heading" ref={headingRef} tabIndex={-1}>Balance del periodo</h2><a href="#account-scope-heading">{scopeLabel}<span className="sr-only">. Cambiar cuentas incluidas</span></a></div>
      {coverage && <p className="summary-lead-coverage">{coverage}</p>}
      <p className="summary-lead-outcome">{outcome}</p>
      <p className="summary-lead-period"><span lang={locale === 'en-GB' && mode !== 'year' ? locale : undefined}>{period}</span>{current && ' · Periodo en curso'}{rate === null || convertedCount <= 0 ? null :
        <> · {rateLabel}: <strong>{rate}</strong></>}</p>
      <div className="summary-lead-meta">
        <a href={review.href} onClick={(event) => onNavigate(event, review.href)}>{review.text}</a>
      </div>
      <CoverageLink count={summary.unconvertedTransactionCount} />
      <SummaryGuide summary={summary} emptyScope={emptyScope} firstSummaryScope={firstSummaryScope}
        offerNextAction={offerNextAction} onNavigate={onNavigate} onDismissWelcome={() => {
          headingRef.current?.focus();
          onDismissWelcome();
        }} />
      {spendShare === null ? null : <div className="summary-lead-allocation" aria-hidden="true">
        <span className="summary-lead-spent" style={{ flexBasis: spendShare + '%' }} />
        <span className="summary-lead-saved" />
      </div>}
      <dl className="summary-lead-flow">
        <div><dt>Ingresos</dt><dd>{displayedMoney(summary.incomeMinor)}</dd></div>
        <div><dt>Gastos</dt><dd>{displayedMoney(summary.expenseMinor)}</dd></div>
        <div><dt>Ahorro neto</dt><dd>{displayedMoney(summary.savingsMinor)}</dd></div>
      </dl>
    </article>
  );
}
