interface ReviewProgress {
  reviewed: number;
  postponed: number;
  pending: number;
  total: number;
}

/** Counts only distinct finding references with a known saved status. */
function reviewProgress(items: unknown, findings?: ReadonlySet<string>): ReviewProgress | null {
  if (!Array.isArray(items) || (findings && findings.size !== items.length)) return null;
  const counts = { reviewed: 0, postponed: 0, pending: 0, total: items.length };
  const ids = new Set<string>();
  for (const item of items) {
    const id: unknown = item?.findingId;
    const status: unknown = item?.status;
    if (typeof id !== 'string' || !id || ids.has(id) || (findings && !findings.has(id))) return null;
    if (status !== 'reviewed' && status !== 'postponed' && status !== 'pending') return null;
    ids.add(id);
    counts[status] += 1;
  }
  return counts;
}

export function currentReviewProgress(items: unknown, findings: readonly { id: string; reviewStatus: string }[]): ReviewProgress | null {
  const ids = new Set<string>();
  const eligible = new Set<string>();
  for (const { id, reviewStatus } of findings) {
    if (typeof id !== 'string' || !id || ids.has(id)) return null;
    ids.add(id);
    // These are excluded from run.items by the API, but still returned as findings.
    if (reviewStatus === 'dismissed' || reviewStatus === 'expected') continue;
    if (reviewStatus !== 'new' && reviewStatus !== 'reviewed' && reviewStatus !== 'snoozed') return null;
    eligible.add(id);
  }
  return reviewProgress(items, eligible);
}

export function reviewProgressLabel(progress: ReviewProgress | null, hasFindings: boolean): string {
  if (!progress) return 'Progreso no disponible';
  if (progress.total === 0) return hasFindings ? 'Sin puntos que requieran revisión' : 'Sin hallazgos';
  if (progress.pending > 0) return 'Pendientes de revisar';
  if (progress.postponed > 0) return 'Con puntos aplazados';
  return 'Hallazgos revisados';
}

export function historyProgressLabel(items: unknown): string {
  const progress = reviewProgress(items);
  if (!progress) return 'Progreso no disponible';
  if (progress.total === 0) return 'Sin puntos guardados';
  return `Revisados: ${progress.reviewed} · Aplazados: ${progress.postponed} · Pendientes: ${progress.pending}`;
}
