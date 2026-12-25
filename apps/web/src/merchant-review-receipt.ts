export type MerchantReviewStatus = 'recognized' | 'unknown' | 'pending';
export type MerchantAction = 'set' | 'undo' | 'redo';
export interface MerchantReviewSnapshot {
  status: MerchantReviewStatus;
  history: readonly { status: MerchantReviewStatus; updatedAt: string }[];
  currentIndex: number;
  canUndo: boolean;
  canRedo: boolean;
}
export interface MerchantFinding {
  id: string;
  fingerprint: string;
  currency: string;
  accountScope: { mode: string; accountIds: readonly string[]; label: string };
  merchantReview?: MerchantReviewSnapshot;
}
export const MERCHANT_REVIEW_LABELS: Record<MerchantReviewStatus, string> = {
  recognized: 'Comercio reconocido', unknown: 'Comercio no reconocido', pending: 'Pendiente de confirmar',
};
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function status(value: unknown): value is MerchantReviewStatus {
  return value === 'recognized' || value === 'unknown' || value === 'pending';
}
function revision(value: unknown): value is MerchantReviewSnapshot['history'][number] {
  return record(value) && status(value.status) && typeof value.updatedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T.*Z$/u.test(value.updatedAt) && Number.isFinite(Date.parse(value.updatedAt));
}
export function validMerchantSnapshot(value: unknown): value is MerchantReviewSnapshot {
  if (!record(value) || !Array.isArray(value.history) || !value.history.every(revision) || !status(value.status)) return false;
  const index = value.currentIndex;
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < -1 || index >= value.history.length) return false;
  const expectedStatus = index === -1 ? 'pending' : value.history[index]?.status;
  return value.status === expectedStatus && value.canUndo === (index >= 0) && value.canRedo === (index < value.history.length - 1);
}
function historyPrefix(left: MerchantReviewSnapshot['history'], right: MerchantReviewSnapshot['history']): boolean {
  return left.every((revision, index) => revision.status === right[index]?.status && revision.updatedAt === right[index]?.updatedAt);
}
function sameHistory(left: MerchantReviewSnapshot, right: MerchantReviewSnapshot): boolean {
  return left.history.length === right.history.length && historyPrefix(left.history, right.history);
}
function validSetTransition(previous: MerchantReviewSnapshot, next: MerchantReviewSnapshot, requested?: MerchantReviewStatus): boolean {
  if (next.status !== requested) return false;
  if (previous.status === requested) return previous.currentIndex === next.currentIndex && sameHistory(previous, next);
  return next.currentIndex === previous.currentIndex + 1 && next.history.length === next.currentIndex + 1 &&
    historyPrefix(previous.history.slice(0, previous.currentIndex + 1), next.history);
}
export function verifiedMerchantReceipt(
  value: unknown, finding: MerchantFinding, action: MerchantAction, requested?: MerchantReviewStatus,
): MerchantReviewSnapshot | null {
  if (!record(value) || value.findingId !== finding.id || value.action !== action || !validMerchantSnapshot(value.merchantReview)) return null;
  const next = value.merchantReview;
  const previous = finding.merchantReview;
  if (!validMerchantSnapshot(previous)) return null;
  if (action === 'set') return validSetTransition(previous, next, requested) ? next : null;
  if (!sameHistory(previous, next)) return null;
  const expected = action === 'undo' ? Math.max(-1, previous.currentIndex - 1) : Math.min(previous.history.length - 1, previous.currentIndex + 1);
  return next.currentIndex === expected ? next : null;
}
export function merchantIdentity(finding: MerchantFinding): string {
  return JSON.stringify([finding.id, finding.fingerprint, finding.currency, finding.accountScope.mode, [...finding.accountScope.accountIds].sort()]);
}
export function readMerchantSnapshot(value: unknown, finding: MerchantFinding, period: { startDate: string; endDate: string }): MerchantReviewSnapshot | null {
  if (!record(value) || !record(value.period) || value.period.startDate !== period.startDate ||
      value.period.endDate !== period.endDate || value.currency !== finding.currency || !Array.isArray(value.findings)) return null;
  const matches = value.findings.filter((item: unknown) => record(item) && item.id === finding.id);
  if (matches.length !== 1) return null;
  const item: unknown = matches[0];
  if (!record(item) || item.fingerprint !== finding.fingerprint || item.currency !== finding.currency || !record(item.accountScope)) return null;
  const scope = item.accountScope;
  if (scope.mode !== finding.accountScope.mode || !Array.isArray(scope.accountIds) || !scope.accountIds.every((id: unknown) => typeof id === 'string')) return null;
  if (JSON.stringify([...scope.accountIds].sort()) !== JSON.stringify([...finding.accountScope.accountIds].sort())) return null;
  return validMerchantSnapshot(item.merchantReview) ? item.merchantReview : null;
}
