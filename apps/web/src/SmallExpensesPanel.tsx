import { useEffect, useRef, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { formatMinorAmount } from './export-utils.js';
import { formatCivilDate, formatMoney as sharedFormatMoney, getFinanceLocale } from './finance-format.js';
import { focusLinkedSmallExpenses } from './summary-expenses-link.js';

interface SmallExpenseTrendBucket {
  readonly period: string;
  readonly occurrenceCount: number;
  readonly grossAmountMinor: number;
  readonly refundAmountMinor: number;
  readonly netObservedAmountMinor: number;
}
interface SmallExpenseRecurrence {
  readonly occurrenceCount: number;
  readonly estimatedIntervalDays: number | null;
  readonly estimatedFrequency: string | null;
  readonly meanChargeMinor: number;
  readonly amountDeviationPercent: number;
  readonly intervalDeviationPercent: number | null;
  readonly cadenceChanged: boolean;
  readonly annualizedEstimateMinor: number | null;
  readonly annualizationRule: string | null;
  readonly reviewSuggested: boolean;
  readonly confidence: 'candidate_only';
  readonly warnings: readonly string[];
}
interface SmallExpenseGroup {
  readonly payeeLabel: string;
  readonly payeeVariants: readonly string[];
  readonly accountId: string;
  readonly accountName: string;
  readonly categoryId: string | null;
  readonly categoryName: string;
  readonly currencyCode: string;
  readonly thresholdMinor: number;
  readonly occurrenceCount: number;
  readonly grossAmountMinor: number;
  readonly refundCount: number;
  readonly refundAmountMinor: number;
  readonly netObservedAmountMinor: number;
  readonly firstDate: string;
  readonly lastDate: string;
  readonly weeklyEvolution: readonly SmallExpenseTrendBucket[];
  readonly monthlyEvolution: readonly SmallExpenseTrendBucket[];
  readonly annualEvolution: readonly SmallExpenseTrendBucket[];
  readonly recurrence: SmallExpenseRecurrence | null;
  readonly sourceTransactionCount: number;
  readonly sourceTransactionIdsTruncated: boolean;
  readonly warnings: readonly string[];
}
interface SmallExpenseReport {
  readonly period: { readonly startDate: string; readonly endDate: string };
  readonly thresholdMajor: number;
  readonly totalSmallExpenseGroups: number;
  readonly returnedGroups: number;
  readonly truncatedGroupCount: number;
  readonly groups: readonly SmallExpenseGroup[];
  readonly limitations: readonly string[];
}
export type SmallExpenseNavigationGroup = Pick<SmallExpenseGroup, 'accountId' | 'categoryId' | 'payeeLabel' | 'payeeVariants'>;


interface ApiPayload<T> {
  readonly data?: T;
  readonly error?: { readonly message?: string };
}
interface SmallExpensesPanelProps {
  readonly startDate: string;
  readonly endDate: string;
  readonly accountScopeKey: string;
  readonly accountScopeLabel: string;
  readonly reloadKey: number;
  readonly onOpenGroup: (group: SmallExpenseNavigationGroup) => void;
}
function money(amountMinor: number, currency: string): string {
  return sharedFormatMoney(amountMinor, currency);
}

function appliedThreshold(amountMinor: number, currency: string): string {
  const unknown = 'Umbral por cargo no disponible';
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !code || code === 'XXX') return unknown;
  try {
    const locale = getFinanceLocale();
    if (!new Intl.DisplayNames(locale, { type: 'currency', fallback: 'none' }).of(code)) return unknown;
    return 'Umbral aplicado por cargo: ' + formatMinorAmount(amountMinor, code, locale);
  } catch {
    return unknown;
  }
}
export function SmallExpensesPanel({
  startDate, endDate, accountScopeKey, accountScopeLabel, reloadKey, onOpenGroup,
}: SmallExpensesPanelProps) {
  const [report, setReport] = useState<SmallExpenseReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (heading.current) focusLinkedSmallExpenses(heading.current, startDate, endDate);
  }, [startDate, endDate]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setReport(null);
    setError('');
    const query = new URLSearchParams({ startDate, endDate });
    void fetch('/api/v1/insights/small-expenses?' + query.toString(), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).then(async (response) => {
      const payload = await response.json().catch(() => ({})) as ApiPayload<SmallExpenseReport>;
      if (!response.ok || !payload.data) {
        throw new Error(payload.error?.message ?? 'No se ha podido analizar la acumulación de pequeños gastos.');
      }
      if (!controller.signal.aborted) setReport(payload.data);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setReport(null);
        setError(cause instanceof Error ? cause.message : 'No se ha podido analizar la acumulación de pequeños gastos.');
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [accountScopeKey, endDate, reloadKey, startDate]);
  return (
    <article className="panel small-expenses-panel" aria-labelledby="small-expenses-heading">
      <div className="panel-heading">
        <div><p className="eyebrow">GASTO DE PEQUEÑO IMPORTE</p><h3 id="small-expenses-heading" tabIndex={-1} ref={heading}>Pequeños gastos que se acumulan</h3></div>
        <span className="muted-label">Umbral por cargo: ≤ 5 unidades principales</span>
      </div>
      <p className="signal-note">Del {formatCivilDate(startDate)} al {formatCivilDate(endDate)} · {accountScopeLabel}.</p>
      <p className="signal-note">Agrupación por beneficiario, cuenta, categoría y divisa nativa. El gasto observado, los posibles reembolsos y las estimaciones recurrentes se mantienen separados; no se suman divisas incompatibles.</p>
      {loading ? <LoadingState message="Analizando los movimientos del periodo…" compact /> : null}
      {error ? <FeedbackMessage tone="error" title="Análisis no disponible">{error}</FeedbackMessage> : null}
      {!loading && !error && report?.groups.length === 0 ? (
        <EmptyState title="No se han detectado pequeños gastos agrupables" body="No hay cargos que cumplan el umbral por divisa en el periodo y ámbito seleccionados. Los movimientos con divisa desconocida no se comparan." />
      ) : null}
      {!loading && !error && report && report.groups.length > 0 ? (
        <div className="comparison-rows">
          {report.groups.map((group) => (
            <div className="comparison-row" key={[group.accountId, group.categoryId ?? '', group.currencyCode, group.payeeLabel].join('|')}>
              <div>
                <span>{group.payeeVariants[0] ?? group.payeeLabel}</span>
                <strong>{money(group.grossAmountMinor, group.currencyCode)}</strong>
              </div>
              <div className="comparison-meta">
                <span>{group.occurrenceCount} cargos · {group.accountName} · {group.categoryName} · {group.currencyCode} · {group.firstDate} — {group.lastDate}</span>
                <span>Bruto observado: {money(group.grossAmountMinor, group.currencyCode)} · Posibles reembolsos: {money(group.refundAmountMinor, group.currencyCode)} · Neto observado: {money(group.netObservedAmountMinor, group.currencyCode)}</span>
                <span>{appliedThreshold(group.thresholdMinor, group.currencyCode)}. Movimientos fuente: {group.sourceTransactionCount}{group.sourceTransactionIdsTruncated ? ' (la respuesta limita los identificadores a 25)' : ''}.</span>
                {group.recurrence ? (
                  <>
                    <span>Candidato estadístico, no confirmado: {group.recurrence.occurrenceCount} cargos · {group.recurrence.estimatedFrequency ?? 'frecuencia irregular'}.</span>
                    {group.recurrence.annualizedEstimateMinor !== null
                      ? <span>Coste anual estimado (no observado): {money(group.recurrence.annualizedEstimateMinor, group.currencyCode)}. Regla: importe medio × 365 / intervalo estimado en días.</span>
                      : <span>No se estima un coste anual: la cadencia o la variación de importes no ofrece evidencia suficiente.</span>}
                    {group.recurrence.reviewSuggested ? <span className="warning-text">Revisión manual sugerida: la cadencia ha cambiado o no se observa un cargo dentro del margen esperado.</span> : null}
                  </>
                ) : <span>No hay evidencia suficiente para identificar una recurrencia estable.</span>}
                <details>
                  <summary>Ver evolución semanal, mensual y anual</summary>
                  <p className="section-footnote">Semanal: {group.weeklyEvolution.slice(-4).map((bucket) => bucket.period + ' ' + money(bucket.grossAmountMinor, group.currencyCode)).join(' · ') || 'Sin datos'}.</p>
                  <p className="section-footnote">Mensual: {group.monthlyEvolution.slice(-6).map((bucket) => bucket.period + ' ' + money(bucket.grossAmountMinor, group.currencyCode)).join(' · ') || 'Sin datos'}.</p>
                  <p className="section-footnote">Anual: {group.annualEvolution.map((bucket) => bucket.period + ' ' + money(bucket.grossAmountMinor, group.currencyCode)).join(' · ') || 'Sin datos'}.</p>
                  {group.warnings.map((warning) => <p className="warning-text" key={warning}>{warning}</p>)}
                </details>
                <div className="button-row">
                  <button className="button secondary" type="button" onClick={() => onOpenGroup(group)}>
                    Ver movimientos relacionados ({group.sourceTransactionCount})
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {report && report.truncatedGroupCount > 0
        ? <p className="signal-note">Se muestran {report.returnedGroups} de {report.totalSmallExpenseGroups} grupos. Acota el periodo o la cuenta para ver otros grupos.</p>
        : null}
      {report ? <details><summary>Alcance y limitaciones del análisis</summary>
        {report.limitations.map((limitation) => <p className="section-footnote" key={limitation}>{limitation}</p>)}
      </details> : null}
    </article>
  );
}
