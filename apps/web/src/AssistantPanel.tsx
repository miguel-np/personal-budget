import { SharingStatus } from './SharingStatus.js';
import { PersonalSharing, type SharingAccount } from './PersonalSharing.js';
import { AssistantQuestionIdeas } from './AssistantQuestionIdeas.js';
import { AssistantTaskIndex } from './AssistantTaskIndex.js';
import { AnalysisEvidenceDownload } from './AnalysisEvidenceDownload.js';
import type { CapabilityObservation, ObservationChange, ProviderId, ProviderModel, ProviderStatus } from './assistant-provider-types.js';
import { ModelCapabilities } from './AssistantModelCapabilities.js';
import { ReasoningOptions, type ReasoningChoice } from './ReasoningOptions.js';
import { HybridAnalysis } from './HybridAnalysis.js';
import { type Continuation, assistantRequestBody, applyAnalysisChoice, nextFollowUp, LocalAnalysisOption, OllamaGuidance } from './AssistantLocalChat.js';
import { AnalysisEvidence, AnswerEvidenceLinks, type Evidence } from './AnalysisEvidence.js';
import { assistantRequestError } from './assistant-request-error.js';
import { hasLocalModelDetection } from './provider-model-evidence.js';
import { AvailabilityNotice, ProviderAvailability, providerIsReady, providerSetupMissing } from './AssistantProviderAvailability.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { formatCivilDate, formatMoney as sharedFormatMoney } from './finance-format.js';
import { localToday, spendingPeriods } from './assistant-spending.js';
import { EmptyState } from './AsyncStates.js';
import { AssistantLocalTasks } from './AssistantLocalTasks.js';
import { ExternalGuidance } from './AssistantExternalGuidance.js';
import { WebResearchPanel } from './WebResearchPanel.js';
import './assistant-editorial.css';

interface Summary {
  currency: string; startDate: string; endDate: string; incomeMinor: number; expenseMinor: number;
  savingsMinor: number; savingsRatePercent: number | null; transactionCount: number; excludedTransferCount: number;
  unconvertedTransactionCount: number; unclassifiedInflowMinor?: number; warnings: readonly string[];
  exchangeRatesUsed?: readonly { fromCurrency: string; toCurrency: string; rate: string; effectiveDate: string; source: string; inverseRate: boolean; transactionCount: number }[];
  expensesByCategory: readonly { categoryName: string; amountMinor: number; transactionCount: number }[];
}
interface Comparison { currency?: string; startDate: string; endDate: string; incomeMinor: number; expenseMinor: number; savingsMinor: number; }
type ComparisonUnavailable = 'no-activity' | 'missing-conversions' | 'unclassified-inflow';
const comparisonLimits: Record<ComparisonUnavailable, string> = {
  'no-activity': 'Al menos uno de los periodos no tiene ingresos o gastos registrados. Eso no significa que el gasto fuera cero.',
  'missing-conversions': 'Hay movimientos sin convertir en al menos uno de los periodos. No se comparan importes incompletos.',
  'unclassified-inflow': 'No se comparan los periodos porque hay entradas positivas sin categoría en al menos uno de ellos.',
};
function externalName(provider: ProviderStatus | undefined) {
  return provider?.id === 'openai' ? 'OpenAI' : provider?.label ?? '';
}
type Drafts = Partial<Record<ProviderId, string>>;
interface AssistantResponse {
  data?: {
    provider: ProviderId;
    continuation?: Continuation;
    destination?: string;
    model: string;
    answer: string;
    summary?: Summary;
    evidence?: Evidence;
    answerEvidenceIds?: readonly string[];
    comparison?: Comparison;
    comparisonUnavailable?: ComparisonUnavailable;
    accountScope?: { label: string; effectiveMode?: unknown };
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
  const payload = await jsonResponse<AssistantResponse>(response, (code) => assistantRequestError(provider, response, code));
  if (!payload.data || payload.data.provider !== provider) throw new Error('El proveedor no devolvió una respuesta válida.');
  return payload.data;
}

function providerStatusLabel(status: ProviderStatus['status']): string {
  if (status === 'available') return 'Disponible';
  if (status === 'configured') return 'Configurado';
  if (status === 'not_configured') return 'Sin configurar';
  if (status === 'model_missing') return 'Modelo no instalado';
  if (status === 'disabled') return 'Desactivado';
  return 'No disponible';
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
          <option key={item.id} value={item.id}>{item.label} · {providerStatusLabel(item.status)}</option>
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
          <option key={item.id} value={item.id}>{item.id} · {providerStatusLabel(item.status)}</option>
        ))}
      </select>
    </label>
  );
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
  return provider !== 'ollama' ? publicDataConfirmed : periods !== null;
}

function applyPublicLimit(form: HTMLFormElement, body: Record<string, unknown>) {
  const selector = form.elements.namedItem('publicTokenLimit');
  if (selector instanceof HTMLSelectElement && selector.value !== '512') body.maxOutputTokens = Number(selector.value);
}

function submitLabel(props: { busy: boolean; provider: ProviderId | ''; selectedProvider: ProviderStatus | undefined }) {
  return props.busy ? 'Consultando…' : props.provider && props.provider !== 'ollama' ? 'Enviar consulta a ' + externalName(props.selectedProvider) : 'Consultar en local';
}

function cancellationNotice(external: boolean): string {
  return external
    ? 'Has dejado de esperar. El proveedor podría haber recibido y cobrado la consulta. No se reenviará automáticamente. El borrador se conserva.'
    : 'Consulta cancelada. El borrador se conserva.';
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
  reasoning: ReasoningChoice | null;
  onReasoningChange: (choice: ReasoningChoice | null) => void;
  busy: boolean;
  ready: boolean;
  error: string;
  statusError: string;
  localScopeChanged: boolean;
  previous: string | undefined;
  scopeRevision: number;
  scopeLabel: string | undefined;
  onCancel: () => void;
  onRetry: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onProviderChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onMonthChange: (value: string) => void;
  onQuestionChange: (value: string) => void;
  onConfirm: (value: boolean) => void;
  onObservationChange: ObservationChange;
}) {
  const [localOnly, setLocalOnly] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const restoreQuestionFocus = useRef(false);
  useLayoutEffect(() => {
    if (props.busy || !restoreQuestionFocus.current) return;
    restoreQuestionFocus.current = false;
    questionRef.current?.focus();
  }, [props.busy]);
  const external = props.provider && props.provider !== 'ollama';
  const choices = localOnly && props.status
    ? { ...props.status, providers: props.status.providers.filter(item => item.id === 'ollama') }
    : props.status;
  return (
    <article className="panel assistant-panel assistant-composer">
      <h3 id="assistant-consultation" tabIndex={-1}>Preparar una consulta</h3>
      <p>Elige el proveedor y el modelo. Si uno falla, la app no envía la consulta a otro.</p>
      <ProviderAvailability checked={props.status !== null} setupMissing={!props.provider && providerSetupMissing(choices?.providers)}
        localOnly={localOnly} error={props.statusError}
        localSelected={props.provider === 'ollama'}
        localDetected={hasLocalModelDetection(props.selectedProvider, props.selectedModel)} ready={props.ready} busy={props.busy} onRetry={props.onRetry} />
      <form onChange={() => setCancelled(false)} onSubmit={(event) => {
        setCancelled(false);
        props.onSubmit(event);
      }}>
        <fieldset className="assistant-fields" disabled={props.busy}>
          <legend className="sr-only">Datos de la consulta</legend>
          <label className="field-label inline-field">
            <input type="checkbox" checked={localOnly} onChange={(event) => {
              setLocalOnly(event.target.checked);
              if (event.target.checked && props.provider !== 'ollama') props.onProviderChange('');
            }} />
            Solo local para esta consulta
          </label>
          <div className="assistant-provider-fields">
            <ProviderSelector status={choices} provider={props.provider} onChange={props.onProviderChange} disabled={props.status === null} />
            <ModelSelector provider={props.provider} selectedProvider={props.selectedProvider} model={props.model} onChange={props.onModelChange} busy={props.busy} />
          </div>
          {external ? <p className="assistant-privacy-note">Consulta externa para preguntas públicas. El borrador local no se copia en este campo.</p> : null}
          <ModelCapabilities provider={props.selectedProvider} model={props.selectedModel} onObservationChange={props.onObservationChange} />
          {props.provider === 'openai' && <ReasoningOptions ready={props.ready} key={props.model} model={props.model} choice={props.reasoning} onChange={props.onReasoningChange} />}
          {props.provider === 'ollama' ? <OllamaGuidance month={props.month} today={props.today} periods={props.periods} scopeLabel={props.scopeLabel} onMonthChange={props.onMonthChange} /> : null}
          <AssistantQuestionIdeas provider={props.provider} ready={props.ready} question={props.question}
            onChoose={(value) => { props.onQuestionChange(value); setCancelled(false); questionRef.current?.focus(); }} />
          <label className="field-label">Pregunta
            <textarea ref={questionRef} value={props.question} onChange={(event) => props.onQuestionChange(event.currentTarget.value)}
              aria-describedby="assistant-question-hint" maxLength={2_000} rows={3} required />
          </label>
          <p id="assistant-question-hint" className="assistant-question-hint">Hasta 2.000 caracteres. No incluyas contraseñas ni claves.</p>
          {external ? (
            <ExternalGuidance key={JSON.stringify([props.provider, props.model])} destination={externalName(props.selectedProvider)} model={props.model} effort={props.reasoning?.effort} question={props.question} status={props.status} confirmed={props.publicDataConfirmed} onConfirm={props.onConfirm} />
          ) : null}
          {props.provider === 'ollama' && <LocalAnalysisOption previous={props.previous} key={JSON.stringify([props.scopeRevision, props.model, props.month])} />}
          {props.status ? <AvailabilityNotice provider={props.provider} ready={props.ready} selectedProvider={props.selectedProvider} selectedModel={props.selectedModel} /> : null}
          <button
            className="button primary"
            type="submit"
            disabled={!canSend(props)}
          >
            {submitLabel(props)}
          </button>
        </fieldset>
        {props.busy && <button className="button" type="button" onClick={() => {
          restoreQuestionFocus.current = true;
          setCancelled(true);
          props.onCancel();
        }}>Cancelar consulta</button>}
      </form>
      {props.provider === 'ollama' && props.localScopeChanged ? <p className="form-alert" role="status">Cambió el ámbito del análisis. Vuelve a consultar en local para ver las cifras vigentes.</p> : null}
      <div role="status" className="muted-copy">
        {props.busy ? 'Esperando la respuesta del proveedor elegido…' : cancelled ? cancellationNotice(Boolean(external)) : ''}
      </div>
      {props.error ? <p className="form-alert error" role="alert">{props.error}</p> : null}
    </article>
  );
}

function consolidatedCount(summary: Summary): number {
  return summary.transactionCount - summary.unconvertedTransactionCount;
}

function PrimaryAmounts({ summary, currency }: { summary: Summary; currency: string }) {
  const hasMissingConversions = summary.unconvertedTransactionCount > 0;
  const hasUnclassifiedInflow = (summary.unclassifiedInflowMinor ?? 0) > 0;
  const partial = hasMissingConversions || hasUnclassifiedInflow;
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
    {partial ? <p className="assistant-privacy-note"><strong>Importes parciales</strong>.{hasMissingConversions ? ' Solo incluyen los movimientos que se pudieron convertir a la divisa del análisis.' : ''}{hasUnclassifiedInflow ? ' Las entradas positivas sin categoría no cuentan como ingresos hasta clasificarlas.' : ''}</p> : null}
    <dl className="assistant-stats">
      <div><dt>Ingresos</dt><dd>{money(summary.incomeMinor, currency)}</dd></div>
      <div><dt>Gastos</dt><dd>{money(summary.expenseMinor, currency)}</dd></div>
      <div><dt>Ahorro neto</dt><dd>{money(summary.savingsMinor, currency)}</dd>
        <dd>{partial ? 'Tasa no disponible con datos parciales' : summary.savingsRatePercent === null ? 'Tasa no aplicable' : new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(summary.savingsRatePercent) + ' % de ahorro'}</dd></div>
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
      <h3 ref={headingRef} id="assistant-answer-heading" tabIndex={-1}>{answer.provider !== 'ollama' ? 'Respuesta de ' + answer.destination : 'Explicación local'}</h3>
      <p className="assistant-answer-text">{answer.answer}</p>
      <p className="section-footnote">Modelo que respondió: {answer.model}.</p>
      <p className="section-footnote">
        {answer.provider !== 'ollama'
          ? 'La pregunta pública confirmada y las instrucciones internas del asistente se enviaron a ' + answer.destination + '; no se adjuntó contexto financiero ni documentos.'
          : 'La respuesta explica los datos, pero no sustituye a los importes calculados que se muestran en esta consulta.'}
      </p>
      {answer.evidence && <>
        <AnswerEvidenceLinks evidence={answer.evidence} ids={answer.answerEvidenceIds} />
        <AnalysisEvidence evidence={answer.evidence} scope={answer.accountScope?.label} />
        {answer.provider === 'ollama' && <AnalysisEvidenceDownload key={answer.answerEvidenceIds?.[0]} evidence={answer.evidence} ids={answer.answerEvidenceIds} effectiveMode={answer.accountScope?.effectiveMode} />}
      </>}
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

export function AssistantPanel({ accounts, currency, scopeRevision, scopeLabel, noSavedAccounts }: {
  accounts: readonly SharingAccount[]; currency: string; scopeRevision: number; scopeLabel: string | undefined; noSavedAccounts: boolean;
}) {
  const today = localToday();
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const periods = spendingPeriods(month, today);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [provider, setProvider] = useState<ProviderId | ''>('');
  const [model, setModel] = useState('');
  const [publicDataConfirmed, setPublicDataConfirmed] = useState(false);
  const [reasoning, setReasoning] = useState<ReasoningChoice | null>(null);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [statusRevision, setStatusRevision] = useState(0);
  const [result, setResult] = useState<{ data: NonNullable<AssistantResponse['data']>; revision: number | null } | null>(null);
  const [followUp, setFollowUp] = useState<(Continuation & { question: string }) | undefined>();
  useLayoutEffect(() => setFollowUp(undefined), [scopeRevision, model, provider, month, statusRevision]);
  useEffect(() => {
    if (!followUp) return;
    const timer = setTimeout(() => setFollowUp(undefined), 300_000);
    return () => clearTimeout(timer);
  }, [followUp]);
  const [localScopeChanged, setLocalScopeChanged] = useState(false);
  const staleResult = result?.revision != null && result.revision !== scopeRevision;
  const answer = staleResult ? null : result?.data ?? null;
  const activeRequest = useRef<{ revision: number | null; controller: AbortController } | null>(null);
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
    const active = activeRequest.current;
    const staleRequest = active?.revision != null && active.revision !== scopeRevision;
    if (staleRequest) {
      activeRequest.current = null;
      active.controller.abort();
      setBusy(false);
    }
    if (!staleRequest && !staleResult) return;
    if (staleResult) setResult(null);
    shouldFocus.current = false;
    setError('');
    setLocalScopeChanged(true);
  }, [scopeRevision, staleResult]);
  useEffect(() => () => {
    activeRequest.current?.controller.abort();
    activeRequest.current = null;
  }, []);

  useEffect(() => {
    if (!answer || !shouldFocus.current) return;
    shouldFocus.current = false;
    answerHeading.current?.focus();
  }, [answer]);

  const selectedProvider = useMemo(() => status?.providers?.find((item) => item.id === provider), [provider, status]);
  const selectedModel = selectedProvider?.models.find((item) => item.id === model);
  const ready = providerIsReady(provider, selectedProvider, selectedModel);
  const draftKey = provider || 'ollama';
  const question = drafts[draftKey] ?? '';

  useEffect(() => {
    if (!status || !provider) return;
    if (!selectedProvider) setProvider('');
    if (model && !selectedModel) setModel('');
  }, [status, provider, selectedProvider, model, selectedModel]);

  function changeObservation(providerId: ProviderId, modelId: string, observation?: CapabilityObservation) {
    setStatus(current => current && {
      ...current,
      providers: current.providers.map(item => item.id !== providerId ? item : {
        ...item,
        models: item.models.map(candidate => candidate.id !== modelId ? candidate : {
          ...candidate,
          observations: observation
            ? [...(Array.isArray(candidate.observations) ? candidate.observations : []).filter(old => old?.capability !== observation.capability), observation]
            : [],
        }),
      }),
    });
  }

  function retryProviders() {
    if (busy || (!status && !statusError)) return;
    setStatus(null); setStatusError(''); setPublicDataConfirmed(false); setReasoning(null);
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
    if (provider === 'openai' && reasoning) {
      if (reasoning.model !== model || reasoning.expiresAt <= Date.now()) {
        changeReasoning(null);
        setError('Caducó la comprobación de este nivel. Revisa la vista previa antes de enviar.');
        return;
      }
      body.effort = reasoning.effort;
    }
    if (provider === 'ollama') applyAnalysisChoice(event.currentTarget, body, followUp);
    else applyPublicLimit(event.currentTarget, body);
    setFollowUp(undefined);
    const request = { revision: provider === 'ollama' ? scopeRevision : null, controller: new AbortController() };
    activeRequest.current = request;
    if (request.revision !== null) setLocalScopeChanged(false);
    setBusy(true);
    setPublicDataConfirmed(false);
    setError('');
    setResult(null);
    try {
      const data = await requestAssistant(body, provider, request.controller.signal);
      if (request.controller.signal.aborted) return;
      setFollowUp(nextFollowUp(body, data));
      shouldFocus.current = document.activeElement === document.body || Boolean(document.activeElement?.closest('.assistant-composer'));
      setResult({ data: { ...data, destination: externalName(selectedProvider) }, revision: request.revision });
    } catch (caught) {
      if (!request.controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'No se pudo completar la consulta.');
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null;
        setBusy(false);
      }
    }
  }

  function changeReasoning(choice: ReasoningChoice | null) {
    setReasoning(choice);
    setPublicDataConfirmed(false);
  }

  function changeProvider(value: string) {
    setReasoning(null);
    setProvider(status?.providers.find(item => item.id === value)?.id ?? '');
    setModel('');
    setPublicDataConfirmed(false);
    setResult(null);
    setError('');
  }

  function changeModel(value: string) {
    setReasoning(null);
    setModel(value);
    setPublicDataConfirmed(false);
    setResult(null);
    setError('');
  }

  return (
    <section className="content-section assistant-editorial" aria-labelledby="assistant-heading">
      <h2 className="sr-only" id="assistant-heading">Tareas y consultas</h2>
      <AssistantTaskIndex />
      <AssistantLocalTasks key={scopeRevision} />
      <AssistantForm previous={followUp?.question}
        status={status} provider={provider} selectedProvider={selectedProvider} selectedModel={selectedModel}
        model={model} month={month} today={today} periods={periods} question={question} publicDataConfirmed={publicDataConfirmed}
        reasoning={reasoning?.model === model ? reasoning : null} onReasoningChange={changeReasoning}
        busy={busy} ready={ready} error={error} statusError={statusError} localScopeChanged={localScopeChanged} scopeRevision={scopeRevision} scopeLabel={scopeLabel} onRetry={retryProviders} onSubmit={submit}
        onCancel={() => {
          activeRequest.current?.controller.abort();
          activeRequest.current = null;
          setBusy(false);
          setError('');
        }}
        onProviderChange={changeProvider} onModelChange={changeModel}
        onMonthChange={changeMonth} onQuestionChange={changeQuestion} onConfirm={setPublicDataConfirmed} onObservationChange={changeObservation}
      />
      {provider && provider !== 'ollama' && ready && <PersonalSharing
        key={JSON.stringify([scopeRevision, provider, model, accounts.map(item => item.id)])}
        accounts={accounts} provider={provider} model={model} destination={externalName(selectedProvider)} />}
      {provider && provider !== 'ollama' && ready && <HybridAnalysis provider={provider} label={externalName(selectedProvider)}
        key={JSON.stringify([provider, model])} model={model} scopeRevision={scopeRevision} noSavedAccounts={noSavedAccounts} chatBusy={busy} />}
      <AssistantResults answer={answer} currency={currency} headingRef={answerHeading} />
      <WebResearchPanel providers={status?.providers ?? []} />
      <SharingStatus />
    </section>
  );
}
