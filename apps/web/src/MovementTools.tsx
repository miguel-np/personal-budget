import './movements-editorial.css';
import { useEffect, useMemo, useState } from 'react';
import { ImportPanel } from './ImportPanel.js';
import { ManualMovementForm, type ManualKind } from './ManualMovementForm.js';
import { TransferForm } from './TransferForm.js';
import type { MovementAccount, MovementCategory, MovementCommand } from './movement-types.js';

export type { MovementAccount, MovementCategory } from './movement-types.js';

interface MovementToolsProps {
  accounts: readonly MovementAccount[];
  categories: readonly MovementCategory[];
  currency: string;
  onImported: (notice?: string) => void;
  quickRequest?: { readonly key: number; readonly kind: 'income' | 'expense' | 'transfer' } | null;
}

function MovementActionIcon({ kind }: { kind: 'add' | 'transfer' | 'import' }) {
  const shape = { add: 'M12 5v14M5 12h14', transfer: 'M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4', import: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4' };
  return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={shape[kind]} /></svg>;
}

export function MovementTools({ accounts, categories, currency, onImported, quickRequest }: MovementToolsProps) {
  const openAccounts = useMemo(() => accounts.filter((account) => !account.closed), [accounts]);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualKind, setManualKind] = useState<ManualKind>('any');
  const [transferOpen, setTransferOpen] = useState(false);
  const [csvOpen, setCsvOpen] = useState(false);
  const [manualCommand, setManualCommand] = useState<MovementCommand | null>(null);
  const [transferCommand, setTransferCommand] = useState<MovementCommand | null>(null);
  const [importResetKey, setImportResetKey] = useState(0);

  function issueManual(type: MovementCommand['type']): void {
    setManualCommand((previous) => ({ id: (previous?.id ?? 0) + 1, type }));
  }
  function issueTransfer(type: MovementCommand['type']): void {
    setTransferCommand((previous) => ({ id: (previous?.id ?? 0) + 1, type }));
  }

  useEffect(() => {
    if (!quickRequest) return;
    if (quickRequest.kind === 'transfer') {
      setTransferOpen(true);
      setManualOpen(false);
      issueTransfer('open');
      return;
    }
    setTransferOpen(false);
    setManualOpen(true);
    setManualKind(quickRequest.kind);
    issueManual('quick');
  }, [quickRequest]);

  function toggleManual(): void {
    if (!manualOpen) setManualKind('any');
    setManualOpen(!manualOpen);
    setTransferOpen(false);
    issueManual('toggle');
  }
  function toggleTransfer(): void {
    if (transferOpen) {
      setTransferOpen(false);
      issueTransfer('close');
      return;
    }
    setTransferOpen(true);
    setManualOpen(false);
    issueTransfer('open');
  }
  function toggleImport(): void {
    setCsvOpen(!csvOpen);
    setImportResetKey((key) => key + 1);
  }

  return (
    <section className="movement-tools" aria-label="Registro e importación de movimientos">
      <div className="movement-tools-header">
        <h3>Registro de movimientos</h3>
        <div className="tool-actions">
          <button className="button primary" type="button" aria-expanded={manualOpen} onClick={toggleManual}><MovementActionIcon kind="add" /><span>{manualOpen ? 'Cerrar formulario' : 'Añadir un movimiento'}</span></button>
          <button className="button secondary" type="button" disabled={openAccounts.length < 2} aria-expanded={transferOpen} onClick={toggleTransfer}><MovementActionIcon kind="transfer" /><span>{transferOpen ? 'Cerrar traspaso' : 'Registrar un traspaso'}</span></button>
          <button className="button secondary" type="button" aria-expanded={csvOpen} onClick={toggleImport}><MovementActionIcon kind="import" /><span>{csvOpen ? 'Cerrar importación' : 'Importar un extracto'}</span></button>
        </div>
      </div>
      <ManualMovementForm open={manualOpen} kind={manualKind} openAccounts={openAccounts} categories={categories} command={manualCommand} onImported={onImported} />
      <TransferForm open={transferOpen} openAccounts={openAccounts} currency={currency} command={transferCommand} onImported={onImported} />
      <ImportPanel open={csvOpen} resetKey={importResetKey} openAccounts={openAccounts} categories={categories} onImported={onImported} />
    </section>
  );
}
