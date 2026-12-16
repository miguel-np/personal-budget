import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { downloadTextFile } from './export-utils.js';
import { prepareIncomeValidationPlan, validationFields, type ValidationDraft, type ValidationField } from './income-validation-plan.js';

const empty: ValidationDraft = { idea: '', actions: '', budget: '', signal: '', decision: '' };

export function IncomeValidationPanel() {
  const [draft, setDraft] = useState(empty);
  const [errors, setErrors] = useState<Partial<Record<ValidationField, string>>>({});
  const [downloadFailed, setDownloadFailed] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const focusInvalid = useRef(false);

  useEffect(() => {
    if (!focusInvalid.current) return;
    focusInvalid.current = false;
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDownloadFailed(false);
    const plan = prepareIncomeValidationPlan(draft);
    if (plan.errors) {
      focusInvalid.current = true;
      setErrors(plan.errors);
      return;
    }
    setErrors({});
    try {
      downloadTextFile('plan-validacion-30-dias.txt', plan.text, 'text/plain;charset=utf-8');
    } catch {
      setDownloadFailed(true);
    }
  }

  return <details className="panel income-scenario income-validation" id="planning-income-validation">
    <summary>Validar una idea en 30 días</summary>
    <p>Prepara una prueba pequeña antes de comprometer dinero. El plan es independiente del simulador: aquí decides qué observar y cuándo merece la pena seguir.</p>
    <form className="form-grid" ref={form} onSubmit={download} noValidate aria-describedby="income-validation-privacy">
      {validationFields.map(({ id, label, limit, help }) => {
        const inputId = 'income-validation-' + id;
        const description = [help ? inputId + '-help' : '', errors[id] ? inputId + '-error' : ''].filter(Boolean).join(' ');
        const props = {
          id: inputId, value: draft[id], maxLength: limit, required: true,
          'aria-invalid': Boolean(errors[id]) || undefined, 'aria-describedby': description || undefined,
          onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            const value = event.target.value;
            setDraft((current) => ({ ...current, [id]: value }));
            setErrors((current) => ({ ...current, [id]: undefined }));
            setDownloadFailed(false);
          },
        };
        return <div key={id} className={id === 'idea' || id === 'budget' ? '' : 'income-validation-long'}>
          <label className="field-label" htmlFor={inputId}>{label}
            {id === 'idea' || id === 'budget'
              ? <input {...props} type="text" inputMode={id === 'budget' ? 'decimal' : 'text'} autoComplete="off" />
              : <textarea {...props} rows={id === 'actions' ? 3 : 2} />}
          </label>
          {help ? <p className="income-validation-help" id={inputId + '-help'}>{help}</p> : null}
          {errors[id] ? <p className="warning-text income-validation-help" id={inputId + '-error'}>{errors[id]}</p> : null}
        </div>;
      })}
      <div className="income-scenario-actions">
        <p id="income-validation-privacy">El borrador no se guarda. La descarga contiene solo lo que escribas aquí; no se envía ni cambia el presupuesto.</p>
        <button className="button primary" type="submit">Descargar plan (.txt)</button>
        {downloadFailed ? <p className="warning-text" role="alert">No se pudo iniciar la descarga. Tu borrador sigue aquí; inténtalo de nuevo.</p> : null}
      </div>
    </form>
  </details>;
}
