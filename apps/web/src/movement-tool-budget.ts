import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { readMovementBudgetSnapshot, sameMovementBudgetSnapshot, type BeginMovementBudgetObservation, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

interface Admission {
  readonly revision: number;
  readonly transfer: boolean;
  readonly csv: boolean;
}

const changedNotice = 'El presupuesto activo cambió. No se restauraron los borradores anteriores. Esta solicitud no ha escrito movimientos. Si había alguna confirmación anterior pendiente o incierta, revisa su resultado en el presupuesto correspondiente antes de volver a enviar.';
const unavailableNotice = 'No se pudo comprobar el presupuesto. Los borradores anteriores no se restauraron. Si había alguna confirmación anterior pendiente o incierta, revisa su resultado en el presupuesto correspondiente antes de volver a enviar.';

export function useMovementToolBudget(transfer: boolean, csv: boolean, pending: boolean, revision: number,
  initial: MovementBudgetSnapshot | null, observed: MovementBudgetSnapshot | null, onReloadRequired: () => void, beginObservation: BeginMovementBudgetObservation) {
  const [admission, setAdmission] = useState<Admission | null>(null);
  const [generation, setGeneration] = useState(0);
  const [notice, setNotice] = useState('');
  const [rejected, setRejected] = useState(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const requested = transfer || csv;
  const latestObserved = useRef(observed);
  useLayoutEffect(() => { latestObserved.current = observed; }, [observed]);

  const reject = useCallback((message: string, reload: boolean) => {
    if (reload) { onReloadRequired(); setReloadRequired(true); }
    setAdmission(null);
    setGeneration(value => value + 1);
    setNotice(message);
    setRejected(true);
  }, [onReloadRequired]);

  const invalidate = useCallback(() => { beginObservation()(null); reject(changedNotice, true); }, [beginObservation, reject]);

  useLayoutEffect(() => {
    if (!requested) {
      setAdmission(null);
      setRejected(false);
      return;
    }
    setAdmission(previous => previous ? { ...previous, transfer: transfer && previous.transfer, csv: csv && previous.csv } : null);
    if (pending || rejected || reloadRequired) return;
    const currentObservation = latestObserved.current;
    if (currentObservation && !sameMovementBudgetSnapshot(initial, currentObservation)) { reject(changedNotice, true); return; }
    const controller = new AbortController();
    setNotice('');
    const observe = beginObservation();
    void readMovementBudgetSnapshot(controller.signal).then(current => {
      if (controller.signal.aborted) return;
      const latest = observe(current);
      if (!latest) {
        if (sameMovementBudgetSnapshot(initial, current)) setAdmission({ revision, transfer, csv });
        return;
      }
      if (!current || !initial) { reject(unavailableNotice, true); return; }
      if (!sameMovementBudgetSnapshot(initial, current)) { reject(changedNotice, true); return; }
      setAdmission({ revision, transfer, csv });
    }).catch(() => {
      if (!controller.signal.aborted && observe(null)) reject(unavailableNotice, false);
    });
    return () => controller.abort();
  }, [requested, pending, revision, transfer, csv, rejected, reloadRequired, initial, reject, beginObservation]);

  useLayoutEffect(() => {
    if (!requested || pending || rejected || reloadRequired || !observed) return;
    if (!sameMovementBudgetSnapshot(initial, observed)) reject(changedNotice, true);
  }, [requested, pending, rejected, reloadRequired, initial, observed, reject]);

  const ready = !pending && !rejected && !reloadRequired && sameMovementBudgetSnapshot(initial, observed) && admission?.revision === revision &&
    admission.transfer === transfer && admission.csv === csv;
  return {
    notice, rejected, reloadRequired, generation, ready, checking: requested && !ready && !rejected && !reloadRequired,
    transfer: admission?.transfer === true, csv: admission?.csv === true, invalidate,
  };
}
