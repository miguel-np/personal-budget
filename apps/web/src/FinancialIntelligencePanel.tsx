import { useEffect, useMemo, useRef, useState } from 'react';
import { formatCivilDate, formatMoney as sharedFormatMoney } from './finance-format.js';
import { ANOMALY_KIND_DEFAULTS, AnomalySettings, type AnomalyKind } from './AnomalySettings.js';
import { findingExplanationKey, useFindingExplanations } from './finding-explanations.js';
import './intelligence-editorial.css';

type FindingType =
  | 'expense-change' | 'income-change' | 'budget-overspend' | 'pending-categorization'
  | 'commitment-upcoming' | 'recurring-candidate-upcoming' | 'goal-at-risk' | 'goal-progress' | 'financial-anomaly';
type ReviewStatus = 'new' | 'reviewed' | 'expected' | 'dismissed' | 'snoozed';
type MerchantReviewStatus = 'recognized' | 'unknown' | 'pending';
type Confidence = 'observed' | 'estimated' | 'candidate' | 'suggestion';
type NavigationTarget = '/reports' | '/movements' | '/budgets' | '/planning' | '/goals';

const FINDING_DESTINATION_LABELS: Record<NavigationTarget, string> = {
  '/reports': 'Ver informe del periodo',
  '/movements': 'Ver movimientos del periodo',
  '/budgets': 'Ver presupuesto del mes',
  '/planning': 'Ir a Planificación',
  '/goals': 'Ir a Objetivos',
};

interface Finding {
  schemaVersion: 1;
  id: string;
  fingerprint: string;
  type: FindingType;
  title: string;
  explanation: string;
  period: { startDate: string; endDate: string };
  accountScope: { mode: 'all' | 'selected'; accountIds: readonly string[]; label: string };
  currency: string;
  confidence: Confidence;
  priority: 'low' | 'medium' | 'high';
  priorityReason: string;
  impactMinor: number | null;
  metrics: Readonly<Record<string, number | string | boolean | null>>;
  evidence: readonly { label: string; value: string | number; source: string; rule: string }[];
  relatedTransactions?: readonly {
    transactionId: string;
    accountId: string;
    accountName?: string;
    date: string;
    amountMinor: number;
    currencyCode: string;
    payeeLabel: string;
    categoryName: string | null;
  }[];
  limitations: readonly string[];
  calculatedAt: string;
  reviewStatus: ReviewStatus;
  snoozedUntil?: string;
  merchantReview?: {
    status: MerchantReviewStatus;
    history: readonly { status: MerchantReviewStatus; updatedAt: string }[];
    currentIndex: number;
    canUndo: boolean;
    canRedo: boolean;
  };
  navigationTarget: NavigationTarget;
}

function findingDestinationLabel({ navigationTarget, relatedTransactions }: Pick<Finding, 'navigationTarget' | 'relatedTransactions'>): string {
  return navigationTarget === '/movements' && relatedTransactions?.length
    ? 'Abrir movimientos señalados (' + relatedTransactions.length + ')'
    : FINDING_DESTINATION_LABELS[navigationTarget];
}

interface FindingsPayload {
  schemaVersion: 1;
  findings: readonly Finding[];
  pagination?: { offset: number; limit: number; total: number };
  warnings: readonly string[];
  period: { startDate: string; endDate: string };
  accountScope: { label: string };
  currency: string;
  calculatedAt: string;
  aiEnabled: boolean;
  qualityMetrics: {
    feedbackCount: number;
    usefulCount: number;
    expectedCount: number;
    dismissedCount: number;
    dismissalRatePercent: number | null;
    note: string;
  };
}
interface ApiPayload<T> { data?: T; error?: { code?: string; message?: string }; }

const TYPE_LABELS: Record<FindingType, string> = {
  'expense-change': 'Variación del gasto',
  'income-change': 'Variación de ingresos',
  'budget-overspend': 'Presupuesto superado',
  'pending-categorization': 'Pendiente de clasificar',
  'commitment-upcoming': 'Compromiso próximo',
  'recurring-candidate-upcoming': 'Posible recurrencia',
  'goal-at-risk': 'Objetivo en riesgo',
  'goal-progress': 'Progreso de objetivo',
  'financial-anomaly': 'Anomalía financiera',
};
const CONFIDENCE_LABELS: Record<Confidence, string> = {
  observed: 'Hecho observado',
  estimated: 'Estimación',
  candidate: 'Posible patrón',
  suggestion: 'Sugerencia',
};
const PRIORITY_LABELS = { high: 'Alta', medium: 'Media', low: 'Baja' } as const;
const REVIEW_LABELS: Record<ReviewStatus, string> = {
  new: 'Pendiente', reviewed: 'Útil confirmado', expected: 'Esperada', dismissed: 'Descartado', snoozed: 'Aplazado',
};
const MERCHANT_REVIEW_LABELS: Record<MerchantReviewStatus, string> = {
  recognized: 'Comercio reconocido', unknown: 'Comercio no reconocido', pending: 'Pendiente de confirmar',
};
const MONEY_KEYS = new Set([
  'currentMinor', 'previousMinor', 'deltaMinor', 'budgetedMinor', 'spentMinor', 'overByMinor',
  'repeatedTotalMinor', 'maximumChargeMinor',
  'uncategorizedOutflowMinor', 'unclassifiedInflowMinor', 'amountMinor', 'meanAbsoluteAmountMinor',
  'targetAmountMinor', 'projectedBalanceMinor', 'gapMinor', 'baselineMedianMinor', 'observedMinor',
  'minimumAbsoluteChangeMinor', 'triggerThresholdMinor', 'medianAbsoluteDeviationMinor', 'potentiallyRepeatedAmountMinor',
]);

function money(value: number, currency: string): string {
  return sharedFormatMoney(value, currency);
}
function valueText(key: string, value: number | string | boolean | null, currency: string): string {
  if (value === null) return 'No disponible';
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (typeof value === 'number') {
    if (MONEY_KEYS.has(key) || key === 'impactMinor') return money(value, currency);
    if (key.toLowerCase().includes('percent') || key === 'percentageChange' || key === 'percentUsed') {
      return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value) + ' %';
    }
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
  }
  return value;
}
function formatEvidence(value: string | number, label: string, currency: string): string {
  if (typeof value === 'string') {
    if (label.toLocaleLowerCase('es').includes('serie histórica')) {
      try {
        const series: unknown = JSON.parse(value);
        if (Array.isArray(series)) return series.flatMap((point: unknown) => {
          if (!point || typeof point !== 'object') return [];
          const item = point as { date?: unknown; amountMinor?: unknown };
          return typeof item.date === 'string' && typeof item.amountMinor === 'number' && Number.isFinite(item.amountMinor)
            ? [item.date + ': ' + money(item.amountMinor, currency)] : [];
        }).join(' · ');
      } catch { return value; }
    }
    return value;
  }
  const key = /valor del periodo|variación absoluta|umbral de activación|importe|gasto|ingreso|presupuesto|saldo|exceso|brecha estimada|mediana de importes|mediana de referencia/i.test(label) ? 'impactMinor' : label.toLowerCase().includes('%') ? 'percentageChange' : 'count';
  return valueText(key, value, currency);
}
function dateRange(period: { startDate: string; endDate: string }): string {
  return period.startDate === period.endDate
    ? formatCivilDate(period.startDate)
    : formatCivilDate(period.startDate) + ' – ' + formatCivilDate(period.endDate);
}
function snoozeDate(days: number): string {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function FindingEvidenceDetails({ finding }: { finding: Finding }) {
  return (
    <>
      <details className="intelligence-evidence">
        <summary>Ver evidencia y criterio</summary>
        <dl>
          {finding.evidence.map((item, index) => (
            <div key={item.label + '-' + index}>
              <dt>{item.label}</dt><dd>{formatEvidence(item.value, item.label, finding.currency)}</dd>
              <small>{item.rule} · Fuente: {item.source}</small>
            </div>
          ))}
        </dl>
        <p className="intelligence-priority-reason"><strong>Por qué esta prioridad:</strong> {finding.priorityReason}</p>
      </details>
      {finding.limitations.length ? (
        <details className="intelligence-limitations">
          <summary>Limitaciones ({finding.limitations.length})</summary>
          <ul>{finding.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul>
        </details>
      ) : null}
      {finding.relatedTransactions?.length ? (
        <details className="intelligence-related-transactions" open>
          <summary>Movimientos que originan la señal ({finding.relatedTransactions.length})</summary>
          <ul>
            {finding.relatedTransactions.map((transaction) => (
              <li key={transaction.accountId + ':' + transaction.transactionId}>
                <span>
                  <strong>{transaction.payeeLabel || 'Beneficiario sin nombre'}</strong>
                  <small>{formatCivilDate(transaction.date)} · {transaction.accountName ?? finding.accountScope.label} · {transaction.categoryName ?? 'Sin categoría'}</small>
                </span>
                <strong>{money(transaction.amountMinor, transaction.currencyCode)}</strong>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function FindingMerchantReview({ finding, busyMerchant, updateMerchantReview }: {
  finding: Finding;
  busyMerchant: string;
  updateMerchantReview: (finding: Finding, action: 'set' | 'undo' | 'redo', status?: MerchantReviewStatus) => Promise<void>;
}) {
  const { merchantReview } = finding;
  if (!merchantReview) return null;
  return (
    <section className="intelligence-merchant-review" aria-label="Clasificación local del comercio">
      <div><strong>Clasificación local: {MERCHANT_REVIEW_LABELS[merchantReview.status]}</strong><p>Esta decisión es reversible y no modifica ni borra movimientos. No reconocer un comercio no confirma fraude; verifica cualquier cargo con tu banco por sus canales oficiales.</p></div>
      <div className="intelligence-actions">
        <button className="button secondary" type="button" disabled={Boolean(busyMerchant)} onClick={() => { void updateMerchantReview(finding, 'set', 'recognized'); }}>Lo reconozco</button>
        <button className="button secondary" type="button" disabled={Boolean(busyMerchant)} onClick={() => { void updateMerchantReview(finding, 'set', 'unknown'); }}>No lo reconozco</button>
        <button className="button secondary" type="button" disabled={Boolean(busyMerchant)} onClick={() => { void updateMerchantReview(finding, 'set', 'pending'); }}>Dejar pendiente</button>
        {merchantReview.canUndo ? <button className="button text-button" type="button" disabled={Boolean(busyMerchant)} onClick={() => { void updateMerchantReview(finding, 'undo'); }}>Deshacer</button> : null}
        {merchantReview.canRedo ? <button className="button text-button" type="button" disabled={Boolean(busyMerchant)} onClick={() => { void updateMerchantReview(finding, 'redo'); }}>Rehacer</button> : null}
        {busyMerchant === finding.id ? <span role="status" className="muted-label">Guardando clasificación…</span> : null}
      </div>
      {merchantReview.history.length ? <details><summary>Historial de clasificación ({merchantReview.history.length})</summary><ol>{merchantReview.history.map((revision, index) => <li key={revision.updatedAt + '-' + index}>{MERCHANT_REVIEW_LABELS[revision.status]} · {new Date(revision.updatedAt).toLocaleString('es-ES')} · {index === merchantReview.currentIndex ? 'Actual' : index > (merchantReview.currentIndex) ? 'Por rehacer' : 'Anterior'}</li>)}</ol></details> : null}
    </section>
  );
}

function FindingsPagination({ pagination, offset, loading, onChange }: {
  pagination: FindingsPayload['pagination'];
  offset: number;
  loading: boolean;
  onChange: (offset: number) => void;
}) {
  if (!pagination || pagination.total <= pagination.limit) return null;
  return (
    <nav className="tool-actions" aria-label="Páginas de hallazgos">
      <button type="button" className="button secondary" disabled={offset === 0 || loading} onClick={() => onChange(Math.max(0, offset - pagination.limit))}>Anterior</button>
      <span>{offset + 1}–{Math.min(offset + pagination.limit, pagination.total)} de {pagination.total}</span>
      <button type="button" className="button secondary" disabled={offset + pagination.limit >= pagination.total || loading} onClick={() => onChange(offset + pagination.limit)}>Siguiente</button>
    </nav>
  );
}

function FindingsState({ notice, actionError, loading, error, findingsCount, payload, invalidRange, filtered, onReset, onRetry }: {
  notice: string;
  actionError: string;
  loading: boolean;
  error: string;
  findingsCount: number;
  payload: FindingsPayload | null;
  invalidRange: boolean;
  filtered: boolean;
  onReset: () => void;
  onRetry: () => void;
}) {
  return <>
    {notice ? <p className="form-alert success" role="status">{notice}</p> : null}
    {actionError ? <p className="form-alert error" role="alert">{actionError}</p> : null}
    {loading ? <div className="loading-state" role="status"><span className="spinner" aria-hidden="true" /> Calculando hallazgos locales…</div> : null}
    {!loading && error && !invalidRange ? (
      <div className="notice notice-error" role="alert">
        <div><strong>No se ha podido cargar la inteligencia financiera</strong><p>{error}</p></div>
        <button className="button secondary" type="button" onClick={onRetry}>Reintentar</button>
      </div>
    ) : null}
    {!loading && !error && !invalidRange && findingsCount === 0 ? (
      <div className="empty-state">
        <span className="empty-symbol" aria-hidden="true" />
        <h3>{filtered ? 'No hay hallazgos con estos filtros' : 'Sin hallazgos para este periodo'}</h3>
        <p>{(payload?.warnings.length ?? 0) > 0
          ? 'No se ha detectado evidencia suficiente para generar hallazgos activos. Consulta las limitaciones del análisis.'
          : filtered ? 'Puedes consultar otros tipos o estados de revisión en el mismo periodo.'
            : 'No se ha activado ninguna regla. Esto no descarta que haya cambios que merezca la pena revisar.'}</p>
        {filtered ? <button className="button secondary" type="button" onClick={onReset}>Mostrar todos los hallazgos</button> : null}
      </div>
    ) : null}
    {payload?.warnings.length ? (
      <details className="intelligence-warnings">
        <summary>Limitaciones del análisis ({payload.warnings.length})</summary>
        <ul>{payload.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
      </details>
    ) : null}
  </>;
}

function ResultsCount({ count }: { count: number }) {
  return <span className="date-badge" role="status">{count} {count === 1 ? 'resultado' : 'resultados'}</span>;
}

function AnalysisScope({ payload, loading }: { payload: FindingsPayload | null; loading: boolean }) {
  if (loading) return <p className="intelligence-scope-note">Confirmando el ámbito del análisis…</p>;
  if (!payload) return null;
  return <dl className="intelligence-scope">
    <div><dt>Periodo analizado</dt><dd>{dateRange(payload.period)}</dd></div>
    <div><dt>Ámbito de cuentas</dt><dd>{payload.accountScope.label}</dd>
      <dd><a href="#account-scope-heading" onClick={() => document.getElementById('account-scope-heading')?.focus()}>Cambiar cuentas del análisis</a></dd>
    </div>
    <div><dt>Divisa del análisis</dt><dd>{payload.currency}</dd></div>
  </dl>;
}

function FindingsMethod({ payload }: { payload: FindingsPayload | null }) {
  return <details className="intelligence-method-note">
    <summary>Cómo interpretar un hallazgo</summary>
    <p>Un hecho observado describe los datos disponibles. Una estimación o un posible patrón necesita contexto. La prioridad indica qué revisar primero: no mide la certeza de la señal.</p>
    <p>Cada ficha muestra su periodo, sus cuentas, la regla y la fuente. Marcar un hallazgo cambia solo su estado en esta sección.</p>
    {!payload?.aiEnabled ? <p>La explicación con IA local no está activada. Los cálculos y la revisión funcionan sin ella.</p> : null}
  </details>;
}

function ReviewSummary({ metrics }: { metrics: FindingsPayload['qualityMetrics'] }) {
  return <details className="intelligence-method-note">
    <summary>Resumen de tus revisiones</summary>
    <dl className="intelligence-quality">
      <div><dt>Marcados útiles</dt><dd>{metrics.usefulCount}</dd></div>
      <div><dt>Marcados esperados</dt><dd>{metrics.expectedCount}</dd></div>
      <div><dt>Descartados</dt><dd>{metrics.dismissedCount}</dd></div>
      <div><dt>Tasa de descarte</dt><dd>{metrics.dismissalRatePercent === null ? 'Sin datos' : new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(metrics.dismissalRatePercent) + ' %'}</dd></div>
    </dl>
    <p>La tasa de descarte refleja tus decisiones de revisión, no la precisión de las reglas.</p>
  </details>;
}

function FindingFilters({
  rangeStart, rangeEnd, typeFilter, statusFilter, invalidRange, setRangeStart, setRangeEnd, setTypeFilter, setStatusFilter,
}: {
  rangeStart: string;
  rangeEnd: string;
  typeFilter: 'all' | FindingType;
  statusFilter: 'all' | ReviewStatus;
  invalidRange: boolean;
  setRangeStart: (value: string) => void;
  setRangeEnd: (value: string) => void;
  setTypeFilter: (value: 'all' | FindingType) => void;
  setStatusFilter: (value: 'all' | ReviewStatus) => void;
}) {
  const hint = invalidRange ? 'intelligence-range-error' : undefined;
  return (
    <div className="filters-panel intelligence-filters" role="group" aria-label="Filtrar hallazgos">
      <label className="field-label">Desde
        <input type="date" aria-label="Desde" aria-invalid={invalidRange} aria-describedby={hint} value={rangeStart} onChange={(event) => setRangeStart(event.currentTarget.value)} />
      </label>
      <label className="field-label">Hasta
        <input type="date" aria-label="Hasta" aria-invalid={invalidRange} aria-describedby={hint} value={rangeEnd} onChange={(event) => setRangeEnd(event.currentTarget.value)} />
      </label>
      <label className="field-label">Tipo de hallazgo
        <select value={typeFilter} onChange={(event) => setTypeFilter(event.currentTarget.value as 'all' | FindingType)}>
          <option value="all">Todos los tipos</option>
          {Object.entries(TYPE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="field-label">Estado de revisión
        <select value={statusFilter} onChange={(event) => setStatusFilter(event.currentTarget.value as ReviewStatus | 'all')}>
          <option value="new">Pendientes</option>
          <option value="all">Todos los estados</option>
          <option value="reviewed">Útiles confirmados</option>
          <option value="expected">Esperados</option>
          <option value="dismissed">Descartados</option>
          <option value="snoozed">Aplazados</option>
        </select>
      </label>
      {invalidRange ? <p className="form-alert error intelligence-range-error" id="intelligence-range-error" role="alert">Indica las dos fechas. La fecha inicial no puede ser posterior a la final.</p> : null}
    </div>
  );
}

function FindingPrioritySummary({ findings, loading, error, invalidRange }: {
  findings: readonly Finding[];
  loading: boolean;
  error: string;
  invalidRange: boolean;
}) {
  if (loading || error || invalidRange || findings.length === 0) return null;
  const priorities = ['high', 'medium', 'low'] as const;
  return <section className="finding-priority-summary" aria-labelledby="finding-priority-heading">
    <h3 id="finding-priority-heading">Prioridades en esta página</h3>
    <ul>{priorities.map(priority => {
      const count = findings.filter(finding => finding.priority === priority).length;
      const firstIndex = findings.findIndex(finding => finding.priority === priority);
      const label = <><span>{PRIORITY_LABELS[priority]}</span><strong>{count}</strong></>;
      return <li key={priority} className={'finding-priority-' + priority}>{firstIndex === -1 ? <span className="finding-priority-count">{label}</span> :
        <a href={'#finding-heading-' + firstIndex} onClick={(event) => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) document.getElementById('finding-heading-' + firstIndex)?.focus();
        }} aria-label={'Ver primer hallazgo de prioridad ' + PRIORITY_LABELS[priority] + ' (' + count + ' en esta página)'}>{label}</a>}</li>;
    })}</ul>
  </section>;
}

export function FinancialIntelligencePanel({
  startDate, endDate, refreshKey, onNavigate,
}: {
  startDate: string;
  endDate: string;
  refreshKey: number;
  onNavigate: (target: NavigationTarget, period: { startDate: string; endDate: string }, transactionIds?: readonly string[]) => void;
}) {
  const [payload, setPayload] = useState<FindingsPayload | null>(null);
  const [rangeStart, setRangeStart] = useState(startDate);
  const [rangeEnd, setRangeEnd] = useState(endDate);
  const [referenceWindows, setReferenceWindows] = useState(6);
  const [minimumAbsoluteChangeMinor, setMinimumAbsoluteChangeMinor] = useState(5_000);
  const [minimumRelativeChangePercent, setMinimumRelativeChangePercent] = useState(30);
  const [enabledAnomalyKinds, setEnabledAnomalyKinds] = useState<AnomalyKind[]>(ANOMALY_KIND_DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | FindingType>('all');
  const [statusFilter, setStatusFilter] = useState<'new' | 'all' | 'reviewed' | 'expected' | 'dismissed' | 'snoozed'>('new');
  const [offset, setOffset] = useState(0);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const invalidRange = !rangeStart || !rangeEnd || rangeStart > rangeEnd;
  const [busyFinding, setBusyFinding] = useState('');
  const [busyMerchant, setBusyMerchant] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const explanationScope = JSON.stringify([rangeStart, rangeEnd, refreshKey, referenceWindows,
    minimumAbsoluteChangeMinor, minimumRelativeChangePercent, [...enabledAnomalyKinds].sort()]);
  const { state: explanationState, reconcile: reconcileExplanations, request: requestExplanation } = useFindingExplanations();
  const currentExplanations = explanationState.scope === explanationScope ? explanationState : null;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    reconcileExplanations(explanationScope);
    if (invalidRange) {
      reconcileExplanations(explanationScope, []);
      setPayload(null);
      setLoading(false);
      return () => controller.abort();
    }
    const query = new URLSearchParams({ startDate: rangeStart, endDate: rangeEnd, referenceWindows: String(referenceWindows), minimumAbsoluteChangeMinor: String(minimumAbsoluteChangeMinor), minimumRelativeChangePercent: String(minimumRelativeChangePercent), offset: String(offset) });
    if (statusFilter !== 'all') query.set('reviewStatus', statusFilter);
    if (typeFilter !== 'all') query.set('findingType', typeFilter);
    enabledAnomalyKinds.forEach((kind) => query.append('enabledAnomalyKinds', kind));
    void fetch('/api/v1/intelligence/findings?' + query.toString(), {
      signal: controller.signal, headers: { Accept: 'application/json' },
    }).then(async (response) => {
      const result = await response.json() as ApiPayload<FindingsPayload>;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudieron calcular los hallazgos financieros.');
      return result.data;
    }).then((result) => {
      if (!controller.signal.aborted) {
        reconcileExplanations(explanationScope, result.aiEnabled ? result.findings.map(findingExplanationKey).filter((key): key is string => key !== null) : []);
        setPayload(result);
      }
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        reconcileExplanations(explanationScope, []);
        setError(cause instanceof Error ? cause.message : 'No se pudo cargar el centro de inteligencia financiera.');
        setPayload(null);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [rangeStart, rangeEnd, refreshKey, reloadKey, referenceWindows, minimumAbsoluteChangeMinor, minimumRelativeChangePercent, enabledAnomalyKinds, offset, statusFilter, typeFilter, invalidRange, explanationScope, reconcileExplanations]);

  useEffect(() => { setOffset(0); }, [rangeStart, rangeEnd, referenceWindows, minimumAbsoluteChangeMinor, minimumRelativeChangePercent, enabledAnomalyKinds, statusFilter, typeFilter]);
  useEffect(() => {
    if (payload?.pagination && offset > 0 && offset >= payload.pagination.total) {
      setOffset(Math.max(0, Math.ceil(payload.pagination.total / payload.pagination.limit) - 1) * payload.pagination.limit);
    }
  }, [payload, offset]);

  const findings = useMemo(() => (payload?.findings ?? []).filter((finding) => {
    if (typeFilter !== 'all' && finding.type !== typeFilter) return false;
    if (statusFilter !== 'all' && finding.reviewStatus !== statusFilter) return false;
    return true;
  }), [payload, typeFilter, statusFilter]);
  const filtered = statusFilter !== 'all' || typeFilter !== 'all';
  const visibleTotal = payload?.pagination?.total ?? findings.length;
  const showResultsCount = !loading && payload !== null;
  const hasAi = payload?.aiEnabled === true;

  function resetFilters(): void {
    setStatusFilter('all');
    setTypeFilter('all');
    resultsHeading.current?.focus();
  }

  async function updateReview(finding: Finding, status: 'reviewed' | 'expected' | 'dismissed' | 'snoozed'): Promise<void> {
    resultsHeading.current?.focus();
    setBusyFinding(finding.id);
    setActionError('');
    setNotice('');
    try {
      const request = await fetch('/api/v1/intelligence/review', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          findingId: finding.id, startDate: rangeStart, endDate: rangeEnd, status,
          referenceWindows, minimumAbsoluteChangeMinor, minimumRelativeChangePercent, enabledAnomalyKinds,
          ...(status === 'snoozed' ? { snoozedUntil: snoozeDate(7) } : {}),
        }),
      });
      const result = await request.json() as ApiPayload<{ findingId: string; status: ReviewStatus }>;
      if (!request.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudo guardar el estado de revisión.');
      setNotice(status === 'reviewed' ? 'Hallazgo marcado como útil.' : status === 'expected' ? 'Hallazgo marcado como esperado.' : status === 'dismissed' ? 'Hallazgo descartado.' : 'Hallazgo aplazado durante 7 días.');
      setReloadKey((value) => value + 1);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'No se pudo guardar el estado de revisión.');
    } finally {
      setBusyFinding('');
    }
  }

  async function updateMerchantReview(
    finding: Finding,
    action: 'set' | 'undo' | 'redo',
    status?: MerchantReviewStatus,
  ): Promise<void> {
    setBusyMerchant(finding.id);
    setActionError('');
    setNotice('');
    try {
      const request = await fetch('/api/v1/intelligence/merchant-review', {
        method: 'POST', headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          findingId: finding.id, startDate: rangeStart, endDate: rangeEnd, action, status,
          referenceWindows, minimumAbsoluteChangeMinor, minimumRelativeChangePercent, enabledAnomalyKinds,
        }),
      });
      const result = await request.json() as ApiPayload<{ merchantReview: NonNullable<Finding['merchantReview']> }>;
      if (!request.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudo guardar la clasificación local del comercio.');
      setNotice(action === 'undo' ? 'Se deshizo la última clasificación del comercio.' : action === 'redo'
        ? 'Se rehízo la clasificación del comercio.' : 'Clasificación local actualizada: ' + MERCHANT_REVIEW_LABELS[result.data.merchantReview.status] + '.');
      const merchantReview = result.data.merchantReview;
      setPayload((previous) => previous && { ...previous, findings: previous.findings.map((item) => item.id === finding.id ? { ...item, merchantReview } : item) });
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'No se pudo guardar la clasificación local del comercio.');
    } finally {
      setBusyMerchant('');
    }
  }

  function explainLocally(finding: Finding, key: string | null): void {
    if (key === null) return;
    void requestExplanation(explanationScope, key, async () => {
      const response = await fetch('/api/v1/intelligence/explain', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ findingId: finding.id, startDate: rangeStart, endDate: rangeEnd, referenceWindows, minimumAbsoluteChangeMinor, minimumRelativeChangePercent, enabledAnomalyKinds }),
      });
      const result = await response.json() as ApiPayload<{ findingId: string; explanation: string }>;
      if (!response.ok || result.data?.findingId !== finding.id || typeof result.data.explanation !== 'string') {
        throw new Error(result.error?.message ?? 'La explicación local no está disponible; el hallazgo calculado no cambia.');
      }
      return result.data.explanation;
    });
  }

  return (
    <section className="content-section intelligence-page" aria-labelledby="intelligence-heading">
      <FindingFilters rangeStart={rangeStart} rangeEnd={rangeEnd} typeFilter={typeFilter} statusFilter={statusFilter}
        invalidRange={invalidRange} setRangeStart={setRangeStart} setRangeEnd={setRangeEnd}
        setTypeFilter={setTypeFilter} setStatusFilter={setStatusFilter} />

      <AnalysisScope payload={payload} loading={loading} />
      <div className="intelligence-controls">
        <FindingsMethod payload={payload} />
        <AnomalySettings currency={payload?.currency} referenceWindows={referenceWindows}
          minimumAbsoluteChangeMinor={minimumAbsoluteChangeMinor} minimumRelativeChangePercent={minimumRelativeChangePercent}
          enabledAnomalyKinds={enabledAnomalyKinds} setReferenceWindows={setReferenceWindows}
          setMinimumAbsoluteChangeMinor={setMinimumAbsoluteChangeMinor} setMinimumRelativeChangePercent={setMinimumRelativeChangePercent}
          onToggleKind={(kind, checked) => setEnabledAnomalyKinds((current) => checked ? [...current, kind] : current.filter((item) => item !== kind))} />
      </div>

      <div className="intelligence-results-title">
        <h2 id="intelligence-heading" ref={resultsHeading} tabIndex={-1}>Hallazgos</h2>
        {showResultsCount ? <ResultsCount count={visibleTotal} /> : null}
      </div>
      <FindingsState notice={notice} actionError={actionError} loading={loading} error={error} invalidRange={invalidRange} filtered={filtered} onReset={resetFilters} findingsCount={findings.length} payload={payload} onRetry={() => setReloadKey((value) => value + 1)} />

      <FindingPrioritySummary findings={findings} loading={loading} error={error} invalidRange={invalidRange} />
      <div className="intelligence-list">
        {!loading && !error && !invalidRange ? findings.map((finding, index) => {
          const explanationKey = findingExplanationKey(finding);
          const localExplanation = explanationKey === null ? undefined : currentExplanations?.entries.get(explanationKey);
          return <article className={'panel intelligence-card priority-' + finding.priority} key={finding.id}>
            <div className="intelligence-card-heading">
              <div>
                <h3 id={'finding-heading-' + index} tabIndex={-1}>{finding.title}</h3>
                <div className="intelligence-badges">
                  <span className={'intelligence-priority ' + finding.priority}>Prioridad {PRIORITY_LABELS[finding.priority]}</span>
                  <span className="intelligence-confidence">{CONFIDENCE_LABELS[finding.confidence]}</span>
                  <span className="intelligence-type">{TYPE_LABELS[finding.type]}</span>
                </div>
                <p className="intelligence-card-period">{dateRange(finding.period)} · {finding.accountScope.label} · {finding.currency}</p>
              </div>
              <span className="intelligence-review-state">{REVIEW_LABELS[finding.reviewStatus]}</span>
            </div>
            <p className="intelligence-explanation">{finding.explanation}</p>
            {finding.impactMinor !== null ? <div className="intelligence-impact"><span>Importe asociado a la señal</span><strong>{money(finding.impactMinor, finding.currency)}</strong></div> : null}
            <FindingEvidenceDetails finding={finding} />
            <FindingMerchantReview finding={finding} busyMerchant={busyMerchant} updateMerchantReview={updateMerchantReview} />
            {localExplanation?.text ? <div className="intelligence-ai-note" role="status"><strong>Explicación cualitativa de IA local</strong><p>{localExplanation.text}</p><small>El cálculo determinista es la fuente de verdad; la explicación no añade evidencias.</small></div> : null}
            {localExplanation?.error ? <p className="form-alert error" role="alert">{localExplanation.error}</p> : null}
            <div className="intelligence-actions">
              <button className="button secondary" type="button" onClick={() => onNavigate(
                finding.navigationTarget, finding.period, finding.relatedTransactions?.map((transaction) => transaction.transactionId),
              )}>{findingDestinationLabel(finding)}</button>
              {hasAi ? <button className="button secondary" type="button" disabled={explanationKey === null || Boolean(currentExplanations?.pending) || !currentExplanations?.eligible.has(explanationKey)} onClick={() => explainLocally(finding, explanationKey)}>{currentExplanations?.pending?.key === explanationKey ? 'Generando explicación…' : 'Explicar con IA local'}</button> : null}
              {finding.reviewStatus === 'new' ? (
                <>
                  <button className="button secondary" type="button" disabled={Boolean(busyFinding)} onClick={() => { void updateReview(finding, 'reviewed'); }}>Marcar útil</button>
                  <button className="button secondary" type="button" disabled={Boolean(busyFinding)} onClick={() => { void updateReview(finding, 'expected'); }}>Marcar como esperado</button>
                  <button className="button secondary" type="button" disabled={Boolean(busyFinding)} onClick={() => { void updateReview(finding, 'snoozed'); }}>Aplazar 7 días</button>
                  <button className="button text-button" type="button" disabled={Boolean(busyFinding)} onClick={() => { void updateReview(finding, 'dismissed'); }}>Descartar</button>
                </>
              ) : null}
              {busyFinding === finding.id ? <span role="status" className="muted-label">Guardando…</span> : null}
            </div>
          </article>;
        }) : null}
      </div>
      <FindingsPagination pagination={payload?.pagination} offset={offset} loading={loading} onChange={(next) => {
        setOffset(next);
        resultsHeading.current?.focus();
      }} />
      {payload && showResultsCount ? <ReviewSummary metrics={payload.qualityMetrics} /> : null}
      {payload?.calculatedAt ? <p className="section-footnote">Calculado el {formatCivilDate(payload.calculatedAt.slice(0, 10))}. Sin telemetría ni notificaciones externas.</p> : null}
    </section>
  );
}
