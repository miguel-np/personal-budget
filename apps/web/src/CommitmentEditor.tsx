import { MoneyInput } from './MoneyInput.js';
import { DateField } from './DateField.js';
import { useLayoutEffect, useRef, type Dispatch, type FormEvent, type RefObject, type SetStateAction } from 'react';
import { futureDate, goalAmountPreview, type CommitmentDraft, type Direction, type Frequency, type PlanningData } from './goals-model.js';
import type { CommitmentContextStatus } from './commitment-context.js';

const COMMITMENT_CONTEXT_MESSAGES = {
  checking: 'Comprobando las cuentas y la divisa. Puedes conservar el borrador mientras tanto.',
  changed: 'Este borrador conserva las cuentas y la divisa originales. Vuelve a ese contexto o descarta el borrador para empezar de nuevo.',
  unavailable: 'No se han podido comprobar las cuentas y la divisa. No se guardará el compromiso.',
};

export function CommitmentEditor({ editor, editing, dirty, draft, setDraft, data, busy, blocked, status, draftCurrency, error, onSave, onCancel, onRefresh }: {
  editor: RefObject<HTMLDetailsElement | null>; editing: boolean; dirty: boolean; draft: CommitmentDraft;
  setDraft: Dispatch<SetStateAction<CommitmentDraft>>; data: PlanningData; busy: boolean; blocked: boolean;
  status: CommitmentContextStatus; draftCurrency: string; error: string;
  onSave: (event: FormEvent<HTMLFormElement>) => Promise<void>; onCancel: (trigger: HTMLButtonElement) => void; onRefresh: () => void;
}) {
  const refreshTrigger = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (status !== 'ready' || !refreshTrigger.current) return;
    if (document.activeElement === refreshTrigger.current || document.activeElement === document.body) {
      editor.current?.querySelector('input')?.focus();
    }
    refreshTrigger.current = null;
  }, [editor, status]);
  return (
    <details ref={editor} className="panel goals-form-panel">
      <summary>{editing ? 'Editar compromiso' : 'Añadir compromiso futuro'}</summary>
      <p className="setting-hint">Registra pagos o ingresos previstos conocidos, como seguros, tasas o una paga extra. Son hipótesis locales: no crean transacciones ni ejecutan pagos.</p>
      <form onSubmit={(event) => { void onSave(event); }}>
        <div className="form-grid goals-form-grid">
          <label className="field-label">Concepto
            <input value={draft.title} disabled={status === 'unavailable'} maxLength={100} required onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, title: value })); }} placeholder="Seguro anual del hogar" />
          </label>
          <label className="field-label">Importe positivo ({draftCurrency})
            <MoneyInput minor={goalAmountPreview(draft.amount, false, false)} currency={draftCurrency} value={draft.amount} disabled={status === 'unavailable'} required onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, amount: value })); }} placeholder="360,00" />
          </label>
          <label className="field-label">Fecha inicial
            <DateField type="date" disabled={status === 'unavailable'} required min={draft.frequency === 'once' ? futureDate(1) : undefined} value={draft.date} onValueChange={value => { setDraft((prev) => ({ ...prev, date: value })); }} />
          </label>
          <label className="field-label">Tipo de flujo
            <select value={draft.direction} disabled={status === 'unavailable'} onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, direction: value as Direction })); }}>
              <option value="expense">Pago / salida</option>
              <option value="income">Ingreso previsto</option>
            </select>
          </label>
          <label className="field-label">Frecuencia
            <select value={draft.frequency} disabled={status === 'unavailable'} onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, frequency: value as Frequency })); }}>
              <option value="once">Una vez</option>
              <option value="monthly">Mensual</option>
              <option value="quarterly">Trimestral</option>
              <option value="yearly">Anual</option>
            </select>
          </label>
          <label className="field-label">Notas (opcional)
            <input value={draft.notes} disabled={status === 'unavailable'} maxLength={500} onChange={(event) => { const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, notes: value })); }} placeholder="Hipótesis introducida manualmente" />
          </label>
        </div>
        {error ? <p className="form-alert error" role="alert">{error}</p> : null}
        {status === 'ready'
          ? <p className="section-footnote">Se guarda en {data.currency} para {data.accountScope.label}. Guardar con otra divisa no convierte el importe.</p>
          : <p className="form-alert" role="status">{COMMITMENT_CONTEXT_MESSAGES[status]}</p>}
        <p className="section-footnote">Los compromisos activos afectan a los meses correspondientes de los objetivos compatibles con la misma divisa y el mismo ámbito de cuentas.</p>
        <div className="button-row">
          <button className="button primary" type="submit" disabled={blocked}>{busy ? 'Guardando…' : editing ? 'Guardar compromiso' : 'Añadir compromiso'}</button>
          {status === 'changed' || status === 'unavailable' ? <button className="button secondary" type="button" disabled={busy}
            onClick={(event) => {
              refreshTrigger.current = event.currentTarget;
              onRefresh();
            }}>Comprobar cuentas y divisa</button> : null}
          {editing || dirty || status === 'changed' ? <button className="button secondary" type="button" disabled={busy} onClick={(event) => onCancel(event.currentTarget)}>
            {editing && status !== 'changed' ? 'Cancelar edición' : 'Descartar borrador'}
          </button> : null}
        </div>
      </form>
    </details>
  );
}
