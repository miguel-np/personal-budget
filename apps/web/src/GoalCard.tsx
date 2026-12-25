import { formatCivilDate, getFinanceLocale, isCivilDate } from './finance-format.js';
import { MoneyInput } from './MoneyInput.js';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest, civilDate, goalScenarioHeadingId, inputAmount, money, toMinor, goalAmountPreview, type Goal, type GoalProjection } from './goals-model.js';

interface GoalScenarioResponse {
  saved: false;
  label: string;
  inputs: { monthlyContributionMinor: number; monthlyIncomeMinor: number; monthlyExpenseMinor: number };
  projection: GoalProjection;
}

function GoalScenarioFeedback({ blocked, error, notice }: { blocked: boolean; error: string; notice: string }) {
  if (blocked) return null;
  return <>
    {error ? <p className="form-alert error" role="alert">{error}</p> : null}
    {notice ? <p className="form-alert" role="status">{notice}</p> : null}
  </>;
}

function GoalScenarioComparator({ goal, baseline, planningContext, blocked }: {
  goal: Goal; baseline: GoalProjection; planningContext: string; blocked: boolean;
}) {
  const initialRow = baseline.monthlyProjection[0];
  const [contribution, setContribution] = useState(inputAmount(goal.monthlyContributionMinor));
  const [income, setIncome] = useState(inputAmount(goal.monthlyIncomeMinor ?? initialRow?.incomeMinor ?? 0));
  const [expense, setExpense] = useState(inputAmount(goal.monthlyExpenseMinor ?? initialRow?.expenseMinor ?? 0));
  const contextKey = JSON.stringify([planningContext, baseline]);
  const currentContext = useRef(contextKey);
  const activeRequest = useRef<{ controller: AbortController; contextKey: string } | null>(null);
  const [storedScenario, setScenario] = useState<{ contextKey: string; result: GoalScenarioResponse } | null>(null);
  const scenario = !blocked && storedScenario?.contextKey === contextKey ? storedScenario.result : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const controlsBlocked = busy || blocked;

  useLayoutEffect(() => {
    const changed = currentContext.current !== contextKey;
    currentContext.current = contextKey;
    const pending = activeRequest.current;
    if (changed || blocked) {
      if (pending) {
        activeRequest.current = null;
        pending.controller.abort();
        setBusy(false);
      }
      if (changed || pending) { setScenario(null); setError(''); }
      if ((changed && storedScenario) || pending) setNotice('La planificación ha cambiado. Vuelve a comparar el escenario.');
    }
  }, [contextKey, blocked, storedScenario]);

  useEffect(() => () => { activeRequest.current?.controller.abort(); activeRequest.current = null; }, []);

  async function compare(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (controlsBlocked || activeRequest.current) return;
    const pending = { controller: new AbortController(), contextKey };
    activeRequest.current = pending;
    setBusy(true); setError(''); setNotice('');
    try {
      const inputs = {
        monthlyContributionMinor: toMinor(contribution, 'Aportación del escenario'),
        monthlyIncomeMinor: toMinor(income, 'Ingreso del escenario', true),
        monthlyExpenseMinor: toMinor(expense, 'Gasto del escenario'),
      };
      const result = await apiRequest<GoalScenarioResponse>('/api/v1/planning/goals/' + goal.id + '/simulate', {
        method: 'POST', body: JSON.stringify(inputs), signal: pending.controller.signal,
      });
      if (activeRequest.current !== pending || pending.controller.signal.aborted || currentContext.current !== pending.contextKey) return;
      setScenario({ contextKey: pending.contextKey, result });
      setNotice('Escenario calculado localmente. No se ha guardado ni cambiado el objetivo.');
    } catch (caught) {
      if (activeRequest.current === pending && !pending.controller.signal.aborted) {
        setScenario(null);
        setError(caught instanceof Error ? caught.message : 'No se pudo comparar el escenario.');
      }
    } finally {
      if (activeRequest.current === pending) {
        activeRequest.current = null;
        setBusy(false);
      }
    }
  }

  const diff = scenario ? scenario.projection.projectedBalanceMinor - baseline.projectedBalanceMinor : 0;
  return (
    <section className="goal-scenario-comparator" aria-labelledby={goalScenarioHeadingId(goal.id)}>
      <h5 id={goalScenarioHeadingId(goal.id)} tabIndex={-1}>Comparar otro escenario <span className="sr-only">de {goal.name}</span></h5>
      <p className="section-footnote">Prueba aportación e ingresos/gastos alternativos manteniendo el mismo objetivo y los compromisos activos. Solo se simula; el objetivo guardado no cambia.</p>
      <form className="form-grid goals-scenario-form" onSubmit={(event) => { void compare(event); }}>
        <label className="field-label">Aportación mensual ({goal.currency})
          <MoneyInput currency={goal.currency} minor={goalAmountPreview(contribution)} disabled={controlsBlocked} value={contribution} required onChange={(event) => { setContribution(event.currentTarget.value); setScenario(null); setNotice(''); setError(''); }} />
        </label>
        <label className="field-label">Ingreso mensual supuesto ({goal.currency})
          <MoneyInput currency={goal.currency} minor={goalAmountPreview(income, true)} disabled={controlsBlocked} value={income} required onChange={(event) => { setIncome(event.currentTarget.value); setScenario(null); setNotice(''); setError(''); }} />
        </label>
        <label className="field-label">Gasto mensual supuesto ({goal.currency})
          <MoneyInput currency={goal.currency} minor={goalAmountPreview(expense)} disabled={controlsBlocked} value={expense} required onChange={(event) => { setExpense(event.currentTarget.value); setScenario(null); setNotice(''); setError(''); }} />
        </label>
        <div className="scenario-submit"><button className="button secondary" type="submit" disabled={controlsBlocked}>{busy ? 'Calculando…' : 'Comparar escenario'}</button></div>
      </form>
      <GoalScenarioFeedback blocked={blocked} error={error} notice={notice} />
      {scenario ? (
        <div className="scenario-comparison-grid" aria-live="polite">
          <article className="scenario-result">
            <p className="scenario-label">Objetivo guardado</p>
            <strong>{money(baseline.projectedBalanceMinor, goal.currency)}</strong>
            <span>{baseline.estimatedCompletionDate ? 'Alcanza la meta: ' + civilDate(baseline.estimatedCompletionDate) : 'No alcanza la meta con los supuestos guardados'}</span>
          </article>
          <article className="scenario-result scenario-result-custom">
            <p className="scenario-label">Escenario sin guardar</p>
            <strong>{money(scenario.projection.projectedBalanceMinor, goal.currency)}</strong>
            <span>{scenario.projection.estimatedCompletionDate ? 'Alcanza la meta: ' + civilDate(scenario.projection.estimatedCompletionDate) : 'No alcanza la meta con estos supuestos'}</span>
            <span className="scenario-difference">Diferencia respecto al objetivo guardado: {diff > 0 ? '+' : diff < 0 ? '−' : ''}{money(Math.abs(diff), goal.currency)}</span>
          </article>
          {scenario.projection.warnings.length ? <ul className="warning-list scenario-warnings">{scenario.projection.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}
        </div>
      ) : null}
    </section>
  );
}

function monthsLabel(months: number): string {
  return months === 1 ? '1 mes' : months + ' meses';
}

function percent(value: number): string {
  return new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(value) + ' %';
}

function GoalMetrics({ goal, projection }: { goal: Goal; projection: GoalProjection | null }) {
  return (
    <dl className="goal-metrics goal-primary-metrics">
      <div><dt>Ahorro inicial registrado</dt><dd>{money(goal.initialAmountMinor, goal.currency)}</dd></div>
      <div><dt>Aportación prevista al mes</dt><dd>{money(goal.monthlyContributionMinor, goal.currency)}</dd></div>
      <div><dt>Estimación para {civilDate(goal.targetDate)}</dt><dd>{projection ? money(projection.projectedBalanceMinor, goal.currency) : 'Sin proyección'}</dd></div>
    </dl>
  );
}

function GoalProgress({ goal, projection }: { goal: Goal; projection: GoalProjection | null }) {
  const progress = projection?.progressPercent ?? Math.min(100, goal.initialAmountMinor / goal.targetAmountMinor * 100);
  return (
    <div className="goal-progress-comparison">
      <div className="goal-progress-wrap">
        <div><span>Ahorro inicial registrado</span><strong>{percent(progress)}</strong></div>
        <progress className="goal-progress" aria-label={'Ahorro inicial registrado para ' + goal.name} max={100} value={Math.max(0, Math.min(100, progress))} />
      </div>
      {projection ? <div className="goal-progress-wrap goal-projected-progress">
        <div><span>Proyección para la fecha objetivo</span><strong>{percent(projection.projectedProgressPercent)}</strong></div>
        <progress className="goal-progress" aria-label={'Progreso estimado para ' + goal.name} max={100} value={Math.max(0, Math.min(100, projection.projectedProgressPercent))} />
      </div> : null}
    </div>
  );
}

function GoalProjectionDetails({ goal, projection, planningContext, scenarioBlocked }: {
  goal: Goal; projection: GoalProjection; planningContext: string; scenarioBlocked: boolean;
}) {
  return (
    <details className="goal-projection-details">
      <summary>Ver evolución mensual y supuestos</summary>
      <GoalProgress goal={goal} projection={projection} />
      <dl className="goal-metrics goal-detail-metrics">
        <div><dt>Aportación necesaria aprox.</dt><dd>{projection.requiredMonthlyContributionMinor === null ? 'No calculable' : money(projection.requiredMonthlyContributionMinor, goal.currency) + '/mes'}</dd></div>
        <div><dt>Ritmo vs. necesario</dt><dd>{projection.requiredMonthlyContributionMinor === null ? 'No calculable' : goal.monthlyContributionMinor >= projection.requiredMonthlyContributionMinor ? '+' + money(goal.monthlyContributionMinor - projection.requiredMonthlyContributionMinor, goal.currency) + '/mes' : '−' + money(projection.requiredMonthlyContributionMinor - goal.monthlyContributionMinor, goal.currency) + '/mes'}</dd></div>
      </dl>
      <p className="section-footnote">Máximo estimado según el efectivo disponible: {money(projection.maximumAchievableBalanceMinor, goal.currency)}. Horizonte: {monthsLabel(projection.months)}.</p>
      {projection.monthlyProjection.length ? (
        <div className="goal-projection-table-wrap" role="region" tabIndex={0} aria-label={'Proyección mensual de ' + goal.name}>
          <table className="goal-projection-table" aria-label={'Proyección de ' + goal.name}>
            <thead><tr><th scope="col">Mes</th><th scope="col">Efectivo disponible</th><th scope="col">Compromisos</th><th scope="col">Aportación</th><th scope="col">Saldo estimado</th></tr></thead>
            <tbody>{projection.monthlyProjection.map((row) => (
              <tr key={row.month}>
                <th scope="row">{row.month}</th>
                <td>{money(row.availableCashMinor, goal.currency)}</td>
                <td>{money(row.commitmentIncomeMinor - row.commitmentExpenseMinor, goal.currency)}</td>
                <td>{money(row.actualContributionMinor, goal.currency)}</td>
                <td>{money(row.projectedBalanceMinor, goal.currency)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="muted-copy">No hay meses completos antes de la fecha objetivo.</p>}
      <h5>Supuestos del cálculo</h5>
      <ul className="assumption-list">{projection.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul>
      <GoalScenarioComparator key={goal.id + ':' + goal.updatedAt} goal={goal} baseline={projection} planningContext={planningContext} blocked={scenarioBlocked} />
    </details>
  );
}

function GoalCalculationNote({ projection }: { projection: GoalProjection }) {
  const calculationDate = isCivilDate(projection.asOfDate) ? formatCivilDate(projection.asOfDate) : null;
  return (
    <p className="section-footnote">
      {calculationDate ? <span>Fecha de cálculo: <span lang={getFinanceLocale() === 'en-GB' ? 'en-GB' : undefined}>{calculationDate}</span></span>
        : <span>Fecha de cálculo no disponible.</span>}
      {calculationDate ? '. ' : ' '}<span>La estimación no es una garantía.</span>
    </p>
  );
}

export function GoalCard({ goal, busy, planningContext, scenarioBlocked, onEdit, onToggle, onDelete }: {
  goal: Goal;
  busy: boolean;
  planningContext: string;
  scenarioBlocked: boolean;
  onEdit: (trigger: HTMLButtonElement) => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const projection = goal.projection;
  return (
    <article className="panel goal-card">
      <div className="goal-card-top">
        <div><h4>{goal.name}</h4></div>
        <span className={'status-label ' + (goal.status === 'active' ? 'status-active' : 'status-paused')}>{goal.status === 'active' ? 'Activo' : 'En pausa'}</span>
      </div>
      <div className="goal-amount-row"><strong>{money(goal.targetAmountMinor, goal.currency)}</strong><span>Objetivo · {civilDate(goal.targetDate)}</span></div>
      <GoalMetrics goal={goal} projection={projection} />
      {projection ? (
        <>
          <p className="goal-outcome">{projection.goalReachedInitially
            ? 'El saldo inicial ya alcanza el objetivo.'
            : projection.estimatedCompletionDate
              ? 'Finalización estimada: ' + civilDate(projection.estimatedCompletionDate)
              : projection.achievableUnderCashFlow
                ? 'El flujo estimado podría permitir alcanzar la meta; la aportación configurada se queda corta.'
                : 'La meta no es alcanzable con los supuestos actuales.'}</p>
          {projection.projectedBalanceMinor < projection.targetAmountMinor
            ? <p className="goal-outcome"><strong>Faltarían {money(projection.targetAmountMinor - projection.projectedBalanceMinor, goal.currency)}</strong> para alcanzar el objetivo en la fecha elegida.</p>
            : null}
          <GoalCalculationNote projection={projection} />
          {projection.warnings.length ? <ul className="warning-list">{projection.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}
        </>
      ) : <p className="section-footnote">No se genera una proyección: {goal.planningWarnings.join(' ') || 'el objetivo está en pausa o falta un ámbito válido.'}</p>}
      {(!goal.scopeMatches || !goal.currencyMatches) ? <p className="form-alert error" role="alert">El contexto guardado no coincide con la configuración actual. Edita el objetivo para revisar los importes y confirmar el contexto nuevo. No se convierte el importe automáticamente.</p> : null}
      {projection ? <GoalProjectionDetails goal={goal} projection={projection} planningContext={planningContext} scenarioBlocked={scenarioBlocked} /> : (
        <details className="goal-projection-details">
          <summary>Ver progreso registrado</summary>
          <GoalProgress goal={goal} projection={null} />
        </details>
      )}
      <div className="button-row goal-actions">
        <button className="button secondary" type="button" disabled={busy} onClick={(event) => onEdit(event.currentTarget)}>Editar</button>
        <button className="button secondary" type="button" disabled={busy} onClick={onToggle}>{goal.status === 'active' ? 'Pausar' : 'Reanudar'}</button>
        <button className="button danger" type="button" disabled={busy} onClick={onDelete}>Eliminar</button>
      </div>
    </article>
  );
}
