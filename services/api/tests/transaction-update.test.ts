import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BudgetCategory, BudgetRepository, BudgetTransaction, TransactionWriteResult,
} from '@personal-budget/finance-core';
import { handleTransactionUpdate, TransactionUpdateRequestSchema } from '../src/transaction-update.js';

type Account = { id: string; name: string; closed: boolean; currencyCode: string };
const accounts: Account[] = [
  { id: 'a1', name: 'Uno', closed: false, currencyCode: 'EUR' },
  { id: 'a2', name: 'Dos', closed: false, currencyCode: 'EUR' },
  { id: 'a3', name: 'Cerrada', closed: true, currencyCode: 'EUR' },
];
const categories: BudgetCategory[] = [
  { id: 'food', name: 'Comida', groupId: 'g', isIncome: false },
  { id: 'salary', name: 'Nómina', groupId: 'gi', isIncome: true },
];
const base = { startDate: '2026-10-01', endDate: '2026-10-31', accountId: 'a1' };

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

async function setup(
  transactions: BudgetTransaction[],
  write: (id: string) => TransactionWriteResult = () => ({ persisted: true, verified: true }),
  options: { safe?: boolean } = {},
) {
  const updateTransactionSafely = vi.fn(async (id: string, ...args: unknown[]) => { void args; return write(id); });
  const repository = {
    listCategories: async () => categories,
    listTransactions: async (accountId: string) => transactions.filter((item) => item.account === accountId),
    ...(options.safe === false ? {} : { updateTransactionSafely }),
  } as unknown as BudgetRepository;
  const app = Fastify();
  apps.push(app);
  app.put('/t/:transactionId', async (request, reply) => handleTransactionUpdate(request.params, request.body, reply, {
    repository,
    assertPeriod: () => undefined,
    openAccountTransactions: async () => ({ accounts, transactions }),
  }));
  await app.ready();
  const put = (id: string, body: unknown) => app.inject({ method: 'PUT', url: '/t/' + id, payload: body as object });
  return { put, updateTransactionSafely };
}

const pair = (outAmount = -5_000, inAmount = 5_000): BudgetTransaction[] => [
  { id: 'out', account: 'a1', date: '2026-10-02', amount: outAmount, transfer_id: 'in' },
  { id: 'in', account: 'a2', date: '2026-10-02', amount: inAmount, transfer_id: 'out' },
];

describe('transaction update request schema', () => {
  it.each([
    ['zero amount', { amount: 0 }],
    ['fractional minor units', { amount: 12.5 }],
    ['unsafe integer', { amount: Number.MAX_SAFE_INTEGER + 2 }],
    ['impossible date', { date: '2026-02-30' }],
    ['no changes', {}],
    ['unknown field', { payee: 'x' }],
  ])('rejects %s', (_label, changes) => {
    expect(TransactionUpdateRequestSchema.safeParse({ ...base, changes }).success).toBe(false);
  });

  it('accepts a negative integer amount and a leap day', () => {
    expect(TransactionUpdateRequestSchema.safeParse({ ...base, changes: { amount: -1, date: '2028-02-29' } }).success).toBe(true);
  });
});

describe('handleTransactionUpdate guards', () => {
  it('fails closed when the adapter cannot verify writes', async () => {
    const { put } = await setup([], undefined, { safe: false });
    const response = await put('x', { ...base, changes: { notes: 'n' } });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('TRANSACTION_SAFE_UPDATE_NOT_SUPPORTED');
  });

  it('rejects closed or unknown accounts and transactions from another account', async () => {
    const { put, updateTransactionSafely } = await setup([{ id: 'x', account: 'a2', date: '2026-10-02', amount: -100 }]);
    expect((await put('x', { ...base, accountId: 'a3', changes: { notes: 'n' } })).json().error.code).toBe('INVALID_ACCOUNT');
    expect((await put('x', { ...base, accountId: 'nope', changes: { notes: 'n' } })).json().error.code).toBe('INVALID_ACCOUNT');
    const wrongAccount = await put('x', { ...base, changes: { notes: 'n' } });
    expect(wrongAccount.statusCode).toBe(404);
    expect(wrongAccount.json().error.code).toBe('INVALID_TRANSACTION');
    expect(updateTransactionSafely).not.toHaveBeenCalled();
  });
});

describe('simple transactions', () => {
  const tx: BudgetTransaction = { id: 's', account: 'a1', date: '2026-10-02', amount: -1_999, category: 'food' };

  it('reports 503 and no success payload when persistence is not verified', async () => {
    const { put } = await setup([tx], () => ({ persisted: true, verified: false }));
    const response = await put('s', { ...base, changes: { amount: -2_001 } });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('TRANSACTION_PERSISTENCE_UNVERIFIED');
  });

  it('distinguishes an unknown category from an income/expense mismatch', async () => {
    const { put, updateTransactionSafely } = await setup([tx]);
    expect((await put('s', { ...base, changes: { category: 'ghost' } })).json().error.code).toBe('INVALID_CATEGORY');
    expect((await put('s', { ...base, changes: { category: 'salary' } })).json().error.code).toBe('CATEGORY_AMOUNT_MISMATCH');
    expect(updateTransactionSafely).not.toHaveBeenCalled();
  });

  it('clears a category explicitly with null and sends only changed fields', async () => {
    const { put, updateTransactionSafely } = await setup([tx]);
    const response = await put('s', { ...base, changes: { category: null } });
    expect(response.statusCode).toBe(200);
    expect(updateTransactionSafely).toHaveBeenCalledWith('s', 'a1', '2026-10-02', { category: null });
  });

  it('rejects flipping an expense into income while keeping its expense category', async () => {
    const { put } = await setup([tx]);
    const response = await put('s', { ...base, changes: { amount: 1_999 } });
    expect(response.json().error.code).toBe('CATEGORY_AMOUNT_MISMATCH');
  });

  it('refuses rows that look like split structure without a resolvable parent', async () => {
    const { put, updateTransactionSafely } = await setup([{ ...tx, parent_id: 'gone', is_child: true }]);
    const response = await put('s', { ...base, changes: { notes: 'n' } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('SPLIT_EDIT_NOT_SUPPORTED');
    expect(updateTransactionSafely).not.toHaveBeenCalled();
  });
});

describe('linked transfers', () => {
  it('only allows date, amount, notes and cleared on transfers', async () => {
    const { put, updateTransactionSafely } = await setup(pair());
    for (const changes of [{ category: 'food' }, { imported_payee: 'x' }]) {
      const response = await put('out', { ...base, changes });
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('TRANSFER_FIELDS_RESTRICTED');
    }
    expect(updateTransactionSafely).not.toHaveBeenCalled();
  });

  it.each([
    ['non-opposite amounts', pair(-5_000, 4_999)],
    ['zero amount', pair(0, 0)],
  ])('refuses to edit an inconsistent pair (%s) without writing', async (_label, rows) => {
    const { put, updateTransactionSafely } = await setup(rows);
    const response = await put('out', { ...base, changes: { notes: 'n' } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('TRANSFER_PAIR_INCONSISTENT');
    expect(updateTransactionSafely).not.toHaveBeenCalled();
  });

  it('refuses when the counterpart sits in a closed account', async () => {
    const rows = pair();
    rows[1] = { ...rows[1]!, account: 'a3' };
    const { put, updateTransactionSafely } = await setup(rows);
    const response = await put('out', { ...base, changes: { notes: 'n' } });
    expect(response.json().error.code).toBe('TRANSFER_COUNTERPART_NOT_AVAILABLE');
    expect(updateTransactionSafely).not.toHaveBeenCalled();
  });

  it('mirrors a changed amount with the opposite sign on the counterpart', async () => {
    const { put, updateTransactionSafely } = await setup(pair());
    const response = await put('out', { ...base, changes: { amount: -6_001 } });
    expect(response.statusCode).toBe(200);
    expect(updateTransactionSafely).toHaveBeenNthCalledWith(1, 'out', 'a1', '2026-10-02', { amount: -6_001 });
    expect(updateTransactionSafely).toHaveBeenNthCalledWith(2, 'in', 'a2', '2026-10-02', { amount: 6_001 });
  });

  it('rejects direction reversal from either leg', async () => {
    const { put, updateTransactionSafely } = await setup(pair());
    const response = await put('out', { ...base, changes: { amount: 5_000 } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('TRANSFER_DIRECTION_CHANGE_NOT_ALLOWED');
    expect(updateTransactionSafely).not.toHaveBeenCalled();
  });

  it('does not touch the counterpart when the first leg is unverified', async () => {
    const { put, updateTransactionSafely } = await setup(pair(), () => ({ persisted: false, verified: false }));
    const response = await put('out', { ...base, changes: { amount: -6_000 } });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('TRANSACTION_PERSISTENCE_UNVERIFIED');
    expect(updateTransactionSafely).toHaveBeenCalledTimes(1);
  });

  it('only writes the primary leg for a cleared-only change', async () => {
    const { put, updateTransactionSafely } = await setup(pair());
    const response = await put('out', { ...base, changes: { cleared: true } });
    expect(response.json().data).toMatchObject({ updatedTransactionIds: ['out'], partial: false });
    expect(updateTransactionSafely).toHaveBeenCalledTimes(1);
  });
});

describe('split children', () => {
  const parent = (children: BudgetTransaction[], amount = -3_000): BudgetTransaction => ({
    id: 'p', account: 'a1', date: '2026-10-02', amount, is_parent: true, subtransactions: children,
  });
  const kids = (): BudgetTransaction[] => [
    { id: 'c1', account: 'a1', date: '2026-10-02', amount: -1_000, category: 'food' },
    { id: 'c2', account: 'a1', date: '2026-10-02', amount: -2_000, category: 'food' },
  ];

  it('rewrites the parent total from the children and keeps every child id', async () => {
    const { put, updateTransactionSafely } = await setup([parent(kids())]);
    const response = await put('c1', { ...base, changes: { amount: -1_001 } });
    expect(response.json().data).toMatchObject({ parentTransactionId: 'p', parentAmount: -3_001 });
    const fields = updateTransactionSafely.mock.calls[0]![3] as { subtransactions: BudgetTransaction[] };
    expect(fields.subtransactions.map((child) => child.id)).toEqual(['c1', 'c2']);
  });

  it('refuses splits whose children do not add up to the parent or have duplicate ids', async () => {
    const mismatch = await setup([parent(kids(), -2_999)]);
    expect((await mismatch.put('c1', { ...base, changes: { notes: 'n' } })).json().error.code).toBe('SPLIT_STRUCTURE_UNSAFE');
    const duplicated = kids();
    duplicated[1] = { ...duplicated[1]!, id: 'c1' };
    const dup = await setup([parent(duplicated)]);
    expect((await dup.put('c1', { ...base, changes: { notes: 'n' } })).json().error.code).toBe('SPLIT_STRUCTURE_UNSAFE');
    expect(mismatch.updateTransactionSafely).not.toHaveBeenCalled();
    expect(dup.updateTransactionSafely).not.toHaveBeenCalled();
  });

  it('refuses to flip a part between expense and income and validates its category', async () => {
    const { put, updateTransactionSafely } = await setup([parent(kids())]);
    expect((await put('c1', { ...base, changes: { amount: 1_000, category: null } })).json().error.code)
      .toBe('SPLIT_PART_DIRECTION_CHANGE_NOT_ALLOWED');
    expect((await put('c1', { ...base, changes: { category: 'salary' } })).json().error.code).toBe('CATEGORY_AMOUNT_MISMATCH');
    expect(updateTransactionSafely).not.toHaveBeenCalled();
  });

  it('reports 503 when the parent write is not verified', async () => {
    const { put } = await setup([parent(kids())], () => ({ persisted: true, verified: false }));
    const response = await put('c2', { ...base, changes: { notes: 'n' } });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('TRANSACTION_PERSISTENCE_UNVERIFIED');
  });
});
