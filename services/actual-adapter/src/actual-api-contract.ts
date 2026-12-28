import type * as ActualSdk from '@actual-app/api';
import type { reopenAccount, updateAccount, createCategoryGroup, updateCategoryGroup, createCategory, updateCategory, getCategoryGroups } from '@actual-app/api';
import type {
  BudgetAccount, BudgetAllocation, BudgetCategory, BudgetMonthRecord,
  BudgetTransaction, ImportRecord, ImportResult, TransactionStructureUpdate,
} from '@personal-budget/finance-core';

/** Structural subset of Actual's official AQL query builder used for bounded id lookups. */
export interface ActualAqlQuery {
  filter(expression: Readonly<Record<string, unknown>>): ActualAqlQuery;
  select(fields: readonly string[]): ActualAqlQuery;
  limit(count: number): ActualAqlQuery;
}

export interface ActualAqlResult {
  readonly data: readonly BudgetTransaction[];
}

/** SDK-facing raw records: these shapes stay inside the adapter boundary. */
export interface ActualAccountRecord {
  readonly id: string;
  readonly name: string;
  readonly closed?: boolean;
  readonly offbudget?: boolean;
  readonly balance_current?: number | null;
  readonly account_group_id?: string | null;
  readonly currency?: string | null;
  readonly currency_code?: string | null;
}

export interface ActualPayeeRecord {
  readonly id?: string;
  readonly name: string;
  readonly transfer_acct?: string | null;
}

export interface ActualCategoryRecord {
  readonly id: string;
  readonly name: string;
  readonly group_id: string;
  readonly hidden?: boolean;
  readonly is_income?: boolean;
}

export interface ActualBudgetFileRecord {
  readonly name: string;
  readonly cloudFileId?: string;
  readonly groupId?: string;
  readonly state?: string;
  readonly id?: string;
  readonly encryptKeyId?: string | null;
}

/** Narrow, normalized remote inventory from the pinned SDK session handle. */
export interface ActualRemoteBudgetRecord {
  readonly fileId: string;
  readonly groupId: string;
  readonly name: string;
  readonly deleted: boolean;
  readonly encryptKeyId?: string | null;
}

export interface ActualSyncedPreferencesRecord {
  readonly defaultCurrencyCode?: string;
}

export interface ActualServerVersionRecord {
  readonly version?: string;
  readonly error?: string;
}

type ManagementApi = Partial<Pick<typeof ActualSdk,
  'deletePayee' | 'deleteCategory' | 'deleteCategoryGroup' | 'deleteAccountGroup' | 'getNote' |
  'runBankSync' | 'createRule' | 'getRules' | 'deleteRule' | 'createSchedule' | 'getSchedules' | 'deleteSchedule' |
  'holdBudgetForNextMonth' | 'resetBudgetHold' | 'applyCategoryTemplate' | 'getCategoryTemplateAmount' |
  'closeAccount' | 'mergeTransactions' | 'createPayee' | 'updatePayee' | 'mergePayees' |
  'getAccountGroups' | 'createAccountGroup' | 'updateAccountGroup' | 'setBudgetCarryover'>>;
export interface ActualApiContract extends ManagementApi {
  deleteTransaction?(id: string): Promise<unknown>;
  hasReferences?(kind: 'payee' | 'category', id: string): Promise<boolean>;
  bankConnection?(id: string): Promise<{ source: string; account: string; lastSync: string | null; status: string | null } | null>;
  changeTransferPayee?(id: string, payee: string): Promise<unknown>;
  moveEntry?(id: string, account: string): Promise<unknown>;
  init(config: { readonly dataDir: string; readonly serverURL: string; readonly password?: string }): Promise<void>;
  downloadBudget(budgetId: string): Promise<void>;
  loadBudget?(localId: string): Promise<void>;
  sync(): Promise<void>;
  getBudgets?(): Promise<readonly ActualBudgetFileRecord[]>;
  verifySingleUserServer?(): Promise<void>;
  getRemoteBudgets?(): Promise<readonly ActualRemoteBudgetRecord[]>;
  runImport?(name: string, callback: () => Promise<void>): Promise<void>;
  setPreference?(id: 'defaultCurrencyCode', currency: string): Promise<void>;
  getPreferences?(): Promise<ActualSyncedPreferencesRecord>;
  getServerVersion?(): Promise<ActualServerVersionRecord>;
  shutdown(): Promise<void>;
  shutdownWithoutBudgetSync?(): Promise<void>;
  getAccounts(): Promise<readonly ActualAccountRecord[]>;
  getAccountBalance?(id: string, cutoff?: Date): Promise<number>;
  updateAccount?: typeof updateAccount;
  reopenAccount?: typeof reopenAccount;
  createAccount?(account: { readonly name: string; readonly offbudget: boolean }, initialBalance: number): Promise<string>;
  getCategories(): Promise<readonly ActualCategoryRecord[]>;
  getCategoryGroups?: typeof getCategoryGroups;
  createCategoryGroup?: typeof createCategoryGroup;
  updateCategoryGroup?: typeof updateCategoryGroup;
  createCategory?: typeof createCategory;
  updateCategory?: typeof updateCategory;
  getPayees?(): Promise<readonly ActualPayeeRecord[]>;
  getBudgetMonth?(month: string): Promise<BudgetMonthRecord>;
  getBudgetAllocations?(month: string): Promise<readonly BudgetAllocation[]>;
  setBudgetAmount?(month: string, categoryId: string, amount: number): Promise<null>;
  updateTransaction?(transactionId: string, fields: TransactionStructureUpdate): Promise<unknown>;
  getTransactions(accountId: string, startDate: string, endDate: string): Promise<readonly BudgetTransaction[]>;
  q?(table: 'transactions'): ActualAqlQuery;
  aqlQuery?(query: ActualAqlQuery): Promise<ActualAqlResult>;
  importTransactions(
    accountId: string,
    transactions: readonly ImportRecord[],
    options?: {
      readonly defaultCleared?: boolean;
      readonly dryRun?: boolean;
      readonly reimportDeleted?: boolean;
      readonly payeeNameNormalization?: 'title-case' | 'original';
    },
  ): Promise<ImportResult>;
}

export interface ActualAdapterConfig {
  readonly serverURL: string;
  readonly password?: string;
  readonly dataDir: string;
  readonly budgetId?: string;
}

export function mapActualAccount(account: ActualAccountRecord, ledgerBalance: number | null = null): BudgetAccount {
  return {
    id: account.id,
    name: account.name,
    currencyCode: account.currency !== undefined ? account.currency : account.currency_code ?? null,
    closed: account.closed ?? false,
    offBudget: account.offbudget ?? false,
    currentBalanceMinor: ledgerBalance,
  };
}

export function mapActualCategory(category: ActualCategoryRecord): BudgetCategory {
  return {
    id: category.id,
    name: category.name,
    groupId: category.group_id,
    isIncome: category.is_income ?? false,
  };
}
