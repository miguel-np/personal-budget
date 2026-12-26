import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { StatementInbox } from '../src/statement-inbox.js';
import { migrateStatementInboxForRestore } from '../../../scripts/backup-restore.js';

let budget: string | undefined;
afterEach(async () => {
  if (budget) await rm(budget, { recursive: true, force: true });
});

it('requires a new acknowledged preview after restart and consumes it before another commit can use it', async () => {
  const directory = budget = await mkdtemp(join(tmpdir(), 'pb-manual-review-'));
  const server = () => new StatementInbox([], () => directory);
  const oldServer = server();
  const records = [{ date: '2026-03-01', amount: -300, payee_name: 'Pago sintético', imported_id: 'synthetic-id' }];
  const request = { accountId: 'account-a', manualStatement: true, expectedMovementContext: 'a'.repeat(64), reviewAcknowledged: false };
  const failed = async () => { throw new Error('SDK connection lost'); };
  const perform = vi.fn(async () => ({ errors: [] }));
  const hasErrors = (result: { errors: unknown[] }) => result.errors.length > 0;
  await expect(oldServer.serialize(directory, () => oldServer.executeManual(directory, request, records, false, failed, hasErrors)))
    .rejects.toThrow('SDK connection lost');

  const durable = await readFile(join(directory, 'statement-inbox.json'), 'utf8');
  expect(durable).not.toMatch(/Pago sintético|synthetic-id|account-a/);
  const state = JSON.parse(durable) as { manualPending: Record<string, string> };
  expect(Object.keys(state.manualPending)).toHaveLength(1);
  expect(migrateStatementInboxForRestore(state)).toMatchObject({ manualPending: state.manualPending });

  const restarted = server();
  const current = { ...request, expectedMovementContext: 'b'.repeat(64) };
  const dispatch = (options = current, preview = false, batch = records) =>
    restarted.serialize(directory, () => restarted.executeManual(directory, options, batch, preview, perform, hasErrors));
  await expect(dispatch()).rejects.toMatchObject({ code: 'IMPORT_MANUAL_REVIEW_REQUIRED' });
  await expect(dispatch({ ...current, manualStatement: false })).rejects.toMatchObject({ code: 'IMPORT_MANUAL_REVIEW_REQUIRED' });
  expect(perform).not.toHaveBeenCalled();

  const { manualReviewToken } = await dispatch(current, true);
  expect(manualReviewToken).toBeTruthy();
  const approved = { ...current, reviewAcknowledged: true, manualReviewToken: manualReviewToken! };
  await expect(dispatch({ ...approved, reviewAcknowledged: false })).rejects.toMatchObject({ code: 'IMPORT_MANUAL_REVIEW_REQUIRED' });
  const results = await Promise.allSettled([dispatch(approved), dispatch(approved)]);
  expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
  expect(perform).toHaveBeenCalledTimes(2);
  expect(JSON.parse(await readFile(join(directory, 'statement-inbox.json'), 'utf8'))).toMatchObject({ manualPending: {} });
});

it('marks a partial result and binds renewed consent to the same context and records', async () => {
  const directory = budget = await mkdtemp(join(tmpdir(), 'pb-manual-review-'));
  const inbox = new StatementInbox([], () => directory);
  const records = [{ date: '2026-03-01', amount: -300, payee_name: 'Pago sintético', imported_id: 'synthetic-id' }];
  const options = { accountId: 'account-a', manualStatement: true, expectedMovementContext: 'a'.repeat(64), reviewAcknowledged: false };
  const partial = async () => ({ errors: ['incomplete'] });
  const perform = vi.fn(async () => ({ errors: [] }));
  const hasErrors = (result: { errors: unknown[] }) => result.errors.length > 0;
  await inbox.executeManual(directory, options, records, false, partial, hasErrors);
  const preview = () => inbox.executeManual(directory, options, records, true, perform, hasErrors);
  const first = await preview();
  const approved = { ...options, reviewAcknowledged: true, manualReviewToken: first.manualReviewToken! };
  await expect(inbox.executeManual(directory, approved, [{ ...records[0]!, amount: -400 }], false, perform, hasErrors))
    .rejects.toMatchObject({ code: 'IMPORT_MANUAL_REVIEW_REQUIRED' });
  const second = await preview();
  await expect(inbox.executeManual(directory, { ...approved, manualReviewToken: second.manualReviewToken!, expectedMovementContext: 'b'.repeat(64) },
    records, false, perform, hasErrors)).rejects.toMatchObject({ code: 'IMPORT_MANUAL_REVIEW_REQUIRED' });
  expect(perform).toHaveBeenCalledTimes(2);
});
