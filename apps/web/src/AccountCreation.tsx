import { useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import type { Account } from './AccountLedgerRow.js';
import { DateField } from './DateField.js';
import { currentDate } from './app-period.js';
import { formatCivilDate, formatMoney } from './finance-format.js';
import { statementImportHref } from './movement-category-link.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import {
  assertCurrentBudget, confirmCreatedAccount, creationInput, openingBalance, parseReceipt, parseReview, readBudgetCurrency, refreshCreatedAccounts, sendAccountCreation,
  type AccountsRefresh, type CreationDraft, type CreationReadback, type CreationReceipt, type CreationReview,
} from './account-creation.js';

interface Props {
  empty: boolean; budget: MovementBudgetSnapshot | null; accounts: readonly Account[]; activeAccountIds: readonly string[]; unverifiedAccounts: ReadonlySet<string>; disabled: boolean; onBusy: (busy: boolean) => void; onRefresh: (value: AccountsRefresh) => void;
  onOpenImport: (event: MouseEvent<HTMLAnchorElement>) => void;
}
const emptyDraft: CreationDraft = { name: '', offBudget: false, balance: '', date: '' };
type Outcome = { kind: 'created' | 'partial'; receipt: CreationReceipt } | { kind: 'uncertain' };

function currentCreationName(outcome: Outcome | null, accounts: readonly Account[], unverifiedAccounts: ReadonlySet<string>): string | null {
  return outcome && outcome.kind !== 'uncertain' && !unverifiedAccounts.has(outcome.receipt.id)
    ? accounts.find(account => account.id === outcome.receipt.id)?.name ?? null : null;
}

function currentCreationImportReady(outcome: Outcome | null, accounts: readonly Account[], activeAccountIds: readonly string[], unverifiedAccounts: ReadonlySet<string>): boolean {
  if (!outcome || outcome.kind !== 'created' || unverifiedAccounts.has(outcome.receipt.id)) return false;
  const receipt = outcome.receipt;
  const matches = accounts.filter(account => account.id === receipt.id);
  const current = matches[0];
  return matches.length === 1 && current?.closed === false && current.name === receipt.name && current.offBudget === receipt.offBudget && current.currencyCode === receipt.currency && activeAccountIds.includes(receipt.id);
}
function currentCreationIncluded(outcome: Outcome | null, activeAccountIds: readonly string[]): boolean {
  return Boolean(outcome && outcome.kind !== 'uncertain' && activeAccountIds.includes(outcome.receipt.id));
}
function ReviewDetails({ review }: { review: CreationReview }) {
  return <dl className="account-create-review">
    <div><dt>Nombre</dt><dd>{review.name}</dd></div>
    <div><dt>Tipo</dt><dd>{review.offBudget ? 'Fuera del presupuesto' : 'Dentro del presupuesto'}</dd></div>
    <div><dt>Saldo inicial</dt><dd>{formatMoney(review.openingBalanceMinor, review.currency)}</dd></div>
    <div><dt>Fecha</dt><dd>{formatCivilDate(review.openingDate)}</dd></div>
  </dl>;
}

function AccountCreationOutcome({ outcome, readback, currentName, currentIncluded, importReady, busy, onRefresh, onAnother, onOpenImport }: {
  outcome: Outcome; readback: CreationReadback; currentName: string | null; currentIncluded: boolean; importReady: boolean; busy: boolean; onRefresh: () => void; onAnother: () => void;
  onOpenImport: Props['onOpenImport'];
}) {
  return <div className="account-create-outcome">
      {outcome.kind === 'uncertain' ? <p className="form-alert warning" role="alert">No se pudo verificar si se creó la cuenta. Comprueba el listado antes de volver a intentarlo. No se volverá a enviar esta creación automáticamente.</p> : <>
        <p role="status">Cuenta creada: {outcome.receipt.name}</p>
        {outcome.kind === 'partial' && <p role="alert">La cuenta está creada, pero queda pendiente comprobar su divisa. Revisa <a href="/settings#settings-currency">la configuración de divisas</a> antes de importar.</p>}
        {readback === 'excluded' && !currentIncluded && <p>La cuenta está fuera de las cuentas del análisis. <a href="#account-scope-heading">Inclúyela primero en el análisis</a> si deseas importar en ella. No se ha cambiado tu selección.</p>}
        {currentName && currentName !== outcome.receipt.name && <p>La cuenta figura ahora como {currentName}. Consulta el listado actualizado antes de importar.</p>}
        {readback === 'ready' && !importReady && (currentName === outcome.receipt.name || !currentName) && <p>Comprueba el listado actualizado antes de importar.</p>}
        {readback === 'ready' && importReady && <>
          <p>Elige {outcome.receipt.name} como cuenta destino en el formulario de importación.</p>
          <a className="button primary" href={statementImportHref} onClick={onOpenImport}>Importar un extracto</a>
        </>}
        {readback !== 'unverified' && <button type="button" className="button secondary" disabled={busy} onClick={onAnother}>Crear otra cuenta</button>}
      </>}
      <button className="button secondary" type="button" disabled={busy} onClick={onRefresh}>Comprobar listado de cuentas</button>
    </div>;
}

export function AccountCreation({ empty, budget, accounts, activeAccountIds, unverifiedAccounts, disabled, onBusy, onRefresh, onOpenImport }: Props) {
  const [open, setOpen] = useState(false);
  const [currency, setCurrency] = useState<string>();
  const [draft, setDraft] = useState(emptyDraft);
  const [review, setReview] = useState<CreationReview | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [readback, setReadback] = useState<CreationReadback>('unverified');
  const amountInvalid = draft.balance.length > 0 && openingBalance(draft.balance) === null;
  const nameInput = useRef<HTMLInputElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const focusRequest = useRef<{ target: 'name' | 'review'; owner: Element | null } | null>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (busy || !focusRequest.current) return;
    const request = focusRequest.current;
    focusRequest.current = null;
    if (document.activeElement !== request.owner && document.activeElement !== document.body) return;
    (request.target === 'name' ? nameInput.current : reviewHeading.current)?.focus();
  }, [busy, currency, review]);

  function edit<K extends keyof CreationDraft>(key: K, value: CreationDraft[K]) {
    setDraft(previous => ({ ...previous, [key]: value })); setReview(null); setError('');
  }
  async function during(action: () => Promise<void>) {
    if (lock.current || disabled) return;
    lock.current = true; setBusy(true); onBusy(true);
    try { await action(); } finally { lock.current = false; setBusy(false); onBusy(false); }
  }
  async function start() {
    if (disabled || lock.current) return;
    setOpen(true); setCurrency(undefined); setError('');
    await during(async () => {
      try {
        const owner = toggle.current ?? document.body;
        const verified = await readBudgetCurrency(budget);
        focusRequest.current = { target: 'name', owner };
        setCurrency(verified);
      } catch (cause) {
        setError(cause instanceof Error && cause.message.startsWith('El presupuesto activo') ? cause.message : 'No se pudo comprobar el presupuesto y su divisa. Recarga la aplicación.');
      }
    });
  }
  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const owner = document.activeElement;
    if (!currency || outcome) return;
    setReview(null); setError('');
    await during(async () => {
      try {
        const current = await assertCurrentBudget(budget);
        const input = creationInput(draft, current);
        if (!input) { setError('Revisa el nombre, el saldo inicial y la fecha. Escribe 0 si no hay saldo inicial; la fecha no puede ser futura.'); return; }
        const result = await sendAccountCreation('/api/v1/accounts/preview', input);
        const checked = result.ok ? parseReview(result.data, input, currency) : null;
        if (!checked) { setError(result.code === 'ACCOUNT_NAME_EXISTS' ? 'Ya hay una cuenta con ese nombre. Comprueba el listado.' : 'No se pudo verificar la revisión. Comprueba los datos y vuelve a revisar.'); return; }
        focusRequest.current = { target: 'review', owner };
        setReview(checked);
      } catch (cause) {
        setError(cause instanceof Error && cause.message.startsWith('El presupuesto activo') ? cause.message : 'No se pudo comprobar el presupuesto y su divisa. Recarga la aplicación.');
      }
    });
  }
  async function refresh(receipt?: CreationReceipt) {
    setReadback('unverified'); setNotice('');
    try {
      const refreshed = await refreshCreatedAccounts(budget);
      onRefresh(refreshed);
      if (!receipt) { setNotice('Listado comprobado. Busca el nombre de la cuenta antes de tomar otra decisión. No se repitió la creación.'); return; }
      const checked = confirmCreatedAccount(refreshed, receipt);
      setReadback(checked);
      if (checked !== 'ready' && checked !== 'excluded') {
        setNotice('No se puede confirmar la cuenta para importar: revisa sus datos, su divisa y las cuentas del análisis. Vuelve a comprobar el listado sin repetir la creación.');
      }
    } catch { setNotice('No se puede confirmar la cuenta para importar: no se pudo actualizar el listado. Comprueba la conexión o recarga la aplicación; no repitas la creación.'); }
  }
  async function commit() {
    if (!currency || !review || outcome) return;
    await during(async () => {
      setError(''); setNotice('');
      let input;
      try {
        const current = await assertCurrentBudget(budget);
        input = creationInput(draft, current);
        if (!input || !parseReview(review, input, currency)) throw new Error();
      } catch { setReview(null); setError('El presupuesto o la revisión ya no se pueden comprobar. No se ha enviado la creación. Recarga y revisa de nuevo.'); return; }
      setReview(null);
      try {
        const result = await sendAccountCreation('/api/v1/accounts', { ...input, reviewToken: review.reviewToken, confirmed: true });
        const receipt = parseReceipt(result.data, input, currency);
        if (receipt && (result.status === 201 || (result.status === 409 && result.code === 'ACCOUNT_CREATED_NEEDS_CURRENCY'))) {
          setOutcome({ kind: result.status === 201 ? 'created' : 'partial', receipt });
          await refresh(receipt); return;
        }
        if (['ACCOUNT_NAME_EXISTS', 'ACCOUNT_REVIEW_REQUIRED', 'ACCOUNT_CURRENCY_CHANGED'].includes(result.code ?? '')) {
          setError(result.code === 'ACCOUNT_NAME_EXISTS' ? 'Ya hay una cuenta con ese nombre. Comprueba el listado.' : 'La revisión ya no es válida. Comprueba el presupuesto y su divisa antes de volver a revisar.'); return;
        }
      } catch { /* The request might already have created a ledger account. */ }
      setOutcome({ kind: 'uncertain' });
    });
  }

  const locked = [busy, disabled].some(Boolean);
  const currentName = currentCreationName(outcome, accounts, unverifiedAccounts);
  return <section className="panel account-create-panel" aria-labelledby={id + '-heading'}>
    <div className="panel-heading account-create-heading"><h3 id={id + '-heading'}>Nueva cuenta</h3>
      {!open && <button ref={toggle} type="button" className={empty ? 'button primary' : 'button secondary'} disabled={locked} onClick={() => void start()}>Crear cuenta</button>}
    </div>
    {!open ? <p>Crea una cuenta en tu presupuesto local para registrar o importar sus movimientos.</p> : null}
    {open && !outcome && <form onSubmit={event => void prepare(event)} className="account-create-form">
      {currency ? <fieldset disabled={locked}>
        <legend>Datos de la cuenta · {currency}</legend>
        <label className="field-label">Nombre de la cuenta<input ref={nameInput} value={draft.name} onChange={event => edit('name', event.target.value)} required maxLength={120} /></label>
        <label className="field-label">Tipo de cuenta<select value={draft.offBudget ? 'outside' : 'inside'} onChange={event => edit('offBudget', event.target.value === 'outside')}>
          <option value="inside">Dentro del presupuesto</option><option value="outside">Fuera del presupuesto</option>
        </select></label>
        <p>Dentro: dinero para gestionar en el presupuesto. Fuera: seguimiento de saldos separado.</p>
        <label className="field-label">Saldo inicial ({currency})<input type="text" inputMode="decimal" value={draft.balance} onChange={event => edit('balance', event.target.value)} required aria-invalid={amountInvalid || undefined} aria-describedby={id + '-balance'} /></label>
        <p id={id + '-balance'}>Escribe el saldo inmediatamente anterior al primer movimiento que vayas a importar, no el saldo de hoy. Usa 0 si no hay saldo inicial; con 0 no se registra movimiento de apertura.{amountInvalid ? ' Escribe un importe válido con un máximo de dos decimales y sin separadores de miles.' : ''}</p>
        <label className="field-label">Fecha del saldo inicial<DateField type="date" value={draft.date} max={currentDate()} onValueChange={value => edit('date', value)} required /></label>
      </fieldset> : <p>{busy ? 'Comprobando el presupuesto y su divisa…' : 'La divisa del presupuesto no está verificada.'}</p>}
      {review && <section className="account-create-confirmation" aria-labelledby={id + '-review'}>
        <h4 id={id + '-review'} tabIndex={-1} ref={reviewHeading}>Revisar la cuenta nueva</h4>
        <ReviewDetails review={review} />
        <p>Al confirmar se creará la cuenta y, si el saldo inicial no es cero, su movimiento de apertura.</p>
      </section>}
      <div className="button-row account-create-actions">
        <button type="submit" className={review ? 'button secondary' : 'button primary'} disabled={locked || !currency || openingBalance(draft.balance) === null}>Revisar nueva cuenta</button>
        {review && <button type="button" className="button primary" disabled={locked} onClick={() => void commit()}>Confirmar y crear cuenta</button>}
        <button type="button" className="button secondary" disabled={locked} onClick={event => { const owner = event.currentTarget; setOpen(false); setReview(null); setError(''); requestAnimationFrame(() => { if (document.activeElement === owner || document.activeElement === document.body) toggle.current?.focus(); }); }}>Cerrar formulario</button>
      </div>
    </form>}
    {outcome && <AccountCreationOutcome outcome={outcome} readback={readback} currentName={currentName} currentIncluded={currentCreationIncluded(outcome, activeAccountIds)} importReady={currentCreationImportReady(outcome, accounts, activeAccountIds, unverifiedAccounts)} busy={locked} onOpenImport={onOpenImport}
      onRefresh={() => void during(() => refresh(outcome.kind === 'uncertain' ? undefined : outcome.receipt))}
      onAnother={() => { if (locked) return; setOutcome(null); setDraft(emptyDraft); setReadback('unverified'); setNotice(''); void start(); }} />}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="form-alert error" role="alert">{error}</p>}
  </section>;
}
