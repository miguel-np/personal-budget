import type { currentReviewProgress } from './review-progress.js';

function focusFinding(id: string): void {
  const cards = document.querySelectorAll<HTMLElement>('[data-review-finding]');
  const card = Array.from(cards).find((element) => element.dataset.reviewFinding === id);
  card?.querySelector<HTMLElement>('h4')?.focus();
}

export function ReviewProgressDetails({ progress, items }: {
  progress: ReturnType<typeof currentReviewProgress>;
  items: readonly { findingId: string; status: string }[];
}) {
  if (!progress?.total) return null;
  const next = items.find((item) => item.status === 'pending');
  return <div className="review-progress-details">
    <div className="review-progress-label"><strong>{progress.reviewed} de {progress.total} revisados</strong>
      {next ? <button className="button secondary" type="button" onClick={() => focusFinding(next.findingId)}>Ir al primer pendiente</button> : null}
    </div>
    <progress className="review-progress-meter" aria-label="Hallazgos revisados" max={progress.total} value={progress.reviewed} />
    <dl className="review-scope" aria-label="Progreso de los hallazgos">
      <div><dt>Revisados</dt><dd>{progress.reviewed}</dd></div>
      <div><dt>Aplazados</dt><dd>{progress.postponed}</dd></div>
      <div><dt>Pendientes</dt><dd>{progress.pending}</dd></div>
    </dl>
  </div>;
}
