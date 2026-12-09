import { useEffect, useState } from 'react';
import { App } from './App.js';
import { LoadingState } from './AsyncStates.js';
import type { ConfirmFunction } from './settings-confirmations.js';
import { SetupWizard } from './SetupWizard.js';
import type {
  HistoryMonths, SetupAccount, SetupAppPreferences, SetupCurrencyPreferences,
  SetupMetadata, SetupScope,
} from './setup-contracts.js';
import { historyPeriod } from './setup-contracts.js';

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
}

interface ApiEnvelope<T> {
  readonly data?: T;
  readonly error?: { readonly message?: string };
}

async function readApi<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
  const result = await response.json() as ApiEnvelope<T>;
  if (!response.ok || result.data === undefined) {
    throw new Error(result.error?.message ?? 'No se pudo consultar la configuración local.');
  }
  return result.data;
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

export function SetupGate({ confirm }: { readonly confirm: ConfirmFunction }) {
  const [boot, setBoot] = useState<BootData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [budgets, setBudgets] = useState<LocalBudgetOption[]>([]);
  const [selectedBudgetKey, setSelectedBudgetKey] = useState('');
  const [budgetSelectionRequired, setBudgetSelectionRequired] = useState(false);
  const [budgetSelectionBusy, setBudgetSelectionBusy] = useState(false);
  const [budgetSelectionError, setBudgetSelectionError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void (async () => {
      try {
        const ready = await fetch('/ready', { headers: { Accept: 'application/json' }, signal: controller.signal });
        if (!ready.ok) {
          if (!controller.signal.aborted) setLoading(false);
          return;
        }
        const availableBudgets = await readApi<LocalBudgetOption[]>('/api/v1/budgets', controller.signal);
        const activeBudget = availableBudgets.find((budget) => budget.active);
        if (!activeBudget) {
          if (!controller.signal.aborted) {
            setBudgets(availableBudgets);
            setSelectedBudgetKey(availableBudgets[0]?.key ?? '');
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
          setBoot({ accounts, accountScope, currencyPreferences, appPreferences, metadata });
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

  async function completeSetup(historyMonths: HistoryMonths): Promise<void> {
    if (!boot) throw new Error('La configuración local todavía no está disponible.');
    const appPreferences = await writeApi<SetupAppPreferences>('/api/v1/preferences/app', {
      ...boot.appPreferences,
      setupCompleted: true,
      analysisHistoryMonths: historyMonths,
    });
    const period = historyPeriod(historyMonths);
    const query = new URLSearchParams(period);
    setBoot((current) => current ? { ...current, appPreferences } : current);
    window.location.assign('/?' + query.toString());
  }

  if (loading) return <LoadingState />;
  if (budgetSelectionRequired) {
    return (
      <main className="app-shell" id="main-content">
        <section className="content-section setup-wizard" aria-labelledby="budget-selection-heading">
          <p className="eyebrow">CONTEXTO FINANCIERO</p>
          <h1 id="budget-selection-heading">Selecciona un presupuesto local</h1>
          <p className="setting-hint">Personal Budget mantiene el estado propio separado para cada presupuesto. Solo aparecen los presupuestos locales que Actual confirma como disponibles; no se muestran presupuestos remotos. Los datos globales heredados, si existen, se asignan una sola vez al primer presupuesto que actives y no se copian a los demás.</p>
          {budgets.length > 0 ? (
            <>
              <label className="field-label" htmlFor="initial-budget-selection">Presupuesto de Actual</label>
              <select id="initial-budget-selection" value={selectedBudgetKey} disabled={budgetSelectionBusy}
                onChange={(event) => setSelectedBudgetKey(event.currentTarget.value)}>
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
          ) : (
            <>
              <p className="form-alert" role="status">Actual no ha confirmado ningún presupuesto local disponible.</p>
              <button className="button secondary" type="button" disabled={budgetSelectionBusy}
                onClick={() => setRetry((value) => value + 1)}>Volver a consultar Actual</button>
            </>
          )}
          {budgetSelectionError ? <p className="form-alert error" role="alert">{budgetSelectionError}</p> : null}
        </section>
      </main>
    );
  }
  if (error) {
    return (
      <main className="app-shell" id="main-content">
        <section className="content-section">
          <h1>Configuración inicial</h1>
          <p className="form-alert error" role="alert">{error}</p>
          <button className="button primary" type="button" onClick={() => setRetry((value) => value + 1)}>Reintentar</button>
        </section>
      </main>
    );
  }
  if (!boot) return <App confirm={confirm} />;

  const reviewMode = window.location.pathname.replace(/\/+$/, '') === '/setup';
  const showWizard = boot.appPreferences.setupCompleted === false || reviewMode;
  return showWizard ? (
    <main className="app-shell" id="main-content">
      <SetupWizard
        metadata={boot.metadata}
        accounts={boot.accounts}
        accountScope={boot.accountScope}
        currencyPreferences={boot.currencyPreferences}
        appPreferences={boot.appPreferences}
        onSaveScope={saveScope}
        onSaveCurrency={saveCurrency}
        onComplete={completeSetup}
        onClose={() => window.location.assign('/settings')}
      />
    </main>
  ) : <App confirm={confirm} />;
}
