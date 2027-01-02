import { AdditionalBudget } from './AdditionalBudget.js';
import { InterfaceIcon } from './InterfaceIcon.js';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { hasModelObservation, settingsModelEvidence, settingsCapabilityRows, type ModelEvidence } from './settings-model-evidence.js';
import { advancedCapabilityLabels } from './provider-model-evidence.js';
import './settings-editorial.css';
import { BackupInventory } from './BackupInventory.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';

export interface AppPreferences {
  theme: 'system' | 'dark' | 'light';
  locale: 'es-ES' | 'en-GB';
}
interface ServiceState { label: string; detail: string; models?: ModelEvidence[]; statusLabel?: string; state: 'checking' | 'configured' | 'ok' | 'warning' | 'error' | 'disabled' | 'unverified' }
interface SettingsCenterProps {
  movementBudget: MovementBudgetSnapshot | null;
  preferences: AppPreferences;
  onSave: (preferences: AppPreferences) => void;
  onReset: () => void;
  saving: boolean;
  saveError: string;
  saveNotice: string;
  resetting: boolean;
  resetError: string;
  resetNotice: string;
  currency: string;
  budgetCurrency: string;
  accountCount: number;
  categoryCount: number;
  scopePanel: ReactNode;
  currencyPanel: ReactNode;
  currencySaving: boolean;
  scopeSaving: boolean;
}
async function readStatus(url: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(String((data.error as { message?: string } | undefined)?.message ?? 'El servicio no respondió correctamente.'));
  return data;
}
function statusIcon(state: ServiceState['state']): string {
  const labels = { ok: 'Disponible', configured: 'Configurado', warning: 'Sin configurar', error: 'No disponible', disabled: 'Desactivado', checking: 'Comprobando…', unverified: 'Sin comprobar' };
  return labels[state];
}

async function apiServiceState(): Promise<ServiceState> {
  try {
    const health = await readStatus('/health');
    if (health.status !== 'ok' || typeof health.service !== 'string' || !health.service.trim()) throw new Error('Estado de API sin verificar.');
    return { label: 'API local', detail: 'El backend responde en el equipo.', state: 'ok' };
  } catch {
    return { label: 'API local', detail: 'No se pudo comprobar la API local. Comprueba que la aplicación esté iniciada.', state: 'unverified' };
  }
}

async function budgetServiceState(): Promise<ServiceState> {
  try {
    const ready = await readStatus('/ready');
    if (ready.status === 'budget_selection_required') {
      return { label: 'Presupuesto local', detail: 'No hay un presupuesto activo. Elígelo en Presupuesto local activo.', state: 'warning', statusLabel: 'Seleccionar presupuesto' };
    }
    if (ready.status !== 'configured') throw new Error('Estado de presupuesto sin verificar.');
    return { label: 'Presupuesto local', detail: 'Hay un presupuesto configurado. Este diagnóstico verifica la configuración de la conexión.', state: 'ok' };
  } catch {
    return { label: 'Presupuesto local', detail: 'No se pudo comprobar la disponibilidad del presupuesto. Comprueba el servicio local y vuelve a intentar el diagnóstico.', state: 'unverified' };
  }
}

function taskModelSummary(assistant: Record<string, unknown>): string {
  const models = assistant.localTaskModels as Record<string, string> | undefined;
  if (!models) return '';
  const labels = { 'savings-planning': 'Ahorro', 'category-classification': 'Categorías', 'web-research': 'Investigación' };
  const assignments = Object.entries(labels).filter(([id]) => models[id]).map(([id, label]) => label + ' · ' + models[id]);
  return assignments.length ? ' Configuración por tarea: ' + assignments.join('; ') + '.' : '';
}

function withConsistentProviderState(state: ServiceState, provider?: Record<string, unknown>): ServiceState {
  if (provider?.configured !== false || (provider.status !== 'available' && provider.status !== 'configured')) return state;
  return { ...state, state: 'unverified', detail: 'La respuesta de estado es incoherente. Actualiza el diagnóstico.' };
}

function localAssistantState(assistant: Record<string, unknown>, ollama?: Record<string, unknown>): ServiceState {
  const localStatus = String(ollama?.status ?? assistant.status ?? 'unknown');
  const models = settingsModelEvidence('ollama', ollama);
  const label = 'Asistente local';
  if (localStatus === 'not_configured') return { label, detail: 'Falta configurar el modelo local.', state: 'warning', models };
  if (localStatus === 'disabled' || assistant.enabled !== true) {
    return { label, detail: 'Desactivado. La aplicación financiera funciona sin IA local.', state: 'disabled', models };
  }
  const available = localStatus === 'available';
  const unavailable = localStatus === 'model_missing' ? 'Ollama no detecta el modelo local configurado.' : 'No se pudo consultar la disponibilidad del modelo local.';
  const detection = hasModelObservation('ollama', ollama, false)
    ? 'Ollama detecta el modelo local. Esta comprobación no genera una respuesta.'
    : 'Ollama indica disponibilidad; no hay evidencia de detección comprobable.';
  return withConsistentProviderState({
    label, models,
    detail: (available ? detection : unavailable) + taskModelSummary(assistant),
    state: available ? 'ok' : 'error',
  }, ollama);
}

function openAiAssistantState(assistant: Record<string, unknown>, openai?: Record<string, unknown>): ServiceState {
  const status = String(openai?.status ?? 'not_configured');
  const limit = String(assistant.openAiRequestLimitPerMinute ?? 10);
  const models = settingsModelEvidence('openai', openai);
  const detail = status === 'available' && hasModelObservation('openai', openai)
    ? 'Se han recibido respuestas del proveedor en esta instancia. El diagnóstico no envía preguntas. Límite local: ' + limit + ' por minuto y 2 simultáneas.'
    : status === 'configured' || status === 'available'
      ? 'Consulta el estado de cada modelo; el diagnóstico no envía preguntas. Límite local: ' + limit + ' por minuto y 2 simultáneas.'
      : status === 'not_configured'
        ? 'Sin configurar. Añade OPENAI_API_KEY y al menos un modelo en OPENAI_MODEL u OPENAI_MODELS a .env; la clave permanece en backend.'
        : 'Configurado, pero no se pudo validar la conexión o el modelo.';
  return withConsistentProviderState({ label: 'OpenAI API', detail, models, state: status === 'available' ? 'ok' : status === 'configured' ? 'configured' : status === 'not_configured' ? 'warning' : 'error' }, openai);
}

async function assistantServiceStates(): Promise<ServiceState[]> {
  try {
    const assistant = await readStatus('/api/v1/assistant/status');
    const providers = Array.isArray(assistant.providers) ? assistant.providers as Array<Record<string, unknown>> : [];
    const ollama = providers.find((item) => item.id === 'ollama');
    const openai = providers.find((item) => item.id === 'openai');
    const compatible = providers.filter(item => String(item.id).startsWith('custom-')).map(item => withConsistentProviderState({
      label: String(item.label),
      models: settingsModelEvidence('compatible', item),
      state: item.status === 'available' ? 'ok' : item.status === 'configured' ? 'configured' : item.status === 'not_configured' ? 'warning' : 'error',
      detail: item.status === 'available' && hasModelObservation('compatible', item) ? 'Se han recibido respuestas del proveedor en esta instancia. El diagnóstico no envía preguntas.'
        : item.status === 'configured' || item.status === 'available' ? 'Consulta el estado de cada modelo; el diagnóstico no envía preguntas.'
          : 'Revisa la clave y la configuración del proveedor en el servidor.',
    }, item));
    return [localAssistantState(assistant, ollama), openAiAssistantState(assistant, openai), ...compatible];
  } catch {
    return [
      { label: 'Asistente local', detail: 'La aplicación no pudo consultar su estado. Puedes actualizar el diagnóstico.', state: 'unverified' },
      { label: 'OpenAI API', detail: 'La aplicación no pudo consultar su estado. Esto no confirma un fallo de la conexión externa.', state: 'unverified' },
    ];
  }
}

async function researchServiceState(): Promise<ServiceState> {
  const label = 'Búsqueda de fuentes públicas';
  try {
    const search = await readStatus('/api/v1/assistant/web-search/status');
    if (typeof search.enabled !== 'boolean') throw new Error('Estado de búsqueda sin verificar.');
    return search.enabled
      ? { label, detail: 'La búsqueda pública está habilitada. Solo se usa al autorizar un envío en el Asistente.', state: 'configured' }
      : { label, detail: 'La búsqueda externa no está habilitada.', state: 'disabled' };
  } catch {
    return { label, detail: 'No se pudo comprobar si la búsqueda está habilitada.', state: 'unverified' };
  }
}

async function collectServiceStates(): Promise<ServiceState[]> {
  const [api, budget, assistants, search] = await Promise.all([
    apiServiceState(), budgetServiceState(), assistantServiceStates(), researchServiceState(),
  ]);
  return [api, budget, ...assistants, search];
}

interface LocalBudgetOption { key: string; name: string; active: boolean }
function isLocalBudgetOption(option: unknown): option is LocalBudgetOption {
  if (typeof option !== 'object' || option === null) return false;
  const item = option as Partial<LocalBudgetOption>;
  return typeof item.key === 'string' && /^[a-f0-9]{64}$/u.test(item.key) &&
    typeof item.name === 'string' && item.name.length > 0 && typeof item.active === 'boolean';
}

function budgetOptions(payload: unknown): LocalBudgetOption[] {
  const value = typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? (payload as { data?: unknown }).data : undefined;
  if (!Array.isArray(value) || !value.every(isLocalBudgetOption) ||
      new Set(value.map(item => item.key)).size !== value.length || value.filter(item => item.active).length > 1) {
    throw new Error('No se pudo verificar la lista de presupuestos locales.');
  }
  return value;
}

function BudgetListStatus({ loading, listFailed, active }: {
  loading: boolean; listFailed: boolean; active: LocalBudgetOption | undefined;
}) {
  if (!loading && !listFailed) return <p className="setting-hint">Activo: <strong>{active?.name ?? 'Ninguno seleccionado'}</strong></p>;
  return <>
    <p role="status" className="muted-copy">{loading ? 'Consultando presupuestos locales…' : 'No se pudo comprobar el presupuesto activo.'}</p>
    {active ? <p className="setting-hint">Activo en la última consulta: <strong>{active.name}</strong></p> : null}
  </>;
}

function BudgetSwitcher({onListSettled, budget}: {budget: MovementBudgetSnapshot | null; onListSettled:(settled:boolean)=>void}) {
  const [budgets, setBudgets] = useState<LocalBudgetOption[]>([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState('');
  const [listFailed, setListFailed] = useState(false);
  const read = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (read.current) return;
    const controller = new AbortController();
    read.current = controller;
    onListSettled(false);
    setLoading(true);
    setError('');
    setListFailed(false);
    try {
      const response = await readStatus('/api/v1/budgets', controller.signal);
      if (controller.signal.aborted) return;
      const list = budgetOptions(response);
      setBudgets(list);
      setSelectedKey((previous) => list.some((item) => item.key === previous) ? previous : list.find((item) => item.active)?.key ?? '');
    } catch (caught) {
      if (controller.signal.aborted) return;
      setListFailed(true);
      setError(caught instanceof Error ? caught.message : 'No se pudieron consultar los presupuestos locales.');
    } finally {
      if (read.current === controller) { read.current = null; setLoading(false); onListSettled(true); }
    }
  }, [onListSettled]);

  useEffect(() => {
    void refresh();
    return () => { read.current?.abort(); read.current = null; };
  }, [refresh]);

  const active = budgets.find((item) => item.active);
  const listCurrent = !loading && !listFailed;
  const selectionDisabled = switching || !listCurrent;
  const canChange = Boolean(selectedKey) && !selectionDisabled && selectedKey !== active?.key;

  const changeBudget = async () => {
    if (!canChange || read.current) return;
    setSwitching(true);
    setError('');
    try {
      const response = await fetch('/api/v1/budgets/active', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ key: selectedKey }),
      });
      const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? 'No se pudo cambiar el presupuesto activo.');
      window.location.reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo cambiar el presupuesto activo.');
      setSwitching(false);
    }
  };

  return (
    <article className="panel settings-panel" aria-labelledby="budget-switcher-heading">
      <h3 id="budget-switcher-heading" tabIndex={-1}>Presupuesto local activo</h3>
      <p className="setting-hint">Cada presupuesto conserva su propia configuración. Cambiar de presupuesto vuelve a cargar la pantalla y descarta los cambios que no hayas guardado.</p>
      <details className="settings-disclosure">
        <summary>Qué ocurre al cambiar de presupuesto</summary>
        <p className="setting-hint">La aplicación se recarga tras confirmar el cambio de presupuesto. Si hay estado local de una versión anterior, se asigna una sola vez al primer presupuesto activado y no se replica.</p>
      </details>
      <BudgetListStatus loading={loading} listFailed={listFailed} active={active} />
      {listCurrent && !switching && budget && active?.key === budget.key ? <AdditionalBudget key={budget.movementContext} budget={budget} /> : null}
      {budgets.length > 0 ? (
          <label className="field-label">Presupuesto disponible
            <select value={selectedKey} onChange={(event) => setSelectedKey(event.currentTarget.value)} disabled={selectionDisabled}>
              <option value="">Elige un presupuesto local</option>
              {budgets.map((budget) => <option key={budget.key} value={budget.key}>{budget.name}{budget.active && listCurrent ? ' · Activo' : ''}</option>)}
            </select>
          </label>
      ) : null}
      <div className="button-row">
        <button className="button primary" type="button" disabled={!canChange} onClick={() => { void changeBudget(); }}>
          {switching ? 'Cambiando presupuesto…' : 'Cambiar presupuesto activo'}
        </button>
        <button className="button secondary" type="button" aria-disabled={switching || loading} onClick={() => { if (!switching) void refresh(); }}>Actualizar lista</button>
      </div>
      {listCurrent && budgets.length === 0 ? <p className="setting-hint">No hay presupuestos locales disponibles. Los presupuestos remotos no se muestran.</p> : null}
      {error ? <p role="alert" className="form-alert error">{error}</p> : null}
      {switching ? <p className="setting-hint" role="status">Activando presupuesto…</p> : null}
    </article>
  );
}

function AppearanceSettings({ preferences, onSave, saving, blocked, saveError, saveNotice }: {
  preferences: AppPreferences;
  onSave: (preferences: AppPreferences) => void;
  saving: boolean;
  blocked: boolean;
  saveError: string;
  saveNotice: string;
}) {
  const [draft, setDraft] = useState(preferences);
  const themeInput = useRef<HTMLSelectElement>(null);
  const dirty = draft.theme !== preferences.theme || draft.locale !== preferences.locale;
  useEffect(() => { setDraft(preferences); }, [preferences]);
  return (
    <article className="panel settings-panel" aria-labelledby="settings-appearance">
      <h3 id="settings-appearance" tabIndex={-1}>Apariencia y formato regional</h3>
      <p className="setting-hint">El tema y el formato se aplican al guardar. Tus datos financieros se mantienen intactos.</p>
      <form onSubmit={(event) => { event.preventDefault(); if (dirty && !blocked && !saving) onSave(draft); }}>
        <fieldset className="settings-fields" disabled={saving || blocked}>
          <legend className="sr-only">Preferencias de interfaz</legend>
          <label className="field-label">Tema
            <select ref={themeInput} value={draft.theme} onChange={(event) => setDraft({ ...draft, theme: event.currentTarget.value as AppPreferences['theme'] })}>
              <option value="system">Seguir el sistema</option><option value="light">Claro</option><option value="dark">Oscuro</option>
            </select>
          </label>
          <label className="field-label">Formato de fechas e importes
            <select value={draft.locale} onChange={(event) => setDraft({ ...draft, locale: event.currentTarget.value as AppPreferences['locale'] })}>
              <option value="es-ES">Español (España): 1.234,56 · 27/10/2026</option>
              <option value="en-GB">English (UK): 1,234.56 · 27/10/2026</option>
            </select>
          </label>
          <div className="button-row">
            <button className="button primary" type="submit" disabled={!dirty}>{saving ? 'Guardando…' : 'Guardar preferencias de interfaz'}</button>
            {dirty ? <button className="button secondary" type="button" onClick={() => { setDraft(preferences); themeInput.current?.focus(); }}>Descartar cambios de interfaz</button> : null}
          </div>
        </fieldset>
      </form>
      {dirty && saveError ? <p className="form-alert error" role="alert">{saveError}</p> : null}
      {!dirty && saveNotice ? <p className="form-alert success" role="status">{saveNotice}</p> : null}
    </article>
  );
}

function ServiceModelEvidence({ models, checking }: { models: readonly ModelEvidence[]; checking: boolean }) {
  const [expiryTick, setExpiryTick] = useState(0);
  useEffect(() => {
    if (checking) return;
    const now = Date.now();
    const expiries = models.flatMap(model => {
      const expiry = settingsCapabilityRows(model, now).nextExpiry;
      return expiry === null ? [] : [expiry];
    });
    if (!expiries.length) return;
    const timer = setTimeout(() => setExpiryTick(tick => tick + 1), Math.min(...expiries) - now);
    return () => clearTimeout(timer);
  }, [models, checking, expiryTick]);
  if (!models.length) return null;
  return <details className="settings-model-evidence">
    <summary>Estado de los modelos ({models.length})</summary>
    <dl>{models.map(model => {
      const { observed, declaredOnly } = settingsCapabilityRows(checking ? { ...model, capabilityObservations: [] } : model);
      return <div key={model.name}>
        <dt><bdi>{model.name}</bdi></dt><dd>{model.evidence}</dd>
        {observed.length ? <dd>Funciones observadas en una respuesta válida durante la última hora: {observed.map(key => advancedCapabilityLabels[key]).join(', ')}.</dd> : null}
        {declaredOnly.length ? <dd>Funciones declaradas (sin comprobación vigente): {declaredOnly.map(key => advancedCapabilityLabels[key]).join(', ')}.</dd> : null}
      </div>;
    })}</dl>
  </details>;
}

function ServiceDiagnostics() {
  const [services, setServices] = useState<ServiceState[]>([]);
  const [checking, setChecking] = useState(true);
  const refreshing = useRef(false);
  const refreshServices = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    setChecking(true);
    try {
      setServices(await collectServiceStates());
    } finally {
      refreshing.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => { void refreshServices(); }, [refreshServices]);
  const checkMessage = services.some((service) => service.state === 'unverified')
    ? 'No se pudo comprobar el estado de todos los servicios. Puedes volver a intentarlo sin enviar preguntas.'
    : 'Diagnóstico actualizado. «Configurado» no significa que se haya comprobado una consulta externa.';
  return (
    <article className="panel settings-panel settings-services" aria-labelledby="settings-services">
      <div className="panel-heading">
        <h3 id="settings-services" tabIndex={-1}>Estado de los servicios</h3>
        <button className="button secondary" type="button" aria-disabled={checking} onClick={() => { void refreshServices(); }}>Actualizar diagnóstico</button>
      </div>
      <p className="setting-hint">El diagnóstico consulta la aplicación local. No envía preguntas a proveedores externos ni muestra claves o rutas privadas.</p>
      <p className="setting-hint settings-diagnostic-note" aria-live="polite">
        {checking ? (services.length ? 'Comprobando los servicios… Mientras tanto, se muestran los estados anteriores.' : 'Comprobando los servicios…') : checkMessage}
      </p>
      <ul className="settings-service-list">
        {services.map((service) => (
          <li className="settings-service-row" key={service.label}>
            <span className={'settings-service-dot ' + service.state} aria-hidden="true" />
            <div>
              <strong>{service.label}</strong><small>{service.detail}</small>
              <ServiceModelEvidence models={service.models ?? []} checking={checking} />
            </div>
            <span className={'settings-service-state ' + service.state}>{service.statusLabel ?? statusIcon(service.state)}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

function SettingsNavigation() {
  const sections = [
    ['settings-appearance', 'Interfaz', 'appearance'],
    ['budget-switcher-heading', 'Presupuesto', '/budgets'],
    ['account-scope-heading', 'Cuentas del análisis', '/accounts'],
    ['settings-currency', 'Divisa', 'currency'],
    ['settings-services', 'Servicios', 'services'],
    ['settings-privacy', 'Privacidad', 'privacy'],
    ['settings-backup', 'Copias y recuperación', 'backup'],
  ] as const;
  return <nav className="settings-jump" aria-label="Secciones de configuración">
    {sections.map(([id, label, icon]) => (
      <a key={id} href={'#' + id} onClick={() => document.getElementById(id)?.focus()}>
        <InterfaceIcon name={icon} />{label}
      </a>
    ))}
  </nav>;
}

export function SettingsCenter(props: SettingsCenterProps) {
  const [budgetListSettled,setBudgetListSettled]=useState(false);
  const {
    onReset, saving, resetting, resetError, resetNotice, currency, budgetCurrency, accountCount, categoryCount,
    scopePanel, currencyPanel, currencySaving, scopeSaving,
  } = props;

  return (
    <section className="content-section settings-center" aria-labelledby="settings-center-heading">
      <h2 className="sr-only" id="settings-center-heading">Centro de configuración</h2>
      <SettingsNavigation />
      <div className="settings-grid">
        <AppearanceSettings preferences={props.preferences} onSave={props.onSave} saving={saving} blocked={resetting}
          saveError={props.saveError} saveNotice={props.saveNotice} />
        <BudgetSwitcher budget={props.movementBudget} onListSettled={setBudgetListSettled} />
      </div>
      {scopePanel}
      {currencyPanel}
      <ServiceDiagnostics />
      <article className="panel settings-panel">
        <h3>Estado de los datos financieros</h3>
        <dl className="settings-metrics">
          <div><dt>Cuentas consultadas</dt><dd>{accountCount}</dd></div>
          <div><dt>Categorías cargadas</dt><dd>{categoryCount}</dd></div>
          <div><dt>Divisa del presupuesto</dt><dd>{budgetCurrency}</dd></div>
          <div><dt>Divisa de análisis guardada</dt><dd>{currency}</dd></div>
        </dl>
        <p className="setting-hint">Las preferencias se guardan por separado de los movimientos del presupuesto.</p>
        <div className="settings-link-row">
          <a className="button secondary" href="/movements">Abrir Movimientos</a>
          <a className="button secondary" href="/reports">Abrir informes</a>
          <a className="button secondary" href="/setup">Revisar configuración inicial</a>
        </div>
      </article>
      <article className="panel settings-panel">
        <h3 id="settings-privacy" tabIndex={-1}>Qué guarda esta aplicación</h3>
        <ul className="privacy-list">
          <li>El tema, la divisa de análisis y el ámbito de cuentas se guardan en el equipo.</li>
          <li>Esta pantalla no envía datos a proveedores externos. El análisis financiero se realiza en local por defecto. En Asistente puedes revisar una selección de datos personales y autorizar un envío a un modelo externo.</li>
          <li>Aquí no se muestran ni editan contraseñas, claves de cifrado, identificadores privados del presupuesto ni archivos de configuración.</li>
        </ul>
        <div className="settings-link-row"><a className="button secondary" href="/assistant">Abrir Asistente</a></div>
      </article>
      <BackupInventory key={props.movementBudget?.movementContext ?? "unavailable"} budget={props.movementBudget} autoRefreshReady={budgetListSettled} />
      <article className="panel settings-panel settings-reset-panel">
        <h3>Restablecer preferencias de la aplicación</h3>
        <p className="setting-hint">Restablece el tema, el formato regional, la divisa de análisis y el ámbito global de cuentas. No borra movimientos, categorías, presupuestos, copias ni CSV descargados.</p>
        <button className="button danger" type="button" disabled={resetting || saving || currencySaving || scopeSaving} onClick={onReset}>
          {resetting ? 'Restableciendo…' : 'Restablecer preferencias locales'}
        </button>
        {resetError ? <p className="form-alert error" role="alert">{resetError}</p> : null}
        {resetNotice ? <p className="form-alert success" role="status">{resetNotice}</p> : null}
      </article>
    </section>
  );
}
