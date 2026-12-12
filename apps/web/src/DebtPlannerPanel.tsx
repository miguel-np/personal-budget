import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { DebtRepaymentMonthlyRow, DebtRepaymentScenario, DebtStrategyComparison, Strategy } from './debt-planner-contract.js';
interface DebtRecord {
  id: string;
  name: string;
  currency: string;
  balanceMinor: number;
  annualAprBps: number;
  minimumPaymentMinor: number;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}
interface ApiPayload<T> {
  data?: T;
  error?: { code?: string; message?: string };
}
interface DebtDraft {
  name: string;
  currency: string;
  balance: string;
  annualApr: string;
  minimumPayment: string;
}
function fractionDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('es-ES', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

function parseMinor(value: string, currency: string, label: string): number {
  const digits = fractionDigits(currency);
  const normalized = value.trim().replace(/\s/g, '').replace(',', '.');
  const match = /^(\d+)(?:\.(\d+))?$/.exec(normalized);
  if (!match || (match[2]?.length ?? 0) > digits) {
    throw new Error(label + ': introduce un importe válido con hasta ' + digits + ' decimales y sin separadores de miles.');
  }
  const scale = 10n ** BigInt(digits);
  const fraction = (match[2] ?? '').padEnd(digits, '0');
  const amount = BigInt(match[1]!) * scale + BigInt(fraction || '0');
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(label + ': el importe supera el rango seguro.');
  return Number(amount);
}

function amountInput(amountMinor: number, currency: string): string {
  const digits = fractionDigits(currency);
  const scale = 10n ** BigInt(digits);
  const amount = BigInt(amountMinor);
  const whole = (amount / scale).toString();
  if (digits === 0) return whole;
  return whole + '.' + (amount % scale).toString().padStart(digits, '0');
}

function parseAprBps(value: string): number {
  const normalized = value.trim().replace(',', '.');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error('TAE/APR: introduce un porcentaje con hasta dos decimales.');
  const bps = BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0') || '0');
  if (bps > 100_000n) throw new Error('TAE/APR: el máximo permitido es 1000 %.');
  return Number(bps);
}

function aprInput(annualAprBps: number): string {
  return (annualAprBps / 100).toFixed(2);
}

function emptyDraft(currency: string): DebtDraft {
  return { name: '', currency, balance: '', annualApr: '', minimumPayment: '' };
}

function apiError(payload: ApiPayload<unknown>): string {
  return payload.error?.message ?? 'La API local no pudo completar la operación.';
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = await response.json() as ApiPayload<T>;
  if (!response.ok || payload.data === undefined) throw new Error(apiError(payload));
  return payload.data;
}

function money(amountMinor: number, currency: string): string {
  const digits = fractionDigits(currency);
  const scale = 10n ** BigInt(digits);
  const amount = BigInt(amountMinor);
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(digits, '0');
  try {
    const formatter = new Intl.NumberFormat('es-ES', {
      style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits,
    });
    return formatter.formatToParts(whole)
      .map((part) => part.type === 'fraction' ? fraction : part.value).join('');
  } catch {
    const grouped = new Intl.NumberFormat('es-ES').format(whole);
    const decimal = digits
      ? new Intl.NumberFormat('es-ES', { minimumFractionDigits: 1 }).formatToParts(0).find((part) => part.type === 'decimal')?.value ?? ','
      : '';
    return grouped + (digits ? decimal + fraction : '') + ' ' + currency;
  }
}

function civilDate(value: string | null): string {
  if (!value) return 'No estimada';
  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(value + 'T12:00:00.000Z'));
}

function strategyLabel(strategy: Strategy): string {
  if (strategy === 'snowball') return 'Bola de nieve';
  if (strategy === 'avalanche') return 'Avalancha';
  return 'Híbrida';
}

function statusLabel(status: DebtRepaymentScenario['status']): string {
  if (status === 'paid_off') return 'Deudas liquidadas';
  if (status === 'non_convergent') return 'La deuda no disminuye';
  return 'Horizonte agotado';
}

function scenarioFor(comparison: DebtStrategyComparison, strategy: Strategy): DebtRepaymentScenario | null {
  return strategy === 'hybrid' ? comparison.hybrid : comparison[strategy];
}

function ScheduleTable({ rows, currency }: { rows: readonly DebtRepaymentMonthlyRow[]; currency: string }) {
  return (
    <div className="debt-table-scroll" role="region" tabIndex={0} aria-label="Evolución mensual de la deuda">
      <table className="debt-schedule-table">
        <caption className="sr-only">Evolución mensual de saldos, intereses y pagos</caption>
        <thead>
          <tr>
            <th scope="col">Mes</th>
            <th scope="col">Saldo inicial</th>
            <th scope="col">Intereses</th>
            <th scope="col">Principal amortizado</th>
            <th scope="col">Pago total</th>
            <th scope="col">Saldo final</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.month}>
              <th scope="row">{row.month}</th>
              <td>{money(row.openingBalanceMinor, currency)}</td>
              <td>{money(row.interestAccruedMinor, currency)}</td>
              <td>{money(row.principalAmortizedMinor, currency)}</td>
              <td>{money(row.totalPaidMinor, currency)}</td>
              <td>{money(row.closingBalanceMinor, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface DebtRecordListProps {
  debts: readonly DebtRecord[];
  activeCount: number;
  loading: boolean;
  busy: boolean;
  onEdit: (debt: DebtRecord) => void;
  onStatusChange: (debt: DebtRecord) => void;
}

function DebtRecordList({ debts, activeCount, loading, busy, onEdit, onStatusChange }: DebtRecordListProps) {
  return (
    <article className="panel debt-management-panel" aria-labelledby="debt-management-heading">
      <div className="panel-heading">
        <div><p className="eyebrow">OBLIGACIONES REGISTRADAS</p><h4 id="debt-management-heading">Tus deudas</h4></div>
        <span className="date-badge">{activeCount} activas</span>
      </div>
      {loading ? <p className="muted-copy" role="status">Cargando deudas locales…</p> : null}
      {!loading && debts.length === 0 ? (
        <p className="muted-copy">Todavía no hay deudas registradas. Añade manualmente el saldo, el APR nominal y el pago mínimo indicados por tu entidad.</p>
      ) : null}
      <div className="debt-record-list">
        {debts.map((debt) => (
          <article className={'debt-record' + (debt.status === 'archived' ? ' is-archived' : '')} key={debt.id}>
            <div className="debt-record-main">
              <strong>{debt.name}</strong>
              <span>{money(debt.balanceMinor, debt.currency)} · APR {aprInput(debt.annualAprBps)} % · Mínimo {money(debt.minimumPaymentMinor, debt.currency)}</span>
              {debt.status === 'archived' ? <span className="debt-archived-label">Archivada · excluida de las simulaciones</span> : null}
            </div>
            <div className="button-row debt-record-actions">
              <button className="button secondary small" type="button" disabled={busy} onClick={() => onEdit(debt)}>Editar</button>
              <button className="button small" type="button" disabled={busy} onClick={() => onStatusChange(debt)}>
                {debt.status === 'active' ? 'Archivar' : 'Reactivar'}
              </button>
            </div>
          </article>
        ))}
      </div>
    </article>
  );
}

interface DebtEditorPanelProps {
  draft: DebtDraft;
  editing: boolean;
  busy: boolean;
  onDraftChange: (field: keyof DebtDraft, value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function DebtEditorPanel({ draft, editing, busy, onDraftChange, onSubmit, onCancel }: DebtEditorPanelProps) {
  return (
    <article className="panel debt-form-panel" aria-labelledby="debt-form-heading">
      <div className="panel-heading">
        <div><p className="eyebrow">{editing ? 'EDICIÓN' : 'ALTA MANUAL'}</p><h4 id="debt-form-heading">{editing ? 'Editar deuda' : 'Registrar una deuda'}</h4></div>
      </div>
      <form className="form-grid debt-form" onSubmit={onSubmit}>
        <label className="field-label">
          Nombre
          <input value={draft.name} required maxLength={100} onChange={(event) => onDraftChange('name', event.currentTarget.value)} />
        </label>
        <label className="field-label">
          Divisa
          <input value={draft.currency} required minLength={3} maxLength={3} autoCapitalize="characters" placeholder="EUR" onChange={(event) => onDraftChange('currency', event.currentTarget.value.toUpperCase())} />
        </label>
        <label className="field-label">
          Saldo pendiente
          <input value={draft.balance} required inputMode="decimal" placeholder="0,00" onChange={(event) => onDraftChange('balance', event.currentTarget.value)} />
        </label>
        <label className="field-label">
          APR nominal anual (%)
          <input value={draft.annualApr} required inputMode="decimal" placeholder="12,50" onChange={(event) => onDraftChange('annualApr', event.currentTarget.value)} />
        </label>
        <label className="field-label">
          Pago mínimo mensual
          <input value={draft.minimumPayment} required inputMode="decimal" placeholder="0,00" onChange={(event) => onDraftChange('minimumPayment', event.currentTarget.value)} />
        </label>
        <div className="button-row debt-form-actions">
          <button className="button primary" type="submit" disabled={busy}>{busy ? 'Guardando…' : editing ? 'Guardar cambios' : 'Añadir deuda'}</button>
          {editing ? <button className="button secondary" type="button" disabled={busy} onClick={onCancel}>Cancelar edición</button> : null}
        </div>
      </form>
      <p className="section-footnote">Introduce las condiciones que hayas comprobado. No se infieren tipos, cuotas ni saldos a partir de movimientos o nombres de cuentas.</p>
    </article>
  );
}

interface DebtSimulationFormProps {
  currencies: readonly string[];
  selectedCurrency: string;
  selectedDebts: readonly DebtRecord[];
  monthlyExtra: string;
  startMonth: string;
  horizonMonths: string;
  hybridFirstDebtId: string;
  busy: boolean;
  onCurrencyChange: (value: string) => void;
  onExtraChange: (value: string) => void;
  onStartMonthChange: (value: string) => void;
  onHorizonChange: (value: string) => void;
  onHybridDebtChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

function DebtSimulationForm({
  currencies, selectedCurrency, selectedDebts, monthlyExtra, startMonth,
  horizonMonths, hybridFirstDebtId, busy, onCurrencyChange, onExtraChange,
  onStartMonthChange, onHorizonChange, onHybridDebtChange, onSubmit,
}: DebtSimulationFormProps) {
  return (
    <article className="panel debt-simulation-panel" aria-labelledby="debt-simulation-heading">
      <div className="panel-heading">
        <div><p className="eyebrow">COMPARADOR</p><h4 id="debt-simulation-heading">Comparar estrategias de amortización</h4></div>
      </div>
      <form className="form-grid debt-simulation-form" onSubmit={onSubmit}>
        <label className="field-label">
          Divisa de la simulación
          <select value={selectedCurrency} required disabled={currencies.length === 0} onChange={(event) => onCurrencyChange(event.currentTarget.value)}>
            {currencies.map((code) => <option value={code} key={code}>{code}</option>)}
          </select>
        </label>
        <label className="field-label">
          Importe adicional mensual
          <input value={monthlyExtra} required inputMode="decimal" onChange={(event) => onExtraChange(event.currentTarget.value)} />
        </label>
        <label className="field-label">
          Primer mes simulado
          <input type="month" value={startMonth} required onChange={(event) => onStartMonthChange(event.currentTarget.value)} />
        </label>
        <label className="field-label">
          Horizonte (meses, máximo 600)
          <input type="number" min={1} max={600} step={1} value={horizonMonths} required onChange={(event) => onHorizonChange(event.currentTarget.value)} />
        </label>
        <label className="field-label">
          Deuda inicial para la estrategia híbrida
          <select value={hybridFirstDebtId} onChange={(event) => onHybridDebtChange(event.currentTarget.value)}>
            <option value="">Selecciona una deuda explícitamente…</option>
            {selectedDebts.map((debt) => <option value={debt.id} key={debt.id}>{debt.name}</option>)}
          </select>
        </label>
        <div className="button-row debt-simulation-actions">
          <button className="button primary" type="submit" disabled={busy || selectedDebts.length === 0}>{busy ? 'Calculando…' : hybridFirstDebtId ? 'Comparar las tres estrategias' : 'Comparar bola de nieve y avalancha'}</button>
        </div>
      </form>
      <p className="section-footnote">El importe adicional es una decisión explícita del usuario; no se deduce del saldo de las cuentas ni del flujo de caja. La comparación solo incluye deudas activas de la divisa elegida.</p>
    </article>
  );
}

interface DebtComparisonPanelProps {
  comparison: DebtStrategyComparison;
  selectedStrategy: Strategy;
  onStrategyChange: (strategy: Strategy) => void;
}

function DebtComparisonPanel({ comparison, selectedStrategy, onStrategyChange }: DebtComparisonPanelProps) {
  const scenarios = [comparison.snowball, comparison.avalanche, comparison.hybrid].filter(
    (scenario): scenario is DebtRepaymentScenario => scenario !== null,
  );
  const bestInterest = Math.min(...scenarios.map((scenario) => scenario.totalInterestAccruedMinor));
  const bestDuration = Math.min(...scenarios.map((scenario) => scenario.monthsSimulated));
  const selected = scenarioFor(comparison, selectedStrategy);

  return (
    <div className="debt-comparison-results" aria-live="polite">
      <div className="debt-strategy-grid">
        {(['snowball', 'avalanche', 'hybrid'] as const).map((strategy) => {
          const scenario = scenarioFor(comparison, strategy);
          const isSelected = selectedStrategy === strategy;
          return (
            <button
              className={'debt-strategy-card' + (isSelected ? ' is-selected' : '')}
              type="button"
              key={strategy}
              disabled={!scenario}
              aria-pressed={isSelected}
              onClick={() => onStrategyChange(strategy)}
            >
              <span>{strategyLabel(strategy)}</span>
              {scenario ? (
                <>
                  <strong>{money(scenario.totalInterestAccruedMinor, scenario.currency)}</strong>
                  <small>Intereses estimados</small>
                  <small>{statusLabel(scenario.status)} · {scenario.monthsSimulated} meses</small>
                  <small>Liquidación: {civilDate(scenario.estimatedPayoffDate)}</small>
                </>
              ) : <small>Elige una deuda inicial para activar esta estrategia.</small>}
            </button>
          );
        })}
      </div>
      {comparison.warnings.map((warning) => <p className="form-alert warning" role="note" key={warning}>{warning}</p>)}

      {selected ? (
        <section className="debt-selected-result" aria-labelledby="debt-selected-result-heading">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">DETALLE · {strategyLabel(selectedStrategy).toUpperCase()}</p>
              <h5 id="debt-selected-result-heading">{statusLabel(selected.status)}</h5>
            </div>
          </div>
          <div className="stats-grid debt-metrics">
            <article className="forecast-metric"><p className="eyebrow">INTERESES ACUMULADOS</p><strong>{money(selected.totalInterestAccruedMinor, selected.currency)}</strong></article>
            <article className="forecast-metric"><p className="eyebrow">TOTAL PAGADO</p><strong>{money(selected.totalPaidMinor, selected.currency)}</strong></article>
            <article className="forecast-metric"><p className="eyebrow">PRINCIPAL AMORTIZADO</p><strong>{money(selected.totalPrincipalAmortizedMinor, selected.currency)}</strong></article>
            <article className="forecast-metric"><p className="eyebrow">FECHA ESTIMADA</p><strong>{civilDate(selected.estimatedPayoffDate)}</strong></article>
          </div>
          <p className="section-footnote">
            Diferencia frente a la estrategia más favorable: intereses adicionales de
            {' '}{money(selected.totalInterestAccruedMinor - bestInterest, selected.currency)}
            {' '}y duración adicional de {selected.monthsSimulated - bestDuration} meses.
          </p>
          {selected.warnings.map((warning) => <p className="form-alert warning" role="note" key={warning}>{warning}</p>)}
          <h6>Evolución mensual</h6>
          <ScheduleTable rows={selected.monthlySchedule} currency={selected.currency} />
          <h6>Resultado por deuda</h6>
          <div className="debt-table-scroll" role="region" tabIndex={0} aria-label="Resultado de amortización por deuda">
            <table className="debt-schedule-table">
              <caption className="sr-only">Saldo final, intereses y fecha estimada por deuda</caption>
              <thead><tr><th scope="col">Deuda</th><th scope="col">Saldo final</th><th scope="col">Intereses</th><th scope="col">Total pagado</th><th scope="col">Liquidación estimada</th></tr></thead>
              <tbody>{selected.debts.map((debt) => (
                <tr key={debt.id}>
                  <th scope="row">{debt.name}</th>
                  <td>{money(debt.finalBalanceMinor, debt.currency)}</td>
                  <td>{money(debt.totalInterestAccruedMinor, debt.currency)}</td>
                  <td>{money(debt.totalPaidMinor, debt.currency)}</td>
                  <td>{civilDate(debt.estimatedPayoffDate)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <h6>Supuestos de cálculo</h6>
          <ul className="debt-assumptions">{selected.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul>
        </section>
      ) : (
        <p className="muted-copy" role="status">Para calcular la estrategia híbrida, selecciona expresamente la deuda que quieres priorizar.</p>
      )}
    </div>
  );
}

function useDebtRecords(reloadKey: number): {
  readonly debts: readonly DebtRecord[];
  readonly loading: boolean;
  readonly loadError: string;
} {
  const [debts, setDebts] = useState<readonly DebtRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    void apiRequest<{ debts: DebtRecord[] }>('/api/v1/planning/debts')
      .then((result) => { if (!cancelled) setDebts(result.debts); })
      .catch((caught: unknown) => {
        if (!cancelled) setLoadError(caught instanceof Error ? caught.message : 'No se pudieron cargar las deudas locales.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [reloadKey]);

  return { debts, loading, loadError };
}

function buildDebtInput(draft: DebtDraft) {
  const currency = draft.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('La divisa debe ser un código de tres letras, por ejemplo EUR.');
  return {
    name: draft.name.trim(),
    currency,
    balanceMinor: parseMinor(draft.balance, currency, 'Saldo pendiente'),
    annualAprBps: parseAprBps(draft.annualApr),
    minimumPaymentMinor: parseMinor(draft.minimumPayment, currency, 'Pago mínimo mensual'),
  };
}

function buildDebtSimulationInput(
  debts: readonly DebtRecord[],
  selectedCurrency: string,
  monthlyExtra: string,
  startMonth: string,
  horizonMonths: string,
  hybridFirstDebtId: string,
) {
  if (!debts.length) throw new Error('No hay deudas activas en la divisa seleccionada.');
  const horizon = Number(horizonMonths);
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 600) {
    throw new Error('El horizonte debe estar entre 1 y 600 meses.');
  }
  return {
    currency: selectedCurrency,
    monthlyExtraMinor: parseMinor(monthlyExtra, selectedCurrency, 'Importe adicional mensual'),
    startMonth,
    horizonMonths: horizon,
    hybridFirstDebtId: hybridFirstDebtId || null,
  };
}

export function DebtPlannerPanel({ currency }: { currency: string }) {
  const [reloadKey, setReloadKey] = useState(0);
  const { debts, loading, loadError } = useDebtRecords(reloadKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DebtDraft>(() => emptyDraft(currency));
  const [selectedCurrency, setSelectedCurrency] = useState(currency);
  const [monthlyExtra, setMonthlyExtra] = useState('0');
  const [startMonth, setStartMonth] = useState(() => {
    const now = new Date();
    return String(now.getFullYear()).padStart(4, '0') + '-' + String(now.getMonth() + 1).padStart(2, '0');
  });
  const [horizonMonths, setHorizonMonths] = useState('360');
  const [hybridFirstDebtId, setHybridFirstDebtId] = useState('');
  const [comparison, setComparison] = useState<DebtStrategyComparison | null>(null);
  const [selectedStrategy, setSelectedStrategy] = useState<Strategy>('avalanche');

  const currencies = useMemo(() => [...new Set(
    debts.filter((debt) => debt.status === 'active').map((debt) => debt.currency),
  )].sort(), [debts]);
  const activeDebts = useMemo(() => debts.filter((debt) => debt.status === 'active'), [debts]);
  const selectedDebts = useMemo(
    () => activeDebts.filter((debt) => debt.currency === selectedCurrency),
    [activeDebts, selectedCurrency],
  );

  function selectCurrency(value: string): void {
    setSelectedCurrency(value);
    setHybridFirstDebtId('');
    setComparison(null);
  }

  useEffect(() => {
    if (currencies.length > 0 && !currencies.includes(selectedCurrency)) {
      setSelectedCurrency(currencies.includes(currency) ? currency : currencies[0]!);
      setHybridFirstDebtId('');
      setComparison(null);
    }
  }, [currencies, currency, selectedCurrency]);

  function resetForm(): void {
    setEditingId(null);
    setDraft(emptyDraft(selectedCurrency || currency));
    setError('');
  }

  async function saveDebt(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    setComparison(null);
    try {
      const payload = buildDebtInput(draft);
      await apiRequest<DebtRecord>(
        editingId ? '/api/v1/planning/debts/' + editingId : '/api/v1/planning/debts',
        { method: editingId ? 'PUT' : 'POST', body: JSON.stringify(payload) },
      );
      selectCurrency(payload.currency);
      setEditingId(null);
      setDraft(emptyDraft(payload.currency));
      setNotice(editingId ? 'Deuda actualizada en el almacén local.' : 'Deuda guardada en el almacén local.');
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo guardar la deuda.');
    } finally {
      setBusy(false);
    }
  }

  function editDebt(debt: DebtRecord): void {
    setEditingId(debt.id);
    selectCurrency(debt.currency);
    setDraft({
      name: debt.name,
      currency: debt.currency,
      balance: amountInput(debt.balanceMinor, debt.currency),
      annualApr: aprInput(debt.annualAprBps),
      minimumPayment: amountInput(debt.minimumPaymentMinor, debt.currency),
    });
    setError('');
    setNotice('');
  }

  async function changeStatus(debt: DebtRecord): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    setComparison(null);
    try {
      const status = debt.status === 'active' ? 'archived' : 'active';
      await apiRequest<DebtRecord>('/api/v1/planning/debts/' + debt.id + '/status', {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice(status === 'archived' ? 'Deuda archivada; ya no participa en simulaciones.' : 'Deuda reactivada.');
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo actualizar el estado de la deuda.');
    } finally {
      setBusy(false);
    }
  }

  async function simulate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    setComparison(null);
    try {
      const payload = buildDebtSimulationInput(
        selectedDebts, selectedCurrency, monthlyExtra, startMonth, horizonMonths, hybridFirstDebtId,
      );
      const result = await apiRequest<DebtStrategyComparison>(
        '/api/v1/planning/debts/simulate',
        { method: 'POST', body: JSON.stringify(payload) },
      );
      setComparison(result);
      setSelectedStrategy('avalanche');
      setNotice('Comparación calculada localmente. No se han guardado cambios ni ejecutado pagos.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo comparar la amortización.');
    } finally {
      setBusy(false);
    }
  }

  function updateDraft(field: keyof DebtDraft, value: string): void {
    setDraft((previous) => ({ ...previous, [field]: value }));
  }

  return (
    <section className="debt-planner content-section" aria-labelledby="debt-planner-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow">SIMULACIÓN FINANCIERA · LOCAL</p>
          <h3 id="debt-planner-heading">Planificador de deudas</h3>
          <p className="section-context">Registra manualmente tus obligaciones y compara estrategias sin conectar prestamistas, ejecutar pagos ni modificar Actual Budget.</p>
        </div>
      </div>
      {loadError ? <p className="form-alert error" role="alert">{loadError}</p> : null}
      {error ? <p className="form-alert error" role="alert">{error}</p> : null}
      {notice ? <p className="form-alert" role="status">{notice}</p> : null}

      <DebtRecordList
        debts={debts} activeCount={activeDebts.length} loading={loading} busy={busy}
        onEdit={editDebt} onStatusChange={(debt) => { void changeStatus(debt); }}
      />
      <DebtEditorPanel
        draft={draft} editing={editingId !== null} busy={busy}
        onDraftChange={updateDraft} onSubmit={(event) => { void saveDebt(event); }} onCancel={resetForm}
      />
      <DebtSimulationForm
        currencies={currencies} selectedCurrency={selectedCurrency} selectedDebts={selectedDebts}
        monthlyExtra={monthlyExtra} startMonth={startMonth} horizonMonths={horizonMonths}
        hybridFirstDebtId={hybridFirstDebtId} busy={busy}
        onCurrencyChange={selectCurrency}
        onExtraChange={(value) => { setMonthlyExtra(value); setComparison(null); }}
        onStartMonthChange={(value) => { setStartMonth(value); setComparison(null); }}
        onHorizonChange={(value) => { setHorizonMonths(value); setComparison(null); }}
        onHybridDebtChange={(value) => { setHybridFirstDebtId(value); setComparison(null); }}
        onSubmit={(event) => { void simulate(event); }}
      />
      {comparison ? (
        <DebtComparisonPanel
          comparison={comparison} selectedStrategy={selectedStrategy}
          onStrategyChange={setSelectedStrategy}
        />
      ) : null}
    </section>
  );
}
