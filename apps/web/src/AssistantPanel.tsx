import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { formatMoney as sharedFormatMoney } from './finance-format.js';
import { WebResearchPanel } from './WebResearchPanel.js';

interface Summary {
  currency: string; startDate: string; endDate: string; incomeMinor: number; expenseMinor: number;
  savingsMinor: number; savingsRatePercent: number | null; transactionCount: number; excludedTransferCount: number;
  unconvertedTransactionCount: number; warnings: readonly string[];
  exchangeRatesUsed?: readonly { fromCurrency: string; toCurrency: string; rate: string; effectiveDate: string; source: string; inverseRate: boolean; transactionCount: number }[];
  expensesByCategory: readonly { categoryName: string; amountMinor: number; transactionCount: number }[];
}
interface Comparison { startDate: string; endDate: string; incomeMinor: number; expenseMinor: number; savingsMinor: number; }
type ProviderId = 'ollama' | 'openai';
interface ProviderStatus {
  id: ProviderId;
  label: string;
  status: 'available' | 'configured' | 'disabled' | 'not_configured' | 'model_missing' | 'unavailable';
  configured: boolean;
  model?: string;
  models: readonly { id: string; status: 'available' | 'configured' | 'model_missing' | 'unavailable'; capabilities: { textGeneration: boolean; streaming: boolean; structuredOutput: boolean; toolCalling: boolean }; capabilitySupport: { streaming: 'supported' | 'unsupported' | 'unverified'; structuredOutput: 'supported' | 'unsupported' | 'unverified'; toolCalling: 'supported' | 'unsupported' | 'unverified' } }[];
  capabilities: {
    textGeneration: boolean;
    streaming: boolean;
    structuredOutput: boolean;
    toolCalling: boolean;
  };
}
interface AssistantResponse {
  data?: {
    provider: ProviderId;
    model: string;
    answer: string;
    summary?: Summary;
    comparison?: Comparison;
    usage?: { inputTokens: number; outputTokens: number };
    context?: 'public-only';
  };
  error?: { code?: string; message?: string };
}
interface AssistantStatus {
  defaultProvider: null;
  selectionRequired: true;
  providers: readonly ProviderStatus[];
  enabled: boolean;
  status: string;
  model?: string;
  openAiRequestLimitPerMinute?: number;
  openAiMaxConcurrentRequests?: number;
}
function currentMonth(): string {
  const date = new Date();
  return String(date.getFullYear()).padStart(4, '0') + '-' + String(date.getMonth() + 1).padStart(2, '0');
}
function periodForMonth(month: string) {
  const parts = month.split('-');
  const year = Number(parts[0]); const monthNumber = Number(parts[1]);
  const endDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { startDate: month + '-01', endDate: month + '-' + String(endDay).padStart(2, '0') };
}
function previousMonth(month: string): string {
  const parts = month.split('-');
  const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 2, 1));
  return String(date.getUTCFullYear()).padStart(4, '0') + '-' + String(date.getUTCMonth() + 1).padStart(2, '0');
}
function money(value: number, currency: string): string { return sharedFormatMoney(value, currency); }
async function jsonResponse<T>(response: Response): Promise<T> {
  const payload = await response.json() as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(payload.error?.message || 'El proveedor seleccionado no está disponible.');
  return payload;
}
function providerStatusLabel(status: ProviderStatus['status'], provider?: ProviderId): string {
  if (status === 'available') return provider === 'openai' ? 'Verificado en esta sesión' : 'Disponible';
  if (status === 'configured') return 'Configurado';
  if (status === 'not_configured') return 'Sin configurar';
  if (status === 'model_missing') return 'Modelo no instalado';
  if (status === 'disabled') return 'Desactivado';
  return 'No disponible';
}
type ProviderModel = ProviderStatus['models'][number];

function providerIsReady(
  provider: ProviderId | '',
  selectedProvider: ProviderStatus | undefined,
  selectedModel: ProviderModel | undefined,
): boolean {
  if (provider === 'ollama') return selectedProvider?.status === 'available' && selectedModel?.status === 'available';
  return selectedProvider?.configured === true &&
    (selectedProvider.status === 'configured' || selectedProvider.status === 'available') &&
    (selectedModel?.status === 'configured' || selectedModel?.status === 'available');
}

function assistantRequestBody(
  provider: ProviderId,
  model: string,
  question: string,
  month: string,
): Record<string, unknown> {
  if (provider === 'openai') return { provider, model, publicDataConfirmed: true, question };
  const current = periodForMonth(month);
  const previous = periodForMonth(previousMonth(month));
  return {
    provider, model, question,
    startDate: current.startDate,
    endDate: current.endDate,
    previousStartDate: previous.startDate,
    previousEndDate: previous.endDate,
  };
}

function availabilityMessage(
  provider: ProviderId,
  selectedProvider: ProviderStatus | undefined,
  selectedModel: ProviderModel | undefined,
): string {
  if (selectedProvider?.status === 'not_configured') {
    return provider === 'openai'
      ? 'OpenAI no está configurado. Añade OPENAI_API_KEY y OPENAI_MODEL o OPENAI_MODELS en .env; nunca compartas la clave.'
      : 'Activa AI_ENABLED, configura OLLAMA_MODEL y arranca Ollama en el mismo entorno local.';
  }
  if (selectedModel?.status === 'model_missing') {
    return 'El modelo configurado no está instalado en Ollama. Descárgalo localmente o configura otro modelo.';
  }
  if (selectedModel?.status === 'configured') {
    return 'Configurado. La conexión se comprobará al enviar esta consulta; no se realiza ninguna llamada automática al abrir esta pantalla.';
  }
  return 'El proveedor no está disponible. Comprueba su configuración y vuelve a intentarlo.';
}

function ProviderSelector({
  status, provider, onChange, disabled,
}: {
  status: AssistantStatus | null;
  provider: ProviderId | '';
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <label className="field-label">Proveedor de IA
      <select value={provider} onChange={(event) => onChange(event.currentTarget.value)} disabled={disabled} required>
        <option value="">Selecciona un proveedor</option>
        {(status?.providers ?? []).map((item) => (
          <option key={item.id} value={item.id}>{item.label} · {providerStatusLabel(item.status, item.id)}</option>
        ))}
      </select>
    </label>
  );
}

function ModelSelector({
  provider, selectedProvider, model, onChange, busy,
}: {
  provider: ProviderId | '';
  selectedProvider: ProviderStatus | undefined;
  model: string;
  onChange: (value: string) => void;
  busy: boolean;
}) {
  if (!provider) return null;
  return (
    <label className="field-label">Modelo
      <select
        value={model}
        onChange={(event) => onChange(event.currentTarget.value)}
        disabled={busy || !selectedProvider || selectedProvider.models.length === 0}
        required
      >
        <option value="">Selecciona un modelo</option>
        {(selectedProvider?.models ?? []).map((item) => (
          <option key={item.id} value={item.id}>{item.id} · {providerStatusLabel(item.status, selectedProvider?.id)}</option>
        ))}
      </select>
    </label>
  );
}

function capabilityLabel(
  support: 'supported' | 'unsupported' | 'unverified',
  implemented: boolean,
): string {
  if (support === 'supported' && implemented) return 'disponible y verificada';
  if (support === 'unsupported' || !implemented) return 'no disponible en el adaptador';
  return 'sin verificar para este modelo';
}

function ModelCapabilities({ model }: { model: ProviderModel }) {
  return (
    <p className="section-footnote" aria-live="polite">
      Capacidades del modelo: texto {model.capabilities.textGeneration ? 'disponible' : 'no soportado'}; streaming {capabilityLabel(model.capabilitySupport.streaming, model.capabilities.streaming)}; salida estructurada {capabilityLabel(model.capabilitySupport.structuredOutput, model.capabilities.structuredOutput)}; herramientas {capabilityLabel(model.capabilitySupport.toolCalling, model.capabilities.toolCalling)}.
    </p>
  );
}

function OllamaGuidance({ month, onMonthChange }: { month: string; onMonthChange: (value: string) => void }) {
  return (
    <>
      <p className="setting-hint">Ollama procesa localmente los datos financieros mínimos calculados por el backend. No se envían a proveedores cloud.</p>
      <p className="section-footnote">El modelo local seleccionado no transmite contexto financiero a servicios cloud.</p>
      <label className="field-label">Mes a analizar
        <input type="month" value={month} onChange={(event) => onMonthChange(event.currentTarget.value)} required />
      </label>
    </>
  );
}

function OpenAiGuidance({
  model, status, confirmed, onConfirm,
}: {
  model: string;
  status: AssistantStatus | null;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
}) {
  return (
    <>
      <p className="setting-hint">OpenAI recibe tu pregunta y directrices internas fijas del asistente. Esta ruta no consulta Actual, movimientos, cuentas, informes, documentos ni estado del proyecto.</p>
      <p className="section-footnote">Destino: OpenAI (servicio cloud). Finalidad: explicación general. Contenido dinámico transmitido: el texto completo de la pregunta; también se envían instrucciones internas no financieras del backend. Clasificación de la pregunta: pública o sintética; confianza: entrada no confiable. No se adjunta contexto financiero.</p>
      <p className="section-footnote">Modelo cloud seleccionado: {model || 'pendiente'}.</p>
      <label className="field-label">
        <input type="checkbox" checked={confirmed} onChange={(event) => onConfirm(event.currentTarget.checked)} />
        Confirmo que la pregunta contiene únicamente información pública o sintética, sin datos personales, financieros, documentos ni información privada del proyecto.
      </label>
      <p className="section-footnote">
        La detección automática ayuda a bloquear identificadores y secretos, pero puede no detectar todos los datos sensibles. No pegues ingresos, gastos, deudas, cuentas, movimientos, justificantes ni credenciales.
        Límite local: {status?.openAiRequestLimitPerMinute ?? 10} consultas por minuto y {status?.openAiMaxConcurrentRequests ?? 2} simultáneas. El coste monetario depende de la tarifa del modelo y la cuenta API.
      </p>
    </>
  );
}

function ProviderGuidance(props: {
  provider: ProviderId | '';
  month: string;
  onMonthChange: (value: string) => void;
  model: string;
  status: AssistantStatus | null;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
}) {
  if (props.provider === 'ollama') {
    return <OllamaGuidance month={props.month} onMonthChange={props.onMonthChange} />;
  }
  if (props.provider === 'openai') {
    return <OpenAiGuidance model={props.model} status={props.status} confirmed={props.confirmed} onConfirm={props.onConfirm} />;
  }
  return null;
}

function AvailabilityNotice({
  provider, ready, selectedProvider, selectedModel,
}: {
  provider: ProviderId | '';
  ready: boolean;
  selectedProvider: ProviderStatus | undefined;
  selectedModel: ProviderModel | undefined;
}) {
  if (!provider || ready) return null;
  return <p className="form-alert" role="status">{availabilityMessage(provider, selectedProvider, selectedModel)}</p>;
}

function AssistantForm(props: {
  status: AssistantStatus | null;
  provider: ProviderId | '';
  selectedProvider: ProviderStatus | undefined;
  selectedModel: ProviderModel | undefined;
  model: string;
  month: string;
  question: string;
  publicDataConfirmed: boolean;
  busy: boolean;
  ready: boolean;
  error: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onProviderChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onMonthChange: (value: string) => void;
  onQuestionChange: (value: string) => void;
  onConfirm: (value: boolean) => void;
}) {
  return (
    <article className="panel assistant-panel">
      <p>Elige el proveedor para cada consulta. No hay proveedor predeterminado ni cambio automático a otro proveedor cuando uno falla.</p>
      <form onSubmit={props.onSubmit}>
        <ProviderSelector status={props.status} provider={props.provider} onChange={props.onProviderChange} disabled={props.busy || props.status === null} />
        <ModelSelector provider={props.provider} selectedProvider={props.selectedProvider} model={props.model} onChange={props.onModelChange} busy={props.busy} />
        {props.selectedModel ? <ModelCapabilities model={props.selectedModel} /> : null}
        <ProviderGuidance
          provider={props.provider} month={props.month} onMonthChange={props.onMonthChange}
          model={props.model} status={props.status} confirmed={props.publicDataConfirmed} onConfirm={props.onConfirm}
        />
        <label className="field-label">Pregunta
          <textarea value={props.question} onChange={(event) => props.onQuestionChange(event.currentTarget.value)} maxLength={2_000} rows={3} required />
        </label>
        <AvailabilityNotice provider={props.provider} ready={props.ready} selectedProvider={props.selectedProvider} selectedModel={props.selectedModel} />
        <button
          className="button primary"
          type="submit"
          disabled={props.busy || !props.provider || !props.model || !props.ready || props.question.trim().length === 0 || (props.provider === 'openai' && !props.publicDataConfirmed)}
        >
          {props.busy ? 'Consultando proveedor seleccionado…' : 'Consultar'}
        </button>
      </form>
      {props.error ? <p className="form-alert error" role="alert">{props.error}</p> : null}
    </article>
  );
}

function FinancialSummary({ summary, comparison, currency }: {
  summary: Summary;
  comparison: Comparison | undefined;
  currency: string;
}) {
  return (
    <>
      <div className="stats-grid">
        <article className="panel"><p className="eyebrow">INGRESOS · CALCULADO</p><strong>{money(summary.incomeMinor, summary.currency || currency)}</strong><p className="section-footnote">{summary.startDate} — {summary.endDate}</p></article>
        <article className="panel"><p className="eyebrow">GASTOS · CALCULADO</p><strong>{money(summary.expenseMinor, summary.currency || currency)}</strong><p className="section-footnote">{summary.transactionCount - summary.unconvertedTransactionCount} movimientos consolidados; {summary.unconvertedTransactionCount} sin conversión; traspasos excluidos: {summary.excludedTransferCount}</p></article>
        <article className="panel"><p className="eyebrow">AHORRO NETO · CALCULADO</p><strong>{money(summary.savingsMinor, summary.currency || currency)}</strong><p className="section-footnote">{summary.savingsRatePercent === null ? 'Tasa no aplicable' : summary.savingsRatePercent.toFixed(1) + ' %'}</p></article>
      </div>
      {summary.warnings.length > 0 ? <article className="panel"><h3>Limitaciones del análisis</h3><ul className="warning-list">{summary.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></article> : null}
      {summary.exchangeRatesUsed?.length ? (
        <article className="panel"><h3>Tipos de cambio utilizados</h3><div className="comparison-rows">
          {summary.exchangeRatesUsed.map((rate) => (
            <div className="comparison-row" key={[rate.fromCurrency, rate.toCurrency, rate.effectiveDate, rate.source, rate.inverseRate].join('|')}>
              <div><span>{rate.fromCurrency} → {rate.toCurrency}</span><strong>{rate.rate}{rate.inverseRate ? ' (tasa inversa)' : ''}</strong></div>
              <div className="comparison-meta"><span>Aplicable desde {rate.effectiveDate} · fuente: {rate.source}</span><span>{rate.transactionCount} movimientos</span></div>
            </div>
          ))}
        </div></article>
      ) : null}
      {comparison ? (
        <article className="panel"><h3>Comparación con el periodo anterior</h3>
          <p>Gasto anterior: {money(comparison.expenseMinor, summary.currency || currency)} · Periodo {comparison.startDate} — {comparison.endDate}</p>
          <p>La comparación usa los mismos cálculos deterministas y la misma divisa.</p>
        </article>
      ) : null}
    </>
  );
}

function AssistantAnswer({ answer }: { answer: NonNullable<AssistantResponse['data']> }) {
  return (
    <article className="panel">
      <h3>{answer.provider === 'openai' ? 'Respuesta de OpenAI' : 'Explicación local'}</h3>
      <p>{answer.answer}</p>
      <p className="section-footnote">
        {answer.provider === 'openai'
          ? 'La pregunta pública confirmada y las instrucciones internas del asistente se enviaron a OpenAI; no se adjuntó contexto financiero ni documentos.'
          : 'Las cifras proceden de finance-core. La respuesta local es cualitativa y se muestra separada de los importes calculados.'}
      </p>
      {answer.usage ? <p className="section-footnote">Uso informado por el proveedor: {answer.usage.inputTokens} tokens de entrada y {answer.usage.outputTokens} de salida. No es una estimación de coste.</p> : null}
    </article>
  );
}

function CategoryBreakdown({ summary, currency }: { summary: Summary; currency: string }) {
  return (
    <article className="panel"><h3>Gastos por categoría</h3>
      {summary.expensesByCategory.length ? (
        <div className="comparison-rows">
          {summary.expensesByCategory.slice(0, 10).map((item) => (
            <div className="comparison-row" key={item.categoryName}>
              <div><span>{item.categoryName}</span><strong>{money(item.amountMinor, summary.currency || currency)}</strong></div>
              <div className="comparison-meta"><span>{item.transactionCount} movimientos</span></div>
            </div>
          ))}
        </div>
      ) : <p>No hay gastos categorizados para el periodo.</p>}
    </article>
  );
}

function AssistantResults({ answer, currency }: { answer: AssistantResponse['data'] | null; currency: string }) {
  const summary = answer?.summary;
  return (
    <>
      {summary ? <FinancialSummary summary={summary} comparison={answer?.comparison} currency={currency} /> : null}
      {answer ? <AssistantAnswer answer={answer} /> : null}
      {summary ? <CategoryBreakdown summary={summary} currency={currency} /> : null}
    </>
  );
}

export function AssistantPanel({ currency }: { currency: string }) {
  const [month, setMonth] = useState(currentMonth);
  const [question, setQuestion] = useState('');
  const [provider, setProvider] = useState<ProviderId | ''>('');
  const [model, setModel] = useState('');
  const [publicDataConfirmed, setPublicDataConfirmed] = useState(false);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [answer, setAnswer] = useState<AssistantResponse['data'] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/assistant/status', { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(jsonResponse<AssistantStatus>)
      .then(setStatus)
      .catch(() => {
        if (!controller.signal.aborted) {
          setStatus({ defaultProvider: null, selectionRequired: true, providers: [], enabled: false, status: 'unavailable' });
        }
      });
    return () => controller.abort();
  }, []);

  const selectedProvider = useMemo(() => status?.providers?.find((item) => item.id === provider), [provider, status]);
  const selectedModel = selectedProvider?.models.find((item) => item.id === model);
  const ready = providerIsReady(provider, selectedProvider, selectedModel);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !ready || question.trim().length === 0 || !provider || !model) return;
    if (provider === 'openai' && !publicDataConfirmed) return;
    setBusy(true);
    setError('');
    setAnswer(null);
    try {
      const body = assistantRequestBody(provider, model, question.trim(), month);
      const response = await fetch('/api/v1/assistant/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await jsonResponse<AssistantResponse>(response);
      if (!payload.data) throw new Error('El proveedor no devolvió una respuesta válida.');
      setAnswer(payload.data);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo completar la consulta.');
    } finally {
      setBusy(false);
    }
  }

  function changeProvider(value: string) {
    setProvider(value === 'ollama' || value === 'openai' ? value : '');
    setModel('');
    setPublicDataConfirmed(false);
    setAnswer(null);
    setError('');
  }

  function changeModel(value: string) {
    setModel(value);
    setAnswer(null);
    setError('');
  }

  return (
    <section className="content-section" aria-labelledby="assistant-heading">
      <div className="section-heading">
        <div><p className="eyebrow">IA MULTIPROVEEDOR · SELECCIÓN EXPLÍCITA</p><h2 id="assistant-heading">Asistente financiero</h2></div>
        <span className="date-badge">{provider ? (selectedProvider ? providerStatusLabel(selectedProvider.status, provider) : 'Consultando proveedor') : 'Sin proveedor seleccionado'}</span>
      </div>
      <AssistantForm
        status={status} provider={provider} selectedProvider={selectedProvider} selectedModel={selectedModel}
        model={model} month={month} question={question} publicDataConfirmed={publicDataConfirmed}
        busy={busy} ready={ready} error={error} onSubmit={submit}
        onProviderChange={changeProvider} onModelChange={changeModel}
        onMonthChange={setMonth} onQuestionChange={setQuestion} onConfirm={setPublicDataConfirmed}
      />
      <AssistantResults answer={answer} currency={currency} />
      <WebResearchPanel />
    </section>
  );
}
