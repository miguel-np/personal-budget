import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { spendingMovementsLink } from './assistant-spending.js';
import { formatCivilDate, formatMoney, isCivilDate } from './finance-format.js';

const endpoint = '/api/v1/budget-improvements';
const periodMonths = 6;
interface Scope { label: string; accountIds: readonly string[] }
interface Baseline {
  currency: string; startDate: string; endDate: string; periodMonths: number; transactionCount: number;
  unconvertedTransactionCount: number; monthlyIncomeMinor: number; monthlyExpenseMinor: number; monthlySavingsMinor: number;
}
interface Proposal {
  id: string; categoryId: string; categoryName: string; suggestedReductionPercent: number;
  observedMonthlyExpenseMinor: number; confidence: 'medium' | 'high'; explanation: string;
  evidence: { transactionCount: number; periodMonths: number; observedExpenseMinor: number };
  warnings: readonly string[];
}
interface Diagnosis {
  accountScope: Scope;
  baseline: Baseline;
  proposals: readonly Proposal[];
  categoryChoices: readonly { categoryId: string; classification: string }[];
}
interface GoalImpact {
  goalId: string; goalName: string; targetDate: string; currency: string;
  estimatedMonthlySavingsAllocatedMinor: number; baselineProjectedBalanceMinor: number;
  scenarioProjectedBalanceMinor: number; warnings: readonly string[];
}
interface Scenario {
  accountScope: Scope;
  goalImpacts?: readonly GoalImpact[];
  baseline: Baseline & { observations: readonly { categoryId: string; expenseMinor: number; transactionCount: number }[] };
  comparison: { baselineMonthlySavingsMinor: number; scenarioMonthlySavingsMinor: number; improvementMonthlyMinor: number };
  simulation: {
    warnings: readonly string[];
    selectedCategories: readonly { categoryId: string; categoryName: string; reductionPercent: number }[];
  };
}

function eligibleProposals(diagnosis: Diagnosis): readonly Proposal[] {
  const eligible = new Set(diagnosis.categoryChoices.filter(({ classification }) => classification === 'flexible' || classification === 'reviewable').map(({ categoryId }) => categoryId));
  return diagnosis.proposals.filter((proposal) => eligible.has(proposal.categoryId));
}

async function budgetQuery<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(endpoint + path, init);
  if (!response.ok) throw new Error('No se pudo completar la consulta.');
  const payload = await response.json() as { data?: T };
  if (!payload.data) throw new Error('No hay datos de diagnóstico.');
  return payload.data;
}

function validReduction(value: string): number | null {
  const num = Number(value);
  return /^\d{1,3}$/.test(value) && num >= 1 && num <= 100 ? num : null;
}

function comparable(diagnosis: Diagnosis, scenario: Scenario): boolean {
  const before = diagnosis.baseline;
  const after = scenario.baseline;
  const ids = new Set(scenario.accountScope.accountIds);
  const comparableAmounts = ['monthlyIncomeMinor', 'monthlyExpenseMinor', 'monthlySavingsMinor'] as const;
  return before.currency === after.currency && before.startDate === after.startDate && before.endDate === after.endDate
    && before.periodMonths === periodMonths && after.periodMonths === before.periodMonths
    && after.unconvertedTransactionCount === 0 && after.transactionCount > 0 && before.transactionCount === after.transactionCount
    && comparableAmounts.every(key => Number.isSafeInteger(before[key]) && before[key] === after[key])
    && diagnosis.accountScope.accountIds.length === ids.size && diagnosis.accountScope.accountIds.every((id) => ids.has(id));
}

function matchesReviewedAdjustment(scenario: Scenario, proposal: Proposal, reductionPercent: number) {
  const observations = scenario.baseline.observations?.filter(row => row.categoryId === proposal.categoryId);
  const choices = scenario.simulation?.selectedCategories;
  const evidence = proposal.evidence;
  if (observations?.length !== 1 || choices?.length !== 1 || evidence.periodMonths !== scenario.baseline.periodMonths) return false;
  const [observation] = observations;
  const [choice] = choices;
  return Number.isSafeInteger(evidence.observedExpenseMinor) && evidence.observedExpenseMinor > 0
    && observation?.expenseMinor === evidence.observedExpenseMinor && observation.transactionCount === evidence.transactionCount
    && choice?.categoryId === proposal.categoryId && choice.categoryName === proposal.categoryName && choice.reductionPercent === reductionPercent;
}

interface SubmittedScenario { scenario: Scenario; categoryName: string; reductionPercent: number }

function compatibleGoals(scenario: Scenario): readonly GoalImpact[] {
  const { baseline, comparison, goalImpacts } = scenario;
  if (!Array.isArray(goalImpacts) || !/^[A-Z]{3}$/u.test(baseline.currency) ||
      !Number.isSafeInteger(comparison.improvementMonthlyMinor) || comparison.improvementMonthlyMinor < 0) return [];
  const valid = goalImpacts.filter(goal => goal?.currency === baseline.currency &&
    typeof goal.goalId === 'string' && goal.goalId.trim().length > 0 &&
    typeof goal.goalName === 'string' && goal.goalName.trim().length > 0 && isCivilDate(goal.targetDate) &&
    [goal.baselineProjectedBalanceMinor, goal.scenarioProjectedBalanceMinor, goal.estimatedMonthlySavingsAllocatedMinor]
      .every(amount => Number.isSafeInteger(amount) && amount >= 0) &&
    goal.estimatedMonthlySavingsAllocatedMinor <= comparison.improvementMonthlyMinor &&
    Array.isArray(goal.warnings) && goal.warnings.every((warning: unknown) => typeof warning === 'string'));
  const counts = new Map<string, number>();
  for (const goal of goalImpacts) {
    if (typeof goal?.goalId === 'string') counts.set(goal.goalId, (counts.get(goal.goalId) ?? 0) + 1);
  }
  return valid.filter(goal => counts.get(goal.goalId) === 1);
}

function GoalImpactDetails({ scenario }: { scenario: Scenario }) {
  const [selectedId, setSelectedId] = useState('');
  const goals = compatibleGoals(scenario);
  const selected = goals.find(goal => goal.goalId === selectedId);
  if (!goals.length) return null;
  return <details>
    <summary>Ver el efecto en un objetivo de ahorro</summary>
    <p>Compara cada objetivo por separado. Estas proyecciones no se suman ni reservan dinero.</p>
    <label className="field-label">Objetivo para comparar
      <select value={selectedId} onChange={event => setSelectedId(event.currentTarget.value)}>
        <option value="">Elige un objetivo</option>
        {goals.map(goal => <option key={goal.goalId} value={goal.goalId}>
          {goal.goalName} · {formatCivilDate(goal.targetDate)}
        </option>)}
      </select>
    </label>
    {selected && <div>
      <p>Saldo proyectado a <time dateTime={selected.targetDate}>{formatCivilDate(selected.targetDate)}</time>.</p>
      <dl className="assistant-stats">
        <div><dt>Con el plan actual</dt><dd>{formatMoney(selected.baselineProjectedBalanceMinor, selected.currency)}</dd></div>
        <div><dt>Con el ajuste simulado</dt><dd>{formatMoney(selected.scenarioProjectedBalanceMinor, selected.currency)}</dd></div>
      </dl>
      <p>El escenario supone aportar {formatMoney(selected.estimatedMonthlySavingsAllocatedMinor, selected.currency)} más al mes a este objetivo.</p>
      {selected.warnings.length > 0 && <ul>{selected.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
    </div>}
  </details>;
}

function ScenarioResult({ result }: { result: SubmittedScenario }) {
  const { scenario, categoryName, reductionPercent } = result;
  const { comparison, baseline, simulation, accountScope } = scenario;
  return (
    <section className="assistant-spending-result" aria-labelledby="assistant-budget-result-heading">
      <h4 id="assistant-budget-result-heading">Ahorro neto mensual antes y después</h4>
      <p>Hipótesis solicitada: <strong>reducir un {reductionPercent} % el gasto en {categoryName}</strong>.</p>
      <p className="assistant-spending-scope">
        Historial usado: del <time dateTime={baseline.startDate}>{formatCivilDate(baseline.startDate)}</time> al{' '}
        <time dateTime={baseline.endDate}>{formatCivilDate(baseline.endDate)}</time> · {accountScope.label}.
      </p>
      <dl className="assistant-stats">
        <div><dt>Media del historial</dt><dd>{formatMoney(comparison.baselineMonthlySavingsMinor, baseline.currency)}</dd></div>
        <div><dt>Escenario hipotético</dt><dd>{formatMoney(comparison.scenarioMonthlySavingsMinor, baseline.currency)}</dd></div>
        <div><dt>Mejora estimada</dt><dd>{formatMoney(comparison.improvementMonthlyMinor, baseline.currency)}</dd></div>
      </dl>
      <p>La simulación mantiene el resto del gasto y los ingresos. No reserva dinero ni modifica tu presupuesto.</p>
      <GoalImpactDetails scenario={scenario} />
      {simulation.warnings.length > 0 ? <details><summary>Limitaciones de la simulación</summary><ul>{simulation.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></details> : null}
    </section>
  );
}

function ProposalDetail({ proposal, baseline }: { proposal: Proposal; baseline: Baseline }) {
  return (
    <div className="assistant-spending-result">
      <h4>{proposal.categoryName}</h4>
      <p>{proposal.explanation}</p>
      <p>Gasto medio observado: <strong>{formatMoney(proposal.observedMonthlyExpenseMinor, baseline.currency)} al mes</strong>.</p>
      <p className="assistant-spending-detail">
        <a href={spendingMovementsLink(baseline, proposal.categoryId)} aria-describedby="assistant-budget-movements-note">Ver movimientos de la categoría</a>
      </p>
      <p id="assistant-budget-movements-note" className="assistant-spending-scope">Se abre el periodo del diagnóstico con las cuentas y la divisa vigentes. El listado puede incluir operaciones que no cuentan en la media.</p>
      <details>
        <summary>Ver evidencia y límites</summary>
        <p>{proposal.evidence.transactionCount} movimientos · {proposal.evidence.periodMonths} meses · confianza {proposal.confidence === 'high' ? 'alta' : 'media'}.</p>
        {proposal.warnings.length > 0 ? <ul>{proposal.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}
      </details>
    </div>
  );
}

export function AssistantBudgetTask() {
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [percent, setPercent] = useState('');
  const [result, setResult] = useState<SubmittedScenario | null>(null);
  const [busy, setBusy] = useState<'diagnosis' | 'scenario' | null>(null);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const active = useRef<AbortController | null>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    if (!stale || !restoreFocus.current) return;
    restoreFocus.current = false;
    reviewButton.current?.focus();
  }, [stale]);

  const proposals = diagnosis ? eligibleProposals(diagnosis) : [];
  const selected = proposals.find(({ id }) => id === selectedId);
  async function diagnose() {
    if (busy) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy('diagnosis'); setDiagnosis(null); setSelectedId(''); setPercent(''); setResult(null); setError(''); setStale(false);
    try {
      const data = await budgetQuery<Diagnosis>('?periodMonths=' + periodMonths, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!controller.signal.aborted) setDiagnosis(data);
    } catch { if (!controller.signal.aborted) setError('Comprueba que el servicio de presupuesto esté iniciado y vuelve a cargar el diagnóstico.'); }
    finally { if (!controller.signal.aborted) setBusy(null); }
  }

  async function simulate(trigger: HTMLButtonElement) {
    const reduction = validReduction(percent);
    if (reduction === null || !selected || !diagnosis || busy || diagnosis.baseline.unconvertedTransactionCount > 0 || !diagnosis.baseline.transactionCount) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy('scenario'); setResult(null); setError('');
    try {
      const data = await budgetQuery<Scenario>('/simulate', {
        method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ periodMonths, reductions: [{ categoryId: selected.categoryId, reductionPercent: reduction }] }),
      });
      if (controller.signal.aborted) return;
      if (comparable(diagnosis, data) && matchesReviewedAdjustment(data, selected, reduction)) {
        setResult({ scenario: data, categoryName: selected.categoryName, reductionPercent: reduction });
      } else {
        restoreFocus.current = document.activeElement === trigger;
        setDiagnosis(null); setSelectedId(''); setPercent(''); setStale(true);
        setError('Los datos del escenario ya no coinciden con el diagnóstico. Vuelve a cargar el diagnóstico.');
      }
    } catch { if (!controller.signal.aborted) setError('La simulación no está disponible. Si cambió la clasificación, vuelve a cargar el diagnóstico.'); }
    finally { if (!controller.signal.aborted) setBusy(null); }
  }

  return (
    <section className="panel assistant-panel assistant-spending" aria-labelledby="assistant-budget-heading">
      <div>
        <h3 id="assistant-budget-heading" tabIndex={-1}>Revisar margen del presupuesto</h3>
        <p>Busca ajustes respaldados por tus últimos seis meses completos. Solo se incluyen categorías marcadas como flexibles o revisables en Planificación. Sin IA ni cambios en el presupuesto.</p>
      </div>
      <div><button ref={reviewButton} type="button" className="button primary" aria-disabled={!!busy} onClick={() => { void diagnose(); }}>
        {diagnosis || stale ? 'Volver a cargar diagnóstico' : 'Buscar ajustes posibles'}
      </button></div>
      {busy ? <LoadingState compact message={busy === 'diagnosis' ? 'Consultando el presupuesto local…' : 'Calculando el escenario…'} /> : null}
      {error ? <FeedbackMessage tone="error" title="No se pudo completar la consulta">{error}</FeedbackMessage> : null}
      <div className="sr-only" role="status">{result ? 'Comparación de la simulación disponible.' : diagnosis ? 'Diagnóstico presupuestario disponible.' : null}</div>
      {diagnosis ? <BudgetOptions diagnosis={diagnosis} proposals={proposals} selectedId={selectedId} selected={selected}
        busy={!!busy} percent={percent} changePercent={(value) => { setPercent(value); setResult(null); setError(''); }}
        select={(id) => {
          setSelectedId(id);
          const proposal = proposals.find((item) => item.id === id);
          setPercent(proposal ? String(proposal.suggestedReductionPercent) : '');
          setResult(null); setError('');
        }} simulate={trigger => { void simulate(trigger); }} /> : null}
      {result ? <ScenarioResult result={result} /> : null}
    </section>
  );
}

function BudgetOptions({ diagnosis, proposals, selectedId, selected, busy, percent, changePercent, select, simulate }: {
  diagnosis: Diagnosis; proposals: readonly Proposal[]; selectedId: string; selected: Proposal | undefined;
  busy: boolean; percent: string; changePercent: (value: string) => void; select: (id: string) => void; simulate: (trigger: HTMLButtonElement) => void;
}) {
  const { baseline, accountScope } = diagnosis;
  const invalidPercent = validReduction(percent) === null;
  return (
    <>
      <p>{accountScope.label} · {baseline.currency} · Del {formatCivilDate(baseline.startDate)} al {formatCivilDate(baseline.endDate)}.</p>
      {baseline.unconvertedTransactionCount > 0
        ? <EmptyState title="Faltan conversiones" body="El historial tiene movimientos sin convertir. Si conoces la divisa de la cuenta o el tipo de cambio que falta, revísalos en Configuración."
          action={<a className="button secondary" href="/settings#settings-currency">Revisar divisas y conversiones</a>} />
        : baseline.transactionCount === 0
          ? <EmptyState title="No hay movimientos en el periodo" body="Comprueba las cuentas incluidas y si tienen movimientos en el periodo." />
          : proposals.length === 0
            ? <EmptyState title="Sin ajustes respaldados por el historial" body="No se propone ningún recorte. En Planificación puedes revisar cómo están clasificadas las categorías." />
            : <>
              <label className="field-label">Categoría a revisar
                <select value={selectedId} disabled={busy} onChange={(event) => select(event.target.value)}>
                  <option value="">Elige una propuesta</option>
                  {proposals.map((proposal) => <option key={proposal.id} value={proposal.id}>{proposal.categoryName}</option>)}
                </select>
              </label>
              {selected ? <>
                <ProposalDetail proposal={selected} baseline={baseline} />
                <label className="field-label">Reducción hipotética (%)
                  <input type="number" min={1} max={100} step={1} inputMode="numeric" value={percent}
                    disabled={busy} aria-invalid={invalidPercent} aria-describedby="assistant-budget-percent-help"
                    onChange={(event) => changePercent(event.target.value)} />
                </label>
                <p id="assistant-budget-percent-help">Introduce un número entero entre 1 y 100. La propuesta sugiere {selected.suggestedReductionPercent} %.</p>
                <div><button className="button secondary" type="button" disabled={invalidPercent} aria-disabled={busy || invalidPercent} onClick={event => simulate(event.currentTarget)}>Simular ajuste</button></div>
              </> : null}
            </>}
      <p className="assistant-spending-detail"><a href="/planning#budget-improvements-heading">Ver diagnóstico y clasificaciones en Planificación</a></p>
    </>
  );
}
