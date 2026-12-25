import { useLayoutEffect, useRef, useState } from 'react';
import { merchantIdentity, readMerchantSnapshot, validMerchantSnapshot, verifiedMerchantReceipt, MERCHANT_REVIEW_LABELS,
  type MerchantAction, type MerchantFinding, type MerchantReviewSnapshot, type MerchantReviewStatus } from './merchant-review-receipt.js';

interface ViewContext {
  key: string;
  query: string;
  period: { startDate: string; endDate: string };
  settings: { referenceWindows: number; minimumAbsoluteChangeMinor: number; minimumRelativeChangePercent: number; enabledAnomalyKinds: readonly string[] };
  findings: readonly MerchantFinding[];
  ready: boolean;
}
interface Pending {
  message: string;
  identity: string;
  trigger: HTMLButtonElement;
}
interface Callbacks {
  clear: () => void;
  notice: (message: string) => void;
  error: (message: string) => void;
  apply: (finding: MerchantFinding, snapshot: MerchantReviewSnapshot) => void;
}
const uncertainMessage = 'No se ha podido confirmar la clasificación local. Consulta su estado antes de tomar otra decisión.';
function pendingKey(finding: MerchantFinding): string {
  return JSON.stringify([finding.id, finding.currency, finding.accountScope.mode, [...finding.accountScope.accountIds].sort()]);
}
function isCurrent(view: ViewContext, captured: ViewContext, finding: MerchantFinding): boolean {
  return view.ready && view.key === captured.key && view.findings.some((item) => merchantIdentity(item) === merchantIdentity(finding));
}
function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'La consulta de clasificación no está disponible.';
}
interface FocusRequest {
  trigger: HTMLButtonElement;
  target: () => HTMLElement | null;
  isStillCurrent: () => boolean;
}
function ownsFocus(trigger: HTMLButtonElement): boolean {
  return document.activeElement === trigger || document.activeElement === document.body;
}

export function useMerchantReview(view: ViewContext, callbacks: Callbacks) {
  const viewRef = useRef(view);
  useLayoutEffect(() => { viewRef.current = view; }, [view]);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState('');
  const [pending, setPending] = useState<ReadonlyMap<string, Pending>>(() => new Map());
  const focusRequest = useRef<FocusRequest | null>(null);
  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request || busy) return;
    focusRequest.current = null;
    if (request.isStillCurrent() && ownsFocus(request.trigger)) request.target()?.focus();
  }, [busy, pending, view]);

  function restoreOwnedFocus(trigger: HTMLButtonElement, target: () => HTMLElement | null, isStillCurrent: () => boolean): void {
    if (ownsFocus(trigger)) focusRequest.current = { trigger, target, isStillCurrent };
  }

  function setUncertain(key: string, entry: Pending | null): void {
    setPending((previous) => {
      const next = new Map(previous);
      if (entry) next.set(key, entry); else next.delete(key);
      return next;
    });
  }

  async function update(finding: MerchantFinding, action: MerchantAction, trigger: HTMLButtonElement, status?: MerchantReviewStatus): Promise<void> {
    const captured = viewRef.current;
    const key = pendingKey(finding);
    if (inFlight.current || pending.has(key) || !isCurrent(captured, captured, finding) || !validMerchantSnapshot(finding.merchantReview)) return;
    inFlight.current = true;
    setBusy(finding.id);
    callbacks.clear();
    const stillCurrent = () => isCurrent(viewRef.current, captured, finding);
    const section = trigger.closest('section');
    function uncertain(): void {
      setUncertain(key, { message: uncertainMessage, identity: merchantIdentity(finding), trigger });
      restoreOwnedFocus(trigger, () => section?.querySelector<HTMLButtonElement>('[data-merchant-check]') ?? null, stillCurrent);
    }
    try {
      const response = await fetch('/api/v1/intelligence/merchant-review', {
        method: 'POST', headers: { 'content-type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ findingId: finding.id, ...captured.period, action, status, ...captured.settings }),
      });
      const result = await response.json().catch(() => null) as { data?: unknown; error?: { code?: string; message?: string } } | null;
      if (response.status === 404 && result?.error?.code === 'MERCHANT_SIGNAL_NOT_FOUND') {
        if (stillCurrent()) callbacks.error(typeof result.error.message === 'string' ? result.error.message : 'No se pudo guardar la clasificación local del comercio.');
        return;
      }
      const snapshot = response.ok ? verifiedMerchantReceipt(result?.data, finding, action, status) : null;
      if (!snapshot || !stillCurrent()) { uncertain(); return; }
      callbacks.apply(finding, snapshot);
      callbacks.notice(action === 'undo' ? 'Se deshizo la última clasificación del comercio.' : action === 'redo'
        ? 'Se rehízo la clasificación del comercio.' : 'Clasificación local actualizada: ' + MERCHANT_REVIEW_LABELS[snapshot.status] + '.');
    } catch { uncertain(); }
    finally { inFlight.current = false; setBusy(''); }
  }

  async function check(finding: MerchantFinding, trigger: HTMLButtonElement): Promise<void> {
    const captured = viewRef.current;
    const key = pendingKey(finding);
    const entry = pending.get(key);
    if (!entry || inFlight.current || !isCurrent(captured, captured, finding)) return;
    const changed = entry.identity !== merchantIdentity(finding);
    inFlight.current = true;
    setBusy(finding.id);
    callbacks.clear();
    const stillCurrent = () => isCurrent(viewRef.current, captured, finding);
    const section = trigger.closest('section');
    try {
      const response = await fetch('/api/v1/intelligence/findings?' + captured.query, { cache: 'no-store', headers: { Accept: 'application/json' } });
      const result = await response.json().catch(() => null) as { data?: unknown; error?: { message?: string } } | null;
      if (!response.ok) throw new Error(typeof result?.error?.message === 'string' ? result.error.message : 'La consulta de clasificación no está disponible.');
      const snapshot = readMerchantSnapshot(result?.data, finding, captured.period);
      if (!snapshot || !stillCurrent()) throw new Error('La consulta no confirma este hallazgo en el ámbito vigente.');
      callbacks.apply(finding, snapshot);
      setUncertain(key, null);
      callbacks.notice(changed ? 'El hallazgo cambió. Se muestra la clasificación consultada actualmente; no confirma la decisión anterior.' : 'Clasificación local consultada. Se muestra su estado actual.');
      restoreOwnedFocus(trigger, () => entry.trigger.isConnected && !entry.trigger.disabled
        ? entry.trigger : section?.querySelector<HTMLButtonElement>('button:not([disabled])') ?? null, stillCurrent);
    } catch (error) {
      setUncertain(key, { ...entry, message: uncertainMessage + ' ' + messageFrom(error) });
      restoreOwnedFocus(trigger, () => trigger.isConnected ? trigger : null, stillCurrent);
    } finally { inFlight.current = false; setBusy(''); }
  }

  return { busy, uncertainty: (finding: MerchantFinding) => pending.get(pendingKey(finding))?.message ?? '', update, check };
}
