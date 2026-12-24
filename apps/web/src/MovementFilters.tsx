import { SearchField } from './SearchField.js';
import { ChoiceSelect } from './ChoiceSelect.js';
import { useEffect, useRef, useState } from 'react';
import { InterfaceIcon } from './InterfaceIcon.js';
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

function filterOptions(options: readonly FilterOption[], value: string, all: string, missing: string) {
  const unavailable = value !== 'all' && !options.some(option => option.id === value);
  return [{ id: 'all', name: all }, ...(unavailable ? [{ id: value, name: missing, disabled: true }] : []), ...options];
}

export function MovementFilters({
  accounts, categories, searchText, accountFilter, categoryFilter, uncategorizedOnly,
  setSearchText, setAccountFilter, setCategoryFilter, setUncategorizedOnly, setPage,
}: MovementFiltersProps) {
  const search = useRef<HTMLInputElement>(null);
  const moreFilters = useRef<HTMLElement>(null);
  const count = Number(accountFilter !== 'all') + Number(categoryFilter !== 'all' || uncategorizedOnly);

  const [undo, setUndo] = useState<Pick<MovementFiltersProps, 'accountFilter' | 'categoryFilter' | 'uncategorizedOnly'> | null>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!undo || paused) return;
    const timer = window.setTimeout(() => setUndo(null), 9000);
    return () => window.clearTimeout(timer);
  }, [undo, paused]);

  function resetListFilters(): void {
    setPaused(false);
    setUndo({ accountFilter, categoryFilter, uncategorizedOnly });
    setAccountFilter('all');
    setCategoryFilter('all');
    setUncategorizedOnly(false);
    setPage(1);
    moreFilters.current?.focus();
  }

  return (
    <div id="movement-filters" tabIndex={-1} className="filters-panel movement-filter-panel">
      <SearchField label="Buscar" inputRef={search} placeholder="Concepto, cuenta o categoría" value={searchText} onChange={value => { setSearchText(value); setPage(1); }} />
      <details className="movement-filter-details">
        <summary ref={moreFilters}>
          <InterfaceIcon name="filter" />
          Más filtros{count > 0 ? <>{' '}<span className="date-badge">{count === 1 ? '1 activo' : count + ' activos'}</span></> : null}
        </summary>
        <div className="movement-filter-options" role="group" aria-label="Filtros de esta lista">
          <ChoiceSelect label="Cuenta" icon="/accounts" value={accountFilter} describedBy="account-filter-scope"
            options={filterOptions(accounts, accountFilter, 'Todas las cuentas incluidas', 'Cuenta no disponible')}
            onChange={value => { setUndo(null); setAccountFilter(value); setPage(1); }} />
          <ChoiceSelect label="Categoría" icon="/budgets" value={categoryFilter}
            options={filterOptions(categories, categoryFilter, 'Todas las categorías', 'Categoría no disponible')}
            onChange={value => { setUndo(null); setCategoryFilter(value); setUncategorizedOnly(false); setPage(1); }} />
          <label className="check-field"><input type="checkbox" checked={uncategorizedOnly}
            onChange={(event) => { setUndo(null); setUncategorizedOnly(event.currentTarget.checked); setCategoryFilter('all'); setPage(1); }} /> Sin categoría</label>
        </div>
        <div className="movement-filter-related">
          <p id="account-filter-scope">Estos filtros solo cambian la lista de movimientos, no las cuentas que se usan en el análisis.</p>
          <div className="movement-filter-actions">
            {count > 0 ? <button className="button secondary" type="button" onClick={resetListFilters}>Quitar filtros de esta lista</button> : null}
            <a className="ledger-scope-link" href="#account-scope-heading">Elegir qué cuentas se analizan</a>
          </div>
        </div>
      </details>
      {undo && !count && <div className="undo-notice" onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
        <span role="status">Filtros retirados</span>
        <button type="button" onClick={() => {
          setAccountFilter(undo.accountFilter);
          setCategoryFilter(undo.categoryFilter);
          setUncategorizedOnly(undo.uncategorizedOnly);
          setPage(1);
          setUndo(null);
          moreFilters.current?.focus();
        }}>Deshacer</button>
        <button type="button" aria-label="Cerrar aviso" onClick={() => { setUndo(null); moreFilters.current?.focus(); }}><InterfaceIcon name="close" /></button>
      </div>}
      {count > 0 && <div className="applied-filters">
        {accountFilter !== 'all' && <button type="button" onClick={() => {
          setAccountFilter('all'); setPage(1); moreFilters.current?.focus();
        }}><span className="sr-only">Quitar cuenta </span>{accounts.find(item => item.id === accountFilter)?.name ?? 'Cuenta no disponible'}<InterfaceIcon name="close" /></button>}
        {(categoryFilter !== 'all' || uncategorizedOnly) && <button type="button" onClick={() => {
          setCategoryFilter('all'); setUncategorizedOnly(false); setPage(1); moreFilters.current?.focus();
        }}><span className="sr-only">Quitar filtro </span>{uncategorizedOnly ? 'Sin categoría' : categories.find(item => item.id === categoryFilter)?.name ?? 'Categoría no disponible'}<InterfaceIcon name="close" /></button>}
      </div>}
    </div>
  );
}
