import { DateField } from './DateField.js';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { formatCivilDate, formatMoney, isCivilDate } from './finance-format.js';
import { dateForMonthlyReview, monthInLocation } from './review-navigation.js';
import { hasReportedAmounts, reportComparison } from './report-comparison.js';
import { currentReviewProgress, historyProgressLabel, reviewProgressLabel } from './review-progress.js';
import './intelligence-editorial.css';
import './periodic-review-editorial.css';
import { ReviewProgressDetails } from './ReviewProgressDetails.js';
import { trackReviewFocus, type ReviewFocus } from './review-focus.js';

type FindingType =
  | 'expense-change' | 'income-change' | 'budget-overspend' | 'pending-categorization'
  | 'commitment-upcoming' | 'recurring-candidate-upcoming' | 'goal-at-risk' | 'goal-progress' | 'financial-anomaly';
type ReviewItemStatus = 'pending' | 'reviewed' | 'postponed';
type ReviewStatus = 'new' | 'reviewed' | 'expected' | 'dismissed' | 'snoozed';
type NavigationTarget = '/reports' | '/movements' | '/budgets' | '/planning' | '/goals';
type OpenFinding = (target: NavigationTarget, period: Finding['period'], transactionIds?: readonly string[], uncategorized?: boolean) => void;

interface ReviewItem {
  findingId: string;
  findingType: FindingType;
  identityKey?: string;
  evidenceFingerprint?: string;
  fingerprint: string;
  status: ReviewItemStatus;
  postponedUntil?: string;
}
interface ReviewRun {
  id: string;
  periodType: 'weekly' | 'monthly';
  startDate: string;
  endDate: string;
  generatedAt: string;
  currency: string;
  accountScope: { mode: 'all' | 'selected'; label: string; fingerprint: string };
  status: 'in_progress' | 'completed';
  completedAt?: string;
  items: readonly ReviewItem[];
}
interface FinancialSummary {
  currency: string;
  startDate: string;
  endDate: string;
  incomeMinor: number;
  expenseMinor: number;
  savingsMinor: number;
  savingsRatePercent: number | null;
  uncategorizedOutflowMinor: number;
  unclassifiedInflowMinor: number;
  excludedTransferCount: number;
  transactionCount: number;
  unconvertedTransactionCount: number;
  warnings: readonly string[];
}
interface Finding {
  id: string;
  identityKey: string;
  evidenceFingerprint: string;
  fingerprint: string;
  type: FindingType;
  title: string;
  explanation: string;
  period: { startDate: string; endDate: string };
  currency: string;
  confidence: 'observed' | 'estimated' | 'candidate' | 'suggestion';
  priority: 'low' | 'medium' | 'high';
  priorityReason: string;
  impactMinor: number | null;
  metrics: Readonly<Record<string, number | string | boolean | null>>;
  evidence: readonly { label: string; value: string | number; source: string; rule: string }[];
  limitations: readonly string[];
  reviewStatus: ReviewStatus;
  snoozedUntil?: string;
  navigationTarget: NavigationTarget;
  relatedTransactions?: readonly { transactionId: string }[];
}
interface ReviewPayload {
  schemaVersion: 1;
  run: ReviewRun;
  period: {
    periodType: 'weekly' | 'monthly';
    startDate: string;
    endDate: string;
    scheduledEndDate: string;
    complete: boolean;
  };
  asOfDate: string;
  timeZone: string;
  calculatedAt: string;
  currency: string;
  accountScope: { label: string };
  summary: FinancialSummary;
  budgetAssessment: {
    available: boolean;
    reason: string | null;
    overBudgetCategoryCount: number;
    scope: string;
  };
  goalAssessment: {
    evaluatedGoalCount: number;
    onTrackCount: number;
    atRiskCount: number;
    projections: readonly {
      findingId: string;
      title: string;
      type: 'goal-progress' | 'goal-at-risk';
      projectedProgressPercent: number | null;
      targetDate: string | null;
      impactMinor: number | null;
      currency: string;
      confidence: string;
    }[];
  };
  comparisonToPreviousReview: null | {
    previousReview: {
      startDate: string;
      endDate: string;
      generatedAt: string;
      status: 'in_progress' | 'completed';
    };
    newFindingCount: number;
    repeatedFindingCount: number;
    changedEvidenceCount: number;
    noLongerPresentCount: number;
  };
  comparison: { period: { startDate: string; endDate: string }; summary: FinancialSummary };
  findings: readonly Finding[];
  warnings: readonly string[];
  capabilities: { aiEnabled: boolean; deterministicReportAvailable: boolean };
  notes: readonly string[];
}
interface ApiPayload<T> { data?: T; error?: { code?: string; message?: string }; }
interface ReviewHistory { version: 1; reviews: readonly ReviewRun[]; }

const TYPE_LABELS: Record<FindingType, string> = {
  'expense-change': 'Variación del gasto',
  'income-change': 'Variación de ingresos',
  'budget-overspend': 'Desviación presupuestaria',
  'pending-categorization': 'Movimiento sin clasificar',
  'commitment-upcoming': 'Compromiso próximo',
  'recurring-candidate-upcoming': 'Posible pago recurrente',
  'goal-at-risk': 'Objetivo en riesgo',
  'goal-progress': 'Progreso de objetivo',
  'financial-anomaly': 'Anomalía financiera',
};
const CONFIDENCE_LABELS = {
  observed: 'Dato observado',
  estimated: 'Estimación',
  candidate: 'Posible patrón',
  suggestion: 'Sugerencia',
} as const;
const PRIORITY_LABELS = { high: 'Alta', medium: 'Media', low: 'Baja' } as const;

function todayLocal(): string {
  const now = new Date();
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}
function reviewPeriodHint(search: string): string {
  const base = 'La fecha indica qué semana o mes revisar. No programa revisiones automáticas.';
  return monthInLocation(search) ? 'La fecha inicial corresponde al mes elegido. La revisión mensual usa el mes natural y, si está en curso, llega hasta hoy. ' + base : base;
}
function addDays(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00.000Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
function dateRange(startDate: string, endDate: string): string {
  return startDate === endDate
    ? formatCivilDate(startDate)
    : formatCivilDate(startDate) + ' – ' + formatCivilDate(endDate);
}
function deltaText(current: number, previous: number, currency: string): string {
  const delta = current - previous;
  const relative = previous === 0
    ? 'variación porcentual no disponible (base anterior cero)'
    : new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(delta / Math.abs(previous) * 100) + ' %';
  return (delta > 0 ? '+' : '') + formatMoney(delta, currency) + ' · ' + relative;
}
function findingAmount(finding: Finding): string {
  return finding.impactMinor === null ? 'Impacto no cuantificado' : formatMoney(finding.impactMinor, finding.currency);
}

function reviewAmount(summary: FinancialSummary, amount: number): string {
  return hasReportedAmounts(summary) ? formatMoney(amount, summary.currency) : 'No disponible';
}

function ReviewDeltas({ payload, coverage }: { payload: ReviewPayload; coverage: ReturnType<typeof reportComparison> }) {
  const { summary, comparison, currency } = payload;
  if (coverage.notice) {
    const note = coverage.reason === 'different-currencies'
      ? 'No se muestra la variación: las divisas de los dos periodos son distintas.'
      : coverage.previousNote ? 'Periodo anterior: ' + coverage.previousNote + ' No se calcula la variación.' : coverage.notice;
    return <p className="setting-hint">{note}</p>;
  }
  return <>
    <div className="detail-line"><span>Ingresos</span><strong>{deltaText(summary.incomeMinor, comparison.summary.incomeMinor, currency)}</strong></div>
    <div className="detail-line"><span>Gastos</span><strong>{deltaText(summary.expenseMinor, comparison.summary.expenseMinor, currency)}</strong></div>
    <div className="detail-line"><span>Ahorro neto</span><strong>{deltaText(summary.savingsMinor, comparison.summary.savingsMinor, currency)}</strong></div>
  </>;
}

function openReviewEvidence(finding: Finding, open: OpenFinding): void {
  const ids = finding.relatedTransactions?.map((item) => item.transactionId) ?? [];
  open(finding.navigationTarget, finding.period, ids, finding.type === 'pending-categorization' && ids.length === 0);
}

const changeEvidenceMoneyLabels = new Set([
  'Valor del periodo actual', 'Valor del periodo comparable', 'Variación absoluta', 'Umbral de activación',
]);

function evidenceValue(finding: Finding, evidence: Finding['evidence'][number], isChange: boolean): string {
  const monetary = isChange
    ? changeEvidenceMoneyLabels.has(evidence.label)
    : /importe|gasto|ingreso|presupuesto|saldo|brecha|exceso|mediana/i.test(evidence.label);
  return typeof evidence.value === 'number' && monetary
    ? formatMoney(evidence.value, finding.currency)
    : String(evidence.value);
}

function ReviewFinding({ item, finding, disabled, historicalDraft, saving, error, onNavigate, onUpdate }: {
  item: ReviewItem;
  finding: Finding;
  disabled: boolean;
  historicalDraft: boolean;
  saving: boolean;
  error: string;
  onNavigate: OpenFinding;
  onUpdate: (item: ReviewItem, status: 'reviewed' | 'postponed', trigger: HTMLButtonElement) => void;
}) {
  const isChange = finding.type === 'expense-change' || finding.type === 'income-change';
  const { previousStartDate, previousEndDate } = finding.metrics;
  const previousRange = isChange && isCivilDate(previousStartDate) && isCivilDate(previousEndDate) && previousStartDate <= previousEndDate
    && isCivilDate(finding.period.startDate) && previousEndDate < finding.period.startDate
    ? dateRange(previousStartDate, previousEndDate)
    : 'Fechas no disponibles';
  return (
    <article data-review-finding={item.findingId} className={'panel intelligence-card priority-' + finding.priority} key={item.findingId}>
      <div className="intelligence-card-heading"><div><h4 tabIndex={-1}>{finding.title}</h4><div className="intelligence-badges">
        <span className={'intelligence-priority ' + finding.priority}>Prioridad {PRIORITY_LABELS[finding.priority]}</span>
        <span className="intelligence-confidence">{CONFIDENCE_LABELS[finding.confidence]}</span>
        <span className="intelligence-type">{TYPE_LABELS[finding.type]}</span>
      </div><p className="intelligence-card-period">{isChange ? 'Periodo de este hallazgo: ' : null}{dateRange(finding.period.startDate, finding.period.endDate)} · {finding.currency}</p>
      {isChange ? <p className="intelligence-card-period">Periodo anterior del hallazgo: {previousRange}</p> : null}</div>
      <span className="intelligence-review-state">{item.status === 'reviewed' ? 'Revisado' : item.status === 'postponed' ? 'Aplazado hasta ' + (item.postponedUntil ? formatCivilDate(item.postponedUntil) : 'fecha pendiente') : 'Pendiente'}</span></div>
      <p className="intelligence-explanation">{finding.explanation}</p>
      <div className="intelligence-impact"><span>Importe asociado al punto</span><strong>{findingAmount(finding)}</strong></div>
      <details className="intelligence-evidence"><summary>Ver evidencia y criterio</summary><dl>{finding.evidence.map((evidence, index) => <div key={evidence.label + '-' + index}><dt>{evidence.label}</dt><dd>{evidenceValue(finding, evidence, isChange)}</dd><small>{evidence.rule} · Fuente: {evidence.source}</small></div>)}</dl>
        <p className="intelligence-priority-reason"><strong>Por qué esta prioridad:</strong> {finding.priorityReason}</p>
      </details>
      {finding.limitations.length ? <details className="intelligence-limitations"><summary>Limitaciones ({finding.limitations.length})</summary><ul>{finding.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul></details> : null}
      <div className="intelligence-actions">
        <button className="button secondary" type="button" disabled={historicalDraft} onClick={() => openReviewEvidence(finding, onNavigate)}>Abrir detalle</button>
        {item.status === 'pending' ? <>
          <button className="button secondary" type="button" aria-disabled={disabled} onClick={(event) => onUpdate(item, 'reviewed', event.currentTarget)}>Marcar revisado</button>
          <button className="button secondary" type="button" aria-disabled={disabled} onClick={(event) => onUpdate(item, 'postponed', event.currentTarget)}>Aplazar 7 días</button>
        </> : null}
        {saving ? <span role="status" className="muted-copy">Guardando decisión…</span> : null}
      </div>
      {error ? <p className="form-alert error" role="alert">{error}</p> : null}
    </article>
  );
}

function PreviousReviewFindings({ comparison, complete }: {
  comparison: ReviewPayload['comparisonToPreviousReview']; complete: boolean;
}) {
  return <>
    <h4>Última revisión comparable</h4>
    {comparison ? <>
      <p className="setting-hint">{dateRange(comparison.previousReview.startDate, comparison.previousReview.endDate)} · {formatCivilDate(comparison.previousReview.generatedAt.slice(0, 10))}</p>
      <div className="detail-line"><span>Hallazgos nuevos</span><strong>{comparison.newFindingCount}</strong></div>
      <div className="detail-line"><span>Hallazgos repetidos</span><strong>{comparison.repeatedFindingCount}</strong></div>
      <div className="detail-line"><span>Hallazgos con evidencia cambiada</span><strong>{comparison.changedEvidenceCount}</strong></div>
      {complete === true
        ? <div className="detail-line"><span>No detectados en este periodo</span><strong>{comparison.noLongerPresentCount}</strong></div>
        : <p className="setting-hint">El periodo sigue abierto: no se muestra cuántos hallazgos anteriores no se han detectado todavía.</p>}
    </> : <p className="setting-hint">No existe una revisión anterior comparable, o el historial anterior no guardaba la identidad necesaria para una comparación demostrable.</p>}
  </>;
}

function ReviewFinancialSummary({ payload }: { payload: ReviewPayload }) {
  const budgetFindings = payload.findings.filter((finding) => finding.type === 'budget-overspend');
  const budgetIssues = payload.budgetAssessment.overBudgetCategoryCount;
  const maximumBudgetUsage = budgetFindings.reduce<number | null>((maximum, finding) => {
    const value = finding.metrics.percentUsed;
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(maximum ?? 0, value) : maximum;
  }, null);
  const goalProjections = payload.goalAssessment.projections;
  const projectedGoalProgress = goalProjections
    .map((goal) => goal.projectedProgressPercent)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const averageGoalProgress = projectedGoalProgress.length
    ? projectedGoalProgress.reduce((sum, value) => sum + value, 0) / projectedGoalProgress.length
    : null;
  const upcoming = payload.run.items.filter((item) => item.findingType === 'commitment-upcoming' || item.findingType === 'recurring-candidate-upcoming').length;
  const current = payload.summary;
  const previous = payload.comparison.summary;
  const coverage = reportComparison(current, previous);
  const previousLabel = !coverage.reason ? 'Periodo comparable'
    : previous.unconvertedTransactionCount > 0 && hasReportedAmounts(previous) ? 'Periodo anterior (parcial)' : 'Periodo anterior';
  const previousAmount = (value: number) => previousLabel + ': ' + reviewAmount(previous, value);
  const savingsRate = coverage.currentNote === null && current.savingsRatePercent !== null
    ? new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(current.savingsRatePercent) + ' %'
    : 'No disponible';

  return <>
    <h3 className="review-subheading" id="review-financial-summary" tabIndex={-1}>Resumen financiero</h3>
    {coverage.currentNote ? <p className="setting-hint">{coverage.currentNote}</p> : null}
    <div className="stats-grid periodic-review-stats">
      <article className="stat-card positive"><p>Ingresos</p><strong>{reviewAmount(current, current.incomeMinor)}</strong><span>{previousAmount(previous.incomeMinor)}</span></article>
      <article className="stat-card negative"><p>Gastos</p><strong>{reviewAmount(current, current.expenseMinor)}</strong><span>{previousAmount(previous.expenseMinor)}</span></article>
      <article className={'stat-card ' + (current.savingsMinor >= 0 ? 'positive' : 'negative')}><p>Ahorro neto</p><strong>{reviewAmount(current, current.savingsMinor)}</strong><span>Tasa de ahorro: {savingsRate}</span></article>
    </div>

    <div className="two-column periodic-review-secondary">
      <article className="panel"><div className="panel-heading"><div><h3>Presupuesto y objetivos</h3></div></div>
        <div className="detail-line"><span>Evaluación presupuestaria</span><strong>{payload.budgetAssessment.available ? 'Evaluable' : 'No evaluable'}</strong></div>
        {payload.budgetAssessment.available ? <>
          <div className="detail-line"><span>Categorías con desviación</span><strong>{budgetIssues}</strong></div>
          {maximumBudgetUsage !== null ? <div className="detail-line"><span>Mayor porcentaje de presupuesto consumido</span><strong>{new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(maximumBudgetUsage)} %</strong></div> : null}
          <p className="setting-hint">{budgetIssues === 0 ? 'No se han detectado excesos en categorías con asignación positiva y datos comparables.' : payload.budgetAssessment.scope}</p>
        </> : <p className="setting-hint">{payload.budgetAssessment.reason}</p>}
        <div className="detail-line"><span>Objetivos con proyección</span><strong>{payload.goalAssessment.evaluatedGoalCount}</strong></div>
        <div className="detail-line"><span>Objetivos proyectados en plazo / en riesgo</span><strong>{payload.goalAssessment.onTrackCount} / {payload.goalAssessment.atRiskCount}</strong></div>
        <div className="detail-line"><span>Avance proyectado medio</span><strong>{averageGoalProgress === null ? 'No disponible' : new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(averageGoalProgress) + ' %'}</strong></div>
        {goalProjections.length > 0 ? <div className="periodic-review-goals">
          {goalProjections.map((goal) => <div className="detail-line" key={goal.findingId}><span>{goal.title}<small>{goal.targetDate ? 'Fecha objetivo: ' + formatCivilDate(goal.targetDate) : 'Proyección estimada'}</small></span><strong>{goal.projectedProgressPercent === null ? 'No disponible' : new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(goal.projectedProgressPercent) + ' %'}</strong></div>)}
        </div> : null}
        <div className="detail-line"><span>Compromisos y recurrencias próximos</span><strong>{upcoming}</strong></div>
        <div className="detail-line"><span>Importe de salidas sin categoría</span><strong>{reviewAmount(current, current.uncategorizedOutflowMinor)}</strong></div>
        <div className="detail-line"><span>Movimientos sin conversión</span><strong>{payload.summary.unconvertedTransactionCount}</strong></div>
      </article>
      <article className="panel"><div className="panel-heading"><div><h3>Periodo anterior equivalente</h3></div></div>
        <p className="setting-hint">{dateRange(payload.comparison.period.startDate, payload.comparison.period.endDate)}</p>
        <ReviewDeltas payload={payload} coverage={coverage} />
        <div className="divider" />
        <PreviousReviewFindings comparison={payload.comparisonToPreviousReview} complete={payload.period.complete} />
      </article>
    </div>
  </>;
}

function canPrepareHistoricalPeriod({ periodType, startDate, endDate }: ReviewRun, today: string): boolean {
  if (!isCivilDate(startDate) || !isCivilDate(endDate) || startDate < '1000-01-01' ||
      startDate > endDate || endDate > today) return false;
  if (periodType === 'monthly') return startDate.endsWith('-01') && startDate.slice(0, 7) === endDate.slice(0, 7);
  return periodType === 'weekly' && new Date(startDate + 'T00:00:00Z').getUTCDay() === 1 && endDate <= addDays(startDate, 6);
}

function EmptyReviewFindings({ hasFindings }: { hasFindings: boolean }) {
  return <div className="empty-state">
    <span className="empty-symbol" aria-hidden="true" />
    <h3>{hasFindings ? 'No hay puntos que requieran revisión' : 'No hay hallazgos para este periodo'}</h3>
    <p>{hasFindings ? 'Los hallazgos esperados o descartados no forman parte de esta revisión.' : 'Puedes consultar el resumen y las limitaciones.'}</p>
  </div>;
}

function ReviewHistoryPanel({ history, loading, error, onRetry, onPrepare, controlsBusy }: {
  history: ReviewHistory | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onPrepare: (run: ReviewRun) => void;
  controlsBusy: boolean;
}) {
  const today = todayLocal();
  return (
    <article className="panel periodic-review-history">
      <div className="panel-heading"><h3 id="review-history" tabIndex={-1}>Revisiones anteriores</h3></div>
      {error ? <div className="notice notice-error" role="alert"><div><strong>No se pudo cargar el historial</strong><p>{error}</p></div><button className="button secondary" type="button" onClick={onRetry}>Reintentar historial</button></div> : null}
      {loading ? <p role="status" className="muted-copy">Cargando historial…</p> : null}
      {!loading && !error && (history?.reviews.length ?? 0) === 0 ? <p className="muted-copy">Todavía no hay revisiones guardadas.</p> : null}
      {history?.reviews.slice(0, 10).map((run) => {
        const type = run.periodType === 'weekly' ? 'Semanal' : 'Mensual';
        const range = dateRange(run.startDate, run.endDate);
        return <div className="detail-line periodic-review-history-row" key={run.id}>
          <span>{type} · {range}<small>{formatCivilDate(run.generatedAt.slice(0, 10))} · {run.currency} · {run.accountScope.label}</small></span>
          <div className="periodic-review-history-actions">
            <strong>{historyProgressLabel(run.items)}</strong>
            {canPrepareHistoricalPeriod(run, today) ? <button className="button secondary" type="button"
              aria-label={'Preparar este periodo: ' + type + ', ' + range} disabled={controlsBusy || loading || Boolean(error)}
              onClick={() => onPrepare(run)}>Preparar este periodo</button> : null}
          </div>
        </div>;
      })}
      <p className="section-footnote">Preparar un periodo rellena la fecha y el tipo de revisión. No recupera los importes anteriores.</p>
      <p className="section-footnote">El historial conserva únicamente metadatos de revisión e identificadores de hallazgos. No contiene transacciones ni conversaciones.</p>
    </article>
  );
}

export function PeriodicReviewPanel({ onNavigate }: { onNavigate: OpenFinding }) {
  const [periodType, setPeriodType] = useState<'weekly' | 'monthly'>('monthly');
  const [anchorDate, setAnchorDate] = useState(() => dateForMonthlyReview(window.location.search, todayLocal()));
  const [preparedRun, setPreparedRun] = useState<{ id: string } | null>(null);
  const periodHint = preparedRun
    ? 'Al generar, se recalcula el periodo con los datos actuales y las cuentas incluidas ahora. Si antes estaba abierto, puede abarcar más días.'
    : reviewPeriodHint(window.location.search);
  const [payload, setPayload] = useState<ReviewPayload | null>(null);
  const selectedPeriod = periodType + ':' + anchorDate;
  const [loadedSelection, setLoadedSelection] = useState<string | null>(null);
  const [history, setHistory] = useState<ReviewHistory | null>(null);
  const [loading, setLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState<{ itemId: string; message: string } | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [busyItem, setBusyItem] = useState('');
  const dateInput = useRef<HTMLInputElement>(null);
  const overviewHeading = useRef<HTMLHeadingElement>(null);
  const focusOverview = useRef<{ tracking: ReviewFocus; succeeded: boolean } | null>(null);
  const decisionFocus = useRef<ReviewFocus | null>(null);
  const [notice, setNotice] = useState('');
  const controlsBusy = loading || Boolean(busyItem);
  const needsRegeneration = preparedRun !== null || loadedSelection !== selectedPeriod;

  function changeSelection(nextType: typeof periodType, nextDate: string): void {
    if (controlsBusy) return;
    setPeriodType(nextType);
    setAnchorDate(nextDate);
    setError('');
    setActionError(null);
    setNotice('');
  }

  function prepareHistory(run: ReviewRun): void {
    if (controlsBusy || historyLoading || historyError || !canPrepareHistoricalPeriod(run, todayLocal())) return;
    changeSelection(run.periodType, run.startDate);
    // Even the same anchor can now have different accounts or evidence. Require explicit regeneration.
    setPreparedRun({ id: run.id });
  }

  useEffect(() => {
    if (preparedRun) dateInput.current?.focus();
  }, [preparedRun]);

  async function loadHistory(signal?: AbortSignal): Promise<void> {
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const response = await fetch('/api/v1/reviews/periodic', { ...(signal ? { signal } : {}), headers: { Accept: 'application/json' } });
      const result = await response.json() as ApiPayload<ReviewHistory>;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudo recuperar el historial de revisiones.');
      if (!signal?.aborted) setHistory(result.data);
    } catch (cause) {
      if (!signal?.aborted) setHistoryError(cause instanceof Error ? cause.message : 'No se pudo recuperar el historial de revisiones.');
    } finally {
      if (!signal?.aborted) setHistoryLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadHistory(controller.signal);
    return () => {
      controller.abort();
      focusOverview.current?.tracking.dispose();
      focusOverview.current = null;
      decisionFocus.current?.dispose();
      decisionFocus.current = null;
    };
  }, []);

  useEffect(() => {
    const request = focusOverview.current;
    if (loading || !request) return;
    focusOverview.current = null;
    if (request.tracking.finish() && request.succeeded) overviewHeading.current?.focus();
  }, [loading]);

  async function startReview(trigger: HTMLElement, event?: FormEvent<HTMLFormElement>): Promise<void> {
    event?.preventDefault();
    if (controlsBusy || focusOverview.current || !anchorDate || anchorDate > todayLocal()) return;
    const active = document.activeElement;
    const owner = active instanceof HTMLElement && event?.currentTarget.contains(active) ? active : trigger;
    const request = { tracking: trackReviewFocus(owner), succeeded: false };
    focusOverview.current = request;
    setLoading(true);
    setError('');
    setActionError(null);
    setNotice('');
    try {
      const response = await fetch('/api/v1/reviews/periodic', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          periodType,
          anchorDate,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        }),
      });
      const result = await response.json() as ApiPayload<ReviewPayload>;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudo generar la revisión financiera.');
      request.succeeded = true;
      setPayload(result.data);
      setLoadedSelection(selectedPeriod);
      setPreparedRun(null);
      setNotice('Revisión generada.');
      await loadHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo generar la revisión financiera.');
    } finally {
      setLoading(false);
    }
  }

  async function updateItem(item: ReviewItem, status: 'reviewed' | 'postponed', trigger: HTMLButtonElement): Promise<void> {
    if (!payload || controlsBusy || needsRegeneration || decisionFocus.current) return;
    const heading = trigger.closest('[data-review-finding]')?.querySelector<HTMLHeadingElement>('h4');
    const tracking = trackReviewFocus(trigger);
    decisionFocus.current = tracking;
    setBusyItem(item.findingId);
    setActionError(null);
    setNotice('');
    try {
      const response = await fetch('/api/v1/reviews/periodic/' + encodeURIComponent(payload.run.id) + '/items', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          findingId: item.findingId,
          status,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          ...(status === 'postponed' ? { postponedUntil: addDays(todayLocal(), 7) } : {}),
        }),
      });
      const result = await response.json() as ApiPayload<ReviewRun>;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudo guardar el estado del punto de revisión.');
      const run = result.data;
      // Only replace focus when the successful update removes the action button.
      if (tracking.finish() && heading?.isConnected &&
          run.items.some((current) => current.findingId === item.findingId && current.status !== 'pending')) heading.focus();
      setPayload((current) => current ? { ...current, run } : current);
      setNotice(status === 'reviewed' ? 'Punto marcado como revisado.' : 'Punto aplazado durante siete días.');
      await loadHistory();
    } catch (cause) {
      setActionError({ itemId: item.findingId, message: cause instanceof Error ? cause.message : 'No se pudo guardar el estado del punto de revisión.' });
    } finally {
      tracking.dispose();
      if (decisionFocus.current === tracking) decisionFocus.current = null;
      setBusyItem('');
    }
  }

  const findings = useMemo(() => payload?.findings ?? [], [payload]);
  const findingsById = useMemo(() => new Map(findings.map((finding) => [finding.id, finding])), [findings]);
  const runItems = payload?.run.items;
  const activeItems = runItems ?? [];
  const progress = currentReviewProgress(runItems, findings);

  return (
    <section className="content-section periodic-review-page" aria-labelledby="periodic-review-heading">
      <h2 className="sr-only" id="periodic-review-heading">Preparación, resultados e historial</h2>

      <form className="filters-panel periodic-review-controls" onSubmit={(event) => {
        void startReview((event.nativeEvent as SubmitEvent).submitter ?? event.currentTarget, event);
      }}>
        <label className="field-label">Periodo de revisión
          <select value={periodType} disabled={controlsBusy} onChange={(event) => changeSelection(event.currentTarget.value === 'weekly' ? 'weekly' : 'monthly', anchorDate)}>
            <option value="weekly">Semanal (lunes a domingo)</option>
            <option value="monthly">Mensual (mes natural)</option>
          </select>
        </label>
        <label className="field-label">Fecha de referencia
          <DateField ref={dateInput} aria-label="Fecha de referencia de la revisión" type="date" aria-describedby="review-period-hint" value={anchorDate} max={todayLocal()} disabled={controlsBusy} onValueChange={next => changeSelection(periodType, next)} required />
        </label>
        <div className="button-row">
          <button className="button primary" type="submit" disabled={controlsBusy || !anchorDate}>
            {loading ? 'Generando revisión…' : payload ? 'Volver a generar' : 'Iniciar revisión'}
          </button>
        </div>
        <p id="review-period-hint">{periodHint}</p>
      </form>

      <nav className="review-jump" aria-label="En esta revisión">
        <a href="#account-scope-heading" onClick={() => document.getElementById('account-scope-heading')?.focus()}>Cambiar cuentas del análisis</a>
        {payload ? <a href="#review-financial-summary" onClick={() => document.getElementById('review-financial-summary')?.focus()}>Ver resumen financiero</a> : null}
        <a href="#review-history" onClick={() => document.getElementById('review-history')?.focus()}>Consultar historial</a>
      </nav>

      {notice ? <p className="form-alert success" role="status">{notice}</p> : null}
      {error ? <div className="notice notice-error" role="alert"><div><strong>No se ha podido generar la revisión</strong><p>{error}</p></div><button className="button secondary" type="button" disabled={controlsBusy} onClick={(event) => { void startReview(event.currentTarget); }}>Reintentar</button></div> : null}
      {loading ? <div className="loading-state" role="status"><span className="spinner" aria-hidden="true" /> Calculando el resumen y los hallazgos locales…</div> : null}

      {payload ? (
        <>
          <article className="panel periodic-review-overview" aria-label="Periodo y progreso de la revisión">
            <div className="panel-heading">
              <div><h3 ref={overviewHeading} tabIndex={-1}>{payload.run.periodType === 'weekly' ? 'Revisión semanal' : 'Revisión mensual'}</h3>
                <p className="review-range">{dateRange(payload.period.startDate, payload.period.endDate)}</p></div>
              <span className="intelligence-review-state">{reviewProgressLabel(progress, findingsById.size > 0)}</span>
            </div>
            {needsRegeneration ? <p className="setting-hint" role="status">Estás viendo la última revisión generada. Vuelve a generar la revisión para tomar decisiones con la fecha y el tipo seleccionados.</p> : null}
            <dl className="review-scope">
              <div><dt>Fecha de corte</dt><dd>{formatCivilDate(payload.asOfDate)}</dd></div>
              <div><dt>Divisa</dt><dd>{payload.currency}</dd></div>
              <div><dt>Cuentas de esta revisión</dt><dd>{payload.accountScope.label}</dd></div>
            </dl>
            <ReviewProgressDetails progress={progress} items={activeItems} />
            <details className="review-method">
              <summary>Cómo se hizo esta revisión</summary>
              <p>La prioridad indica qué revisar primero, no la certeza. La revisión usa datos locales, no depende de la IA y registra solo tus decisiones. El resumen compara con la semana o el mes natural anterior, ajustando el tramo si el periodo sigue abierto. Los hallazgos de variación comparan periodos de la misma duración y muestran sus propias fechas.</p>
              <p>Zona horaria del corte: {payload.timeZone}. Generada el {new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short', timeZone: payload.timeZone }).format(new Date(payload.calculatedAt))}.</p>
            </details>
            {!payload.period.complete ? <p className="setting-hint">Periodo abierto. Los resultados son provisionales hasta {formatCivilDate(payload.period.scheduledEndDate)}.</p> : null}
          </article>

          {payload.warnings.length > 0 ? <details className="intelligence-warnings" open><summary>Limitaciones y calidad de datos ({payload.warnings.length})</summary><ul>{payload.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details> : null}

          <div className="section-heading periodic-review-findings-heading"><div><h3>Qué conviene revisar</h3><p className="page-subtitle">Consulta los datos de cada punto antes de marcarlo como revisado o aplazarlo.</p></div></div>
          {progress?.total === 0 ? <EmptyReviewFindings hasFindings={findingsById.size > 0} /> : (
            <div className="intelligence-list">
              {activeItems.map((item) => {
                const finding = findingsById.get(item.findingId);
                return finding ? <ReviewFinding key={item.findingId} item={item} finding={finding}
                  disabled={controlsBusy || needsRegeneration} historicalDraft={preparedRun !== null} saving={busyItem === item.findingId}
                  error={actionError?.itemId === item.findingId ? actionError.message : ''}
                  onNavigate={onNavigate} onUpdate={(entry, status, trigger) => { void updateItem(entry, status, trigger); }} /> : null;
              })}
            </div>
          )}
          <ReviewFinancialSummary payload={payload} />
          <p className="section-footnote">Los movimientos sin categoría se muestran como agregado; el detalle se abre en Movimientos. Los traspasos internos se excluyen de ingresos y gastos. Puedes repetir la revisión sin IA y sin modificar el presupuesto.</p>
        </>
      ) : null}

      <ReviewHistoryPanel history={history} loading={historyLoading} error={historyError} controlsBusy={controlsBusy}
        onPrepare={prepareHistory} onRetry={() => { void loadHistory(); }} />
      <p className="section-footnote">La IA local es opcional y no participa en los cálculos ni en la priorización. No se realizan notificaciones en segundo plano, pagos ni cambios automáticos en el presupuesto.</p>
    </section>
  );
}
