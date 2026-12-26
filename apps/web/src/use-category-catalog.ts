import { useRef, useState } from 'react';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import {
  assertCatalogBudget, catalogConfirms, catalogRejection, parseCatalogReceipt, parseCatalogReview, postCatalog, prepareCatalogRequest, readCatalog,
  type CatalogCategory, type CatalogDraft, type CatalogPrepared, type CatalogReceipt, type CatalogReview, type CatalogSnapshot,
} from './category-catalog.js';

export const emptyCatalogDraft: CatalogDraft = { action: '', name: '', target: '' };
type Outcome = { kind: 'uncertain' } | { kind: 'receipt'; receipt: CatalogReceipt; checked: boolean };
interface Reviewed { prepared: CatalogPrepared; review: CatalogReview }
interface Props {
  budget: MovementBudgetSnapshot | null;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onRefresh: (categories: CatalogCategory[]) => void;
}
function description(cause: unknown, fallback: string) { return cause instanceof Error && cause.message ? cause.message : fallback; }
export function useCategoryCatalog({ budget, disabled, onBusy, onRefresh }: Props) {
  const [snapshot, setSnapshot] = useState<CatalogSnapshot | null>(null);
  const [draft, setDraft] = useState(emptyCatalogDraft);
  const [reviewed, setReviewed] = useState<Reviewed | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  async function during(action: () => Promise<void>) {
    if (lock.current || disabled) return;
    lock.current = true; setBusy(true); onBusy(true);
    try { await action(); } finally { lock.current = false; setBusy(false); onBusy(false); }
  }
  function edit<K extends keyof CatalogDraft>(key: K, value: CatalogDraft[K]) {
    if (lock.current || outcome || disabled) return;
    setDraft(current => key === 'action' ? { ...emptyCatalogDraft, action: value as CatalogDraft['action'] } : { ...current, [key]: value });
    setReviewed(null); setError(''); setNotice('');
  }
  async function refresh(currentOutcome = outcome, propagate = true) {
    setReviewed(null); setNotice(''); setError('');
    if (currentOutcome?.kind === 'receipt') setOutcome({ ...currentOutcome, checked: false });
    try {
      const next = await readCatalog(budget);
      setSnapshot(next);
      if (propagate) onRefresh(next.categories);
      if (currentOutcome?.kind === 'receipt') {
        const checked = catalogConfirms(next, currentOutcome.receipt);
        setOutcome({ ...currentOutcome, checked });
        if (!checked) { setError('No se ha podido comprobar el cambio en el catálogo. Vuelve a comprobarlo sin repetir el cambio.'); return; }
      }
      if (currentOutcome?.kind === 'uncertain') setNotice('Catálogo comprobado sin repetir el cambio. Consulta el listado antes de volver a gestionar.');
      else if (propagate) setNotice('Catálogo comprobado.');
    } catch (cause) {
      setSnapshot(null);
      setError(currentOutcome ? 'No se ha podido comprobar el cambio. Vuelve a consultar el catálogo sin repetirlo.' : description(cause, 'No se pudo consultar el catálogo.'));
    }
  }
  async function prepare() {
    if (!snapshot || outcome || disabled) return;
    setReviewed(null); setError(''); setNotice('');
    await during(async () => {
      try {
        const current = await assertCatalogBudget(budget);
        const prepared = prepareCatalogRequest(draft, snapshot, current);
        const result = await postCatalog('preview', prepared.body);
        const review = result.status === 200 ? parseCatalogReview(result.data, prepared.expected) : null;
        if (!review) { setError(catalogRejection(result.status, result.code) ?? 'No se pudo verificar la revisión. Comprueba los datos y vuelve a revisar.'); return; }
        await assertCatalogBudget(budget);
        setReviewed({ prepared, review });
      } catch (cause) { setError(description(cause, 'No se pudo revisar el cambio.')); }
    });
  }
  async function commit() {
    if (!reviewed || outcome || disabled) return;
    await during(async () => {
      setError(''); setNotice('');
      try { await assertCatalogBudget(budget); } catch { setReviewed(null); setError('No se ha enviado el cambio. El presupuesto activo ha cambiado o no se puede comprobar. Recarga antes de revisar.'); return; }
      setReviewed(null);
      try {
        const result = await postCatalog('commit', { ...reviewed.prepared.body, reviewToken: reviewed.review.reviewToken, confirmed: true });
        const receipt = parseCatalogReceipt(result.data, reviewed.prepared, result.status);
        if (receipt) {
          const next = { kind: 'receipt', receipt, checked: false } as const;
          setOutcome(next); await refresh(next); return;
        }
        const rejection = result.status === 409 ? catalogRejection(result.status, result.code) : null;
        if (rejection) { setError(rejection); return; }
      } catch { /* The mutation might already be recorded. Never repeat it automatically. */ }
      setOutcome({ kind: 'uncertain' });
      setError('No se ha podido comprobar el cambio. Consulta el catálogo antes de tomar otra decisión. No se volverá a enviar automáticamente.');
    });
  }
  function another() {
    if (busy || disabled || outcome?.kind !== 'receipt' || !outcome.checked) return;
    setOutcome(null); setReviewed(null); setDraft(emptyCatalogDraft); setNotice(''); setError('');
  }
  return { snapshot, draft, review: reviewed?.review, outcome, busy, error, notice, edit, prepare, commit, another,
    refresh: (propagate = true) => during(() => refresh(outcome, propagate)), invalidateReview: () => setReviewed(null) };
}
