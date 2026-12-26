import { accountCreationNameKey, isIsoDate, normalizeCurrencyCode, validAccountOpeningAmount, type AccountCreationInput, type AccountCreationResult } from '@personal-budget/finance-core';
import { z } from 'zod';
import type { ActualAccountRecord, ActualApiContract, ActualAqlResult } from './actual-api-contract.js';
import { ActualAdapterError } from './actual-adapter-error.js';

const IdentifierSchema = z.string().trim().min(1).max(128);
type OpeningRow = ActualAqlResult['data'][number];
type ReadOpeningRows = () => Promise<readonly OpeningRow[]>;

function civilToday(): string {
  const now = new Date();
  return [now.getFullYear().toString().padStart(4, '0'), (now.getMonth() + 1).toString().padStart(2, '0'), now.getDate().toString().padStart(2, '0')].join('-');
}

export function assertAccountCreationSupported(api: ActualApiContract, input: AccountCreationInput): string {
  const { name, offBudget, openingBalanceMinor, openingDate, currency } = input;
  const today = civilToday();
  if (typeof name !== 'string' || name !== name.trim() || name.length < 1 || name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(name) ||
      typeof offBudget !== 'boolean' || !validAccountOpeningAmount(openingBalanceMinor) ||
      !isIsoDate(openingDate) || openingDate > today || normalizeCurrencyCode(currency) !== currency) {
    throw new ActualAdapterError('INVALID_INPUT', 'Invalid account creation details.');
  }
  if (!api.createAccount || !api.q || !api.aqlQuery || !api.getPreferences || (openingBalanceMinor !== 0 && !api.updateTransaction)) {
    throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client does not support verified account creation.');
  }
  return today;
}

function readOpeningRows(api: ActualApiContract, id: string): ReadOpeningRows {
  return async () => (await api.aqlQuery!(api.q!('transactions').filter({ account: id }).select([
    'id', 'account', 'date', 'amount', 'cleared', 'starting_balance_flag', 'transfer_id', 'is_parent', 'is_child', 'parent_id',
  ]).limit(2))).data;
}

function matchesOpeningRow(row: OpeningRow, id: string, input: AccountCreationInput): boolean {
  return row.account === id && IdentifierSchema.safeParse(row.id).success && row.amount === input.openingBalanceMinor &&
    row.starting_balance_flag === true && row.cleared === true && !row.transfer_id && !row.is_parent && !row.is_child && !row.parent_id && isIsoDate(row.date);
}

async function verifyAccount(api: ActualApiContract, id: string, input: AccountCreationInput): Promise<void> {
  const inventory = await api.getAccounts();
  const named = inventory.filter(account => accountCreationNameKey(account.name) === accountCreationNameKey(input.name));
  if (named.length !== 1 || named[0]?.id !== id || named[0].name !== input.name ||
      named[0].closed !== false || named[0].offbudget !== input.offBudget) throw new Error();
}

function verifiedOpeningRow(rows: readonly OpeningRow[], id: string, input: AccountCreationInput, date: string): OpeningRow | undefined {
  const row = rows[0];
  return rows.length === 1 && row && matchesOpeningRow(row, id, input) && row.date === date ? row : undefined;
}

async function setOpeningDate(api: ActualApiContract, read: ReadOpeningRows, id: string, input: AccountCreationInput, today: string): Promise<string | null> {
  const rows = await read();
  if (input.openingBalanceMinor === 0) {
    if (rows.length !== 0) throw new Error();
    return null;
  }
  const row = verifiedOpeningRow(rows, id, input, today);
  if (!row) throw new Error();
  if (row.date === input.openingDate) return row.id;
  await api.updateTransaction!(row.id, { date: input.openingDate });
  // The SDK may return before its mutation is visible: poll reads, never replay the write.
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const saved = verifiedOpeningRow(await read(), id, input, input.openingDate);
    if (saved?.id === row.id) return row.id;
    await new Promise(resolveWait => setTimeout(resolveWait, 50));
  }
  throw new Error();
}

async function verifySavedOpening(read: ReadOpeningRows, id: string, transactionId: string | null, input: AccountCreationInput): Promise<void> {
  const saved = await read();
  if (transactionId === null ? saved.length !== 0 : verifiedOpeningRow(saved, id, input, input.openingDate)?.id !== transactionId) throw new Error();
}

async function checkBeforeCreation(api: ActualApiContract, input: AccountCreationInput): Promise<readonly ActualAccountRecord[]> {
  const currentCurrency = normalizeCurrencyCode((await api.getPreferences!()).defaultCurrencyCode);
  if (currentCurrency && currentCurrency !== input.currency) {
    throw new ActualAdapterError('ACCOUNT_CURRENCY_CHANGED', 'The configured currency does not match the current Actual Budget currency.');
  }
  const before = await api.getAccounts();
  if (before.some(account => accountCreationNameKey(account.name) === accountCreationNameKey(input.name))) {
    throw new ActualAdapterError('ACCOUNT_NAME_EXISTS', 'An account with the reviewed name already exists.');
  }
  return before;
}

/** Must run within the adapter queue after synchronizing the selected budget. */
export async function createVerifiedAccount(api: ActualApiContract, input: AccountCreationInput, today: string, sync: () => Promise<void>): Promise<AccountCreationResult> {
  const before = await checkBeforeCreation(api, input);
  // From this point any error is uncertain: never create again, delete, or roll back.
  try {
    const id = await api.createAccount!({ name: input.name, offbudget: input.offBudget }, input.openingBalanceMinor);
    if (!IdentifierSchema.safeParse(id).success || id !== id.trim() || before.some(account => account.id === id)) throw new Error();
    const read = readOpeningRows(api, id);
    await verifyAccount(api, id, input);
    const transactionId = await setOpeningDate(api, read, id, input, today);
    await sync();
    await verifyAccount(api, id, input);
    await verifySavedOpening(read, id, transactionId, input);
    return { id, ...input };
  } catch {
    throw new ActualAdapterError('ACCOUNT_CREATION_UNCERTAIN', 'Account creation may have changed the ledger. Review existing accounts and their starting balance before trying again.');
  }
}
