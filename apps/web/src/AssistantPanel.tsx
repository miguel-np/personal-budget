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
  models: readonly { id: string; status: 'available' | 'configured' | 'model_missing' | 'unavailable'; capabilities: { textGeneration: boolean; streaming: boolean; structuredOutput: boolean; toolCalling: boolean } }[];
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
      .then(jsonResponse<AssistantStatus>).then(setStatus)
      .catch(() => {
        if (!controller.signal.aborted) {
          setStatus({
            defaultProvider: null,
            selectionRequired: true,
            providers: [],
            enabled: false,
            status: 'unavailable',
          });
        }
      });
    return () => controller.abort();
  }, []);

  const selectedProvider = useMemo(
    () => status?.providers.find((item) => item.id === provider),
    [provider, status],
  );
  const selectedModel = selectedProvider?.models.find((item) => item.id === model);
  const selectedProviderReady = provider === 'ollama'
    ? selectedProvider?.status === 'available' && selectedModel?.status === 'available'
    : (selectedProvider?.configured === true &&
      (selectedProvider.status === 'configured' || selectedProvider.status === 'available') &&
      (selectedModel?.status === 'configured' || selectedModel?.status === 'available'));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !selectedProviderReady || question.trim().length === 0 || !provider || !model) return;
    if (provider === 'openai' && !publicDataConfirmed) return;

    setBusy(true); setError(''); setAnswer(null);
    try {
      const body = provider === 'openai'
        ? { provider, model, publicDataConfirmed: true, question: question.trim() }
        : (() => {
          const current = periodForMonth(month);
          const previous = periodForMonth(previousMonth(month));
          return {
            provider,
            model,
            question: question.trim(),
            startDate: current.startDate,
            endDate: current.endDate,
            previousStartDate: previous.startDate,
            previousEndDate: previous.endDate,
          };
        })();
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
    } finally { setBusy(false); }
  }

  return (
    <section className="content-section" aria-labelledby="assistant-heading">
      <div className="section-heading">
        <div><p className="eyebrow">IA MULTIPROVEEDOR · SELECCIÓN EXPLÍCITA</p><h2 id="assistant-heading">Asistente financiero</h2></div>
        <span className="date-badge">{provider ? (selectedProvider ? providerStatusLabel(selectedProvider.status, provider) : 'Consultando proveedor') : 'Sin proveedor seleccionado'}</span>
      </div>
      <article className="panel assistant-panel">
        <p>Elige el proveedor para cada consulta. No hay proveedor predeterminado ni cambio automático a otro proveedor cuando uno falla.</p>
        <form onSubmit={submit}>
          <label className="field-label">Proveedor de IA
            <select
              value={provider}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setProvider(value === 'ollama' || value === 'openai' ? value : '');
                setModel('');
                setPublicDataConfirmed(false);
                setAnswer(null);
                setError('');
              }}
              disabled={busy || status === null}
              required
            >
              <option value="">Selecciona un proveedor</option>
              {(status?.providers ?? []).map((item) => (
                <option key={item.id} value={item.id}>{item.label} · {providerStatusLabel(item.status, item.id)}</option>
              ))}
            </select>
          </label>
          {provider ? (
            <label className="field-label">Modelo
              <select
                value={model}
                onChange={(event) => { setModel(event.currentTarget.value); setAnswer(null); setError(''); }}
                disabled={busy || !selectedProvider || selectedProvider.models.length === 0}
                required
              >
                <option value="">Selecciona un modelo</option>
                {(selectedProvider?.models ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.id} · {providerStatusLabel(item.status, selectedProvider?.id)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {selectedModel ? (
            <p className="section-footnote" aria-live="polite">
              Capacidades del modelo: texto {selectedModel.capabilities.textGeneration ? 'disponible' : 'no soportado'}; streaming {selectedModel.capabilities.streaming ? 'disponible' : 'no soportado'}; salida estructurada {selectedModel.capabilities.structuredOutput ? 'disponible' : 'no soportada'}; herramientas {selectedModel.capabilities.toolCalling ? 'disponibles' : 'no soportadas'}.
            </p>
          ) : null}
          {provider === 'ollama' ? (
            <>
              <p className="setting-hint">
                Ollama procesa localmente los datos financieros mínimos calculados por el backend. No se envían a proveedores cloud.
              </p>
              <p className="section-footnote">El modelo local seleccionado no transmite contexto financiero a servicios cloud.</p>
              <label className="field-label">Mes a analizar
                <input type="month" value={month} onChange={(event) => setMonth(event.currentTarget.value)} required />
              </label>
            </>
          ) : null}
          {provider === 'openai' ? (
            <>
              <p className="setting-hint">
                OpenAI solo recibe el texto de tu pregunta. Esta ruta no consulta Actual, movimientos, cuentas, informes, documentos ni estado del proyecto.
              </p>
              <p className="section-footnote">Modelo cloud seleccionado: {model || 'pendiente'}.</p>
              <label className="field-label">
                <input
                  type="checkbox"
                  checked={publicDataConfirmed}
                  onChange={(event) => setPublicDataConfirmed(event.currentTarget.checked)}
                />
                Confirmo que la pregunta contiene únicamente información pública o sintética, sin datos personales, financieros, documentos ni información privada del proyecto.
              </label>
              <p className="section-footnote">
                La detección automática ayuda a bloquear identificadores y secretos, pero puede no detectar todos los datos sensibles. No pegues ingresos, gastos, deudas, cuentas, movimientos, justificantes ni credenciales.
                Límite local: {status?.openAiRequestLimitPerMinute ?? 10} consultas por minuto y {status?.openAiMaxConcurrentRequests ?? 2} simultáneas. El coste monetario depende de la tarifa del modelo y la cuenta API.
              </p>
            </>
          ) : null}
          <label className="field-label">Pregunta
            <textarea value={question} onChange={(event) => setQuestion(event.currentTarget.value)} maxLength={2_000} rows={3} required />
          </label>
          {provider && !selectedProviderReady ? (
            <p className="form-alert" role="status">
              {selectedProvider?.status === 'not_configured'
                ? provider === 'openai'
                  ? 'OpenAI no está configurado. Añade OPENAI_API_KEY y OPENAI_MODEL o OPENAI_MODELS en .env; nunca compartas la clave.'
                  : 'Activa AI_ENABLED, configura OLLAMA_MODEL y arranca Ollama en el mismo entorno local.'
                : selectedModel?.status === 'model_missing'
                  ? 'El modelo configurado no está instalado en Ollama. Descárgalo localmente o configura otro modelo.'
                  : selectedModel?.status === 'configured'
                    ? 'Configurado. La conexión se comprobará al enviar esta consulta; no se realiza ninguna llamada automática al abrir esta pantalla.'
                    : 'El proveedor no está disponible. Comprueba su configuración y vuelve a intentarlo.'}
            </p>
          ) : null}
          <button
            className="button primary"
            type="submit"
            disabled={busy || !provider || !model || !selectedProviderReady || question.trim().length === 0 || (provider === 'openai' && !publicDataConfirmed)}
          >
            {busy ? 'Consultando proveedor seleccionado…' : 'Consultar'}
          </button>
        </form>
        {error ? <p className="form-alert error" role="alert">{error}</p> : null}
      </article>
      {answer?.summary ? <>
        <div className="stats-grid">
          <article className="panel"><p className="eyebrow">INGRESOS · CALCULADO</p><strong>{money(answer.summary.incomeMinor, answer.summary.currency || currency)}</strong><p className="section-footnote">{answer.summary.startDate} — {answer.summary.endDate}</p></article>
          <article className="panel"><p className="eyebrow">GASTOS · CALCULADO</p><strong>{money(answer.summary.expenseMinor, answer.summary.currency || currency)}</strong><p className="section-footnote">{answer.summary.transactionCount - answer.summary.unconvertedTransactionCount} movimientos consolidados; {answer.summary.unconvertedTransactionCount} sin conversión; traspasos excluidos: {answer.summary.excludedTransferCount}</p></article>
          <article className="panel"><p className="eyebrow">AHORRO NETO · CALCULADO</p><strong>{money(answer.summary.savingsMinor, answer.summary.currency || currency)}</strong><p className="section-footnote">{answer.summary.savingsRatePercent === null ? 'Tasa no aplicable' : answer.summary.savingsRatePercent.toFixed(1) + ' %'}</p></article>
        </div>
        {answer.summary.warnings.length > 0 ? <article className="panel"><h3>Limitaciones del análisis</h3><ul className="warning-list">{answer.summary.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></article> : null}
        {answer.summary.exchangeRatesUsed?.length ? <article className="panel"><h3>Tipos de cambio utilizados</h3><div className="comparison-rows">{answer.summary.exchangeRatesUsed.map((rate) => <div className="comparison-row" key={[rate.fromCurrency, rate.toCurrency, rate.effectiveDate, rate.source, rate.inverseRate].join('|')}><div><span>{rate.fromCurrency} → {rate.toCurrency}</span><strong>{rate.rate}{rate.inverseRate ? ' (tasa inversa)' : ''}</strong></div><div className="comparison-meta"><span>Aplicable desde {rate.effectiveDate} · fuente: {rate.source}</span><span>{rate.transactionCount} movimientos</span></div></div>)}</div></article> : null}
        {answer.comparison ? <article className="panel"><h3>Comparación con el periodo anterior</h3><p>Gasto anterior: {money(answer.comparison.expenseMinor, answer.summary.currency || currency)} · Periodo {answer.comparison.startDate} — {answer.comparison.endDate}</p><p>La comparación usa los mismos cálculos deterministas y la misma divisa.</p></article> : null}
      </> : null}
      {answer ? (
        <article className="panel">
          <h3>{answer.provider === 'openai' ? 'Respuesta de OpenAI' : 'Explicación local'}</h3>
          <p>{answer.answer}</p>
          <p className="section-footnote">
            {answer.provider === 'openai'
              ? 'La pregunta pública confirmada se envió a OpenAI; no se adjuntó contexto financiero ni documentos.'
              : 'Las cifras proceden de finance-core. La respuesta local es cualitativa y se muestra separada de los importes calculados.'}
          </p>
          {answer.usage ? <p className="section-footnote">Uso informado por el proveedor: {answer.usage.inputTokens} tokens de entrada y {answer.usage.outputTokens} de salida. No es una estimación de coste.</p> : null}
        </article>
      ) : null}
      {answer?.summary ? <article className="panel"><h3>Gastos por categoría</h3>{answer.summary.expensesByCategory.length ? <div className="comparison-rows">{answer.summary.expensesByCategory.slice(0, 10).map((item) => <div className="comparison-row" key={item.categoryName}><div><span>{item.categoryName}</span><strong>{money(item.amountMinor, answer.summary!.currency || currency)}</strong></div><div className="comparison-meta"><span>{item.transactionCount} movimientos</span></div></div>)}</div> : <p>No hay gastos categorizados para el periodo.</p>}</article> : null}
      <WebResearchPanel />
    </section>
  );
}
