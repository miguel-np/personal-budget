import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ZodError } from 'zod';
import type { ActualApiContract, ActualBudgetFileRecord, ActualRemoteBudgetRecord } from '../services/actual-adapter/src/index.js';
import { firstBudgetIntentState } from '../services/api/src/first-budget-intent.js';

type Stage = 'init' | 'server-mode' | 'local-inventory' | 'remote-inventory' | 'run-import' | 'currency-write' |
  'sync' | 'currency' | 'accounts' | 'transactions' | 'categories' | 'download' | 'unload';
type Evidence = Readonly<Record<string, boolean | number>>;
type Event = { readonly stage: Stage; readonly outcome: 'started' | 'passed' | 'failed'; readonly evidence?: Evidence };

const boundedCount = (length: number): number => Math.min(length, 1001);

function inventoryEvidence(
  all: readonly ActualBudgetFileRecord[], remote: readonly ActualRemoteBudgetRecord[], name: string,
): Evidence {
  const local = all.filter(item => item.state !== 'remote');
  const echoes = all.filter(item => item.state === 'remote');
  const saved = local[0];
  const echo = echoes[0];
  const row = remote[0];
  return {
    localCount: boundedCount(local.length), echoCount: boundedCount(echoes.length), remoteCount: boundedCount(remote.length),
    localIdPresent: Boolean(saved?.id), localNameMatches: saved?.name === name,
    remoteNameMatches: row?.name === name, echoNameMatches: echo?.name === name,
    localCloudMatches: Boolean(row && saved?.cloudFileId === row.fileId),
    localGroupMatches: Boolean(row && saved?.groupId === row.groupId),
    echoCloudMatches: Boolean(row && echo?.cloudFileId === row.fileId),
    echoGroupMatches: Boolean(row && echo?.groupId === row.groupId),
    remoteNotDeleted: row?.deleted === false, remoteUnencrypted: row !== undefined && !row.encryptKeyId,
  };
}

function rejectionEvidence(error: unknown): Evidence {
  if (!(error instanceof ZodError)) return { schemaFailure: false };
  const invalid = (field: string) => error.issues.some(issue => issue.path.includes(field));
  return {
    schemaFailure: true, issueCount: boundedCount(error.issues.length),
    invalidFileId: invalid('fileId'), invalidGroupId: invalid('groupId'), invalidName: invalid('name'),
    invalidDeletion: invalid('deleted'), invalidEncryption: invalid('encryptKeyId'),
    rootIssue: error.issues.some(issue => issue.path.length === 0),
    invalidBootstrap: invalid('bootstrapped'), invalidLoginMethod: invalid('loginMethod'),
    invalidMultiuser: invalid('multiuser'), invalidMethods: invalid('availableLoginMethods'),
    invalidMethodActive: invalid('active'), invalidOffline: invalid('offline'),
    invalidTokenExpiry: invalid('tokenExpired'), invalidPermission: invalid('permission'), invalidUser: invalid('userId'),
  };
}

/** Internal observer for the already-guarded synthetic fixture, never for a normal API session. */
export function firstBudgetAcceptanceDiagnostics(name: string, currency: string) {
  const events: Event[] = [];
  function record(event: Event): void {
    if (events.length === 64) events.shift();
    events.push(event);
  }

  function observeCall<A extends unknown[], R>(
    stage: Stage, action: (...args: A) => Promise<R>, evidence?: (result: R) => Evidence,
  ): (...args: A) => Promise<R> {
    return async (...args) => {
      record({ stage, outcome: 'started' });
      try {
        const result = await action(...args);
        let facts: Evidence = {};
        try { if (evidence) facts = evidence(result); }
        catch { facts = { diagnosticUnavailable: true }; }
        record({ stage, outcome: 'passed', evidence: facts });
        return result;
      } catch (error) {
        record({ stage, outcome: 'failed', evidence: rejectionEvidence(error) });
        throw error;
      }
    };
  }

  function observe(api: ActualApiContract): ActualApiContract {
    let lastInventory: readonly ActualBudgetFileRecord[] = [];
    api.init = observeCall('init', api.init);
    if (api.verifySingleUserServer) api.verifySingleUserServer = observeCall('server-mode', api.verifySingleUserServer);
    if (api.getBudgets) api.getBudgets = observeCall('local-inventory', api.getBudgets, rows => {
      lastInventory = rows;
      return { totalCount: boundedCount(rows.length) };
    });
    if (api.getRemoteBudgets) api.getRemoteBudgets = observeCall('remote-inventory', api.getRemoteBudgets, rows => inventoryEvidence(lastInventory, rows, name));
    if (api.runImport) api.runImport = observeCall('run-import', api.runImport);
    if (api.setPreference) api.setPreference = observeCall('currency-write', api.setPreference);
    api.sync = observeCall('sync', api.sync);
    if (api.getPreferences) api.getPreferences = observeCall('currency', api.getPreferences, prefs => ({ matches: prefs.defaultCurrencyCode === currency }));
    api.getAccounts = observeCall('accounts', api.getAccounts, accounts => ({ count: boundedCount(accounts.length) }));
    if (api.aqlQuery) api.aqlQuery = observeCall('transactions', api.aqlQuery, result => ({ array: Array.isArray(result.data), count: Array.isArray(result.data) ? boundedCount(result.data.length) : 0 }));
    api.getCategories = observeCall('categories', api.getCategories, categories => ({
      count: boundedCount(categories.length), allIncome: categories.every(item => item.is_income === true),
      idsPresent: categories.every(item => Boolean(item.id)), groupsPresent: categories.every(item => Boolean(item.group_id)),
      distinctIds: boundedCount(new Set(categories.map(item => item.id)).size),
      distinctGroups: boundedCount(new Set(categories.map(item => item.group_id)).size),
      expectedNames: categories.map(item => item.name).sort().join('|') === 'Income|Starting Balances',
    }));
    api.downloadBudget = observeCall('download', api.downloadBudget);
    if (api.shutdownWithoutBudgetSync) api.shutdownWithoutBudgetSync = observeCall('unload', api.shutdownWithoutBudgetSync);
    return api;
  }

  return { observe, snapshot: () => [...events] };
}

/** Read only known, guarded synthetic fixture metadata; never output marker contents. */
export async function syntheticFirstBudgetIntentEvidence(stateDirectory: string) {
  const status = await firstBudgetIntentState(stateDirectory);
  const marker = join(stateDirectory, '.first-budget-creation.json');
  try {
    const info = await lstat(marker);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 2048) return { status, remoteRecorded: false, keyRecorded: false };
    const value = JSON.parse(await readFile(marker, 'utf8')) as { verifiedRemote?: unknown; budgetKey?: unknown };
    return { status, remoteRecorded: Boolean(value.verifiedRemote), keyRecorded: Boolean(value.budgetKey) };
  } catch {
    return { status, remoteRecorded: false, keyRecorded: false };
  }
}
