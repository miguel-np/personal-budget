import { LedgerManagement } from './LedgerManagement.js';
import { AccountCreation } from './AccountCreation.js';
import { AccountRename } from './AccountRename.js';
import { AccountReopen } from './AccountReopen.js';
import { refreshCreatedAccounts, type AccountsRefresh } from './account-creation.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { SearchField } from './SearchField.js';
import { useMemo, useRef, useState, type MouseEvent } from 'react';
import { EmptyState } from './AsyncStates.js';
import { assessNetWorth, type NetWorthAssessment } from './financial-signals.js';
import { AccountLedgerRow, type Account } from './AccountLedgerRow.js';
import './accounts-editorial.css';

interface AccountsPanelProps {
  readonly accounts: readonly Account[];
  readonly currency: string;
  readonly activeAccountIds: readonly string[];
  readonly onOpenMovements: (accountId: string) => void;
  readonly onOpenImport: (event: MouseEvent<HTMLAnchorElement>) => void;
  readonly movementBudget: MovementBudgetSnapshot | null;
  readonly onAccountsRefresh: (value: AccountsRefresh) => void;
}

type ListFilter = 'all' | 'open' | 'closed' | 'off-budget';

function matchesFilter(account: Account, query: string, filter: ListFilter) {
  if (!account.name.toLocaleLowerCase('es').includes(query.trim().toLocaleLowerCase('es'))) return false;
  return filter === 'all' || (filter === 'open' && !account.closed) ||
    (filter === 'closed' && account.closed) || (filter === 'off-budget' && account.offBudget);
}

function NetWorthSummary({ assessment, currency, includeOffBudget, onChange }: {
  assessment: NetWorthAssessment; currency: string; includeOffBudget: boolean; onChange: (value: boolean) => void;
}) {
  const label = assessment.status === 'available' ? 'Completo' : assessment.status === 'incomplete' ? 'Incompleto' : 'No disponible';
  return (
    <article className="panel net-worth-panel" aria-labelledby="net-worth-heading">
      <div className="panel-heading"><h3 id="net-worth-heading" tabIndex={-1}>Patrimonio neto</h3><span className="status-chip">{label}</span></div>
      {assessment.amountMinor === null ? null : <strong className="net-worth-value">{new Intl.NumberFormat('es-ES', { style: 'currency', currency, maximumFractionDigits: 2 }).format(assessment.amountMinor / 100)}</strong>}
      {assessment.reasons.length ? <ul className="net-worth-reasons">{assessment.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
      <label className="check-field net-worth-toggle">
        <input type="checkbox" checked={includeOffBudget} onChange={(event) => onChange(event.currentTarget.checked)} />
        Incluir cuentas fuera de presupuesto en el patrimonio
      </label>
      <p>Solo se calcula con saldos convertidos y una clasificación fiable de activo o pasivo en las cuentas incluidas. No se infiere una deuda a partir de un saldo negativo ni del nombre de la cuenta.</p>
    </article>
  );
}

function restoreAccountFocus(opener: HTMLButtonElement | undefined, owner: HTMLElement) {
  requestAnimationFrame(() => {
    if (document.activeElement !== owner && document.activeElement !== document.body) return;
    if (opener?.isConnected && !opener.disabled) opener.focus();
    else document.getElementById('accounts-ledger-heading')?.focus();
  });
}

export function AccountsPanel({ accounts, currency, activeAccountIds, onOpenMovements, onOpenImport, movementBudget, onAccountsRefresh }: AccountsPanelProps) {
  const [includeOffBudget, setIncludeOffBudget] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ListFilter>('all');
  const [renameTarget, setRenameTarget] = useState<{ account: Account; opener: HTMLButtonElement } | null>(null);
  const [reopenTarget, setReopenTarget] = useState<{ account: Account; opener: HTMLButtonElement } | null>(null);
  const [creationBusy, setCreationBusy] = useState(false);
  const [renameBusy, setRenameBusy] = useState(false);
  const [reopenBusy, setReopenBusy] = useState(false);
  const [unverifiedAccounts, setUnverifiedAccounts] = useState<ReadonlySet<string>>(() => new Set());
  const search = useRef<HTMLInputElement>(null);
  const activeIds = useMemo(() => new Set(activeAccountIds), [activeAccountIds]);
  const openCount = accounts.filter((account) => !account.closed).length;
  const assessment = assessNetWorth(accounts, currency, activeAccountIds, includeOffBudget);
  const shown = accounts.filter((account) => matchesFilter(account, query, filter))
    .sort((left, right) => Number(left.closed) - Number(right.closed));
  const clear = () => { setQuery(''); setFilter('all'); search.current?.focus(); };
  function invalidateAccountChange(id: string) {
    setUnverifiedAccounts(current => new Set([...current, id]));
  }
  function refreshAccounts(value: AccountsRefresh) {
    onAccountsRefresh(value);
    setUnverifiedAccounts(new Set());
  }
  const creationBlocked = [renameBusy, reopenBusy].some(Boolean);
  const renameBlocked = [creationBusy, reopenBusy].some(Boolean);
  const reopenBlocked = [creationBusy, renameBusy].some(Boolean);
  const renameUnavailable = (account: Account) => Boolean(renameTarget) || renameBlocked || reopenTarget?.account.id === account.id;
  const reopenUnavailable = (account: Account) => Boolean(reopenTarget) || reopenBlocked || renameTarget?.account.id === account.id;
  function openRename(account: Account, opener: HTMLButtonElement) {
    if (!renameUnavailable(account)) setRenameTarget({ account, opener });
  }
  function openReopen(account: Account, opener: HTMLButtonElement) {
    if (account.closed && !reopenUnavailable(account)) setReopenTarget({ account, opener });
  }
  function closeRename(owner: HTMLElement) { restoreAccountFocus(renameTarget?.opener, owner); setRenameTarget(null); }
  function closeReopen(owner: HTMLElement) { restoreAccountFocus(reopenTarget?.opener, owner); setReopenTarget(null); }

  return (
    <section className="content-section accounts-page" aria-labelledby="accounts-heading">
      <div className="section-heading">
        <div><h2 id="accounts-heading">Cuentas y saldos</h2><p>Es el saldo registrado en el presupuesto, no el dinero disponible para gastar.</p></div>
        <span className="date-badge">Divisa de análisis: {currency}</span>
      </div>

      <AccountCreation empty={openCount === 0} budget={movementBudget} accounts={accounts} activeAccountIds={activeAccountIds} unverifiedAccounts={unverifiedAccounts} disabled={creationBlocked} onBusy={setCreationBusy} onRefresh={refreshAccounts} onOpenImport={onOpenImport} />
      <LedgerManagement key={movementBudget?.movementContext} budget={movementBudget} accounts={accounts} disabled={creationBlocked || creationBusy}
        onSaved={async () => refreshAccounts(await refreshCreatedAccounts(movementBudget))} />
      <section className="panel accounts-ledger" aria-labelledby="accounts-ledger-heading">
        <div className="panel-heading"><h3 id="accounts-ledger-heading" tabIndex={-1}>Listado de cuentas</h3><span>{openCount} abiertas · {accounts.length - openCount} cerradas</span></div>
        <nav className="accounts-jump-links" aria-label="En esta página">
          <a href="#account-scope-heading">Cambiar cuentas del análisis</a>
          <a href="#net-worth-heading">Ir al patrimonio neto</a>
        </nav>
        {accounts.length > 0 ? <div className="accounts-filters">
          <SearchField label="Buscar cuentas" inputRef={search} placeholder="Nombre de la cuenta" value={query} onChange={setQuery} />
          <label className="field-label">Mostrar<select value={filter} onChange={(event) => setFilter(event.currentTarget.value as ListFilter)}>
            <option value="all">Todas las cuentas</option><option value="open">Abiertas</option><option value="closed">Cerradas</option><option value="off-budget">Fuera de presupuesto</option>
          </select></label>
          <span role="status">{shown.length} de {accounts.length} cuentas</span>
        </div> : null}
        {renameTarget && <AccountRename key={renameTarget.account.id} account={renameTarget.account} opener={renameTarget.opener} budget={movementBudget}
          disabled={renameBlocked} onBusy={setRenameBusy} onMutationStart={invalidateAccountChange} onRefresh={refreshAccounts} onClose={closeRename} />}
        {reopenTarget && <AccountReopen key={reopenTarget.account.id} account={reopenTarget.account} opener={reopenTarget.opener} budget={movementBudget}
          disabled={reopenBlocked} onBusy={setReopenBusy} onMutationStart={invalidateAccountChange} onRefresh={refreshAccounts} onClose={closeReopen} />}
        {shown.length > 0 ? <div className="accounts-list">
          {shown.map((account) => <AccountLedgerRow key={account.id} account={account} currency={currency} assessment={assessment}
            inScope={activeIds.has(account.id)} includeOffBudget={includeOffBudget} onOpenMovements={onOpenMovements} onRename={openRename} renameDisabled={renameUnavailable(account)} onReopen={openReopen} reopenDisabled={reopenUnavailable(account)} />)}
        </div> : <EmptyState title={accounts.length ? 'No hay cuentas con estos filtros' : 'No hay cuentas para mostrar'}
          body={accounts.length ? 'Prueba otro nombre o cambia el filtro de cuentas.' : 'No se encontraron cuentas en el presupuesto seleccionado.'}
          action={accounts.length ? <button className="button secondary" type="button" onClick={clear}>Limpiar filtros</button> : undefined} />}
      </section>

      <NetWorthSummary assessment={assessment} currency={currency} includeOffBudget={includeOffBudget} onChange={setIncludeOffBudget} />
      <details className="accounts-help"><summary>¿Qué significa el saldo actual?</summary><p>Es el saldo registrado en el presupuesto. Puede diferir del saldo bancario y del flujo del periodo. Si falta una conversión, se muestra la cifra en la moneda de la cuenta. No se estima un historial de saldos cuando faltan datos.</p></details>
    </section>
  );
}
