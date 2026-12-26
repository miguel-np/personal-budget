import { ImportBudgetChangedError, ImportRequestError, MovementContextChangedError, sendImport } from './movement-api.js';
import type { ImportRecord, ImportResult, ImportSourceOptions } from './movement-types.js';
import { stableDigest } from './stable-digest.js';

// A browser-local reminder, never proof of a write or authority to retry.
// The movement context changes with the active budget and API process.
export interface ManualReview {
  key: string;
  previous: string | null | undefined;
}

export async function previewManualReview(context: string, accountId: string, records: readonly ImportRecord[]): Promise<ManualReview> {
  const key = 'personal-budget:import-review:' + await stableDigest(JSON.stringify([context, accountId, records]));
  try {
    return { key, previous: localStorage.getItem(key) };
  } catch {
    return { key, previous: undefined };
  }
}

// Mark before sending so a closed tab cannot discard the pending review.
// A different token means another attempt occurred after this preview.
export function beginManualReview(review: ManualReview): (confirmed: boolean) => void {
  const { key, previous } = review;
  // Storage disabled at preview time requires manual review for every submission.
  if (previous === undefined) return () => {};
  const token = crypto.randomUUID();
  let current: string | null;
  try {
    current = localStorage.getItem(key);
    if (current === previous) localStorage.setItem(key, token);
  } catch {
    throw new Error('No se pudo guardar la revisión local. Comprueba el almacenamiento del navegador. No se ha enviado el extracto.');
  }
  if (current !== previous) throw new Error('La revisión de este extracto cambió. Vuelve a previsualizar antes de confirmar.');
  return (confirmed) => {
    try {
      if (localStorage.getItem(key) !== token) return;
      if (confirmed || previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    } catch {
      // A stale marker can only require another review. Never turn a verified write into a retry.
    }
  };
}

export async function commitStatement(
  accountId: string, records: readonly ImportRecord[], options: ImportSourceOptions,
  review: ManualReview | null, acknowledged: boolean,
) {
  const path = '/api/v1/import/commit';
  if (options.inboxId) {
    return sendImport(path, accountId, records, acknowledged ? { ...options, reviewAcknowledged: true } : options);
  }
  if (!review || (review.previous !== null && !acknowledged)) throw new Error('Vuelve a previsualizar y revisar el extracto.');
  const finish = beginManualReview(review);
  try {
    const response = await sendImport(path, accountId, records, acknowledged ? { ...options, reviewAcknowledged: true } : options);
    finish(true);
    return response;
  } catch (error) {
    if (error instanceof MovementContextChangedError || error instanceof ImportBudgetChangedError ||
        (error instanceof ImportRequestError && error.outcome === 'rejected')) finish(false);
    throw error;
  }
}

export function withManualReviewToken(options: ImportSourceOptions, result: ImportResult): ImportSourceOptions {
  return result.manualReviewToken ? { ...options, manualReviewToken: result.manualReviewToken } : options;
}
