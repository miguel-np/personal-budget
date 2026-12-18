import { useRef } from 'react';
import { FeedbackMessage } from './AsyncStates.js';
import type { DebtCapitalizedFee } from './debt-planner-contract.js';
import { aprInput, money } from './debt-planner-format.js';

export interface DebtRecord {
  id: string;
  name: string;
  currency: string;
  balanceMinor: number;
  annualAprBps: number;
  rateChanges: { effectiveMonth: string; annualAprBps: number }[];
  minimumPaymentMinor: number;
  capitalizedFees: readonly DebtCapitalizedFee[];
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}
interface DebtRecordListProps {
  debts: readonly DebtRecord[];
  activeCount: number;
  loading: boolean;
  loadError: string;
  onRetry: () => void;
  busy: boolean;
  onEdit: (debt: DebtRecord) => void;
  onStatusChange: (debt: DebtRecord) => void;
}

export function DebtRecordList({ debts, activeCount, loading, loadError, busy, onRetry, onEdit, onStatusChange }: DebtRecordListProps) {
  const title = useRef<HTMLHeadingElement>(null);
  const ready = !loading && !loadError;

  return (
    <article className="panel debt-management-panel" aria-labelledby="debt-management-heading">
      <div className="panel-heading">
        <div><p className="eyebrow">OBLIGACIONES REGISTRADAS</p><h4 id="debt-management-heading" ref={title} tabIndex={-1}>Tus deudas</h4></div>
        {ready && <span className="date-badge">{activeCount} activas</span>}
      </div>
      {loading ? <p className="muted-copy" role="status">Cargando deudas locales…</p> : null}
      {loadError && <FeedbackMessage tone="error" title="No se pudo consultar la lista de deudas" action={
        <button className="button secondary" type="button" onClick={() => {
          title.current?.focus();
          onRetry();
        }}>Reintentar consulta de deudas</button>
      }>{loadError}</FeedbackMessage>}
      {ready && debts.length === 0 ? (
        <p className="muted-copy">Todavía no hay deudas registradas. Añade manualmente el saldo, el APR nominal y el pago mínimo indicados por tu entidad.</p>
      ) : null}
      <div className="debt-record-list">
        {ready && debts.map((debt) => (
          <article className={'debt-record' + (debt.status === 'archived' ? ' is-archived' : '')} key={debt.id}>
            <div className="debt-record-main">
              <strong>{debt.name}</strong>
              <span>{money(debt.balanceMinor, debt.currency)} · APR {aprInput(debt.annualAprBps)} % · Mínimo {money(debt.minimumPaymentMinor, debt.currency)}</span>
              {debt.rateChanges.length > 0 ? <span>{debt.rateChanges.length} cambios programados de APR</span> : null}
              {debt.status === 'archived' ? <span className="debt-archived-label">Archivada · excluida de las simulaciones</span> : null}
            </div>
            <div className="button-row debt-record-actions">
              <button className="button secondary small" type="button" disabled={busy} onClick={() => onEdit(debt)}>Editar</button>
              <button className="button small" type="button" disabled={busy} onClick={() => onStatusChange(debt)}>
                {debt.status === 'active' ? 'Archivar' : 'Reactivar'}
              </button>
            </div>
          </article>
        ))}
      </div>
    </article>
  );
}
