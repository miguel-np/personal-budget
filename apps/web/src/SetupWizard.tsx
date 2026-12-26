import { summaryHeaders } from './app-api.js';
import { useEffect, useRef, useState } from 'react';
import { BrandMark } from './BrandMark.js';
import type {
  HistoryMonths, SetupAccount, SetupAppPreferences, SetupCoverage, SetupCurrencyPreferences,
  SetupMetadata, SetupScope,
} from './setup-contracts.js';
import { setupPeriod, type SetupPeriod } from './setup-contracts.js';
import {
  AccountSetupStep, CoverageSetupStep, CurrencySetupStep, SetupOverview,
} from './SetupWizardSteps.js';

interface SetupWizardProps {
  readonly metadata: SetupMetadata;
  readonly accounts: readonly SetupAccount[];
  readonly accountScope: SetupScope;
  readonly currencyPreferences: SetupCurrencyPreferences;
  readonly appPreferences: SetupAppPreferences;
  readonly onSaveScope: (scope: SetupScope) => Promise<void>;
  readonly onSaveCurrency: (preferences: SetupCurrencyPreferences) => Promise<void>;
  readonly onComplete: (historyMonths: HistoryMonths, period: SetupPeriod) => Promise<void>;
  readonly onClose: () => void;
  readonly focusInitialStep: () => boolean;
}

interface CoverageState {
  readonly value: SetupCoverage | null;
  readonly loading: boolean;
  readonly error: string;
  readonly retry: () => void;
  readonly period: () => SetupPeriod;
}

function useSetupCoverage(months: HistoryMonths, scope: SetupScope, enabled: boolean): CoverageState {
  const [value, setValue] = useState<SetupCoverage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const selectionKey = JSON.stringify([months, scope.mode, [...scope.accountIds].sort()]);
  const activePeriod = useRef<{ selectionKey: string; period: SetupPeriod } | null>(null);
  const failedQuery = useRef<typeof activePeriod.current>(null);
  const requestedRetry = useRef<typeof failedQuery.current>(null);

  useEffect(() => {
    const previous = requestedRetry.current;
    requestedRetry.current = null;
    failedQuery.current = null;
    if (!enabled) return;
    const period = previous?.selectionKey === selectionKey ? previous.period : setupPeriod(months);
    activePeriod.current = { selectionKey, period };
    const query = new URLSearchParams({ ...period }).toString();
    const controller = new AbortController();
    setValue(null);
    setLoading(true);
    setError('');
    void fetch('/api/v1/reports/summary?' + query, {
      headers: summaryHeaders(),
      signal: controller.signal,
    }).then(async (response) => {
      const result = await response.json() as { data?: { coverage?: SetupCoverage }; error?: { message?: string } };
      if (!response.ok || !result.data?.coverage) throw new Error(result.error?.message ?? 'No se pudo consultar la cobertura disponible.');
      if (!controller.signal.aborted) setValue(result.data.coverage);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) {
        failedQuery.current = { selectionKey, period };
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

  return { value, loading, error, retry, period: () => activePeriod.current?.selectionKey === selectionKey ? activePeriod.current.period : setupPeriod(months) };
}

interface AdvanceStepArgs {
  readonly step: number;
  readonly saving: boolean;
  readonly scope: SetupScope;
  readonly displayCurrency: string;
  readonly preferences: SetupCurrencyPreferences;
  readonly historyMonths: HistoryMonths;
  readonly period: () => SetupPeriod;
  readonly onSaveScope: (scope: SetupScope) => Promise<void>;
  readonly onSaveCurrency: (preferences: SetupCurrencyPreferences) => Promise<void>;
  readonly onComplete: (months: HistoryMonths, period: SetupPeriod) => Promise<void>;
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
    if (args.step === 0 || args.step === 3) await args.onComplete(args.historyMonths, args.period());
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
    onSaveScope, onSaveCurrency, onComplete, onClose, focusInitialStep,
  } = props;
  const [step, setStep] = useState(0);
  const [scope, setScope] = useState<SetupScope>({ mode: accountScope.mode, accountIds: [...accountScope.accountIds] });
  const [displayCurrency, setDisplayCurrency] = useState(currencyPreferences.displayCurrency);
  const [historyMonths, setHistoryMonths] = useState<HistoryMonths>(appPreferences.analysisHistoryMonths);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const coverage = useSetupCoverage(historyMonths, accountScope, step === 3);
  const previousStep = useRef<number | null>(null);
  useEffect(() => {
    if (previousStep.current === step) return;
    const mayFocus = previousStep.current !== null || focusInitialStep();
    previousStep.current = step;
    if (mayFocus) headingRef.current?.focus();
  }, [focusInitialStep, step]);

  const stepContent = [
    <SetupOverview key="overview" metadata={metadata} accounts={accounts} scope={accountScope}
      currencyPreferences={currencyPreferences} appPreferences={appPreferences} />,
    <AccountSetupStep key="accounts" accounts={accounts} scope={scope} onChange={setScope} headingRef={headingRef} />,
    <CurrencySetupStep key="currency" metadata={metadata} displayCurrency={displayCurrency}
      onChange={setDisplayCurrency} headingRef={headingRef} />,
    <CoverageSetupStep key="coverage" historyMonths={historyMonths} onChange={setHistoryMonths}
      coverage={coverage.value} loading={coverage.loading} error={coverage.error} onRetry={coverage.retry} headingRef={headingRef} />,
  ];

  const advance = () => advanceWizardStep({
    step, saving, scope, displayCurrency, preferences: currencyPreferences,
    historyMonths: step === 0 ? appPreferences.analysisHistoryMonths : historyMonths,
    period: step === 0 ? () => setupPeriod(appPreferences.analysisHistoryMonths) : coverage.period,
    onSaveScope, onSaveCurrency, onComplete, setStep, setSaving, setError: setSaveError,
  });
  const canContinue = !saving && !(step === 1 && scope.mode === 'selected' && scope.accountIds.length === 0);
  const nextLabel = saving ? 'Guardando…' : step === 3 ? 'Guardar configuración' : 'Guardar y continuar';
  const personalize = () => { setSaveError(''); setStep(1); };
  const header = step === 0 && !appPreferences.setupCompleted
    ? {
      mark: <BrandMark />,
      title: 'Bienvenido a Personal Budget',
      description: 'Descubre cuánto ingresas, en qué gastas y cuánto ahorras.',
    }
    : {
      mark: null,
      title: 'Personaliza tu análisis',
      description: 'Elige las cuentas, la moneda y el periodo de tu resumen financiero.',
    };

  return (
    <section className={'content-section setup-wizard' + (step === 0 ? ' setup-welcome' : '')} aria-labelledby="setup-heading">
      {header.mark}
      <div className="section-heading">
        <div>
          <h1 id="setup-heading" ref={step === 0 ? headingRef : undefined} tabIndex={step === 0 ? -1 : undefined}>
            {header.title}
          </h1>
          <p className="setup-intro">{header.description}</p>
        </div>
        {appPreferences.setupCompleted ? <button className="button secondary" type="button" onClick={onClose}>Volver a Configuración</button> : null}
      </div>
      {step > 0 ? <ol className="setup-progress" aria-label="Pasos de configuración">
        {['Cuentas', 'Moneda', 'Periodo'].map((name, index) => (
          <li aria-current={index + 1 === step ? 'step' : undefined} key={name}><span className="setup-step-number">{index + 1}.</span> {name}</li>
        ))}
      </ol> : null}
      {stepContent[step]}
      {saveError ? <p role="alert" className="form-alert error">{saveError}</p> : null}
      {step === 0 ? (
        <>
          <div className="button-row setup-welcome-actions">
            {!appPreferences.setupCompleted ? <button className="button primary" type="button" disabled={saving} onClick={() => { void advance(); }}>
              {saving ? 'Abriendo resumen…' : 'Ver mi resumen'}
            </button> : null}
            <button className={'button ' + (appPreferences.setupCompleted ? 'primary' : 'secondary')} type="button" disabled={saving} onClick={personalize}>Personalizar análisis</button>
          </div>
          {!appPreferences.setupCompleted ? <p className="setup-note">Puedes cambiar estas preferencias en Configuración. Al empezar, solo se guardan tus preferencias de análisis.</p> : null}
        </>
      ) : <div className="button-row setup-actions">
        <button className="button secondary" type="button" disabled={saving}
          onClick={() => { setSaveError(''); setStep((current) => current - 1); }}>Anterior</button>
        <button className="button primary" type="button" disabled={!canContinue} onClick={() => { void advance(); }}>{nextLabel}</button>
      </div>}
    </section>
  );
}
