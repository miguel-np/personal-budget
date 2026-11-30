import { useEffect, useRef, useState, type FormEvent } from 'react';
import { isValidIsoDate } from './csv-import.js';
import { FormAlert } from './MovementFormAlert.js';
import { accountCurrency, localToday, newIdentifier, parseMoney, sendImport } from './movement-api.js';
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
function resultText(result: ImportResult): string {
  return result.dryRun
    ? 'Previsualización: ' + result.added + ' nuevos, ' + result.updated + ' actualizables, ' + result.errors + ' errores.'
    : 'Resultado: ' + result.added + ' añadidos, ' + result.updated + ' actualizados.';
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
  const [records, setRecords] = useState<ImportRecord[] | null>(null);
  const [previewAccountId, setPreviewAccountId] = useState('');
  const version = useRef(0);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const currencyLabel = accountCurrency(openAccounts.find((account) => account.id === accountId)) || 'divisa de la cuenta';

  useEffect(() => {
    if (!command) return;
    setError('');
    setRecords(null);
    if (command.type !== 'quick') return;
    setAmount('');
    setResult(null);
    setMessage('');
  }, [command]);

  // Any edit while a preview is in flight makes its response stale.
  useEffect(() => {
    version.current += 1;
    setRecords(null);
  }, [accountId, date, amount, payee, categoryId, notes]);

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setMessage('');
    const amountMinor = parseMoney(amount);
    const invalid = !accountId || !openAccounts.some((account) => account.id === accountId)
      ? 'Selecciona una cuenta abierta del presupuesto.'
      : !isValidIsoDate(date) ? 'Introduce una fecha válida.' : amountError(kind, amountMinor);
    if (invalid || amountMinor === null) {
      setError(invalid ?? '');
      return;
    }
    if (!payee.trim()) {
      setError('El concepto es obligatorio.');
      return;
    }
    setBusy(true);
    const previewAccount = accountId;
    const startVersion = version.current;
    try {
      const record: ImportRecord = {
        date,
        amount: amountMinor,
        payee_name: payee.trim(),
        imported_payee: payee.trim(),
        imported_id: newIdentifier(),
        ...(categoryId ? { category: categoryId } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      };
      const response = await sendImport('/api/v1/import/preview', previewAccount, [record]);
      if (startVersion !== version.current) return;
      setRecords([record]);
      setPreviewAccountId(previewAccount);
      setResult(response);
      setMessage('Previsualización calculada. Actual no se ha modificado.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se ha podido previsualizar el movimiento.');
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    if (!records) return;
    if (previewAccountId !== accountId) {
      setRecords(null);
      setResult(null);
      setError('La cuenta destino ha cambiado desde la previsualización. Previsualiza de nuevo antes de confirmar.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await sendImport('/api/v1/import/commit', previewAccountId, records);
      setResult(response);
      setRecords(null);
      setAmount('');
      setPayee('');
      setNotes('');
      onImported('Movimiento confirmado por Actual: ' + response.added + ' añadido(s), ' + response.updated + ' actualizado(s) y ' + response.errors + ' error(es).');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se ha podido registrar el movimiento.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;
  return (
    <form className="tool-panel" onSubmit={preview}>
      <div className="panel-heading"><div><p className="eyebrow">REGISTRO MANUAL</p><h4>{headingFor(kind)}</h4></div><span className="muted-label">Importe en {currencyLabel}</span></div>
      <div className="manual-form-grid">
        <label className="field-label">Cuenta destino<select value={accountId} onChange={(event) => { setAccountId(event.currentTarget.value); setRecords(null); }} required>{openAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label className="field-label">Fecha<input type="date" value={date} onChange={(event) => { setDate(event.currentTarget.value); setRecords(null); }} required /></label>
        <label className="field-label">Importe ({currencyLabel})<input type="text" inputMode="decimal" autoComplete="off" placeholder={placeholderFor(kind)} value={amount} onChange={(event) => { setAmount(event.currentTarget.value); setRecords(null); }} required /></label>
        <label className="field-label">Concepto<input type="text" maxLength={200} value={payee} onChange={(event) => { setPayee(event.currentTarget.value); setRecords(null); }} placeholder="Supermercado, nómina…" required /></label>
        <label className="field-label">Categoría<select value={categoryId} onChange={(event) => { setCategoryId(event.currentTarget.value); setRecords(null); }}><option value="">Sin categoría</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
        <label className="field-label">Notas (opcional)<input type="text" maxLength={2000} value={notes} onChange={(event) => { setNotes(event.currentTarget.value); setRecords(null); }} /></label>
      </div>
      <p className="tool-hint">Los gastos usan importes negativos y los ingresos positivos{hintSuffix(kind)} Antes de escribir, se muestra una previsualización de conciliación de Actual Budget.</p>
      <div className="tool-actions">
        <button className="button primary" type="submit" disabled={busy || openAccounts.length === 0}>{busy ? 'Comprobando…' : 'Previsualizar'}</button>
        {records && previewAccountId === accountId ? <button className="button primary" type="button" disabled={busy} onClick={() => void commit()}>{busy ? 'Guardando…' : 'Confirmar y registrar'}</button> : null}
        {records ? <button className="button secondary" type="button" disabled={busy} onClick={() => { setRecords(null); setMessage('Previsualización cancelada. No se ha modificado el presupuesto.'); }}>{'Cancelar'}</button> : null}
      </div>
      {result ? <FormAlert>{resultText(result)}</FormAlert> : null}
      {message ? <FormAlert>{message}</FormAlert> : null}
      {error ? <FormAlert error>{error}</FormAlert> : null}
    </form>
  );
}
