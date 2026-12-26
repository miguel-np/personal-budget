import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Account } from './AccountLedgerRow.js';
import type { AccountsRefresh } from './account-creation.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { assertReopenBudget, confirmReopenedAccount, parseReopenReceipt, parseReopenReview, postReopen, prepareReopen, readReopenAccounts, reopenRejection, sameReopenScope, type ReopenDetails, type ReopenPrepared, type ReopenReview, type ScopeReadback } from './account-reopen.js';

interface Props {
  account: Account; opener: HTMLButtonElement; budget: MovementBudgetSnapshot | null; disabled: boolean;
  onBusy: (busy: boolean) => void; onMutationStart: (id: string) => void; onRefresh: (value: AccountsRefresh) => void; onClose: (owner: HTMLElement) => void;
}
type Outcome = { kind: 'uncertain' } | { kind: 'receipt'; details: ReopenDetails; scopeCheck: ScopeReadback | null };
function ScopeEffect({ details }: { details: ReopenDetails }) {
  return <>
    <p>{details.includedAfterReopen ? 'La selección guardada incluye esta cuenta. Al reabrirla, volverá a formar parte del análisis si la selección es válida.' : 'La cuenta seguirá fuera del análisis con la selección guardada actualmente. Podrás incluirla manualmente en las cuentas del análisis.'}</p>
    <p>No se modifica la selección guardada. Si quedan otras cuentas cerradas en la selección, debes revisarla.</p>
  </>;
}
function ScopeResult({ scope }: { scope: ScopeReadback }) {
  switch (scope) {
    case 'included': return <p>La cuenta está incluida en el análisis según la selección guardada.</p>;
    case 'excluded': return <p>La cuenta está fuera del análisis. Puedes <a href="#account-scope-heading">cambiar las cuentas incluidas</a> si lo deseas.</p>;
    case 'changed': return <p>La selección del análisis ha cambiado desde la revisión. <a href="#account-scope-heading">Comprueba las cuentas incluidas</a>; esta acción no ha modificado la selección guardada.</p>;
    case 'pending': return <p>No se ha podido comprobar la inclusión de esta cuenta en el análisis. <a href="#account-scope-heading">Revisa las cuentas seleccionadas</a>.</p>;
  }
}
function ReopenReviewDetails({ details }: { details: ReopenDetails }) {
  return <><dl className="account-create-review">
    <div><dt>Cuenta</dt><dd>{details.name}</dd></div>
    <div><dt>Estado</dt><dd>Cerrada → Abierta</dd></div>
    <div><dt>Tipo</dt><dd>{details.offBudget ? 'Fuera del presupuesto' : 'Dentro del presupuesto'}</dd></div>
    <div><dt>Divisa nativa</dt><dd>{details.currencyCode ?? 'No registrada'}</dd></div>
    <div><dt>Selección del análisis</dt><dd>{details.scope.mode === 'all' ? 'Todas las cuentas abiertas' : 'Cuentas seleccionadas'}</dd></div>
  </dl><ScopeEffect details={details} /></>;
}
function readbackNotice(accounts: readonly Account[], accountId: string, uncertain = true) {
  const matches = accounts.filter(account => account.id === accountId);
  const state = matches.length === 1 ? ` La cuenta figura ${matches[0]!.closed ? 'cerrada' : 'abierta'} en el listado actual.` : ' Consulta el estado actual en el listado.';
  return (uncertain ? 'Listado comprobado sin repetir la reapertura.' : 'Listado comprobado.') + state;
}
export function AccountReopen({ account, opener, budget, disabled, onBusy, onMutationStart, onRefresh, onClose }: Props) {
  const [reviewed, setReviewed] = useState<{ prepared: ReopenPrepared; review: ReopenReview } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const focusRequest = useRef<{ target: 'review' | 'result'; owner: Element | null } | null>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (document.activeElement === opener || document.activeElement === document.body) reviewButton.current?.focus();
  }, [opener]);
  useLayoutEffect(() => {
    if (busy || !focusRequest.current) return;
    const request = focusRequest.current; focusRequest.current = null;
    if (document.activeElement !== request.owner && document.activeElement !== document.body) return;
    (request.target === 'review' ? heading.current : result.current)?.focus();
  }, [busy, reviewed, outcome, error, notice]);
  async function during(action: () => Promise<void>) {
    if (lock.current || disabled) return;
    lock.current = true; setBusy(true); onBusy(true);
    try { await action(); } finally { lock.current = false; setBusy(false); onBusy(false); }
  }
  async function prepare(owner: HTMLElement) {
    if (outcome || disabled || busy) return;
    setReviewed(null); setError(''); setNotice('');
    await during(async () => {
      try {
        if (!budget) throw new Error('No se puede comprobar el presupuesto activo. Recarga la aplicación.');
        const current = await readReopenAccounts(budget);
        const prepared = prepareReopen(account, current, budget);
        const response = await postReopen(true, prepared.body);
        const review = response.status === 200 ? parseReopenReview(response.data, prepared.expected) : null;
        if (!review) { setError(reopenRejection(response.status, response.code) ?? 'No se pudo verificar la revisión. Comprueba el listado y vuelve a revisar.'); return; }
        await assertReopenBudget(budget);
        focusRequest.current = { target: 'review', owner };
        setReviewed({ prepared, review });
      } catch (cause) { setError(cause instanceof Error && !(cause instanceof TypeError) ? cause.message : 'No se pudo revisar la reapertura.'); }
    });
  }
  async function refresh(currentOutcome: Outcome) {
    setError(''); setNotice('');
    if (currentOutcome.kind === 'receipt') setOutcome({ ...currentOutcome, scopeCheck: null });
    try {
      const refreshed = await readReopenAccounts(budget);
      onRefresh(refreshed);
      if (currentOutcome.kind === 'uncertain') { setNotice(readbackNotice(refreshed.accounts, account.id)); return; }
      const scopeCheck = confirmReopenedAccount(refreshed, currentOutcome.details);
      setOutcome({ ...currentOutcome, scopeCheck });
      if (!scopeCheck) setError('No se ha podido comprobar la reapertura en el listado. Vuelve a comprobarlo sin repetir el cambio.');
    } catch { setError('No se ha podido comprobar la reapertura. Comprueba el listado sin repetir el cambio.'); }
  }
  async function checkList(owner: HTMLElement) {
    focusRequest.current = { target: 'result', owner };
    await during(async () => {
      if (outcome) { await refresh(outcome); return; }
      setError(''); setNotice(''); setReviewed(null);
      try { const current = await readReopenAccounts(budget); onRefresh(current); setNotice(readbackNotice(current.accounts, account.id, false)); }
      catch { setError('No se pudo comprobar el listado. No se ha repetido ninguna solicitud de reapertura.'); }
    });
  }
  async function commit(owner: HTMLElement) {
    if (!reviewed || outcome || disabled || busy) return;
    focusRequest.current = { target: 'result', owner };
    await during(async () => {
      setError(''); setNotice('');
      try {
        if (!budget) throw new Error();
        const fresh = prepareReopen(account, await readReopenAccounts(budget), budget);
        if (!sameReopenScope(fresh.expected.scope, reviewed.prepared.expected.scope)) throw new Error();
      } catch { setReviewed(null); setError('No se ha enviado la reapertura. El presupuesto, la cuenta o la selección del análisis ya no coinciden. Comprueba el listado y vuelve a revisar.'); return; }
      setReviewed(null); onMutationStart(account.id);
      try {
        const response = await postReopen(false, { ...reviewed.prepared.body, reviewToken: reviewed.review.reviewToken, confirmed: true });
        const details = parseReopenReceipt(response.status, response.data, reviewed.prepared.expected);
        if (details) { const next = { kind: 'receipt', details, scopeCheck: null } as const; setOutcome(next); await refresh(next); return; }
        const rejection = response.status === 409 ? reopenRejection(response.status, response.code) : null;
        if (rejection) { setError(rejection); return; }
      } catch { /* The account might already be open. Never repeat the write automatically. */ }
      setOutcome({ kind: 'uncertain' }); setError('No se ha podido comprobar la reapertura. Comprueba el listado antes de volver a intentarlo; no se repetirá automáticamente.');
    });
  }
  const locked = busy || disabled;
  const scopeCheck = outcome?.kind === 'receipt' ? outcome.scopeCheck : null;
  return <section className="account-rename-panel" aria-labelledby={id + '-title'}>
    <h4 id={id + '-title'}>Reabrir {account.name}</h4>
    <p>La cuenta volverá a estar abierta para gestionar movimientos. No vuelve a conectar el banco, no solicita traspasos ni cambia la selección guardada del análisis.</p>
    {reviewed && <section className="account-create-confirmation" aria-labelledby={id + '-review'}>
      <h4 id={id + '-review'} tabIndex={-1} ref={heading}>Revisar reapertura</h4>
      <ReopenReviewDetails details={reviewed.review} />
    </section>}
    {!outcome && <div className="button-row account-create-actions">
      <button ref={reviewButton} type="button" className={reviewed ? 'button secondary' : 'button primary'} disabled={locked} onClick={event => void prepare(event.currentTarget)}>Revisar reapertura</button>
      {reviewed && <button type="button" className="button primary" disabled={locked} onClick={event => void commit(event.currentTarget)}>Confirmar reapertura</button>}
    </div>}
    {scopeCheck && <><p role="status" tabIndex={-1} ref={result}>Cuenta reabierta: {account.name}</p><ScopeResult scope={scopeCheck} /></>}
    {notice && <p role="status" ref={!scopeCheck && !error ? result : undefined} tabIndex={-1}>{notice}</p>}
    {error && <p role="alert" className="form-alert warning" tabIndex={-1} ref={result}>{error}</p>}
    <div className="button-row account-create-actions">
      {(outcome || error) && <button type="button" className="button secondary" disabled={locked} onClick={event => void checkList(event.currentTarget)}>Comprobar listado</button>}
      <button type="button" className="button secondary" disabled={locked} onClick={event => onClose(event.currentTarget)}>{outcome ? 'Cerrar reapertura' : 'Cancelar reapertura'}</button>
    </div>
  </section>;
}
