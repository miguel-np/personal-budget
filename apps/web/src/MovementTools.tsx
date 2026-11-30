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
        <div><p className="eyebrow">GESTIÓN DE MOVIMIENTOS</p><h3>Nuevo movimiento o importación</h3></div>
        <div className="tool-actions">
          <button className="button secondary" type="button" onClick={toggleManual}>{manualOpen ? 'Cerrar formulario' : 'Registrar movimiento'}</button>
          <button className="button secondary" type="button" disabled={openAccounts.length < 2} onClick={toggleTransfer}>{transferOpen ? 'Cerrar transferencia' : 'Registrar transferencia'}</button>
          <button className="button secondary" type="button" onClick={toggleImport}>{csvOpen ? 'Cerrar importación' : 'Importar CSV / OFX'}</button>
        </div>
      </div>
      <ManualMovementForm open={manualOpen} kind={manualKind} openAccounts={openAccounts} categories={categories} command={manualCommand} onImported={onImported} />
      <TransferForm open={transferOpen} openAccounts={openAccounts} currency={currency} command={transferCommand} onImported={onImported} />
      <ImportPanel open={csvOpen} resetKey={importResetKey} openAccounts={openAccounts} categories={categories} onImported={onImported} />
    </section>
  );
}
