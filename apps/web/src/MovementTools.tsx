import { useManualBudget, useManualOperation, type ManualDraftMemory } from './manual-draft-memory.js';
import './movements-editorial.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { sameMovementBudgetSnapshot, type BeginMovementBudgetObservation, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { useMovementBudgetObservation } from './movement-budget-observation.js';
import { useMovementToolBudget } from './movement-tool-budget.js';
import { statementImportHeadingId } from './movement-category-link.js';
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
  manualDraft: ManualDraftMemory;
  movementBudget: MovementBudgetSnapshot | null;
  historyPending: boolean;
  searchRevision: number;
  quickRequest?: { readonly key: number; readonly kind: 'income' | 'expense' | 'transfer' } | null;
}

function MovementActionIcon({ kind }: { kind: 'add' | 'transfer' | 'import' }) {
  const shape = { add: 'M12 5v14M5 12h14', transfer: 'M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4', import: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4' };
  return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={shape[kind]} /></svg>;
}

interface ManualBudgetPanelProps {
  open: boolean;
  kind: ManualKind;
  openAccounts: readonly MovementAccount[];
  categories: readonly MovementCategory[];
  command: MovementCommand | null;
  onImported: MovementToolsProps['onImported'];
  manualDraft: ManualDraftMemory;
  movementBudget: MovementBudgetSnapshot | null;
  ownsRecoveryFocus: () => boolean;
  observedBudget: MovementBudgetSnapshot | null;
  beginObservation: BeginMovementBudgetObservation;
  requestReload: () => void;
  reloadBlocked: boolean;
  reloadChecking: boolean;
}

function ManualBudgetPanel({ open, kind, openAccounts, categories, command, onImported, manualDraft, movementBudget, ownsRecoveryFocus, observedBudget, beginObservation, requestReload, reloadBlocked, reloadChecking }: ManualBudgetPanelProps) {
  const reload = useRef<HTMLButtonElement>(null);
  const recovery = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const trackFocus = useCallback(() => { restoreFocus.current = ownsRecoveryFocus(); }, [ownsRecoveryFocus]);
  const budget = useManualBudget(open, manualDraft, movementBudget, trackFocus, beginObservation);
  const same = sameMovementBudgetSnapshot(movementBudget, observedBudget);
  const changed = budget.status === 'changed' || (observedBudget !== null && !same);
  const activeKey = (budget.status === 'ready' || changed) && observedBudget?.key === movementBudget?.key ? observedBudget?.key ?? null : null;
  const operation = useManualOperation(manualDraft, activeKey);
  const blocked = operation.phase === 'pending' || operation.phase === 'indeterminate';
  useLayoutEffect(() => {
    if (!changed || !restoreFocus.current) return;
    restoreFocus.current = false;
    if (reloadBlocked || reloadChecking) recovery.current?.focus();
    else reload.current?.focus();
  }, [changed, reloadBlocked, reloadChecking]);

  if (!open) return null;
  return <>
      <ManualBudgetFeedback budget={budget} changed={changed} same={same} reload={reload} recovery={recovery}
        requestReload={requestReload} reloadBlocked={reloadBlocked} reloadChecking={reloadChecking} />
      <ManualOperationStatus activeKey={activeKey} operation={operation} manualDraft={manualDraft} />
      {budget.status === 'ready' && !changed && same ? <ManualMovementForm key={budget.key + ':' + operation.revision} saving={blocked} open kind={kind} openAccounts={openAccounts}
        categories={categories} command={command} onImported={onImported} budgetKey={budget.key} movementContext={budget.movementContext} draftMemory={manualDraft} onBudgetChanged={budget.invalidate} /> : null}
  </>;
}

interface ManualBudgetFeedbackProps {
  budget: ReturnType<typeof useManualBudget>;
  changed: boolean;
  same: boolean;
  reload: RefObject<HTMLButtonElement | null>;
  recovery: RefObject<HTMLDivElement | null>;
  requestReload: () => void;
  reloadBlocked: boolean;
  reloadChecking: boolean;
}

function ManualBudgetFeedback({ budget, changed, same, reload, recovery, requestReload, reloadBlocked, reloadChecking }: ManualBudgetFeedbackProps) {
  if (changed) return <div ref={recovery} tabIndex={-1} role="alert" className="form-alert error">
    <p>{budget.notice || 'El presupuesto activo cambió. Revisa el presupuesto antes de volver a enviar.'}</p>
    <button type="button" className="button secondary" ref={reload} disabled={reloadBlocked || reloadChecking} onClick={requestReload}>Recargar aplicación</button>
  </div>;
  if (budget.status === 'unavailable') return <p role="alert">No se pudo comprobar el presupuesto. El borrador no se muestra ni se envía. Si alguna confirmación anterior quedó incierta, revisa su resultado antes de volver a enviar. <button type="button" className="button secondary" onClick={budget.retry}>Reintentar</button></p>;
  if (budget.status === 'checking' || (budget.status === 'ready' && !same)) return <p role="status">Comprobando el presupuesto local…</p>;
  return budget.notice ? <p role="status">{budget.notice}</p> : null;
}

function ManualOperationStatus({ activeKey, operation, manualDraft }: { activeKey: string | null; operation: ReturnType<typeof useManualOperation>; manualDraft: ManualDraftMemory }) {
  if (!activeKey) return null;
  if (operation.phase === 'pending') return <p role="status">Confirmando el movimiento. No hace falta volver a enviarlo.</p>;
  if (operation.phase === 'saved') return <p className="form-alert success movement-operation-notice" role="status">{operation.notice}</p>;
  if (operation.phase !== 'indeterminate') return null;
  return <div role="alert">
    <p>No se pudo confirmar si se guardó el movimiento. Revisa los movimientos registrados antes de volver a intentarlo.</p>
    <button type="button" className="button secondary" onClick={() => manualDraft.discardAfterChecking(activeKey)}>Descartar borrador tras revisar los movimientos</button>
  </div>;
}

function MovementToolFeedback({ budget, reloadNotice, reload, reloadBlocked, reloadChecking, requestReload, reloadWarning, historyPending }: {
  budget: ReturnType<typeof useMovementToolBudget>;
  reloadNotice: RefObject<HTMLDivElement | null>;
  reload: RefObject<HTMLButtonElement | null>;
  reloadBlocked: boolean;
  reloadChecking: boolean;
  requestReload: () => void;
  reloadWarning: string;
  historyPending: boolean;
}) {
  return <>
    {budget.notice ? <div role="alert" ref={reloadNotice} tabIndex={-1} className="form-alert error"><p>{budget.notice}</p>
      {budget.reloadRequired && reloadBlocked ? <p>Espera a que termine la confirmación pendiente o revisa su resultado antes de recargar.</p> : null}
      {budget.reloadRequired ? <button type="button" className="button secondary" ref={reload} disabled={reloadBlocked || reloadChecking} onClick={requestReload}>Recargar aplicación</button> : null}
    </div> : null}
    {reloadWarning ? <p role="status">{reloadWarning}</p> : null}
    {budget.checking && !historyPending ? <p role="status">Comprobando el presupuesto local…</p> : null}
  </>;
}

export function MovementTools({ accounts, categories, currency, onImported, quickRequest, manualDraft, movementBudget, historyPending, searchRevision }: MovementToolsProps) {
  const openAccounts = useMemo(() => accounts.filter((account) => !account.closed), [accounts]);
  const [manualOpen, setManualOpen] = useState(() => manualDraft.current !== null);
  const [manualKind, setManualKind] = useState<ManualKind>(() => manualDraft.current?.fields.kind ?? 'any');
  const [transferOpen, setTransferOpen] = useState(false);
  const [csvOpen, setCsvOpen] = useState(() => window.location.hash === '#' + statementImportHeadingId);
  const importLinkFocus = useRef(csvOpen);
  const [manualCommand, setManualCommand] = useState<MovementCommand | null>(null);
  const [transferCommand, setTransferCommand] = useState<MovementCommand | null>(null);
  const [importResetKey, setImportResetKey] = useState(0);
  const { observedBudget, beginObservation, requestReload, reloadBlocked, reloadChecking, reloadWarning } = useMovementBudgetObservation(movementBudget, manualDraft);
  const tools = useRef<HTMLElement>(null);
  const reload = useRef<HTMLButtonElement>(null);
  const reloadNotice = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const interactedInside = useRef(false);
  useEffect(() => {
    function track(event: Event) {
      if (event.type === 'focusin' && event.target === document.body) return;
      interactedInside.current = event.target instanceof Node && tools.current?.contains(event.target) === true;
    }
    document.addEventListener('focusin', track);
    document.addEventListener('pointerdown', track);
    return () => { document.removeEventListener('focusin', track); document.removeEventListener('pointerdown', track); };
  }, []);
  const ownsRecoveryFocus = useCallback(() => tools.current?.contains(document.activeElement) === true ||
    (document.activeElement === document.body && interactedInside.current), []);
  const trackRecoveryFocus = useCallback(() => { restoreFocus.current = ownsRecoveryFocus(); }, [ownsRecoveryFocus]);
  const budget = useMovementToolBudget(transferOpen, csvOpen, historyPending, searchRevision, movementBudget, observedBudget, trackRecoveryFocus, beginObservation);
  const movementContext = movementBudget?.movementContext ?? null;

  useLayoutEffect(() => {
    if (importLinkFocus.current && window.location.hash === '#' + statementImportHeadingId) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
  }, []);

  useEffect(() => {
    if (!importLinkFocus.current || !budget.ready || !csvOpen) return;
    importLinkFocus.current = false;
    const active = document.activeElement;
    if (active === document.body || active === document.querySelector('.page-header h1')) {
      document.getElementById(statementImportHeadingId)?.focus();
    }
  }, [budget.ready, csvOpen]);

  useLayoutEffect(() => {
    if (!budget.reloadRequired || !restoreFocus.current) return;
    restoreFocus.current = false;
    if (reloadBlocked) reloadNotice.current?.focus();
    else reload.current?.focus();
  }, [budget.reloadRequired, reloadBlocked]);

  useEffect(() => {
    if (!budget.rejected) return;
    setTransferOpen(false);
    setCsvOpen(false);
  }, [budget.rejected]);

  function issueManual(type: MovementCommand['type']): void {
    setManualCommand((previous) => ({ id: (previous?.id ?? 0) + 1, type }));
  }
  function issueTransfer(type: MovementCommand['type']): void {
    setTransferCommand((previous) => ({ id: (previous?.id ?? 0) + 1, type }));
  }

  useEffect(() => {
    if (!quickRequest) return;
    if (quickRequest.kind === 'transfer') {
      if (budget.reloadRequired) return;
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
    if (!manualOpen) setManualKind(manualDraft.current?.fields.kind ?? 'any');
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
    importLinkFocus.current = false;
    setCsvOpen(!csvOpen);
    setImportResetKey((key) => key + 1);
  }

  return (
    <section ref={tools} className="movement-tools" aria-label="Registro e importación de movimientos">
      <div className="movement-tools-header">
        <h3>Registro de movimientos</h3>
        <div className="tool-actions">
          <button className="button primary" type="button" aria-expanded={manualOpen} onClick={toggleManual}><MovementActionIcon kind="add" /><span>{manualOpen ? 'Cerrar formulario' : 'Añadir un movimiento'}</span></button>
          <button className="button secondary" type="button" disabled={openAccounts.length < 2 || budget.reloadRequired} aria-expanded={transferOpen} onClick={toggleTransfer}><MovementActionIcon kind="transfer" /><span>{transferOpen ? 'Cerrar traspaso' : 'Registrar un traspaso'}</span></button>
          <button className="button secondary" type="button" disabled={budget.reloadRequired} aria-expanded={csvOpen} onClick={toggleImport}><MovementActionIcon kind="import" /><span>{csvOpen ? 'Cerrar importación' : 'Importar un extracto'}</span></button>
        </div>
      </div>
      <ManualBudgetPanel open={manualOpen && !historyPending} kind={manualKind} openAccounts={openAccounts}
        categories={categories} command={manualCommand} onImported={onImported} manualDraft={manualDraft} movementBudget={movementBudget} ownsRecoveryFocus={ownsRecoveryFocus} observedBudget={observedBudget} beginObservation={beginObservation} requestReload={requestReload} reloadBlocked={reloadBlocked} reloadChecking={reloadChecking} />
      <MovementToolFeedback budget={budget} reloadNotice={reloadNotice} reload={reload} reloadBlocked={reloadBlocked}
        reloadChecking={reloadChecking} requestReload={requestReload} reloadWarning={reloadWarning} historyPending={historyPending} />
      <div className="movement-tool-drafts" hidden={!budget.ready || (!transferOpen && !csvOpen)} key={budget.generation}>
        <TransferForm open={transferOpen && budget.transfer} openAccounts={openAccounts} currency={currency} command={transferCommand} onImported={onImported} reviewRevision={searchRevision} movementContext={movementContext} onContextChanged={budget.invalidate} />
        <ImportPanel open={csvOpen && budget.csv} resetKey={importResetKey} openAccounts={openAccounts} categories={categories} onImported={onImported} reviewRevision={searchRevision} movementContext={movementContext} onContextChanged={budget.invalidate} />
      </div>
    </section>
  );
}
