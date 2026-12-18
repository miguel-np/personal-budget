import { PrivateSalaryComparison } from './PrivateSalaryComparison.js';
import { downloadTextFile } from './export-utils.js';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { prepareSalaryConversation, salaryFields, salaryGuideHash, salaryGuideId, salaryScenarios,
  type SalaryConversation, type SalaryDraft, type SalaryField, type SalaryScenario } from './salary-conversation.js';

const empty: SalaryDraft = { role: '', fact: '', goal: '', alternative: '' };

function openSalaryGuide(): boolean {
  const panel = document.getElementById(salaryGuideId);
  const summary = panel?.querySelector<HTMLElement>(':scope > summary');
  if (!(panel instanceof HTMLDetailsElement) || !summary) return false;
  panel.open = true;
  summary.focus();
  return true;
}

export function SalaryGuideJumpLink() {
  return <a href={salaryGuideHash} onClick={event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (!openSalaryGuide()) return;
    event.preventDefault();
    if (window.location.hash !== salaryGuideHash) window.history.pushState(window.history.state, '', salaryGuideHash);
  }}>Conversación salarial</a>;
}

export function SalaryConversationPanel() {
  const [scenario, setScenario] = useState<SalaryScenario>('review');
  const [draft, setDraft] = useState(empty);
  const [validation, setValidation] = useState<{ field: SalaryField } | null>(null);
  const invalid = validation?.field;
  const [conversation, setConversation] = useState<SalaryConversation | null>(null);
  const [downloadError, setDownloadError] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const active = document.activeElement;
    if (window.location.hash === salaryGuideHash && (active === document.body || active?.id === salaryGuideId)) openSalaryGuide();
  }, []);
  useEffect(() => { if (conversation) heading.current?.focus(); }, [conversation]);
  useLayoutEffect(() => {
    if (validation) form.current?.querySelector<HTMLElement>('#salary-' + validation.field)?.focus();
  }, [validation]);

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDownloadError(false);
    const result = prepareSalaryConversation(draft, scenario);
    if ('error' in result) {
      setValidation({ field: result.error });
      setConversation(null);
      return;
    }
    setValidation(null);
    setConversation(result);
  }

  function download() {
    if (!conversation) return;
    setDownloadError(false);
    try {
      downloadTextFile('guion-conversacion-salarial.txt',
        'Guion para ensayar\n\n' + conversation.text + '\n\nReferencias de mercado: no se han consultado.\n',
        'text/plain;charset=utf-8');
    } catch {
      setDownloadError(true);
    }
  }

  return <details className="panel income-scenario income-validation salary-prep" id={salaryGuideId}>
    <summary>Preparar una conversación salarial</summary>
    <p>Ordena lo que puedes contar y qué quieres pedir. El guion se prepara con tus datos, sin consultar salarios de mercado.</p>
    <PrivateSalaryComparison />
    <form ref={form} className="form-grid" onSubmit={prepare} noValidate aria-describedby="salary-privacy">
      <label className="field-label income-validation-long">Tipo de conversación
        <select value={scenario} onChange={event => {
          const selected = salaryScenarios.find(item => item.id === event.target.value);
          if (!selected) return;
          setScenario(selected.id);
          setConversation(null);
        }}>
          {salaryScenarios.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      {salaryFields.map(({ id, label, limit }) => {
        const inputId = 'salary-' + id;
        const required = id === 'fact' || id === 'goal';
        const description = invalid === id ? inputId + '-error' : id === 'alternative' ? inputId + '-help' : undefined;
        return <div key={id} className="income-validation-long">
          <label className="field-label" htmlFor={inputId}>{label}
            <textarea id={inputId} value={draft[id]} autoComplete="off" spellCheck={false} maxLength={limit} rows={id === 'fact' ? 3 : 2}
              required={required} aria-invalid={invalid === id || undefined} aria-describedby={description}
              onChange={event => {
                const value = event.currentTarget.value;
                setDraft(current => ({ ...current, [id]: value }));
                if (invalid === id) setValidation(null);
                setConversation(null);
              }} />
          </label>
          {id === 'alternative' && <p className="income-validation-help" id={inputId + '-help'}>
            Se incluye en el guion y en la descarga. No escribas aquí tu mínimo privado.
          </p>}
          {invalid === id && <p className="warning-text income-validation-help" id={inputId + '-error'}>
            {id === 'fact' ? 'Añade un hecho concreto, como un logro o una responsabilidad.' : 'Escribe qué quieres pedir.'}
          </p>}
        </div>;
      })}
      <div className="income-scenario-actions">
        <p id="salary-privacy" className="section-footnote">No usa IA ni el presupuesto. La aplicación no guarda ni envía el borrador.</p>
        <button className="button primary" type="submit">Preparar guion</button>
      </div>
    </form>
    {conversation && <section className="salary-script" aria-labelledby="salary-script-heading">
      <h4 id="salary-script-heading" tabIndex={-1} ref={heading}>Guion para ensayar</h4>
      <dl>
        <div><dt>Hecho aportado</dt><dd>{conversation.values.fact}</dd></div>
        <div><dt>Objetivo de la conversación</dt><dd>{conversation.values.goal}</dd></div>
        <div><dt>Referencias de mercado</dt><dd>No se han consultado. El guion no valida cifras de mercado.</dd></div>
      </dl>
      <blockquote>{conversation.text}</blockquote>
      <p className="section-footnote" id="salary-download-privacy">El archivo incluye el guion. Los datos de la comparación privada se excluyen.</p>
      <button className="button secondary" type="button" aria-describedby="salary-download-privacy" onClick={download}>Descargar guion (.txt)</button>
      {downloadError && <p className="warning-text" role="alert">No se pudo iniciar la descarga. El guion sigue disponible.</p>}
    </section>}
  </details>;
}
