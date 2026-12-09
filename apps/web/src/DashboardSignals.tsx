import { useEffect, useMemo, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { comparePeriodValues, getBudgetAlerts, type BudgetSignalCategory } from './financial-signals.js';
import { formatMoney as sharedFormatMoney } from './finance-format.js';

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
  readonly accountScope?: { readonly label: string };
}

interface BudgetData {
  readonly month: string;
  readonly categories: readonly BudgetSignalCategory[];
}
interface SmallExpenseTrendBucket {
  readonly period: string;
  readonly occurrenceCount: number;
  readonly grossAmountMinor: number;
  readonly refundAmountMinor: number;
  readonly netObservedAmountMinor: number;
}
interface SmallExpenseRecurrence {
  readonly occurrenceCount: number;
  readonly estimatedIntervalDays: number | null;
  readonly estimatedFrequency: string | null;
  readonly meanChargeMinor: number;
  readonly amountDeviationPercent: number;
  readonly intervalDeviationPercent: number | null;
  readonly cadenceChanged: boolean;
  readonly annualizedEstimateMinor: number | null;
  readonly annualizationRule: string | null;
  readonly reviewSuggested: boolean;
  readonly confidence: 'candidate_only';
  readonly warnings: readonly string[];
}
interface SmallExpenseGroup {
  readonly payeeLabel: string;
  readonly payeeVariants: readonly string[];
  readonly accountId: string;
  readonly accountName: string;
  readonly categoryId: string | null;
  readonly categoryName: string;
  readonly currencyCode: string;
  readonly thresholdMinor: number;
  readonly occurrenceCount: number;
  readonly grossAmountMinor: number;
  readonly refundCount: number;
  readonly refundAmountMinor: number;
  readonly netObservedAmountMinor: number;
  readonly firstDate: string;
  readonly lastDate: string;
  readonly weeklyEvolution: readonly SmallExpenseTrendBucket[];
  readonly monthlyEvolution: readonly SmallExpenseTrendBucket[];
  readonly annualEvolution: readonly SmallExpenseTrendBucket[];
  readonly recurrence: SmallExpenseRecurrence | null;
  readonly sourceTransactionCount: number;
  readonly sourceTransactionIdsTruncated: boolean;
  readonly warnings: readonly string[];
}
interface SmallExpenseReport {
  readonly period: { readonly startDate: string; readonly endDate: string };
  readonly thresholdMajor: number;
  readonly totalSmallExpenseGroups: number;
  readonly returnedGroups: number;
  readonly truncatedGroupCount: number;
  readonly groups: readonly SmallExpenseGroup[];
  readonly limitations: readonly string[];
}
type SmallExpenseNavigationGroup = Pick<SmallExpenseGroup, 'accountId' | 'categoryId' | 'payeeLabel' | 'payeeVariants'>;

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
  readonly comparison: Pick<Summary, 'startDate' | 'endDate' | 'incomeMinor' | 'expenseMinor' | 'savingsMinor' | 'savingsRatePercent'> | null;
  readonly reloadKey: number;
  readonly onNavigate: (href: string) => void;
  readonly onQuickRegister: (kind: QuickRegisterKind) => void;
  readonly onOpenSmallExpenseGroup: (group: SmallExpenseNavigationGroup) => void;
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

export function DashboardSignals({
  accounts, activeAccountIds, accountScopeLabel, currency, summary, comparison, reloadKey, onNavigate, onQuickRegister, onOpenSmallExpenseGroup,
}: DashboardSignalsProps) {
  const [budget, setBudget] = useState<BudgetData | null>(null);
  const [budgetLoading, setBudgetLoading] = useState(true);
  const [budgetError, setBudgetError] = useState('');
  const [smallExpenseReport, setSmallExpenseReport] = useState<SmallExpenseReport | null>(null);
  const [smallExpenseLoading, setSmallExpenseLoading] = useState(true);
  const [smallExpenseError, setSmallExpenseError] = useState('');
  const budgetMonth = useMemo(localMonth, [reloadKey]);
  const activeIds = useMemo(() => new Set(activeAccountIds), [activeAccountIds]);
  const activeAccountScopeKey = [...activeAccountIds].sort().join('|');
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

  useEffect(() => {
    const controller = new AbortController();
    setSmallExpenseLoading(true);
    setSmallExpenseReport(null);
    setSmallExpenseError('');
    const query = new URLSearchParams({ startDate: summary.startDate, endDate: summary.endDate });
    void fetch('/api/v1/insights/small-expenses?' + query.toString(), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).then(async (response) => {
      const payload = await response.json().catch(() => ({})) as ApiPayload<SmallExpenseReport>;
      if (!response.ok || !payload.data) {
        throw new Error(payload.error?.message ?? 'No se ha podido analizar la acumulación de pequeños gastos.');
      }
      if (!controller.signal.aborted) setSmallExpenseReport(payload.data);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setSmallExpenseReport(null);
        setSmallExpenseError(error instanceof Error ? error.message : 'No se ha podido analizar la acumulación de pequeños gastos.');
      }
    }).finally(() => {
      if (!controller.signal.aborted) setSmallExpenseLoading(false);
    });
    return () => controller.abort();
  }, [activeAccountScopeKey, reloadKey, summary.endDate, summary.startDate]);

  const alerts = useMemo(() => getBudgetAlerts(budget?.categories ?? []), [budget]);
  const evaluableCategoryCount = (budget?.categories ?? []).filter((category) =>
    !category.isIncome && !category.hidden && category.budgetedMinor !== null &&
    category.budgetedMinor > 0 && category.spentMinor !== null && category.availableMinor !== null).length;

  return (
    <section className="content-section dashboard-signals" aria-labelledby="dashboard-signals-heading">
      <div className="section-heading">
        <div><p className="eyebrow">CONTEXTO Y SIGUIENTES PASOS</p><h2 id="dashboard-signals-heading">Señales accionables</h2></div>
        <span className="date-badge">{summary.startDate} — {summary.endDate} · {currency}</span>
      </div>
      <p className="section-context">Ámbito global activo: {accountScopeLabel.replace(/^Cuentas seleccionadas:\s*/, '')}. Las comparativas usan la misma selección global y divisa de análisis; las alertas pertenecen al presupuesto completo de Actual.</p>

      {comparison ? (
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
        <article className="panel"><EmptyState title="Comparación no disponible" body="No se ha podido obtener el periodo anterior con el mismo ámbito. Los importes actuales se mantienen separados, sin estimar una variación." /></article>
      )}

      <article className="panel small-expenses-panel" aria-labelledby="small-expenses-heading">
        <div className="panel-heading">
          <div><p className="eyebrow">GASTO DE PEQUEÑO IMPORTE</p><h3 id="small-expenses-heading">Pequeños gastos que se acumulan</h3></div>
          <span className="muted-label">Umbral por cargo: ≤ 5 unidades principales</span>
        </div>
        <p className="signal-note">Agrupación por beneficiario, cuenta, categoría y divisa nativa. El gasto observado, los posibles reembolsos y las estimaciones recurrentes se mantienen separados; no se suman divisas incompatibles.</p>
        {smallExpenseLoading ? <LoadingState message="Analizando los movimientos del periodo…" compact /> : null}
        {smallExpenseError ? <FeedbackMessage tone="error" title="Análisis no disponible">{smallExpenseError}</FeedbackMessage> : null}
        {!smallExpenseLoading && !smallExpenseError && smallExpenseReport?.groups.length === 0 ? (
          <EmptyState title="No se han detectado pequeños gastos agrupables" body="No hay cargos que cumplan el umbral por divisa en el periodo y ámbito seleccionados. Los movimientos con divisa desconocida no se comparan." />
        ) : null}
        {!smallExpenseLoading && !smallExpenseError && smallExpenseReport && smallExpenseReport.groups.length > 0 ? (
          <div className="comparison-rows">
            {smallExpenseReport.groups.map((group) => (
              <div className="comparison-row" key={[group.accountId, group.categoryId ?? '', group.currencyCode, group.payeeLabel].join('|')}>
                <div>
                  <span>{group.payeeVariants[0] ?? group.payeeLabel}</span>
                  <strong>{money(group.grossAmountMinor, group.currencyCode)}</strong>
                </div>
                <div className="comparison-meta">
                  <span>{group.occurrenceCount} cargos · {group.accountName} · {group.categoryName} · {group.currencyCode} · {group.firstDate} — {group.lastDate}</span>
                  <span>Bruto observado: {money(group.grossAmountMinor, group.currencyCode)} · Posibles reembolsos: {money(group.refundAmountMinor, group.currencyCode)} · Neto observado: {money(group.netObservedAmountMinor, group.currencyCode)}</span>
                  <span>Umbral aplicado por cargo: {money(group.thresholdMinor, group.currencyCode)}. Movimientos fuente: {group.sourceTransactionCount}{group.sourceTransactionIdsTruncated ? ' (la respuesta limita los identificadores a 25)' : ''}.</span>
                  {group.recurrence ? (
                    <>
                      <span>Candidato estadístico, no confirmado: {group.recurrence.occurrenceCount} cargos · {group.recurrence.estimatedFrequency ?? 'frecuencia irregular'}.</span>
                      {group.recurrence.annualizedEstimateMinor !== null
                        ? <span>Coste anual estimado (no observado): {money(group.recurrence.annualizedEstimateMinor, group.currencyCode)}. Regla: importe medio × 365 / intervalo estimado en días.</span>
                        : <span>No se estima un coste anual: la cadencia o la variación de importes no ofrece evidencia suficiente.</span>}
                      {group.recurrence.reviewSuggested ? <span className="warning-text">Revisión manual sugerida: la cadencia ha cambiado o no se observa un cargo dentro del margen esperado.</span> : null}
                    </>
                  ) : <span>No hay evidencia suficiente para identificar una recurrencia estable.</span>}
                  <details>
                    <summary>Ver evolución semanal, mensual y anual</summary>
                    <p className="section-footnote">Semanal: {group.weeklyEvolution.slice(-4).map((bucket) => bucket.period + ' ' + money(bucket.grossAmountMinor, group.currencyCode)).join(' · ') || 'Sin datos'}.</p>
                    <p className="section-footnote">Mensual: {group.monthlyEvolution.slice(-6).map((bucket) => bucket.period + ' ' + money(bucket.grossAmountMinor, group.currencyCode)).join(' · ') || 'Sin datos'}.</p>
                    <p className="section-footnote">Anual: {group.annualEvolution.map((bucket) => bucket.period + ' ' + money(bucket.grossAmountMinor, group.currencyCode)).join(' · ') || 'Sin datos'}.</p>
                    {group.warnings.map((warning) => <p className="warning-text" key={warning}>{warning}</p>)}
                  </details>
                  <div className="button-row">
                    <button className="button secondary" type="button" onClick={() => onOpenSmallExpenseGroup(group)}>
                      Ver movimientos relacionados ({group.sourceTransactionCount})
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {smallExpenseReport && smallExpenseReport.truncatedGroupCount > 0
          ? <p className="signal-note">Se muestran {smallExpenseReport.returnedGroups} de {smallExpenseReport.totalSmallExpenseGroups} grupos. Acota el periodo o la cuenta para ver otros grupos.</p>
          : null}
        {smallExpenseReport ? <details><summary>Alcance y limitaciones del análisis</summary>
          {smallExpenseReport.limitations.map((limitation) => <p className="section-footnote" key={limitation}>{limitation}</p>)}
        </details> : null}
      </article>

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
          <div className="panel-heading"><div><p className="eyebrow">PRESUPUESTO DE ACTUAL</p><h3 id="budget-alert-heading">Límites que requieren atención</h3></div><span className="muted-label">{budget?.month ?? budgetMonth}</span></div>
          {budgetLoading ? <LoadingState message="Comprobando límites del presupuesto…" compact /> : null}
          {budgetError ? <FeedbackMessage tone="error" title="Alertas no disponibles">{budgetError} No se interpretan datos ausentes como cero.</FeedbackMessage> : null}
          {!budgetLoading && !budgetError && alerts.length > 0 ? (
            <ul className="signal-alert-list">
              {alerts.map((alert) => (
                <li key={alert.categoryId} className={alert.kind === 'over-budget' ? 'signal-alert over' : 'signal-alert near'}>
                  <div><strong>{alert.categoryName}</strong><span>{alert.kind === 'over-budget' ? 'Presupuesto superado' : 'Alcanza o supera el 80 % del límite'}</span></div>
                  <div className="signal-alert-values"><strong>{money(alert.spentMinor, currency)}</strong><span>{new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(alert.percentUsed)} % usado</span></div>
                  {alert.kind === 'over-budget'
                    ? <p>Exceso calculado por Actual: {money(alert.overByMinor, currency)} sobre el importe asignado.</p>
                    : <p>Restante según Actual: {money(alert.availableMinor, currency)}. Se muestra para anticipar un posible exceso, no como gasto confirmado futuro.</p>}
                </li>
              ))}
            </ul>
          ) : null}
          {!budgetLoading && !budgetError && alerts.length === 0 ? (
            <EmptyState
              title={evaluableCategoryCount === 0 ? 'Datos insuficientes para evaluar límites' : 'Sin alertas de límite'}
              body={evaluableCategoryCount === 0
                ? 'No hay categorías con presupuesto, gasto y disponible conocidos para determinar una alerta. No se rellenan los desconocidos con cero.'
                : 'No hay categorías evaluables que superen el límite o alcancen el umbral del 80 % en este mes.'}
            />
          ) : null}
          <p className="signal-note">Mes {budget?.month ?? budgetMonth}. Estas asignaciones pertenecen al presupuesto completo de Actual, no a una cuenta seleccionada. Las alertas se ordenan primero por exceso y después por porcentaje de consumo.</p>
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
        <p className="signal-note" id="transfer-shortcut-note">La transferencia requiere dos cuentas abiertas dentro del ámbito global, de la misma divisa y ambas dentro o ambas fuera de presupuesto. Se utiliza el beneficiario de transferencia verificado de Actual y se exige previsualización y confirmación; no se inventan tipos de cambio ni se crean dos movimientos ordinarios.</p>
      </article>

      <article className="panel planning-status-panel" aria-labelledby="planning-status-heading">
        <div className="panel-heading"><div><p className="eyebrow">PLANIFICACIÓN</p><h3 id="planning-status-heading">Estimaciones, objetivos y compromisos</h3></div></div>
        <p>Las previsiones actuales son escenarios estimados y los candidatos recurrentes son patrones detectados, no pagos confirmados. Los objetivos definidos por el usuario y el registro de compromisos futuros aún no están implementados; no se mostrarán como si existieran datos.</p>
        <div className="button-row"><button className="button secondary" type="button" onClick={() => onNavigate('/planning')}>Abrir planificación</button></div>
      </article>
    </section>
  );
}
