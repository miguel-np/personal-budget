import { matchesChoice } from './ChoiceSelect.js';
import { SearchField } from './SearchField.js';
import { useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

export interface AccountScopeDraft {
  mode: 'all' | 'selected';
  accountIds: string[];
}

interface AccountScopePanelProps {
  accounts: readonly { id: string; name: string; closed: boolean }[];
  accountScope: { label?: string; warning?: string } | null;
  accountScopeDraft: AccountScopeDraft;
  setAccountScopeDraft: Dispatch<SetStateAction<AccountScopeDraft>>;
  accountScopeSaving: boolean;
  accountScopeSaveError: string;
  accountScopeSaveNotice: string;
  saveAccountScope: () => Promise<void>;
}

export function AccountScopePanel({
  accounts, accountScope, accountScopeDraft, setAccountScopeDraft, accountScopeSaving,
  accountScopeSaveError, accountScopeSaveNotice, saveAccountScope,
}: AccountScopePanelProps) {
  const openAccounts = accounts.filter((account) => !account.closed);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const matching = openAccounts.length < 2 ? openAccounts : openAccounts.filter(account => matchesChoice(account.name, query));
  const openIds = new Set(openAccounts.map((account) => account.id));

  return (
    <section className="panel account-scope-panel" aria-labelledby="account-scope-heading">
      <div className="section-heading">
        <div><h2 id="account-scope-heading" tabIndex={-1}>Cuentas incluidas</h2></div>
        <span className="date-badge">{accountScope?.label ?? 'Cargando ámbito…'}</span>
      </div>
      <p className="setting-hint">Esta selección se aplica al resumen, las tendencias, los informes, el asistente y la planificación. En Movimientos puedes acotarla aún más. Los presupuestos por categoría no usan esta selección.</p>
      {accountScope?.warning ? <p className="form-alert error" role="alert">{accountScope.warning} Selecciona «Todas las cuentas abiertas» o guarda una selección válida para volver a habilitar los análisis.</p> : null}
      <div className="account-scope-mode" role="radiogroup" aria-label="Modo del ámbito de cuentas">
        <label className="check-field">
          <input type="radio" name="account-scope-mode" checked={accountScopeDraft.mode === 'all'}
            onChange={() => setAccountScopeDraft({ mode: 'all', accountIds: [] })} />
          Todas las cuentas abiertas
        </label>
        <label className="check-field">
          <input type="radio" name="account-scope-mode" aria-label="Seleccionar cuentas" checked={accountScopeDraft.mode === 'selected'}
            onChange={() => setAccountScopeDraft((previous) => ({ mode: 'selected', accountIds: previous.mode === 'selected' ? previous.accountIds : [] }))} />
          Seleccionar cuentas
        </label>
      </div>
      {accountScopeDraft.mode === 'selected' ? (
        <div className="account-scope-options" role="group" aria-label="Cuentas seleccionadas para análisis">
          {openAccounts.length > 1 && <SearchField label="Buscar cuentas" inputRef={search} value={query} onChange={setQuery} placeholder="Nombre de la cuenta" />}
          {!!openAccounts.length && <small aria-live="polite">{accountScopeDraft.accountIds.filter(id => openIds.has(id)).length} de {openAccounts.length} seleccionadas</small>}
          {openAccounts.length === 0
            ? <p className="muted-copy">No hay cuentas abiertas disponibles.</p>
            : !matching.length ? <p>Sin coincidencias.</p> : matching.map((account) => (
              <label className="check-field" key={account.id}>
                <input type="checkbox" checked={accountScopeDraft.accountIds.includes(account.id)}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setAccountScopeDraft((previous) => {
                      const validIds = previous.accountIds.filter((id) => openIds.has(id));
                      const ids = checked
                        ? [...validIds.filter((id) => id !== account.id), account.id]
                        : validIds.filter((id) => id !== account.id);
                      return { mode: 'selected', accountIds: ids };
                    });
                  }} />
                {account.name}
              </label>
            ))}
          {accountScopeDraft.accountIds.length === 0 ? <p className="setting-hint">No hay cuentas seleccionadas; los totales serán cero hasta seleccionar alguna.</p> : null}
        </div>
      ) : null}
      <div className="button-row">
        <button className="button primary" type="button" aria-busy={accountScopeSaving} disabled={accountScopeSaving}
          onClick={() => { void saveAccountScope(); }}>
          {accountScopeSaving ? 'Guardando…' : 'Guardar ámbito'}
        </button>
        <button className="button secondary" type="button" disabled={accountScopeSaving}
          onClick={() => setAccountScopeDraft({ mode: 'all', accountIds: [] })}>
          Seleccionar todas
        </button>
      </div>
      {accountScopeSaveError ? <p role="alert" className="form-alert error">{accountScopeSaveError}</p> : null}
      {accountScopeSaveNotice ? <p role="status" className="form-alert success">{accountScopeSaveNotice}</p> : null}
    </section>
  );
}

export function showEarlyScope(route: string, lead: boolean, hasWarning: boolean): boolean {
  return route !== '/budgets' && route !== '/settings' && (!lead || hasWarning);
}
