import { useEffect, useId, useRef, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { isCivilDate } from './finance-format.js';
import { apiRequest, civilDate, comparableGoalProjection, goalScenarioHref, money, monthNow, monthTitle, type Goal, type GoalProjection, type PlanningData } from './goals-model.js';

function firstCashLimitedMonth(goal: Goal, projection: GoalProjection) {
  if (projection.goalReachedInitially || projection.targetAmountMinor !== goal.targetAmountMinor ||
      projection.targetDate !== goal.targetDate || !isCivilDate(projection.asOfDate) ||
      !isCivilDate(goal.targetDate) || !Array.isArray(projection.monthlyProjection)) return undefined;
  // A lower contribution in the month the goal is reached can simply be the amount still needed.
  return projection.monthlyProjection.find((row) =>
    isCivilDate(row.month + '-01') && row.month > projection.asOfDate.slice(0, 7) && row.month <= goal.targetDate.slice(0, 7) &&
    Number.isSafeInteger(row.actualContributionMinor) && row.actualContributionMinor >= 0 &&
    Number.isSafeInteger(row.plannedContributionMinor) && row.plannedContributionMinor === goal.monthlyContributionMinor &&
    row.actualContributionMinor < row.plannedContributionMinor &&
    Number.isSafeInteger(row.availableCashMinor) && row.actualContributionMinor === Math.max(0, row.availableCashMinor) &&
    Number.isSafeInteger(row.projectedBalanceMinor) && row.projectedBalanceMinor >= row.actualContributionMinor &&
    row.projectedBalanceMinor < goal.targetAmountMinor,
  );
}

function GoalReview({ goal, projection, data }: { goal: Goal; projection: GoalProjection; data: PlanningData }) {
  const required = projection.requiredMonthlyContributionMinor;
  const limitedMonth = firstCashLimitedMonth(goal, projection);
  return (
    <div className="assistant-spending-result">
      <h4>{goal.name}</h4>
      <p>{data.accountScope.label} · {goal.currency} · Meta: {money(goal.targetAmountMinor, goal.currency)} para el {civilDate(goal.targetDate)}.</p>
      <dl className="assistant-stats">
        <div><dt>Ahorro inicial registrado</dt><dd>{money(goal.initialAmountMinor, goal.currency)}</dd></div>
        <div><dt>Aportación mensual prevista</dt><dd>{money(goal.monthlyContributionMinor, goal.currency)}</dd></div>
        <div><dt>Ahorro estimado para la fecha objetivo</dt><dd>{money(projection.projectedBalanceMinor, goal.currency)}</dd></div>
      </dl>
      {limitedMonth ? <p><strong>Primera aportación limitada en la simulación:</strong> {monthTitle(limitedMonth.month)}, {money(limitedMonth.actualContributionMinor, goal.currency)} estimados frente a {money(limitedMonth.plannedContributionMinor, goal.currency)} previstos. El efectivo estimado disponible limita esa aportación. No es una aportación registrada ni una garantía.</p> : null}
      {required !== null && !projection.goalReachedInitially ? <p>Aportación mensual necesaria estimada: {money(required, goal.currency)}. No implica que el flujo de caja permita aportarla.</p> : null}
      <p>Estimación al {civilDate(projection.asOfDate)}. El ahorro inicial lo indicaste tú; no se contrasta con el saldo de una cuenta. No se reserva ni se mueve dinero.</p>
      {goal.planningWarnings.length || projection.warnings.length || projection.assumptions.length ? <details>
        <summary>Ver supuestos y avisos</summary>
        {[...new Set([...goal.planningWarnings, ...projection.warnings, ...projection.assumptions])].map((line) => <p key={line}>{line}</p>)}
      </details> : null}
      <p><a href={goalScenarioHref(goal.id)}>Comparar otro escenario de {goal.name}</a> sin guardar cambios.</p>
    </div>
  );
}

export function AssistantGoalTask() {
  const [data, setData] = useState<PlanningData | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const scopeHint = useId();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const available = data ? data.goals.filter((goal) => comparableGoalProjection(goal, data.currency)) : [];
  const selected = available.find((goal) => goal.id === selectedId);

  async function load() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true); setData(null); setSelectedId(''); setError(false);
    try {
      const result = await apiRequest<PlanningData>('/api/v1/planning?month=' + encodeURIComponent(monthNow()), { signal: controller.signal });
      if (!controller.signal.aborted) setData(result);
    } catch { if (!controller.signal.aborted) setError(true); }
    finally {
      if (!controller.signal.aborted) { request.current = null; setLoading(false); }
    }
  }

  return (
    <section className="panel assistant-panel assistant-spending" aria-labelledby="assistant-goal-heading">
      <div>
        <h3 id="assistant-goal-heading" tabIndex={-1}>Revisar un objetivo de ahorro</h3>
        <p>Consulta lo que has registrado y lo que podrías alcanzar según el plan actual. Los datos se quedan en tu equipo y no se modifica el objetivo.</p>
      </div>
      <div><button type="button" className="button primary" aria-disabled={loading} onClick={() => { void load(); }}>
        {error ? 'Volver a consultar objetivos' : 'Consultar objetivos'}
      </button></div>
      {loading ? <LoadingState compact message="Consultando los objetivos locales…" /> : null}
      {error ? <FeedbackMessage tone="error" title="No se pudieron consultar los objetivos">Comprueba la conexión local y vuelve a intentarlo.</FeedbackMessage> : null}
      <div role="status" className="sr-only">{data ? 'Consulta de objetivos disponible.' : null}</div>
      {data && available.length === 0 ? <EmptyState title="No hay objetivos activos comparables"
        body="Solo se muestran objetivos activos con una estimación disponible y la misma divisa y cuentas. Revisa el estado o los datos en Objetivos." /> : null}
      {available.length > 0 ? <>
        <label className="field-label">Objetivo a revisar
          <select aria-describedby={scopeHint} value={selectedId} onChange={(event) => setSelectedId(event.currentTarget.value)}>
            <option value="">Elige un objetivo</option>
            {available.map((goal) => <option key={goal.id} value={goal.id}>{goal.name}</option>)}
          </select>
        </label>
        <p id={scopeHint} className="section-footnote">
          Solo aparecen objetivos activos con una estimación para las cuentas y la divisa actuales.
        </p>
      </> : null}
      {selected?.projection && data ? <GoalReview goal={selected} projection={selected.projection} data={data} /> : null}
      {data ? <p><a href="/goals">Revisar todos los objetivos</a></p> : null}
    </section>
  );
}
