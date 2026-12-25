import { useCallback, useRef, useState } from 'react';
import { FeedbackMessage } from './AsyncStates.js';
import type { LocalDocument } from './wealth-types.js';

type Link = LocalDocument['links'][number];
export type LinkConflict = 'budget' | 'links';
export type LinkSaveResult = { kind: 'saved' | 'conflict' } | { kind: 'error'; message: string };
type DocumentSnapshot = { documents: readonly LocalDocument[]; linkContext: string | null };
type ApiError = { code?: string; message?: string };

const emptySnapshot: DocumentSnapshot = { documents: [], linkContext: null };

export class LinkConflictError extends Error {
  constructor(public readonly conflict: LinkConflict, message: string) {
    super(message);
    this.name = 'LinkConflictError';
  }
}

export function linkRequestError(status: number, error: ApiError | undefined, fallback: string): Error {
  if (status === 409 && error?.code === 'DOCUMENT_LINK_CONTEXT_CHANGED') return new LinkConflictError('budget', fallback);
  if (status === 409 && error?.code === 'DOCUMENT_LINKS_CHANGED') return new LinkConflictError('links', fallback);
  return new Error(error?.message ?? fallback);
}

export async function readDocumentSnapshot(signal: AbortSignal): Promise<DocumentSnapshot> {
  const response = await fetch('/api/v1/documents?includeArchived=true', { signal, headers: { Accept: 'application/json' } });
  const payload = await response.json().catch(() => null) as { data?: LocalDocument[]; linkContext?: unknown; error?: ApiError } | null;
  if (!response.ok || !Array.isArray(payload?.data)) throw new Error(payload?.error?.message ?? 'No se pudieron leer los justificantes.');
  const linkContext = typeof payload.linkContext === 'string' && /^[a-f0-9]{64}$/u.test(payload.linkContext) ? payload.linkContext : null;
  return { documents: payload.data, linkContext };
}

export async function submitDocumentLink(documentItem: LocalDocument, draft: Link, linkContext: string): Promise<void> {
  const response = await fetch('/api/v1/documents/' + documentItem.id + '/links', {
    method: 'PUT', headers: { 'content-type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ expectedLinkContext: linkContext, expectedLinks: documentItem.links, links: [...documentItem.links, draft] }),
  });
  const payload = await response.json().catch(() => null) as { data?: LocalDocument; error?: ApiError } | null;
  if (!response.ok || payload?.data === undefined) throw linkRequestError(response.status, payload?.error, 'No se pudo vincular el movimiento.');
}

export function useDocumentLinkSnapshot() {
  const [snapshot, setSnapshot] = useState(emptySnapshot);
  const [recovery, setRecovery] = useState<LinkConflict | null>(null);
  const observedContext = useRef<string | null | undefined>(undefined);
  const conflict = useCallback((kind: LinkConflict) => setRecovery(previous => previous === 'budget' ? previous : kind), []);
  const accept = useCallback((next: DocumentSnapshot) => {
    if (observedContext.current !== undefined && observedContext.current !== next.linkContext) {
      conflict('budget');
      return false;
    }
    observedContext.current = next.linkContext;
    setSnapshot(next);
    return true;
  }, [conflict]);
  const forget = useCallback(() => setSnapshot(emptySnapshot), []);
  const refresh = useCallback((next: DocumentSnapshot) => {
    if (accept(next)) setRecovery(previous => previous === 'links' ? null : previous);
  }, [accept]);
  return { documents: snapshot.documents, linkContext: recovery ? null : snapshot.linkContext, recovery, accept, forget, refresh, conflict };
}

export function DocumentLinkRecoveryNotice({ recovery, linkContext, loading, documentsUnavailable, busy, retrying, onRefresh }: {
  recovery: LinkConflict | null; linkContext: string | null; loading: boolean; documentsUnavailable: boolean; busy: boolean; retrying: boolean;
  onRefresh: (trigger: HTMLButtonElement) => void;
}) {
  if (loading || documentsUnavailable || (!recovery && linkContext)) return null;
  const blocked = busy || retrying;
  if (recovery === 'links') return <FeedbackMessage tone="error" title="Los vínculos de este justificante han cambiado."
    action={<button className="button secondary" type="button" aria-disabled={blocked}
      onClick={event => { if (!blocked) onRefresh(event.currentTarget); }}>Actualizar vínculos</button>}>
    Actualiza la lista y vuelve a elegir el movimiento antes de guardar. No se ha reemplazado la lista vigente.
  </FeedbackMessage>;
  return <FeedbackMessage tone="error" title={recovery === 'budget' ? 'El presupuesto activo ha cambiado o no se puede comprobar.' : 'No se pudo confirmar el presupuesto de estos justificantes.'}
    action={<button className="button secondary" type="button" onClick={() => window.location.reload()}>Recargar aplicación</button>}>
    Recarga la aplicación y revisa los vínculos. La recarga descarta los cambios que no hayas guardado.
  </FeedbackMessage>;
}
