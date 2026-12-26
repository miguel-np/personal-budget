import './import-recovery.css';
import { useLayoutEffect, useRef, useState } from 'react';
import { formatCivilDate, getFinanceLocale } from './finance-format.js';
import { transactionDescription } from './movement-data.js';
import { nativeLedgerAmount } from './movement-ledger-amount.js';
import { parseRecoveryPage, RECOVERY_PAGE_SIZE, recoveryPeriodSupported, type RecoveryReviewScope } from './import-recovery-review.js';

export function ImportRecoveryMovements({ scope, onContextChanged }: {
  scope: RecoveryReviewScope;
  onContextChanged: () => void;
}) {
  const [page, setPage] = useState<ReturnType<typeof parseRecoveryPage>>(null);
  const [queried, setQueried] = useState(false);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);
  const supported = recoveryPeriodSupported(scope);

  async function consult(nextOffset: number) {
    if (pending.current || !supported) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setQueried(true);
    setFailed(false);
    setPage(null);
    const params = new URLSearchParams({
      accountId: scope.accountId, startDate: scope.startDate, endDate: scope.endDate,
      expectedMovementContext: scope.expectedMovementContext,
      limit: String(RECOVERY_PAGE_SIZE), offset: String(nextOffset), sortBy: 'date', order: 'desc',
    });
    try {
      const response = await fetch('/api/v1/transactions?' + params, { cache: 'no-store', signal: controller.signal });
      const value: unknown = await response.json();
      if (pending.current !== controller || controller.signal.aborted) return;
      if (response.status === 409 && (value as { error?: { code?: string } } | null)?.error?.code === 'MOVEMENT_CONTEXT_CHANGED') {
        onContextChanged();
        return;
      }
      const result = response.ok ? parseRecoveryPage(value, scope, nextOffset) : null;
      if (!result) { setFailed(true); return; }
      setOffset(nextOffset);
      setPage(result);
    } catch {
      if (pending.current === controller && !controller.signal.aborted) setFailed(true);
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false); }
    }
  }

  return <section className="import-recovery-history" aria-label="Revisar movimientos de la cuenta">
    <h3>Revisar movimientos de la cuenta</h3>
    <p><strong>{scope.accountName}</strong> · {formatCivilDate(scope.startDate)} – {formatCivilDate(scope.endDate)}</p>
    <p className="tool-hint">Consulta de solo lectura. Puede incluir otros movimientos y desgloses. No determina qué filas se guardaron ni permite asegurar que una operación no exista fuera del intervalo o página.</p>
    {!supported ? <p className="tool-hint">El intervalo del envío supera cinco años. Consulta el historial de Movimientos por intervalos más cortos antes de volver a previsualizar.</p> : <>
      <button className="button secondary" type="button" aria-disabled={busy} onClick={() => void consult(0)}>
        {page ? 'Actualizar consulta' : 'Consultar movimientos'}
      </button>
      {busy && <p role="status">Consultando movimientos…</p>}
      {failed && <p role="alert">No se pudo consultar la cuenta. El resultado de la importación sigue sin confirmar.</p>}
      {page && <>
        <p role="status">{page.total === 0
          ? 'No se encontraron filas en esta consulta; no demuestra que la importación no se haya guardado.'
          : 'Filas ' + (offset + 1) + '–' + (offset + page.rows.length) + ' de ' + page.total + ' en esta consulta'}</p>
        <ul className="import-recovery-rows">
          {page.rows.map(row => <li key={row.id}><strong>{transactionDescription(row)}</strong>
            <span>{formatCivilDate(row.date)} · {nativeLedgerAmount(row.amount, row, getFinanceLocale())}{row.is_split_child ? ' · Desglose' : row.transfer_id ? ' · Traspaso' : ''}</span></li>)}
        </ul>
      </>}
      {queried && <div className="import-recovery-pages">
        <button type="button" className="button secondary" aria-disabled={busy || !page || offset === 0} onClick={() => { if (!busy && page && offset > 0) void consult(offset - RECOVERY_PAGE_SIZE); }}>Anterior</button>
        <button type="button" className="button secondary" aria-disabled={busy || !page || offset + RECOVERY_PAGE_SIZE >= (page?.total ?? 0)} onClick={() => { if (!busy && page && offset + RECOVERY_PAGE_SIZE < page.total) void consult(offset + RECOVERY_PAGE_SIZE); }}>Siguiente</button>
      </div>}
    </>}
  </section>;
}
