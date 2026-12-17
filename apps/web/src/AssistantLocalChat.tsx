import type { spendingPeriods } from './assistant-spending.js';

export function OllamaGuidance({ month, today, periods, onMonthChange }: {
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

export function LocalAnalysisOption() {
  return <div>
    <label className="checkbox-row">
      <input type="checkbox" name="analysis" aria-describedby="assistant-analysis-hint" />
      Análisis libre en dos turnos
    </label>
    <p id="assistant-analysis-hint" className="assistant-privacy-note">Ollama elige cálculos como gasto por categoría, comparación de periodos, posibles recurrencias y simulación de un recorte del 10 %. Además de tu pregunta, recibe solo cifras agregadas, no la lista de movimientos. La comparación puede usar también el periodo anterior.</p>
  </div>;
}

export function consumeLocalAnalysisOption(form: HTMLFormElement): boolean {
  const option = form.elements.namedItem('analysis');
  if (!(option instanceof HTMLInputElement) || !option.checked) return false;
  option.checked = false;
  return true;
}
