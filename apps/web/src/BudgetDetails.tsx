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

function safeMinor(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function knownPresentation(value: unknown): { assigned: number | null; spent: number | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { assigned: null, spent: null };
  const { budgetMode, assignedMinor, netSpentMinor } = value as Record<string, unknown>;
  if (budgetMode !== 'envelope' && budgetMode !== 'tracking' && budgetMode !== 'unknown') return { assigned: null, spent: null };
  return { assigned: budgetMode === 'unknown' ? null : safeMinor(assignedMinor), spent: safeMinor(netSpentMinor) };
}

function BudgetConsumption({ assigned, spent }: { assigned: number | null; spent: number | null }) {
  if (assigned === null || spent === null || assigned <= 0 || spent < 0) return null;
  const used = spent / assigned * 100;
  const over = used > 100;
  const label = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(used) + ' %';
  return (
    <div className="budget-month-consumption">
      <div><span>Consumo de la asignación del mes</span><strong>{label}</strong></div>
      <progress className={'budget-consumption-progress' + (over ? ' over' : '')} max={100}
        value={Math.min(100, used)} aria-hidden={over || undefined}
        aria-label={over ? undefined : 'Consumo de la asignación del mes: ' + label} />
    </div>
  );
}

export function BudgetMonthSummary({ totals, presentation, currency }: { totals: BudgetTotals; presentation?: unknown; currency: string }) {
  // Actual owns the balance and the backend confirms which convention normalizes the monthly assignment.
  const balance = safeMinor(totals?.totalBalanceMinor);
  const toBudgetMinor = safeMinor(totals?.toBudgetMinor);
  const { assigned, spent } = knownPresentation(presentation);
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
              <div>
                <dt>Saldo del presupuesto</dt>
                <dd className={balance !== null && balance < 0 ? 'budget-negative' : undefined}>{formatNullableMoney(balance, currency)}</dd>
                <dd className="budget-total-hint">Puede incluir importes de meses anteriores; no es el saldo de tus cuentas.</dd>
              </div>
              <div><dt>Asignado</dt><dd>{formatNullableMoney(assigned, currency)}</dd></div>
              <div><dt>Gasto neto</dt><dd>{formatNullableMoney(spent, currency)}</dd>
                {spent !== null && spent < 0 && <dd className="budget-total-hint">Reembolsos superiores al gasto.</dd>}</div>
            </dl>
            <BudgetConsumption assigned={assigned} spent={spent} />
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
