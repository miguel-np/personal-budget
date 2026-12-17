import { useEffect, useRef, useState } from 'react';
import { AnalysisEvidence, type Evidence } from './AnalysisEvidence.js';
import { localToday, spendingPeriods } from './assistant-spending.js';

const labels = {
  categories: 'Categorías', recurring: 'Recurrencias', alerts: 'Indicios de cargos repetidos', 'cash-flow': 'Flujo mensual estimado',
  spending: 'Gastos', trend: 'Variación del gasto', 'reduce-spending-10': 'Reducir el gasto un 10 %', summary: 'Resumen',
};
interface Recipe { version: 1; operations: (keyof typeof labels)[] }

export function HybridAnalysis({ model }: { model: string }) {
  const [goal, setGoal] = useState('spending');
  const [month, setMonth] = useState(localToday().slice(0, 7));
  const [preview, setPreview] = useState('');
  const [plan, setPlan] = useState<Recipe>();
  const [result, setResult] = useState<Evidence>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const periods = spendingPeriods(month, localToday());

  async function submit() {
    if (busy || (plan && !periods)) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(false);
    try {
      const body = plan && periods ? {
        plan, confirmed: true, ...periods.current,
        previousStartDate: periods.previous.startDate, previousEndDate: periods.previous.endDate,
      } : { provider: 'openai', model, goal, confirmed: Boolean(preview) };
      const response = await fetch('/api/v1/assistant/' + (plan ? 'apply-plan' : 'plan'), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const payload = await response.json() as { preview?: object; plan?: Recipe; data?: { evidence: Evidence } };
      if (controller.signal.aborted) return;
      if (payload.preview) setPreview(JSON.stringify(payload.preview, null, 2));
      if (payload.plan) setPlan(payload.plan);
      if (payload.data) setResult(payload.data.evidence);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (active.current === controller) setBusy(false);
    }
  }

  return <details className="panel">
    <summary>Preparar un plan público con OpenAI y calcular en local</summary>
    <p>OpenAI propone operaciones genéricas. La pregunta del asistente, tus cuentas y las cifras no se envían. El cálculo usa el ámbito guardado.</p>
    <fieldset disabled={busy}>
      <legend>Objetivo público para {model}</legend>
      <label>Operación de interés
        <select value={goal} onChange={event => {
          setGoal(event.target.value); setPreview(''); setPlan(undefined); setResult(undefined); setError(false);
        }}>
          <option value="spending">Gastos</option><option value="trend">Tendencia</option>
          <option value="reduce-spending-10">Simular un recorte del 10 %</option>
        </select>
      </label>
      {preview && !plan && <><p>Contenido para https://api.openai.com/v1/responses</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview}</pre></>}
      {plan && <>
        <p>Operaciones propuestas por OpenAI</p>
        <ul>{plan.operations.map(id => <li key={id}>{labels[id]}</li>)}</ul>
        <label>Mes de cálculo local<input type="month" value={month} max={localToday().slice(0, 7)}
          onChange={event => { setMonth(event.target.value); setResult(undefined); }} /></label>
      </>}
      <button type="button" className="button" disabled={Boolean(plan && !periods)} onClick={() => void submit()}>
        {plan ? 'Confirmar y calcular en local' : preview ? 'Confirmar y enviar a OpenAI' : 'Ver contenido antes de enviar'}
      </button>
    </fieldset>
    {busy && <button type="button" onClick={() => { active.current?.abort(); setBusy(false); }}>Cancelar operación</button>}
    {error && <p role="alert">No se pudo completar la operación. Revisa la selección o el plan.</p>}
    <div role="status">{result && <AnalysisEvidence evidence={result} />}</div>
  </details>;
}
