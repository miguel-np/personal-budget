import { useCallback, useLayoutEffect, useState } from 'react';
import { parseMovementBudgetSnapshot, sameMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

interface Admission {
  readonly revision: number;
  readonly transfer: boolean;
  readonly csv: boolean;
}

const changedNotice = 'El presupuesto activo cambió. No se restauraron los borradores anteriores. Esta solicitud no ha escrito movimientos. Si había alguna confirmación anterior pendiente o incierta, revisa su resultado en el presupuesto correspondiente antes de volver a enviar.';
const unavailableNotice = 'No se pudo comprobar el presupuesto. Los borradores anteriores no se restauraron. Si había alguna confirmación anterior pendiente o incierta, revisa su resultado en el presupuesto correspondiente antes de volver a enviar.';

async function readMovementBudget(signal: AbortSignal): Promise<MovementBudgetSnapshot | null> {
  const response = await fetch('/api/v1/budgets', { signal, cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error();
  return parseMovementBudgetSnapshot(await response.json().catch(() => null));
}

export function useMovementToolBudget(transfer: boolean, csv: boolean, pending: boolean, revision: number,
  initial: MovementBudgetSnapshot | null, onReloadRequired: () => void) {
  const [admission, setAdmission] = useState<Admission | null>(null);
  const [generation, setGeneration] = useState(0);
  const [notice, setNotice] = useState('');
  const [rejected, setRejected] = useState(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const requested = transfer || csv;

  const reject = useCallback((message: string, reload: boolean) => {
    if (reload) { onReloadRequired(); setReloadRequired(true); }
    setAdmission(null);
    setGeneration(value => value + 1);
    setNotice(message);
    setRejected(true);
  }, [onReloadRequired]);

  const invalidate = useCallback(() => reject(changedNotice, true), [reject]);

  useLayoutEffect(() => {
    if (!requested) {
      setAdmission(null);
      setRejected(false);
      return;
    }
    setAdmission(previous => previous ? { ...previous, transfer: transfer && previous.transfer, csv: csv && previous.csv } : null);
    if (pending || rejected || reloadRequired) return;
    const controller = new AbortController();
    setNotice('');
    void readMovementBudget(controller.signal).then(current => {
      if (controller.signal.aborted) return;
      if (!current || !initial) { reject(unavailableNotice, true); return; }
      if (!sameMovementBudgetSnapshot(initial, current)) { reject(changedNotice, true); return; }
      setAdmission({ revision, transfer, csv });
    }).catch(() => {
      if (!controller.signal.aborted) reject(unavailableNotice, false);
    });
    return () => controller.abort();
  }, [requested, pending, revision, transfer, csv, rejected, reloadRequired, initial, reject]);

  const ready = !pending && !rejected && !reloadRequired && admission?.revision === revision &&
    admission.transfer === transfer && admission.csv === csv;
  return {
    notice, rejected, reloadRequired, generation, ready, checking: requested && !ready && !rejected && !reloadRequired,
    transfer: admission?.transfer === true, csv: admission?.csv === true, invalidate,
  };
}
