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

const ideaLimit = 5;
const blank: IncomeDraft = { price: '', sales: '', perSale: '', monthly: '', startup: '' };
const rows = [
  { id: 'revenue', label: 'Ingresos brutos', formula: 'Precio × ventas' },
  { id: 'operatingCost', label: 'Costes recurrentes', formula: 'Coste por venta × ventas + costes fijos' },
  { id: 'operatingResult', label: 'Resultado de un mes típico', formula: 'Ingresos brutos menos costes recurrentes' },
  { id: 'firstMonthResult', label: 'Resultado del primer mes', formula: 'Resultado mensual menos coste inicial' },
] as const;

type Idea = { id: number; name: string; draft: IncomeDraft; values: IncomeEstimate | null };

function createIdea(id: number): Idea {
  return { id, name: '', draft: blank, values: null };
}

function ideaLabel(idea: Idea, index: number) {
  const name = idea.name.trim();
  return name ? `Idea ${index + 1}: ${name}` : `Idea ${index + 1}`;
}

function displayEstimate(value: number | null) {
  return value === null ? 'Faltan datos' : formatMoney(value, 'EUR');
}

function IncomeComparison({ ideas }: { ideas: readonly Idea[] }) {
  if (ideas.length < 2) return null;
  return <section className="income-scenario-comparison" aria-labelledby="income-comparison-heading">
    <h3 id="income-comparison-heading">Comparación de ideas</h3>
    <p>Mismo mes típico y euros, antes de impuestos. Son estimaciones a partir de tus supuestos, no ingresos garantizados.</p>
    <div className="income-scenario-comparison-grid">
      {ideas.map((idea, index) => <div key={idea.id}>
        <h4><bdi>{ideaLabel(idea, index)}</bdi></h4>
        {idea.values ? <dl>
          {rows.map(({ id, label }) => <div key={id}><dt>{label}</dt>
            <dd>{displayEstimate(idea.values?.[id] ?? null)}</dd></div>)}
        </dl> : <p>Aún sin estimar</p>}
      </div>)}
    </div>
  </section>;
}

function IncomeResult({ values, headingRef }: {
  values: IncomeEstimate;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  return <section className="income-scenario-results" aria-labelledby="income-scenario-result">
    <h3 id="income-scenario-result" ref={headingRef} tabIndex={-1}>Estimación antes de impuestos</h3>
    <dl>
      {rows.map(({ id, label, formula }) => <div key={id}>
        <dt>{label}</dt>
        <dd><strong>{displayEstimate(values[id])}</strong>
          <span>{formula}</span></dd>
      </div>)}
    </dl>
  </section>;
}

function IncomeEditor({ idea, change, nameInput }: {
  idea: Idea;
  change: (updates: Partial<Pick<Idea, 'name' | 'draft' | 'values'>>) => void;
  nameInput: RefObject<HTMLInputElement | null>;
}) {
  const { draft, values } = idea;
  const [invalid, setInvalid] = useState<readonly (keyof IncomeDraft)[]>([]);
  const form = useRef<HTMLFormElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const focusInvalid = useRef(false);
  const focusResult = useRef(false);

  useEffect(() => {
    if (focusInvalid.current) {
      focusInvalid.current = false;
      form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
    } else if (focusResult.current) {
      focusResult.current = false;
      resultHeading.current?.focus();
    }
  }, [invalid, values]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = estimateExtraIncome(draft);
    if (result.state === 'invalid') {
      focusInvalid.current = true;
      setInvalid(result.fields);
      change({ values: null });
    } else {
      setInvalid([]);
      focusResult.current = true;
      change({ values: result.values });
    }
  }

  return <>
    <form className="form-grid" onSubmit={submit} ref={form} noValidate aria-describedby="income-scenario-help">
      <label className="field-label income-scenario-name">
        Nombre de la idea (opcional)
        <input ref={nameInput} value={idea.name} maxLength={70} onChange={(event) => change({ name: event.target.value })} />
      </label>
      <p className="income-scenario-help" id="income-scenario-help">Deja vacío lo que no sepas. Escribe 0 solo si ese valor es realmente cero.</p>
      {fields.map(({ id, label, inputMode }) => {
        const error = invalid.includes(id);
        return <div key={id}>
          <label className="field-label">
            {label}
            <input type="text" inputMode={inputMode} maxLength={inputMode === 'decimal' ? 10 : 6} value={draft[id]}
              aria-invalid={error || undefined} aria-describedby={error ? 'income-scenario-error-' + id : undefined}
              onChange={(event) => {
                change({ draft: { ...draft, [id]: event.target.value }, values: null });
                setInvalid((current) => current.filter((field) => field !== id));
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
  </>;
}

export function IncomeScenarioPanel() {
  const [ideas, setIdeas] = useState<readonly Idea[]>(() => [createIdea(1)]);
  const [selectedId, setSelectedId] = useState(1);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const nextId = useRef(2);
  const nameInput = useRef<HTMLInputElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const removalButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<'name' | 'select' | null>(null);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);

  useEffect(() => {
    const target = disclosure.current;
    const active = document.activeElement;
    if (target && window.location.hash === '#planning-extra-income' && (active === document.body || active === target)) {
      target.open = true;
      summary.current?.focus();
    }
  }, []);

  const selectedIndex = ideas.findIndex((idea) => idea.id === selectedId);
  const selected = ideas[selectedIndex]!;

  useEffect(() => {
    if (pendingFocus.current === 'name') nameInput.current?.focus();
    if (pendingFocus.current === 'select') select.current?.focus();
    pendingFocus.current = null;
  }, [selectedId]);

  useEffect(() => {
    if (confirmRemoval) keepButton.current?.focus();
  }, [confirmRemoval]);

  function addIdea() {
    if (ideas.length >= ideaLimit) return;
    const idea = createIdea(nextId.current++);
    pendingFocus.current = 'name';
    setConfirmRemoval(false);
    setIdeas((current) => [...current, idea]);
    setSelectedId(idea.id);
  }

  function removeIdea() {
    if (ideas.length < 2) return;
    const remaining = ideas.filter((idea) => idea.id !== selectedId);
    pendingFocus.current = 'select';
    setIdeas(remaining);
    setSelectedId(remaining[Math.min(selectedIndex, remaining.length - 1)]!.id);
    setConfirmRemoval(false);
  }

  return <details className="panel income-scenario" id="planning-extra-income" ref={disclosure}>
    <summary ref={summary}>Simular ingresos extra</summary>
    <p>Explora y compara hasta cinco ideas para un mes típico, en euros, con tus propios supuestos. No se guardan ni se añaden al presupuesto o al flujo de caja.</p>
    <div className="income-scenario-toolbar">
      <label className="field-label">
        Idea que estás editando
        <select ref={select} value={selectedId} onChange={(event) => {
          setConfirmRemoval(false);
          setSelectedId(Number(event.target.value));
        }}>
          {ideas.map((idea, index) => <option key={idea.id} value={idea.id}>{ideaLabel(idea, index)}</option>)}
        </select>
      </label>
      <button className="button secondary" type="button" onClick={addIdea} disabled={ideas.length >= ideaLimit}>Añadir idea</button>
    </div>
    <p className="income-scenario-count" role="status">{ideas.length} de {ideaLimit} ideas{ideas.length === ideaLimit ? ' · Límite alcanzado' : ''}</p>
    <IncomeEditor key={selectedId} idea={selected} nameInput={nameInput}
      change={(updates) => setIdeas((current) => current.map((idea) => idea.id === selectedId ? { ...idea, ...updates } : idea))} />
    {ideas.length > 1 ? <div className="income-scenario-remove">
      <button ref={removalButton} className="button secondary" type="button" aria-expanded={confirmRemoval}
        onClick={() => setConfirmRemoval(!confirmRemoval)}>Quitar esta idea</button>
      {confirmRemoval ? <div className="income-scenario-remove-confirm">
        <p>Si quitas esta idea, perderás sus supuestos y su estimación.</p>
        <button ref={keepButton} className="button secondary" type="button" onClick={() => {
          setConfirmRemoval(false);
          removalButton.current?.focus();
        }}>Conservar idea</button>
        <button className="button secondary" type="button" onClick={removeIdea}>Confirmar que quiero quitarla</button>
      </div> : null}
    </div> : null}
    <IncomeComparison ideas={ideas} />
  </details>;
}
