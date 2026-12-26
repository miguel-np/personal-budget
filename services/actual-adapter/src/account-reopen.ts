import { normalizeCurrencyCode, type AccountReopenReceipt, type AccountReopenReview } from '@personal-budget/finance-core';
import { z } from 'zod';
import type { ActualApiContract } from './actual-api-contract.js';
import { ActualAdapterError } from './actual-adapter-error.js';

const Id = z.string().min(1).max(128).refine(value => value.trim() === value);
const Account = z.object({
  id: Id, name: z.string(), closed: z.boolean(), offbudget: z.boolean(),
  account_group_id: Id.nullish(), currency: z.string().nullish(), currency_code: z.string().nullish(),
});
type Account = z.infer<typeof Account>;

function nativeCurrency(row: Account): string | null {
  const values = [row.currency, row.currency_code].filter((value): value is string => value != null);
  const codes = values.map(normalizeCurrencyCode);
  if (codes.some(code => code === null) || new Set(codes).size > 1) throw new Error('Invalid native account currency.');
  return codes[0] ?? null;
}

function readReceipt(target: Account): AccountReopenReceipt {
  return { id: target.id, name: target.name, closed: target.closed, offBudget: target.offbudget, currencyCode: nativeCurrency(target) };
}

function snapshot(target: Account, closed = target.closed): string {
  return JSON.stringify([target.id, target.name, closed, target.offbudget, nativeCurrency(target), target.account_group_id ?? null]);
}

async function resolveTarget(api: ActualApiContract, id: string): Promise<Account> {
  const inventory = z.array(Account).parse(await api.getAccounts());
  if (new Set(inventory.map(row => row.id)).size !== inventory.length) throw new Error('Duplicate account identifier.');
  const target = inventory.find(row => row.id === id);
  if (!target) throw new ActualAdapterError('TARGET_NOT_AVAILABLE', 'Account is not available.');
  return target;
}

export async function readReopenReview(api: ActualApiContract, id: string): Promise<AccountReopenReview> {
  if (!Id.safeParse(id).success) throw new ActualAdapterError('INVALID_INPUT', 'Invalid account identifier.');
  if (!api.reopenAccount) throw new ActualAdapterError('UPSTREAM_FAILURE', 'Account reopen is not supported.');
  const target = await resolveTarget(api, id);
  if (!target.closed) throw new ActualAdapterError('ACCOUNT_ALREADY_OPEN', 'Account is already open.');
  return { receipt: readReceipt(target), snapshot: snapshot(target) };
}

/** Run under the adapter queue with the selected budget synchronized. Never repeat an uncertain write. */
export async function writeAccountReopen(api: ActualApiContract, id: string, reviewed: string, sync: () => Promise<void>): Promise<AccountReopenReceipt> {
  const before = await readReopenReview(api, id);
  if (before.snapshot !== reviewed) throw new ActualAdapterError('ACCOUNT_REVIEW_REQUIRED', 'Reviewed account has changed.');
  try {
    await api.reopenAccount!(id);
    await sync();
    const saved = await resolveTarget(api, id);
    if (saved.closed !== false || snapshot(saved, true) !== before.snapshot) throw new Error();
    return readReceipt(saved);
  } catch {
    throw new ActualAdapterError('ACCOUNT_REOPEN_UNCERTAIN', 'Cannot verify account reopen. Read the current accounts before trying again.');
  }
}
