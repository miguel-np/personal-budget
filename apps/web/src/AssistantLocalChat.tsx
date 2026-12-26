import type { ProviderId } from './assistant-provider-types.js';
import { DateField } from './DateField.js';
import { formatCivilDate } from './finance-format.js';
import type { spendingPeriods } from './assistant-spending.js';

export function OllamaGuidance({ month, today, periods, scopeLabel, onMonthChange }: {
  month: string; today: string; periods: ReturnType<typeof spendingPeriods>; scopeLabel: string | undefined;
  onMonthChange: (value: string) => void;
}) {
  const cutoff = periods && month === today.slice(0, 7) ? Number(periods.current.endDate.slice(8)) : null;
  return (
    <>
      <div className="assistant-privacy-note assistant-local-scope" role="group" aria-label="Datos que se consultan en local">
        <p><strong>Cuentas guardadas:</strong> {scopeLabel || 'Ámbito no disponible todavía.'} <a href="#account-scope-heading"
          onClick={() => document.getElementById('account-scope-heading')?.focus()}>Revisar cuentas</a></p>
        {periods && <>
          <p><strong>Periodo:</strong> {formatCivilDate(periods.current.startDate)} a {formatCivilDate(periods.current.endDate)}.</p>
          <p><strong>Si se compara:</strong> {formatCivilDate(periods.previous.startDate)} a {formatCivilDate(periods.previous.endDate)}.</p>
        </>}
        <p>La consulta usa estos datos solo en local. No se envían a proveedores externos.</p>
      </div>
      <label className="field-label">Mes a analizar
        <DateField type="month" min="1000-02" max={today.slice(0, 7)} aria-describedby="assistant-local-month-help" value={month} onValueChange={next => onMonthChange(next)} required />
      </label>
      <p className="assistant-question-hint" id="assistant-local-month-help">{cutoff
        ? 'Mes en curso: se comparan los mismos días en ambos meses, hasta el ' + cutoff + '.'
        : 'Elige el mes en curso o un mes anterior. Los meses cerrados se comparan completos.'}</p>
    </>
  );
}

export interface Continuation { id: string; operations: string[] }

export function LocalAnalysisOption({ previous }: { previous: string | undefined }) {
  return <div>
    <label className="checkbox-row">
      <input type="checkbox" name="analysis" aria-describedby="assistant-analysis-hint" />
      Análisis libre local
    </label>
    {previous && <label className="checkbox-row">
      <input type="checkbox" name="followUp" aria-describedby="assistant-follow-up" />
      Continuar el análisis local anterior
    </label>}
    {previous && <p className="assistant-privacy-note" id="assistant-follow-up">Durante cinco minutos puedes incluir tu pregunta anterior
      («{previous}») y las operaciones usadas. Se volverán a calcular los datos en local. Esta opción activa el análisis libre.</p>}
    <p id="assistant-analysis-hint" className="assistant-privacy-note">Ollama elige cálculos como gasto por categoría, comparación de periodos, posibles recurrencias y simulación de un recorte del 10 %. Además de tu pregunta, recibe solo cifras agregadas, no la lista de movimientos. La comparación puede usar también el periodo anterior.</p>
  </div>;
}

function consumeLocalAnalysisOption(form: HTMLFormElement, name = 'analysis'): boolean {
  const option = form.elements.namedItem(name);
  if (!(option instanceof HTMLInputElement) || !option.checked) return false;
  option.checked = false;
  return true;
}

export function assistantRequestBody(
  provider: ProviderId,
  model: string,
  question: string,
  periods: ReturnType<typeof spendingPeriods>,
): Record<string, unknown> | null {
  if (provider !== 'ollama') return { provider, model, publicDataConfirmed: true, question };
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

export function applyAnalysisChoice(form: HTMLFormElement, body: Record<string, unknown>, previous?: Continuation) {
  if (previous && consumeLocalAnalysisOption(form, 'followUp')) body.followUp = previous;
  if (consumeLocalAnalysisOption(form) || body.followUp) body.analysis = true;
}

export function nextFollowUp(body: Record<string, unknown>, response: { continuation?: Continuation; model: string }) {
  if (body.provider !== 'ollama' || !body.analysis || !response.continuation ||
      response.model !== body.model || typeof body.question !== 'string') return undefined;
  return { ...response.continuation, question: body.question };
}
