import { useEffect, useRef, useState } from 'react';

type HistoryMonths = 3 | 6 | 12 | 24 | 60;
interface SetupAccount {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
  readonly currencyCode?: string | null;
  readonly nativeCurrencyCode?: string | null;
}
interface SetupScope {
  mode: 'all' | 'selected';
  accountIds: string[];
}
interface SetupCurrencyPreferences {
  displayCurrency: string;
  accountCurrencyOverrides: Record<string, string>;
  exchangeRates: {
    fromCurrency: string;
    toCurrency: string;
    rate: string;
    effectiveDate: string;
    source: string;
  }[];
}
interface SetupMetadata {
  readonly activeBudgetName: string | null;
  readonly budgetNameAvailable: boolean;
  readonly actualDefaultCurrencyCode: string | null;
  readonly serverVersion: string | null;
  readonly lastSuccessfulSyncAt: string | null;
  readonly importHistoryStatus: 'not_recorded';
}
interface Coverage {
  readonly period: {
    readonly startDate: string;
    readonly endDate: string;
    readonly temporalStatus: 'open' | 'ended';
    readonly completeness: 'not_verified';
  };
  readonly accounts: {
    readonly totalCount: number;
    readonly openCount: number;
    readonly closedCount: number;
    readonly includedCount: number;
    readonly excludedOpenCount: number;
    readonly unknownCurrencyCount: number;
  };
  readonly transactions: {
    readonly observedCount: number;
    readonly oldestObservedDate: string | null;
    readonly newestObservedDate: string | null;
    readonly uncategorizedCount: number;
    readonly unknownCurrencyCount: number;
    readonly unconvertedCount: number;
    readonly excludedTransferCount: number;
  };
  readonly importHistoryStatus: 'not_recorded';
}
interface SetupWizardProps {
  readonly metadata: SetupMetadata;
  readonly accounts: readonly SetupAccount[];
  readonly accountScope: SetupScope;
  readonly currencyPreferences: SetupCurrencyPreferences;
  readonly analysisHistoryMonths: HistoryMonths;
  readonly setupCompleted: boolean;
  readonly onSaveScope: (scope: SetupScope) => Promise<void>;
  readonly onSaveCurrency: (preferences: SetupCurrencyPreferences) => Promise<void>;
  readonly onComplete: (historyMonths: HistoryMonths) => Promise<void>;
  readonly onClose: () => void;
}

const historyOptions: readonly HistoryMonths[] = [3, 6, 12, 24, 60];

function getCoveragePeriod(months: number): { startDate: string; endDate: string } {
  const now = new Date();
  const endDate = now.toISOString().slice(0, 10);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months + 1, 1));
  return { startDate: start.toISOString().slice(0, 10), endDate };
}

function displayDate(value: string | null): string {
  if (!value) return 'No observado en el periodo';
  return new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00.000Z'));
}

function displayAge(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'No disponible';
  const [year = 0, month = 1, day = 1] = value.split('-').map(Number);
  const observed = Date.UTC(year, month - 1, day);
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = Math.max(0, Math.floor((today - observed) / 86_400_000));
  return days === 0 ? 'Hoy' : days === 1 ? 'Hace 1 día' : 'Hace ' + days + ' días';
}

function displaySyncDate(value: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Todavía no hay una sincronización registrada en esta ejecución.';
  return new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

export function SetupWizard(props: SetupWizardProps) {
  const {
    metadata, accounts, accountScope, currencyPreferences, analysisHistoryMonths, setupCompleted,
    onSaveScope, onSaveCurrency, onComplete, onClose,
  } = props;
  const [step, setStep] = useState(0);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const accountScopeKey = accountScope.mode + ':' + [...accountScope.accountIds].sort().join(',');
  useEffect(() => {
    stepHeadingRef.current?.focus();
  }, [step]);
  const [scope, setScope] = useState<SetupScope>({ mode: accountScope.mode, accountIds: [...accountScope.accountIds] });
  const [displayCurrency, setDisplayCurrency] = useState(currencyPreferences.displayCurrency);
  const [historyMonths, setHistoryMonths] = useState<HistoryMonths>(analysisHistoryMonths);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [coverageLoading, setCoverageLoading] = useState(false);
  const [coverageError, setCoverageError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const period = getCoveragePeriod(historyMonths);
    setCoverageLoading(true);
    setCoverageError('');
    void fetch('/api/v1/reports/summary?' + new URLSearchParams(period), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).then(async (response) => {
      const result = await response.json() as { data?: { coverage?: Coverage }; error?: { message?: string } };
      if (!response.ok || !result.data?.coverage) throw new Error(result.error?.message ?? 'No se pudo consultar la cobertura disponible.');
      if (!controller.signal.aborted) setCoverage(result.data.coverage);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setCoverageError(error instanceof Error ? error.message : 'No se pudo consultar la cobertura disponible.');
    }).finally(() => {
      if (!controller.signal.aborted) setCoverageLoading(false);
    });
    return () => controller.abort();
  }, [historyMonths, accountScopeKey]);

  async function continueStep(): Promise<void> {
    if (saving) return;
    setSaveError('');
    if (step === 3) {
      setSaving(true);
      try {
        await onComplete(historyMonths);
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : 'No se pudo guardar la configuración.');
      } finally {
        setSaving(false);
      }
      return;
    }
    if (step === 1 && scope.mode === 'selected' && scope.accountIds.length === 0) {
      setSaveError('Selecciona al menos una cuenta o utiliza todas las cuentas abiertas.');
      return;
    }
    if (step === 2 && !/^[A-Z]{3}$/.test(displayCurrency.trim().toUpperCase())) {
      setSaveError('Introduce un código de divisa de tres letras.');
      return;
    }
    if (step === 1 || step === 2) {
      setSaving(true);
      try {
        if (step === 1) await onSaveScope(scope);
        if (step === 2) await onSaveCurrency({
          ...currencyPreferences,
          displayCurrency: displayCurrency.trim().toUpperCase(),
        });
        setStep((current) => current + 1);
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : 'No se pudo guardar esta preferencia.');
      } finally {
        setSaving(false);
      }
      return;
    }
    setStep((current) => current + 1);
  }

  const openAccounts = accounts.filter((account) => !account.closed);
  const dateRange = getCoveragePeriod(historyMonths);
  const stepNames = ['Presupuesto', 'Cuentas', 'Divisa', 'Historial y cobertura'];

  return (
    <section className="content-section setup-wizard" aria-labelledby="setup-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow">CONFIGURACIÓN INICIAL</p>
          <h2 id="setup-heading">Prepara tu análisis financiero</h2>
          <p className="setting-hint">Cuatro pasos para revisar el origen de los datos, elegir el ámbito y entender sus límites. Puedes volver a esta guía desde Configuración.</p>
        </div>
        {setupCompleted ? <button className="button secondary" type="button" onClick={onClose}>Volver a Configuración</button> : null}
      </div>
      <ol className="setup-progress" aria-label="Pasos de configuración">
        {stepNames.map((name, index) => <li aria-current={index === step ? 'step' : undefined} key={name}>{index + 1}. {name}</li>)}
      </ol>

      {step === 0 ? (
        <article className="panel settings-panel">
          <p className="eyebrow">FUENTE DE VERDAD</p>
          <h3 ref={stepHeadingRef} tabIndex={-1}>Tu presupuesto de Actual</h3>
          <p>Actual Budget conserva las cuentas, categorías, presupuestos y movimientos. Personal Budget consulta ese libro y guarda aparte las preferencias de análisis; esta guía no cambia movimientos ni presupuestos.</p>
          <div className="settings-metrics">
            <div><span>Presupuesto activo</span><strong>{metadata.activeBudgetName ?? (metadata.budgetNameAvailable ? 'Nombre no disponible' : 'No se pudo identificar')}</strong></div>
            <div><span>Divisa predeterminada de Actual</span><strong>{metadata.actualDefaultCurrencyCode ?? 'Desconocida'}</strong></div>
            <div><span>Versión del servidor</span><strong>{metadata.serverVersion ?? 'No disponible'}</strong></div>
            <div><span>Última sincronización local con Actual</span><strong>{displaySyncDate(metadata.lastSuccessfulSyncAt)}</strong></div>
          </div>
          <p className="setting-hint">La sincronización indicada corresponde a la copia local de Actual con su servidor, ejecutada por Personal Budget. No es una sincronización bancaria ni inicia una descarga de movimientos bancarios. No se permite cambiar aquí el presupuesto activo.</p>
          <p className="setting-hint">No hay un registro histórico global de extractos o importaciones en esta aplicación; no se puede certificar qué periodos se importaron desde un banco.</p>
        </article>
      ) : null}

      {step === 1 ? (
        <article className="panel settings-panel">
          <p className="eyebrow">ÁMBITO DE ANÁLISIS</p>
          <h3 ref={stepHeadingRef} tabIndex={-1}>Elige las cuentas que participan</h3>
          <p>Esta elección filtra los análisis de Personal Budget. No oculta ni elimina cuentas y no modifica las cuentas de Actual.</p>
          <div className="account-scope-mode" role="radiogroup" aria-label="Ámbito global de cuentas">
            <label className="check-field"><input type="radio" name="setup-account-scope" checked={scope.mode === 'all'} onChange={() => setScope({ mode: 'all', accountIds: [] })} /> Todas las cuentas abiertas ({openAccounts.length})</label>
            <label className="check-field"><input type="radio" name="setup-account-scope" checked={scope.mode === 'selected'} onChange={() => setScope((current) => ({ mode: 'selected', accountIds: [...current.accountIds] }))} /> Seleccionar cuentas</label>
          </div>
          {scope.mode === 'selected' ? (
            <div className="account-scope-options" role="group" aria-label="Cuentas incluidas en el análisis">
              {openAccounts.map((account) => (
                <label className="check-field" key={account.id}>
                  <input type="checkbox" checked={scope.accountIds.includes(account.id)} onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setScope((current) => ({
                      mode: 'selected',
                      accountIds: checked
                        ? [...current.accountIds.filter((id) => id !== account.id), account.id]
                        : current.accountIds.filter((id) => id !== account.id),
                    }));
                  }} />
                  {account.name}{account.currencyCode ? ' · ' + account.currencyCode : ' · Divisa desconocida'}
                </label>
              ))}
              {openAccounts.length === 0 ? <p className="muted-copy">No hay cuentas abiertas disponibles.</p> : null}
            </div>
          ) : null}
          {scope.mode === 'selected' && scope.accountIds.length === 0 ? <p className="setting-hint">Selecciona al menos una cuenta para evitar un ámbito vacío.</p> : null}
        </article>
      ) : null}

      {step === 2 ? (
        <article className="panel settings-panel">
          <p className="eyebrow">PRESENTACIÓN MULTIDIVISA</p>
          <h3 ref={stepHeadingRef} tabIndex={-1}>Elige la divisa del análisis</h3>
          <label className="field-label">Divisa para el análisis (código ISO de tres letras)
            <input value={displayCurrency} onChange={(event) => setDisplayCurrency(event.currentTarget.value.toUpperCase())} maxLength={3} minLength={3} pattern="[A-Za-z]{3}" required autoComplete="off" />
          </label>
          <p className="setting-hint">La divisa predeterminada informada por Actual es {metadata.actualDefaultCurrencyCode ?? 'desconocida'}. Las divisas nativas conocidas de cada cuenta se conservan; los importes solo se convierten cuando existe una tasa aplicable. La configuración de presentación no reescribe los importes originales.</p>
          <p className="setting-hint">Las cuentas o movimientos sin divisa identificable y las conversiones sin tasa se muestran como limitaciones; no se interpretan como cero ni se suman entre divisas incompatibles.</p>
        </article>
      ) : null}

      {step === 3 ? (
        <article className="panel settings-panel">
          <p className="eyebrow">HISTORIAL Y COBERTURA OBSERVADA</p>
          <h3 ref={stepHeadingRef} tabIndex={-1}>Define el periodo que quieres analizar</h3>
          <label className="field-label">Historial que quieres analizar
            <select value={historyMonths} onChange={(event) => setHistoryMonths(Number(event.currentTarget.value) as HistoryMonths)}>
              {historyOptions.map((months) => <option value={months} key={months}>{months} meses</option>)}
            </select>
          </label>
          <p className="setting-hint">Consulta: {dateRange.startDate} — {dateRange.endDate}. La selección limita los informes; no descarga ni importa movimientos.</p>
          {coverageLoading ? <p role="status" className="setting-hint">Consultando datos disponibles…</p> : null}
          {coverageError ? <p role="alert" className="form-alert error">{coverageError}</p> : null}
          {coverage ? (
            <>
              <div className="settings-metrics">
                <div><span>Cuentas incluidas</span><strong>{coverage.accounts.includedCount} de {coverage.accounts.openCount} abiertas</strong></div>
                <div><span>Cuentas cerradas</span><strong>{coverage.accounts.closedCount}</strong></div>
                <div><span>Movimientos observados</span><strong>{coverage.transactions.observedCount}</strong></div>
                <div><span>Movimientos sin categoría</span><strong>{coverage.transactions.uncategorizedCount}</strong></div>
                <div><span>Cuentas sin divisa conocida</span><strong>{coverage.accounts.unknownCurrencyCount}</strong></div>
                <div><span>Movimientos sin divisa conocida</span><strong>{coverage.transactions.unknownCurrencyCount}</strong></div>
                <div><span>Movimientos sin conversión</span><strong>{coverage.transactions.unconvertedCount}</strong></div>
                <div><span>Traspasos excluidos de los totales</span><strong>{coverage.transactions.excludedTransferCount}</strong></div>
                <div><span>Movimiento observado más antiguo</span><strong>{displayDate(coverage.transactions.oldestObservedDate)}</strong></div>
                <div><span>Movimiento observado más reciente</span><strong>{displayDate(coverage.transactions.newestObservedDate)}</strong></div>
                <div><span>Antigüedad del último movimiento</span><strong>{displayAge(coverage.transactions.newestObservedDate)}</strong></div>
                <div><span>Cuentas abiertas excluidas</span><strong>{coverage.accounts.excludedOpenCount}</strong></div>
                <div><span>Estado del periodo</span><strong>{coverage.period.temporalStatus === 'open' ? 'En curso' : 'Finalizado'}</strong></div>
                <div><span>Cobertura histórica</span><strong>No verificada</strong></div>
              </div>
              <p className="setting-hint">Estas cifras describen los movimientos que Actual devuelve en el periodo y ámbito elegidos. Las fechas mínima y máxima no prueban que todos los días o extractos intermedios estén presentes; el periodo se considera de cobertura no verificada.</p>
            </>
          ) : !coverageLoading && !coverageError ? <p className="setting-hint">Aún no hay métricas de cobertura disponibles.</p> : null}
          <p className="setting-hint">Observado: movimientos que Actual devuelve en esta consulta. Estimado: un cálculo derivado de esos datos y sus supuestos. Candidato: un patrón que aún requiere revisión. Desconocido: una divisa, conversión o antecedente que no se ha podido determinar.</p>
          <p className="setting-hint">Historial de extractos/importaciones: no registrado globalmente. La aplicación no puede confirmar qué importaciones históricas faltan.</p>
          <p className="setting-hint">El último sync local con Actual es distinto de la sincronización bancaria. Personal Budget no inicia la sincronización bancaria.</p>
        </article>
      ) : null}

      {saveError ? <p role="alert" className="form-alert error">{saveError}</p> : null}
      <div className="button-row">
        {step > 0 ? <button className="button secondary" type="button" disabled={saving} onClick={() => { setSaveError(''); setStep((current) => current - 1); }}>Anterior</button> : null}
        <button className="button primary" type="button" disabled={saving || (step === 1 && scope.mode === 'selected' && scope.accountIds.length === 0)} onClick={() => { void continueStep(); }}>
          {saving ? 'Guardando…' : step === 3 ? 'Guardar configuración' : step === 1 || step === 2 ? 'Guardar y continuar' : 'Continuar'}
        </button>
      </div>
    </section>
  );
}
