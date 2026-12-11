import { useEffect, useMemo, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { formatCivilDate, formatMoney as sharedFormatMoney } from './finance-format.js';

type FindingType =
  | 'expense-change' | 'income-change' | 'budget-overspend' | 'pending-categorization'
  | 'commitment-upcoming' | 'recurring-candidate-upcoming' | 'goal-at-risk' | 'goal-progress' | 'financial-anomaly';
type NavigationTarget = '/reports' | '/movements' | '/budgets' | '/planning' | '/goals';
type FindingPriority = 'low' | 'medium' | 'high';
type CalendarSource = 'manual_commitment' | 'actual_transaction' | 'recurring_candidate';

interface Finding {
  readonly id: string;
  readonly type: FindingType;
  readonly title: string;
  readonly explanation: string;
  readonly period: { readonly startDate: string; readonly endDate: string };
  readonly priority: FindingPriority;
  readonly priorityReason: string;
  readonly impactMinor: number | null;
  readonly currency: string;
  readonly confidence: 'observed' | 'estimated' | 'candidate' | 'suggestion';
  readonly evidence: readonly { readonly label: string; readonly value: string | number; readonly source: string; readonly rule: string }[];
  readonly relatedTransactions?: readonly { readonly transactionId: string }[];
  readonly limitations: readonly string[];
  readonly reviewStatus: 'new' | 'reviewed' | 'expected' | 'dismissed' | 'snoozed';
  readonly navigationTarget: NavigationTarget;
}
interface FindingsPayload {
  readonly findings: readonly Finding[];
  readonly warnings: readonly string[];
}
interface CalendarItem {
  readonly id: string;
  readonly source: CalendarSource;
  readonly title: string;
  readonly date: string;
  readonly amountMinor: number;
  readonly direction: 'expense' | 'income';
  readonly currency: string;
  readonly notes?: string;
}
interface PlanningPayload {
  readonly asOfDate: string;
  readonly currency: string;
  readonly history: {
    readonly monthlyIncomeMinor: number;
    readonly monthlyExpenseMinor: number;
    readonly assumptions: readonly string[];
    readonly warnings: readonly string[];
  };
  readonly calendarItems: readonly CalendarItem[];
  readonly warnings: readonly string[];
}
interface ApiPayload<T> { readonly data?: T; readonly error?: { readonly message?: string }; }

const PRIORITY_LABEL: Record<FindingPriority, string> = { high: 'Atención alta', medium: 'Atención media', low: 'Para revisar' };
const CONFIDENCE_LABEL = {
  observed: 'Dato observado', estimated: 'Estimación', candidate: 'Candidato', suggestion: 'Sugerencia',
} as const;
const SOURCE_LABEL: Record<CalendarSource, string> = {
  manual_commitment: 'Compromiso registrado',
  actual_transaction: 'Movimiento ya registrado',
  recurring_candidate: 'Patrón pendiente de confirmar',
};

function money(amountMinor: number, currency: string): string {
  return sharedFormatMoney(amountMinor, currency);
}
function date(value: string): string { return formatCivilDate(value); }
function range(startDate: string, endDate: string): string {
  return startDate === endDate ? date(startDate) : date(startDate) + ' – ' + date(endDate);
}
function evidenceValue(value: string | number): string {
  return typeof value === 'number' ? new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 }).format(value) : value;
}
function navigationLabel(target: NavigationTarget): string {
  if (target === '/movements') return 'Ver movimientos';
  if (target === '/budgets') return 'Abrir presupuesto';
  if (target === '/planning') return 'Abrir planificación';
  if (target === '/goals') return 'Abrir objetivos';
  return 'Ver informe';
}

export function FinancialDecisionCenter({
  startDate, endDate, currency, reloadKey, onOpenFinding, onOpenMovement, onNavigate,
}: {
  readonly startDate: string;
  readonly endDate: string;
  readonly currency: string;
  readonly reloadKey: number;
  readonly onOpenFinding: (target: NavigationTarget, period: Finding['period'], transactionIds?: readonly string[]) => void;
  readonly onOpenMovement: (item: CalendarItem) => void;
  readonly onNavigate: (target: NavigationTarget | '/intelligence') => void;
}) {
  const [findings, setFindings] = useState<FindingsPayload | null>(null);
  const [planning, setPlanning] = useState<PlanningPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const intelligenceQuery = new URLSearchParams({ startDate, endDate, reviewStatus: 'new' });
    const fetchPlanning = async (query = ''): Promise<PlanningPayload> => {
      const response = await fetch('/api/v1/planning' + query, { signal: controller.signal, headers: { Accept: 'application/json' } });
      const payload = await response.json() as ApiPayload<PlanningPayload>;
      if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'No se han podido cargar las previsiones.');
      return payload.data;
    };
    void Promise.all([
      fetch('/api/v1/intelligence/findings?' + intelligenceQuery.toString(), { signal: controller.signal, headers: { Accept: 'application/json' } })
        .then(async (response) => {
          const payload = await response.json() as ApiPayload<FindingsPayload>;
          if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'No se han podido cargar los asuntos a revisar.');
          return payload.data;
        }),
      fetchPlanning().then(async (current) => {
        const nextMonth = new Date(current.asOfDate.slice(0, 7) + '-01T00:00:00.000Z');
        nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
        const next = await fetchPlanning('?month=' + nextMonth.toISOString().slice(0, 7));
        return {
          ...current,
          calendarItems: [...new Map([...current.calendarItems, ...next.calendarItems].map((item) => [item.id, item])).values()]
            .sort((left, right) => left.date.localeCompare(right.date)),
          warnings: [...new Set([...current.warnings, ...next.warnings])],
        };
      }),
    ]).then(([findingsResult, planningResult]) => {
      if (controller.signal.aborted) return;
      setFindings(findingsResult);
      setPlanning(planningResult);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setFindings(null);
        setPlanning(null);
        setError(cause instanceof Error ? cause.message : 'No se ha podido cargar el centro de decisiones.');
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [startDate, endDate, reloadKey]);

  const pendingFindings = useMemo(() => (findings?.findings ?? [])
    .filter((finding) => finding.reviewStatus === 'new')
    .sort((left, right) => ({ high: 0, medium: 1, low: 2 }[left.priority] - { high: 0, medium: 1, low: 2 }[right.priority]))
    .slice(0, 4), [findings]);
  const upcoming = useMemo(() => (planning?.calendarItems ?? [])
    .filter((item) => item.date > (planning?.asOfDate ?? '9999-12-31'))
    .slice(0, 4), [planning]);
  return (
    <section className="decision-center" aria-labelledby="decision-center-heading">
      <div className="section-heading decision-center-heading">
        <div><h2 id="decision-center-heading">Decide qué hacer ahora</h2><p>Prioridades y previsiones basadas en los análisis locales ya disponibles.</p></div>
        <span className="date-badge">{range(startDate, endDate)}</span>
      </div>
      {loading ? <LoadingState message="Reuniendo prioridades y previsiones…" compact /> : null}
      {error ? <FeedbackMessage tone="error" title="Centro de decisiones no disponible">{error} El resumen del periodo se mantiene arriba.</FeedbackMessage> : null}
      {!loading && !error ? <div className="decision-center-grid">
        <article className="panel decision-priorities" aria-labelledby="decision-priorities-heading">
          <div className="panel-heading"><div><h3 id="decision-priorities-heading">Asuntos que necesitan atención</h3><p className="panel-description">{pendingFindings.length} pendiente{pendingFindings.length === 1 ? '' : 's'} en el análisis actual.</p></div><button type="button" className="text-button" onClick={() => onNavigate('/intelligence')}>Ver todo</button></div>
          {pendingFindings.length === 0 ? <EmptyState title="No hay asuntos pendientes" body="Los análisis existentes no han encontrado señales nuevas para este periodo." /> : (
            <ul className="decision-list">
              {pendingFindings.map((finding) => <li className={'decision-item priority-' + finding.priority} key={finding.id}>
                <div className="decision-item-head"><span className="decision-priority">{PRIORITY_LABEL[finding.priority]}</span><span className="decision-confidence">{CONFIDENCE_LABEL[finding.confidence]}</span></div>
                <h4>{finding.title}</h4><p>{finding.explanation}</p>
                {finding.impactMinor !== null ? <strong className="decision-impact">Impacto: {money(finding.impactMinor, finding.currency || currency)}</strong> : null}
                <details className="decision-evidence"><summary>Ver evidencia y criterio</summary>
                  <ul>{finding.evidence.map((item, index) => <li key={index}><strong>{item.label}:</strong> {evidenceValue(item.value)}<span>Fuente: {item.source}. {item.rule}</span></li>)}</ul>
                  {finding.limitations.length ? <p>Limitaciones: {finding.limitations.join(' ')}</p> : null}
                </details>
                <button type="button" className="button secondary" onClick={() => onOpenFinding(
                  finding.navigationTarget, finding.period, finding.relatedTransactions?.map((transaction) => transaction.transactionId),
                )}>{finding.relatedTransactions?.length ? 'Ver ' + finding.relatedTransactions.length + ' movimientos señalados' : navigationLabel(finding.navigationTarget)}</button>
              </li>)}
            </ul>
          )}
          {findings?.warnings.length ? <p className="section-footnote">Cobertura del análisis: {findings.warnings.join(' ')}</p> : null}
        </article>

        <article className="panel decision-forecast" aria-labelledby="decision-forecast-heading">
          <div className="panel-heading"><div><h3 id="decision-forecast-heading">Próximos compromisos y previsión</h3><p className="panel-description">Agenda hasta el final del próximo mes y estimación mensual desde el historial compatible con tu ámbito.</p></div><button type="button" className="text-button" onClick={() => onNavigate('/planning')}>Planificar</button></div>
          {planning ? <>
            <div className="forecast-summary">
              <div><span>Ingreso mensual estimado</span><strong>{money(planning.history.monthlyIncomeMinor, planning.currency || currency)}</strong></div>
              <div><span>Gasto mensual estimado</span><strong>{money(planning.history.monthlyExpenseMinor, planning.currency || currency)}</strong></div>
            </div>
            {upcoming.length ? <ol className="commitment-list">{upcoming.map((item) => <li key={item.id}>
              <div><span className="commitment-date">{date(item.date)}</span><strong>{item.title}</strong><small>{SOURCE_LABEL[item.source]}</small></div>
              <div className={item.direction === 'expense' ? 'expense' : 'income'}><strong>{item.direction === 'expense' ? '−' : '+'}{money(item.amountMinor, item.currency || planning.currency || currency)}</strong>
                {item.source === 'actual_transaction' ? <button type="button" className="text-button" onClick={() => onOpenMovement(item)}>Ver movimiento</button> : <button type="button" className="text-button" onClick={() => onNavigate('/planning')}>Revisar</button>}</div>
            </li>)}</ol> : <EmptyState title="Sin vencimientos próximos" body="No hay compromisos, movimientos futuros o patrones candidatos en el periodo consultado." />}
            {planning.history.assumptions.length ? <details className="decision-evidence"><summary>Supuestos de la previsión</summary><ul>{planning.history.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul></details> : null}
            {[...planning.warnings, ...planning.history.warnings].length ? <p className="section-footnote">Limitaciones: {[...planning.warnings, ...planning.history.warnings].join(' ')}</p> : null}
          </> : null}
        </article>
      </div> : null}
    </section>
  );
}
