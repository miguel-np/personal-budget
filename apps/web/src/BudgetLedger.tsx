import { formatNullableMoney } from './finance-format.js';
import { budgetKnownMinor, verifiedBudgetRatio, unavailableBudgetRatio } from './budget-net-evidence.js';

export interface BudgetCategory {
  categoryId: string;
  categoryName: string;
  groupId: string;
  groupName: string;
  isIncome: boolean;
  isExpenseConfirmed?: boolean;
  hidden: boolean;
  budgetedMinor: number | null;
  spentMinor: number | null;
  netSpentMinor?: number | null;
  netPercentUsed?: number | null;
  availableMinor: number | null;
  percentUsed: number | null;
  carryover: boolean | null;
  state: 'budgeted' | 'zero' | 'unbudgeted' | 'unknown';
}

const labels = {
  budgeted: 'Asignado', zero: 'Asignación cero', unbudgeted: 'Sin asignación explícita', unknown: 'Desconocido',
};

export function HistoricalBudgetCategories({ categories, currency }: { categories: BudgetCategory[]; currency: string }) {
  if (categories.length === 0) return null;
  return <details className="budget-alert-help">
    <summary>Categorías históricas ({categories.length})</summary>
    <p>Estas categorías o sus grupos están ocultos. Puedes consultar sus asignaciones, gasto neto y saldo. Los totales proceden del motor y pueden incluir u omitir estas filas según el modo de presupuesto.</p>
    <BudgetLedger categories={categories} currency={currency} busy={false} label="Presupuestos de categorías históricas" />
  </details>;
}

export function BudgetLedger({ categories, currency, busy, onEdit, label = 'Presupuestos por categoría' }: {
  categories: BudgetCategory[]; currency: string; busy: boolean;
  onEdit?: (category: BudgetCategory, trigger: HTMLButtonElement) => void;
  label?: string;
}) {
  return (
    <div className="budget-table-wrap" role="region" aria-label={label + '; desplázate horizontalmente para ver todas las columnas'} tabIndex={0}>
      <table className="budget-table">
        <caption className="sr-only">Presupuesto del mes por categoría: asignado, gasto neto y disponible</caption>
        <thead><tr><th scope="col">Categoría</th><th scope="col">Disponible</th><th scope="col">Asignado</th><th scope="col">Gasto neto</th><th scope="col">Consumo</th><th scope="col">Estado</th></tr></thead>
        <tbody>{categories.map((category) => {
          const used = verifiedBudgetRatio(category)?.percent ?? null;
          const spent = budgetKnownMinor(category.netSpentMinor);
          const available = budgetKnownMinor(category.availableMinor);
          const negative = available !== null && available < 0;
          return (
            <tr id={'budget-category-' + category.categoryId} key={category.categoryId} tabIndex={-1}>
              <th scope="row"><strong>{category.categoryName}</strong><small>{category.groupName}</small>{onEdit ?
                <button className="button secondary" type="button" disabled={busy} aria-label={'Editar asignación de ' + category.categoryName} onClick={(event) => onEdit(category, event.currentTarget)}>Editar asignación</button> : null}</th>
              <td className={negative ? 'budget-negative' : undefined}><strong>{formatNullableMoney(available, currency)}</strong>{negative ? <small>Saldo negativo</small> : null}</td>
              <td>{formatNullableMoney(budgetKnownMinor(category.budgetedMinor), currency)}</td>
              <td>{formatNullableMoney(spent, currency)}{spent !== null && spent < 0 && <small className="budget-net-refund">Reembolsos superiores al gasto.</small>}</td>
              <td><div className="budget-usage">{used === null ? <span>{unavailableBudgetRatio(category)}</span> : <>
                <div className="bar-track" aria-hidden="true"><span className={used > 100 ? 'over' : ''} style={{ width: Math.min(100, Math.max(0, used)) + '%' }} /></div>
                <small>{new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(used)} %</small>
              </>}</div></td>
              <td><span className={'budget-state state-' + category.state}>{labels[category.state]}</span></td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}
