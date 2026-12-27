import { expenseScopeKey } from './small-expense-display.js';
import { useEffect, useMemo, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { comparePeriodValues, getBudgetAlerts, budgetSignalEvaluable, type BudgetAlert, type BudgetSignalCategory } from './financial-signals.js';
import { formatMoney as sharedFormatMoney } from './finance-format.js';
import { reportComparison } from './report-comparison.js';
import { SmallExpensesPanel, type SmallExpenseNavigationGroup } from './SmallExpensesPanel.js';

interface Account {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
  readonly offBudget: boolean;
  readonly currentBalanceMinor: number | null;
  readonly displayBalanceMinor?: number | null;
  readonly displayCurrency?: string;
}

interface Summary {
  readonly currency: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly incomeMinor: number;
  readonly expenseMinor: number;
  readonly savingsMinor: number;
  readonly savingsRatePercent: number | null;
  readonly transactionCount: number;
  readonly unconvertedTransactionCount?: number;
  readonly accountScope?: { readonly accountIds: readonly string[] };
}

interface BudgetData {
  readonly month: string;
  readonly currency?: unknown;
  readonly categories: readonly BudgetSignalCategory[];
}
interface ApiPayload<T> {
  readonly data?: T;
  readonly error?: { readonly message?: string };
}

type QuickRegisterKind = 'income' | 'expense' | 'transfer';

interface DashboardSignalsProps {
  readonly accounts: readonly Account[];
  readonly activeAccountIds: readonly string[];
  readonly accountScopeLabel: string;
  readonly currency: string;
  readonly summary: Summary;
  readonly comparison: Summary | null;
  readonly reloadKey: number;
  readonly onNavigate: (target: string | SmallExpenseNavigationGroup) => void;
  readonly onQuickRegister: (kind: QuickRegisterKind) => void;
}

function localMonth(): string {
  const now = new Date();
  return String(now.getFullYear()).padStart(4, '0') + '-' + String(now.getMonth() + 1).padStart(2, '0');
}

function money(amountMinor: number, currency: string): string {
  return sharedFormatMoney(amountMinor, currency);
}

function signedMoney(amountMinor: number, currency: string): string {
  return (amountMinor > 0 ? '+' : '') + money(amountMinor, currency);
}

function percentage(value: number): string {
  return new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1, signDisplay: 'always' }).format(value) + ' %';
}

function changeDescription(current: number, previous: number, currency: string): string {
  const change = comparePeriodValues(current, previous);
  return 'Cambio absoluto: ' + signedMoney(change.absoluteMinor, currency) + '. ' +
    (change.percentageChange === null
      ? 'Variación porcentual no aplicable: el valor del periodo anterior no es positivo.'
      : 'Variación porcentual: ' + percentage(change.percentageChange) + '.');
}

function DashboardPeriodComparison({ summary, comparison, currency }: {
  summary: Summary; comparison: Summary | null; currency: string;
}) {
  const comparisonNotice = comparison ? reportComparison(summary, comparison).notice : null;
  return comparison && !comparisonNotice ? (
  <article className="panel period-comparison-panel" aria-labelledby="period-comparison-heading">
    <div className="panel-heading">
      <div><p className="eyebrow">PERIODO ANTERIOR</p><h3 id="period-comparison-heading">Cambio frente al periodo previo</h3></div>
      <span className="muted-label">{comparison.startDate} — {comparison.endDate}</span>
    </div>
    <div className="comparison-rows">
      <div className="comparison-row">
        <div><span>Ingresos</span><strong>{money(summary.incomeMinor, currency)}</strong></div>
        <div className="comparison-meta"><span>Anterior: {money(comparison.incomeMinor, currency)}</span><span>{changeDescription(summary.incomeMinor, comparison.incomeMinor, currency)}</span></div>
      </div>
      <div className="comparison-row">
        <div><span>Gastos</span><strong>{money(summary.expenseMinor, currency)}</strong></div>
        <div className="comparison-meta"><span>Anterior: {money(comparison.expenseMinor, currency)}</span><span>{changeDescription(summary.expenseMinor, comparison.expenseMinor, currency)}</span></div>
      </div>
      <div className="comparison-row">
        <div><span>Ahorro neto</span><strong>{money(summary.savingsMinor, currency)}</strong></div>
        <div className="comparison-meta"><span>Anterior: {money(comparison.savingsMinor, currency)}</span><span>{changeDescription(summary.savingsMinor, comparison.savingsMinor, currency)}</span></div>
      </div>
      <div className="comparison-row">
        <div><span>Tasa de ahorro</span><strong>{summary.savingsRatePercent === null ? 'No aplicable' : percentage(summary.savingsRatePercent).replace('+', '')}</strong></div>
        <div className="comparison-meta">
          <span>Anterior: {comparison.savingsRatePercent === null ? 'No aplicable' : percentage(comparison.savingsRatePercent).replace('+', '')}</span>
          <span>{summary.savingsRatePercent === null || comparison.savingsRatePercent === null
            ? 'Variación en puntos porcentuales no disponible: una de las tasas no es aplicable.'
            : 'Cambio absoluto: ' + percentage(summary.savingsRatePercent - comparison.savingsRatePercent) + ' puntos porcentuales.'}</span>
        </div>
      </div>
    </div>
    <p className="section-footnote">El cambio absoluto se expresa en {currency}. El porcentaje solo aparece si la base del periodo anterior es positiva; un cero o un valor negativo no se presenta como una variación porcentual normal.</p>
  </article>
) : (
  <article className="panel"><EmptyState title="Comparación no disponible" body={comparisonNotice ?? 'No se ha podido obtener el periodo anterior. Los importes actuales se mantienen separados, sin estimar una variación.'} /></article>
);
}

function budgetCurrencyCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z]{3}$/u.test(value) && value !== 'XXX' ? value : null;
}

function budgetCurrencyNote(currency: string | null): string {
  return currency ? 'Divisa del presupuesto: ' + currency + '. ' : '';
}

function BudgetLimitAlert({ alert, currency }: { alert: BudgetAlert; currency: string | null }) {
  const over = alert.kind === 'over-budget';
  const net = currency !== null && alert.netSpentMinor !== null ? money(alert.netSpentMinor, currency) : null;
  const ratio = alert.percentUsed === null ? null : new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(alert.percentUsed) + ' % usado';
  return (
    <li className={over ? 'signal-alert over' : 'signal-alert near'}>
      <div><strong>{alert.categoryName}</strong><span>{over ? 'Saldo de categoría negativo' : 'Alcanza o supera el 80 % de la asignación del mes'}</span></div>
      {(net !== null || ratio !== null) && <div className="signal-alert-values">
        {net !== null && <><strong>{net}</strong><span>Gasto neto</span></>}
        {ratio !== null && <span>{ratio}</span>}
      </div>}
      {currency ? (over
        ? <p>Saldo de categoría: {money(alert.availableMinor, currency)}. Puede incluir arrastres de meses anteriores.</p>
        : <p>Disponible: {money(alert.availableMinor, currency)}. Puede incluir arrastres. Se muestra para anticipar un posible exceso, no como gasto confirmado futuro.</p>) : null}
    </li>
  );
}

export function DashboardSignals({
  accounts, activeAccountIds, accountScopeLabel, currency, summary, comparison, reloadKey, onNavigate, onQuickRegister,
}: DashboardSignalsProps) {
  const [budget, setBudget] = useState<BudgetData | null>(null);
  const [budgetLoading, setBudgetLoading] = useState(true);
  const [budgetError, setBudgetError] = useState('');
  const budgetMonth = useMemo(localMonth, [reloadKey]);
  const activeIds = useMemo(() => new Set(activeAccountIds), [activeAccountIds]);
  const activeAccountScopeKey = expenseScopeKey(activeAccountIds);
  const scopedOpenAccounts = accounts.filter((account) => !account.closed && activeIds.has(account.id));
  const knownBalances = scopedOpenAccounts.filter((account) => account.currentBalanceMinor !== null);
  const offBudgetAccounts = scopedOpenAccounts.filter((account) => account.offBudget);

  useEffect(() => {
    const controller = new AbortController();
    setBudgetLoading(true);
    setBudgetError('');
    void fetch('/api/v1/budgets/' + encodeURIComponent(budgetMonth), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).then(async (response) => {
      const payload = await response.json().catch(() => ({})) as ApiPayload<BudgetData>;
      if (!response.ok || !payload.data) {
        throw new Error(payload.error?.message ?? 'No se ha podido comprobar el presupuesto del mes.');
      }
      if (!controller.signal.aborted) setBudget(payload.data);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setBudget(null);
        setBudgetError(error instanceof Error ? error.message : 'No se ha podido comprobar el presupuesto del mes.');
      }
    }).finally(() => {
      if (!controller.signal.aborted) setBudgetLoading(false);
    });
    return () => controller.abort();
  }, [budgetMonth, reloadKey]);



  const alerts = useMemo(() => getBudgetAlerts(budget?.categories ?? []), [budget]);
  const budgetReady = !budgetLoading && !budgetError;
  const budgetCurrency = budgetReady ? budgetCurrencyCode(budget?.currency) : null;
  const showAlerts = budgetReady && alerts.length > 0;
  const evaluableCategoryCount = (budget?.categories ?? []).filter(budgetSignalEvaluable).length;

  return (
    <section className="content-section dashboard-signals" aria-labelledby="dashboard-signals-heading">
      <div className="section-heading">
        <div><p className="eyebrow">ENTENDER Y MEJORAR</p><h2 id="dashboard-signals-heading">Dónde se va el dinero y qué puedo mejorar</h2></div>
        <span className="date-badge">{summary.startDate} — {summary.endDate} · {currency}</span>
      </div>
      <p className="section-context">Ámbito global activo: {accountScopeLabel.replace(/^Cuentas seleccionadas:\s*/, '')}. Las comparaciones requieren datos comparables. Las alertas pertenecen al presupuesto completo.</p>

      <DashboardPeriodComparison summary={summary} comparison={comparison} currency={currency} />

      <SmallExpensesPanel key={JSON.stringify([activeAccountScopeKey, summary.startDate, summary.endDate, reloadKey])}
        startDate={summary.startDate} endDate={summary.endDate} accountScopeKey={activeAccountScopeKey} accountScopeLabel={accountScopeLabel} reloadKey={reloadKey} onOpenGroup={(group) => onNavigate(group)} />

      <div className="two-column">
        <article className="panel" aria-labelledby="account-signal-heading">
          <div className="panel-heading"><div><p className="eyebrow">SALDOS ACTUALES</p><h3 id="account-signal-heading">Cobertura de cuentas</h3></div><span className="muted-label">{scopedOpenAccounts.length} en el ámbito</span></div>
          <div className="signal-metrics">
            <div><span>Saldos conocidos</span><strong>{knownBalances.length} / {scopedOpenAccounts.length}</strong></div>
            <div><span>Fuera de presupuesto</span><strong>{offBudgetAccounts.length}</strong></div>
          </div>
          <p className="signal-note">Estos son saldos actuales, no efectivo disponible. Patrimonio neto: no disponible porque falta clasificación fiable de activo/pasivo; no se deduce por el signo del saldo.</p>
          <div className="button-row"><button className="button secondary" type="button" onClick={() => onNavigate('/accounts')}>Ver cuentas y saldos</button></div>
        </article>

        <article className="panel" aria-labelledby="budget-alert-heading">
          <div className="panel-heading"><div><p className="eyebrow">PRESUPUESTO MENSUAL</p><h3 id="budget-alert-heading">Límites que requieren atención</h3></div><span className="muted-label">{budget?.month ?? budgetMonth}</span></div>
          {budgetLoading ? <LoadingState message="Comprobando límites del presupuesto…" compact /> : null}
          {budgetError ? <FeedbackMessage tone="error" title="Alertas no disponibles">{budgetError} No se interpretan datos ausentes como cero.</FeedbackMessage> : null}
          {showAlerts && !budgetCurrency ?
            <FeedbackMessage tone="warning" title="Divisa del presupuesto no disponible">No se muestran los importes. Los porcentajes solo aparecen si están comprobados.</FeedbackMessage> : null}
          {showAlerts ? <ul className="signal-alert-list">
            {alerts.map((alert) => <BudgetLimitAlert key={alert.categoryId} alert={alert} currency={budgetCurrency} />)}
          </ul> : null}
          {budgetReady && alerts.length === 0 ? (
            <EmptyState
              title={evaluableCategoryCount === 0 ? 'Datos insuficientes para evaluar límites' : 'Sin alertas de límite'}
              body={evaluableCategoryCount === 0
                ? 'Faltan asignaciones positivas, importes de gasto neto o saldos comprobados para evaluar los límites. Los datos desconocidos no se rellenan con cero.'
                : 'Ninguna categoría evaluable tiene saldo negativo ni alcanza el umbral del 80 % de la asignación del mes.'}
            />
          ) : null}
          <p className="signal-note">Mes {budget?.month ?? budgetMonth}. {budgetCurrencyNote(budgetCurrency)}Estas asignaciones pertenecen al presupuesto completo, no a una cuenta seleccionada. Las alertas se ordenan primero por saldo negativo y después por porcentaje de consumo.</p>
        </article>
      </div>

      <article className="panel quick-actions-panel" aria-labelledby="quick-actions-heading">
        <div className="panel-heading"><div><p className="eyebrow">TAREAS FRECUENTES</p><h3 id="quick-actions-heading">Acciones rápidas</h3></div></div>
        <div className="quick-actions">
          <button className="button primary" type="button" onClick={() => onQuickRegister('income')}>Registrar ingreso</button>
          <button className="button secondary" type="button" onClick={() => onQuickRegister('expense')}>Registrar gasto</button>
          <button className="button secondary" type="button" onClick={() => onNavigate('/movements')}>Buscar y revisar movimientos</button>
          <button className="button secondary" type="button" disabled={scopedOpenAccounts.length < 2} onClick={() => onQuickRegister('transfer')} aria-describedby="transfer-shortcut-note">Registrar transferencia</button>
        </div>
        <p className="signal-note" id="transfer-shortcut-note">La transferencia requiere dos cuentas abiertas dentro del ámbito global, de la misma divisa y ambas dentro o ambas fuera de presupuesto. Se utiliza el beneficiario de transferencia verificado para la cuenta de destino y se exige previsualización y confirmación; no se inventan tipos de cambio ni se crean dos movimientos ordinarios.</p>
      </article>

      <article className="panel planning-status-panel" aria-labelledby="planning-status-heading">
        <div className="panel-heading"><div><p className="eyebrow">PLANIFICACIÓN</p><h3 id="planning-status-heading">Objetivos y flujo de caja</h3></div></div>
        <p>Los objetivos de ahorro y los compromisos registrados se gestionan en Planificación. Inicio resume los próximos compromisos, movimientos futuros y patrones candidatos que están disponibles; el flujo de caja detallado de 7, 30 o 90 días se consulta en Planificación. Las proyecciones son escenarios estimados, no dinero disponible ni garantías de cobros o pagos futuros.</p>
        <div className="button-row"><button className="button secondary" type="button" onClick={() => onNavigate('/planning')}>Abrir planificación</button></div>
      </article>
    </section>
  );
}
