import { useId } from 'react';
import type { NetWorthAssessment } from './financial-signals.js';
import { formatAccountBalance, formatMoney, formatUnconvertedMoney } from './finance-format.js';

export interface Account {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
  readonly offBudget: boolean;
  readonly currentBalanceMinor: number | null;
  readonly currencyCode?: string | null;
  readonly nativeCurrencyCode?: string | null;
  readonly displayBalanceMinor?: number | null;
  readonly displayCurrency?: string;
  readonly classification?: 'asset' | 'liability' | null;
  readonly balanceConversion?: { readonly warning?: string };
}

function contributionFor(account: Account, assessment: NetWorthAssessment, currency: string, isActive: boolean, includeOffBudget: boolean) {
  const displayBalance = account.displayBalanceMinor;
  const hasConvertedBalance = displayBalance !== null && displayBalance !== undefined;
  const inAssessment = assessment.includedAccountIds.includes(account.id);
  const contributionMinor = assessment.status === 'available' && inAssessment && hasConvertedBalance
    ? account.classification === 'liability' ? -Math.abs(displayBalance) : displayBalance
    : null;
  const contributionLabel = !inAssessment
    ? account.closed ? 'Excluida: cuenta cerrada'
      : !isActive ? 'Excluida: fuera del ámbito global'
        : account.offBudget && !includeOffBudget ? 'Excluida: fuera de presupuesto'
          : 'Excluida del ámbito patrimonial'
    : contributionMinor === null ? 'Contribución no mostrada'
      : formatMoney(contributionMinor, currency);
  const contributionHint = !inAssessment
    ? 'No se suma al total con las preferencias y el ámbito actuales.'
    : contributionMinor === null
      ? 'La cuenta está incluida. La contribución solo se muestra si el patrimonio se puede calcular completo; consulta el resumen de patrimonio.'
      : account.classification === 'liability'
        ? 'Contribución de pasivo: se resta el saldo absoluto.'
        : 'Contribución de activo: usa el saldo convertido confirmado.';
  return { contributionLabel, contributionHint };
}

function accountAccess(account: Account, inScope: boolean): string {
  if (account.closed) return 'El acceso a movimientos no está disponible para cuentas cerradas.';
  return inScope ? 'Incluida en el análisis' : 'No está incluida en el análisis. Puedes elegirla para ver sus movimientos.';
}

function AccountRowActions({ account, inScope, onOpenMovements, onRename, renameDisabled, onReopen, reopenDisabled }: {
  account: Account; inScope: boolean; onOpenMovements: (accountId: string) => void;
  onRename: (account: Account, opener: HTMLButtonElement) => void; renameDisabled: boolean;
  onReopen: (account: Account, opener: HTMLButtonElement) => void; reopenDisabled: boolean;
}) {
  return (
      <div className="account-ledger-actions">
        <p>{accountAccess(account, inScope)}</p>
        <div className="account-row-buttons">{!account.closed && !inScope
          ? <a className="button secondary" href="#account-scope-heading" aria-label={'Cambiar cuentas del análisis para ' + account.name}>Cambiar cuentas del análisis</a>
          : <button className="button secondary" type="button" aria-label={'Ver movimientos de ' + account.name}
            disabled={account.closed} onClick={() => onOpenMovements(account.id)}>Ver movimientos</button>}
        <button className="button secondary account-rename-trigger" type="button" aria-label={'Cambiar nombre de ' + account.name}
          disabled={renameDisabled} onClick={event => onRename(account, event.currentTarget)}>Cambiar nombre</button>
        {account.closed && <button className="button secondary account-rename-trigger" type="button" aria-label={'Reabrir ' + account.name}
          disabled={reopenDisabled} onClick={event => onReopen(account, event.currentTarget)}>Reabrir cuenta</button>}</div>
      </div>
  );
}

export function AccountLedgerRow({ account, currency, assessment, inScope, includeOffBudget, onOpenMovements, onRename, renameDisabled, onReopen, reopenDisabled }: {
  account: Account; currency: string; assessment: NetWorthAssessment; inScope: boolean; includeOffBudget: boolean;
  onOpenMovements: (accountId: string) => void;
  onRename: (account: Account, opener: HTMLButtonElement) => void; renameDisabled: boolean;
  onReopen: (account: Account, opener: HTMLButtonElement) => void; reopenDisabled: boolean;
}) {
  const titleId = useId();
  const nativeCurrency = account.nativeCurrencyCode ?? account.currencyCode ?? null;
  const displayCurrency = account.displayCurrency ?? currency;
  const hasConversion = account.displayBalanceMinor !== null && account.displayBalanceMinor !== undefined;
  const foreign = nativeCurrency !== null && nativeCurrency !== displayCurrency;
  const balance = formatAccountBalance(account.currentBalanceMinor, account.displayBalanceMinor, displayCurrency, nativeCurrency);
  const { contributionLabel, contributionHint } = contributionFor(account, assessment, currency, inScope, includeOffBudget);

  return (
    <article className="account-ledger-row" aria-labelledby={titleId}>
      <div>
        <h4 id={titleId}>{account.name}</h4>
        <p className="account-ledger-state">{account.closed ? 'Cerrada' : 'Abierta'} · {account.offBudget ? 'Fuera de presupuesto' : 'Dentro del presupuesto'}</p>
      </div>
      <dl className="account-ledger-balance"><div>
        <dt>Saldo actual</dt>
        <dd>{balance}</dd>
        {foreign && !hasConversion && account.currentBalanceMinor !== null ? <dd className="account-ledger-conversion"><small>{account.balanceConversion?.warning ?? 'Sin conversión a ' + displayCurrency + '.'}</small></dd> : null}
        {foreign && hasConversion ? <dd className="account-ledger-conversion"><small>Convertido a {displayCurrency}</small></dd> : null}
      </div></dl>
      <AccountRowActions account={account} inScope={inScope} onOpenMovements={onOpenMovements} onRename={onRename} renameDisabled={renameDisabled} onReopen={onReopen} reopenDisabled={reopenDisabled} />
      <details className="account-ledger-detail">
        <summary>Procedencia y patrimonio<span className="sr-only"> de {account.name}</span></summary>
        <dl>
          {foreign && hasConversion ? <div><dt>Saldo en moneda nativa</dt><dd>{account.currentBalanceMinor === null ? 'Saldo desconocido' : formatUnconvertedMoney(account.currentBalanceMinor, nativeCurrency)}</dd></div> : null}
          <div><dt>Contribución al patrimonio</dt><dd>{contributionLabel}</dd><dd className="account-ledger-note">{contributionHint}</dd></div>
        </dl>
      </details>
    </article>
  );
}
