import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { formatMoney } from './finance-format.js';
import { estimateExtraIncome, type IncomeDraft, type IncomeEstimate } from './income-scenario.js';

const fields = [
  { id: 'price', label: 'Precio por venta (€)', inputMode: 'decimal' },
  { id: 'sales', label: 'Ventas al mes', inputMode: 'numeric' },
  { id: 'perSale', label: 'Coste por venta (€)', inputMode: 'decimal' },
  { id: 'monthly', label: 'Costes fijos al mes (€)', inputMode: 'decimal' },
  { id: 'startup', label: 'Coste inicial, una sola vez (€)', inputMode: 'decimal' },
] as const;

const blank: IncomeDraft = { price: '', sales: '', perSale: '', monthly: '', startup: '' };
const rows = [
  { id: 'revenue', label: 'Ingresos brutos', formula: 'Precio × ventas' },
  { id: 'operatingCost', label: 'Costes recurrentes', formula: 'Coste por venta × ventas + costes fijos' },
  { id: 'operatingResult', label: 'Resultado de un mes típico', formula: 'Ingresos brutos menos costes recurrentes' },
  { id: 'firstMonthResult', label: 'Resultado del primer mes', formula: 'Resultado mensual menos coste inicial' },
] as const;

function IncomeResult({ values, headingRef }: {
  values: IncomeEstimate;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  return <section className="income-scenario-results" aria-labelledby="income-scenario-result">
    <h3 id="income-scenario-result" ref={headingRef} tabIndex={-1}>Estimación antes de impuestos</h3>
    <dl>
      {rows.map(({ id, label, formula }) => <div key={id}>
        <dt>{label}</dt>
        <dd><strong>{values[id] === null ? 'Faltan datos' : formatMoney(values[id], 'EUR')}</strong>
          <span>{formula}</span></dd>
      </div>)}
    </dl>
  </section>;
}

export function IncomeScenarioPanel() {
  const [draft, setDraft] = useState<IncomeDraft>(blank);
  const [invalid, setInvalid] = useState<readonly (keyof IncomeDraft)[]>([]);
  const [values, setValues] = useState<IncomeEstimate | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const focusInvalid = useRef(false);

  useEffect(() => {
    if (focusInvalid.current) {
      focusInvalid.current = false;
      form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
    } else if (values) resultHeading.current?.focus();
  }, [invalid, values]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = estimateExtraIncome(draft);
    if (result.state === 'invalid') {
      focusInvalid.current = true;
      setInvalid(result.fields);
      setValues(null);
    } else {
      setInvalid([]);
      setValues(result.values);
    }
  }

  return <details className="panel income-scenario" id="planning-extra-income">
    <summary>Simular una idea de ingresos extra</summary>
    <p>Prueba una idea para un mes típico, en euros, con tus propios supuestos. No se guarda ni se añade al presupuesto o al flujo de caja.</p>
    <form className="form-grid" onSubmit={submit} ref={form} noValidate aria-describedby="income-scenario-help">
      <p className="income-scenario-help" id="income-scenario-help">Deja vacío lo que no sepas. Escribe 0 solo si ese valor es realmente cero.</p>
      {fields.map(({ id, label, inputMode }) => {
        const error = invalid.includes(id);
        return <div key={id}>
          <label className="field-label">
            {label}
            <input type="text" inputMode={inputMode} maxLength={inputMode === 'decimal' ? 10 : 6} value={draft[id]}
              aria-invalid={error || undefined} aria-describedby={error ? 'income-scenario-error-' + id : undefined}
              onChange={(event) => {
                setDraft((current) => ({ ...current, [id]: event.target.value }));
                setInvalid((current) => current.filter((field) => field !== id));
                setValues(null);
              }} />
          </label>
          {error ? <span className="warning-text" id={'income-scenario-error-' + id}>{inputMode === 'numeric'
            ? 'Introduce un número entero de ventas, de 0 a 999999.'
            : 'Introduce hasta siete cifras enteras y dos decimales, sin separador de miles.'}</span> : null}
        </div>;
      })}
      <div className="income-scenario-actions">
        <button className="button primary" type="submit" disabled={!Object.values(draft).some((value) => value.trim())}>Estimar sin guardar</button>
      </div>
    </form>
    {values ? <IncomeResult values={values} headingRef={resultHeading} /> : null}
  </details>;
}
