import { useCallback, useLayoutEffect, useState, useRef, useSyncExternalStore } from 'react';
import type { ManualKind } from './ManualMovementForm.js';

type Draft = { key: string; fields: { kind: ManualKind; accountId: string; date: string; amount: string; payee: string; categoryId: string; notes: string } };
type Phase = 'idle' | 'pending' | 'saved' | 'indeterminate';
type Operation = { readonly phase: Phase; readonly revision: number; readonly notice: string | undefined };
const initial = { phase: 'idle', revision: 0, notice: undefined } as const;

export class ManualDraftMemory {
  current: Draft | null = null;
  private readonly operations = new Map<string, Operation>();
  private readonly listeners = new Set<() => void>();

  readonly listen = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  operation(key: string) { return this.operations.get(key) ?? initial; }
  private set(key: string, phase: Phase, reset = false, notice?: string) {
    this.operations.set(key, { phase, revision: this.operation(key).revision + Number(reset), notice });
    for (const listener of this.listeners) listener();
  }
  begin(key: string) {
    const { phase } = this.operation(key);
    if (phase === 'pending' || phase === 'indeterminate') return false;
    this.set(key, 'pending');
    return true;
  }
  complete(key: string, submitted: Draft | null, notice: string) {
    if (this.current === submitted) this.current = null;
    this.set(key, 'saved', true, notice);
  }
  settle(key: string, phase: 'idle' | 'indeterminate', submitted: Draft | null, discard = false) {
    if (discard && this.current === submitted) this.current = null;
    this.set(key, phase, discard);
  }
  discardAfterChecking(key: string) {
    if (this.operation(key).phase !== 'indeterminate') return;
    if (this.current?.key === key) this.current = null;
    this.set(key, 'idle', true);
  }
}

export function useManualMovementSession() {
  const [manualDraft] = useState(() => new ManualDraftMemory());
  const [manualQuickRequest, setManualQuickRequest] = useState<{ key: number; kind: 'income' | 'expense' | 'transfer' } | null>(null);
  const [registerNotice, setRegisterNotice] = useState('');
  return { manualDraft, manualQuickRequest, setManualQuickRequest, registerNotice, setRegisterNotice };
}

export function useManualOperation(memory: ManualDraftMemory, key: string | null) {
  return useSyncExternalStore(memory.listen, () => key === null ? initial : memory.operation(key));
}

type Status = { status: 'checking' | 'unavailable' } | { status: 'ready'; key: string };

export function useManualBudget(open: boolean, memory: ManualDraftMemory) {
  const [state, setState] = useState<Status>({ status: 'checking' });
  const [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null);
  const retry = useCallback(() => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setState({ status: 'checking' });
    void fetch('/api/v1/budgets', { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const body = await response.json() as { data?: { active?: boolean; key?: unknown }[] };
        const active = Array.isArray(body.data) ? body.data.filter((item) => item?.active === true) : [];
        const key = active[0]?.key;
        if (active.length !== 1 || typeof key !== 'string' || !/^[0-9a-f]{64}$/u.test(key)) throw new Error();
        if (controller.signal.aborted) return;
        if (memory.current && memory.current.key !== key) {
          memory.current = null;
          setNotice('El presupuesto activo cambió. No se restauró el borrador anterior.');
        }
        setState({ status: 'ready', key });
      }).catch(() => {
        if (!controller.signal.aborted) setState({ status: 'unavailable' });
      }).finally(() => {
        if (pending.current === controller) pending.current = null;
      });
  }, [memory]);

  useLayoutEffect(() => {
    if (!open) { setState({ status: 'checking' }); return; }
    function onReturn(event: PageTransitionEvent) { if (event.persisted) retry(); }
    function onVisible() { if (document.visibilityState === 'visible') retry(); }
    retry();
    window.addEventListener('pageshow', onReturn);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      pending.current?.abort();
      pending.current = null;
      window.removeEventListener('pageshow', onReturn);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [open, retry]);

  return { ...state, retry, notice, invalidate: () => {
    memory.current = null;
    setNotice('El presupuesto activo cambió. No se restauró el borrador anterior.');
    retry();
  } };
}
