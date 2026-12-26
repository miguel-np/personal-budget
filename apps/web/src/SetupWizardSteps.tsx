import type { RefObject } from 'react';
import type {
  HistoryMonths, SetupAccount, SetupAppPreferences, SetupCoverage, SetupCurrencyPreferences, SetupMetadata, SetupScope,
} from './setup-contracts.js';

export function SetupOverview({
  metadata, accounts, scope, currencyPreferences, appPreferences,
}: {
  readonly metadata: SetupMetadata;
  readonly accounts: readonly SetupAccount[];
  readonly scope: SetupScope;
  readonly currencyPreferences: SetupCurrencyPreferences;
  readonly appPreferences: SetupAppPreferences;
}) {
  const includedCount = accounts.filter((account) => !account.closed &&
    (scope.mode === 'all' || scope.accountIds.includes(account.id))).length;
  const accountLabel = scope.mode === 'all' ? `Todas las abiertas (${includedCount})`
    : includedCount === 1 ? '1 cuenta seleccionada' : `${includedCount} cuentas seleccionadas`;
  const currency = currencyPreferences.displayCurrency;
  const currencyName = new Intl.DisplayNames('es', { type: 'currency', fallback: 'none' }).of(currency);
  const syncTime = metadata.lastSuccessfulSyncAt && Number.isFinite(Date.parse(metadata.lastSuccessfulSyncAt))
    ? new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(metadata.lastSuccessfulSyncAt))
    : 'Sin sincronización registrada en esta sesión';
  return (
    <article className="panel settings-panel setup-overview">
      <h2>{appPreferences.setupCompleted ? 'Preferencias actuales' : 'Tu primer resumen'}</h2>
      <p className="setup-intro">{appPreferences.setupCompleted ? 'Revisa o personaliza los datos que quieres incluir en el análisis.' : 'Ya puedes empezar con estas preferencias.'}</p>
      <dl className="setup-preferences">
        <div><dt>Presupuesto</dt><dd>{metadata.activeBudgetName ?? 'Presupuesto conectado'}</dd></div>
        <div><dt>Cuentas incluidas</dt><dd>{accountLabel}</dd></div>
        <div><dt>Moneda del resumen</dt><dd>{currencyName ? `${currencyName} (${currency})` : currency}</dd></div>
        <div><dt>Periodo inicial</dt><dd>Últimos {appPreferences.analysisHistoryMonths} meses</dd></div>
      </dl>
      {includedCount === 0 ? <p className="setup-intro">{accounts.some((account) => !account.closed)
        ? 'Personaliza el análisis para incluir al menos una cuenta.'
        : 'Cuando añadas una cuenta al presupuesto local, podrás consultar aquí sus movimientos.'}</p> : null}
      {appPreferences.setupCompleted ? (
        <details className="setup-details">
          <summary>Datos del presupuesto</summary>
          <dl className="setup-preferences">
            <div><dt>Divisa registrada en el presupuesto</dt><dd>{metadata.actualDefaultCurrencyCode ?? 'Desconocida'}</dd></div>
            <div><dt>Versión del servidor</dt><dd>{metadata.serverVersion ?? 'No disponible'}</dd></div>
            <div><dt>Última sincronización local</dt><dd>{syncTime}</dd></div>
          </dl>
          <p className="setting-hint">La fecha indica la última sincronización del presupuesto con el servicio local. Los nuevos extractos se pueden cargar desde Movimientos.</p>
        </details>
      ) : null}
    </article>
  );
}

export function AccountSetupStep({
  accounts, scope, onChange, headingRef,
}: {
  readonly accounts: readonly SetupAccount[];
  readonly scope: SetupScope;
  readonly onChange: (scope: SetupScope) => void;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const openAccounts = accounts.filter((account) => !account.closed);
  return (
    <article className="panel settings-panel">
      <h2 ref={headingRef} tabIndex={-1}>Elige las cuentas que quieres analizar</h2>
      <p>Incluye todas tus cuentas abiertas o selecciona las que quieres ver en el resumen. Puedes cambiar esta selección en Configuración.</p>
      <div className="account-scope-mode" role="radiogroup" aria-label="Ámbito global de cuentas">
        <label className="check-field"><input type="radio" name="setup-account-scope" checked={scope.mode === 'all'} onChange={() => onChange({ mode: 'all', accountIds: [] })} /> Todas las cuentas abiertas ({openAccounts.length})</label>
        <label className="check-field"><input type="radio" name="setup-account-scope" checked={scope.mode === 'selected'} onChange={() => onChange({ mode: 'selected', accountIds: [...scope.accountIds] })} /> Seleccionar cuentas</label>
      </div>
      {scope.mode === 'selected' ? (
        <div className="account-scope-options" role="group" aria-label="Cuentas incluidas en el análisis">
          {openAccounts.map((account) => (
            <label className="check-field" key={account.id}>
              <input type="checkbox" checked={scope.accountIds.includes(account.id)} onChange={(event) => {
                const checked = event.currentTarget.checked;
                onChange({
                  mode: 'selected',
                  accountIds: checked
                    ? [...scope.accountIds.filter((id) => id !== account.id), account.id]
                    : scope.accountIds.filter((id) => id !== account.id),
                });
              }} />
              {account.name}{account.currencyCode ? ' · ' + account.currencyCode : ' · Divisa desconocida'}
            </label>
          ))}
          {openAccounts.length === 0 ? <p className="muted-copy">No hay cuentas abiertas disponibles.</p> : null}
        </div>
      ) : null}
      {scope.mode === 'selected' && scope.accountIds.length === 0 ? <p className="setting-hint">Selecciona al menos una cuenta para evitar un ámbito vacío.</p> : null}
    </article>
  );
}

export function CurrencySetupStep({
  metadata, displayCurrency, onChange, headingRef,
}: {
  readonly metadata: SetupMetadata;
  readonly displayCurrency: string;
  readonly onChange: (value: string) => void;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <article className="panel settings-panel">
      <h2 ref={headingRef} tabIndex={-1}>Elige la moneda del resumen</h2>
      <label className="field-label">Moneda del resumen (por ejemplo, EUR)
        <input value={displayCurrency} onChange={(event) => onChange(event.currentTarget.value.toUpperCase())} maxLength={3} minLength={3} pattern="[A-Za-z]{3}" required autoComplete="off" />
      </label>
      <p className="setting-hint">Los importes se expresarán en la moneda elegida cuando exista un tipo de cambio disponible. Cada cuenta conserva su moneda original.</p>
      <details className="setup-details">
        <summary>Cómo se convierten los importes</summary>
        <p className="setting-hint">Divisa predeterminada del presupuesto: {metadata.actualDefaultCurrencyCode ?? 'desconocida'}. Las monedas sin identificar y las conversiones sin tipo de cambio se indican en el resumen. Los importes originales se conservan.</p>
      </details>
    </article>
  );
}

function displayDate(value: string | null): string {
  return value
    ? new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00.000Z'))
    : 'No observado en el periodo';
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

function SetupCoveragePreview({ coverage }: { readonly coverage: SetupCoverage }) {
  const latest = coverage.transactions.newestObservedDate;
  const unconverted = coverage.transactions.unconvertedCount;
  return (
    <>
      <div className="settings-metrics">
        <div><span>Cuentas incluidas</span><strong>{coverage.accounts.includedCount} de {coverage.accounts.openCount} abiertas</strong></div>
        <div><span>Movimientos encontrados</span><strong>{coverage.transactions.observedCount}</strong></div>
        <div><span>Último movimiento encontrado</span><strong>{displayDate(latest)}</strong></div>
      </div>
      {unconverted > 0 ? <p className="setup-note">
        <strong>Movimientos sin conversión: {unconverted}.</strong> No se incluyen en los importes del resumen.
      </p> : null}
      <p className="setup-note">La cobertura se calcula con los movimientos disponibles. Puede haber movimientos o extractos pendientes en este periodo.</p>
      <details className="setup-details setup-coverage-details">
        <summary>Ver detalle de los datos</summary>
        <div className="settings-metrics">
          <div><span>Cuentas cerradas</span><strong>{coverage.accounts.closedCount}</strong></div>
          <div><span>Movimientos sin categoría</span><strong>{coverage.transactions.uncategorizedCount}</strong></div>
          <div><span>Cuentas sin divisa conocida</span><strong>{coverage.accounts.unknownCurrencyCount}</strong></div>
          <div><span>Movimientos sin divisa conocida</span><strong>{coverage.transactions.unknownCurrencyCount}</strong></div>
          <div><span>Traspasos excluidos de los totales</span><strong>{coverage.transactions.excludedTransferCount}</strong></div>
          {coverage.transactions.excludedOpeningBalanceCount ? <div><span>Saldos iniciales (no son ingresos ni gastos)</span><strong>{coverage.transactions.excludedOpeningBalanceCount}</strong></div> : null}
          <div><span>Movimiento observado más antiguo</span><strong>{displayDate(coverage.transactions.oldestObservedDate)}</strong></div>
          <div><span>Antigüedad del último movimiento</span><strong>{displayAge(latest)}</strong></div>
          <div><span>Cuentas abiertas excluidas</span><strong>{coverage.accounts.excludedOpenCount}</strong></div>
          <div><span>Estado del periodo</span><strong>{coverage.period.temporalStatus === 'open' ? 'En curso' : 'Finalizado'}</strong></div>
          {unconverted === 0 ? <div><span>Movimientos sin conversión</span><strong>{unconverted}</strong></div> : null}
        </div>
      </details>
    </>
  );
}

export function CoverageSetupStep({
  historyMonths, onChange, coverage, loading, error, onRetry, headingRef,
}: {
  readonly historyMonths: HistoryMonths;
  readonly onChange: (value: HistoryMonths) => void;
  readonly coverage: SetupCoverage | null;
  readonly loading: boolean;
  readonly error: string;
  readonly onRetry: () => void;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <article className="panel settings-panel">
      <h2 ref={headingRef} tabIndex={-1}>Define el periodo que quieres analizar</h2>
      <label className="field-label">Historial que quieres analizar
        <select value={historyMonths} onChange={(event) => onChange(Number(event.currentTarget.value) as HistoryMonths)}>
          {([3, 6, 12, 24, 60] as const).map((months) => <option value={months} key={months}>{months} meses</option>)}
        </select>
      </label>
      {loading ? <p role="status" className="setting-hint">Consultando datos disponibles…</p> : null}
      {error ? <>
        <p role="alert" className="form-alert error">{error}</p>
        <p className="setting-hint">Puedes volver a consultar el mismo periodo o guardar la configuración y revisar los datos más adelante.</p>
        <button className="button secondary" type="button" onClick={() => { headingRef.current?.focus(); onRetry(); }}>Reintentar cobertura</button>
      </> : null}
      {coverage ? <SetupCoveragePreview coverage={coverage} /> : !loading && !error ? <p className="setting-hint">Aún no hay métricas de cobertura disponibles.</p> : null}
    </article>
  );
}
