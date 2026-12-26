import { MoneyInput } from './MoneyInput.js';
import { DateField } from './DateField.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type RefObject, type SetStateAction } from 'react';
import { confirmDeleteAllPlanning, confirmGoalDeletion, confirmCommitmentDeletion, type ConfirmFunction } from './goals-confirmations.js';
import { GoalCard } from './GoalCard.js';
import { GoalsAgenda } from './GoalsAgenda.js';
import { CommitmentEditor } from './CommitmentEditor.js';
import { commitmentContextFor, commitmentContextStatus, type CommitmentContext } from './commitment-context.js';
import {
  comparableGoalProjection, goalScenarioHeadingId, linkedGoalScenarioId,
  apiRequest, civilDate, emptyCommitmentDraft, emptyGoalDraft, futureDate, inputAmount, money, monthNow, PlanningApiError, toMinor, goalAmountPreview,
  type ApiPayload, type Commitment, type CommitmentDraft, type Goal, type GoalDraft,
  type PlanningData, type PlanningStatus,
} from './goals-model.js';
import './goals-editorial.css';

export type { CalendarItem } from './goals-model.js';

function showEditor(editor: HTMLDetailsElement | null): void {
  if (!editor) return;
  editor.open = true;
  const owner = document.activeElement;
  requestAnimationFrame(() => {
    if (editor.open && editor.isConnected && document.activeElement === owner) editor.querySelector('input')?.focus();
  });
}

function closeEditor(editor: HTMLDetailsElement | null, heading: string): void {
  if (editor) editor.open = false;
  document.getElementById(heading)?.focus();
}

type EditorProps<T> = {
  editor: RefObject<HTMLDetailsElement | null>;
  editing: boolean;
  draft: T;
  setDraft: Dispatch<SetStateAction<T>>;
  data: PlanningData;
  busy: boolean;
  blocked: boolean;
  error: string;
  onSave: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  onCancel: () => void;
};

function GoalEditor({ editor, editing, draft, setDraft, data, busy, blocked, error, onSave, onCancel }: EditorProps<GoalDraft>) {
  return (
    <details ref={editor} className="panel goals-form-panel">
      <summary>{editing ? 'Editar objetivo de ahorro' : 'Crear objetivo de ahorro'}</summary>
      <p className="setting-hint">Indica la meta y cuánto ya has ahorrado. La aportación mensual es lo que planeas añadir, no un movimiento. Si no indicas otros ingresos o gastos, la proyección usa la referencia histórica.</p>
      <form onSubmit={(event) => { void onSave(event); }}>
        <div className="form-grid goals-form-grid">
          <label className="field-label">Nombre del objetivo
            <input value={draft.name} maxLength={100} required onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, name: value })); }} placeholder="Fondo de emergencia" />
          </label>
          <label className="field-label">Cantidad objetivo ({data.currency})
            <MoneyInput currency={data.currency} minor={goalAmountPreview(draft.targetAmount, false, false)} value={draft.targetAmount} required autoComplete="off" onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, targetAmount: value })); }} placeholder="5000,00" />
          </label>
          <label className="field-label">Ahorro inicial ({data.currency})
            <MoneyInput currency={data.currency} minor={goalAmountPreview(draft.initialAmount)} value={draft.initialAmount} required autoComplete="off" onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, initialAmount: value })); }} />
          </label>
          <label className="field-label">Aportación mensual deseada ({data.currency})
            <MoneyInput currency={data.currency} minor={goalAmountPreview(draft.monthlyContribution)} value={draft.monthlyContribution} required autoComplete="off" onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, monthlyContribution: value })); }} />
          </label>
          <label className="field-label">Fecha objetivo
            <DateField type="date" min={futureDate(1)} value={draft.targetDate} required onValueChange={value => { setDraft((prev) => ({ ...prev, targetDate: value })); }} />
          </label>
        </div>
        <details className="goals-optional-inputs">
          <summary>Ingresos y gastos supuestos (opcional)</summary>
          <div className="form-grid goals-form-grid">
          <label className="field-label">Ingreso mensual supuesto ({data.currency})
            <MoneyInput currency={data.currency} minor={goalAmountPreview(draft.monthlyIncome, true)} value={draft.monthlyIncome} autoComplete="off" onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, monthlyIncome: value })); }} placeholder={'Historial: ' + money(data.history.monthlyIncomeMinor, data.currency)} />
          </label>
          <label className="field-label">Gasto mensual supuesto ({data.currency})
            <MoneyInput currency={data.currency} minor={goalAmountPreview(draft.monthlyExpense)} value={draft.monthlyExpense} autoComplete="off" onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, monthlyExpense: value })); }} placeholder={'Historial: ' + money(data.history.monthlyExpenseMinor, data.currency)} />
          </label>
        </div>
        </details>
        {error ? <p className="form-alert error" role="alert">{error}</p> : null}
        <p className="section-footnote">Se guarda en {data.currency} para {data.accountScope.label}. Guardar con otra divisa no convierte los importes: compruébalos antes de confirmar.</p>
        <div className="button-row">
          <button className="button primary" type="submit" disabled={blocked}>{busy ? 'Guardando…' : editing ? 'Guardar objetivo' : 'Crear objetivo'}</button>
          {editing ? <button className="button secondary" type="button" disabled={busy} onClick={onCancel}>Cancelar edición</button> : null}
        </div>
      </form>
    </details>
  );
}

function GoalsList({ goals, shownGoals, filter, onFilter, busy, editGoal, toggleGoal, deleteGoal, scenarioUnavailable, planningContext, scenarioBlocked }: {
  goals: readonly Goal[];
  shownGoals: readonly Goal[];
  scenarioUnavailable: boolean; planningContext: string; scenarioBlocked: boolean;
  filter: 'all' | PlanningStatus;
  onFilter: (value: 'all' | PlanningStatus) => void;
  busy: boolean;
  editGoal: (goal: Goal, trigger: HTMLButtonElement) => void;
  toggleGoal: (goal: Goal) => void;
  deleteGoal: (goal: Goal) => void;
}) {
  return (
    <section aria-labelledby="goals-list-heading" className="goals-list-section">
      <div className="panel-heading goals-list-heading">
        <h3 id="goals-list-heading" tabIndex={-1}>Tus objetivos ({goals.length})</h3>
        {goals.length > 0 ? <label className="field-label">Estado del objetivo
          <select value={filter} onChange={(event) => onFilter(event.currentTarget.value as typeof filter)}>
            <option value="all">Todos</option><option value="active">Activos</option><option value="paused">En pausa</option>
          </select>
        </label> : null}
      </div>
      {goals.length === 0 ? <p className="muted-copy">Todavía no hay objetivos. Crea uno para ver el ahorro inicial y lo que podrías alcanzar.</p> : null}
      {goals.length > 0 && shownGoals.length === 0 ? <p className="muted-copy">No hay objetivos con ese estado.</p> : null}
      {scenarioUnavailable ? <p id="goal-scenario-unavailable" className="form-alert" tabIndex={-1}>
        Este escenario ya no está disponible. Es posible que el objetivo se haya pausado o eliminado, o que hayan cambiado las cuentas o la divisa. Puedes revisar tus objetivos aquí.
      </p> : null}
      <div className="goals-cards-grid">
        {shownGoals.map((goal) => (
          <GoalCard key={goal.id} goal={goal} busy={busy} planningContext={planningContext} scenarioBlocked={scenarioBlocked} onEdit={(trigger) => editGoal(goal, trigger)}
            onToggle={() => toggleGoal(goal)} onDelete={() => deleteGoal(goal)} />
        ))}
      </div>
    </section>
  );
}

function CommitmentList({ commitments, busy, editBlocked, editCommitment, toggleCommitment, deleteCommitment }: {
  commitments: readonly Commitment[];
  busy: boolean;
  editBlocked: boolean;
  editCommitment: (value: Commitment, trigger: HTMLButtonElement) => void;
  toggleCommitment: (value: Commitment) => void;
  deleteCommitment: (value: Commitment) => void;
}) {
  return (
    <section className="goals-commitment-management" aria-labelledby="commitment-list-heading">
      <div className="panel-heading"><div><h3 id="commitment-list-heading" tabIndex={-1}>Compromisos guardados ({commitments.length})</h3></div></div>
      {commitments.length === 0 ? <p className="muted-copy">Aún no hay compromisos guardados. Los elementos de la agenda pueden incluir también operaciones ya registradas o candidatos no confirmados.</p> : null}
      <div className="commitment-management-list">
        {commitments.map((commitment) => (
          <article className="panel commitment-card" key={commitment.id}>
            <div className="goal-card-top">
              <div><p className="commitment-type">{commitment.direction === 'expense' ? 'Salida prevista' : 'Entrada prevista'}</p><h4>{commitment.title}</h4></div>
              <span className={'status-label ' + (commitment.status === 'active' ? 'status-active' : 'status-paused')}>{commitment.status === 'active' ? 'Activo' : 'En pausa'}</span>
            </div>
            <div className="goal-amount-row"><strong>{money(commitment.amountMinor, commitment.currency)}</strong><span>{commitment.frequency === 'once' ? 'Una vez' : commitment.frequency === 'monthly' ? 'Mensual' : commitment.frequency === 'quarterly' ? 'Trimestral' : 'Anual'} · Desde {civilDate(commitment.date)}</span></div>
            {commitment.notes ? <p className="section-context">{commitment.notes}</p> : null}
            {(!commitment.scopeMatches || !commitment.currencyMatches) ? (
              <p className="form-alert error" role="alert">
                {!commitment.scopeMatches ? 'El ámbito de cuentas guardado ha cambiado. ' : ''}
                {!commitment.currencyMatches ? 'La divisa de análisis ha cambiado. ' : ''}
                Este compromiso queda excluido de la proyección hasta editarlo y confirmar el contexto actual.
              </p>
            ) : null}
            <div className="button-row">
              <button className="button secondary" type="button" disabled={editBlocked} onClick={(event) => editCommitment(commitment, event.currentTarget)}>Editar</button>
              <button className="button secondary" type="button" disabled={busy} onClick={() => toggleCommitment(commitment)}>{commitment.status === 'active' ? 'Pausar' : 'Reanudar'}</button>
              <button className="button danger" type="button" disabled={busy} onClick={() => deleteCommitment(commitment)}>Eliminar</button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function GoalsLoadState({ error, hasData, loading, changingScope, onRetry }: {
  error: string;
  hasData: boolean;
  loading: boolean;
  changingScope: boolean;
  onRetry: () => void;
}) {
  return <>
    {error ? <div className="notice notice-error" role="alert"><div><strong>No se ha podido actualizar la planificación</strong><p>{error}{hasData ? ' Se conserva la última información cargada.' : ''}</p></div><button className="button secondary" type="button" onClick={() => onRetry()}>Reintentar planificación</button></div> : null}
    {changingScope ? <p className="form-alert" role="status">El ámbito ha cambiado. Actualiza los datos antes de guardar con las cuentas nuevas.</p> : null}
    {loading && !hasData ? <p className="muted-copy" role="status">Cargando objetivos y compromisos locales…</p> : null}
  </>;
}

function useGoalScenarioLink(data: PlanningData | undefined, { loading, loadError, changingScope }: {
  loading: boolean; loadError: string; changingScope: boolean;
}): boolean {
  const [requestedScenario] = useState(() => linkedGoalScenarioId(window.location.hash));
  const handledScenario = useRef(false);
  const scenarioReady = Boolean(requestedScenario && data && !loading && !loadError && !changingScope);
  const linkedScenario = scenarioReady && data ? data.goals.find((goal) =>
    goal.id === requestedScenario && comparableGoalProjection(goal, data.currency))?.id ?? null : null;
  const scenarioUnavailable = scenarioReady && !linkedScenario;
  useEffect(() => {
    if (!scenarioReady || handledScenario.current) return;
    const target = document.getElementById(linkedScenario ? goalScenarioHeadingId(linkedScenario) : 'goal-scenario-unavailable');
    if (!target) return;
    handledScenario.current = true;
    // Do not jump after the user has started navigating during the local read.
    const active = document.activeElement;
    if (linkedGoalScenarioId(window.location.hash) !== requestedScenario ||
        (active !== document.body && active !== target)) return;
    const details = target.closest('details.goal-projection-details');
    if (details instanceof HTMLDetailsElement) details.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [linkedScenario, requestedScenario, scenarioReady]);
  return scenarioUnavailable;
}

type PlanningLoadTarget = 'agenda' | 'planning';
interface PlanningQuery {
  month: string;
  target: PlanningLoadTarget;
}

function goalAgendaLoad(data: PlanningData | undefined, query: PlanningQuery, loadError: string, changingScope: boolean,
  reload: (target: PlanningLoadTarget) => void) {
  const error = data && !changingScope && query.target === 'agenda' ? loadError : '';
  const planningError = error ? '' : loadError;
  const items = data?.month === query.month && !changingScope && !loadError ? data.calendarItems : null;
  const onRetry = !planningError && !changingScope ? () => reload('agenda') : undefined;
  return { planningError, agenda: { error, items, onRetry } };
}


function draftForGoal(goal: Goal): GoalDraft {
  return {
    name: goal.name,
    targetAmount: inputAmount(goal.targetAmountMinor),
    initialAmount: inputAmount(goal.initialAmountMinor),
    monthlyContribution: inputAmount(goal.monthlyContributionMinor),
    targetDate: goal.targetDate,
    monthlyIncome: inputAmount(goal.monthlyIncomeMinor),
    monthlyExpense: inputAmount(goal.monthlyExpenseMinor),
  };
}

function goalDraftChanged(draft: GoalDraft, baseline: GoalDraft): boolean {
  return (Object.keys(baseline) as (keyof GoalDraft)[]).some((key) => draft[key] !== baseline[key]);
}

export function GoalsPanel({ confirm, scopeRevision, scopeUpdating, currencyUpdating }: {
  confirm: ConfirmFunction; scopeRevision: number; scopeUpdating: boolean; currencyUpdating: boolean;
}) {
  const [result, setResult] = useState<{ data: PlanningData; revision: number } | null>(null);
  const data = result?.data;
  const changingScope = result !== null && result.revision !== scopeRevision;
  const [query, setQuery] = useState<PlanningQuery>(() => ({ month: monthNow(), target: 'planning' }));
  const { month } = query;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const mutationBlocked = busy || changingScope;
  const [loadError, setLoadError] = useState('');
  const planningContext = useMemo(() => JSON.stringify([scopeRevision, data?.asOfDate, data?.currency, data?.accountScope, data?.history, data?.commitments]), [data, scopeRevision]);
  const scenarioBlocked = [mutationBlocked, loading, scopeUpdating, currencyUpdating, Boolean(loadError)].some(Boolean);
  const [error, setError] = useState('');
  const [errorTarget, setErrorTarget] = useState<'page' | 'goal' | 'commitment'>('page');
  const [notice, setNotice] = useState('');
  const [goalDraft, setGoalDraft] = useState<GoalDraft>(emptyGoalDraft);
  const goalBaseline = useRef(goalDraft);
  const goalDiscardPending = useRef(false);
  const goalTransitionVersion = useRef(0);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [commitmentDraft, setCommitmentDraft] = useState<CommitmentDraft>(emptyCommitmentDraft);
  const commitmentBaseline = useRef(commitmentDraft);
  const commitmentDiscardPending = useRef(false);
  const commitmentTransitionVersion = useRef(0);
  const commitmentDirty = (Object.keys(commitmentDraft) as (keyof CommitmentDraft)[])
    .some((key) => commitmentDraft[key] !== commitmentBaseline.current[key]);
  const [editingCommitmentId, setEditingCommitmentId] = useState<string | null>(null);
  const [commitmentOrigin, setCommitmentOrigin] = useState<CommitmentContext | null>(null);
  const [checkingCommitmentContext, setCheckingCommitmentContext] = useState(false);
  const commitmentContext = commitmentContextFor(data);
  const commitmentStatus = commitmentContextStatus(commitmentContext, commitmentOrigin,
    [scopeUpdating, currencyUpdating, changingScope, checkingCommitmentContext]);
  const commitmentBlocked = mutationBlocked || commitmentStatus !== 'ready';
  const [goalFilter, setGoalFilter] = useState<'all' | PlanningStatus>('all');
  const goalEditor = useRef<HTMLDetailsElement>(null);
  const commitmentEditor = useRef<HTMLDetailsElement>(null);

  useLayoutEffect(() => {
    goalTransitionVersion.current += 1;
  }, [mutationBlocked, scopeRevision]);

  useLayoutEffect(() => {
    commitmentTransitionVersion.current += 1;
  }, [scopeRevision, scopeUpdating, currencyUpdating, checkingCommitmentContext, commitmentStatus, busy]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    void (async () => {
      try {
        const response = await fetch('/api/v1/planning?month=' + encodeURIComponent(query.month), {
          signal: controller.signal, headers: { Accept: 'application/json' },
        });
        const payload = await response.json() as ApiPayload<PlanningData>;
        if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'No se pudo consultar la planificación local.');
        if (controller.signal.aborted) return;
        setResult({ data: payload.data, revision: scopeRevision });
        setCheckingCommitmentContext(false);
        setLoadError('');
      } catch (caught) {
        if (!controller.signal.aborted) setLoadError(caught instanceof Error ? caught.message : 'No se pudo consultar la planificación local.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [query, scopeRevision]);

  const scenarioUnavailable = useGoalScenarioLink(data, { loading, loadError, changingScope });
  const { planningError, agenda } = goalAgendaLoad(data, query, loadError, changingScope, reload);

  const shownGoals = (data?.goals ?? []).filter((goal) => goalFilter === 'all' || goal.status === goalFilter);
  const goalError = errorTarget === 'goal' ? error : '';
  const commitmentError = errorTarget === 'commitment' ? error : '';
  const sortedCommitments = useMemo(() => [...(data?.commitments ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title)), [data?.commitments]);

  function changeMonth(value: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || value === month) return;
    setLoading(true);
    setLoadError('');
    setQuery({ month: value, target: 'agenda' });
  }

  function reload(target: PlanningLoadTarget = 'planning') {
    setLoading(true);
    setLoadError('');
    setQuery((previous) => ({ ...previous, target }));
  }

  async function runMutation(url: string, method: string, body: unknown, success: string, target: typeof errorTarget = 'page'): Promise<boolean> {
    if (mutationBlocked) return false;
    setErrorTarget(target);
    setBusy(true); setError(''); setNotice('');
    try {
      await apiRequest<unknown>(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      setNotice(success);
      reload();
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'La operación no se pudo completar.');
      if (target === 'commitment' && caught instanceof PlanningApiError && caught.code === 'PLANNING_CONTEXT_CHANGED') {
        setCheckingCommitmentContext(true);
        reload();
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveGoal(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (goalDiscardPending.current) return;
    try {
      const body = {
        name: goalDraft.name.trim(),
        targetAmountMinor: toMinor(goalDraft.targetAmount, 'Objetivo', false, false),
        initialAmountMinor: toMinor(goalDraft.initialAmount, 'Ahorro inicial'),
        monthlyContributionMinor: toMinor(goalDraft.monthlyContribution, 'Aportación mensual'),
        targetDate: goalDraft.targetDate,
        monthlyIncomeMinor: goalDraft.monthlyIncome.trim() ? toMinor(goalDraft.monthlyIncome, 'Ingreso mensual supuesto', true) : null,
        monthlyExpenseMinor: goalDraft.monthlyExpense.trim() ? toMinor(goalDraft.monthlyExpense, 'Gasto mensual supuesto') : null,
      };
      const saved = await runMutation(editingGoalId ? '/api/v1/planning/goals/' + editingGoalId : '/api/v1/planning/goals',
        editingGoalId ? 'PUT' : 'POST', body, editingGoalId ? 'Objetivo actualizado y recalculado con el ámbito actual.' : 'Objetivo guardado localmente.', 'goal');
      if (!saved) return;
      replaceGoalDraft();
      closeEditor(goalEditor.current, 'goals-list-heading');
    } catch (caught) {
      setErrorTarget('goal');
      setError(caught instanceof Error ? caught.message : 'Revisa los datos del objetivo.');
    }
  }

  function updateCommitmentDraft(update: SetStateAction<CommitmentDraft>): void {
    setCommitmentOrigin((original) => original ?? commitmentContext);
    setCommitmentDraft(update);
  }

  function replaceCommitmentDraft(draft = emptyCommitmentDraft(), id: string | null = null, origin: CommitmentContext | null = null): void {
    commitmentBaseline.current = draft;
    setCommitmentOrigin(origin);
    setCommitmentDraft(draft);
    setEditingCommitmentId(id);
  }

  async function saveCommitment(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (commitmentBlocked || !commitmentContext || commitmentDiscardPending.current) return;
    try {
      const body = {
        title: commitmentDraft.title.trim(),
        amountMinor: toMinor(commitmentDraft.amount, 'Importe del compromiso', false, false),
        date: commitmentDraft.date,
        direction: commitmentDraft.direction,
        frequency: commitmentDraft.frequency,
        notes: commitmentDraft.notes.trim(),
        expectedContext: commitmentOrigin ?? commitmentContext,
      };
      const saved = await runMutation(editingCommitmentId ? '/api/v1/planning/commitments/' + editingCommitmentId : '/api/v1/planning/commitments',
        editingCommitmentId ? 'PUT' : 'POST', body, editingCommitmentId ? 'Compromiso actualizado.' : 'Compromiso guardado como hipótesis local.', 'commitment');
      if (!saved) return;
      replaceCommitmentDraft();
      closeEditor(commitmentEditor.current, 'commitment-list-heading');
    } catch (caught) {
      setErrorTarget('commitment');
      setError(caught instanceof Error ? caught.message : 'Revisa los datos del compromiso.');
    }
  }

  function replaceGoalDraft(draft = emptyGoalDraft(), id: string | null = null): void {
    goalBaseline.current = draft;
    setGoalDraft(draft);
    setEditingGoalId(id);
  }

  async function openGoal(goal: Goal | null, trigger: HTMLButtonElement): Promise<void> {
    const editor = goalEditor.current;
    if (!editor || mutationBlocked || goalDiscardPending.current) return;
    const id = goal?.id ?? null;
    if (id === editingGoalId) {
      showEditor(editor);
      return;
    }
    const version = goalTransitionVersion.current;
    const dirty = goalDraftChanged(goalDraft, goalBaseline.current);
    if (dirty) {
      goalDiscardPending.current = true;
      trigger.focus();
      try {
        const accepted = await confirm('¿Descartar los cambios del objetivo?',
          'Se perderán solo los cambios sin guardar de este formulario.', 'Descartar cambios');
        if (!accepted || !editor.isConnected || version !== goalTransitionVersion.current) return;
      } finally {
        goalDiscardPending.current = false;
      }
    }
    replaceGoalDraft(goal ? draftForGoal(goal) : emptyGoalDraft(), id);
    setError('');
    if (goal) setNotice('');
    if (!dirty) {
      showEditor(editor);
      return;
    }
    // The shared dialog restores its opener first, including on confirmation.
    window.setTimeout(() => {
      if (editor.isConnected && version === goalTransitionVersion.current &&
          (document.activeElement === trigger || document.activeElement === document.body)) showEditor(editor);
    }, 0);
  }

  async function askBeforeDiscardingCommitment(trigger: HTMLButtonElement, editor: HTMLDetailsElement, version: number): Promise<boolean> {
    commitmentDiscardPending.current = true;
    trigger.focus();
    try {
      const confirmed = await confirm('¿Descartar los cambios del compromiso?',
        'Se perderán solo los cambios sin guardar de este formulario.', 'Descartar cambios');
      return confirmed && editor.isConnected && version === commitmentTransitionVersion.current;
    } finally {
      commitmentDiscardPending.current = false;
    }
  }

  async function editCommitment(commitment: Commitment, trigger: HTMLButtonElement): Promise<void> {
    const editor = commitmentEditor.current;
    if (!editor || commitmentBlocked || !commitmentContext || commitmentDiscardPending.current) return;
    if (commitment.id === editingCommitmentId) {
      showEditor(editor);
      return;
    }
    const version = commitmentTransitionVersion.current;
    if (commitmentDirty && !await askBeforeDiscardingCommitment(trigger, editor, version)) return;
    replaceCommitmentDraft({
      title: commitment.title,
      amount: inputAmount(commitment.amountMinor),
      date: commitment.date,
      direction: commitment.direction,
      frequency: commitment.frequency,
      notes: commitment.notes ?? '',
    }, commitment.id, commitmentContext);
    setError(''); setNotice('');
    if (!commitmentDirty) {
      showEditor(editor);
      return;
    }
    // Focus the new form only after the dialog has restored its opener.
    window.setTimeout(() => {
      if (editor.isConnected && version === commitmentTransitionVersion.current &&
          (document.activeElement === trigger || document.activeElement === document.body)) showEditor(editor);
    }, 0);
  }

  function cancelGoal(): void {
    replaceGoalDraft();
    setError('');
    closeEditor(goalEditor.current, 'goals-list-heading');
  }
  function refreshCommitmentContext(): void {
    setCheckingCommitmentContext(true);
    reload();
  }

  async function cancelCommitment(trigger: HTMLButtonElement): Promise<void> {
    const editor = commitmentEditor.current;
    if (!editor || busy || commitmentDiscardPending.current) return;
    if (commitmentDirty && !await askBeforeDiscardingCommitment(trigger, editor, commitmentTransitionVersion.current)) return;
    replaceCommitmentDraft();
    setError('');
    closeEditor(editor, 'commitment-list-heading');
  }
  function toggleGoal(goal: Goal): void {
    const active = goal.status === 'active';
    void runMutation('/api/v1/planning/goals/' + goal.id + '/status', 'PATCH', { status: active ? 'paused' : 'active' }, active ? 'Objetivo pausado.' : 'Objetivo reanudado.');
  }
  function deleteGoal(goal: Goal): void {
    void confirmGoalDeletion(confirm, goal.name, () => runMutation('/api/v1/planning/goals/' + goal.id, 'DELETE', undefined, 'Objetivo eliminado.'));
  }
  function toggleCommitment(commitment: Commitment): void {
    const active = commitment.status === 'active';
    void runMutation('/api/v1/planning/commitments/' + commitment.id + '/status', 'PATCH', { status: active ? 'paused' : 'active' }, active ? 'Compromiso pausado.' : 'Compromiso reanudado.');
  }
  function deleteCommitment(commitment: Commitment): void {
    void confirmCommitmentDeletion(confirm, commitment.title, () => runMutation('/api/v1/planning/commitments/' + commitment.id, 'DELETE', undefined, 'Compromiso eliminado.'));
  }

  async function deleteAllPlanningData(): Promise<void> {
    const accepted = await confirmDeleteAllPlanning(confirm);
    if (!accepted) return;
    const deleted = await runMutation('/api/v1/planning/reset', 'POST', { confirmation: 'DELETE_PLANNING_DATA' }, 'Planificación local eliminada.');
    if (!deleted) return;
    replaceGoalDraft();
    replaceCommitmentDraft();
  }


  return (
    <section className="content-section goals-page" aria-labelledby="goals-heading">
      <div className="section-heading goals-page-heading">
        <div>
          <h2 id="goals-heading">Objetivos de ahorro y compromisos</h2>
          <p className="section-context">Los objetivos y compromisos se guardan en este equipo sin generar pagos ni movimientos.</p>
        </div>
      </div>

      {data ? <nav className="goals-jump" aria-label="En esta sección">
        <button className="button primary" type="button" disabled={mutationBlocked}
          onClick={(event) => { void openGoal(null, event.currentTarget); }}>Nuevo objetivo</button>
        <a href="#commitment-list-heading" onClick={() => document.getElementById('commitment-list-heading')?.focus()}>Compromisos</a>
        <a href="#agenda-heading" onClick={() => document.getElementById('agenda-heading')?.focus()}>Agenda</a>
      </nav> : null}
      <GoalsLoadState error={planningError} hasData={Boolean(data)} loading={loading} changingScope={changingScope} onRetry={reload} />
      {error && errorTarget === 'page' ? <p className="form-alert error" role="alert">{error}</p> : null}
      {notice ? <p className="form-alert success" role="status">{notice}</p> : null}
      {data ? (
        <>
          <div className="planning-context-strip" aria-label="Contexto de la planificación">
            <span><strong>Divisa</strong> {data.currency}</span>
            <span><strong>Cuentas</strong> {data.accountScope.label}</span>
            <span><strong>Historial</strong> {civilDate(data.history.startDate)} – {civilDate(data.history.endDate)}</span>
            <a href="#account-scope-heading" onClick={() => document.getElementById('account-scope-heading')?.focus()}>Cambiar cuentas del análisis</a>
          </div>
          {data.warnings.length ? <ul className="warning-list goals-warning-list">{[...new Set(data.warnings)].map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}

          <GoalsList goals={data.goals} shownGoals={shownGoals} filter={goalFilter} onFilter={setGoalFilter}
            busy={mutationBlocked} editGoal={(goal, trigger) => { void openGoal(goal, trigger); }} toggleGoal={toggleGoal} deleteGoal={deleteGoal}
            scenarioUnavailable={scenarioUnavailable} planningContext={planningContext} scenarioBlocked={scenarioBlocked} />

          <GoalEditor editor={goalEditor} draft={goalDraft} setDraft={setGoalDraft} editing={Boolean(editingGoalId)}
            data={data} busy={busy} blocked={mutationBlocked} error={goalError} onSave={saveGoal} onCancel={cancelGoal} />

          <details className="panel goals-history-summary">
            <summary>Flujo mensual de referencia</summary>
            <p className="section-context">La referencia usa la mediana del historial indicado. Los meses sin movimientos cuentan como cero. No son ingresos ni gastos futuros confirmados.</p>
            <div className="goals-history-metrics">
              <div><span>Ingreso observado mediano</span><strong>{money(data.history.monthlyIncomeMinor, data.currency)}</strong></div>
              <div><span>Gasto observado mediano</span><strong>{money(data.history.monthlyExpenseMinor, data.currency)}</strong></div>
              <div><span>Meses sin movimientos</span><strong>{data.history.emptyMonths} de 12</strong></div>
            </div>
          </details>

          <CommitmentList commitments={sortedCommitments} busy={mutationBlocked} editBlocked={commitmentBlocked} editCommitment={(commitment, trigger) => { void editCommitment(commitment, trigger); }}
            toggleCommitment={toggleCommitment} deleteCommitment={deleteCommitment} />

          <CommitmentEditor editor={commitmentEditor} draft={commitmentDraft} setDraft={updateCommitmentDraft}
            editing={Boolean(editingCommitmentId)} dirty={commitmentDirty} data={data} busy={busy} blocked={commitmentBlocked}
            status={commitmentStatus} draftCurrency={commitmentOrigin?.currency ?? data.currency}
            error={commitmentError} onSave={saveCommitment} onCancel={(trigger) => { void cancelCommitment(trigger); }} onRefresh={refreshCommitmentContext} />

          <GoalsAgenda {...agenda} month={month} onMonth={changeMonth} loading={loading} />

          <details className="panel planning-data-management">
            <summary>Datos locales, ámbito y copias de seguridad</summary>
            <p>Los objetivos y compromisos se guardan en <code>planning-data.json</code> en el directorio de datos de la API, con escritura atómica y permisos restrictivos. El archivo se guarda por separado de las cuentas y los movimientos del presupuesto.</p>
            <p>El backup cifrado unificado incluye los objetivos y compromisos. La exportación portable permite consultarlos, pero no restaurarlos. Borrar la planificación aquí no modifica los movimientos registrados.</p>
            {data.notes.map((note) => <p key={note}>{note}</p>)}
            <div className="button-row"><button className="button danger" type="button" disabled={mutationBlocked} onClick={() => { void deleteAllPlanningData(); }}>Borrar planificación local</button></div>
          </details>
        </>
      ) : null}
    </section>
  );
}

