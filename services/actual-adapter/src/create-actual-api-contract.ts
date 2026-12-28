import * as ActualApiNamespace from '@actual-app/api';
import { z } from 'zod';
import type { BudgetAllocation, BudgetMode } from '@personal-budget/finance-core';
import { assertPasswordAdministrator, assertPasswordMode, fetchLocalBootstrapStatus, FirstBudgetServerURL, type BootstrapStatusFetcher } from './first-budget-server-status.js';
import type { ActualApiContract, ActualRemoteBudgetRecord } from './actual-api-contract.js';

function normalizeRemoteInventory(value: unknown): readonly ActualRemoteBudgetRecord[] {
  return RemoteInventorySchema.parse(value);
}

const RemoteInventorySchema = z.array(z.object({
  fileId: z.string().uuid(),
  groupId: z.string().uuid(),
  name: z.string().min(1).max(100),
  // v26.12 sync-server serializes deleted via boolToInt despite the SDK type.
  deleted: z.union([z.boolean(), z.literal(0), z.literal(1)]).transform(value => value === true || value === 1),
  encryptKeyId: z.string().min(1).max(128).nullable(),
})).max(1000).superRefine((files, context) => {
  if (new Set(files.map(item => item.fileId)).size !== files.length ||
      new Set(files.map(item => item.groupId)).size !== files.length) {
    context.addIssue({ code: 'custom', message: 'Ambiguous remote budget inventory.' });
  }
});

const BudgetModeQueryResult = z.strictObject({
  data: z.array(z.strictObject({ id: z.literal('budgetType'), value: z.enum(['envelope', 'tracking']) })).max(1),
  dependencies: z.unknown().optional(),
});

async function readBudgetMode(namespace: typeof ActualApiNamespace): Promise<BudgetMode> {
  try {
    const result = await namespace.aqlQuery(namespace.q('preferences').filter({ id: 'budgetType' }).select(['id', 'value']).limit(2));
    const parsed = BudgetModeQueryResult.safeParse(result);
    // Actual 26.12 uses envelope if the preference row does not exist.
    return parsed.success ? (parsed.data.data[0]?.value ?? 'envelope') : 'unknown';
  } catch {
    return 'unknown';
  }
}

type BudgetAllocationRow = { readonly category: string; readonly amount: number };
type BudgetQueryResult = { readonly data?: readonly BudgetAllocationRow[] };

/**
 * Builds the official SDK-backed contract for the adapter.
 *
 * The optional getBudgetAllocations capability is implemented with Actual's AQL
 * query language and lives here, inside the adapter package, so no consumer
 * outside this boundary needs to know the provider's query dialect or the SDK
 * namespace. The injected namespace keeps the factory testable.
 */
export function createActualApiContract(
  namespace: typeof ActualApiNamespace = ActualApiNamespace,
  fetchStatus: BootstrapStatusFetcher = fetchLocalBootstrapStatus,
): ActualApiContract {
  // Module namespace exports are read-only own properties. Copy them to a plain
  // object before adding adapter capabilities, rather than inheriting their
  // descriptors through Object.create (which makes collisions non-writable).
  const api = { ...namespace } as unknown as ActualApiContract;
  api.hasReferences = async (kind, id) => {
    const result = z.object({ data: z.array(z.object({id: z.string()})) });
    const usage = await namespace.aqlQuery(namespace.q('transactions').filter({ [kind]: id }).options({ splits: 'all' }).select(['id']).limit(1));
    if (result.parse(usage).data.length) return true;
    if (kind === 'category') {
      for (const table of ['zero_budgets', 'reflect_budgets'] as const) {
        const budgets = await namespace.aqlQuery(namespace.q(table).filter({ category: id }).select(['id']).limit(1));
        if (result.parse(budgets).data.length) return true;
      }
    }
    return JSON.stringify(await namespace.getRules()).includes(id) || JSON.stringify(await namespace.getSchedules()).includes(id);
  };
  // The public account projection drops the link. Inspect the same pinned
  // session's read-only handler and fail closed on partial connection data.
  api.bankConnection = async id => {
    if (!session) throw new Error('SDK session unavailable.');
    const rows = await session.send('accounts-get', undefined);
    const [row] = z.array(z.object({
      id: z.literal(id), bank: z.string().nullable(), bankId: z.string().nullable(),
      account_id: z.string().nullable(), account_sync_source: z.string().nullable(),
      last_sync: z.string().nullable(), bank_sync_status: z.string().nullable(),
    })).length(1).parse(rows.filter(item => item.id === id));
    if (row && row.bank === null && row.bankId === null && row.account_id === null && row.account_sync_source === null) return null;
    if (!row?.bank || !row.bankId || !row.account_id || !row.account_sync_source) throw new Error('Incomplete bank connection.');
    return { source: row.account_sync_source, account: JSON.stringify([row.bank, row.bankId, row.account_id]), lastSync: row.last_sync, status: row.bank_sync_status };
  };
  api.changeTransferPayee = (id, payee) => namespace.updateTransaction(id, { payee });
  api.moveEntry = (id, account) => namespace.updateTransaction(id, { account });
  let session: Awaited<ReturnType<typeof namespace.init>> | undefined;
  let localPasswordSession = false;
  api.init = async config => {
    localPasswordSession = false;
    session = await namespace.init(config);
    localPasswordSession = config.serverURL === FirstBudgetServerURL && Boolean(config.password);
  };
  api.shutdown = async () => {
    try { await namespace.shutdown(); }
    finally { session = undefined; localPasswordSession = false; }
  };
  // The pinned SDK shutdown() starts a full sync before closing. For the
  // first-budget probe, first close/unload the budget (which drains existing
  // work); shutdown then sees no current budget and cannot start its sync.
  // Never call ordinary shutdown if close was not verified.
  api.shutdownWithoutBudgetSync = async () => {
    if (!session || await session.send('close-budget', undefined) !== 'ok') throw new Error('Actual budget unload could not be verified.');
    await api.shutdown();
  };
  // The remote listing covers all nondeleted files only for an authenticated
  // administrator. Do not equate an accessible-empty shared inventory to empty server.
  api.verifySingleUserServer = async () => {
    if (!session || !localPasswordSession) throw new Error('Canonical password session required.');
    await assertPasswordMode(fetchStatus);
    assertPasswordAdministrator(await session.send('subscribe-get-user', undefined));
  };
  // getBudgets() merges remote errors/null into an empty list. This single,
  // typed read-only session handler preserves positive inventory verification.
  api.getRemoteBudgets = async () => {
    if (!session) throw new Error('Actual session is not initialized.');
    return normalizeRemoteInventory(await session.send('get-remote-files', undefined));
  };
  const readMonth = api.getBudgetMonth;
  if (typeof readMonth === 'function') {
    // The adapter runs this entire read in its operation queue, after syncing.
    api.getBudgetMonth = async month => {
      const before = await readBudgetMode(namespace);
      const budget = await readMonth(month);
      const after = await readBudgetMode(namespace);
      return { ...budget, budgetMode: before === after ? before : 'unknown' };
    };
  }
  api.getBudgetAllocations = async (month: string): Promise<readonly BudgetAllocation[]> => {
    const monthId = Number(month.replace('-', ''));
    const [zeroBudgetRaw, trackingBudgetRaw] = await Promise.all([
      namespace.aqlQuery(namespace.q('zero_budgets').filter({ month: monthId }).select(['category', 'amount'])),
      namespace.aqlQuery(namespace.q('reflect_budgets').filter({ month: monthId }).select(['category', 'amount'])),
    ]);
    const rows = [
      ...((zeroBudgetRaw as BudgetQueryResult).data ?? []),
      ...((trackingBudgetRaw as BudgetQueryResult).data ?? []),
    ];
    return rows.map((row) => ({ categoryId: row.category, amountMinor: row.amount }));
  };
  return api;
}
