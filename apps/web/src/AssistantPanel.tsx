import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { formatCivilDate, formatMoney as sharedFormatMoney } from './finance-format.js';
import { localToday, spendingPeriods } from './assistant-spending.js';
import { EmptyState } from './AsyncStates.js';
import { AssistantLocalTasks } from './AssistantLocalTasks.js';
import { ExternalSendPreview } from './ExternalSendPreview.js';
import { WebResearchPanel } from './WebResearchPanel.js';
import './assistant-editorial.css';

interface Summary {
  currency: string; startDate: string; endDate: string; incomeMinor: number; expenseMinor: number;
  savingsMinor: number; savingsRatePercent: number | null; transactionCount: number; excludedTransferCount: number;
  unconvertedTransactionCount: number; warnings: readonly string[];
  exchangeRatesUsed?: readonly { fromCurrency: string; toCurrency: string; rate: string; effectiveDate: string; source: string; inverseRate: boolean; transactionCount: number }[];
  expensesByCategory: readonly { categoryName: string; amountMinor: number; transactionCount: number }[];
}
interface Comparison { currency?: string; startDate: string; endDate: string; incomeMinor: number; expenseMinor: number; savingsMinor: number; }
type ComparisonUnavailable = 'no-activity' | 'missing-conversions';
const comparisonLimits: Record<ComparisonUnavailable, string> = {
  'no-activity': 'Al menos uno de los periodos no tiene ingresos o gastos registrados. Eso no significa que el gasto fuera cero.',
  'missing-conversions': 'Hay movimientos sin convertir en al menos uno de los periodos. No se comparan importes incompletos.',
};
type ProviderId = 'ollama' | 'openai';
type Drafts = Record<'local' | 'external', string>;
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
    comparisonUnavailable?: ComparisonUnavailable;
    accountScope?: { label: string };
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
function money(value: number, currency: string): string { return sharedFormatMoney(value, currency); }
async function jsonResponse<T>(response: Response, explainError?: (code: string | undefined) => string | undefined): Promise<T> {
  const payload = await response.json() as T & { error?: { code?: string; message?: string } };
  if (!response.ok) throw new Error(explainError?.(payload.error?.code) || payload.error?.message || 'El proveedor seleccionado no está disponible.');
  return payload;
}
async function requestAssistant(body: Record<string, unknown>, provider: ProviderId, signal?: AbortSignal) {
  const response = await fetch('/api/v1/assistant/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  const payload = await jsonResponse<AssistantResponse>(response, (code) =>
    provider === 'ollama' && response.status === 503 && code === 'AI_UNAVAILABLE'
      ? 'Ollama no pudo responder. Comprueba que Ollama está en ejecución y que el modelo elegido está instalado. Luego pulsa «Consultar en local». Tu pregunta sigue en el formulario.'
      : undefined);
  if (!payload.data || payload.data.provider !== provider) throw new Error('El proveedor no devolvió una respuesta válida.');
  return payload.data;
}

function providerStatusLabel(status: ProviderStatus['status'], provider?: ProviderId): string {
  if (status === 'available') return provider === 'openai' ? 'Verificado en esta instancia' : 'Disponible';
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
  periods: ReturnType<typeof spendingPeriods>,
): Record<string, unknown> | null {
  if (provider === 'openai') return { provider, model, publicDataConfirmed: true, question };
  if (!periods) return null;
  const { current, previous } = periods;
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

function textCapabilityLabel(provider: ProviderStatus, model: ProviderModel): string {
  if (!model.capabilities.textGeneration) return 'La integración no admite texto.';
  const support = 'La integración admite texto.';
  if (!provider.configured) return support + ' El proveedor no está configurado o está desactivado.';
  switch (model.status) {
    case 'available':
      return support + (provider.id === 'openai' ? ' El modelo ya respondió desde esta instancia de Personal Budget.'
        : ' El modelo está instalado; detectarlo no verifica que pueda responder.');
    case 'configured': return support + ' La generación se comprueba al consultar.';
    default: return support + ' El modelo no está disponible.';
  }
}

function ModelCapabilities({ provider, model }: { provider: ProviderStatus; model: ProviderModel }) {
  return (
    <details className="assistant-model-details">
      <summary>Capacidades del modelo</summary>
      <p className="section-footnote">{textCapabilityLabel(provider, model)}</p>
      <p className="section-footnote">Streaming {capabilityLabel(model.capabilitySupport.streaming, model.capabilities.streaming)}; salida estructurada {capabilityLabel(model.capabilitySupport.structuredOutput, model.capabilities.structuredOutput)}; herramientas {capabilityLabel(model.capabilitySupport.toolCalling, model.capabilities.toolCalling)}.</p>
    </details>
  );
}

function OllamaGuidance({ month, today, periods, onMonthChange }: {
  month: string; today: string; periods: ReturnType<typeof spendingPeriods>; onMonthChange: (value: string) => void;
}) {
  const cutoff = periods && month === today.slice(0, 7) ? Number(periods.current.endDate.slice(8)) : null;
  return (
    <>
      <p className="assistant-privacy-note">La consulta usa en local solo los datos financieros necesarios de las <a href="#account-scope-heading" onClick={() => document.getElementById('account-scope-heading')?.focus()}>cuentas del análisis</a>. No se envían a proveedores externos.</p>
      <label className="field-label">Mes a analizar
        <input type="month" min="1000-02" max={today.slice(0, 7)} aria-describedby="assistant-local-month-help" value={month} onChange={(event) => onMonthChange(event.currentTarget.value)} required />
      </label>
      <p className="assistant-question-hint" id="assistant-local-month-help">{cutoff
        ? 'Mes en curso: se comparan los mismos días en ambos meses, hasta el ' + cutoff + '.'
        : 'Elige el mes en curso o un mes anterior. Los meses cerrados se comparan completos.'}</p>
    </>
  );
}

function OpenAiGuidance({
  model, question, status, confirmed, onConfirm,
}: {
  model: string;
  question: string;
  status: AssistantStatus | null;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
}) {
  return (
    <>
      <ExternalSendPreview
        destination="OpenAI"
        purpose={'Responder una pregunta general con el modelo ' + (model || 'que selecciones') + '.'}
        text={question}
        additionalData="El modelo elegido y las instrucciones fijas del asistente. OpenAI es un servicio externo."
        localOnly="Esta consulta no lee ni adjunta cuentas, movimientos, informes, documentos ni estado del proyecto."
        caution="Usa solo información pública o sintética. La detección automática puede pasar por alto datos sensibles; no pegues datos personales, financieros ni credenciales."
      >
        <p id="assistant-openai-cost" className="section-footnote"><strong>Coste:</strong> OpenAI factura la API por separado de tu suscripción de ChatGPT. Personal Budget no estima el precio de esta consulta.</p>
        <label className="field-label inline-field">
          <input type="checkbox" checked={confirmed} aria-describedby="assistant-openai-cost" onChange={(event) => onConfirm(event.currentTarget.checked)} />
          Confirmo que este texto es público o sintético y autorizo su envío a OpenAI.
        </label>
      </ExternalSendPreview>
      <details className="assistant-model-details">
        <summary>Límites de consulta</summary>
        <p className="section-footnote">Límite local: {status?.openAiRequestLimitPerMinute ?? 10} consultas por minuto y {status?.openAiMaxConcurrentRequests ?? 2} simultáneas.</p>
      </details>
    </>
  );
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

function ProviderAvailability({ status, error, onRetry }: {
  status: AssistantStatus | null;
  error: string;
  onRetry: () => void;
}) {
  if (error) return <div className="notice notice-error" role="alert">
    <div><strong>No se pudo consultar la disponibilidad de los proveedores</strong><p>{error}</p></div>
    <button className="button secondary" type="button" onClick={onRetry}>Reintentar proveedores</button>
  </div>;
  if (!status) return <p className="muted-copy" role="status">Comprobando proveedores…</p>;
  if (!status.providers?.length) return <p className="muted-copy">No hay proveedores configurados. Revisa la configuración para habilitar las consultas.</p>;
  return null;
}

function canSend({ busy, provider, model, ready, question, periods, publicDataConfirmed }: {
  busy: boolean;
  provider: ProviderId | '';
  model: string;
  ready: boolean;
  question: string;
  periods: ReturnType<typeof spendingPeriods>;
  publicDataConfirmed: boolean;
}): boolean {
  if (busy || !provider || !model || !ready || !question.trim()) return false;
  return provider === 'openai' ? publicDataConfirmed : periods !== null;
}

function AssistantForm(props: {
  status: AssistantStatus | null;
  provider: ProviderId | '';
  selectedProvider: ProviderStatus | undefined;
  selectedModel: ProviderModel | undefined;
  model: string;
  month: string;
  today: string;
  periods: ReturnType<typeof spendingPeriods>;
  question: string;
  publicDataConfirmed: boolean;
  busy: boolean;
  ready: boolean;
  error: string;
  statusError: string;
  localScopeChanged: boolean;
  onRetry: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onProviderChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onMonthChange: (value: string) => void;
  onQuestionChange: (value: string) => void;
  onConfirm: (value: boolean) => void;
}) {
  return (
    <article className="panel assistant-panel assistant-composer">
      <h3 id="assistant-consultation" tabIndex={-1}>Preparar una consulta</h3>
      <p>Elige el proveedor y el modelo. Si uno falla, la app no envía la consulta a otro.</p>
      <ProviderAvailability status={props.status} error={props.statusError} onRetry={props.onRetry} />
      <form onSubmit={props.onSubmit}>
        <fieldset className="assistant-fields" disabled={props.busy}>
          <legend className="sr-only">Datos de la consulta</legend>
          <div className="assistant-provider-fields">
            <ProviderSelector status={props.status} provider={props.provider} onChange={props.onProviderChange} disabled={props.status === null} />
            <ModelSelector provider={props.provider} selectedProvider={props.selectedProvider} model={props.model} onChange={props.onModelChange} busy={props.busy} />
          </div>
          {props.provider === 'openai' ? <p className="assistant-privacy-note">Consulta externa para preguntas públicas. El borrador local no se copia en este campo.</p> : null}
          {props.selectedModel && props.selectedProvider ? <ModelCapabilities provider={props.selectedProvider} model={props.selectedModel} /> : null}
          {props.provider === 'ollama' ? <OllamaGuidance month={props.month} today={props.today} periods={props.periods} onMonthChange={props.onMonthChange} /> : null}
          <label className="field-label">Pregunta
            <textarea value={props.question} onChange={(event) => props.onQuestionChange(event.currentTarget.value)}
              aria-describedby="assistant-question-hint" maxLength={2_000} rows={3} required />
          </label>
          <p id="assistant-question-hint" className="assistant-question-hint">Hasta 2.000 caracteres. No incluyas contraseñas ni claves.</p>
          {props.provider === 'openai' ? (
            <OpenAiGuidance model={props.model} question={props.question} status={props.status} confirmed={props.publicDataConfirmed} onConfirm={props.onConfirm} />
          ) : null}
          <AvailabilityNotice provider={props.provider} ready={props.ready} selectedProvider={props.selectedProvider} selectedModel={props.selectedModel} />
          <button
            className="button primary"
            type="submit"
            disabled={!canSend(props)}
          >
            {props.busy ? 'Consultando…' : props.provider === 'openai' ? 'Enviar consulta a OpenAI' : 'Consultar en local'}
          </button>
        </fieldset>
      </form>
      {props.provider === 'ollama' && props.localScopeChanged ? <p className="form-alert" role="status">Cambió el ámbito del análisis. Vuelve a consultar en local para ver las cifras vigentes.</p> : null}
      {props.busy ? <p className="muted-copy" role="status">Esperando la respuesta del proveedor elegido…</p> : null}
      {props.error ? <p className="form-alert error" role="alert">{props.error}</p> : null}
    </article>
  );
}

function consolidatedCount(summary: Summary): number {
  return summary.transactionCount - summary.unconvertedTransactionCount;
}

function PrimaryAmounts({ summary, currency }: { summary: Summary; currency: string }) {
  const hasMissingConversions = summary.unconvertedTransactionCount > 0;
  const recovery = <a className="button secondary" href="/settings#settings-currency">Revisar divisas y conversiones</a>;

  if (summary.transactionCount === 0) {
    return <EmptyState title="No hay ingresos ni gastos registrados"
      body="No hay movimientos de ingresos o gastos en el periodo y las cuentas del análisis. Eso no confirma que los importes fueran cero." />;
  }
  if (consolidatedCount(summary) === 0) {
    return <EmptyState title="No hay importes consolidados"
      body="No se pudo convertir ningún movimiento a la divisa del análisis, por lo que no se muestran importes."
      action={recovery} />;
  }

  return <>
    {hasMissingConversions ? <p className="assistant-privacy-note"><strong>Importes parciales</strong>. Solo incluyen los movimientos que se pudieron convertir a la divisa del análisis.</p> : null}
    <dl className="assistant-stats">
      <div><dt>Ingresos</dt><dd>{money(summary.incomeMinor, currency)}</dd></div>
      <div><dt>Gastos</dt><dd>{money(summary.expenseMinor, currency)}</dd></div>
      <div><dt>Ahorro neto</dt><dd>{money(summary.savingsMinor, currency)}</dd>
        <dd>{summary.savingsRatePercent === null ? 'Tasa no aplicable' : new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(summary.savingsRatePercent) + ' % de ahorro'}</dd></div>
    </dl>
    {hasMissingConversions ? <p>{recovery}</p> : null}
  </>;
}

function FinancialSummary({ summary, comparison, comparisonUnavailable, currency, scope }: {
  summary: Summary;
  comparison: Comparison | undefined;
  comparisonUnavailable: ComparisonUnavailable | undefined;
  currency: string;
  scope: string | undefined;
}) {
  const previousCurrency = comparison?.currency || summary.currency || currency;
  const canCompare = previousCurrency === (summary.currency || currency);
  return (
    <>
      <section className="panel assistant-financial" aria-labelledby="assistant-financial-heading">
        <h3 id="assistant-financial-heading" tabIndex={-1}>Importes calculados por la aplicación</h3>
        <p className="assistant-financial-period">{formatCivilDate(summary.startDate)} a {formatCivilDate(summary.endDate)} · {summary.currency || currency}{scope ? ' · ' + scope : ''}</p>
        <PrimaryAmounts summary={summary} currency={summary.currency || currency} />
        <p className="section-footnote">{consolidatedCount(summary)} movimientos consolidados; {summary.unconvertedTransactionCount} sin conversión; {summary.excludedTransferCount} traspasos excluidos.</p>
      </section>
      {summary.warnings.length > 0 ? <article className="panel"><h3>Limitaciones del análisis</h3><ul className="warning-list">{summary.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></article> : null}
      {summary.exchangeRatesUsed?.length ? (
        <details className="panel"><summary>Tipos de cambio utilizados</summary><div className="comparison-rows">
          {summary.exchangeRatesUsed.map((rate) => (
            <div className="comparison-row" key={[rate.fromCurrency, rate.toCurrency, rate.effectiveDate, rate.source, rate.inverseRate].join('|')}>
              <div><span>{rate.fromCurrency} → {rate.toCurrency}</span><strong>{rate.rate}{rate.inverseRate ? ' (tasa inversa)' : ''}</strong></div>
              <div className="comparison-meta"><span>Aplicable desde {rate.effectiveDate} · fuente: {rate.source}</span><span>{rate.transactionCount} movimientos</span></div>
            </div>
          ))}
        </div></details>
      ) : null}
      {comparisonUnavailable ? (
        <article className="panel"><EmptyState title="No se pueden comparar los periodos" body={comparisonLimits[comparisonUnavailable]} /></article>
      ) : comparison ? (
        <article className="panel"><h3>Comparación con el periodo anterior</h3>
          <p>Gasto anterior: {money(comparison.expenseMinor, previousCurrency)} · {formatCivilDate(comparison.startDate)} a {formatCivilDate(comparison.endDate)}</p>
          <p>{canCompare ? 'La aplicación usa el mismo cálculo y la misma divisa en ambos periodos.' : 'Los importes tienen divisas distintas; no se comparan directamente.'}</p>
        </article>
      ) : null}
    </>
  );
}

function AssistantAnswer({ answer, headingRef }: { answer: NonNullable<AssistantResponse['data']>; headingRef: RefObject<HTMLHeadingElement | null> }) {
  return (
    <article className="panel assistant-answer">
      <h3 ref={headingRef} id="assistant-answer-heading" tabIndex={-1}>{answer.provider === 'openai' ? 'Respuesta de OpenAI' : 'Explicación local'}</h3>
      <p className="assistant-answer-text">{answer.answer}</p>
      <p className="section-footnote">Modelo que respondió: {answer.model}.</p>
      <p className="section-footnote">
        {answer.provider === 'openai'
          ? 'La pregunta pública confirmada y las instrucciones internas del asistente se enviaron a OpenAI; no se adjuntó contexto financiero ni documentos.'
          : 'La respuesta explica los datos, pero no sustituye a los importes calculados que se muestran en esta consulta.'}
      </p>
      {answer.summary ? <p className="assistant-result-link"><a href="#assistant-financial-heading"
        onClick={() => document.getElementById('assistant-financial-heading')?.focus()}>Ver importes calculados</a></p> : null}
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

function AssistantResults({ answer, currency, headingRef }: { answer: AssistantResponse['data'] | null; currency: string; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const summary = answer?.summary;
  return (
    <>
      {answer ? <AssistantAnswer answer={answer} headingRef={headingRef} /> : null}
      {summary ? <FinancialSummary summary={summary} comparison={answer?.comparison}
        comparisonUnavailable={answer?.comparisonUnavailable} currency={currency} scope={answer?.accountScope?.label} /> : null}
      {summary && consolidatedCount(summary) > 0 ? <CategoryBreakdown summary={summary} currency={currency} /> : null}
    </>
  );
}

export function AssistantPanel({ currency, scopeRevision }: { currency: string; scopeRevision: number }) {
  const today = localToday();
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const periods = spendingPeriods(month, today);
  const [drafts, setDrafts] = useState<Drafts>({ local: '', external: '' });
  const [provider, setProvider] = useState<ProviderId | ''>('');
  const [model, setModel] = useState('');
  const [publicDataConfirmed, setPublicDataConfirmed] = useState(false);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [statusRevision, setStatusRevision] = useState(0);
  const [result, setResult] = useState<{ data: NonNullable<AssistantResponse['data']>; revision: number | null } | null>(null);
  const [localScopeChanged, setLocalScopeChanged] = useState(false);
  const staleResult = result?.revision != null && result.revision !== scopeRevision;
  const answer = staleResult ? null : result?.data ?? null;
  const localRequest = useRef<{ revision: number; controller: AbortController } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const answerHeading = useRef<HTMLHeadingElement>(null);
  const shouldFocus = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/assistant/status', { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(jsonResponse<AssistantStatus>)
      .then((value) => { if (!controller.signal.aborted) setStatus(value); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setStatusError(cause instanceof Error ? cause.message : 'Vuelve a intentarlo.');
      });
    return () => controller.abort();
  }, [statusRevision]);

  useLayoutEffect(() => {
    const active = localRequest.current;
    const staleRequest = active && active.revision !== scopeRevision;
    if (staleRequest) {
      localRequest.current = null;
      active.controller.abort();
      setBusy(false);
    }
    if (!staleRequest && !staleResult) return;
    if (staleResult) setResult(null);
    shouldFocus.current = false;
    setError('');
    setLocalScopeChanged(true);
  }, [scopeRevision, staleResult]);
  useEffect(() => () => localRequest.current?.controller.abort(), []);

  useEffect(() => {
    if (!answer || !shouldFocus.current) return;
    shouldFocus.current = false;
    answerHeading.current?.focus();
  }, [answer]);

  const selectedProvider = useMemo(() => status?.providers?.find((item) => item.id === provider), [provider, status]);
  const selectedModel = selectedProvider?.models.find((item) => item.id === model);
  const ready = providerIsReady(provider, selectedProvider, selectedModel);
  const draftKey = provider === 'openai' ? 'external' : 'local';
  const question = drafts[draftKey];

  function retryProviders() {
    setStatus(null); setStatusError(''); setPublicDataConfirmed(false);
    setStatusRevision((value) => value + 1);
  }

  function changeQuestion(value: string) {
    setDrafts((previous) => ({ ...previous, [draftKey]: value }));
    setPublicDataConfirmed(false);
    setResult(null);
    setError('');
  }

  function changeMonth(value: string) {
    setMonth(value);
    setResult(null);
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selectedPeriods = spendingPeriods(month, localToday());
    if (!provider || !canSend({ busy, provider, model, ready, question, periods: selectedPeriods, publicDataConfirmed })) return;
    const body = assistantRequestBody(provider, model, question.trim(), selectedPeriods);
    if (!body) return;
    const local = provider === 'ollama' ? { revision: scopeRevision, controller: new AbortController() } : null;
    if (local) {
      localRequest.current = local;
      setLocalScopeChanged(false);
    }
    setBusy(true);
    setPublicDataConfirmed(false);
    setError('');
    setResult(null);
    try {
      const data = await requestAssistant(body, provider, local?.controller.signal);
      if (local?.controller.signal.aborted) return;
      shouldFocus.current = document.activeElement === document.body || Boolean(document.activeElement?.closest('.assistant-composer'));
      setResult({ data, revision: local?.revision ?? null });
    } catch (caught) {
      if (!local?.controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'No se pudo completar la consulta.');
    } finally {
      if (!local || localRequest.current === local) {
        localRequest.current = null;
        setBusy(false);
      }
    }
  }

  function changeProvider(value: string) {
    setProvider(value === 'ollama' || value === 'openai' ? value : '');
    setModel('');
    setPublicDataConfirmed(false);
    setResult(null);
    setError('');
  }

  function changeModel(value: string) {
    setModel(value);
    setPublicDataConfirmed(false);
    setResult(null);
    setError('');
  }

  return (
    <section className="content-section assistant-editorial" aria-labelledby="assistant-heading">
      <div className="section-heading assistant-page-heading">
        <div><h2 id="assistant-heading">Asistente financiero</h2>
          <p className="page-subtitle">Entiende tus cifras en local con una comparación directa o consulta a un modelo. Las preguntas públicas y la búsqueda de fuentes requieren permiso antes de salir.</p>
        </div>
      </div>
      <nav className="assistant-jump" aria-label="En el asistente">
        <a href="#assistant-spending-heading" onClick={() => document.getElementById('assistant-spending-heading')?.focus()}>Comparar gasto</a>
        <a href="#assistant-review-task-heading" onClick={() => document.getElementById('assistant-review-task-heading')?.focus()}>Revisar el mes</a>
        <a href="#assistant-recurring-heading" onClick={() => document.getElementById('assistant-recurring-heading')?.focus()}>Revisar cargos</a>
        <a href="#assistant-budget-heading" onClick={() => document.getElementById('assistant-budget-heading')?.focus()}>Revisar presupuesto</a>
        <a href="#assistant-goal-heading" onClick={() => document.getElementById('assistant-goal-heading')?.focus()}>Revisar objetivo</a>
        <a href="#assistant-debt-heading" onClick={() => document.getElementById('assistant-debt-heading')?.focus()}>Planificar deudas</a>
        <a href="#assistant-consultation" onClick={() => document.getElementById('assistant-consultation')?.focus()}>Consulta al asistente</a>
        <a href="#web-research-heading" onClick={() => document.getElementById('web-research-heading')?.focus()}>Buscar fuentes públicas</a>
      </nav>
      <AssistantLocalTasks key={scopeRevision} />
      <AssistantForm
        status={status} provider={provider} selectedProvider={selectedProvider} selectedModel={selectedModel}
        model={model} month={month} today={today} periods={periods} question={question} publicDataConfirmed={publicDataConfirmed}
        busy={busy} ready={ready} error={error} statusError={statusError} localScopeChanged={localScopeChanged} onRetry={retryProviders} onSubmit={submit}
        onProviderChange={changeProvider} onModelChange={changeModel}
        onMonthChange={changeMonth} onQuestionChange={changeQuestion} onConfirm={setPublicDataConfirmed}
      />
      <AssistantResults answer={answer} currency={currency} headingRef={answerHeading} />
      <WebResearchPanel />
    </section>
  );
}
