import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { Account } from './AccountLedgerRow.js';
import type { AccountsRefresh } from './account-creation.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { assertRenameBudget, parseRenameReceipt, parseRenameReview, postRename, prepareRename, readRenameAccounts, renameReadbackMatches, renameRejection, type RenameDetails, type RenamePrepared, type RenameReview } from './account-rename.js';

interface Props {
  account: Account; opener: HTMLButtonElement; budget: MovementBudgetSnapshot | null; disabled: boolean;
  onBusy: (busy: boolean) => void; onMutationStart: (id: string) => void; onRefresh: (value: AccountsRefresh) => void; onClose: (owner: HTMLElement) => void;
}
type Outcome = { kind: 'uncertain' } | { kind: 'receipt'; details: RenameDetails; checked: boolean };
function RenameReviewDetails({ details }: { details: RenameDetails }) {
  return <dl className="account-create-review">
    <div><dt>Nombre actual</dt><dd>{details.previousName}</dd></div>
    <div><dt>Nombre nuevo</dt><dd>{details.name}</dd></div>
    <div><dt>Estado</dt><dd>{details.closed ? 'Cerrada (seguirá cerrada)' : 'Abierta'}</dd></div>
    <div><dt>Tipo</dt><dd>{details.offBudget ? 'Fuera del presupuesto' : 'Dentro del presupuesto'}</dd></div>
    <div><dt>Divisa nativa</dt><dd>{details.currencyCode ?? 'No registrada'}</dd></div>
  </dl>;
}
export function AccountRename({ account, opener, budget, disabled, onBusy, onMutationStart, onRefresh, onClose }: Props) {
  const [name, setName] = useState(account.name);
  const [reviewed, setReviewed] = useState<{ prepared: RenamePrepared; review: RenameReview } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const focusRequest = useRef<{ target: 'review' | 'result'; owner: Element | null } | null>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (document.activeElement === opener || document.activeElement === document.body) field.current?.focus();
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
  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (outcome || disabled || busy) return;
    const owner = document.activeElement;
    setReviewed(null); setError(''); setNotice('');
    await during(async () => {
      try {
        if (!budget) throw new Error('No se puede comprobar el presupuesto activo. Recarga la aplicación.');
        const current = await readRenameAccounts(budget);
        const prepared = prepareRename(account, name, current.accounts, budget);
        const response = await postRename(true, prepared.body);
        const review = response.status === 200 ? parseRenameReview(response.data, prepared.expected) : null;
        if (!review) { setError(renameRejection(response.status, response.code) ?? 'No se pudo verificar la revisión. Comprueba los datos y vuelve a revisar.'); return; }
        await assertRenameBudget(budget);
        focusRequest.current = { target: 'review', owner };
        setReviewed({ prepared, review });
      } catch (cause) { setError(cause instanceof Error && !(cause instanceof TypeError) ? cause.message : 'No se pudo comprobar el presupuesto activo. Recarga antes de revisar.'); }
    });
  }
  async function refresh(currentOutcome: Outcome) {
    setError(''); setNotice('');
    if (currentOutcome.kind === 'receipt') setOutcome({ ...currentOutcome, checked: false });
    try {
      const refreshed = await readRenameAccounts(budget);
      onRefresh(refreshed);
      if (currentOutcome.kind === 'uncertain') { setNotice('Listado comprobado sin repetir el cambio. Consulta el nombre actual antes de tomar otra decisión.'); return; }
      const checked = renameReadbackMatches(refreshed.accounts, currentOutcome.details);
      setOutcome({ ...currentOutcome, checked });
      if (!checked) setError('No se ha podido comprobar el cambio en el listado. Vuelve a comprobarlo sin repetir el cambio.');
    } catch { setError('No se ha podido comprobar el cambio. Comprueba el listado sin repetirlo.'); }
  }
  async function commit(owner: HTMLElement) {
    if (!reviewed || outcome || disabled || busy) return;
    focusRequest.current = { target: 'result', owner };
    await during(async () => {
      setError(''); setNotice('');
      try { await assertRenameBudget(budget); } catch { setReviewed(null); setError('No se ha enviado el cambio. El presupuesto activo ha cambiado o no se puede comprobar. Recarga antes de revisar.'); return; }
      setReviewed(null);
      onMutationStart(account.id);
      try {
        const response = await postRename(false, { ...reviewed.prepared.body, reviewToken: reviewed.review.reviewToken, confirmed: true });
        const details = parseRenameReceipt(response.status, response.data, reviewed.prepared.expected);
        if (details) { const next = { kind: 'receipt', details, checked: false } as const; setOutcome(next); await refresh(next); return; }
        const rejection = response.status === 409 ? renameRejection(response.status, response.code) : null;
        if (rejection) { setError(rejection); return; }
      } catch { /* The rename might already be recorded. Never repeat the write automatically. */ }
      setOutcome({ kind: 'uncertain' }); setError('No se ha podido comprobar el cambio. Comprueba el listado antes de volver a intentarlo; no se repetirá automáticamente.');
    });
  }
  const locked = busy || disabled;
  const complete = outcome?.kind === 'receipt' && outcome.checked;
  return <section className="account-rename-panel" aria-labelledby={id + '-title'}>
    <h4 id={id + '-title'}>Cambiar nombre de {account.name}</h4>
    <p>Solo cambia la etiqueta de esta cuenta y de sus movimientos. No cambia el saldo, la divisa ni su estado.</p>
    {!complete && <form onSubmit={event => void prepare(event)} className="account-rename-form">
      <label className="field-label">Nuevo nombre<input ref={field} value={name} onChange={event => { if (!locked && !outcome) { setName(event.target.value); setReviewed(null); setError(''); } }} maxLength={120} required disabled={locked || Boolean(outcome)} /></label>
      {reviewed && <section className="account-create-confirmation" aria-labelledby={id + '-review'}>
        <h4 id={id + '-review'} tabIndex={-1} ref={heading}>Revisar cambio de nombre</h4>
        <RenameReviewDetails details={reviewed.review} />
        <p>El nombre nuevo también aparecerá en el histórico de movimientos e informes.</p>
      </section>}
      {!outcome && <div className="button-row account-create-actions">
        <button type="submit" className={reviewed ? 'button secondary' : 'button primary'} disabled={locked || !name.trim()}>Revisar cambio</button>
        {reviewed && <button type="button" className="button primary" disabled={locked} onClick={event => void commit(event.currentTarget)}>Confirmar cambio de nombre</button>}
      </div>}
    </form>}
    {complete && outcome.kind === 'receipt' && <p role="status" tabIndex={-1} ref={result}>Nombre actualizado: {outcome.details.name}</p>}
    {notice && <p role="status" ref={!complete && !error ? result : undefined} tabIndex={-1}>{notice}</p>}
    {error && <p role="alert" className="form-alert warning" tabIndex={-1} ref={result}>{error}</p>}
    <div className="button-row account-create-actions">
      {outcome && !complete && <button type="button" className="button secondary" disabled={locked} onClick={event => { focusRequest.current = { target: 'result', owner: event.currentTarget }; void during(() => refresh(outcome)); }}>Comprobar listado</button>}
      <button type="button" className="button secondary" disabled={locked} onClick={event => onClose(event.currentTarget)}>{outcome ? 'Cerrar cambio de nombre' : 'Cerrar formulario'}</button>
    </div>
  </section>;
}
