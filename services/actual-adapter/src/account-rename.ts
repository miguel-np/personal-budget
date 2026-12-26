import { accountCreationNameKey, normalizeCurrencyCode, type AccountRenameInput, type AccountRenameReceipt, type AccountRenameReview } from '@personal-budget/finance-core';
import { z } from 'zod';
import type { ActualApiContract } from './actual-api-contract.js';
import { ActualAdapterError } from './actual-adapter-error.js';

const Id = z.string().min(1).max(128).refine(value => value.trim() === value);
const Name = z.string().min(1).max(120).refine(value => value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value));
const Input = z.strictObject({ accountId: Id, name: Name });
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

function readReceipt(target: Account, input: AccountRenameInput): AccountRenameReceipt {
  return {
    id: target.id, previousName: target.name, name: input.name,
    closed: target.closed, offBudget: target.offbudget, currencyCode: nativeCurrency(target),
  };
}

function metadata(target: Account): string {
  return JSON.stringify([target.id, target.closed, target.offbudget, nativeCurrency(target), target.account_group_id ?? null]);
}

async function resolveTarget(api: ActualApiContract, input: AccountRenameInput): Promise<Account> {
  const inventory = z.array(Account).parse(await api.getAccounts());
  if (new Set(inventory.map(row => row.id)).size !== inventory.length) throw new Error('Duplicate account identifier.');
  const target = inventory.find(row => row.id === input.accountId);
  if (!target) throw new ActualAdapterError('TARGET_NOT_AVAILABLE', 'Account is not available.');
  if (inventory.some(row => row.id !== target.id && accountCreationNameKey(row.name) === accountCreationNameKey(input.name))) {
    throw new ActualAdapterError('ACCOUNT_NAME_EXISTS', 'Duplicate account name.');
  }
  return target;
}

function snapshot(target: Account): string {
  return JSON.stringify([target.name, metadata(target)]);
}

export async function readAccountRenameReview(api: ActualApiContract, input: AccountRenameInput): Promise<AccountRenameReview> {
  if (!Input.safeParse(input).success) throw new ActualAdapterError('INVALID_INPUT', 'Invalid account rename details.');
  if (!api.updateAccount) throw new ActualAdapterError('UPSTREAM_FAILURE', 'Account rename is not supported.');
  const target = await resolveTarget(api, input);
  return { receipt: readReceipt(target, input), snapshot: snapshot(target) };
}

/** Run under the adapter queue with the selected budget synchronized. Never repeat an uncertain write. */
export async function writeAccountRename(api: ActualApiContract, input: AccountRenameInput, reviewed: string, sync: () => Promise<void>): Promise<AccountRenameReceipt> {
  const before = await readAccountRenameReview(api, input);
  if (before.snapshot !== reviewed) throw new ActualAdapterError('ACCOUNT_REVIEW_REQUIRED', 'Reviewed account has changed.');
  if (before.receipt.previousName === input.name) return before.receipt;
  try {
    await api.updateAccount!(input.accountId, { name: input.name });
    await sync();
    const saved = await resolveTarget(api, input);
    if (saved.name !== input.name || JSON.stringify([before.receipt.previousName, metadata(saved)]) !== before.snapshot) throw new Error();
    return before.receipt;
  } catch {
    throw new ActualAdapterError('ACCOUNT_RENAME_UNCERTAIN', 'Cannot verify account rename. Read the current accounts before trying again.');
  }
}
