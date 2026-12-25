import { useCallback, useEffect, useRef, useState } from 'react';
import { useManualOperation, type ManualDraftMemory } from './manual-draft-memory.js';
import { readMovementBudgetSnapshot, type BeginMovementBudgetObservation, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

export function useMovementBudgetObservation(movementBudget: MovementBudgetSnapshot | null, manualDraft: ManualDraftMemory) {
  const [observedBudget, setObservedBudget] = useState(movementBudget);
  const observationVersion = useRef(0);
  const [reloadChecking, setReloadChecking] = useState(false);
  const reloadCheck = useRef<AbortController | null>(null);
  const [reloadWarning, setReloadWarning] = useState('');
  const beginObservation = useCallback<BeginMovementBudgetObservation>(() => {
    const version = ++observationVersion.current;
    setObservedBudget(null);
    return snapshot => {
      if (version !== observationVersion.current) return false;
      setObservedBudget(snapshot);
      return true;
    };
  }, []);
  const operation = useManualOperation(manualDraft, movementBudget?.key ?? null);
  const unresolved = operation.phase === 'pending' || operation.phase === 'indeterminate';
  const reloadBlocked = unresolved && observedBudget?.key === movementBudget?.key;

  useEffect(() => () => { reloadCheck.current?.abort(); reloadCheck.current = null; }, []);

  async function requestReload() {
    if (reloadCheck.current || reloadBlocked) return;
    if (!unresolved) { window.location.reload(); return; }
    const controller = new AbortController();
    reloadCheck.current = controller;
    setReloadChecking(true);
    setReloadWarning('');
    const observe = beginObservation();
    try {
      const current = await readMovementBudgetSnapshot(controller.signal);
      if (controller.signal.aborted) return;
      if (observe(current) && current && current.key !== movementBudget?.key) { window.location.reload(); return; }
    } catch { if (!controller.signal.aborted) observe(null); }
    finally {
      if (reloadCheck.current === controller) {
        reloadCheck.current = null;
        if (!controller.signal.aborted) setReloadChecking(false);
      }
    }
    if (!controller.signal.aborted) setReloadWarning('Antes de recargar, comprueba el presupuesto y revisa el resultado de la confirmación pendiente.');
  }

  return { observedBudget, beginObservation, requestReload, reloadBlocked, reloadChecking, reloadWarning };
}
