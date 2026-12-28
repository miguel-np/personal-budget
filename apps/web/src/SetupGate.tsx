import { useEffect, useRef, useState } from 'react';
import { documentTitle } from './app-navigation.js';
import { App } from './App.js';
import { LoadingState } from './AsyncStates.js';
import { BrandMark } from './BrandMark.js';
import type { ConfirmFunction } from './settings-confirmations.js';
import './setup.css';
import { useRootTheme } from './use-root-theme.js';
import { trackReviewFocus, type ReviewFocus } from './review-focus.js';
import { FirstBudgetCreation, PendingFirstBudget } from './FirstBudgetCreation.js';
import { ExistingBudgetConnection, parseExistingBudgetOptions, type ExistingBudgetOption } from './ExistingBudgetConnection.js';
import { SetupWizard } from './SetupWizard.js';
import type {
  HistoryMonths, SetupAccount, SetupAppPreferences, SetupCurrencyPreferences,
  SetupMetadata, SetupScope,
} from './setup-contracts.js';
import type { SetupPeriod } from './setup-contracts.js';
import type { SummaryEmptyScope } from './summary-response.js';
import { isMaintenancePending, readBackupStatus, type BackupStatus } from './backup-creation.js';
import { parseMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

function RecoveryHelp() {
  return (
    <details className="setup-details">
      <summary>Cómo recuperar una copia si no puedo abrir mi presupuesto</summary>
      <p className="setting-hint">Prueba primero el diagnóstico de Personal Budget. Si necesitas restaurar, conserva la clave original y una copia verificada de los datos actuales. Cierra la aplicación y elige «Restaurar copia completa» en Personal-Budget.cmd. En Linux usa <code>bash scripts/personal-budget.sh restaurar</code>.</p>
      <p className="setting-hint">Comprueba la fecha antes de confirmar. Se reemplazarán todos los presupuestos y el estado local. Si la recuperación se bloquea, conserva la caché y los archivos originales.</p>
    </details>
  );
}

interface LocalBudgetOption {
  readonly key: string;
  readonly name: string;
  readonly active: boolean;
}

interface BootData {
  readonly accounts: readonly SetupAccount[];
  readonly accountScope: SetupScope;
  readonly currencyPreferences: SetupCurrencyPreferences;
  readonly appPreferences: SetupAppPreferences;
  readonly metadata: SetupMetadata;
  readonly movementBudget: MovementBudgetSnapshot | null;
}

interface ApiEnvelope<T> {
  readonly data?: T;
  readonly movementContext?: unknown;
  readonly creationPending?: unknown;
  readonly error?: { readonly message?: string };
}

async function readApiEnvelope<T>(url: string, signal?: AbortSignal, cache: RequestCache = 'default'): Promise<ApiEnvelope<T> & { data: T }> {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, cache, ...(signal ? { signal } : {}) });
  const result = await response.json() as ApiEnvelope<T>;
  if (!response.ok || result.data === undefined) {
    throw new Error(result.error?.message ?? 'No se pudo consultar la configuración local.');
  }
  return { ...result, data: result.data };
}

async function readApi<T>(url: string, signal?: AbortSignal): Promise<T> {
  return (await readApiEnvelope<T>(url, signal)).data;
}

async function writeApi<T>(url: string, payload: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await response.json() as ApiEnvelope<T>;
  if (!response.ok || result.data === undefined) {
    throw new Error(result.error?.message ?? 'No se pudo guardar la configuración local.');
  }
  return result.data;
}

async function reportsUnconfigured(response: Response): Promise<boolean> {
  if (response.status !== 503) return false;
  const result = await response.json().catch(() => null) as { status?: string } | null;
  return result?.status === 'not_configured';
}

async function mustRecoverSetup(response: Response, path: string, blocked: boolean, created: MovementBudgetSnapshot | null): Promise<boolean> {
  return blocked || created !== null || path === '/setup' || (path === '/' && !await reportsUnconfigured(response));
}

function mustBlockCreation(marker: unknown, blocked: boolean, expected: MovementBudgetSnapshot | null, snapshot: MovementBudgetSnapshot | null): boolean {
  return (marker !== undefined && marker !== false) || blocked ||
    (expected !== null && (snapshot?.key !== expected.key || snapshot.movementContext !== expected.movementContext));
}

export function SetupGate({ confirm, onMaintenance }: { readonly confirm: ConfirmFunction; readonly onMaintenance: (status: BackupStatus | null | undefined) => void }) {
  const [boot, setBoot] = useState<BootData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [budgets, setBudgets] = useState<LocalBudgetOption[]>([]);
  const [existingBudgets, setExistingBudgets] = useState<readonly ExistingBudgetOption[]>([]);
  const [selectedBudgetKey, setSelectedBudgetKey] = useState('');
  const [budgetSelectionRequired, setBudgetSelectionRequired] = useState(false);
  const [budgetSelectionBusy, setBudgetSelectionBusy] = useState(false);
  const [budgetSelectionError, setBudgetSelectionError] = useState('');
  const [creationBlocked, setCreationBlocked] = useState(false);
  const blockedCreation = useRef(false);
  const createdBudget = useRef<MovementBudgetSnapshot | null>(null);
  const [firstSummary, setFirstSummary] = useState<SummaryEmptyScope | null>(null);

  const reviewMode = window.location.pathname.replace(/\/+$/, '') === '/setup';
  const gateHeading = useRef<HTMLHeadingElement>(null);
  const recoveryFocus = useRef<ReviewFocus | null>(null);
  const showWizard = boot !== null && (boot.appPreferences.setupCompleted === false || reviewMode);
  const showingGate = loading || budgetSelectionRequired || Boolean(error);
  useRootTheme(showingGate ? 'system' : showWizard ? boot?.appPreferences.theme : undefined);

  useEffect(() => {
    if (budgetSelectionRequired) document.title = documentTitle('Elegir presupuesto');
    else if (error || showWizard || (loading && reviewMode)) document.title = documentTitle('Configuración inicial');
    else if (loading) document.title = documentTitle();
  }, [budgetSelectionRequired, error, loading, reviewMode, showWizard]);

  useEffect(() => {
    const requestedPath = window.location.pathname.replace(/\/+$/, '') || '/';
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setBudgetSelectionRequired(false);
    setBudgetSelectionBusy(false);
    setBudgetSelectionError('');
    void (async () => {
      try {
        // Avoid starting a request if the initial effect is immediately cleaned up.
        await Promise.resolve();
        if (controller.signal.aborted) return;
        const ready = await fetch('/ready', { headers: { Accept: 'application/json' }, signal: controller.signal });
        if (!ready.ok) {
          if (await isMaintenancePending(ready)) {
            const status=await readBackupStatus(AbortSignal.any([controller.signal,AbortSignal.timeout(8_000)])).catch(()=>undefined);
            if (!controller.signal.aborted) onMaintenance(status);
            return;
          }
          if (await mustRecoverSetup(ready, requestedPath, blockedCreation.current, createdBudget.current)) {
            throw new Error('No se pudo comprobar la conexión local para abrir la configuración.');
          }
          if (!controller.signal.aborted) setLoading(false);
          return;
        }
        const inventory = await readApiEnvelope<LocalBudgetOption[]>('/api/v1/budgets', controller.signal, 'no-store');
        const availableBudgets = inventory.data;
        if (controller.signal.aborted) return;
        const expected = createdBudget.current;
        const snapshot = parseMovementBudgetSnapshot(inventory);
        if (mustBlockCreation(inventory.creationPending, blockedCreation.current, expected, snapshot)) {
          blockedCreation.current = true;
          setCreationBlocked(true);
          setBudgetSelectionRequired(true);
          setLoading(false);
          return;
        }
        const activeBudget = availableBudgets.find((budget) => budget.active);
        if (!activeBudget) {
          const existing = availableBudgets.length === 0
            ? parseExistingBudgetOptions(await readApi<unknown>('/api/v1/budgets/existing', controller.signal)) : [];
          if (!controller.signal.aborted) {
            setExistingBudgets(existing);
            setBudgets(availableBudgets);
            setSelectedBudgetKey((current) => availableBudgets.some((budget) => budget.key === current)
              ? current : availableBudgets.length === 1 ? availableBudgets[0]?.key ?? '' : '');
            setBudgetSelectionRequired(true);
            setLoading(false);
          }
          return;
        }
        const [accounts, accountScope, currencyPreferences, appPreferences, metadata] = await Promise.all([
          readApi<SetupAccount[]>('/api/v1/accounts', controller.signal),
          readApi<SetupScope>('/api/v1/preferences/accounts', controller.signal),
          readApi<SetupCurrencyPreferences>('/api/v1/preferences/currency', controller.signal),
          readApi<SetupAppPreferences>('/api/v1/preferences/app', controller.signal),
          readApi<SetupMetadata>('/api/v1/setup', controller.signal),
        ]);
        if (!controller.signal.aborted) {
          setBoot({ accounts, accountScope, currencyPreferences, appPreferences, movementBudget: parseMovementBudgetSnapshot(inventory),
            metadata: { ...metadata, activeBudgetName: metadata.activeBudgetName ?? activeBudget.name } });
          setLoading(false);
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'No se pudo leer la configuración local.');
          setLoading(false);
        }
      }
    })();
    return () => controller.abort();
  }, [retry]);

  useEffect(() => () => recoveryFocus.current?.dispose(), []);

  function finishRecoveryFocus(): boolean {
    const tracking = recoveryFocus.current;
    recoveryFocus.current = null;
    return tracking ? tracking.finish() : true;
  }

  useEffect(() => {
    if (loading || (!error && showWizard && !budgetSelectionRequired)) return;
    if (!recoveryFocus.current) {
      if (error && document.activeElement === document.body) gateHeading.current?.focus();
      return;
    }
    if (!finishRecoveryFocus()) return;
    if (error || budgetSelectionRequired) gateHeading.current?.focus();
    else document.getElementById('main-content')?.focus();
  }, [budgetSelectionRequired, error, loading, showWizard]);

  async function activateBudget(): Promise<void> {
    if (!selectedBudgetKey || budgetSelectionBusy) return;
    setBudgetSelectionBusy(true);
    setBudgetSelectionError('');
    try {
      const response = await fetch('/api/v1/budgets/active', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ key: selectedBudgetKey }),
      });
      const result = await response.json() as ApiEnvelope<LocalBudgetOption>;
      if (!response.ok || !result.data) {
        throw new Error(result.error?.message ?? 'No se pudo activar el presupuesto local.');
      }
      setBudgetSelectionRequired(false);
      setLoading(true);
      setRetry((value) => value + 1);
    } catch (reason) {
      setBudgetSelectionError(reason instanceof Error ? reason.message : 'No se pudo activar el presupuesto local.');
      setBudgetSelectionBusy(false);
    }
  }

  async function saveScope(scope: SetupScope): Promise<void> {
    const accountScope = await writeApi<SetupScope>('/api/v1/preferences/accounts', scope);
    setBoot((current) => current ? { ...current, accountScope } : current);
  }

  async function saveCurrency(currencyPreferences: SetupCurrencyPreferences): Promise<void> {
    const saved = await writeApi<SetupCurrencyPreferences>('/api/v1/preferences/currency', currencyPreferences);
    setBoot((current) => current ? { ...current, currencyPreferences: saved } : current);
  }

  async function completeSetup(historyMonths: HistoryMonths, period: SetupPeriod): Promise<void> {
    if (!boot) throw new Error('La configuración local todavía no está disponible.');
    const firstCompletion = !boot.appPreferences.setupCompleted;
    const appPreferences = await writeApi<SetupAppPreferences>('/api/v1/preferences/app', {
      ...boot.appPreferences,
      setupCompleted: true,
      analysisHistoryMonths: historyMonths,
    });
    const query = new URLSearchParams({ ...period });
    setBoot((current) => current ? { ...current, appPreferences } : current);
    const summaryUrl = '/?' + query.toString();
    if (firstCompletion && appPreferences.setupCompleted) {
      // Mount Resumen with the configured dates, without persisting the welcome or marking its URL.
      window.history.replaceState(null, '', summaryUrl);
      window.scrollTo({ top: 0, behavior: 'instant' });
      setFirstSummary({
        mode: boot.accountScope.mode,
        accounts: boot.accounts.filter((account) => !account.closed &&
          (boot.accountScope.mode === 'all' || boot.accountScope.accountIds.includes(account.id))).map(({ id }) => ({ id })),
      });
    } else {
      window.location.assign(summaryUrl);
    }
  }

  if (loading) return <LoadingState />;
  if (budgetSelectionRequired) {
    return (
      <main className="app-shell setup-shell" id="main-content">
        <section className="content-section setup-wizard" aria-labelledby="budget-selection-heading">
          <BrandMark />
          <h1 id="budget-selection-heading" ref={gateHeading} tabIndex={-1}>Bienvenido a Personal Budget</h1>
          <h2>Elige tu presupuesto</h2>
          {creationBlocked ? <PendingFirstBudget onRefresh={() => setRetry(value => value + 1)} /> : budgets.length > 0 ? (
            <>
              <label className="field-label" htmlFor="initial-budget-selection">Presupuesto local</label>
              <select id="initial-budget-selection" value={selectedBudgetKey} disabled={budgetSelectionBusy}
                onChange={(event) => setSelectedBudgetKey(event.currentTarget.value)}>
                {!selectedBudgetKey && <option value="" disabled>Elige un presupuesto</option>}
                {budgets.map((budget) => <option key={budget.key} value={budget.key}>{budget.name}</option>)}
              </select>
              <div className="button-row">
                <button className="button primary" type="button" disabled={budgetSelectionBusy || !selectedBudgetKey}
                  onClick={() => { void activateBudget(); }}>
                  {budgetSelectionBusy ? 'Activando presupuesto…' : 'Activar presupuesto'}
                </button>
                <button className="button secondary" type="button" disabled={budgetSelectionBusy}
                  onClick={() => setRetry((value) => value + 1)}>Actualizar lista</button>
              </div>
            </>
          ) : existingBudgets.length ? (
            <ExistingBudgetConnection budgets={existingBudgets}
              onConnected={snapshot => {
                createdBudget.current = snapshot;
                setRetry(value => value + 1);
              }}
              onUncertain={() => { blockedCreation.current = true; setCreationBlocked(true); }}
              onRefresh={() => setRetry(value => value + 1)}
            />
          ) : (
            <FirstBudgetCreation
              onCreated={snapshot => {
                createdBudget.current = snapshot;
                setRetry(value => value + 1);
              }}
              onUncertain={() => { blockedCreation.current = true; setCreationBlocked(true); }}
              onRefresh={() => setRetry(value => value + 1)}
            />
          )}
          {budgetSelectionError ? <p className="form-alert error" role="alert">{budgetSelectionError}</p> : null}
          <details className="setup-details">
            <summary>Qué presupuestos aparecen y qué pasa con los datos anteriores</summary>
            <p className="setting-hint">La lista distingue los presupuestos disponibles en este equipo y los que puedes abrir por primera vez desde el servicio local. Al activar un presupuesto que ya está en este equipo, los datos globales de una versión anterior se asignan al primero y no se copian a los demás. La conexión inicial de un presupuesto existente requiere que no haya datos anteriores.</p>
          </details>
          <RecoveryHelp />
        </section>
      </main>
    );
  }
  if (error) {
    return (
      <main className="app-shell setup-shell" id="main-content">
        <section className="content-section setup-wizard" aria-labelledby="setup-recovery-heading">
          <BrandMark />
          <h1 id="setup-recovery-heading" ref={gateHeading} tabIndex={-1}>Configuración inicial</h1>
          <p className="form-alert error" role="alert">{error}</p>
          <p className="setting-hint">Comprueba que el servicio de presupuesto esté iniciado y que tu presupuesto esté disponible en este equipo.</p>
          <button className="button primary" type="button" onClick={(event) => {
            recoveryFocus.current?.dispose();
            event.currentTarget.focus();
            recoveryFocus.current = trackReviewFocus(event.currentTarget);
            setRetry((value) => value + 1);
          }}>Reintentar</button>
          <RecoveryHelp />
        </section>
      </main>
    );
  }
  if (!boot) return <App confirm={confirm} firstSummary={null} movementBudget={null} />;

  return showWizard ? (
    <main className="app-shell setup-shell" id="main-content">
      <SetupWizard
        metadata={boot.metadata}
        accounts={boot.accounts}
        accountScope={boot.accountScope}
        currencyPreferences={boot.currencyPreferences}
        appPreferences={boot.appPreferences}
        onSaveScope={saveScope}
        onSaveCurrency={saveCurrency}
        onComplete={completeSetup}
        focusInitialStep={finishRecoveryFocus}
        onClose={() => window.location.assign('/settings')}
      />
    </main>
  ) : <App confirm={confirm} firstSummary={firstSummary} movementBudget={boot.movementBudget} />;
}
