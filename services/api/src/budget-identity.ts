import { createHash } from 'node:crypto';

/** Derive a filesystem-safe opaque identifier from a verified Actual file ID.
 * A browser selection key is only a lookup value and never a storage authority. */
export function opaqueBudgetKey(cloudFileId: string): string {
  return createHash('sha256').update('personal-budget:actual:').update(cloudFileId, 'utf8').digest('hex');
}
