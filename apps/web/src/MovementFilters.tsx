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

export function MovementFilters({
  accounts, categories, searchText, accountFilter, categoryFilter, uncategorizedOnly,
  setSearchText, setAccountFilter, setCategoryFilter, setUncategorizedOnly, setPage,
}: MovementFiltersProps) {
  return (
    <>
    <a className="ledger-scope-link" href="#account-scope-heading">Cambiar cuentas del análisis</a>
    <div className="filters-panel">
      <label className="field-label search-field">Buscar<input type="search" placeholder="Concepto, cuenta o categoría" value={searchText} onChange={(event) => { setSearchText(event.currentTarget.value); setPage(1); }} /></label>
      <label className="field-label">Cuenta<select aria-describedby="account-filter-scope" value={accountFilter} onChange={(event) => { setAccountFilter(event.currentTarget.value); setPage(1); }}><option value="all">Todas las cuentas del ámbito</option>{accounts.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
      <label className="field-label">Categoría<select value={categoryFilter} onChange={(event) => { setCategoryFilter(event.currentTarget.value); setUncategorizedOnly(false); setPage(1); }}><option value="all">Todas las categorías</option>{categories.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
      <label className="check-field"><input type="checkbox" checked={uncategorizedOnly} onChange={(event) => { setUncategorizedOnly(event.currentTarget.checked); setCategoryFilter('all'); setPage(1); }} /> Sin categoría</label>
    </div>
    <p className="sr-only" id="account-filter-scope">Filtra este registro dentro de las cuentas del análisis.</p>
    </>
  );
}
