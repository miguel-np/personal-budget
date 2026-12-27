import { useEffect, useRef, useState } from 'react';
import { formatMoney } from './finance-format.js';
import { ledgerAmountInput, parseLedgerAmount } from './ledger-amount.js';
import { budgetKnownMinor, knownBudgetObservation } from './budget-net-evidence.js';
import { currentAlertCategories, verifiedCurrentAlerts } from './budget-current-alerts.js';

type Metric = 'percent_used' | 'remaining_minor' | 'overspend_minor' | 'overspend_percent';
interface Rule { id: string; categoryId: string; metric: Metric; threshold: number; enabled: boolean; }
interface Category { categoryId: string; categoryName: string; budgetedMinor: number | null; spentMinor: number | null; netSpentMinor?: number | null; netPercentUsed?: number | null; availableMinor: number | null; state: 'budgeted' | 'zero' | 'unbudgeted' | 'unknown'; hidden?: boolean; isIncome?: boolean; }
interface Alert { eventId: string; ruleId: string; categoryId: string; categoryName: string; metric: Metric; threshold: number; observedValue: number; month: string; message: string; status: 'active'; currency: string; }
export interface AlertsData { month: string; evaluatedAt: string; currency: string; rules: readonly Rule[]; alerts: readonly Alert[]; categories: readonly Category[]; warnings: readonly string[]; }
interface ApiPayload<T> { data?: T; error?: { message?: string } }
const metricLabels: Record<Metric, string> = {
  percent_used: 'Porcentaje consumido',
  remaining_minor: 'Importe restante de la asignación del mes (por debajo del umbral)',
  overspend_minor: 'Exceso absoluto sobre presupuesto',
  overspend_percent: 'Exceso relativo sobre presupuesto',
};
function isPercentageMetric(metric: Metric): boolean {
  return metric === 'percent_used' || metric === 'overspend_percent';
}
function parseThreshold(value: string, metric: Metric): number {
  if (isPercentageMetric(metric)) {
    const raw = Number(value);
    const rounded = Math.round(raw);
    if (!Number.isFinite(raw) || raw < 0 || rounded < 1 || rounded > 500) throw new Error('El porcentaje debe estar entre 1 % y 500 %.');
    return rounded;
  }
  const exact = parseLedgerAmount(value);
  if (exact === null) throw new Error('Introduce un importe válido con un máximo de dos decimales.');
  if (metric === 'overspend_minor' && exact === 0) throw new Error('El umbral de exceso debe ser mayor que cero.');
  if (exact > 1_000_000_000_000) throw new Error('El umbral supera el rango permitido.');
  return exact;
}
function thresholdLabel(rule: Rule, currency: string): string {
  return isPercentageMetric(rule.metric) ? rule.threshold + ' %' : formatMoney(rule.threshold, currency);
}
function shouldPreserveRules(preserve: boolean, initialized: boolean, dirty: boolean): boolean {
  return preserve && initialized && dirty;
}
function displayObserved(alert: Alert): string {
  return isPercentageMetric(alert.metric) ? alert.observedValue + ' %' : formatMoney(alert.observedValue, alert.currency);
}
function dateAfter(days: number): string {
  const date = new Date(); date.setDate(date.getDate() + days);
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}
function noEvaluatedAlerts(data: AlertsData, categories: readonly Category[]): string {
  if (!data.rules.some(rule => categories.some(category => category.categoryId === rule.categoryId && knownBudgetObservation(rule, category) !== null))) {
    return 'No hay reglas evaluables en este periodo. Deben estar habilitadas y disponer de importes comprobados.';
  }
  return 'No hay avisos activos de las reglas que se han podido evaluar. Los avisos revisados o pospuestos no se muestran.';
}
function evaluationMatches(confirmed: boolean, data: AlertsData, month: string): boolean {
  return confirmed && data.month === month;
}
function BudgetCurrentAlerts({ data, currency, confirmed, blocked, onCategoryLink, onDecision }: {
  data: AlertsData; currency: string; confirmed: boolean; blocked: boolean; onCategoryLink: ((id: string) => void) | undefined;
  onDecision: (alert: Alert, status: 'dismissed' | 'snoozed') => void;
}) {
  const alerts = confirmed ? verifiedCurrentAlerts(data, currency) : [];
  const withheld = alerts.length !== data.alerts.length;
  const unavailable = !confirmed || data.currency !== currency;
  return <div className="suggestion-block">
    <h4>Avisos del periodo ({alerts.length})</h4>
    {withheld && <p className="form-alert warning" role="note">Hay avisos que no se han podido comprobar con los importes de este periodo. No se muestran como activos.</p>}
    {unavailable && !withheld && <p className="form-alert warning" role="note">No se ha podido confirmar la evaluación de avisos de este periodo.</p>}
    {alerts.length === 0 && !withheld && !unavailable && <p className="muted-copy">{noEvaluatedAlerts(data, currentAlertCategories(data))}</p>}
    {alerts.map(alert => {
      const category = data.categories.find(item => item.categoryId === alert.categoryId);
      const displayBudgetValue = (value: number | null | undefined) => {
        const confirmed = budgetKnownMinor(value);
        return confirmed === null ? 'Desconocido' : formatMoney(confirmed, data.currency);
      };
      return <div className="comparison-row budget-alert-event" key={alert.eventId}>
        <div><strong>{alert.categoryName}</strong><span>{alert.message}</span>
          <span>Asignado: {displayBudgetValue(category?.budgetedMinor)} · Gasto neto: {displayBudgetValue(category?.netSpentMinor)} · Disponible: {displayBudgetValue(category?.availableMinor)}</span>
          <a href={'#budget-category-' + encodeURIComponent(alert.categoryId)} onClick={() => onCategoryLink?.(alert.categoryId)}>Ver detalle en Presupuestos</a>
        </div>
        <div className="comparison-meta">
          <span>Observado: {displayObserved(alert)} · Umbral: {thresholdLabel({ id: alert.ruleId, categoryId: alert.categoryId, metric: alert.metric, threshold: alert.threshold, enabled: true }, alert.currency)}</span>
          <div className="button-row">
            <button className="button small" type="button" disabled={blocked} onClick={() => onDecision(alert, 'snoozed')}>Posponer 7 días</button>
            <button className="button small" type="button" disabled={blocked} onClick={() => onDecision(alert, 'dismissed')}>Silenciar periodo</button>
          </div>
        </div>
      </div>;
    })}
  </div>;
}

export function BudgetAlertsPanel({ month, currency, catalogRevision = 0, catalogBusy = false, onCategoryLink, onWritePending, onEvaluation }: { month: string; currency: string; catalogRevision?: number; catalogBusy?: boolean; onCategoryLink?: (id: string) => void; onWritePending: (pending: boolean) => void; onEvaluation: (data: AlertsData | null) => void }) {
  const [metadataCurrent, setMetadataCurrent] = useState(false);
  const [data, setData] = useState<AlertsData | null>(null);
  const [rules, setRules] = useState<readonly Rule[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [metric, setMetric] = useState<Metric>('percent_used');
  const [threshold, setThreshold] = useState('80');
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const lifetime = useRef<AbortController | null>(null);
  const previousRevision = useRef(catalogRevision);
  const rulesInitialized = useRef(false);
  const rulesDirty = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load(signal: AbortSignal, preserveRules = false): Promise<void> {
    if (signal.aborted) return;
    onEvaluation(null); setMetadataCurrent(false);
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/v1/budget-alerts?month=' + encodeURIComponent(month), { headers: { Accept: 'application/json' }, signal });
      const payload = await response.json() as ApiPayload<AlertsData>;
      if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'No se pudieron evaluar las alertas presupuestarias.');
      if (signal.aborted) return;
      const next = payload.data;
      if (!Array.isArray(next.alerts) || !Array.isArray(next.rules) || !Array.isArray(next.categories) || !Array.isArray(next.warnings)) {
        throw new Error('La API no devolvió una evaluación de alertas válida.');
      }
      if (next.month !== month || next.alerts.some(alert => !alert || alert.month !== month)) {
        throw new Error('Las alertas recibidas no corresponden al mes seleccionado.');
      }
      setData(next); setMetadataCurrent(next.currency === currency); onEvaluation({ ...next, alerts: verifiedCurrentAlerts(next, currency) });
      if (!shouldPreserveRules(preserveRules, rulesInitialized.current, rulesDirty.current)) {
        setRules(next.rules);
        rulesDirty.current = false;
      }
      rulesInitialized.current = true;
      setCategoryId(current => current || currentAlertCategories(next).find((item) => !item.hidden)?.categoryId || '');
    } catch (cause) { if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudieron cargar las alertas.'); }
    finally { if (!signal.aborted) setBusy(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const preserveRules = previousRevision.current !== catalogRevision;
    previousRevision.current = catalogRevision;
    void load(controller.signal, preserveRules);
    return () => { controller.abort(); onEvaluation(null); onWritePending(false); };
  }, [month, currency, catalogRevision, onWritePending, onEvaluation]);

  function addRule(): void {
    if (catalogBusy) return;
    if (!data || !currentAlertCategories(data).some(category => category.categoryId === categoryId)) {
      setError('Selecciona una categoría de gasto visible.');
      return;
    }
    let thresholdValue: number;
    try { thresholdValue = parseThreshold(threshold, metric); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Introduce un umbral válido.'); return; }
    if (rules.some((rule) => rule.id !== editingRuleId && rule.categoryId === categoryId && rule.metric === metric)) {
      setError('Ya existe una regla para esa categoría y métrica.'); return;
    }
    rulesDirty.current = true;
    if (editingRuleId) {
      setRules((current) => current.map((rule) => rule.id === editingRuleId
        ? { ...rule, id: crypto.randomUUID(), categoryId, metric, threshold: thresholdValue }
        : rule));
      setEditingRuleId(null);
    } else {
      setRules((current) => [...current, { id: crypto.randomUUID(), categoryId, metric, threshold: thresholdValue, enabled: true }]);
    }
    setError('');
  }

  async function saveRules(): Promise<void> {
    const signal = lifetime.current?.signal;
    if (busy || catalogBusy || !signal || signal.aborted) return;
    onWritePending(true);
    onEvaluation(null); setMetadataCurrent(false);
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/v1/budget-alerts/rules', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ rules }),
      });
      const payload = await response.json() as ApiPayload<readonly Rule[]>;
      if (!response.ok) throw new Error(payload.error?.message ?? 'No se pudieron guardar las reglas.');
      if (signal.aborted) return;
      setNotice('Reglas guardadas en el almacenamiento local. Se evaluarán al consultar este periodo.');
      await load(signal);
    } catch (cause) { if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudieron guardar las reglas.'); }
    finally { if (!signal.aborted) { setBusy(false); onWritePending(false); } }
  }

  async function decide(alert: Alert, status: 'dismissed' | 'snoozed'): Promise<void> {
    const signal = lifetime.current?.signal;
    if (busy || catalogBusy || !signal || signal.aborted) return;
    onWritePending(true);
    onEvaluation(null); setMetadataCurrent(false);
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/v1/budget-alerts/events/' + encodeURIComponent(alert.eventId), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          ruleId: alert.ruleId, categoryId: alert.categoryId, month: alert.month, status,
          ...(status === 'snoozed' ? { snoozedUntil: dateAfter(7) } : {}),
        }),
      });
      const payload = await response.json() as ApiPayload<unknown>;
      if (!response.ok) throw new Error(payload.error?.message ?? 'No se pudo actualizar la alerta.');
      if (signal.aborted) return;
      setNotice(status === 'snoozed' ? 'Aviso pospuesto siete días.' : 'Aviso silenciado para este periodo.');
      await load(signal, true);
    } catch (cause) { if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo actualizar la alerta.'); }
    finally { if (!signal.aborted) { setBusy(false); onWritePending(false); } }
  }

  return (
    <article className="panel planning-panel">
      <div className="panel-heading"><div><h3>Alertas presupuestarias locales</h3></div><span className="date-badge">{month}</span></div>
      <p className="section-footnote">Los avisos aparecen aquí al consultar el mes. No modifican asignaciones ni envían notificaciones externas.</p>
      <details className="budget-alert-help"><summary>¿Cómo se guarda una regla?</summary><p>Elige una categoría, la medida y el umbral. El importe restante compara lo asignado en este mes con el gasto neto; no incluye arrastres. Para importes, usa como máximo dos decimales. Si quieres un umbral restante de cero, escribe 0. Añade la regla y después pulsa «Guardar reglas» para aplicarla. Las reglas se guardan como preferencias locales y se aplican al consultar el presupuesto.</p></details>
      {busy && !data ? <p role="status">Consultando los avisos del mes…</p> : null}
      {data ? <p className="section-footnote">Última evaluación: {new Date(data.evaluatedAt).toLocaleString('es-ES')} · periodo {data.month} · divisa {data.currency}.</p> : null}
      {data ? (
        <>
          <div className="suggestion-block">
            <h4>Reglas configuradas ({rules.length})</h4>
            {rules.map((rule) => {
              const category = data.categories.find((item) => item.categoryId === rule.categoryId);
              return (
                <div className="comparison-row" key={rule.id}>
                  <div><strong>{category?.categoryName ?? rule.categoryId}</strong><span>{metricLabels[rule.metric]} · {thresholdLabel(rule, data.currency)}</span>
                    {category?.hidden ? <span>No se evalúa mientras la categoría o su grupo estén ocultos.</span> : null}
                  </div>
                  <div className="comparison-meta">
                    <label className="field-label compact-label"><input type="checkbox" checked={rule.enabled} onChange={(event) => {
                      rulesDirty.current = true;
                      const enabled = event.currentTarget.checked;
                      setRules((current) => current.map((item) => item.id === rule.id ? { ...item, enabled } : item));
                    }} /> {category?.hidden ? 'Regla habilitada' : 'Regla activa'}</label>
                    <button className="button small" type="button" disabled={busy || catalogBusy || category?.hidden} onClick={() => {
                      setEditingRuleId(rule.id); setCategoryId(rule.categoryId); setMetric(rule.metric);
                      setThreshold(isPercentageMetric(rule.metric) ? String(rule.threshold) : ledgerAmountInput(rule.threshold));
                      setError('');
                    }}>Editar</button>
                    <button className="button small" type="button" disabled={busy || catalogBusy} onClick={() => {
                      rulesDirty.current = true;
                      setRules((current) => current.filter((item) => item.id !== rule.id));
                      if (editingRuleId === rule.id) setEditingRuleId(null);
                    }}>Eliminar</button>
                  </div>
                </div>
              );
            })}
            <div className="form-grid">
              <label className="field-label">Categoría
                <select value={categoryId} onChange={(event) => setCategoryId(event.currentTarget.value)}>
                  <option value="">Seleccionar…</option>
                  {currentAlertCategories(data).map((category) => <option value={category.categoryId} key={category.categoryId}>{category.categoryName}</option>)}
                </select>
              </label>
              <label className="field-label">Qué medir
                <select value={metric} onChange={(event) => setMetric(event.currentTarget.value as Metric)}>
                  {Object.entries(metricLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                </select>
              </label>
              <label className="field-label">Umbral {isPercentageMetric(metric) ? '(%)' : '(' + (data.currency ?? currency) + ')'}
                <input type={isPercentageMetric(metric) ? 'number' : 'text'} inputMode={isPercentageMetric(metric) ? 'numeric' : 'decimal'}
                  value={threshold} onChange={(event) => setThreshold(event.currentTarget.value)} />
              </label>
            </div>
            <div className="button-row">
              <button className="button secondary" type="button" disabled={busy || catalogBusy} onClick={addRule}>{editingRuleId ? 'Actualizar regla' : 'Añadir regla'}</button>
              {editingRuleId ? <button className="button small" type="button" disabled={busy || catalogBusy} onClick={() => setEditingRuleId(null)}>Cancelar edición</button> : null}
              <button className="button primary" type="button" disabled={busy || catalogBusy} onClick={() => void saveRules()}>{busy ? 'Guardando…' : 'Guardar reglas'}</button>
            </div>
          </div>
          <BudgetCurrentAlerts data={data} currency={currency} confirmed={evaluationMatches(metadataCurrent, data, month)} blocked={busy || catalogBusy}
            onCategoryLink={onCategoryLink} onDecision={(alert, status) => void decide(alert, status)} />
          {data.warnings.map((warning) => <p className="form-alert warning" role="note" key={warning}>{warning}</p>)}
        </>
      ) : null}
      {error ? <p className="form-alert error" role="alert">{error}</p> : null}
      {notice ? <p className="form-alert" role="status">{notice}</p> : null}
    </article>
  );
}
