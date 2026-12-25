import { useCallback, useLayoutEffect, useState, useRef, useSyncExternalStore } from 'react';
import type { ManualKind } from './ManualMovementForm.js';
import { readMovementBudgetSnapshot, sameMovementBudgetSnapshot, type BeginMovementBudgetObservation, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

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

type Status =
  | { status: 'checking' | 'unavailable' }
  | { status: 'ready'; key: string; movementContext: string }
  | { status: 'changed'; key: string | null };

const changedNotice = 'El presupuesto activo cambió. El formulario anterior no se puede recuperar en esta pantalla. Si había una confirmación pendiente o incierta, revisa su resultado en el presupuesto correspondiente antes de volver a enviar.';
const unavailableContextNotice = 'No se pudo comprobar el presupuesto. El formulario anterior no se puede recuperar en esta pantalla. Si había una confirmación pendiente o incierta, revisa su resultado en el presupuesto correspondiente antes de volver a enviar.';

export function useManualBudget(open: boolean, memory: ManualDraftMemory, initialBudget: MovementBudgetSnapshot | null, onReloadRequired: () => void, beginObservation: BeginMovementBudgetObservation) {
  const [state, setState] = useState<Status>({ status: 'checking' });
  const [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null);
  const revoked = useRef(false);

  const invalidate = useCallback((key: string | null = null, message = changedNotice) => {
    revoked.current = true;
    onReloadRequired();
    setNotice(message);
    setState({ status: 'changed', key });
  }, [onReloadRequired]);

  const retry = useCallback(() => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setState({ status: 'checking' });
    const observe = beginObservation();
    void readMovementBudgetSnapshot(controller.signal).then(current => {
        if (controller.signal.aborted) return;
        if (!observe(current)) {
          if (current && !revoked.current && sameMovementBudgetSnapshot(initialBudget, current)) {
            setState({ status: 'ready', key: current.key, movementContext: current.movementContext });
          } else if (revoked.current) setState({ status: 'changed', key: null });
          return;
        }
        if (!current || !initialBudget) { invalidate(null, unavailableContextNotice); return; }
        if (revoked.current || !sameMovementBudgetSnapshot(initialBudget, current)) {
          // A verified same key may expose its operation recovery, never a new
          // form for changed activation. Other budget details remain hidden.
          invalidate(current.key === initialBudget.key ? current.key : null); return;
        }
        const { key, movementContext } = current;
        if (memory.current && memory.current.key !== key) {
          memory.current = null;
          setNotice('El presupuesto activo cambió. No se restauró el borrador anterior.');
        } else setNotice('');
        setState({ status: 'ready', key, movementContext });
      }).catch(() => {
        if (!controller.signal.aborted && observe(null)) {
          setState(revoked.current ? { status: 'changed', key: null } : { status: 'unavailable' });
        }
      }).finally(() => {
        if (pending.current === controller) pending.current = null;
      });
  }, [memory, initialBudget, invalidate, beginObservation]);

  useLayoutEffect(() => {
    if (!open) { setState({ status: 'checking' }); return; }
    function refreshOnReturn() {
      pending.current?.abort();
      pending.current = null;
      retry();
    }
    function onReturn(event: PageTransitionEvent) { if (event.persisted) refreshOnReturn(); }
    function onVisible() { if (document.visibilityState === 'visible') refreshOnReturn(); }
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

  return { ...state, retry, notice, invalidate: () => { beginObservation()(null); invalidate(); } };
}
