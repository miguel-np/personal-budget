import { DateField } from './DateField.js';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AnalysisEvidence, type Evidence } from './AnalysisEvidence.js';
import { LocalAnalysisDownload } from './LocalAnalysisDownload.js';
import { formatCivilDate } from './finance-format.js';
import { localToday, spendingPeriods } from './assistant-spending.js';

const labels = {
  categories: 'Categorías', recurring: 'Recurrencias', alerts: 'Indicios de cargos repetidos', 'cash-flow': 'Referencia mensual (no es una previsión)',
  spending: 'Gastos', trend: 'Variación del gasto', 'reduce-spending-10': 'Reducir el gasto un 10 %', summary: 'Resumen',
};
const publicGoals = [
  { id: 'spending', label: 'Gastos' },
  { id: 'trend', label: 'Tendencia' },
  { id: 'reduce-spending-10', label: 'Simular un recorte del 10 %' },
] as const;
type PublicGoal = typeof publicGoals[number]['id'];
interface Recipe { version: 1; operations: (keyof typeof labels)[] }
interface ChosenPlan { recipe: Recipe; origin: 'remote' | 'local' }
interface Scope { label: string; mode: 'all' | 'selected'; accountNames: string[]; accountIds: string[] }
type CalculationPeriods = NonNullable<ReturnType<typeof spendingPeriods>>;
interface LocalPreview { accountScope: Scope; currency: string; revision: string }
interface LocalReview extends LocalPreview { periods: CalculationPeriods }
interface Result { evidence: Evidence; accountScope: Scope }
interface PublicPreview { destination: string; body: string; confirmationId: string }
interface Reply { destination?: string; preview?: object; confirmationId?: string; plan?: Recipe; localPreview?: LocalPreview; data?: Result }

function calculationPeriods(month: string, today: string, plan?: Recipe, review?: LocalReview) {
  if (review) return review.periods;
  const periods = spendingPeriods(month, today);
  if (!periods || plan?.operations.includes('trend') || month !== today.slice(0, 7)) return periods;
  return { ...periods, current: { ...periods.current, endDate: today } };
}

function referenceNeedsClosedMonth(plan: Recipe | undefined, periods: CalculationPeriods | null, month: string, today: string) {
  if (!periods || !plan?.operations.includes('cash-flow')) return false;
  return month === today.slice(0, 7) || periods.current.endDate !== spendingPeriods(month, today)?.current.endDate;
}

function CalculationMonthField({ month, max, invalid, needsClosedMonth, onChange }: {
  month: string; max: string; invalid: boolean; needsClosedMonth: boolean; onChange: (month: string) => void;
}) {
  const hint = useId();
  const guidance = invalid ? 'Elige el mes actual o uno anterior.' : needsClosedMonth
    ? 'La referencia mensual necesita un mes natural completo y cerrado. Puedes mantener el mes elegido para las demás operaciones.' : '';
  return <>
    <label className="field-label">Mes de cálculo local
      <DateField type="month" value={month} max={max} required aria-invalid={invalid} aria-describedby={hint}
        onValueChange={next => onChange(next)} />
    </label>
    <p id={hint} className="section-footnote" role="status">{guidance}</p>
  </>;
}

function LocalScopeReview({ preview, showPrevious }: { preview: LocalReview | undefined; showPrevious: boolean }) {
  if (!preview) return null;
  const { accountScope, periods, currency } = preview;
  if (!accountScope.accountIds.length) return <div className="assistant-scope-preview">
    <p role="status">No hay cuentas incluidas para calcular.</p>
    <p>Incluye al menos una cuenta abierta. Luego vuelve aquí y revisa de nuevo las cuentas y fechas.</p>
    <a href="/settings#account-scope-heading" target="_blank" rel="noopener noreferrer">Revisar cuentas en Configuración (otra pestaña)</a>
  </div>;
  return <dl className="assistant-scope-preview" aria-label="Alcance del cálculo local">
    <dt>Cuentas del análisis</dt><dd>{accountScope.mode === 'all'
      ? accountScope.label : 'Cuentas seleccionadas: ' + accountScope.accountNames.length}</dd>
    {accountScope.accountNames.length > 0 && <dd>
      <ul>{accountScope.accountNames.map((name, index) => <li key={accountScope.accountIds[index]}>{name}</li>)}</ul>
    </dd>}
    <dt>Divisa</dt><dd>{currency}</dd>
    <dt>Periodo local</dt><dd>{formatCivilDate(periods.current.startDate)} a {formatCivilDate(periods.current.endDate)}</dd>
    {showPrevious && <>
      <dt>Periodo anterior</dt><dd>{formatCivilDate(periods.previous.startDate)} a {formatCivilDate(periods.previous.endDate)}</dd>
    </>}
  </dl>;
}

function PublicPayload({ preview }: { preview: PublicPreview | undefined }) {
  if (!preview) return null;
  return <>
    <p style={{ overflowWrap: 'anywhere' }}>Contenido para {preview.destination}</p>
    <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview.body}</pre>
  </>;
}

function planOriginLabel(origin: ChosenPlan['origin'] | undefined, label: string) {
  return origin === 'local' ? 'Plantilla de Personal Budget' : `Operaciones propuestas por ${label}`;
}

function actionLabel(hasPlan: boolean, localReady: boolean, emptyScope: boolean, hasPublicPreview: boolean, label: string) {
  if (!hasPlan) return hasPublicPreview ? `Confirmar y enviar a ${label}` : 'Ver contenido antes de enviar';
  if (localReady) return 'Confirmar y calcular en local';
  return emptyScope ? 'Volver a revisar cuentas y fechas' : 'Revisar cuentas y fechas';
}

function BeforePublicScopeNotice({ id }: { id: string }) {
  return <div>
    <p id={id} className="section-footnote">No hay cuentas incluidas para calcular en local. Puedes pedir un plan, pero necesitarás incluir al menos una cuenta para aplicarlo.</p>
    <a href="#account-scope-heading" onClick={() => document.getElementById('account-scope-heading')?.focus()}>
      Revisar cuentas antes de pedir el plan
    </a>
  </div>;
}

function publicActionHints(hasPlan: boolean, hasPreview: boolean, noSavedAccounts: boolean, scopeId: string, costId: string) {
  const showPublicPreview = !hasPlan && hasPreview;
  const showScopeNotice = !hasPlan && noSavedAccounts;
  return { showPublicPreview, showScopeNotice,
    actionDescription: [showScopeNotice && scopeId, showPublicPreview && costId].filter(Boolean).join(' ') };
}

function currentLocalValue<T>(current: boolean, value: T | undefined): T | undefined {
  return current ? value : undefined;
}

function requestIsReady(plan: Recipe | undefined, periods: CalculationPeriods | null, localCurrent: boolean) {
  return !plan || Boolean(periods && localCurrent);
}

function HybridResult({ result, busy }: { result: Result; busy: boolean }) {
  return <>
    <AnalysisEvidence evidence={result.evidence} scope={result.accountScope.label} />
    {!busy && <LocalAnalysisDownload evidence={result.evidence} scopeMode={result.accountScope.mode} />}
  </>;
}

export function HybridAnalysis({ provider, label, model, scopeRevision, noSavedAccounts, chatBusy }: {
  provider: string; label: string; model: string; scopeRevision: number; noSavedAccounts: boolean; chatBusy: boolean }) {
  const [goal, setGoal] = useState<PublicGoal>('spending');
  const [month, setMonth] = useState(localToday().slice(0, 7));
  const [preview, setPreview] = useState<PublicPreview>();
  const [chosenPlan, setChosenPlan] = useState<ChosenPlan>();
  const plan = chosenPlan?.recipe;
  const [localRevision, setLocalRevision] = useState(scopeRevision);
  const localCurrent = localRevision === scopeRevision;
  const [localPreview, setLocalPreview] = useState<LocalReview>();
  const [result, setResult] = useState<Result>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const costNoticeId = useId();
  const scopeNoticeId = useId();
  const templateHintId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [busy, setBusy] = useState(false);
  const active = useRef<{ controller: AbortController; publicSend: boolean; scopeRevision: number | null } | null>(null);
  useEffect(() => () => active.current?.controller.abort(), []);
  const today = localToday();
  const currentPreview = currentLocalValue(localCurrent, localPreview);
  const currentResult = currentLocalValue(localCurrent, result);
  const review = currentPreview?.accountScope.accountIds.length ? currentPreview : undefined;
  const emptyScope = Boolean(currentPreview && !review);
  const periods = calculationPeriods(month, today, plan, review);
  const maxMonth = today.slice(0, 7);
  const needsClosedMonth = referenceNeedsClosedMonth(plan, periods, month, today);
  const { showPublicPreview, showScopeNotice, actionDescription } =
    publicActionHints(Boolean(plan), Boolean(preview), noSavedAccounts, scopeNoticeId, costNoticeId);
  useLayoutEffect(() => {
    if (localCurrent) return;
    const request = active.current;
    const staleRequest = request && request.scopeRevision !== null && request.scopeRevision !== scopeRevision;
    if (staleRequest) {
      active.current = null;
      request.controller.abort();
      setBusy(false);
    }
    // A public recipe and its one-shot preview do not depend on the local ledger scope.
    // Discard only local evidence and authorization; a new local review is always explicit.
    if (staleRequest || localPreview || result || (plan && error)) {
      restoreFocus.current = false;
      setError('');
      setNotice('Cambió el ámbito del cálculo. Vuelve a revisar las cuentas, las fechas y la divisa antes de calcular.');
    }
    setLocalPreview(undefined);
    setResult(undefined);
    setLocalRevision(scopeRevision);
  }, [scopeRevision, localCurrent, localPreview, result, plan, error]);

  useEffect(() => {
    if (!busy && restoreFocus.current) {
      restoreFocus.current = false;
      if (!chatBusy) submitButton.current?.focus();
    }
  }, [busy, chatBusy, chosenPlan]);

  function requestBody(publicSend: boolean) {
    return plan && periods ? {
      plan, confirmed: Boolean(review), ...periods.current,
      ...(review ? { revision: review.revision } : {}),
      previousStartDate: periods.previous.startDate, previousEndDate: periods.previous.endDate,
    } : { provider, model, goal, confirmed: publicSend,
      ...(preview ? { confirmationId: preview.confirmationId } : {}) };
  }

  function applyReply(payload: Reply, acceptPreview: boolean, requestedPeriods: CalculationPeriods | null) {
    if (acceptPreview && payload.preview && typeof payload.confirmationId === 'string') {
      const destination = payload.destination ?? (provider === 'openai' ? 'https://api.openai.com/v1/responses' : '');
      if (!destination) throw new Error();
      setPreview({ destination, body: JSON.stringify(payload.preview, null, 2), confirmationId: payload.confirmationId });
    }
    if (payload.plan) setChosenPlan({ recipe: payload.plan, origin: 'remote' });
    if (payload.localPreview && requestedPeriods) {
      setLocalPreview({ ...payload.localPreview, periods: requestedPeriods });
      setResult(undefined);
    }
    if (payload.data) {
      setResult(payload.data);
      setLocalPreview(undefined);
      setNotice('Cálculo local terminado.');
    }
  }

  function handleConflict(publicSend: boolean) {
    if (publicSend) {
      setError('Esta vista previa ya no es válida. Revisa de nuevo el contenido antes de enviarlo.');
      return true;
    }
    if (plan) {
      setLocalPreview(undefined);
      setResult(undefined);
      setError('La revisión ya no es válida para el presupuesto actual. Vuelve a revisar las cuentas, las fechas y la divisa antes de calcular.');
      return true;
    }
    return false;
  }

  function useLocalTemplate() {
    setChosenPlan({ recipe: { version: 1, operations: [goal] }, origin: 'local' });
    setPreview(undefined);
    setError('');
    restoreFocus.current = true;
  }

  function changeGoal(value: string) {
    const next = publicGoals.find(option => option.id === value);
    if (!next) return;
    setGoal(next.id); setPreview(undefined); setChosenPlan(undefined); setResult(undefined);
    setLocalPreview(undefined); setNotice(''); setError('');
  }

  function handleResponseStatus(status: number, publicSend: boolean): boolean {
    if (status === 409) return handleConflict(publicSend);
    if (status !== 422 || !publicSend) return false;
    setError(`${label} no devolvió un plan que se pueda aplicar. Puedes usar una plantilla local o revisar el contenido antes de volver a enviarlo.`);
    return true;
  }

  async function submit() {
    if (chatBusy || active.current || !requestIsReady(plan, periods, localCurrent)) return;
    const controller = new AbortController();
    const publicSend = showPublicPreview;
    active.current = { controller, publicSend, scopeRevision: plan ? scopeRevision : null };
    if (publicSend) setPreview(undefined);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/v1/assistant/' + (plan ? 'apply-plan' : 'plan'), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requestBody(publicSend)), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (handleResponseStatus(response.status, publicSend)) return;
      if (!response.ok) throw new Error();
      const payload = await response.json() as Reply;
      if (controller.signal.aborted) return;
      applyReply(payload, !plan && !publicSend, periods);
    } catch {
      if (!controller.signal.aborted) setError(publicSend
        ? `No se pudo obtener el plan de ${label}. Para volver a intentarlo, revisa de nuevo el contenido.`
        : 'No se pudo completar la operación. Revisa la selección o el plan.');
    } finally {
      if (active.current?.controller === controller) {
        active.current = null;
        const focused = document.activeElement;
        restoreFocus.current = focused === document.body || focused === submitButton.current || focused === cancelButton.current;
        setBusy(false);
      }
    }
  }

  function cancel() {
    const request = active.current;
    request?.controller.abort();
    active.current = null;
    restoreFocus.current = true;
    setBusy(false);
    setLocalPreview(undefined);
    setNotice(request?.publicSend
      ? `Se dejó de esperar. Si ya se envió a ${label}, no se puede retirar.`
      : plan ? 'Operación cancelada.' : `Vista previa cancelada. No se envió nada a ${label}.`);
  }

  return <details className="panel assistant-hybrid">
    <summary>Preparar un plan público con {label} o usar una plantilla local</summary>
    <p>{label} propone operaciones genéricas sin recibir tu pregunta, tus cuentas ni tus cifras. Pedirle un plan puede tener coste.</p>
    {chatBusy && <p className="section-footnote" role="status">La consulta del asistente está en curso. Espera a que termine para iniciar otra operación desde aquí.</p>}
    <fieldset disabled={busy || chatBusy}>
      <legend>Objetivo del análisis</legend>
      <label className="field-label">Operación de interés
        <select value={goal} onChange={event => changeGoal(event.target.value)}>
          {publicGoals.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      {showPublicPreview && <PublicPayload preview={preview} />}
      {plan && <>
        <p>{planOriginLabel(chosenPlan?.origin, label)}</p>
        <ul>{plan.operations.map(id => <li key={id}>{labels[id]}</li>)}</ul>
        <CalculationMonthField month={month} max={maxMonth} invalid={!periods} needsClosedMonth={needsClosedMonth} onChange={value => {
          setMonth(value); setLocalPreview(undefined); setResult(undefined); setError(''); setNotice('');
        }} />
        <LocalScopeReview preview={currentPreview} showPrevious={plan.operations.includes('trend')} />
      </>}
      {showScopeNotice && <BeforePublicScopeNotice id={scopeNoticeId} />}
      {showPublicPreview && <p id={costNoticeId} className="section-footnote">
        Pedir el plan puede generar un coste de uso de la API de {label}. El cálculo con tus datos se realiza después, en local y por separado.
      </p>}
      <button ref={submitButton} type="button" className="button primary" aria-describedby={actionDescription || undefined}
        disabled={Boolean(plan && !periods)} onClick={() => void submit()}>
        {actionLabel(Boolean(plan), Boolean(review), emptyScope, showPublicPreview, label)}
      </button>
      {!plan && <div className="assistant-local-template">
        <button type="button" className="button secondary" aria-describedby={templateHintId} onClick={useLocalTemplate}>Usar una plantilla local</button>
        <p id={templateHintId} className="section-footnote">No envía nada a {label}. Revisarás las cuentas, las fechas y la divisa antes de calcular.</p>
      </div>}
    </fieldset>
    {busy && <button ref={cancelButton} type="button" className="button secondary" onClick={cancel}>Cancelar operación</button>}
    <p role="status">{busy ? 'Operación en curso.' : notice}</p>
    {error && <p role="alert">{error}</p>}
    {currentResult && <HybridResult result={currentResult} busy={busy} />}
  </details>;
}
