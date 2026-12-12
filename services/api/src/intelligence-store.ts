import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ReviewRecordSchema = z.object({
  findingId: z.string().trim().min(1).max(200),
  fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  status: z.enum(['reviewed', 'expected', 'dismissed', 'snoozed']),
  snoozedUntil: z.string().regex(ISO_DATE).optional(),
  updatedAt: z.string().datetime(),
}).strict().superRefine((record, context) => {
  if (record.status === 'snoozed' && !record.snoozedUntil) {
    context.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'A snoozed finding requires an expiry date.' });
  }
  if (record.status !== 'snoozed' && record.snoozedUntil !== undefined) {
    context.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'Only snoozed findings may have an expiry date.' });
  }
});

const MerchantReviewStatusSchema = z.enum(['recognized', 'unknown', 'pending']);
const MerchantReviewRecordSchema = z.object({
  /** Opaque finding identity; merchant labels and transaction data are never persisted. */
  merchantKey: z.string().regex(/^[0-9a-f]{16}$/),
  history: z.array(z.object({
    status: MerchantReviewStatusSchema,
    updatedAt: z.string().datetime(),
  }).strict()).min(1).max(50),
  /** -1 is the unclassified baseline before the first stored revision. */
  cursor: z.number().int().min(-1),
}).strict().superRefine((record, context) => {
  if (record.cursor >= record.history.length) {
    context.addIssue({ code: 'custom', path: ['cursor'], message: 'Merchant review cursor must point within its history.' });
  }
});

export type FindingReviewRecord = z.infer<typeof ReviewRecordSchema>;

const ReviewStateSchema = z.object({
  version: z.literal(1),
  reviews: z.array(ReviewRecordSchema).max(5_000),
  merchantReviews: z.array(MerchantReviewRecordSchema).max(5_000).optional(),
}).strict().superRefine((state, context) => {
  const ids = new Set<string>();
  state.reviews.forEach((review, index) => {
    if (ids.has(review.findingId)) context.addIssue({ code: 'custom', path: ['reviews', index, 'findingId'], message: 'Finding review IDs must be unique.' });
    ids.add(review.findingId);
  });
  const keys = new Set<string>();
  (state.merchantReviews ?? []).forEach((review, index) => {
    if (keys.has(review.merchantKey)) context.addIssue({ code: 'custom', path: ['merchantReviews', index, 'merchantKey'], message: 'Merchant review keys must be unique.' });
    keys.add(review.merchantKey);
  });
});

export type FindingReviewState = z.infer<typeof ReviewStateSchema>;
const MAX_REVIEW_FILE_BYTES = 1024 * 1024;
const locks = new Map<string, Promise<void>>();

function statePath(dataDirectory: string): string {
  return resolve(dataDirectory, 'financial-intelligence-state.json');
}

export function emptyFindingReviewState(): FindingReviewState {
  return { version: 1, reviews: [] };
}

export async function readFindingReviewState(dataDirectory: string): Promise<FindingReviewState> {
  let content: string;
  try {
    content = await readFile(statePath(dataDirectory), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return emptyFindingReviewState();
    throw error;
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_REVIEW_FILE_BYTES) {
    throw new Error('Financial intelligence review state exceeds its permitted size.');
  }
  return ReviewStateSchema.parse(JSON.parse(content) as unknown);
}

async function writeFindingReviewState(dataDirectory: string, state: FindingReviewState): Promise<void> {
  const parsed = ReviewStateSchema.parse(state);
  const content = JSON.stringify(parsed, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_REVIEW_FILE_BYTES) {
    throw new RangeError('Financial intelligence review state exceeds its permitted size.');
  }
  const path = statePath(dataDirectory);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporaryPath = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporaryPath, content, { flag: 'wx', mode: 0o600 });
    await chmod(temporaryPath, 0o600).catch(() => undefined);
    await rename(temporaryPath, path);
    await chmod(path, 0o600).catch(() => undefined);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

async function withLock<T>(dataDirectory: string, action: () => Promise<T>): Promise<T> {
  const key = resolve(dataDirectory);
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  locks.set(key, gate);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (locks.get(key) === gate) locks.delete(key);
  }
}

/** Persists finding identity and review metadata, never amounts or transaction details. */
export async function updateFindingReviewState(
  dataDirectory: string,
  next: FindingReviewRecord,
): Promise<FindingReviewState> {
  const parsed = ReviewRecordSchema.parse(next);
  return withLock(dataDirectory, async () => {
    const current = await readFindingReviewState(dataDirectory);
    const reviews = current.reviews.filter((review) => review.findingId !== parsed.findingId);
    reviews.push(parsed);
    reviews.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.findingId.localeCompare(right.findingId));
    const state = ReviewStateSchema.parse({
      version: 1, reviews: reviews.slice(0, 5_000),
      ...(current.merchantReviews ? { merchantReviews: current.merchantReviews } : {}),
    });
    await writeFindingReviewState(dataDirectory, state);
    return state;
  });
}

export function effectiveFindingReview(
  record: FindingReviewRecord | undefined,
  fingerprint: string,
  today: string,
): { readonly status: 'new' | 'reviewed' | 'expected' | 'dismissed' | 'snoozed'; readonly snoozedUntil?: string } {
  if (!record || record.fingerprint !== fingerprint) return { status: 'new' };
  if (record.status === 'snoozed') {
    if (!record.snoozedUntil || record.snoozedUntil < today) return { status: 'new' };
    return { status: 'snoozed', snoozedUntil: record.snoozedUntil };
  }
  return { status: record.status };
}

export type MerchantReviewSnapshot = {
  readonly status: 'recognized' | 'unknown' | 'pending';
  readonly history: readonly { readonly status: 'recognized' | 'unknown' | 'pending'; readonly updatedAt: string }[];
  readonly currentIndex: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
};

type MerchantReviewRecord = z.infer<typeof MerchantReviewRecordSchema>;

function merchantSnapshot(record: MerchantReviewRecord | undefined): MerchantReviewSnapshot {
  const cursor = record?.cursor ?? -1;
  const history = [...(record?.history ?? [])];
  return {
    status: cursor >= 0 ? record!.history[cursor]!.status : 'pending',
    history,
    currentIndex: cursor,
    canUndo: cursor >= 0,
    canRedo: record !== undefined && cursor < record.history.length - 1,
  };
}

function merchantRecords(state: FindingReviewState): MerchantReviewRecord[] {
  return [...(state.merchantReviews ?? [])];
}

function merchantKey(value: string): string {
  return z.string().regex(/^[0-9a-f]{16}$/).parse(value);
}

/** Returns only local review metadata; the opaque key cannot reveal the merchant. */
export function readMerchantReview(
  state: FindingReviewState,
  key: string,
): MerchantReviewSnapshot {
  const parsedKey = merchantKey(key);
  return merchantSnapshot((state.merchantReviews ?? []).find((review) => review.merchantKey === parsedKey));
}

export function createMerchantReviewReader(state: FindingReviewState): (key: string) => MerchantReviewSnapshot {
  const records = new Map((state.merchantReviews ?? []).map((record) => [record.merchantKey, record]));
  return (key) => merchantSnapshot(records.get(merchantKey(key)));
}

async function writeMerchantReviewState(
  dataDirectory: string,
  state: FindingReviewState,
  records: MerchantReviewRecord[],
): Promise<FindingReviewState> {
  const next = ReviewStateSchema.parse({ ...state, merchantReviews: records });
  await writeFindingReviewState(dataDirectory, next);
  return next;
}

/** Appends a local merchant classification and discards only redo revisions after a new choice. */
export async function setMerchantReview(
  dataDirectory: string,
  key: string,
  status: MerchantReviewSnapshot['status'],
  updatedAt: string,
): Promise<MerchantReviewSnapshot> {
  const merchantKeyValue = merchantKey(key);
  const nextStatus = MerchantReviewStatusSchema.parse(status);
  z.string().datetime().parse(updatedAt);
  return withLock(dataDirectory, async () => {
    const state = await readFindingReviewState(dataDirectory);
    const records = merchantRecords(state);
    const index = records.findIndex((record) => record.merchantKey === merchantKeyValue);
    const previous = index < 0 ? undefined : records[index]!;
    if (merchantSnapshot(previous).status === nextStatus) return merchantSnapshot(previous);
    const history = [...(previous?.history.slice(0, (previous.cursor ?? -1) + 1) ?? []), { status: nextStatus, updatedAt }];
    const record = MerchantReviewRecordSchema.parse({ merchantKey: merchantKeyValue, history, cursor: history.length - 1 });
    if (index < 0) records.push(record); else records[index] = record;
    await writeMerchantReviewState(dataDirectory, state, records);
    return merchantSnapshot(record);
  });
}

async function moveMerchantReviewCursor(
  dataDirectory: string,
  key: string,
  direction: -1 | 1,
): Promise<MerchantReviewSnapshot> {
  const merchantKeyValue = merchantKey(key);
  return withLock(dataDirectory, async () => {
    const state = await readFindingReviewState(dataDirectory);
    const records = merchantRecords(state);
    const index = records.findIndex((record) => record.merchantKey === merchantKeyValue);
    if (index < 0) return merchantSnapshot(undefined);
    const record = records[index]!;
    const cursor = Math.max(-1, Math.min(record.history.length - 1, record.cursor + direction));
    if (cursor === record.cursor) return merchantSnapshot(record);
    const updated = MerchantReviewRecordSchema.parse({ ...record, cursor });
    records[index] = updated;
    await writeMerchantReviewState(dataDirectory, state, records);
    return merchantSnapshot(updated);
  });
}

export function undoMerchantReview(dataDirectory: string, key: string): Promise<MerchantReviewSnapshot> {
  return moveMerchantReviewCursor(dataDirectory, key, -1);
}

export function redoMerchantReview(dataDirectory: string, key: string): Promise<MerchantReviewSnapshot> {
  return moveMerchantReviewCursor(dataDirectory, key, 1);
}
