import { ChoiceSelect } from './ChoiceSelect.js';
import { MoneyInput } from './MoneyInput.js';
import { DateField } from './DateField.js';
import type { ManualDraftMemory } from './manual-draft-memory.js';
import { useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { isValidIsoDate } from './csv-import.js';
import { formatMoney } from './finance-format.js';
import { FormAlert } from './MovementFormAlert.js';
import { accountCurrency, localToday, newIdentifier, parseMoney, sendImport, ImportBudgetChangedError, ImportRequestError, MovementContextChangedError } from './movement-api.js';
import type { ImportRecord, ImportResult, MovementAccount, MovementCategory, MovementCommand } from './movement-types.js';

export type ManualKind = 'any' | 'income' | 'expense';

interface ManualMovementFormProps {
  open: boolean;
  kind: ManualKind;
  openAccounts: readonly MovementAccount[];
  categories: readonly MovementCategory[];
  command: MovementCommand | null;
  budgetKey: string;
  movementContext: string;
  saving: boolean;
  draftMemory: ManualDraftMemory;
  onBudgetChanged: () => void;
  onImported: (notice?: string) => void;
}

function headingFor(kind: ManualKind): string {
  if (kind === 'income') return 'Registrar ingreso';
  return kind === 'expense' ? 'Registrar gasto' : 'Registrar movimiento';
}
function placeholderFor(kind: ManualKind): string {
  if (kind === 'income') return 'Importe positivo, por ejemplo 1500';
  return kind === 'expense' ? 'Importe negativo, por ejemplo -25,99' : '-25,99 gasto · 1500 ingreso';
}
function hintSuffix(kind: ManualKind): string {
  if (kind === 'income') return '; este formulario valida que el importe sea positivo.';
  return kind === 'expense' ? '; este formulario valida que el importe sea negativo.' : '.';
}
interface Review {
  budgetKey: string;
  movementContext: string;
  accountId: string;
  accountName: string;
  currency: string;
  record: ImportRecord;
  result: ImportResult;
}

type ManualFeedback =
  | { kind: 'idle' | 'pending' | 'cancelled' }
  | { kind: 'review'; review: Review; error?: string }
  | { kind: 'error'; text: string; field?: 'amount' };

function reviewText(result: ImportResult): string {
  return `Previsualización: ${result.added} ${result.added === 1 ? 'nuevo' : 'nuevos'}, ${result.updated} ${result.updated === 1 ? 'actualizable' : 'actualizables'}, ${result.errors} ${result.errors === 1 ? 'error' : 'errores'}.`;
}

function ManualReviewDetails({ review, saving }: { review: Review | null; saving: boolean }) {
  if (!review || saving) return null;
  return <div>
    <FormAlert>Previsualización calculada. Los cambios se guardarán cuando confirmes.</FormAlert>
    <p>{reviewText(review.result)}</p>
    <ul style={{ overflowWrap: 'anywhere' }}>
      <li><strong>Cuenta destino:</strong> {review.accountName}</li>
      <li><strong>Importe:</strong> {formatMoney(review.record.amount, review.currency)}</li>
      <li><strong>Divisa:</strong> {review.currency || 'Desconocida'}</li>
      <li><strong>Concepto:</strong> {review.record.payee_name}</li>
    </ul>
  </div>;
}

function ManualFeedbackMessage({ feedback, errorId }: { feedback: ManualFeedback; errorId: string }) {
  if (feedback.kind === 'cancelled') return <FormAlert>Previsualización cancelada. No se ha modificado el presupuesto.</FormAlert>;
  if (feedback.kind === 'review' && feedback.error) return <FormAlert error>{feedback.error}</FormAlert>;
  if (feedback.kind === 'error') {
    return <div id={feedback.field === 'amount' ? errorId : undefined}><FormAlert error>{feedback.text}</FormAlert></div>;
  }
  return null;
}

function amountError(kind: ManualKind, amountMinor: number | null): string | null {
  if (amountMinor === null) return 'El importe debe ser distinto de cero y tener como máximo dos decimales.';
  if (kind === 'income' && amountMinor < 0) return 'Para registrar un ingreso, introduce un importe positivo.';
  if (kind === 'expense' && amountMinor > 0) return 'Para registrar un gasto, introduce un importe negativo.';
  return null;
}

export function ManualMovementForm({ open, kind, openAccounts, categories, command, onImported, budgetKey, movementContext, saving, draftMemory, onBudgetChanged }: ManualMovementFormProps) {
  const restored = draftMemory.current?.key === budgetKey ? draftMemory.current.fields : null;
  const dirty = useRef(false);
  const [accountId, setAccountId] = useState(() => restored ? (openAccounts.some((item) => item.id === restored.accountId) ? restored.accountId : '') : openAccounts[0]?.id ?? '');
  const [date, setDate] = useState(() => restored?.date ?? localToday());
  const [amount, setAmount] = useState(() => restored?.amount ?? '');
  const [payee, setPayee] = useState(() => restored?.payee ?? '');
  const [categoryId, setCategoryId] = useState(() => restored?.categoryId ?? '');
  const [notes, setNotes] = useState(() => restored?.notes ?? '');
  const [feedback, setFeedback] = useState<ManualFeedback>({ kind: 'idle' });
  const mounted = useRef(false);
  const initialRestore = useRef(Boolean(restored));
  const version = useRef(0);
  const formId = useId();
  const amountHintId = formId + '-amount-hint';
  const amountErrorId = formId + '-amount-error';
  const previewButton = useRef<HTMLButtonElement>(null);
  const account = openAccounts.find((item) => item.id === accountId);
  const currency = accountCurrency(account);
  const accountName = account?.name;
  const currencyLabel = currency || 'divisa de la cuenta';

  const invalidate = useCallback(() => {
    version.current += 1;
    setFeedback({ kind: 'idle' });
  }, []);

  useLayoutEffect(() => {
    invalidate();
  }, [open, command, kind, accountId, accountName, currency, movementContext, invalidate]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; version.current += 1; };
  }, []);

  useLayoutEffect(() => {
    if (command?.type === 'quick' && !initialRestore.current) setAmount('');
    initialRestore.current = false;
  }, [command]);

  useLayoutEffect(() => {
    if (feedback.kind === 'cancelled') previewButton.current?.focus();
  }, [feedback]);

  useLayoutEffect(() => {
    if (open && dirty.current) draftMemory.current = { key: budgetKey, fields: { kind, accountId, date, amount, payee, categoryId, notes } };
  }, [open, draftMemory, budgetKey, kind, accountId, date, amount, payee, categoryId, notes]);

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const phase = draftMemory.operation(budgetKey).phase;
    if (feedback.kind === 'pending' || saving || phase === 'pending' || phase === 'indeterminate') return;
    invalidate();
    if (!account) {
      setFeedback({ kind: 'error', text: 'Selecciona una cuenta abierta del presupuesto.' });
      return;
    }
    if (!isValidIsoDate(date)) {
      setFeedback({ kind: 'error', text: 'Introduce una fecha válida.' });
      return;
    }
    const amountMinor = parseMoney(amount);
    const invalidAmount = amountError(kind, amountMinor);
    if (invalidAmount || amountMinor === null) {
      setFeedback({ kind: 'error', text: invalidAmount ?? '', field: 'amount' });
      return;
    }
    if (!payee.trim()) {
      setFeedback({ kind: 'error', text: 'El concepto es obligatorio.' });
      return;
    }
    const startVersion = version.current;
    const record: ImportRecord = {
      date,
      amount: amountMinor,
      payee_name: payee.trim(),
      imported_payee: payee.trim(),
      imported_id: newIdentifier(),
      ...(categoryId ? { category: categoryId } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
    setFeedback({ kind: 'pending' });
    try {
      const result = await sendImport('/api/v1/import/preview', account.id, [record], { expectedBudgetKey: budgetKey, expectedMovementContext: movementContext });
      if (startVersion !== version.current) return;
      setFeedback({ kind: 'review', review: { budgetKey, movementContext, accountId: account.id, accountName: account.name, currency, record, result } });
    } catch (caught) {
      if (!mounted.current || startVersion !== version.current) return;
      if (caught instanceof ImportBudgetChangedError || caught instanceof MovementContextChangedError) { onBudgetChanged(); return; }
      setFeedback({ kind: 'error', text: caught instanceof Error ? caught.message : 'No se ha podido previsualizar el movimiento.' });
    }
  }

  async function commit() {
    if (saving || feedback.kind !== 'review') return;
    const { review } = feedback;
    if (!account || review.accountId !== account.id || review.currency !== currency || review.budgetKey !== budgetKey || review.movementContext !== movementContext) {
      setFeedback({ kind: 'error', text: 'La cuenta destino ha cambiado desde la previsualización. Previsualiza de nuevo antes de confirmar.' });
      return;
    }
    const submittedDraft = draftMemory.current;
    const startVersion = version.current;
    if (!draftMemory.begin(budgetKey)) return;
    setFeedback({ kind: 'review', review });
    try {
      const response = await sendImport('/api/v1/import/commit', review.accountId, [review.record], { expectedBudgetKey: review.budgetKey, expectedMovementContext: review.movementContext });
      draftMemory.complete(budgetKey, submittedDraft, 'Movimiento confirmado: ' + response.added + ' añadido(s), ' +
        response.updated + ' actualizado(s) y ' + response.errors + ' error(es).');
      if (mounted.current) onImported();
    } catch (caught) {
      if (caught instanceof ImportBudgetChangedError || caught instanceof MovementContextChangedError) {
        draftMemory.settle(budgetKey, 'idle', submittedDraft, true);
        if (mounted.current) onBudgetChanged();
      } else {
        const rejected = caught instanceof ImportRequestError && caught.outcome === 'rejected';
        draftMemory.settle(budgetKey, rejected ? 'idle' : 'indeterminate', submittedDraft);
        if (!mounted.current || startVersion !== version.current) return;
        setFeedback(rejected ? { kind: 'review', review, error: caught.message } : { kind: 'idle' });
      }
    }
  }

  function cancelPreview(): void {
    invalidate();
    setFeedback({ kind: 'cancelled' });
  }

  if (!open) return null;
  const review = feedback.kind === 'review' ? feedback.review : null;
  const pending = feedback.kind === 'pending';
  const previewAmount = parseMoney(amount);
  const invalidAmount = feedback.kind === 'error' && feedback.field === 'amount';
  return (
    <form onChangeCapture={event => { if (!(event.target as Element).closest('dialog')) dirty.current = true; }} className="tool-panel" onSubmit={preview}>
      <div className="panel-heading"><div><p className="eyebrow">REGISTRO MANUAL</p><h4>{headingFor(kind)}</h4></div><span className="muted-label">Importe en {currencyLabel}</span></div>
      <div className="manual-form-grid">
        <label className="field-label">Cuenta destino<select value={accountId} disabled={saving} onChange={(event) => { setAccountId(event.currentTarget.value); invalidate(); }} required><option value="" disabled>Elige una cuenta</option>{openAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label className="field-label">Fecha<DateField type="date" value={date} disabled={saving} onValueChange={next => { dirty.current ||= next !== date; setDate(next); invalidate(); }} required /></label>
        <label className="field-label">Importe ({currencyLabel})<MoneyInput currency={currency} minor={amountError(kind, previewAmount) ? null : previewAmount} type="text" autoComplete="off" placeholder={placeholderFor(kind)} value={amount} disabled={saving} aria-invalid={invalidAmount || undefined}
          aria-describedby={invalidAmount ? amountHintId + ' ' + amountErrorId : amountHintId} onChange={(event) => { setAmount(event.currentTarget.value); invalidate(); }} required /></label>
        <label className="field-label">Concepto<input type="text" maxLength={200} value={payee} disabled={saving} onChange={(event) => { setPayee(event.currentTarget.value); invalidate(); }} placeholder="Supermercado, nómina…" required /></label>
        <ChoiceSelect label="Categoría" icon="/budgets" value={categoryId} disabled={saving}
          options={[{ id: '', name: 'Sin categoría' }, ...categories]} onChange={value => { dirty.current ||= value !== categoryId; setCategoryId(value); invalidate(); }} />
        <label className="field-label">Notas (opcional)<input type="text" maxLength={2000} value={notes} disabled={saving} onChange={(event) => { setNotes(event.currentTarget.value); invalidate(); }} /></label>
      </div>
      <p id={amountHintId} className="tool-hint">Los gastos usan importes negativos y los ingresos positivos{hintSuffix(kind)} Antes de guardar, podrás revisar cómo se registrará el movimiento.</p>
      <ManualReviewDetails review={review} saving={saving} />
      <div className="tool-actions">
        <button ref={previewButton} className={review ? 'button secondary' : 'button primary'} type="submit"
          aria-busy={pending} disabled={pending || saving || openAccounts.length === 0}>{pending ? 'Comprobando…' : 'Previsualizar'}</button>
        {review ? <button className="button primary" type="button" aria-busy={saving} disabled={saving} onClick={() => void commit()}>{saving ? 'Guardando…' : 'Confirmar y registrar'}</button> : null}
        {review || pending ? <button className="button secondary" type="button" disabled={saving} onClick={cancelPreview}>Cancelar</button> : null}
      </div>
      <ManualFeedbackMessage feedback={feedback} errorId={amountErrorId} />
    </form>
  );
}
