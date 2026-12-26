import { summaryHeaders } from './app-api.js';
import { DateField } from './DateField.js';
import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type RefObject } from 'react';
import { compareSpending, localToday, observedSpendingDates, rememberSpendingReturn, sameSpendingAccounts, spendingMovementsLink, spendingPeriods, spendingReturnHref, spendingReturnMonth, type SpendingPeriod, type SpendingSummary } from './assistant-spending.js';
import { AssistantSpendingSignals } from './AssistantSpendingSignals.js';
import { AssistantBudgetTask } from './AssistantBudgetTask.js';
import { AssistantGoalTask } from './AssistantGoalTask.js';
import { AssistantQuestionShortcut } from './AssistantTaskIndex.js';
import { AssistantRecurringTask } from './AssistantRecurringTask.js';
import { FeedbackMessage, LoadingState } from './AsyncStates.js';
import { formatCivilDate, formatMoney, getFinanceLocale } from './finance-format.js';
import { reviewDestination } from './review-navigation.js';
import { salaryGuideHash } from './salary-conversation.js';

interface SpendingResult { readonly current: SpendingSummary; readonly previous: SpendingSummary }

async function fetchSummary(period: SpendingPeriod, signal: AbortSignal): Promise<SpendingSummary> {
  const params = new URLSearchParams({ startDate: period.startDate, endDate: period.endDate });
  const response = await fetch('/api/v1/reports/summary?' + params.toString(), { headers: summaryHeaders(), signal });
  if (!response.ok) throw new Error('No se pudo leer el resumen local.');
  const payload = await response.json() as { data?: SpendingSummary };
  if (!payload.data?.accountScope || payload.data.startDate !== period.startDate || payload.data.endDate !== period.endDate) {
    throw new Error('La API no devolvió el periodo o las cuentas solicitadas.');
  }
  return payload.data;
}

function periodLabel(period: SpendingPeriod) {
  return formatCivilDate(period.startDate) + ' a ' + formatCivilDate(period.endDate);
}

function signedMoney(value: number, currency: string): string {
  return (value > 0 ? '+' : '') + formatMoney(value, currency);
}

function sharesSpendingContext(current: SpendingSummary, previous: SpendingSummary, sameAccounts: boolean) {
  return sameAccounts && current.currency === previous.currency && current.accountScope.label === previous.accountScope.label;
}

function periodMovements(period: SpendingPeriod, label: string, sameAccounts: boolean) {
  return sameAccounts ? <dd className="assistant-spending-detail"><a href={spendingMovementsLink(period)}>{label}</a></dd> : null;
}

function SpendingEvidence({ result, headingRef, onOpenSettings }: {
  result: SpendingResult;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onOpenSettings: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { current, previous } = result;
  const comparison = compareSpending(current, previous);
  const title = comparison.state === 'unavailable' ? 'No se puede comparar el gasto' : 'Qué cambió en tu gasto';
  const sameAccounts = sameSpendingAccounts(current, previous);
  const sameContext = sharesSpendingContext(current, previous, sameAccounts);
  const metrics = [
    { key: 'current', label: 'Mes elegido', period: current, link: 'Ver movimientos del mes elegido' },
    { key: 'previous', label: 'Mes anterior', period: previous, link: 'Ver movimientos del mes anterior' },
  ] as const;
  return (
    <div className="assistant-spending-result">
      <h4 tabIndex={-1} ref={headingRef}>{title}</h4>
      {comparison.state === 'unavailable'
        ? <p>{comparison.reason}</p>
        : <p className="assistant-spending-outcome">
            {comparison.deltaMinor === 0 ? <strong>El gasto neto registrado no cambió.</strong>
              : <>El gasto neto registrado fue <strong>{formatMoney(Math.abs(comparison.deltaMinor), current.currency)} {comparison.deltaMinor > 0 ? 'mayor' : 'menor'}</strong>.</>}
          </p>}
      {comparison.state === 'unavailable' && comparison.recovery === 'currency-settings' ? (
        <div>
          <a className="button secondary" href={spendingReturnHref('settings', current.startDate.slice(0, 7))} onClick={onOpenSettings}>Revisar divisas y conversiones</a>
          <p>Comprueba la divisa de la cuenta y los tipos de cambio conocidos. Después, vuelve al Asistente y compara de nuevo.</p>
        </div>
      ) : null}
      {sameContext ? <p className="assistant-financial-period">{current.accountScope.label} · {current.currency}</p> : null}
      <dl className="assistant-stats">
        {metrics.map(({ key, label, period, link }) => (
          <div key={label}>
            <dt>{label} · {periodLabel(period)}</dt>
            {comparison.state === 'ready' ? <dd>{formatMoney(period.expenseMinor, period.currency)}</dd> : null}
            {comparison.state === 'unavailable' && comparison.onlyObserved ? (
              comparison.onlyObserved === key
                ? <dd>Gasto neto registrado: {formatMoney(period.expenseMinor, period.currency)}</dd>
                : <dd className="assistant-spending-scope">Sin ingresos ni gastos registrados</dd>
            ) : null}
            {!sameContext ? <dd className="assistant-spending-scope">{period.accountScope.label} · {period.currency}</dd> : null}
            {periodMovements(period, link, sameAccounts)}
          </div>
        ))}
      </dl>
      {comparison.state === 'ready' && comparison.changes.length > 0 ? (
        <div>
          <h5>Categorías que más cambiaron</h5>
          <ul className="assistant-spending-categories">
            {comparison.changes.map((item) => {
              const increased = item.deltaMinor > 0;
              const period = increased ? current : previous;
              const amount = increased ? item.amountMinor : item.previousMinor;
              const link = 'Ver movimientos del mes ' + (increased ? 'elegido' : 'anterior');
              return <li key={item.categoryId === null ? 'none' : 'category:' + item.categoryId}>
                <div><strong>{item.categoryName}</strong>
                  <span>De {formatMoney(item.previousMinor, current.currency)} a {formatMoney(item.amountMinor, current.currency)}</span>
                  {item.categoryId && amount > 0 ? <div className="assistant-spending-detail">
                    <a href={spendingMovementsLink(period, item.categoryId)} aria-label={link + ': ' + item.categoryName}>{link}</a>
                  </div> : null}
                </div>
                <strong className="assistant-spending-delta">{signedMoney(item.deltaMinor, current.currency)}</strong>
              </li>;
            })}
          </ul>
        </div>
      ) : null}
      {comparison.state === 'ready' && <AssistantSpendingSignals summary={current} />}
      <details>
        <summary>Cómo se hizo la comparación</summary>
        <p>Compara el gasto neto registrado. Los traspasos internos no cuentan como gasto y las devoluciones clasificadas lo reducen. Una categoría explica dónde cambió el gasto, no la causa del cambio. El listado por categoría puede incluir movimientos que no cuentan como gasto.</p>
        <h5>Fechas con movimientos registrados</h5>
        <dl className="assistant-stats">
          {metrics.map(({ label, period }) => {
            const dates = observedSpendingDates(period);
            return <div key={label}>
              <dt>{label}</dt>
              {dates ? <>
                <dd className="assistant-spending-scope">Primera fecha: {formatCivilDate(dates.first)}</dd>
                <dd className="assistant-spending-scope">Última fecha: {formatCivilDate(dates.last)}</dd>
              </> : <dd className="assistant-spending-scope">Fechas no disponibles.</dd>}
            </div>;
          })}
        </dl>
        <p>Estas fechas indican qué se registró dentro del periodo elegido. No confirman que el historial esté completo ni que hubiera movimientos todos los días.</p>
      </details>
    </div>
  );
}

function MonthlyReviewTask({ period, today }: { period: SpendingPeriod | undefined; today: string }) {
  const locale = getFinanceLocale();
  const monthLabel = period ? new Intl.DateTimeFormat(locale, {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(period.startDate + 'T12:00:00Z')) : null;
  const href = period ? reviewDestination(period.startDate, period.endDate, today).href : null;
  return (
    <section className="panel assistant-panel assistant-review-task" aria-labelledby="assistant-review-task-heading">
      <div>
        <h3 id="assistant-review-task-heading" tabIndex={-1}>Revisar el mes</h3>
        <p>Comprueba qué merece atención, como avisos del presupuesto y compromisos próximos. La revisión se genera solo cuando la inicias.</p>
        <p>{monthLabel ? <>Mes elegido: <strong lang={locale === 'en-GB' ? locale : undefined}>{monthLabel}</strong></> : 'Elige un mes arriba para abrir su revisión.'}</p>
      </div>
      {href ? <a className="button secondary" href={href}>Abrir revisión mensual</a> : null}
    </section>
  );
}

function DebtPlanningTask() {
  return (
    <section className="panel assistant-panel assistant-review-task" aria-labelledby="assistant-debt-heading">
      <div>
        <h3 id="assistant-debt-heading" tabIndex={-1}>Planificar deudas</h3>
        <p>Compara estrategias de pago sin IA. Ten a mano el saldo pendiente, la divisa, el tipo nominal anual y el pago mínimo mensual. Usa el tipo nominal del contrato, no la TAE; si falta un dato, consúltalo antes de simular.</p>
        <p>El enlace solo abre la sección: no registra deudas, no inicia una simulación y no hace pagos.</p>
      </div>
      <a className="button secondary" href="/planning#planning-debts">Abrir planificador de deudas</a>
    </section>
  );
}

function ExtraIncomeTask() {
  return (
    <section className="panel assistant-panel assistant-review-task" aria-labelledby="assistant-extra-income-heading">
      <div>
        <h3 id="assistant-extra-income-heading" tabIndex={-1}>Explorar ingresos extra</h3>
        <p>Compara ideas con tus propios supuestos de ventas y costes. Puedes empezar con lo que sepas: un dato pendiente no cuenta como cero.</p>
        <p>Son estimaciones, no ingresos del presupuesto. Abrir el simulador no añade datos ni inicia ningún cálculo.</p>
        <p>Si vas a pedir una revisión de sueldo o responder a una oferta, puedes{' '}
          <a href={'/planning' + salaryGuideHash}>preparar una conversación salarial</a>.</p>
      </div>
      <a className="button secondary" href="/planning#planning-extra-income">Abrir simulador de ingresos</a>
    </section>
  );
}

export function AssistantLocalTasks() {
  const today = localToday();
  const [month, setMonth] = useState(() => spendingReturnMonth(window.location.search, today) ?? today.slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SpendingResult | null>(null);
  const [error, setError] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const spendingHeading = useRef<HTMLHeadingElement>(null);
  const focusResult = useRef(false);
  const periods = spendingPeriods(month, today);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (window.location.hash === '#assistant-spending-heading' && document.activeElement === document.body &&
        spendingReturnMonth(window.location.search, today)) spendingHeading.current?.focus();
  }, [today]);
  useEffect(() => {
    if (result && focusResult.current) resultHeading.current?.focus();
    focusResult.current = false;
  }, [result]);

  function openCurrencySettings(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    rememberSpendingReturn(month, today);
    setResult(null);
  }

  function changeMonth(value: string) {
    controller.current?.abort();
    setBusy(false);
    setResult(null);
    setError(false);
    setMonth(value);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!periods || busy) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(false);
    setResult(null);
    try {
      const [current, previous] = await Promise.all([
        fetchSummary(periods.current, request.signal), fetchSummary(periods.previous, request.signal),
      ]);
      if (request.signal.aborted) return;
      focusResult.current = document.activeElement === document.body || Boolean(panel.current?.contains(document.activeElement));
      setResult({ current, previous });
    } catch {
      if (!request.signal.aborted) setError(true);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <section className="panel assistant-panel assistant-spending" aria-labelledby="assistant-spending-heading" ref={panel}>
        <div>
          <h3 id="assistant-spending-heading" ref={spendingHeading} tabIndex={-1}>¿En qué cambió mi gasto?</h3>
          <p>Compara categorías con el mes anterior. No requiere IA ni envía datos fuera del equipo.</p>
        </div>
        <form className="assistant-spending-form" onSubmit={(event) => { void submit(event); }}>
          <label className="field-label">Mes a comparar
            <DateField type="month" min="1000-02" max={today.slice(0, 7)} value={month} required
              aria-invalid={!periods} aria-describedby="assistant-spending-month-hint"
              onValueChange={next => changeMonth(next)} />
          </label>
          <button type="submit" className="button primary" disabled={!periods} aria-disabled={busy}>{error ? 'Reintentar comparación' : 'Comparar gasto'}</button>
        </form>
        <p className="assistant-spending-cutoff" id="assistant-spending-month-hint" role="status">
          {!periods ? 'Elige el mes actual o uno anterior.'
            : month === today.slice(0, 7)
              ? 'Mes en curso: se comparan los mismos días en ambos meses, hasta el ' + Number(periods.current.endDate.slice(8)) + '.'
              : 'Para los meses cerrados se compara el mes natural completo.'}
        </p>
        {busy ? <LoadingState compact message="Comparando el gasto registrado…" /> : null}
        {error ? <FeedbackMessage tone="error" title="No se pudo comparar el gasto">Comprueba la conexión local y vuelve a intentarlo.</FeedbackMessage> : null}
        {result ? <SpendingEvidence result={result} headingRef={resultHeading} onOpenSettings={openCurrencySettings} /> : null}
      </section>
      <AssistantQuestionShortcut />
      <MonthlyReviewTask period={periods?.current} today={today} />
      <AssistantRecurringTask />
      <AssistantBudgetTask />
      <AssistantGoalTask />
      <DebtPlanningTask />
      <ExtraIncomeTask />
    </>
  );
}
