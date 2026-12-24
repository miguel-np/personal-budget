import { MoneyInput } from './MoneyInput.js';
import { DateField } from './DateField.js';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { parseLedgerAmount } from './ledger-amount.js';
import { FeedbackMessage } from './AsyncStates.js';
import { CashFlowUpcoming, type CashFlowEvent } from './CashFlowUpcoming.js';
import { formatMoney, isCivilDate } from './finance-format.js';

interface RecurringCandidateEvent extends CashFlowEvent { candidateId: string; }
interface RecurringCandidate { id: string; payee: string; accountId: string; categoryId: string | null; currencyCode: string | null; occurrenceCount: number; estimatedIntervalDays: number | null; estimatedFrequency: string | null; meanAbsoluteAmountMinor: number; amountDeviationPercent: number; nextDate: string | null; upcomingEventsCount: number; signals: readonly string[]; warnings: readonly string[]; }
interface CashFlowDay {
  date: string; actualNetChangeMinor: number; actualClearedCount: number; actualPendingCount: number; actualUnknownCount: number; commitmentNetChangeMinor: number; confirmedRecurringNetChangeMinor?: number; recurringCandidateNetChangeMinor?: number; scenarioNetChangeMinor: number;
  totalInflowMinor: number; totalOutflowMinor: number; totalTransferInflowMinor?: number; totalTransferOutflowMinor?: number; netChangeMinor: number; projectedBalanceMinor: number | null;
  belowReserve: boolean | null; eventIds: readonly string[];
}
interface CashFlowResult {
  isEstimate: true; asOfDate: string; startDate: string; endDate: string; openingBalanceMinor: number | null;
  endingBalanceMinor: number | null; minimumProjectedBalanceMinor: number | null; minimumBalanceDate: string | null;
  firstDeficitDate: string | null; reserveMinor: number | null; firstReserveBreachDate: string | null;
  totalInflowMinor: number; totalOutflowMinor: number; totalTransferInflowMinor?: number; totalTransferOutflowMinor?: number; netChangeMinor: number;
  timeline: readonly CashFlowDay[];
  sourceTotals: Record<string, { inflowMinor: number; outflowMinor: number; netChangeMinor: number; eventCount: number }>;
  assumptions: readonly string[]; warnings: readonly string[];
}
interface CashFlowResponse {
  asOfDate: string; endDate: string; currency: string; openingBalanceMinor: number | null;
  unknownOpeningAccounts: readonly { id: string; name: string }[];
  actualEvents: readonly CashFlowEvent[]; manualEvents: readonly CashFlowEvent[]; confirmedRecurringEvents?: readonly CashFlowEvent[];
  recurringCandidates?: readonly RecurringCandidate[]; recurringCandidateEvents?: readonly RecurringCandidateEvent[];
  scenarioEvents: readonly CashFlowEvent[]; accountScope?: { label: string; mode?: 'all' | 'selected'; accountIds?: readonly string[] };
  duplicateCommitmentIds: readonly string[]; possibleDuplicateCommitments: readonly string[];
  projection: CashFlowResult; notes: readonly string[];
}
interface ApiPayload<T> { data?: T; error?: { code?: string; message?: string } }
interface CashFlowInput {
  horizonDays: number;
  reserve: string;
  recurringCandidateIds: readonly string[];
  scenario: { date: string; value: string; direction: 'expense' | 'income'; label: string } | undefined;
}

function projectionBody({ horizonDays, reserve, recurringCandidateIds, scenario }: CashFlowInput) {
  const reserveMinor = reserve.trim() ? parseLedgerAmount(reserve) : undefined;
  if (reserveMinor === null) throw new Error('Introduce una reserva válida, con un máximo de dos decimales.');
  const base = { horizonDays, ...(reserveMinor === undefined ? {} : { reserveMinor }), recurringCandidateIds };
  if (!scenario) return base;
  const amountMinor = parseScenarioAmount(scenario.value);
  const label = scenario.label.trim();
  if (!scenario.date || !label) throw new Error('Completa la fecha y la descripción del escenario.');
  if (amountMinor === null) throw new Error('Introduce un importe del escenario mayor que cero, con un máximo de dos decimales.');
  return { ...base, scenario: { date: scenario.date, amountMinor, direction: scenario.direction, label } };
}

function isBaseProjection(body: ReturnType<typeof projectionBody>): boolean {
  return !('scenario' in body) && body.recurringCandidateIds.length === 0;
}

class RecurringCandidatesChanged extends Error {}
class ProjectionCurrencyChanged extends Error {
  constructor() {
    super('La proyección llegó en una divisa distinta a la del formulario. Revisa la divisa en Configuración y vuelve a introducir los importes antes de calcular.');
  }
}
class UnverifiedProjectionScope extends Error {
  constructor() {
    super('No se pudo confirmar con qué cuentas se calculó la proyección. Revisa las cuentas incluidas y vuelve a calcular.');
  }
}

async function requestCashFlow(body: ReturnType<typeof projectionBody>, signal: AbortSignal) {
  const response = await fetch('/api/v1/cash-flow/project', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body), signal,
  });
  const payload = await response.json() as ApiPayload<CashFlowResponse>;
  if (response.status === 400 && payload.error?.code === 'UNKNOWN_RECURRING_CANDIDATE') {
    throw new RecurringCandidatesChanged('El historial ha cambiado y los candidatos seleccionados ya no son válidos. Se ha limpiado la selección; vuelve a calcular para actualizarla.');
  }
  if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'No se pudo calcular el flujo de caja.');
  return payload.data;
}

function assertScenarioDate(date: string, result: CashFlowResponse | null): void {
  if (!date) return;
  if (!result || ![date, result.asOfDate, result.endDate].every(isCivilDate) || date < result.asOfDate || date > result.endDate) {
    throw new Error('Elige una fecha del escenario dentro de la proyección calculada.');
  }
}

function amount(value: number | null, currency: string): string {
  return value === null ? 'Desconocido' : formatMoney(value, currency);
}
function reserveDiffers(reserve: string, applied: number | null): boolean {
  if (!reserve.trim()) return applied !== null;
  const edited = parseLedgerAmount(reserve);
  return edited === null || edited !== applied;
}

export interface CashFlowAccountContext {
  readonly scope: { mode: 'all' | 'selected'; activeAccountIds?: readonly string[]; warning?: string } | null;
  readonly revision: number;
  readonly saving: boolean;
  readonly resetting: boolean;
}

interface CompactScope {
  readonly identity: string;
  readonly revision: number;
  readonly hasAccounts: boolean;
}

interface CashFlowCalculation {
  result: CashFlowResponse;
  horizonDays: number;
  base: boolean;
  compactScope: CompactScope | null;
}

function accountScopeIdentity(mode: unknown, ids: readonly string[] | undefined): string | null {
  if ((mode !== 'all' && mode !== 'selected') || !Array.isArray(ids) ||
      ids.some((id) => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) return null;
  return JSON.stringify([mode, [...ids].sort()]);
}

function savedCompactScope(context: CashFlowAccountContext): CompactScope | null {
  const { scope } = context;
  if (!scope || scope.warning || context.saving || context.resetting) return null;
  const identity = accountScopeIdentity(scope.mode, scope.activeAccountIds);
  return identity === null ? null : { identity, revision: context.revision, hasAccounts: Boolean(scope.activeAccountIds?.length) };
}

function resultMatchesHorizon(result: CashFlowResponse, horizonDays: number): boolean {
  const { asOfDate, endDate } = result;
  if (!isCivilDate(asOfDate) || !isCivilDate(endDate)) return false;
  const elapsed = Date.parse(endDate + 'T00:00:00Z') - Date.parse(asOfDate + 'T00:00:00Z');
  return elapsed === (horizonDays - 1) * 86_400_000;
}

function requireProjectionContext(result: CashFlowResponse, requested: CompactScope, currency: string): void {
  if (result.currency !== currency) throw new ProjectionCurrencyChanged();
  const scope = result.accountScope;
  if (requested.identity !== accountScopeIdentity(scope?.mode, scope?.accountIds)) throw new UnverifiedProjectionScope();
}

function matchesSavedScope(previous: CompactScope | null, current: CompactScope | null): boolean {
  return previous !== null && current !== null && previous.identity === current.identity && previous.revision === current.revision;
}

function projectionScopeChanged(calculation: CashFlowCalculation | null, currentScope: CompactScope | null): boolean {
  return calculation !== null && !matchesSavedScope(calculation.compactScope, currentScope);
}

function currentBaseProjection(calculation: CashFlowCalculation | null, busy: boolean, error: string,
  horizonDays: number, reserve: string, currentScope: CompactScope | null): CashFlowResponse | null {
  if (!calculation?.base || busy || error || calculation.horizonDays !== horizonDays ||
      reserveDiffers(reserve, calculation.result.projection.reserveMinor)) return null;
  return currentScope?.hasAccounts && matchesSavedScope(calculation.compactScope, currentScope) && resultMatchesHorizon(calculation.result, horizonDays)
    ? calculation.result : null;
}

function hasCalculationWarnings(result: CashFlowResponse): boolean {
  return result.projection.warnings.length > 0 || result.possibleDuplicateCommitments.length > 0;
}

function CashFlowReserve({ result, reserve }: { result: CashFlowResponse; reserve: string }) {
  const { projection, currency } = result;
  return (
    <>
      <p className="cash-flow-reserve"><strong>Reserva aplicada a esta proyección:</strong> {projection.reserveMinor === null ? 'No configurada' : amount(projection.reserveMinor, currency)}.
        {projection.reserveMinor !== null && ' La reserva solo se evalúa con los movimientos incluidos en este cálculo.'}
        {projection.reserveMinor !== null && projection.minimumProjectedBalanceMinor === null ? ' No puede evaluarse sin conocer el saldo inicial.'
          : projection.reserveMinor !== null && !projection.firstReserveBreachDate ? ' En esos movimientos, el saldo proyectado no cae por debajo de la reserva.' : ''}
        {reserveDiffers(reserve, projection.reserveMinor) && ' El valor del formulario aún no se ha aplicado.'}
        {projection.reserveMinor !== null && hasCalculationWarnings(result) && <> <a href="#cash-flow-calculation-warnings">Revisar avisos del cálculo</a> antes de interpretar la reserva.</>}
      </p>
      {projection.firstReserveBreachDate ? <p className="cash-flow-reserve-warning" role="status"><strong>Por debajo de la reserva</strong><span>El saldo caería por debajo de la reserva el {projection.firstReserveBreachDate}.</span></p> : null}
    </>
  );
}

function CashFlowSnapshot({ result, failed, reserve, currentBase }: {
  result: CashFlowResponse; failed: boolean; reserve: string; currentBase: CashFlowResponse | null;
}) {
  const { projection, currency } = result;
  const mode = result.scenarioEvents.length ? 'Escenario de gasto o ingreso'
    : (projection.sourceTotals.recurring_candidate?.eventCount ?? 0) > 0 ? 'Con recurrencias hipotéticas'
    : 'Proyección con datos registrados';
  return (
    <>
      {failed && <p className="section-footnote"><strong>Último cálculo disponible.</strong> El intento más reciente no actualizó estas cifras.</p>}
      <div className="cash-flow-result-header"><strong>{mode}</strong><span>{result.asOfDate} a {result.endDate} · {result.currency} · {result.accountScope?.label ?? 'Ámbito configurado'}</span></div>
      <CashFlowUpcoming result={currentBase} />
      <div className="stats-grid">
        <article className={'stat-card ' + (projection.minimumProjectedBalanceMinor !== null && projection.minimumProjectedBalanceMinor < 0 ? 'negative' : '')}><p>Mínimo proyectado</p><strong>{amount(projection.minimumProjectedBalanceMinor, currency)}</strong><span>{projection.minimumBalanceDate ?? 'No calculable'}</span></article>
        <article className="stat-card"><p>Saldo inicial estimado</p><strong>{amount(projection.openingBalanceMinor, currency)}</strong><span>Saldo registrado y convertido a la fecha de corte</span></article>
        <article className="stat-card"><p>Saldo final proyectado</p><strong>{amount(projection.endingBalanceMinor, currency)}</strong><span>Entradas menos salidas conocidas</span></article>
      </div>
      <CashFlowReserve result={result} reserve={reserve} />
    </>
  );
}
function ProjectionTotals({ result }: { result: CashFlowResponse }) {
  const { projection, currency } = result;
  return <>
    <div className="stats-grid">
      <article className="panel"><p className="eyebrow">Entradas externas</p><strong>{amount(projection.totalInflowMinor, currency)}</strong></article>
      <article className="panel"><p className="eyebrow">Salidas externas</p><strong>{amount(projection.totalOutflowMinor, currency)}</strong></article>
      <article className="panel"><p className="eyebrow">Variación neta</p><strong>{amount(projection.netChangeMinor, currency)}</strong></article>
      <article className="panel cash-flow-transfers"><p className="eyebrow">Transferencias entrantes / salientes</p><strong>{amount(projection.totalTransferInflowMinor ?? 0, currency)} / {amount(projection.totalTransferOutflowMinor ?? 0, currency)}</strong><span>No son ingresos ni gastos externos; solo cambian el saldo si una pata queda fuera del ámbito.</span></article>
    </div>
    {projection.firstDeficitDate ? <FeedbackMessage tone="error">El saldo proyectado sería negativo por primera vez el {projection.firstDeficitDate}.</FeedbackMessage> : null}
    {hasCalculationWarnings(result) ? <div id="cash-flow-calculation-warnings" role="region" aria-label="Avisos del cálculo" tabIndex={-1}>
      {projection.warnings.map((warning) => <FeedbackMessage key={warning} tone="warning">{warning}</FeedbackMessage>)}
      {result.possibleDuplicateCommitments.length ? <FeedbackMessage tone="warning">Posibles duplicados conservados en el cálculo: {result.possibleDuplicateCommitments.join(', ')}. Revisa estos elementos antes de interpretar el saldo.</FeedbackMessage> : null}
    </div> : null}
    {result.duplicateCommitmentIds.length ? <p className="section-footnote">{result.duplicateCommitmentIds.length} compromiso(s) con coincidencia exacta se han contado una sola vez, usando el movimiento registrado.</p> : null}
  </>;
}

function CashFlowRecurringOptions({ result, busy, selectedRecurringCandidateIds, onSelection, onRecalculate }: {
  result: CashFlowResponse; busy: boolean; selectedRecurringCandidateIds: readonly string[];
  onSelection: (id: string, checked: boolean) => void; onRecalculate: () => void;
}) {
  const { currency } = result;
  return (
    <div className="suggestion-block">
      <h4>Candidatos recurrentes estimados ({result.recurringCandidates?.length ?? 0})</h4>
      <p className="section-footnote">Se infieren del historial local de hasta 800 días. No son obligaciones confirmadas y permanecen fuera del saldo base hasta que los selecciones como hipótesis.</p>
      {(result.recurringCandidates ?? []).length === 0 ? <p className="muted-copy">No hay candidatos con una cadencia suficiente para estimar próximas fechas.</p> : null}
      {(result.recurringCandidates ?? []).map((candidate) => (
        <label className="field-label" key={candidate.id}>
          <span><strong>{candidate.payee}</strong> · {candidate.occurrenceCount} cargos · {candidate.estimatedFrequency ?? 'cadencia incierta'} · media nativa {candidate.currencyCode ? formatMoney(candidate.meanAbsoluteAmountMinor, candidate.currencyCode) : 'sin divisa identificada'} · próximo {candidate.nextDate ?? 'sin fecha convertible/estimable'} · {candidate.upcomingEventsCount} evento(s) en {currency}</span>
          <input
            type="checkbox"
            aria-label={'Incluir ' + candidate.payee + ' como hipótesis'}
            disabled={candidate.upcomingEventsCount === 0 || busy}
            checked={selectedRecurringCandidateIds.includes(candidate.id)}
            onChange={(event) => onSelection(candidate.id, event.currentTarget.checked)}
          />
          {candidate.warnings.map((warning) => <span className="warning-text" key={warning}>{warning}</span>)}
        </label>
      ))}
      {(result.recurringCandidates ?? []).some((candidate) => candidate.upcomingEventsCount > 0) ? <button className="button secondary" type="button" disabled={busy} onClick={onRecalculate}>Recalcular con las recurrencias seleccionadas</button> : null}
    </div>
  );
}

function ProjectionEvents({ result, projectedRecurringIds }: {
  result: CashFlowResponse; projectedRecurringIds: readonly string[];
}) {
  const { currency } = result;
  return (
    <div className="suggestion-block">
      <h4>Detalle de eventos que alimentan la proyección</h4>
      <p className="section-footnote">Cada evento conserva su procedencia. Las recurrencias candidatas solo aparecen aquí cuando se han seleccionado como hipótesis.</p>
      <div className="trend-table-wrap" role="region" tabIndex={0} aria-label="Eventos de la proyección; desplázate horizontalmente para ver todas las columnas"><table className="trend-table">
        <caption className="sr-only">Eventos que alimentan la proyección, con origen e importe</caption>
        <thead><tr><th scope="col">Fecha</th><th scope="col">Origen</th><th scope="col">Descripción</th><th scope="col">Importe</th><th scope="col">Conciliación</th></tr></thead>
        <tbody>{[
          ...(result.actualEvents ?? []), ...(result.manualEvents ?? []), ...(result.confirmedRecurringEvents ?? []),
          ...(result.recurringCandidateEvents ?? []).filter((event) => projectedRecurringIds.includes(event.candidateId)), ...(result.scenarioEvents ?? []),
        ].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).map((event) => (
          <tr key={event.id}><td>{event.date}</td><td>{event.isTransfer ? 'Transferencia entre cuentas' : event.source === 'actual_transaction' ? 'Movimiento registrado' : event.source === 'manual_commitment' ? 'Compromiso puntual' : event.source === 'confirmed_recurring' ? 'Recurrente confirmado' : event.source === 'recurring_candidate' ? 'Candidato hipotético' : 'Escenario'}</td><td>{event.label}</td><td>{formatMoney(event.amountMinor, currency)}</td><td>{event.clearedStatus === 'cleared' ? 'Confirmado' : event.clearedStatus === 'pending' ? 'Pendiente' : event.source === 'actual_transaction' ? 'Desconocido' : '—'}</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function ProjectionDetails({ result, projectedRecurringIds }: {
  result: CashFlowResponse; projectedRecurringIds: readonly string[];
}) {
  const { projection, currency } = result;
  return <>
    <p className="section-footnote">Entradas y salidas externas excluyen transferencias. La variación neta incluye las entradas y salidas de las transferencias. Las columnas de traspasos muestran sus importes brutos por separado. Las transferencias dentro del ámbito se compensan en el saldo consolidado.</p>
    <div className="trend-table-wrap" role="region" tabIndex={0} aria-label="Proyección diaria de saldo; desplázate horizontalmente para ver todas las columnas">
      <table className="trend-table">
        <caption className="sr-only">Proyección diaria de saldo con eventos confirmados, pendientes e hipotéticos</caption>
        <thead><tr><th scope="col">Fecha</th><th scope="col">Variación neta registrada</th><th scope="col">Estado (confirmado / pendiente / desconocido)</th><th scope="col">Transferencias entrantes / salientes</th><th scope="col">Compromisos puntuales</th><th scope="col">Recurrente confirmado</th><th scope="col">Candidato hipotético</th><th scope="col">Escenario</th><th scope="col">Saldo estimado</th></tr></thead>
        <tbody>{projection.timeline.map((day) => (
          <tr key={day.date}>
            <td>{day.date}</td><td>{amount(day.actualNetChangeMinor, currency)}</td>
            <td>{day.actualClearedCount} / {day.actualPendingCount} / {day.actualUnknownCount}</td>
            <td>{amount(day.totalTransferInflowMinor ?? 0, currency)} / {amount(day.totalTransferOutflowMinor ?? 0, currency)}</td>
            <td>{amount(day.commitmentNetChangeMinor, currency)}</td><td>{amount(day.confirmedRecurringNetChangeMinor ?? 0, currency)}</td>
            <td>{amount(day.recurringCandidateNetChangeMinor ?? 0, currency)}</td><td>{amount(day.scenarioNetChangeMinor, currency)}</td>
            <td>{amount(day.projectedBalanceMinor, currency)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
    <ProjectionEvents result={result} projectedRecurringIds={projectedRecurringIds} />
    <p className="section-footnote">{projection.assumptions.join(' ')}</p>
    {result.notes.map((note) => <p key={note} className="section-footnote">{note}</p>)}
  </>;
}

export function CashFlowPanel({ currency, accountContext }: { currency: string; accountContext: CashFlowAccountContext }) {
  return <CashFlowCurrencyPanel key={currency} currency={currency} compactScope={savedCompactScope(accountContext)} />;
}

function parseScenarioAmount(value: string): number | null {
  return parseLedgerAmount(value) || null;
}

function CashFlowCurrencyPanel({ currency, compactScope }: { currency: string; compactScope: CompactScope | null }) {
  const [horizonDays, setHorizonDays] = useState<7 | 30 | 90>(30);
  const [reserve, setReserve] = useState('');
  const [scenarioDate, setScenarioDate] = useState('');
  const [scenarioAmount, setScenarioAmount] = useState('');
  const [scenarioDirection, setScenarioDirection] = useState<'expense' | 'income'>('expense');
  const [scenarioLabel, setScenarioLabel] = useState('Pago hipotético');
  const [selectedRecurringCandidateIds, setSelectedRecurringCandidateIds] = useState<readonly string[]>([]);
  const [calculation, setCalculation] = useState<CashFlowCalculation | null>(null);
  const [scopeRecalculation, setScopeRecalculation] = useState(false);
  const scopeChanged = scopeRecalculation || projectionScopeChanged(calculation, compactScope);
  const result = scopeChanged ? null : calculation?.result ?? null;
  const horizonChanged = calculation !== null && calculation.horizonDays !== horizonDays;
  const [projectedRecurringIds, setProjectedRecurringIds] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const activeRequest = useRef<AbortController | null>(null);
  const latestScope = useRef(compactScope);
  useLayoutEffect(() => { latestScope.current = compactScope; }, [compactScope]);
  useEffect(() => () => activeRequest.current?.abort(), []);

  function reportCalculationError(cause: unknown): void {
    if (cause instanceof ProjectionCurrencyChanged) {
      setReserve(''); setScenarioAmount('');
    }
    if (cause instanceof ProjectionCurrencyChanged || cause instanceof UnverifiedProjectionScope) {
      setCalculation(null);
      setProjectedRecurringIds([]);
    }
    if (cause instanceof ProjectionCurrencyChanged || cause instanceof UnverifiedProjectionScope || cause instanceof RecurringCandidatesChanged) {
      setSelectedRecurringCandidateIds([]);
    }
    setError(cause instanceof Error ? cause.message : 'No se pudo calcular el flujo de caja.');
  }

  async function calculate(event?: FormEvent<HTMLFormElement>, includeScenario = false): Promise<void> {
    event?.preventDefault();
    if (activeRequest.current || (includeScenario && (horizonChanged || !result))) return;
    const requestedScope = compactScope;
    if (!requestedScope) {
      setError('No se pudo confirmar con qué cuentas se calcularía la proyección. Revisa las cuentas incluidas y vuelve a calcular.');
      return;
    }
    const refreshRecurring = horizonChanged || scopeChanged;
    const candidateIds = refreshRecurring ? [] : selectedRecurringCandidateIds;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true); setError(''); setNotice('');
    const responseBelongsToCurrentScope = () => {
      if (controller.signal.aborted) return false;
      if (matchesSavedScope(requestedScope, latestScope.current)) return true;
      setScopeRecalculation(true);
      return false;
    };
    try {
      if (includeScenario) assertScenarioDate(scenarioDate, result);
      const body = projectionBody({
        horizonDays, reserve, recurringCandidateIds: candidateIds,
        scenario: includeScenario ? { date: scenarioDate, value: scenarioAmount, direction: scenarioDirection, label: scenarioLabel } : undefined,
      });
      const data = await requestCashFlow(body, controller.signal);
      if (!responseBelongsToCurrentScope()) return;
      requireProjectionContext(data, requestedScope, currency);
      setScopeRecalculation(false);
      setCalculation({
        result: data, horizonDays, base: isBaseProjection(body), compactScope: requestedScope,
      });
      setProjectedRecurringIds(candidateIds);
      if (refreshRecurring) setSelectedRecurringCandidateIds([]);
      setNotice(includeScenario || candidateIds.length > 0
        ? 'Simulación calculada con las hipótesis seleccionadas. No se ha guardado ni se ha modificado el presupuesto.'
        : 'Proyección actualizada con los datos locales disponibles.');
    } catch (cause) {
      if (responseBelongsToCurrentScope()) reportCalculationError(cause);
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <article className="panel planning-panel cash-flow-lead" id="planning-cash-flow" tabIndex={-1}>
      <div className="panel-heading">
        <div><h3>Saldo estimado y flujo de caja</h3></div>
        <span className="date-badge">Estimación local</span>
      </div>
      <p className="section-footnote">Combina saldos conocidos, movimientos futuros registrados y compromisos manuales compatibles. No equivale al saldo bancario disponible ni es una garantía.</p>
      <p className="section-footnote" id="cash-flow-amount-help">Introduce los importes con un máximo de dos decimales. No se redondean al calcular.</p>
      <form className="cash-flow-controls" onSubmit={(event) => { void calculate(event); }}>
        <div className="form-grid">
          <label className="field-label">Horizonte
            <select value={horizonDays} disabled={busy} aria-describedby={horizonChanged && !scopeChanged ? 'cash-flow-horizon-help' : undefined} onChange={(event) => {
              setHorizonDays(Number(event.currentTarget.value) as 7 | 30 | 90);
              setNotice(''); setError('');
            }}>
              <option value={7}>7 días</option><option value={30}>30 días</option><option value={90}>90 días</option>
            </select>
          </label>
          <label className="field-label">Reserva mínima opcional ({currency})
            <MoneyInput currency={currency} minor={parseLedgerAmount(reserve)} aria-describedby="cash-flow-amount-help" value={reserve} onChange={(event) => setReserve(event.currentTarget.value)} placeholder="Sin reserva" />
          </label>
        </div>
        <button className="button primary" type="submit" disabled={busy}>{busy ? 'Calculando…' : 'Calcular flujo de caja'}</button>
      </form>
      <div id="cash-flow-horizon-help" aria-live="polite" aria-atomic="true">{horizonChanged && !scopeChanged && (
        <p className="section-footnote">Ves el cálculo anterior. Pulsa «Calcular flujo de caja» para actualizar las fechas y volver a elegir recurrencias si quieres incluirlas. Conservamos tu borrador del escenario.</p>
      )}</div>
      {scopeChanged ? <p className="form-alert" role="status">Las cuentas o sus datos han cambiado. Vuelve a calcular el flujo de caja antes de simular.</p> : null}
      {error ? <FeedbackMessage tone="error">{error}</FeedbackMessage> : null}
      {notice && !scopeChanged ? <FeedbackMessage tone="success">{notice}</FeedbackMessage> : null}
      {result ? (
        <div className="forecast-result">
          <CashFlowSnapshot result={result} failed={Boolean(error)} reserve={reserve}
            currentBase={currentBaseProjection(calculation, busy, error, horizonDays, reserve, compactScope)} />
          <section className="cash-flow-scenario" aria-labelledby="cash-flow-scenario-heading">
            <h4 id="cash-flow-scenario-heading">Simular un cobro o un pago</h4>
            <p className="section-footnote">Comprueba cómo cambiaría el saldo proyectado, sin guardar movimientos o compromisos ni modificar el presupuesto.</p>
            <div className="form-grid">
              <label className="field-label">Fecha<DateField type="date" value={scenarioDate} onValueChange={next => setScenarioDate(next)} disabled={busy || horizonChanged} min={result.asOfDate} max={result.endDate} /></label>
              <label className="field-label">Tipo<select value={scenarioDirection} onChange={(event) => setScenarioDirection(event.currentTarget.value as 'expense' | 'income')}><option value="expense">Gasto</option><option value="income">Ingreso</option></select></label>
              <label className="field-label">Importe ({currency})<MoneyInput currency={currency} minor={parseScenarioAmount(scenarioAmount)} aria-describedby="cash-flow-amount-help" value={scenarioAmount} onChange={(event) => setScenarioAmount(event.currentTarget.value)} /></label>
              <label className="field-label">Descripción<input value={scenarioLabel} onChange={(event) => setScenarioLabel(event.currentTarget.value)} maxLength={100} /></label>
            </div>
            <button className="button secondary" type="button" disabled={busy || horizonChanged} aria-describedby={horizonChanged ? 'cash-flow-horizon-help' : undefined} onClick={() => { void calculate(undefined, true); }}>Simular sin guardar</button>
          </section>
          <ProjectionTotals result={result} />
          <CashFlowRecurringOptions result={result} busy={busy || horizonChanged} selectedRecurringCandidateIds={selectedRecurringCandidateIds}
            onSelection={(id, checked) => setSelectedRecurringCandidateIds(current => checked ? [...current, id] : current.filter(value => value !== id))}
            onRecalculate={() => { if (!horizonChanged) void calculate(); }} />
          <ProjectionDetails result={result} projectedRecurringIds={projectedRecurringIds} />
        </div>
      ) : null}
    </article>
  );
}
