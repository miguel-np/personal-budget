import type { BudgetAccount } from '@personal-budget/finance-core';
import { mapActualAccount, type ActualApiContract } from './actual-api-contract.js';

/** Read authoritative ledger stock inside the adapter queue. */
export async function readActualAccountInventory(api: ActualApiContract): Promise<readonly BudgetAccount[]> {
  const inventory = await api.getAccounts();
  // The SDK interprets a Date in host-local time. Match the UTC civil date used by planning.
  const now = new Date();
  const cutoff = new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12);
  const accounts: BudgetAccount[] = [];
  for (const account of inventory) {
    let balance: number | null = null;
    try {
      const value = await api.getAccountBalance?.(account.id, cutoff);
      if (typeof value === 'number' && Number.isSafeInteger(value)) balance = value;
    } catch {
      // A failed ledger read is not proof of zero or the last bank-synced balance.
    }
    accounts.push(mapActualAccount(account, balance));
  }
  return accounts;
}
