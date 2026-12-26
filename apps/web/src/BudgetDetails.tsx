import { parseBudgetAllocation } from './budget-allocation-amount.js';
import { MoneyInput } from './MoneyInput.js';
import type { Ref } from 'react';
import { FeedbackMessage } from './AsyncStates.js';
import { formatNullableMoney } from './finance-format.js';
import type { BudgetCategory } from './BudgetLedger.js';

export interface BudgetTotals {
  totalBudgetedMinor: number | null;
  totalSpentMinor: number | null;
  totalBalanceMinor: number | null;
  totalIncomeMinor: number | null;
  incomeAvailableMinor: number | null;
  toBudgetMinor: number | null;
}

function BudgetConsumption({ assigned, spent }: { assigned: number | null; spent: number | null }) {
  if (assigned === null || spent === null || assigned <= 0 || spent < 0) return null;
  const used = spent / assigned * 100;
  const over = used > 100;
  const label = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(used) + ' %';
  return (
    <div className="budget-month-consumption">
      <div><span>Consumo de lo asignado</span><strong>{label}</strong></div>
      <progress className={'budget-consumption-progress' + (over ? ' over' : '')} max={100}
        value={Math.min(100, used)} aria-hidden={over || undefined}
        aria-label={over ? undefined : 'Consumo de lo asignado: ' + label} />
    </div>
  );
}

export function BudgetMonthSummary({ totals, currency }: { totals: BudgetTotals; currency: string }) {
  const { totalBudgetedMinor, totalSpentMinor, toBudgetMinor } = totals;
  const variance = totalBudgetedMinor !== null && totalSpentMinor !== null ? totalBudgetedMinor - totalSpentMinor : null;
  const isOver = variance !== null && variance < 0;
  return (
          <div className="panel budget-month-summary">
            <h3>Balance del mes</h3>
            <dl className="budget-totals">
              <div>
                <dt>Por asignar</dt>
                <dd className={toBudgetMinor !== null && toBudgetMinor < 0 ? 'budget-negative' : undefined}>
                  {formatNullableMoney(toBudgetMinor, currency)}
                </dd>
                <dd className="budget-total-hint">{toBudgetMinor === null
                  ? 'Falta el importe por asignar de este mes.'
                  : toBudgetMinor < 0 ? 'Las asignaciones superan el dinero disponible para repartir.'
                    : toBudgetMinor === 0 ? 'No queda dinero por repartir entre categorías.'
                      : 'Dinero que todavía puedes repartir entre categorías.'}</dd>
              </div>
              <div><dt>{isOver ? 'Gasto por encima de lo asignado' : 'Asignado menos gastado'}</dt><dd className={isOver ? 'budget-negative' : undefined}>{formatNullableMoney(variance, currency)}</dd></div>
              <div><dt>Asignado</dt><dd>{formatNullableMoney(totals.totalBudgetedMinor, currency)}</dd></div>
              <div><dt>Gastado</dt><dd>{formatNullableMoney(totals.totalSpentMinor, currency)}</dd></div>
            </dl>
            <BudgetConsumption assigned={totalBudgetedMinor} spent={totalSpentMinor} />
          </div>
  );
}

export function BudgetAllocationEditor({ currency, editingCategory, month, allocation, saving, blocked, unconfirmed, checking, readbackNotice, checkRef, allocationError, inputRef, onChange, onSave, onCheck, onLeave, onCancel }: {
  currency: string; editingCategory: BudgetCategory; month: string; allocation: string; saving: boolean; blocked?: boolean; allocationError: string;
  unconfirmed: boolean; checking: boolean; readbackNotice: string; checkRef: Ref<HTMLButtonElement>;
  inputRef: Ref<HTMLInputElement>; onChange: (value: string) => void; onSave: () => void; onCheck: () => void; onLeave: () => void; onCancel: () => void;
}) {
  const locked = saving || unconfirmed || checking || blocked;
  return (
    <form className="budget-editor" aria-labelledby="budget-edit-title" onSubmit={(event) => {
              event.preventDefault();
              if (!locked) onSave();
            }} onKeyDown={(event) => {
              if (event.key === 'Escape' && !locked) { event.preventDefault(); onCancel(); }
            }}>
              <h4 id="budget-edit-title">Editar asignación de {editingCategory.categoryName}</h4>
              <p id="budget-edit-hint">El importe se guardará en el presupuesto para el mes {month}.</p>
              <p id="budget-allocation-format" className="budget-total-hint">Escribe el importe sin símbolo de moneda, con hasta dos decimales. Por ejemplo: 1234,56.</p>
              <label className="field-label">Nueva asignación para {editingCategory.categoryName}<MoneyInput currency={currency} minor={parseBudgetAllocation(allocation)} ref={inputRef} type="text" value={allocation} onChange={(event) => onChange(event.currentTarget.value)} disabled={locked} autoComplete="off" aria-describedby="budget-edit-hint budget-allocation-format" /></label>
              {allocationError ? <FeedbackMessage tone="error">{allocationError}</FeedbackMessage> : null}
              {readbackNotice ? <p className="section-footnote" role="status">{readbackNotice}</p> : null}
              <div className="button-row"><button className="button primary" type="submit" aria-busy={saving} disabled={locked}>{saving ? 'Guardando…' : 'Guardar'}</button>
                {unconfirmed ? <button className="button secondary" type="button" ref={checkRef} aria-busy={checking} disabled={checking || saving} onClick={onCheck}>{checking ? 'Comprobando…' : 'Comprobar asignación'}</button> : null}
                {unconfirmed ? <button className="button secondary" type="button" disabled={checking || saving} onClick={onLeave}>Cerrar sin comprobar</button> :
                  <button className="button secondary" type="button" disabled={locked} onClick={onCancel}>Cancelar</button>}</div>
            </form>
  );
}
