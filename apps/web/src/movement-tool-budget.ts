import { useLayoutEffect, useRef, useState } from 'react';

interface Admission {
  readonly revision: number;
  readonly transfer: boolean;
  readonly csv: boolean;
}

async function currentBudgetKey(signal: AbortSignal): Promise<string> {
  const response = await fetch('/api/v1/budgets', { signal, headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error();
  const body = await response.json() as { data?: { active?: boolean; key?: unknown }[] };
  const active = Array.isArray(body.data) ? body.data.filter((item) => item?.active === true) : [];
  const key = active[0]?.key;
  if (active.length !== 1 || typeof key !== 'string' || !/^[0-9a-f]{64}$/u.test(key)) throw new Error();
  return key;
}

export function useMovementToolBudget(transfer: boolean, csv: boolean, pending: boolean, revision: number) {
  const expectedKey = useRef<string | null>(null);
  const [admission, setAdmission] = useState<Admission | null>(null);
  const [generation, setGeneration] = useState(0);
  const [notice, setNotice] = useState('');
  const [rejected, setRejected] = useState(false);
  const requested = transfer || csv;

  useLayoutEffect(() => {
    if (!requested) {
      setAdmission(null);
      setRejected(false);
      return;
    }
    setAdmission((previous) => previous ? { ...previous, transfer: transfer && previous.transfer, csv: csv && previous.csv } : null);
    if (pending || rejected) return;
    const controller = new AbortController();
    setNotice('');
    function reject(message: string): void {
      expectedKey.current = null;
      setAdmission(null);
      setGeneration((value) => value + 1);
      setNotice(message);
      setRejected(true);
    }
    void currentBudgetKey(controller.signal).then((key) => {
      if (controller.signal.aborted) return;
      if (expectedKey.current !== null && expectedKey.current !== key) {
        reject('El presupuesto activo cambió. No se restauraron los borradores anteriores.');
        return;
      }
      expectedKey.current = key;
      setAdmission({ revision, transfer, csv });
    }).catch(() => {
      if (!controller.signal.aborted) reject('No se pudo comprobar el presupuesto. Los borradores anteriores no se restauraron.');
    });
    return () => controller.abort();
  }, [requested, pending, revision, transfer, csv, rejected]);

  const ready = !pending && !rejected && admission?.revision === revision &&
    admission.transfer === transfer && admission.csv === csv;
  return {
    notice, rejected, generation, ready, checking: requested && !ready && !rejected,
    transfer: admission?.transfer === true, csv: admission?.csv === true,
  };
}
