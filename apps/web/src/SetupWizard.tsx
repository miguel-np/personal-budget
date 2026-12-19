import { useEffect, useRef, useState } from 'react';
import type {
  HistoryMonths, SetupAccount, SetupAppPreferences, SetupCoverage, SetupCurrencyPreferences,
  SetupMetadata, SetupScope,
} from './setup-contracts.js';
import { coveragePeriod } from './setup-contracts.js';
import {
  AccountSetupStep, BudgetSetupStep, CoverageSetupStep, CurrencySetupStep,
} from './SetupWizardSteps.js';

interface SetupWizardProps {
  readonly metadata: SetupMetadata;
  readonly accounts: readonly SetupAccount[];
  readonly accountScope: SetupScope;
  readonly currencyPreferences: SetupCurrencyPreferences;
  readonly appPreferences: SetupAppPreferences;
  readonly onSaveScope: (scope: SetupScope) => Promise<void>;
  readonly onSaveCurrency: (preferences: SetupCurrencyPreferences) => Promise<void>;
  readonly onComplete: (historyMonths: HistoryMonths) => Promise<void>;
  readonly onClose: () => void;
}

interface CoverageState {
  readonly value: SetupCoverage | null;
  readonly loading: boolean;
  readonly error: string;
  readonly retry: () => void;
}

function useSetupCoverage(months: HistoryMonths, scope: SetupScope, enabled: boolean): CoverageState {
  const [value, setValue] = useState<SetupCoverage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const selectionKey = JSON.stringify([months, scope.mode, [...scope.accountIds].sort()]);
  const failedQuery = useRef<{ selectionKey: string; query: string } | null>(null);
  const requestedRetry = useRef<typeof failedQuery.current>(null);

  useEffect(() => {
    const previous = requestedRetry.current;
    requestedRetry.current = null;
    failedQuery.current = null;
    if (!enabled) return;
    const query = previous?.selectionKey === selectionKey ? previous.query : new URLSearchParams(coveragePeriod(months)).toString();
    const controller = new AbortController();
    setValue(null);
    setLoading(true);
    setError('');
    void fetch('/api/v1/reports/summary?' + query, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).then(async (response) => {
      const result = await response.json() as { data?: { coverage?: SetupCoverage }; error?: { message?: string } };
      if (!response.ok || !result.data?.coverage) throw new Error(result.error?.message ?? 'No se pudo consultar la cobertura disponible.');
      if (!controller.signal.aborted) setValue(result.data.coverage);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) {
        failedQuery.current = { selectionKey, query };
        setError(reason instanceof Error ? reason.message : 'No se pudo consultar la cobertura disponible.');
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [months, selectionKey, enabled, attempt]);

  function retry(): void {
    const failed = failedQuery.current;
    if (!enabled || loading || !error || failed?.selectionKey !== selectionKey) return;
    failedQuery.current = null;
    requestedRetry.current = failed;
    setError('');
    setLoading(true);
    setAttempt((previous) => previous + 1);
  }

  return { value, loading, error, retry };
}

interface AdvanceStepArgs {
  readonly step: number;
  readonly saving: boolean;
  readonly scope: SetupScope;
  readonly displayCurrency: string;
  readonly preferences: SetupCurrencyPreferences;
  readonly historyMonths: HistoryMonths;
  readonly onSaveScope: (scope: SetupScope) => Promise<void>;
  readonly onSaveCurrency: (preferences: SetupCurrencyPreferences) => Promise<void>;
  readonly onComplete: (months: HistoryMonths) => Promise<void>;
  readonly setStep: (update: (step: number) => number) => void;
  readonly setSaving: (value: boolean) => void;
  readonly setError: (message: string) => void;
}

async function advanceWizardStep(args: AdvanceStepArgs): Promise<void> {
  if (args.saving) return;
  args.setError('');
  if (args.step === 1 && args.scope.mode === 'selected' && args.scope.accountIds.length === 0) {
    args.setError('Selecciona al menos una cuenta o utiliza todas las cuentas abiertas.');
    return;
  }
  if (args.step === 2 && !/^[A-Z]{3}$/.test(args.displayCurrency.trim().toUpperCase())) {
    args.setError('Introduce un código de divisa de tres letras.');
    return;
  }
  args.setSaving(true);
  try {
    if (args.step === 1) await args.onSaveScope(args.scope);
    if (args.step === 2) await args.onSaveCurrency({
      displayCurrency: args.displayCurrency.trim().toUpperCase(),
      accountCurrencyOverrides: args.preferences.accountCurrencyOverrides,
      exchangeRates: args.preferences.exchangeRates,
    });
    if (args.step === 3) await args.onComplete(args.historyMonths);
    else args.setStep((step) => step + 1);
  } catch (reason) {
    args.setError(reason instanceof Error ? reason.message : 'No se pudo guardar esta preferencia.');
  } finally {
    args.setSaving(false);
  }
}

export function SetupWizard(props: SetupWizardProps) {
  const {
    metadata, accounts, accountScope, currencyPreferences, appPreferences,
    onSaveScope, onSaveCurrency, onComplete, onClose,
  } = props;
  const [step, setStep] = useState(0);
  const [scope, setScope] = useState<SetupScope>({ mode: accountScope.mode, accountIds: [...accountScope.accountIds] });
  const [displayCurrency, setDisplayCurrency] = useState(currencyPreferences.displayCurrency);
  const [historyMonths, setHistoryMonths] = useState<HistoryMonths>(appPreferences.analysisHistoryMonths);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const coverage = useSetupCoverage(historyMonths, accountScope, step === 3);
  useEffect(() => { headingRef.current?.focus(); }, [step]);

  const stepContent = [
    <BudgetSetupStep key="budget" metadata={metadata} headingRef={headingRef} />,
    <AccountSetupStep key="accounts" accounts={accounts} scope={scope} onChange={setScope} headingRef={headingRef} />,
    <CurrencySetupStep key="currency" metadata={metadata} displayCurrency={displayCurrency}
      onChange={setDisplayCurrency} headingRef={headingRef} />,
    <CoverageSetupStep key="coverage" historyMonths={historyMonths} onChange={setHistoryMonths}
      coverage={coverage.value} loading={coverage.loading} error={coverage.error} onRetry={coverage.retry} headingRef={headingRef} />,
  ];

  const advance = () => advanceWizardStep({
    step, saving, scope, displayCurrency, preferences: currencyPreferences, historyMonths,
    onSaveScope, onSaveCurrency, onComplete, setStep, setSaving, setError: setSaveError,
  });
  const canContinue = !saving && !(step === 1 && scope.mode === 'selected' && scope.accountIds.length === 0);
  const nextLabel = saving ? 'Guardando…' : step === 3 ? 'Guardar configuración' : step === 1 || step === 2 ? 'Guardar y continuar' : 'Continuar';

  return (
    <section className="content-section setup-wizard" aria-labelledby="setup-heading">
      <div className="section-heading">
        <div>
          <h1 id="setup-heading">Prepara tu análisis financiero</h1>
          <p className="setup-intro">Elige qué cuentas y qué periodo quieres ver en tu resumen. Puedes cambiarlo más adelante en Configuración.</p>
        </div>
        {appPreferences.setupCompleted ? <button className="button secondary" type="button" onClick={onClose}>Volver a Configuración</button> : null}
      </div>
      <ol className="setup-progress" aria-label="Pasos de configuración">
        {['Presupuesto', 'Cuentas', 'Divisa', 'Historial y cobertura'].map((name, index) => (
          <li aria-current={index === step ? 'step' : undefined} key={name}><span className="setup-step-number">{index + 1}.</span> {name}</li>
        ))}
      </ol>
      {stepContent[step]}
      {saveError ? <p role="alert" className="form-alert error">{saveError}</p> : null}
      <div className="button-row setup-actions">
        {step > 0 ? <button className="button secondary" type="button" disabled={saving}
          onClick={() => { setSaveError(''); setStep((current) => current - 1); }}>Anterior</button> : null}
        <button className="button primary" type="button" disabled={!canContinue} onClick={() => { void advance(); }}>
          {nextLabel}
        </button>
      </div>
    </section>
  );
}
