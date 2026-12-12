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
  readonly accountScope: { readonly label: string };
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
  const [findingsLoading, setFindingsLoading] = useState(true);
  const [planningLoading, setPlanningLoading] = useState(true);
  const [findingsError, setFindingsError] = useState('');
  const [planningError, setPlanningError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const intelligenceQuery = new URLSearchParams({ startDate, endDate, reviewStatus: 'new' });
    setFindings(null);
    setPlanning(null);
    setFindingsLoading(true);
    setPlanningLoading(true);
    setFindingsError('');
    setPlanningError('');

    const fetchFindings = async (): Promise<FindingsPayload> => {
      const response = await fetch('/api/v1/intelligence/findings?' + intelligenceQuery.toString(), {
        signal: controller.signal, headers: { Accept: 'application/json' },
      });
      const payload = await response.json() as ApiPayload<FindingsPayload>;
      if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'No se han podido cargar los asuntos a revisar.');
      return payload.data;
    };
    const fetchPlanning = async (query = ''): Promise<PlanningPayload> => {
      const response = await fetch('/api/v1/planning' + query, {
        signal: controller.signal, headers: { Accept: 'application/json' },
      });
      const payload = await response.json() as ApiPayload<PlanningPayload>;
      if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'No se han podido cargar las previsiones.');
      return payload.data;
    };
    const fetchPlanningCalendar = async (): Promise<PlanningPayload> => {
      const current = await fetchPlanning();
      const nextMonth = new Date(current.asOfDate.slice(0, 7) + '-01T00:00:00.000Z');
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
      try {
        const next = await fetchPlanning('?month=' + nextMonth.toISOString().slice(0, 7));
        return {
          ...current,
          calendarItems: [...new Map([...current.calendarItems, ...next.calendarItems].map((item) => [item.id, item])).values()]
            .sort((left, right) => left.date.localeCompare(right.date)),
          warnings: [...new Set([...current.warnings, ...next.warnings])],
        };
      } catch (cause: unknown) {
        if (controller.signal.aborted) throw cause;
        return {
          ...current,
          warnings: [...new Set([...current.warnings, 'No se pudo cargar el mes siguiente; la agenda muestra solo los datos disponibles.'])],
        };
      }
    };

    void fetchFindings()
      .then((result) => { if (!controller.signal.aborted) setFindings(result); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setFindingsError(cause instanceof Error ? cause.message : 'No se han podido cargar los asuntos a revisar.');
      })
      .finally(() => { if (!controller.signal.aborted) setFindingsLoading(false); });
    void fetchPlanningCalendar()
      .then((result) => { if (!controller.signal.aborted) setPlanning(result); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setPlanningError(cause instanceof Error ? cause.message : 'No se han podido cargar las previsiones.');
      })
      .finally(() => { if (!controller.signal.aborted) setPlanningLoading(false); });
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
      <div className="decision-center-grid">
        <article className="panel decision-priorities" aria-labelledby="decision-priorities-heading">
          <div className="panel-heading"><div><h3 id="decision-priorities-heading">Asuntos que necesitan atención</h3><p className="panel-description">Mostramos hasta cuatro asuntos prioritarios; el resto está disponible en inteligencia financiera.</p></div><button type="button" className="text-button" onClick={() => onNavigate('/intelligence')}>Ver todo</button></div>
          {findingsLoading ? <LoadingState message="Cargando asuntos a revisar…" compact /> : null}
          {findingsError ? <FeedbackMessage tone="error" title="Asuntos a revisar no disponibles">{findingsError} La planificación y el resto de Inicio siguen disponibles.</FeedbackMessage> : null}
          {!findingsLoading && !findingsError && findings ? <>
            {pendingFindings.length === 0 ? <EmptyState title="No hay asuntos pendientes" body="Los análisis disponibles no han encontrado señales nuevas para este periodo. Esto no demuestra que no existan otros problemas." /> : (
              <ul className="decision-list">
                {pendingFindings.map((finding) => <li className={'decision-item priority-' + finding.priority} key={finding.id}>
                  <div className="decision-item-head"><span className="decision-priority">{PRIORITY_LABEL[finding.priority]}</span><span className="decision-confidence">{CONFIDENCE_LABEL[finding.confidence]}</span></div>
                  <h4>{finding.title}</h4><p>{finding.explanation}</p>
                  <p className="decision-item-context"><strong>Periodo:</strong> {range(finding.period.startDate, finding.period.endDate)} <span aria-hidden="true">·</span> <strong>Ámbito:</strong> {finding.accountScope.label}</p>
                  <p className="decision-priority-reason"><strong>Motivo de prioridad:</strong> {finding.priorityReason}</p>
                  {finding.impactMinor !== null ? <div className="decision-impact"><span>Importe asociado a la señal</span><strong>{money(finding.impactMinor, finding.currency || currency)}</strong></div> : null}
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
            {findings.warnings.length ? <FeedbackMessage tone="warning" title="Cobertura parcial del análisis">{findings.warnings.join(' ')}</FeedbackMessage> : null}
          </> : null}
        </article>

        <article className="panel decision-forecast" aria-labelledby="decision-forecast-heading">
          <div className="panel-heading"><div><h3 id="decision-forecast-heading">Próximos compromisos y previsión</h3><p className="panel-description">Compromisos, movimientos futuros y patrones candidatos disponibles hasta el final del próximo mes.</p></div><button type="button" className="text-button" onClick={() => onNavigate('/planning')}>Planificar</button></div>
          {planningLoading ? <LoadingState message="Cargando compromisos y estimaciones…" compact /> : null}
          {planningError ? <FeedbackMessage tone="error" title="Planificación no disponible">{planningError} Los hallazgos y el resto de Inicio siguen disponibles.</FeedbackMessage> : null}
          {planning ? <>
            <div className="forecast-summary">
              <div><span>Ingreso mensual estimado</span><strong>{money(planning.history.monthlyIncomeMinor, planning.currency || currency)}</strong></div>
              <div><span>Gasto mensual estimado</span><strong>{money(planning.history.monthlyExpenseMinor, planning.currency || currency)}</strong></div>
            </div>
            <p className="decision-forecast-note">Estas cifras mensuales son estimaciones derivadas del historial compatible y sus supuestos. No representan dinero disponible ni garantizan ingresos o cargos futuros.</p>
            {upcoming.length ? <ol className="commitment-list">{upcoming.map((item) => <li key={item.id}>
              <div><span className="commitment-date">{date(item.date)}</span><strong>{item.title}</strong><small>{SOURCE_LABEL[item.source]}</small></div>
              <div className={item.direction === 'expense' ? 'expense' : 'income'}><strong>{item.direction === 'expense' ? '−' : '+'}{money(item.amountMinor, item.currency || planning.currency || currency)}</strong>
                {item.source === 'actual_transaction' ? <button type="button" className="text-button" onClick={() => onOpenMovement(item)}>Ver movimiento</button> : <button type="button" className="text-button" onClick={() => onNavigate('/planning')}>Revisar</button>}</div>
            </li>)}</ol> : <EmptyState title="Sin vencimientos próximos" body="No hay compromisos, movimientos futuros o patrones candidatos en el periodo consultado." />}
            {planning.history.assumptions.length ? <details className="decision-evidence"><summary>Supuestos de la previsión</summary><ul>{planning.history.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul></details> : null}
            {[...planning.warnings, ...planning.history.warnings].length ? <FeedbackMessage tone="warning" title="Limitaciones de la previsión">{[...planning.warnings, ...planning.history.warnings].join(' ')}</FeedbackMessage> : null}
          </> : null}
        </article>
      </div>
    </section>
  );
}
