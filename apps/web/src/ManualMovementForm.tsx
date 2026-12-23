import { useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { isValidIsoDate } from './csv-import.js';
import { formatMoney } from './finance-format.js';
import { FormAlert } from './MovementFormAlert.js';
import { accountCurrency, ImportRequestError, localToday, newIdentifier, parseMoney, sendImport } from './movement-api.js';
import type { ImportRecord, ImportResult, MovementAccount, MovementCategory, MovementCommand } from './movement-types.js';

export type ManualKind = 'any' | 'income' | 'expense';

interface ManualMovementFormProps {
  open: boolean;
  kind: ManualKind;
  openAccounts: readonly MovementAccount[];
  categories: readonly MovementCategory[];
  command: MovementCommand | null;
  onImported: (notice?: string) => void;
}

function headingFor(kind: ManualKind): string {
  if (kind === 'income') return 'Registrar ingreso';
  return kind === 'expense' ? 'Registrar gasto' : 'Añadir a Actual Budget';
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
    <FormAlert>Previsualización calculada. Actual no se ha modificado.</FormAlert>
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

export function ManualMovementForm({ open, kind, openAccounts, categories, command, onImported }: ManualMovementFormProps) {
  const [accountId, setAccountId] = useState(openAccounts[0]?.id ?? '');
  const [date, setDate] = useState(localToday);
  const [amount, setAmount] = useState('');
  const [payee, setPayee] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [notes, setNotes] = useState('');
  const [feedback, setFeedback] = useState<ManualFeedback>({ kind: 'idle' });
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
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
  }, [open, command, kind, accountId, accountName, currency, invalidate]);

  useLayoutEffect(() => {
    if (command?.type === 'quick') setAmount('');
  }, [command]);

  useLayoutEffect(() => {
    if (feedback.kind === 'cancelled') previewButton.current?.focus();
  }, [feedback]);

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (feedback.kind === 'pending' || savingRef.current) return;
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
      const result = await sendImport('/api/v1/import/preview', account.id, [record]);
      if (startVersion !== version.current) return;
      setFeedback({ kind: 'review', review: { accountId: account.id, accountName: account.name, currency, record, result } });
    } catch (caught) {
      if (startVersion !== version.current) return;
      setFeedback({ kind: 'error', text: caught instanceof Error ? caught.message : 'No se ha podido previsualizar el movimiento.' });
    }
  }

  async function commit() {
    if (savingRef.current || feedback.kind !== 'review') return;
    const { review } = feedback;
    if (!account || review.accountId !== account.id || review.currency !== currency) {
      setFeedback({ kind: 'error', text: 'La cuenta destino ha cambiado desde la previsualización. Previsualiza de nuevo antes de confirmar.' });
      return;
    }
    const startVersion = version.current;
    savingRef.current = true;
    setSaving(true);
    setFeedback({ kind: 'review', review });
    try {
      const response = await sendImport('/api/v1/import/commit', review.accountId, [review.record]);
      invalidate();
      setAmount('');
      setPayee('');
      setNotes('');
      onImported('Movimiento confirmado por Actual: ' + response.added + ' añadido(s), ' + response.updated + ' actualizado(s) y ' + response.errors + ' error(es).');
    } catch (caught) {
      if (startVersion !== version.current) return;
      const message = caught instanceof Error ? caught.message : 'No se ha podido registrar el movimiento.';
      setFeedback(caught instanceof ImportRequestError && caught.outcome === 'rejected'
        ? { kind: 'review', review, error: message }
        : { kind: 'error', text: message });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function cancelPreview(): void {
    invalidate();
    setFeedback({ kind: 'cancelled' });
  }

  if (!open) return null;
  const review = feedback.kind === 'review' ? feedback.review : null;
  const pending = feedback.kind === 'pending';
  const invalidAmount = feedback.kind === 'error' && feedback.field === 'amount';
  return (
    <form className="tool-panel" onSubmit={preview}>
      <div className="panel-heading"><div><p className="eyebrow">REGISTRO MANUAL</p><h4>{headingFor(kind)}</h4></div><span className="muted-label">Importe en {currencyLabel}</span></div>
      <div className="manual-form-grid">
        <label className="field-label">Cuenta destino<select value={accountId} disabled={saving} onChange={(event) => { setAccountId(event.currentTarget.value); invalidate(); }} required>{openAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label className="field-label">Fecha<input type="date" value={date} disabled={saving} onChange={(event) => { setDate(event.currentTarget.value); invalidate(); }} required /></label>
        <label className="field-label">Importe ({currencyLabel})<input type="text" inputMode="decimal" autoComplete="off" placeholder={placeholderFor(kind)} value={amount} disabled={saving} aria-invalid={invalidAmount || undefined}
          aria-describedby={invalidAmount ? amountHintId + ' ' + amountErrorId : amountHintId} onChange={(event) => { setAmount(event.currentTarget.value); invalidate(); }} required /></label>
        <label className="field-label">Concepto<input type="text" maxLength={200} value={payee} disabled={saving} onChange={(event) => { setPayee(event.currentTarget.value); invalidate(); }} placeholder="Supermercado, nómina…" required /></label>
        <label className="field-label">Categoría<select value={categoryId} disabled={saving} onChange={(event) => { setCategoryId(event.currentTarget.value); invalidate(); }}><option value="">Sin categoría</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
        <label className="field-label">Notas (opcional)<input type="text" maxLength={2000} value={notes} disabled={saving} onChange={(event) => { setNotes(event.currentTarget.value); invalidate(); }} /></label>
      </div>
      <p id={amountHintId} className="tool-hint">Los gastos usan importes negativos y los ingresos positivos{hintSuffix(kind)} Antes de escribir, se muestra una previsualización de conciliación de Actual Budget.</p>
      <ManualReviewDetails review={review} saving={saving} />
      <div className="tool-actions">
        <button ref={previewButton} className="button primary" type="submit"
          disabled={pending || saving || openAccounts.length === 0}>{pending ? 'Comprobando…' : 'Previsualizar'}</button>
        {review ? <button className="button primary" type="button" disabled={saving} onClick={() => void commit()}>{saving ? 'Guardando…' : 'Confirmar y registrar'}</button> : null}
        {review || pending ? <button className="button secondary" type="button" disabled={saving} onClick={cancelPreview}>Cancelar</button> : null}
      </div>
      <ManualFeedbackMessage feedback={feedback} errorId={amountErrorId} />
    </form>
  );
}
