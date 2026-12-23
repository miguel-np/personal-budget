import { afterEach, expect, it } from 'vitest';
import type { BudgetTransaction } from '@personal-budget/finance-core';
import { accounts, cleanupTestApps, createRepository, createTestApp } from '../../services/api/tests/app-test-fixtures.js';
import { createExecutor } from '../../services/mcp/tool-executors.mjs';

afterEach(cleanupTestApps);

it('reconciles an imported payment with monthly MCP totals across duplicate imports, currencies and scope changes', async () => {
  const ledger = new Map<string, BudgetTransaction>();
  const other = { ...accounts[0]!, id: 'foreign', name: 'Divisa sin tipo de cambio', currencyCode: 'GBP' };
  const app = await createTestApp(
    createRepository({
      listAccounts: async () => [...accounts, other],
      listTransactions: async (id) => [...ledger.values()].filter((row) => row.account === id),
      importTransactions: async (account, records, options) => {
        const added: string[] = [];
        for (const record of records) {
          const id = account + '-' + record.imported_id;
          if (ledger.has(id)) continue;
          added.push(id);
          if (!options?.dryRun) ledger.set(id, { ...record, account, id });
        }
        return { added, updated: [], errors: [] };
      },
    }),
  );
  const execute = createExecutor(async (url) => (await app.inject(url)).json());
  const summary = () => execute('get_monthly_summary', { month: '2026-10' });
  const write = async (step: 'preview' | 'commit', accountId: string) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/import/' + step,
      payload: {
        accountId,
        records: [
          {
            date: '2026-10-12',
            amount: -1299,
            payee_name: 'Comercio privado',
            category: 'food',
            imported_id: 'personal-budget-manual:test-123',
          },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    return response.json().data.added;
  };
  expect(await write('preview', 'account-1')).toBe(1);
  expect(await summary()).toMatchObject({ expenseMinor: 0 });
  expect(await write('commit', 'account-1')).toBe(1);
  expect(await write('commit', 'account-1')).toBe(0);
  expect(await write('commit', 'foreign')).toBe(1);
  expect(await summary()).toMatchObject({ expenseMinor: 1299, unconvertedTransactionCount: 1 });
  const scope = await app.inject({
    method: 'PUT',
    url: '/api/v1/preferences/accounts',
    payload: { mode: 'selected', accountIds: ['account-1'] },
  });
  expect(scope.statusCode).toBe(200);
  const result = await summary();
  expect(result).toMatchObject({ expenseMinor: 1299, transactionCount: 1, unconvertedTransactionCount: 0 });
  expect(JSON.stringify(result)).not.toMatch(/account-1|Comercio privado|foreign/);
});
