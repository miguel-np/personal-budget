import { EmptyState } from './AsyncStates.js';
import { formatMoney } from './finance-format.js';

interface CategoryTotal {
  categoryId: string | null;
  categoryName: string;
  amountMinor: number;
  transactionCount: number;
}

export function CategoryBars({ totals, currency, periodLabel, explore = false }: { totals: readonly CategoryTotal[]; currency: string; periodLabel: string; explore?: boolean }) {
  if (!totals.length) return <EmptyState title="Sin movimientos por categoría" body="No hay importes clasificados para mostrar en este periodo." />;
  const maxValue = Math.max(1, ...totals.map((item) => Math.abs(item.amountMinor)));
  return (
    <>
      <div className="category-bars">
        {totals.map((item) => {
          const key = item.categoryId ?? 'uncategorized';
          const label = <><span>{item.categoryName}</span><strong>{formatMoney(item.amountMinor, currency)}</strong></>;
          const width = Math.abs(item.amountMinor) / maxValue * 100;
          return explore ? (
            <div className="category-bar-row" key={key}>
              <details className="report-category-detail">
                <summary><span className="category-bar-label">{label}</span></summary>
                <p>{item.transactionCount} {item.transactionCount === 1 ? 'movimiento' : 'movimientos'}</p>
              </details>
              <div className="bar-track" aria-hidden="true"><span style={{ width: width + '%' }} /></div>
            </div>
          ) : (
            <div className="category-bar-row" key={key}>
              <div className="category-bar-label">{label}</div>
              <div className="bar-track" role="img" aria-label={item.categoryName + ': ' + formatMoney(item.amountMinor, currency)}>
                <span style={{ width: Math.max(2, width) + '%' }} />
              </div>
            </div>
          );
        })}
      </div>
      <details className="chart-data-disclosure">
        <summary>Ver datos en tabla</summary>
        <div className="trend-table-wrap" role="region" aria-label="Datos del gasto por categoría" tabIndex={0}>
          <table className="trend-table">
            <caption className="sr-only">Gastos por categoría para el periodo {periodLabel}. Importes exactos en {currency} y número de movimientos.</caption>
            <thead>
              <tr><th scope="col">Categoría</th><th scope="col">Importe ({currency})</th><th scope="col">Operaciones</th></tr>
            </thead>
            <tbody>{totals.map((item) => (
              <tr key={item.categoryId ?? 'uncategorized'}>
                <td>{item.categoryName}</td>
                <td className="trend-number expense-text">{formatMoney(item.amountMinor, currency)}</td>
                <td>{item.transactionCount}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </>
  );
}
