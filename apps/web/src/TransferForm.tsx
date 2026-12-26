import { MoneyInput } from './MoneyInput.js';
import { DateField } from './DateField.js';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { isValidIsoDate } from './csv-import.js';
import { FormAlert } from './MovementFormAlert.js';
import { localToday, newIdentifier, parseMoney, sendTransfer, MovementContextChangedError, requireMovementContext } from './movement-api.js';
import type { MovementAccount, MovementCommand, TransferRequestPayload, TransferResult } from './movement-types.js';

interface TransferFormProps {
  open: boolean;
  openAccounts: readonly MovementAccount[];
  currency: string;
  command: MovementCommand | null;
  reviewRevision: number;
  movementContext: string | null;
  onContextChanged: () => void;
  onImported: (notice?: string) => void;
}

function destinationFor(openAccounts: readonly MovementAccount[], sourceId: string): string {
  const source = openAccounts.find((account) => account.id === sourceId);
  const sourceCurrency = source?.currencyCode ?? source?.nativeCurrencyCode;
  if (!source || !sourceCurrency) return '';
  return openAccounts.find((account) => {
    if (account.id === sourceId) return false;
    const destinationCurrency = account.currencyCode ?? account.nativeCurrencyCode;
    return destinationCurrency === sourceCurrency &&
      (source.offBudget === undefined || account.offBudget === undefined || source.offBudget === account.offBudget);
  })?.id ?? '';
}
function canConfirm(result: TransferResult | null): boolean {
  return Boolean(result?.dryRun && result.linkedTransfer && result.errors === 0 && result.added + result.updated > 0);
}
function previewClass(result: TransferResult | null): string {
  return canConfirm(result) ? 'button secondary' : 'button primary';
}
function resultText(result: TransferResult): string {
  const summary = result.dryRun
    ? 'Previsualización: ' + result.added + ' nueva(s), ' + result.updated + ' actualizable(s), ' + result.errors + ' error(es).'
    : 'Resultado confirmado: ' + result.added + ' añadida(s), ' + result.updated + ' actualizada(s).';
  return summary + ' ' + (result.linkedTransfer ? 'Vinculación de transferencia identificada.' : 'No se ha confirmado una pareja vinculada.');
}
function accountOptions(accounts: readonly MovementAccount[]) {
  return accounts.map((account) => <option value={account.id} key={account.id}>{account.name}</option>);
}

function positiveTransferAmount(value: string): number | null {
  const minor = parseMoney(value);
  return minor !== null && minor > 0 ? minor : null;
}

export function TransferForm({ open, openAccounts, currency, command, onImported, reviewRevision, movementContext, onContextChanged }: TransferFormProps) {
  const [sourceId, setSourceId] = useState(openAccounts[0]?.id ?? '');
  const [destinationId, setDestinationId] = useState(openAccounts.find((account) => account.id !== openAccounts[0]?.id)?.id ?? '');
  const [date, setDate] = useState(localToday);
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [importId, setImportId] = useState(newIdentifier);
  const [result, setResult] = useState<TransferResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const previewVersion = useRef(0);
  const source = openAccounts.find((account) => account.id === sourceId);
  const transferCurrency = source?.currencyCode ?? source?.nativeCurrencyCode ?? currency;
  const previewAmount = positiveTransferAmount(amount);

  useLayoutEffect(() => {
    if (!command) return;
    previewVersion.current += 1;
    if (command.type === 'close') {
      setResult(null);
      setMessage('');
      setError('');
      return;
    }
    const nextSource = openAccounts[0]?.id ?? '';
    setSourceId(nextSource);
    setDestinationId(destinationFor(openAccounts, nextSource));
    setDate(localToday());
    setAmount('');
    setNotes('');
    setImportId(newIdentifier());
    setResult(null);
    setMessage('');
    setError('');
  }, [command]);

  useLayoutEffect(() => { previewVersion.current += 1; setResult(null); setMessage(''); setError(''); }, [reviewRevision]);

  function clearFeedback(): void {
    previewVersion.current += 1;
    setResult(null);
    setMessage('');
    setError('');
  }
  function payload(amountMinor: number): TransferRequestPayload {
    return {
      expectedMovementContext: requireMovementContext(movementContext),
      sourceAccountId: sourceId,
      destinationAccountId: destinationId,
      date,
      amountMinor,
      importedId: importId,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
  }
  function previewError(): string | null {
    if (!sourceId || !openAccounts.some((account) => account.id === sourceId)) return 'Selecciona una cuenta de origen abierta dentro del ámbito global.';
    if (!destinationId || !openAccounts.some((account) => account.id === destinationId)) return 'Selecciona una cuenta de destino abierta dentro del ámbito global.';
    if (sourceId === destinationId) return 'El origen y el destino deben ser cuentas distintas.';
    return isValidIsoDate(date) ? null : 'Introduce una fecha válida.';
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setMessage('');
    setResult(null);
    const invalid = previewError();
    if (invalid) {
      setError(invalid);
      return;
    }
    const amountMinor = positiveTransferAmount(amount);
    if (amountMinor === null) {
      setError('Introduce un importe positivo distinto de cero con un máximo de dos decimales.');
      return;
    }
    setBusy(true);
    const version = ++previewVersion.current;
    try {
      const response = await sendTransfer('/api/v1/transfers/preview', payload(amountMinor));
      if (version !== previewVersion.current) return;
      setResult(response);
      setMessage(response.added === 0 && response.updated === 0
        ? 'La previsualización no encontró cambios para confirmar.'
        : 'Revisa las cuentas y el importe. La transferencia solo se guarda cuando confirmas.');
    } catch (caught) {
      if (caught instanceof MovementContextChangedError) { onContextChanged(); return; }
      if (version === previewVersion.current) setError(caught instanceof Error ? caught.message : 'No se ha podido previsualizar la transferencia.');
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    const previewed = result;
    if (!previewed || !previewed.dryRun || !previewed.linkedTransfer || previewed.errors !== 0 ||
        previewed.added + previewed.updated === 0 ||
        previewed.sourceAccountId !== sourceId || previewed.destinationAccountId !== destinationId) {
      setError('Vuelve a previsualizar la transferencia antes de confirmarla.');
      return;
    }
    const amountMinor = positiveTransferAmount(amount);
    if (amountMinor === null) {
      setError('El importe ha cambiado. Previsualiza de nuevo antes de confirmar.');
      setResult(null);
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await sendTransfer('/api/v1/transfers/commit', payload(amountMinor));
      setResult(response);
      setAmount('');
      setNotes('');
      setImportId(newIdentifier());
      onImported('Transferencia confirmada. La salida y la entrada quedan vinculadas.');
    } catch (caught) {
      if (caught instanceof MovementContextChangedError) { setResult(null); onContextChanged(); return; }
      setError(caught instanceof Error ? caught.message : 'No se ha podido confirmar la transferencia.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;
  const tooFew = openAccounts.length < 2;
  return (
    <form className="tool-panel" onSubmit={preview}>
      <div className="panel-heading"><h4>Traspaso entre cuentas</h4><span className="muted-label">Importe en moneda de las cuentas</span></div>
      {tooFew ? <FormAlert error>Necesitas al menos dos cuentas abiertas dentro del ámbito global para registrar una transferencia.</FormAlert> : null}
      <div className="manual-form-grid">
        <label className="field-label">Cuenta de origen<select value={sourceId} onChange={(event) => { const nextSource = event.currentTarget.value; setSourceId(nextSource); setDestinationId(destinationFor(openAccounts, nextSource)); clearFeedback(); }} required><option value="">Selecciona origen…</option>{accountOptions(openAccounts)}</select></label>
        <label className="field-label">Cuenta de destino<select value={destinationId} onChange={(event) => { setDestinationId(event.currentTarget.value); clearFeedback(); }} required><option value="">Selecciona destino…</option>{accountOptions(openAccounts.filter((account) => account.id !== sourceId))}</select></label>
        <label className="field-label">Fecha<DateField type="date" value={date} onValueChange={next => { setDate(next); clearFeedback(); }} required /></label>
        <label className="field-label">Importe positivo ({transferCurrency})<MoneyInput currency={transferCurrency} minor={previewAmount} type="text" autoComplete="off" placeholder="Por ejemplo, 125,00" value={amount} onChange={(event) => { setAmount(event.currentTarget.value); clearFeedback(); }} required /></label>
        <label className="field-label">Notas (opcional)<input type="text" maxLength={2000} value={notes} onChange={(event) => { setNotes(event.currentTarget.value); clearFeedback(); }} /></label>
      </div>
      <p className="tool-hint">La salida y la entrada solo se anotan en el presupuesto. Elige dos cuentas abiertas de la misma moneda, ambas en el presupuesto o ambas fuera. La transferencia se registra al confirmar.</p>
      <div className="tool-actions">
        <button className={previewClass(result)} type="submit" aria-busy={busy} disabled={busy || tooFew}>{busy ? 'Comprobando…' : 'Previsualizar transferencia'}</button>
        {canConfirm(result)
          ? <button className="button primary" type="button" aria-busy={busy} disabled={busy} onClick={() => void commit()}>{busy ? 'Guardando…' : 'Confirmar transferencia'}</button>
          : null}
        {result?.dryRun
          ? <button className="button secondary" type="button" disabled={busy} onClick={() => { setResult(null); setMessage('Previsualización cancelada. No se han guardado cambios.'); setError(''); }}>Cancelar previsualización</button>
          : null}
      </div>
      {result ? <FormAlert>{resultText(result)}</FormAlert> : null}
      {message ? <FormAlert>{message}</FormAlert> : null}
      {error ? <FormAlert error>{error}</FormAlert> : null}
    </form>
  );
}
