import type { RefObject } from 'react';
import type {
  HistoryMonths, SetupAccount, SetupCoverage, SetupMetadata, SetupScope,
} from './setup-contracts.js';

export function BudgetSetupStep({
  metadata, headingRef,
}: {
  readonly metadata: SetupMetadata;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const syncTime = metadata.lastSuccessfulSyncAt && Number.isFinite(Date.parse(metadata.lastSuccessfulSyncAt))
    ? new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(metadata.lastSuccessfulSyncAt))
    : 'Todavía no hay una sincronización registrada en esta ejecución.';
  return (
    <article className="panel settings-panel">
      <h2 ref={headingRef} tabIndex={-1}>Tu presupuesto de Actual</h2>
      <p>Personal Budget lee el presupuesto local de Actual Budget para calcular tu resumen.</p>
      <p className="setup-boundary"><strong>Qué se guarda:</strong> solo las preferencias de análisis. Esta guía no modifica tus movimientos ni tu presupuesto, ni los envía a servicios de IA.</p>
      <div className="settings-metrics">
        <div><span>Presupuesto activo</span><strong>{metadata.activeBudgetName ?? (metadata.budgetNameAvailable ? 'Nombre no disponible' : 'No se pudo identificar')}</strong></div>
        <div><span>Divisa predeterminada de Actual</span><strong>{metadata.actualDefaultCurrencyCode ?? 'Desconocida'}</strong></div>
        <div><span>Versión del servidor</span><strong>{metadata.serverVersion ?? 'No disponible'}</strong></div>
        <div><span>Última sincronización local con Actual</span><strong>{syncTime}</strong></div>
      </div>
      <details className="setup-details">
        <summary>Qué significa la sincronización con Actual</summary>
        <p className="setting-hint">La sincronización indicada corresponde a la copia local de Actual con su servidor, ejecutada por Personal Budget. No es una sincronización bancaria ni inicia una descarga de movimientos bancarios. No se permite cambiar aquí el presupuesto activo.</p>
      <p className="setting-hint">No hay un registro histórico global de extractos o importaciones en esta aplicación; no se puede certificar qué periodos se importaron desde un banco.</p>
      </details>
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
      <h2 ref={headingRef} tabIndex={-1}>Elige las cuentas que participan</h2>
      <p>Esta elección filtra los análisis de Personal Budget. No oculta ni elimina cuentas y no modifica las cuentas de Actual.</p>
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
      <h2 ref={headingRef} tabIndex={-1}>Elige la divisa del análisis</h2>
      <label className="field-label">Divisa para el análisis (código ISO de tres letras)
        <input value={displayCurrency} onChange={(event) => onChange(event.currentTarget.value.toUpperCase())} maxLength={3} minLength={3} pattern="[A-Za-z]{3}" required autoComplete="off" />
      </label>
      <p className="setting-hint">La divisa predeterminada informada por Actual es {metadata.actualDefaultCurrencyCode ?? 'desconocida'}. Las divisas nativas conocidas de cada cuenta se conservan; los importes solo se convierten cuando existe una tasa aplicable. La configuración de presentación no reescribe los importes originales.</p>
      <p className="setting-hint">Las cuentas o movimientos sin divisa identificable y las conversiones sin tasa se muestran como limitaciones; no se interpretan como cero ni se suman entre divisas incompatibles.</p>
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
  const latest = coverage?.transactions.newestObservedDate ?? null;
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
            <div><span>Movimiento observado más reciente</span><strong>{displayDate(latest)}</strong></div>
            <div><span>Antigüedad del último movimiento</span><strong>{displayAge(latest)}</strong></div>
            <div><span>Cuentas abiertas excluidas</span><strong>{coverage.accounts.excludedOpenCount}</strong></div>
            <div><span>Estado del periodo</span><strong>{coverage.period.temporalStatus === 'open' ? 'En curso' : 'Finalizado'}</strong></div>
            <div><span>Cobertura histórica</span><strong>No verificada</strong></div>
          </div>
          <p className="setting-hint">Estas cifras describen los movimientos que Actual devuelve en el periodo y ámbito elegidos. Las fechas mínima y máxima no prueban que todos los días o extractos intermedios estén presentes; el periodo se considera de cobertura no verificada.</p>
        </>
      ) : !loading && !error ? <p className="setting-hint">Aún no hay métricas de cobertura disponibles.</p> : null}
      <p className="setting-hint">Observado: movimientos que Actual devuelve en esta consulta. Estimado: un cálculo derivado de esos datos y sus supuestos. Candidato: un patrón que aún requiere revisión. Desconocido: una divisa, conversión o antecedente que no se ha podido determinar.</p>
      <p className="setting-hint">Historial de extractos/importaciones: no registrado globalmente. La aplicación no puede confirmar qué importaciones históricas faltan.</p>
      <p className="setting-hint">El último sync local con Actual es distinto de la sincronización bancaria. Personal Budget no inicia la sincronización bancaria.</p>
    </article>
  );
}
