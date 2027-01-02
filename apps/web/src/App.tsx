import { accountsScreenState } from './account-creation.js';
import { MobileDock } from './MobileDock.js';
import { useManualMovementSession } from './manual-draft-memory.js';
import type { SortKey, MovementTransaction as Transaction } from './movement-data.js';
import { ErrorNotice, PeriodReadState } from './PeriodReadState.js';
import { type ApiPayload, apiData, apiResponse, ApiError, queryFor } from './app-api.js';
import { useMonthlyTrend } from './use-monthly-trend.js';
import { currentDate, periodFor, monthlyTrendWindows, previousPeriod } from './app-period.js';
import { useRootTheme } from './use-root-theme.js';
import { AssistantRoute } from './AssistantRoute.js';
import { PlanningRoute } from './PlanningRoute.js';
import { MovementsView } from './MovementsView.js';
import { SummaryNavigation } from './SummaryNavigation.js';
import { pageHeader, pageTitle } from './app-navigation.js';
import { AccountScopePanel, showEarlyScope, type AccountScopeDraft } from './AccountScopePanel.js';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { confirmPreferencesReset, type ConfirmFunction } from './settings-confirmations.js';
import { EmptyState, LoadingState } from './AsyncStates.js';
import { CategoryBars } from './CategoryBars.js';
import { SummaryLead } from './SummaryLead.js';
import { MonthlyTrendPanel } from './MonthlyTrendPanel.js';
import { summaryEmptyScope, summaryValue, type Summary, type SummaryEmptyScope, type SummaryRun } from './summary-response.js';
import './summary-pilot.css';
import { DashboardSignals } from './DashboardSignals.js';
import { FinancialDecisionCenter } from './FinancialDecisionCenter.js';
import { createFindingNavigation } from './finding-navigation.js';
import { PeriodPanel, type PeriodMode } from './PeriodPanel.js';
import { createDashboardNavigation } from './small-expense-navigation.js';
import { focusMovementRoute, movementCategoryFromLocation, statementImportHref } from './movement-category-link.js';
import { setFinanceLocale, urlPeriod as p } from './finance-format.js';
import { useReportHistorySync } from './use-report-history-sync.js';
import type { AppPreferences } from './SettingsCenter.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import type { CurrencyPreferences } from './CurrencySettings.js';

const CurrencySettings = lazy(() => import('./CurrencySettings.js').then(({ CurrencySettings }) => ({ default: CurrencySettings })));
const AccountsPanel = lazy(() => import('./AccountsPanel.js').then((module) => ({ default: module.AccountsPanel })));
const BudgetPanel = lazy(() => import('./BudgetPanel.js').then((module) => ({ default: module.BudgetPanel })));
const FinancialIntelligencePanel = lazy(() => import('./FinancialIntelligencePanel.js').then((module) => ({ default: module.FinancialIntelligencePanel })));
const GoalsPanel = lazy(() => import('./GoalsPanel.js').then(({ GoalsPanel }) => ({ default: GoalsPanel })));
const PeriodicReviewPanel = lazy(() => import('./PeriodicReviewPanel.js').then((module) => ({ default: module.PeriodicReviewPanel })));
const ReportsPanel = lazy(() => import('./ReportsPanel.js').then((module) => ({ default: module.ReportsPanel })));
const SettingsCenter = lazy(() => import('./SettingsCenter.js').then((module) => ({ default: module.SettingsCenter })));
const WealthDocumentsPanel = lazy(() => import('./WealthDocumentsPanel.js').then((module) => ({ default: module.WealthDocumentsPanel })));

type ConnectionState = 'checking' | 'connected' | 'unconfigured' | 'error';

const connectionLabels: Record<ConnectionState, string> = {
  connected: 'Conexión local', checking: 'Conectando…', unconfigured: 'Configura tu presupuesto', error: 'Sin conexión',
};

interface Account {
  id: string;
  name: string;
  closed: boolean;
  offBudget: boolean;
  currentBalanceMinor: number | null;
  currencyCode?: string | null;
  nativeCurrencyCode?: string | null;
  displayBalanceMinor?: number | null;
  displayCurrency?: string;
  balanceConversion?: { warning?: string };
  classification?: 'asset' | 'liability' | null;
}
interface Category {
  id: string;
  name: string;
  groupId: string;
  isIncome: boolean;
}
interface AccountScopePreference {
  mode: 'all' | 'selected';
  accountIds: string[];
  label?: string;
  activeAccountIds?: string[];
  accountNames?: string[];
  warning?: string;
}
const APP_SHELL_CLASSES = new Map([['/', 'app-shell summary-shell'], ['/movements', 'app-shell movements-shell']]);

function displayCurrencyForRoute(independent: boolean, summaryCurrency: string | undefined, preference: string | undefined) {
  return (independent ? preference : summaryCurrency ?? preference) ?? 'EUR';
}

function wealthSearchContext(scope: AccountScopePreference | undefined | null, scopeSaving: boolean, currencySaving: boolean) {
  return { scopeReady: Boolean(scope && !scope.warning), scopeUpdating: scopeSaving || currencySaving };
}

export function App({ confirm, firstSummary, movementBudget }: { confirm: ConfirmFunction; firstSummary: SummaryEmptyScope | null; movementBudget: MovementBudgetSnapshot | null }) {
  const [firstSummaryScope, setFirstSummaryScope] = useState(firstSummary);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (firstSummary) titleRef.current?.focus();
  }, [firstSummary]);
  const [connection, setConnection] = useState<ConnectionState>('checking');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountsCurrent, setAccountsCurrent] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [transactionTotal, setTransactionTotal] = useState(0);
  const [summaryRun, setSummary] = useState<SummaryRun | null>(null);
  const summary = summaryValue(summaryRun);
  const [comparison, setComparison] = useState<Summary | null>(null);
  const [bootError, setBootError] = useState('');
  const [dataError, setDataError] = useState('');
  const [bootLoaded, setBootLoaded] = useState(false);
  const [dataLoading, setDataLoading] = useState(false);
  const [settledMovementRequest, setSettledMovementRequest] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [mode, setMode] = useState<PeriodMode>(p().mode);
  const [anchor, setAnchor] = useState(currentDate);
  const [customStart, setCustomStart] = useState(p().startDate);
  const [customEnd, setCustomEnd] = useState(p().endDate);
  const [accountFilter, setAccountFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState(movementCategoryFromLocation);
  const [searchText, setSearchText] = useState('');
  const [searchRevision, setSearchRevision] = useState(0);
  const [uncategorizedOnly, setUncategorizedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<SortKey>('date');
  const [sortAscending, setSortAscending] = useState(false);
  const [currencyPreferences, setCurrencyPreferences] = useState<CurrencyPreferences>({
    displayCurrency: 'EUR', accountCurrencyOverrides: {}, exchangeRates: [],
  });
  const [currencySaving, setCurrencySaving] = useState(false);
  const [movementNotice, setMovementNotice] = useState('');
  const [appPreferences, setAppPreferences] = useState<AppPreferences>({ theme: 'system', locale: 'es-ES' });
  const [, setFormattingRevision] = useState(0);
  const [appPreferencesSaving, setAppPreferencesSaving] = useState(false);
  const [appPreferencesError, setAppPreferencesError] = useState('');
  const [appPreferencesNotice, setAppPreferencesNotice] = useState('');
  const [preferencesResetting, setPreferencesResetting] = useState(false);
  const [preferencesResetError, setPreferencesResetError] = useState('');
  const [preferencesResetNotice, setPreferencesResetNotice] = useState('');
  const [accountScope, setAccountScope] = useState<AccountScopePreference | null>(null);
  const [accountScopeDraft, setAccountScopeDraft] = useState<AccountScopeDraft>({ mode: 'all', accountIds: [] });
  const [accountScopeSaving, setAccountScopeSaving] = useState(false);
  const scopeSaving = accountScopeSaving || preferencesResetting;
  const [accountScopeSaveError, setAccountScopeSaveError] = useState('');
  const [accountScopeSaveNotice, setAccountScopeSaveNotice] = useState('');
  const { manualDraft, manualQuickRequest, setManualQuickRequest, registerNotice, setRegisterNotice } = useManualMovementSession();
  const [findingTransactionIds, setFindingTransactionIds] = useState<readonly string[]>([]);

  const [route, setRoute] = useState(() => window.location.pathname.replace(/\/+$/, '') || '/');
  const previousRoute = useRef(route);

  useRootTheme(appPreferences.theme);
  useEffect(() => {
    setFinanceLocale(appPreferences.locale);
    setFormattingRevision((value) => value + 1);
  }, [appPreferences]);

  useReportHistorySync(setRoute, setMode, setCustomStart, setCustomEnd);

  useEffect(() => {
    document.title = pageTitle(route);
    focusMovementRoute(route, previousRoute);
    if (route !== '/') setFirstSummaryScope(null);
  }, [route]);

  function navigate(event: MouseEvent<HTMLAnchorElement>, href: string): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (event.currentTarget.origin !== window.location.origin) return;
    event.preventDefault();
    navigateTo(href);
  }
  function navigateTo(href: string): void {
    if (href !== '/movements') setFindingTransactionIds([]);
    if (window.location.pathname !== href) setRegisterNotice('');
    if (window.location.pathname + window.location.search + window.location.hash !== href) window.history.pushState(null, '', href);
    setRoute(href.split(/[?#]/)[0] ?? href);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  const { openFindingSource, openPlannedMovement } = createFindingNavigation({
    setMode, setAnchor, setCustomStart, setCustomEnd, setAccountFilter, setCategoryFilter,
    setSearchText, setUncategorizedOnly, setPage, setFindingTransactionIds, navigateTo,
  });

  const { openAccountMovements, openLedger, quickRegister, clearFinding } = createDashboardNavigation({
    setAccountFilter, setCategoryFilter, setSearchText, setUncategorizedOnly,
    setPage, setManualQuickRequest, setFindingTransactionIds, navigateTo });
  function openStatementImport(event: MouseEvent<HTMLAnchorElement>): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setMode('month');
    setAnchor(currentDate());
    setManualQuickRequest(null);
    openLedger('all', statementImportHref);
  }
  const { title: headerTitle, subtitle: headerSubtitle, knownSection } = pageHeader(route);
  const period = useMemo(() => periodFor(mode, anchor, customStart, customEnd), [mode, anchor, customStart, customEnd]);
  const previous = useMemo(() => previousPeriod(mode, period), [mode, period]);
  const trendWindows = useMemo(() => monthlyTrendWindows(mode, period, anchor), [mode, period, anchor]);
  const invalidPeriod = period.startDate > period.endDate;
  const independentPeriodRoute = ['/planning', '/assistant'].includes(route);
  const summaryKey = [route, period.startDate, period.endDate, refreshKey].join(':');
  const showMovements = !invalidPeriod && route === '/movements';
  // Results must match the current controls even before the next request effect runs.
  const movementRequest = JSON.stringify([summaryKey, accountFilter, categoryFilter, findingTransactionIds, page, searchText, sortAscending, sortKey, uncategorizedOnly]);
  const movementsPending = dataLoading || settledMovementRequest !== movementRequest;

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await apiData<{ status: string }>('/ready', controller.signal);
        const [accountsResult, categoriesResult, currencyResult, accountScopeResult, appPreferencesResult] = await Promise.all([
          apiData<Account[]>('/api/v1/accounts', controller.signal),
          apiData<Category[]>('/api/v1/categories', controller.signal),
          apiData<CurrencyPreferences>('/api/v1/preferences/currency', controller.signal),
          apiData<AccountScopePreference>('/api/v1/preferences/accounts', controller.signal),
          apiData<AppPreferences>('/api/v1/preferences/app', controller.signal),
        ]);
        if (controller.signal.aborted) return;
        setAccounts(accountsResult);
        setAccountsCurrent(true);
        setCategories(categoriesResult);
        setCurrencyPreferences({
          displayCurrency: currencyResult.displayCurrency,
          accountCurrencyOverrides: currencyResult.accountCurrencyOverrides ?? {},
          exchangeRates: currencyResult.exchangeRates ?? [],
          budgetCurrency: currencyResult.budgetCurrency ?? 'EUR',
        });
        setAccountScope(accountScopeResult);
        setAccountScopeDraft({ mode: accountScopeResult.mode, accountIds: [...(accountScopeResult.accountIds ?? [])] });
        setAppPreferences(appPreferencesResult);
        setConnection('connected');
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && (error.code === 'NOT_CONFIGURED' || error.code === 'CLOSED')) {
          setConnection('unconfigured');
          setBootError('Comprueba que el servicio de presupuesto esté iniciado y selecciona un presupuesto local.');
        } else {
          setConnection('error');
          setBootError(error instanceof Error ? error.message : 'No se han podido cargar los datos locales.');
        }
      } finally {
        if (!controller.signal.aborted) setBootLoaded(true);
      }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!bootLoaded || connection !== 'connected') return;
    if (independentPeriodRoute) {
      setDataLoading(false);
      setDataError('');
      setSummary(null);
      setComparison(null);
      setSettledMovementRequest(null);
      return;
    }
    if (invalidPeriod) return;
    const controller = new AbortController();
    let active = true;
    setDataLoading(true);
    setDataError('');
    const transactionQuery = new URLSearchParams({
      startDate: period.startDate,
      endDate: period.endDate,
      limit: '20',
      offset: String((page - 1) * 20),
      sortBy: sortKey,
      order: sortAscending ? 'asc' : 'desc',
    });
    if (accountFilter !== 'all') transactionQuery.set('accountId', accountFilter);
    if (categoryFilter !== 'all') transactionQuery.set('categoryId', categoryFilter);
    if (uncategorizedOnly) transactionQuery.set('uncategorized', 'true');
    if (searchText.trim()) transactionQuery.set('search', searchText.trim());
    findingTransactionIds.forEach((transactionId) => transactionQuery.append('transactionId', transactionId));
    const transactionRequest = route === '/movements'
      ? apiResponse<Transaction[]>('/api/v1/transactions?' + transactionQuery.toString(), controller.signal)
      : Promise.resolve({ data: [] as Transaction[], pagination: { total: 0, limit: 20, offset: 0 } });
    Promise.all([
      apiData<Summary>('/api/v1/reports/summary' + queryFor(period), controller.signal),
      transactionRequest,
      route === '/' || route === '/reports'
        ? apiData<Summary>('/api/v1/reports/summary' + queryFor(previous), controller.signal)
        : Promise.resolve(null),
    ])
      .then(([summaryResult, transactionResult, previousResult]) => {
        if (!active) return;
        setSummary({ value: summaryResult, requestKey: summaryKey });
        setTransactions(transactionResult.data ?? []);
        setTransactionTotal(transactionResult.pagination?.total ?? transactionResult.data?.length ?? 0);
        setComparison(previousResult);
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setDataError(error instanceof Error ? error.message : 'No se han podido cargar los datos del periodo.');
      })
      .finally(() => {
        if (!active) return;
        setSettledMovementRequest(route === '/movements' ? movementRequest : null);
        setDataLoading(false);
      });
    return () => { active = false; controller.abort(); };
  }, [accountFilter, accounts, bootLoaded, categoryFilter, connection, findingTransactionIds, independentPeriodRoute, invalidPeriod, movementRequest, page, period, previous, refreshKey, route, searchText, sortAscending, sortKey, summaryKey, uncategorizedOnly]);


  const { trendPoints, trendLoading, trendError } = useMonthlyTrend(bootLoaded && connection === 'connected' && route === '/', refreshKey, trendWindows);
  const movementAccounts = useMemo(() => accounts.filter((account) => !account.closed &&
    (accountScope?.mode !== 'selected' || accountScope.accountIds.includes(account.id))), [accounts, accountScope]);
  const hasOpenAccounts = accounts.some((account) => !account.closed);

  async function saveAccountScope(): Promise<void> {
    if (scopeSaving) return;
    setAccountScopeSaving(true);
    setAccountScopeSaveError('');
    setAccountScopeSaveNotice('');
    try {
      const payload: AccountScopeDraft = accountScopeDraft.mode === 'all'
        ? { mode: 'all', accountIds: [] }
        : { mode: 'selected', accountIds: [...new Set(accountScopeDraft.accountIds)] };
      const response = await fetch('/api/v1/preferences/accounts', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json() as ApiPayload<AccountScopePreference>;
      if (!response.ok || !result.data) {
        throw new Error(result.error?.message ?? 'No se pudo guardar el ámbito de cuentas.');
      }
      setAccountScope(result.data);
      setAccountScopeDraft({ mode: result.data.mode, accountIds: [...result.data.accountIds] });
      setAccountFilter('all');
      setPage(1);
      setRefreshKey((value) => value + 1);
      setAccountScopeSaveNotice('Ámbito de análisis guardado localmente.');
    } catch (error) {
      setAccountScopeSaveError(error instanceof Error ? error.message : 'No se pudo guardar el ámbito de cuentas.');
    } finally {
      setAccountScopeSaving(false);
    }
  }

  async function saveAppPreferences(preferences: AppPreferences): Promise<void> {
    if (appPreferencesSaving || preferencesResetting) return;
    setAppPreferencesSaving(true); setAppPreferencesError(''); setAppPreferencesNotice('');
    try {
      const response = await fetch('/api/v1/preferences/app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(preferences),
      });
      const result = await response.json() as ApiPayload<AppPreferences>;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudieron guardar las preferencias de interfaz.');
      setAppPreferences(result.data);
      setAppPreferencesNotice('Preferencias de interfaz guardadas localmente.');
    } catch (error) {
      setAppPreferencesError(error instanceof Error ? error.message : 'No se pudieron guardar las preferencias de interfaz.');
    } finally { setAppPreferencesSaving(false); }
  }

  async function resetApplicationPreferences(): Promise<void> {
    if (scopeSaving || appPreferencesSaving || currencySaving) return;
    const confirmed = await confirmPreferencesReset(confirm);
    if (!confirmed) return;
    setPreferencesResetting(true); setPreferencesResetError(''); setPreferencesResetNotice(''); setAppPreferencesError(''); setAppPreferencesNotice('');
    try {
      const response = await fetch('/api/v1/preferences/reset', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ confirmation: 'RESET_APP_PREFERENCES' }),
      });
      const result = await response.json() as ApiPayload<{
        reset: boolean; app: AppPreferences; currency: CurrencyPreferences;
        accountScope: AccountScopePreference;
      }>;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudieron restablecer las preferencias locales.');
      setAppPreferences(result.data.app);
      setCurrencyPreferences({
        displayCurrency: result.data.currency.displayCurrency,
        accountCurrencyOverrides: result.data.currency.accountCurrencyOverrides ?? {},
        exchangeRates: result.data.currency.exchangeRates ?? [],
        budgetCurrency: result.data.currency.budgetCurrency ?? 'EUR',
      });
      const openAccounts = accounts.filter((account) => !account.closed);
      setAccountScope({
        ...result.data.accountScope,
        label: 'Todas las cuentas abiertas',
        activeAccountIds: openAccounts.map((account) => account.id),
        accountNames: openAccounts.map((account) => account.name),
      });
      setAccountScopeDraft({ mode: 'all', accountIds: [] });
      setAccountFilter('all'); setCategoryFilter('all'); setUncategorizedOnly(false); setSearchText(''); setPage(1);
      setRefreshKey((value) => value + 1);
      const notice = 'Preferencias locales restablecidas. El presupuesto y sus movimientos no se han modificado.';
      setPreferencesResetNotice(notice);
      setAccountsCurrent(false);
      await apiData<Account[]>('/api/v1/accounts').then((current) => {
        setAccounts(current);
        setAccountsCurrent(true);
      }).catch(() => {
        setPreferencesResetNotice(notice + ' Los saldos no se han actualizado; vuelve a cargar la página.');
      });
    } catch (error) {
      setPreferencesResetError(error instanceof Error ? error.message : 'No se pudieron restablecer las preferencias locales.');
    } finally { setPreferencesResetting(false); }
  }

  function retryBoot() {
    window.location.reload();
  }
  function changeSort(key: SortKey) {
    if (key === sortKey) setSortAscending((ascending) => !ascending);
    else {
      setSortKey(key);
      setSortAscending(key !== 'date');
    }
    setPage(1);
  }
  function updateMode(nextMode: PeriodMode) {
    setMode(nextMode);
    setPage(1);
  }
  const currency = displayCurrencyForRoute(independentPeriodRoute, summary?.currency, currencyPreferences.displayCurrency);
  const movementToolsContext = JSON.stringify([summaryKey, accountFilter, categoryFilter, findingTransactionIds,
    sortAscending, sortKey, uncategorizedOnly, accountScope, currencyPreferences.displayCurrency,
    currencyPreferences.budgetCurrency, currency, currencyPreferences.accountCurrencyOverrides, movementAccounts.map(({ id, closed, offBudget, currencyCode, nativeCurrencyCode }) =>
      [id, closed, offBudget, currencyCode, nativeCurrencyCode]), categories.map(({ id, name, groupId, isIncome }) => [id, name, groupId, isIncome])]);
  async function applyCurrencySettings(saved: CurrencyPreferences): Promise<void> {
    setAccountsCurrent(false);
    setCurrencyPreferences(saved);
    setRefreshKey((previous) => previous + 1);
    setAccounts(await apiData<Account[]>('/api/v1/accounts'));
    setAccountsCurrent(true);
  }

  const lead = /^\/(?:movements|planning|accounts|reports|patrimony|intelligence|review|goals|assistant)?$/.test(route);
  const accountsScreen = accountsScreenState(route, accountsCurrent, currencySaving || preferencesResetting);
  const accountScopeControl = accountsScreen.hideScope ? null : <AccountScopePanel accounts={accounts} accountScope={accountScope}
    accountScopeDraft={accountScopeDraft} setAccountScopeDraft={setAccountScopeDraft} accountScopeSaving={scopeSaving}
    accountScopeSaveError={accountScopeSaveError} accountScopeSaveNotice={accountScopeSaveNotice} saveAccountScope={saveAccountScope} />;

  return (
    <div className={APP_SHELL_CLASSES.get(route) ?? 'app-shell'}>
      <a className="skip-link" href="#main-content">Saltar al contenido principal</a>
      <aside className="sidebar" aria-label="Navegación principal">
        <SummaryNavigation key={route} route={route} navigate={navigate} />
      </aside>

      <main id="main-content" className="main-content" tabIndex={-1}>
        <header className="page-header">
          <div>
            <h1 ref={titleRef} tabIndex={-1}>{headerTitle}</h1>
            <p className="page-subtitle">{headerSubtitle}</p>
          </div>
          <div className="header-status" role="status"><span className={'status-dot ' + connection} />
            {connectionLabels[connection]}
          </div>
        </header>

        {route === '/movements' && movementNotice ? <p className="form-alert success movement-operation-notice" role="status">{movementNotice}</p> : null}
        {connection === 'checking' ? <LoadingState /> : null}
        {connection === 'unconfigured' ? <ErrorNotice title="No hay un presupuesto conectado" message={bootError || 'Activa un presupuesto local para consultar tus datos.'} /> : null}
        {connection === 'error' ? <ErrorNotice title="No se puede cargar la aplicación" message={bootError || 'Comprueba que el servicio local está en marcha y vuelve a intentarlo.'} onRetry={retryBoot} /> : null}

        {connection === 'connected' && bootLoaded ? (
          <>
            {showEarlyScope(route, lead, !!accountScope?.warning) ? accountScopeControl : null}
            {route === '/movements' && registerNotice ? <p className="form-alert success" role="status">{registerNotice}</p> : null}
            {(route === '/' || route === '/reports' || route === '/movements') && (
              <PeriodPanel compact={lead} locale={appPreferences.locale} mode={mode} anchor={anchor} customStart={customStart} customEnd={customEnd} period={period}
                updateMode={updateMode} setAnchor={setAnchor} setCustomStart={setCustomStart} setCustomEnd={setCustomEnd} setPage={setPage} />
            )}

            <PeriodReadState accounts={accountsScreen.active} independent={independentPeriodRoute} invalidPeriod={invalidPeriod} showMovements={showMovements} dataError={dataError} dataLoading={dataLoading} />

            {!dataLoading && !dataError && !invalidPeriod && route === '/' && (
              <section className="content-section summary-overview" aria-labelledby="overview-heading">
                {summary ? (
                  <>
                    <SummaryLead summary={summary} currency={currency} locale={appPreferences.locale} mode={mode}
                      scopeLabel={accountScope?.label ?? 'Ámbito pendiente'}
                      emptyScope={summaryEmptyScope(summaryRun, summaryKey, period, accountScope, movementAccounts)}
                      firstSummaryScope={firstSummaryScope} onDismissWelcome={() => setFirstSummaryScope(null)}
                      onNavigate={navigate} />
                    <FinancialDecisionCenter key={[summary.startDate, summary.endDate, refreshKey].join(':')}
                      startDate={summary.startDate}
                      endDate={summary.endDate}
                      currency={currency}
                      onOpenFinding={openFindingSource}
                      onOpenMovement={openPlannedMovement}
                      onNavigate={navigateTo}
                    />
                    <div className="two-column summary-breakdown">
                      <article className="panel"><div className="panel-heading"><div><h3>Gastos por categoría</h3></div><span className="muted-label">Categorías: {summary.expensesByCategory.length}</span></div>
                        <CategoryBars totals={summary.expensesByCategory.slice(0, 6)} currency={currency} periodLabel={summary.startDate + ' — ' + summary.endDate} />
                      </article>
                      <article className="panel"><div className="panel-heading"><div><h3 id="summary-coverage-heading" tabIndex={-1}>Cobertura de los importes</h3></div></div>
                        {summary.warnings.length ? <ul className="warning-list">{summary.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : <EmptyState title="Sin alertas de clasificación" body="No hay avisos que requieran revisión en este periodo." />}
                        <div className="detail-line"><span>Movimientos consolidados</span><strong>{summary.transactionCount - summary.unconvertedTransactionCount}</strong></div>
                        {summary.unconvertedTransactionCount > 0 ? <div className="detail-line"><span>Movimientos sin conversión</span><strong>{summary.unconvertedTransactionCount}</strong></div> : null}
                        <div className="detail-line"><span>Traspasos excluidos del consolidado</span><strong>{summary.excludedTransferCount}</strong></div>
                      </article>
                    </div>
                    <DashboardSignals
                      accounts={accounts}
                      activeAccountIds={accountScope?.activeAccountIds ?? accounts.filter((account) => !account.closed).map((account) => account.id)}
                      accountScopeLabel={accountScope?.label ?? 'Ámbito pendiente'}
                      currency={currency}
                      summary={summary}
                      comparison={comparison}
                      reloadKey={refreshKey}
                      onNavigate={openAccountMovements}
                      onQuickRegister={quickRegister}
                    />
                    {summary.exchangeRatesUsed.length > 0 ? <details className="panel exchange-rate-details">
                      <summary>Tipos de cambio utilizados ({summary.exchangeRatesUsed.length})</summary>
                      <div className="comparison-rows">{summary.exchangeRatesUsed.map((rate) => (
                        <div className="comparison-row" key={[rate.fromCurrency, rate.toCurrency, rate.rate, rate.effectiveDate, rate.source, rate.inverseRate].join('|')}>
                          <div><span>{rate.fromCurrency} → {rate.toCurrency}</span><strong>{rate.rate}{rate.inverseRate ? ' (tasa inversa)' : ''}</strong></div>
                          <div className="comparison-meta"><span>Aplicable desde {rate.effectiveDate} · fuente: {rate.source}</span><span>{rate.transactionCount} movimientos</span></div>
                        </div>
                      ))}</div>
                    </details> : null}
                    <MonthlyTrendPanel points={trendPoints} currency={currency} loading={trendLoading} error={trendError} />
                    <div className="section-footnote">Importes calculados con reglas deterministas en el backend. Los movimientos divididos se normalizan antes de agregarse; no se suman divisas distintas.</div>
                  </>
                ) : <><h2 id="overview-heading">Balance del periodo</h2><EmptyState title="No hay resumen disponible" body="Revisa las fechas del periodo y la conexión local." /></>}
              </section>
            )}

            {accountsScreen.failed ? (
              <ErrorNotice title="No se han podido actualizar las cuentas" message="Vuelve a cargar para consultar los saldos actuales." onRetry={retryBoot} />
            ) : null}
            {accountsScreen.pending ? <LoadingState /> : null}
            {accountsScreen.available && (
              <Suspense fallback={<LoadingState />}>
                <AccountsPanel
                  accounts={accounts}
                  currency={currencyPreferences.displayCurrency}
                  activeAccountIds={accountScope?.activeAccountIds ?? accounts.filter((account) => !account.closed).map((account) => account.id)}
                  onOpenMovements={openLedger} onOpenImport={openStatementImport} movementBudget={movementBudget}
                  onAccountsRefresh={({ accounts: current, scope }) => { setAccounts(current); setAccountScope(scope); setRefreshKey(value => value + 1); }}
                />
              </Suspense>
            )}

            {showMovements && <MovementsView page={page} setPage={setPage} hasOpenAccounts={hasOpenAccounts}
              pending={movementsPending} error={dataError} hasFindingSelection={findingTransactionIds.length > 0}
              toolsContext={movementToolsContext} searchRevision={searchRevision}
              onClearFinding={clearFinding}
              filters={{
                accounts: movementAccounts, categories, searchText, accountFilter, categoryFilter, uncategorizedOnly,
                setSearchText: (value) => { setSearchText(value); setSearchRevision((revision) => revision + 1); },
                setAccountFilter, setCategoryFilter, setUncategorizedOnly, setPage,
              }}
              tools={{
                accounts: movementAccounts, categories, currency, quickRequest: manualQuickRequest, manualDraft, movementBudget,
                onImported: (notice) => {
                  if (notice) { setRegisterNotice(notice); setMovementNotice(notice); }
                  setPage(1);
                  setRefreshKey((value) => value + 1);
                },
              }}
              manager={{
                movementBudget,
                transactions, total: transactionTotal, accounts, categories, currency, locale: appPreferences.locale,
                startDate: period.startDate, endDate: period.endDate, accountFilter, categoryFilter, searchText,
                uncategorizedOnly, sortKey, sortAscending,
                filterKey: [period.startDate, period.endDate, accountFilter, categoryFilter, searchText, uncategorizedOnly, page, sortKey, sortAscending].join('|'),
                accountScopeLabel: accountScope?.label ?? (accountScope?.mode === 'selected' ? 'Cuentas seleccionadas' : 'Todas las cuentas abiertas'),
                onSort: changeSort, confirm,
                onUpdated: (notice, refresh = true) => { setMovementNotice(notice); if (refresh) setRefreshKey((value) => value + 1); },
              }} />}

            {!dataLoading && !dataError && !invalidPeriod && route === '/reports' && (
              <Suspense fallback={<LoadingState />}>
                <ReportsPanel current={summary} previous={comparison} period={period} comparisonPeriod={previous} scopeLabel={accountScope?.label} />
              </Suspense>
            )}

            {route === '/budgets' && (
              <Suspense fallback={<LoadingState />}>
                <BudgetPanel currency={currencyPreferences.budgetCurrency ?? 'EUR'} movementBudget={movementBudget} onCatalogRefresh={current => { setCategories(current); setRefreshKey(value => value + 1); }} onBudgetUpdated={() => { setRefreshKey((value) => value + 1); }} />
              </Suspense>
            )}

            {route === '/assistant' && <AssistantRoute accounts={movementAccounts} currency={currency} revision={refreshKey} scope={accountScope} />}
            {route === '/planning' && <PlanningRoute currency={currency} accountContext={{
              scope: accountScope, revision: refreshKey, saving: accountScopeSaving, resetting: preferencesResetting,
            }} />}
            {route === '/intelligence' && <Suspense fallback={<LoadingState />}><FinancialIntelligencePanel key={period.startDate + ':' + period.endDate} startDate={period.startDate} endDate={period.endDate} refreshKey={refreshKey} onNavigate={openFindingSource} /></Suspense>}
            {route === '/review' && <Suspense fallback={<LoadingState />}><PeriodicReviewPanel key={refreshKey} onNavigate={openFindingSource} /></Suspense>}
            {route === '/goals' && <Suspense fallback={<LoadingState />}><GoalsPanel scopeRevision={refreshKey} scopeUpdating={scopeSaving} currencyUpdating={currencySaving} confirm={confirm} /></Suspense>}
            {route === '/patrimony' && <Suspense fallback={<LoadingState />}><WealthDocumentsPanel accounts={accounts} currency={currency} scopeRevision={refreshKey}
              searchAccounts={movementAccounts} {...wealthSearchContext(accountScope, scopeSaving, currencySaving)} /></Suspense>}

            {lead && !accountScope?.warning ? accountScopeControl : null}

            {route === '/settings' && (
              <Suspense fallback={<LoadingState />}>
                <SettingsCenter
                  movementBudget={movementBudget} preferences={appPreferences} onSave={(value) => { void saveAppPreferences(value); }}
                  onReset={() => { void resetApplicationPreferences(); }} saving={appPreferencesSaving}
                  saveError={appPreferencesError} saveNotice={appPreferencesNotice} resetting={preferencesResetting}
                  resetError={preferencesResetError} resetNotice={preferencesResetNotice}
                  currency={currencyPreferences.displayCurrency} budgetCurrency={currencyPreferences.budgetCurrency ?? 'EUR'}
                  accountCount={accounts.length} categoryCount={categories.length}
                  currencySaving={currencySaving} scopeSaving={accountScopeSaving} scopePanel={accountScopeControl}
                  currencyPanel={<CurrencySettings preferences={currencyPreferences} accounts={accounts} saving={currencySaving}
                    blocked={preferencesResetting} onSaving={setCurrencySaving} onSaved={applyCurrencySettings} />}
                />
              </Suspense>
            )}

            {!knownSection && (
              <section className="content-section"><EmptyState title="Sección no encontrada" body="Utiliza la navegación principal para abrir una sección disponible." /><a className="button primary" href="/">Volver al resumen</a></section>
            )}
          </>
        ) : null}
        <footer className="app-footer"><span>personal-budget</span><span>Local-first · Sin analítica de terceros</span></footer>
      </main>
      <MobileDock route={route} navigate={navigate} />
    </div>
  );
}
