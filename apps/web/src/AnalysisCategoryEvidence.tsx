import { useId } from 'react';
import { formatMoney } from './finance-format.js';

interface CategoryAmount { label: string; amountMinor: number }

export function AnalysisCategoryEvidence({ categories, currency, omitted }: {
  categories: readonly CategoryAmount[];
  currency: string;
  omitted?: number | undefined;
}) {
  const hint = useId();
  if (!categories.length) return <p>No hay categorías de gasto para mostrar en este periodo.</p>;
  const positives = categories.filter(row => row.amountMinor > 0);
  const scale = positives.length >= 2 ? Math.max(...positives.map(row => row.amountMinor)) : null;
  return <>
    {scale !== null && <p className="section-footnote" id={hint}>Las barras comparan los importes positivos de las categorías mostradas, no el total del presupuesto.</p>}
    <ul className="analysis-category-list" aria-label="Importes por categoría" aria-describedby={scale !== null ? hint : undefined}>
      {categories.map((category, index) => <li key={category.label + ':' + index} className="analysis-category-row">
        <span>{category.label}</span>{' '}
        <strong>{formatMoney(category.amountMinor, currency)}</strong>
        {scale !== null && category.amountMinor > 0 && <span className="analysis-category-track" aria-hidden="true">
          <span className="analysis-category-bar" style={{ width: (100 * category.amountMinor / scale) + '%' }} />
        </span>}
      </li>)}
    </ul>
    {omitted !== undefined && omitted > 0 && <p className="section-footnote">
      {omitted === 1 ? 'Queda 1 categoría sin mostrar.' : 'Quedan ' + omitted + ' categorías sin mostrar.'}
    </p>}
  </>;
}
