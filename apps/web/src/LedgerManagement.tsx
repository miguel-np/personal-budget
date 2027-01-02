import { useState, type FormEvent } from 'react';
import { readCatalog, type CatalogSnapshot } from './category-catalog.js';
import { formatMoney } from './finance-format.js';
import { parseLedgerAmount } from './ledger-amount.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { transactionDescription, type MovementTransaction } from './movement-data.js';
import { ruleSuggestions } from './rule-suggestions.js';
import './ledger-management.css';

type Item = { id: string; name: string };
type Directory = { rules: Item[]; schedules: Item[]; payees: Item[]; accountGroups: Item[] };
type Props = {
  budget: MovementBudgetSnapshot | null;
  accounts?: readonly (Item & { closed: boolean })[];
  transactions?: readonly MovementTransaction[];
  categories?: readonly (Item & { isIncome: boolean })[];
  month?: string;
  disabled?: boolean;
  onSaved?: () => void | Promise<void>;
};
const accountActions = {
  'bank-sync': 'Sincronizar cuenta bancaria vinculada', balance: 'Comparar saldo con un extracto', 'close-account': 'Cerrar cuenta', 'remove-empty-account': 'Eliminar cuenta vacía',
  'delete-account-group': 'Eliminar grupo de cuentas vacío',
  'create-account-group': 'Crear grupo de cuentas', 'rename-account-group': 'Renombrar grupo de cuentas', 'assign-account-group': 'Asignar cuenta a un grupo',
};
const entryActions = {
  'undo-split': 'Deshacer desglose', 'reverse-transfer': 'Invertir traspaso', 'redirect-transfer': 'Cambiar la otra cuenta de un traspaso',
  'split-entry': 'Dividir movimiento', 'move-entry': 'Cambiar de cuenta', 'merge-entries': 'Fusionar duplicados', 'delete-entry': 'Eliminar movimiento',
  'create-rule': 'Crear regla de categorización', 'delete-rule': 'Eliminar regla de categorización',
  'create-schedule': 'Programar movimiento mensual', 'delete-schedule': 'Eliminar programación mensual',
  'delete-payee': 'Eliminar beneficiario sin uso',
  'create-payee': 'Crear beneficiario', 'rename-payee': 'Renombrar beneficiario', 'merge-payees': 'Fusionar beneficiarios',
};
const categoryActions = {
  reserve: 'Reservar fondos para el mes siguiente', template: 'Aplicar plantilla existente',
  'delete-category': 'Eliminar categoría de gasto sin uso', 'delete-group': 'Eliminar grupo de gastos vacío',
  'hide-category': 'Ocultar categoría', 'show-category': 'Recuperar categoría', 'move-category': 'Mover categoría',
  'hide-group': 'Ocultar grupo', 'show-group': 'Recuperar grupo', carryover: 'Configurar arrastre mensual',
};
function amount(text: string) {
  const value = parseLedgerAmount(text.trim().replace(/^[+-]/, ''));
  if (value === null) throw new Error('Introduce un importe con un máximo de dos decimales.');
  return text.trim().startsWith('-') ? -value : value;
}
function options(items: readonly Item[]) {
  return items.map(item => <option key={item.id} value={item.id}>{item.name}</option>);
}
type Review = { input: object; summary: string; reviewToken: string };

type Account = NonNullable<Props['accounts']>[number];
type Category = NonNullable<Props['categories']>[number];

function transactionChoices(transactions: Props['transactions'], action: string) {
  const simple = transactions?.filter(item => !item.is_parent && !item.is_child && !item.parent_id && !item.transfer_id && !item.is_split_child && !item.subtransactions?.length) ?? [];
  const transfer = action.endsWith('-transfer');
  const choices = transfer ? (transactions ?? []).filter(row => row.transfer_id && !row.is_split_child) :
    action === 'undo-split' ? (transactions ?? []).filter(row => row.is_split_child && row.parent_transaction_id) : simple;
  return { simple, transfer, choices };
}
function ledgerFlags(action: string, transfer: boolean) {
  return {
    isEntry: transfer || action === 'undo-split' || action.endsWith('entry') || action === 'merge-entries',
    isPayee: action.includes('payee'),
    isGroup: ['delete-group','show-group','hide-group'].includes(action),
    needsName: action.startsWith('create-') || action.startsWith('rename-'),
  };
}
function ledgerTargets(action: string, month: string | undefined, directory: Directory, catalog: CatalogSnapshot, open: readonly Account[], flags: ReturnType<typeof ledgerFlags>) {
  if (action === 'delete-rule') return directory.rules;
  if (action === 'delete-schedule') return directory.schedules;
  if (flags.isPayee) return directory.payees;
  if (['rename-account-group','delete-account-group'].includes(action)) return directory.accountGroups;
  if (flags.isGroup) return catalog.groups.filter(item => item.hidden === (action === 'show-group') && (action !== 'delete-group' || !item.isIncome));
  if (month) return catalog.categories.filter(item => !item.groupHidden && item.hidden === (action === 'show-category') && (!['carryover','template','delete-category'].includes(action) || !item.isIncome));
  return open;
}
function ledgerView({ accounts, transactions, categories, month, action, id, directory, catalog, suggestion }: {
  accounts: readonly Account[]; transactions: Props['transactions']; categories: readonly Category[]; month?: string | undefined;
  action: string; id: string; directory: Directory; catalog: CatalogSnapshot; suggestion: string;
}) {
  const actions = month ? categoryActions : transactions ? entryActions : accountActions;
  const title = month ? 'Organizar categorías y arrastres' : transactions ? 'Corregir movimientos y gestionar beneficiarios, reglas y programaciones' : 'Comparar saldos y gestionar cuentas';
  const open = accounts.filter(item => !item.closed);
  const { simple, transfer, choices } = transactionChoices(transactions, action);
  const selected = choices.find(item => item.id === id);
  const suggestions = action === 'create-rule' ? ruleSuggestions(transactions ?? [], categories) : [];
  const proposed = suggestions.find(item => item.name === suggestion);
  const category = catalog.categories.find(item => item.id === id);
  const flags = ledgerFlags(action, transfer);
  const targets = ledgerTargets(action, month, directory, catalog, open, flags);
  return { actions, title, open, simple, transfer, choices, selected, suggestions, proposed, category, targets, ...flags };
}
type LedgerView = ReturnType<typeof ledgerView>;

function operationParameters(action: string, month: string | undefined, count: number, selected: MovementTransaction | undefined, field: (name: string) => string) {
  switch (action) {
    case 'undo-split': return { parent: selected?.parent_transaction_id };
    case 'create-rule': return { exact: field('match') === 'exact' };
    case 'reserve': return { month, amount: amount(field('amount')) };
    case 'template': return { month };
    case 'create-schedule': return { date: field('date'), amount: amount(field('amount')), automatic: field('automatic') === 'on' };
    case 'carryover': return { month, enabled: field('enabled') === 'yes' };
    case 'split-entry': return selected ? { parts: Array.from({ length: count }, (_, index) => ({
      category: field('category' + index), amount: Math.sign(selected.amount) * Math.abs(amount(field('amount' + index))),
    })) } : {};
    default: return {};
  }
}
function buildLedgerInput(action: string, id: string, month: string | undefined, count: number, view: LedgerView, field: (name: string) => string) {
  const { selected, isEntry, needsName } = view;
  return {
    action, ...(id ? { id } : {}), ...(needsName ? { name: field('name') } : {}),
    ...(field('destination') ? { destination: field('destination') } : {}),
    ...(selected && isEntry ? { account: selected.account, date: selected.date, amount: selected.amount } : {}),
    ...operationParameters(action, month, count, selected, field),
  };
}
function entryOptions(items: MovementTransaction[], open: readonly Account[]) {
  return items.map((item, index) => <option key={item.id} value={item.id}>
    {index + 1} · {item.date} · {transactionDescription(item)} · {open.find(account => account.id === item.account)?.name} · {formatMoney(item.amount, item.currencyCode ?? item.currency_code ?? '')}
  </option>);
}
type LedgerFieldProps = {
  view: LedgerView; categories: readonly Category[]; directory: Directory; catalog: CatalogSnapshot;
  action: string; id: string; count: number; suggestion: string; month?: string | undefined;
  setId: (value: string) => void; setCount: (value: number) => void; setSuggestion: (value: string) => void;
};

function LedgerOperationInstructions({ view, action, month, directory }: LedgerFieldProps) {
  const { transfer, isEntry } = view;
  return <>
    {transfer && <p>Selecciona el apunte de la cuenta que deseas conservar. Las dos partes deben tener la misma fecha y divisa.</p>}
    {action === 'undo-split' && <p>Elige una parte para revisar el movimiento completo, incluidas las partes que no aparecen en esta página.</p>}
    {isEntry && !transfer && action !== 'undo-split' && <p>Selecciona un movimiento simple de esta página. Las transferencias, los saldos de apertura y los desgloses están protegidos.</p>}
    {action === 'reserve' && <label className="field-label">Importe adicional en {month} (0 libera toda la reserva)<input name="amount" inputMode="decimal" required /></label>}
    {action === 'create-schedule' && <>
      <label className="field-label">Beneficiario<select name="destination" required><option value="">Elige un beneficiario</option>{options(directory.payees)}</select></label>
      <label className="field-label">Primera fecha futura<input name="date" type="date" required /></label>
      <label className="field-label">Importe mensual (negativo para gastos)<input name="amount" inputMode="decimal" required /></label>
      <label className="check-field"><input type="checkbox" name="automatic" /> Registrar automáticamente los apuntes en el presupuesto</label>
    </>}
  </>;
}

function LedgerRuleFields({ view, action, suggestion, categories, setSuggestion }: LedgerFieldProps) {
  const { suggestions, proposed } = view;
  return <>
    {action === 'create-rule' && <>
      {suggestions.length > 0 && <label className="field-label">Sugerencias según los movimientos de esta página
        <select value={suggestion} onChange={event => setSuggestion(event.target.value)}>
          <option value="">Escribir mi propia regla</option>
          {suggestions.map(item => <option key={item.name} value={item.name}>{item.name} → {item.category.name} ({item.count} movimientos)</option>)}
        </select>
      </label>}
      <div className="ledger-fields" key={suggestion}>
        <label className="field-label">El concepto importado
          <select name="match" defaultValue={proposed ? 'exact' : 'contains'}>
            <option value="exact">Es exactamente</option><option value="contains">Contiene</option>
          </select>
        </label>
        <label className="field-label">Texto del concepto<input name="name" required maxLength={100} defaultValue={proposed?.name ?? ''} /></label>
        <label className="field-label">Asignar categoría<select name="destination" required defaultValue={proposed?.category.id ?? ''}>
          <option value="">Elige una categoría</option>{options(categories)}
        </select></label>
      </div>
      <p>La regla se aplicará a futuras importaciones que ejecuten reglas en todo el presupuesto. Los movimientos anteriores se conservarán.</p>
    </>}
  </>;
}

function LedgerTargetFields({ view, action, id, month, setId }: LedgerFieldProps) {
  const { isEntry, isPayee, isGroup, needsName, choices, targets, open } = view;
  return <>
    {(action === 'create-schedule' || (!action.startsWith('create-') && action !== 'reserve')) && <label className="field-label">{action === 'delete-rule' ? 'Regla de concepto' : action === 'delete-schedule' ? 'Programación mensual' : isEntry ? 'Movimiento' : isPayee ? 'Beneficiario' : isGroup || ['rename-account-group','delete-account-group'].includes(action) ? 'Grupo' : month ? 'Categoría' : 'Cuenta'}
      <select required value={id} onChange={event => setId(event.target.value)}><option value="">Selecciona un elemento</option>
        {isEntry ? entryOptions(choices, open) : options(targets)}</select></label>}
    {needsName && action !== 'create-rule' && <label className="field-label">Nombre<input name="name" required maxLength={100} /></label>}
    {action === 'balance' && <>
      <label className="field-label">Fecha de corte<input name="date" type="date" required /></label>
      <label className="field-label">Saldo final del extracto en la divisa de la cuenta<input name="amount" inputMode="decimal" required /></label>
      <p>Se incluyen todos los apuntes hasta esa fecha. La comparación no cambia su estado.</p></>}
  </>;
}

function LedgerEntryFields({ view, action, id, count, categories, setCount }: LedgerFieldProps) {
  const { transfer, open, selected, simple } = view;
  return <>
    {(action === 'close-account' || action === 'move-entry' || action === 'redirect-transfer') && <label className="field-label">{transfer ? 'Nueva cuenta vinculada' : 'Cuenta de destino'}
      <select key={id} name="destination" required={action !== 'close-account'}><option value="">{action === 'close-account' ? 'Sin traspaso (saldo cero)' : 'Elige una cuenta'}</option>
        {options(open.filter(item => item.id !== (selected?.account ?? id)))}</select></label>}
    {action === 'merge-entries' && selected && <label className="field-label">Duplicado de la misma fecha, cuenta e importe
      <select name="destination" required key={id}><option value="">Elige el duplicado</option>{entryOptions(simple.filter(item => item.id !== id && item.account === selected.account && item.date === selected.date && item.amount === selected.amount), open)}</select></label>}
    {action === 'split-entry' && selected && <div key={id} className="ledger-parts">
      <p>Escribe los importes sin signo. La suma debe coincidir con el original.</p>
      {Array.from({ length: count }, (_, i) => <div key={i}>
        <label className="field-label">Parte {i + 1}<input required name={'amount' + i} inputMode="decimal" /></label>
        <label className="field-label">Categoría {i + 1}<select required name={'category' + i}><option value="">Elige una categoría</option>{options(categories.filter(item => item.isIncome === (selected.amount > 0)))}</select></label>
      </div>)}
      <button type="button" className="button secondary" disabled={count >= 20} onClick={() => setCount(count + 1)}>Añadir parte</button>
      <button type="button" className="button secondary" disabled={count <= 2} onClick={() => setCount(count - 1)}>Quitar última parte</button></div>}
  </>;
}

function LedgerCategoryFields({ view, action, id, month, directory, catalog }: LedgerFieldProps) {
  const { isPayee, category } = view;
  return <>
    {['move-category','assign-account-group','merge-payees'].includes(action) && <label className="field-label">{isPayee ? 'Beneficiario que se conserva' : 'Grupo de destino'}
      <select name="destination" required key={id}><option value="">Elige un destino</option>
        {options(isPayee ? directory.payees.filter(item => item.id !== id) : month ? catalog.groups.filter(item => !item.hidden && item.isIncome === category?.isIncome && item.id !== category?.groupId) : directory.accountGroups)}</select></label>}
    {action === 'carryover' && <label className="field-label">Arrastre de saldo negativo desde {month}<select name="enabled"><option value="yes">Activar</option><option value="no">Desactivar</option></select></label>}
  </>;
}


function LedgerOperationFields(props: LedgerFieldProps) {
  return <div className="ledger-fields">
    <LedgerOperationInstructions {...props} />
    <LedgerRuleFields {...props} />
    <LedgerTargetFields {...props} />
    <LedgerEntryFields {...props} />
    <LedgerCategoryFields {...props} />
  </div>;
}

export function LedgerManagement({ budget, accounts = [], transactions, categories = [], month, disabled, onSaved }: Props) {
  const [suggestion, setSuggestion] = useState('');
  const [action, setAction] = useState('');
  const [id, setId] = useState('');
  const [directory, setDirectory] = useState<Directory>({ payees: [], accountGroups: [], rules: [], schedules: [] });
  const [catalog, setCatalog] = useState<CatalogSnapshot>({ groups: [], categories: [] });
  const [count, setCount] = useState(2);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(false);
  if (!budget) return null;
  const expectedMovementContext = budget.movementContext;
  const view = ledgerView({ accounts, transactions, categories, month, action, id, directory, catalog, suggestion });
  const { actions, title } = view;

  async function post(path: string, data: object) {
    const response = await fetch('/api/v1/management/' + path, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedMovementContext, ...data }) });
    const body = await response.json();
    if (!response.ok || !body?.data) throw new Error(response.status < 500 && body?.error?.message || 'No se pudo verificar la operación. Comprueba el servicio local.');
    return body.data;
  }
  function reset() { setReview(null); setNotice(''); setError(''); }
  async function choose(value: string) {
    reset(); setSuggestion(''); setId(''); setAction(value); setCount(2);
    if (!value) return;
    setBusy(true);
    try {
      if (month) setCatalog(await readCatalog(budget));
      if (value.includes('payee') || value.includes('account-group') || value.includes('schedule') || value === 'delete-rule') {
        const data = await post('directory', {});
        if (!Array.isArray(data.payees) || !Array.isArray(data.accountGroups) || !Array.isArray(data.schedules) || !Array.isArray(data.rules)) throw new Error('No se pudo verificar el listado.');
        setDirectory(data);
      }
    } catch { setAction(''); setError('No se pudo consultar la lista. Vuelve a elegir la operación.'); }
    finally { setBusy(false); }
  }
  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || review || !action || reload) return;
    reset();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? '').trim();
    setBusy(true);
    try {
      if (action === 'balance') {
        const expected = amount(field('amount'));
        const result = await post('balance', { account: id, date: field('date') });
        const difference = expected - result.amount;
        if (!Number.isSafeInteger(result.amount) || !Number.isSafeInteger(difference) || !/^[A-Z]{3}$/.test(result.currency)) throw new Error('No se pudo verificar el saldo.');
        setNotice('Saldo registrado ' + formatMoney(result.amount, result.currency) + '. ' + (difference === 0 ? 'Coincide con el extracto.' :
          'Diferencia del extracto menos el registro ' + formatMoney(difference, result.currency) + '. Revisa los movimientos pendientes, omitidos o duplicados.'));
        return;
      }
      const input = buildLedgerInput(action, id, month, count, view, field);
      const result = await post('preview', { input });
      if (typeof result.summary !== 'string' || !result.summary.trim() || typeof result.reviewToken !== 'string' || !result.reviewToken) throw new Error('No se pudo verificar la revisión.');
      setReview({ ...result, input });
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Revisa los datos.'); }
    finally { setBusy(false); }
  }
  async function commit() {
    if (!review || busy || reload) return;
    setBusy(true); setReview(null);
    try {
      const result = await post('commit', { input: review.input, reviewToken: review.reviewToken, confirmed: true });
      if (result.verified !== true) throw new Error();
      setAction(''); setId(''); setNotice('Cambio guardado y comprobado.');
      if (onSaved) {
        try { await onSaved(); }
        catch { setNotice('Cambio guardado. No se pudo actualizar la lista. Guarda tus borradores y recarga para comprobar los datos.'); setReload(true); }
      } else setReload(true);
    } catch {
      setError('No se pudo confirmar el resultado. Actualiza los datos y comprueba el historial antes de repetir la operación.');
      setReload(true);
    } finally { setBusy(false); }
  }
  return <details className="panel ledger-management">
    <summary>{title}</summary>
    <form onSubmit={preview} onChange={reset}>
      <fieldset disabled={disabled || busy || reload || Boolean(review)}>
        <label className="field-label">Operación<select value={action} onChange={event => void choose(event.target.value)} required>
          <option value="">Elige una operación</option>{Object.entries(actions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        {action && <LedgerOperationFields key={action} view={view} categories={categories} directory={directory} catalog={catalog}
          action={action} id={id} count={count} suggestion={suggestion} month={month} setId={setId} setCount={setCount} setSuggestion={setSuggestion} />}
        {action && !review && <button className="button secondary" type="submit">{action === 'balance' ? 'Comparar saldo' : 'Revisar operación'}</button>}
      </fieldset>
      {review && <section className="confirmation-panel"><p role="status">{review.summary}</p>
        <button className="button primary" type="button" disabled={busy || disabled} onClick={() => void commit()}>Confirmar cambio</button>
        <button className="button secondary" type="button" onClick={reset}>Cancelar</button></section>}
    </form>
    {busy && <p role="status">Comprobando datos…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {reload && <button className="button secondary" type="button" onClick={() => window.location.reload()}>Actualizar datos</button>}
  </details>;
}
