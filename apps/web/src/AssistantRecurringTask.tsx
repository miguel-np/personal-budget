import { useEffect, useId, useRef, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { formatCivilDate, formatMoney, isCivilDate } from './finance-format.js';
import { smallExpensesLink } from './summary-expenses-link.js';
import { spendingMovementsLink, type SpendingPeriod } from './assistant-spending.js';

interface Candidate {
  payee: string;
  payeeVariants: readonly string[];
  accountId: string;
  categoryId: string | null;
  currencyCode: string | null;
  occurrenceCount: number;
  firstDate: string;
  lastDate: string;
  dates: readonly string[];
  meanAbsoluteAmountMinor: number;
  minAbsoluteAmountMinor?: number;
  maxAbsoluteAmountMinor?: number;
  estimatedIntervalDays: number | null;
  cadenceChanged?: boolean;
  refundsExcluded: number;
}

interface RecurringResponse {
  data: readonly Candidate[];
  sourceRecords: number;
  accountScope: { label: string; accountIds: readonly string[]; accountNames: readonly string[] };
}

type RecurringState = { kind: 'idle' | 'loading' | 'error' } | { kind: 'ready'; result: RecurringResponse; period: SpendingPeriod };

function historyWindow(): SpendingPeriod {
  const now = new Date();
  const start = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 5, 1));
  const end = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
}

async function findCandidates(period: SpendingPeriod, signal: AbortSignal): Promise<RecurringResponse> {
  const params = new URLSearchParams({ startDate: period.startDate, endDate: period.endDate });
  const response = await fetch('/api/v1/insights/recurring?' + params.toString(), { headers: { Accept: 'application/json' }, signal });
  if (!response.ok) throw new Error('No se pudieron leer los posibles cargos recurrentes.');
  const result = await response.json() as RecurringResponse;
  if (!Array.isArray(result.data) || !result.accountScope || !Number.isSafeInteger(result.sourceRecords)) {
    throw new Error('No se pudo identificar la cobertura del historial.');
  }
  return result;
}

function observedCategoryMovements(candidate: Candidate, period: SpendingPeriod): string | null {
  const { categoryId, firstDate, lastDate } = candidate;
  if (typeof categoryId !== 'string' || !categoryId || categoryId === 'all' || categoryId.length > 128 || categoryId.trim() !== categoryId) return null;
  if (!isCivilDate(firstDate) || !isCivilDate(lastDate) || firstDate < period.startDate || lastDate > period.endDate || firstDate > lastDate) return null;
  return spendingMovementsLink({ startDate: firstDate, endDate: lastDate }, categoryId);
}

function RecurringCandidateRow({ candidate, account, movementsHref }: {
  candidate: Candidate; account: string | undefined; movementsHref: string | null;
}) {
  const movementsNote = useId();
  const name = candidate.payeeVariants[0] ?? candidate.payee;
  const currency = candidate.currencyCode;
  const movementLabel = ['Ver movimientos de la categoría', name, account, currency].filter(Boolean).join(' · ');
  const min = candidate.minAbsoluteAmountMinor;
  const max = candidate.maxAbsoluteAmountMinor;
  const amountRange = currency && min !== undefined && max !== undefined && min !== max
    ? formatMoney(min, currency) + ' a ' + formatMoney(max, currency) : null;
  return (
    <li>
      <div>
        <strong>{name}</strong>
        <span>{candidate.occurrenceCount === 1 ? '1 cargo observado' : candidate.occurrenceCount + ' cargos observados'} · {account ?? 'Cuenta incluida en el ámbito'}</span>
        <span>{candidate.estimatedIntervalDays === null ? 'Sin frecuencia estable' : 'Intervalo estimado: ' + candidate.estimatedIntervalDays + ' días'}</span>
      </div>
      <div className="assistant-recurring-amount">
        <strong>{candidate.currencyCode ? formatMoney(candidate.meanAbsoluteAmountMinor, candidate.currencyCode) : 'Sin divisa identificada'}</strong>
        {candidate.currencyCode ? <span>Media por cargo · {candidate.currencyCode}</span> : null}
      </div>
      <details>
        <summary>Ver fechas de {name}</summary>
        <p>Del {formatCivilDate(candidate.firstDate)} al {formatCivilDate(candidate.lastDate)}.</p>
        <p>Últimas fechas observadas: {candidate.dates.map((date) => formatCivilDate(date)).join(', ')}.</p>
        {candidate.cadenceChanged === true ? <p>El último intervalo fue distinto de los anteriores. Puede haber cambiado la frecuencia o faltar movimientos en el historial.</p> : null}
        {amountRange ? <p>Importes observados: {amountRange}.</p> : null}
        {candidate.refundsExcluded > 0 ? <p>Abonos no incluidos en la media: {candidate.refundsExcluded}.</p> : null}
        {movementsHref ? <>
          <p className="assistant-spending-detail"><a href={movementsHref} aria-label={movementLabel} aria-describedby={movementsNote}>Ver movimientos de la categoría</a></p>
          <p id={movementsNote} className="assistant-spending-scope">Se usan las cuentas incluidas en ese momento. Pueden aparecer otros movimientos; no se filtra por comercio ni divisa.</p>
        </> : null}
      </details>
    </li>
  );
}

function RecurringResults({ result, period }: { result: RecurringResponse; period: SpendingPeriod }) {
  const [limit, setLimit] = useState(8);
  const accounts = new Map(result.accountScope.accountIds.map((id, i) => [id, result.accountScope.accountNames[i]]));
  return (
    <div className="assistant-spending-result">
      <h4>Resultados del historial</h4>
      <p>{result.accountScope.label} · Del {formatCivilDate(period.startDate)} al {formatCivilDate(period.endDate)}.</p>
      {result.sourceRecords === 0
        ? <EmptyState title="No hay movimientos en el periodo" body="Comprueba las cuentas incluidas o si hay movimientos registrados en Actual Budget." />
        : result.data.length === 0
          ? <EmptyState title="No se detectaron patrones suficientes" body="La detección necesita al menos tres cargos compatibles. Esto no confirma que no tengas gastos recurrentes." />
          : <>
            <p className="assistant-spending-outcome"><strong>{result.data.length === 1 ? '1 posible patrón' : result.data.length + ' posibles patrones'}.</strong> Son pistas para revisar, no suscripciones confirmadas ni cobros futuros. Contrasta los cargos con tus movimientos antes de decidir.</p>
            <ul className="assistant-spending-categories assistant-recurring-list">
              {result.data.slice(0, limit).map((candidate) =>
                <RecurringCandidateRow key={JSON.stringify([candidate.payee, candidate.accountId, candidate.categoryId, candidate.currencyCode])}
                  candidate={candidate} account={accounts.get(candidate.accountId)}
                  movementsHref={accounts.has(candidate.accountId) ? observedCategoryMovements(candidate, period) : null} />)}
            </ul>
            {result.data.length > 8 ? <div><button type="button" className="button secondary" aria-disabled={limit >= result.data.length} onClick={() => setLimit((value) => Math.min(value + 8, result.data.length))}>{limit >= result.data.length ? 'Todos los patrones visibles' : 'Mostrar más patrones'}</button></div> : null}
          </>}
      {result.sourceRecords > 0 ? <div className="assistant-spending-detail">
        <p><a href={spendingMovementsLink(period)}>Ver todos los movimientos del periodo</a></p>
        <p><a href={smallExpensesLink(period.startDate, period.endDate)}>Ver pequeños gastos en Resumen</a>.
          {' '}Consulta los cargos de bajo importe y sus reembolsos, aunque no formen un patrón recurrente.</p>
      </div> : null}
    </div>
  );
}

export function AssistantRecurringTask() {
  const [state, setState] = useState<RecurringState>({ kind: 'idle' });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function search() {
    if (state.kind === 'loading') return;
    const controller = new AbortController();
    request.current = controller;
    const period = historyWindow();
    setState({ kind: 'loading' });
    try {
      const result = await findCandidates(period, controller.signal);
      if (!controller.signal.aborted) setState({ kind: 'ready', result, period });
    } catch {
      if (!controller.signal.aborted) setState({ kind: 'error' });
    }
  }

  return (
    <section className="panel assistant-panel assistant-spending" aria-labelledby="assistant-recurring-heading">
      <div>
        <h3 id="assistant-recurring-heading" tabIndex={-1}>Revisar cargos recurrentes</h3>
        <p>Busca cargos que se repiten en las cuentas incluidas durante el mes en curso y los cinco anteriores. El análisis se hace en tu equipo, sin IA.</p>
      </div>
      <div><button type="button" className="button primary" aria-disabled={state.kind === 'loading'} onClick={() => { void search(); }}>
        {state.kind === 'error' ? 'Volver a buscar' : 'Buscar posibles recurrencias'}
      </button></div>
      {state.kind === 'loading' ? <LoadingState compact message="Buscando patrones en el historial…" /> : null}
      {state.kind === 'error' ? <FeedbackMessage tone="error" title="No se pudo consultar el historial">Comprueba que Actual Budget está disponible y vuelve a intentarlo.</FeedbackMessage> : null}
      <div role="status" className="sr-only">{state.kind === 'ready' ? 'Resultados de la búsqueda disponibles.' : null}</div>
      {state.kind === 'ready' ? <RecurringResults result={state.result} period={state.period} /> : null}
    </section>
  );
}
