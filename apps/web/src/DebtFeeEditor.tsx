import { useLayoutEffect, useRef } from 'react';
import { parseMinor } from './debt-planner-format.js';
import type { DebtCapitalizedFee } from './debt-planner-contract.js';

export interface DebtFeeDraft {
  id: string;
  effectiveMonth: string;
  amount: string;
  description: string;
}

export function buildDebtFees(fees: readonly DebtFeeDraft[], currency: string): DebtCapitalizedFee[] {
  return fees.map((fee, index) => {
    const label = 'Cargo ' + (index + 1);
    if (!/^(?:19\d{2}|[2-9]\d{3})-(?:0[1-9]|1[0-2])$/.test(fee.effectiveMonth)) throw new Error(label + ': indica un mes válido.');
    const amountMinor = parseMinor(fee.amount, currency, label);
    if (amountMinor <= 0) throw new Error(label + ': introduce un importe mayor que cero.');
    const description = fee.description.trim();
    return { id: fee.id, effectiveMonth: fee.effectiveMonth, amountMinor, ...(description ? { description } : {}) };
  });
}

export function DebtFeeEditor({ fees, disabled, onChange }: { fees: readonly DebtFeeDraft[]; disabled: boolean; onChange: (fees: DebtFeeDraft[]) => void }) {
  const editor = useRef<HTMLFieldSetElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const nextFocus = useRef<{ index: number; control: 'month' | 'remove' } | null>(null);
  useLayoutEffect(() => {
    const target = nextFocus.current;
    nextFocus.current = null;
    if (!target || disabled) return;
    const row = editor.current?.querySelectorAll<HTMLFieldSetElement>('.debt-fee-row').item(target.index);
    const selector = target.control === 'month' ? 'input[type="month"]' : 'button';
    const control = row?.querySelector<HTMLElement>(selector) ?? addButton.current;
    control?.focus();
  }, [fees, disabled]);

  function addFee(): void {
    nextFocus.current = { index: fees.length, control: 'month' };
    onChange([...fees, { id: crypto.randomUUID(), effectiveMonth: '', amount: '', description: '' }]);
  }

  function removeFee(id: string, index: number): void {
    const remaining = fees.filter((fee) => fee.id !== id);
    nextFocus.current = { index: Math.max(0, Math.min(index, remaining.length - 1)), control: 'remove' };
    onChange(remaining);
  }

  const update = (id: string, field: 'effectiveMonth' | 'amount' | 'description', value: string) =>
    onChange(fees.map((fee) => fee.id === id ? { ...fee, [field]: value } : fee));
  return (
    <fieldset ref={editor} className="debt-rate-schedule" disabled={disabled}>
      <legend>Cargos añadidos al saldo</legend>
      <p className="section-footnote">Úsalos solo para cargos que todavía no estén incluidos en el saldo pendiente. Se suman antes de calcular intereses. No se registra ningún pago en Actual Budget.</p>
      {fees.map((fee, index) => (
        <fieldset key={fee.id} className="form-grid debt-fee-row">
          <legend>Cargo {index + 1}</legend>
          <label className="field-label">Mes efectivo
            <input type="month" required min="1900-01" value={fee.effectiveMonth} onChange={(event) => update(fee.id, 'effectiveMonth', event.currentTarget.value)} />
          </label>
          <label className="field-label">Importe
            <input inputMode="decimal" required placeholder="0,00" value={fee.amount} onChange={(event) => update(fee.id, 'amount', event.currentTarget.value)} />
          </label>
          <label className="field-label">Descripción (opcional)
            <input maxLength={160} value={fee.description} onChange={(event) => update(fee.id, 'description', event.currentTarget.value)} />
          </label>
          <button type="button" className="button secondary" aria-label={'Quitar cargo ' + (index + 1)} onClick={() => removeFee(fee.id, index)}>Quitar</button>
        </fieldset>
      ))}
      <div className="button-row">
        <button ref={addButton} type="button" className="button secondary" disabled={fees.length >= 600} onClick={addFee}>Añadir cargo</button>
        <span className="section-footnote">{fees.length} de 600 cargos</span>
      </div>
    </fieldset>
  );
}
