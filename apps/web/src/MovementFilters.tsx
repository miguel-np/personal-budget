import { useRef } from 'react';
import './movement-filters.css';

interface FilterOption { readonly id: string; readonly name: string; }

interface MovementFiltersProps {
  accounts: readonly FilterOption[];
  categories: readonly FilterOption[];
  searchText: string;
  accountFilter: string;
  categoryFilter: string;
  uncategorizedOnly: boolean;
  setSearchText: (value: string) => void;
  setAccountFilter: (value: string) => void;
  setCategoryFilter: (value: string) => void;
  setUncategorizedOnly: (value: boolean) => void;
  setPage: (value: number) => void;
}

function missingFilterOption(value: string, options: readonly FilterOption[]): boolean {
  return value !== 'all' && !options.some((option) => option.id === value);
}

export function MovementFilters({
  accounts, categories, searchText, accountFilter, categoryFilter, uncategorizedOnly,
  setSearchText, setAccountFilter, setCategoryFilter, setUncategorizedOnly, setPage,
}: MovementFiltersProps) {
  const moreFilters = useRef<HTMLElement>(null);
  const count = Number(accountFilter !== 'all') + Number(categoryFilter !== 'all' || uncategorizedOnly);

  function resetListFilters(): void {
    setAccountFilter('all');
    setCategoryFilter('all');
    setUncategorizedOnly(false);
    setPage(1);
    moreFilters.current?.focus();
  }

  return (
    <div className="filters-panel movement-filter-panel">
      <label className="field-label search-field">Buscar
        <input type="search" placeholder="Concepto, cuenta o categoría" value={searchText}
          onChange={(event) => { setSearchText(event.currentTarget.value); setPage(1); }} />
      </label>
      <details className="movement-filter-details">
        <summary ref={moreFilters}>
          Más filtros{count > 0 ? <>{' '}<span className="date-badge">{count === 1 ? '1 activo' : count + ' activos'}</span></> : null}
        </summary>
        <div className="movement-filter-options" role="group" aria-label="Filtros de esta lista">
          <label className="field-label">Cuenta
            <select aria-describedby="account-filter-scope" value={accountFilter}
              onChange={(event) => { setAccountFilter(event.currentTarget.value); setPage(1); }}>
              <option value="all">Todas las cuentas incluidas</option>
              {missingFilterOption(accountFilter, accounts) ? <option value={accountFilter} disabled>Cuenta no disponible</option> : null}
              {accounts.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="field-label">Categoría
            <select value={categoryFilter}
              onChange={(event) => { setCategoryFilter(event.currentTarget.value); setUncategorizedOnly(false); setPage(1); }}>
              <option value="all">Todas las categorías</option>
              {missingFilterOption(categoryFilter, categories) ? <option value={categoryFilter} disabled>Categoría no disponible</option> : null}
              {categories.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="check-field"><input type="checkbox" checked={uncategorizedOnly}
            onChange={(event) => { setUncategorizedOnly(event.currentTarget.checked); setCategoryFilter('all'); setPage(1); }} /> Sin categoría</label>
        </div>
        <div className="movement-filter-related">
          <p id="account-filter-scope">Estos filtros solo cambian la lista de movimientos, no las cuentas que se usan en el análisis.</p>
          <div className="movement-filter-actions">
            {count > 0 ? <button className="button secondary" type="button" onClick={resetListFilters}>Quitar filtros de esta lista</button> : null}
            <a className="ledger-scope-link" href="#account-scope-heading">Elegir qué cuentas se analizan</a>
          </div>
        </div>
      </details>
    </div>
  );
}
