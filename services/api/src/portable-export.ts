import type { BudgetCategory, BudgetRepository } from '@personal-budget/finance-core';
import { effectiveBudgetCategoryHidden } from './budget-category-presentation.js';
import { z } from 'zod';
import { readAccountScope, resolveAccountScope } from './account-scope.js';
import { readAppPreferences } from './app-preferences.js';
import type { AppConfig } from './config.js';
import { readCurrencyPreferences } from './currency-preferences.js';
import { readDocumentFile, readDocumentIndex } from './documents-store.js';
import { readFinancialActionState } from './financial-actions-store.js';
import { readPeriodicReviewState } from './periodic-review-store.js';
import { readPlanningData } from './planning-store.js';
import { readWealthData } from './wealth-store.js';

export const ExportDatasetSchema = z.enum(['planning', 'preferences', 'financial-actions', 'periodic-reviews', 'wealth', 'documents', 'budgets']);
export type ExportDataset = z.infer<typeof ExportDatasetSchema>;

export class PortableExportTooLargeError extends Error {}

interface ManifestEntry {
  id: string;
  schemaVersion: number;
  source: string;
  recordCount: number;
  included: boolean;
  limitations: string[];
}
interface CollectedDataset {
  readonly manifest: ManifestEntry;
  readonly value?: unknown;
}
interface ExportDeps {
  readonly directory: string;
  readonly budgetCurrency: AppConfig['budgetCurrency'];
  readonly repository: BudgetRepository;
}
interface ExportQuery {
  readonly budgetMonths?: string | undefined;
  readonly includeDocumentFiles: 'true' | 'false';
}

interface BudgetCategoryRow {
  readonly id: string; readonly name: string; readonly budgeted?: number | null; readonly spent?: number | null;
  readonly balance?: number | null; readonly hidden?: boolean; readonly carryover?: boolean | null;
}
interface BudgetGroupRow {
  readonly id: string; readonly name: string; readonly is_income?: boolean; readonly hidden?: boolean;
  readonly categories?: readonly BudgetCategoryRow[];
}
interface BudgetMonthRow {
  readonly month: string; readonly totalBudgeted?: number | null; readonly totalSpent?: number | null;
  readonly totalBalance?: number | null; readonly totalIncome?: number | null; readonly incomeAvailable?: number | null;
  readonly toBudget?: number | null; readonly categoryGroups: readonly BudgetGroupRow[];
}
type BudgetExportRepository = BudgetRepository & {
  getBudgetMonth?: (month: string) => Promise<BudgetMonthRow>;
  getBudgetAllocations?: (month: string) => Promise<readonly { readonly categoryId: string; readonly amountMinor: number }[]>;
};

const MAX_DOCUMENT_EXPORT_BYTES = 20 * 1024 * 1024;

function today(): string { return new Date().toISOString().slice(0, 10); }

function requestedBudgetMonthList(query: ExportQuery): string[] {
  return query.budgetMonths?.split(',').map((item) => item.trim()).filter(Boolean) ?? [today().slice(0, 7)];
}

function local(id: string, value: unknown, recordCount: number, limitations: string[] = [], source = 'personal-budget'): CollectedDataset {
  return { manifest: { id, schemaVersion: 1, source, recordCount, included: true, limitations }, value };
}

async function collectPreferences(deps: ExportDeps): Promise<CollectedDataset> {
  const [app, accountScope, currency] = await Promise.all([
    readAppPreferences(deps.directory), readAccountScope(deps.directory), readCurrencyPreferences(deps.directory, deps.budgetCurrency),
  ]);
  const value = { app, accountScope, currency };
  return local('preferences', value, Object.keys(value).length, ['No incluye secretos ni credenciales.']);
}

async function collectFinancialActions(directory: string): Promise<CollectedDataset> {
  const value = await readFinancialActionState(directory);
  const count = value.budgetAlerts.rules.length + value.budgetAlerts.events.length + value.budgetImprovements.categories.length +
    value.budgetImprovements.decisions.length + value.budgetImprovements.scenarios.length;
  return local('financial-actions', value, count);
}

async function collectDocuments(directory: string, query: ExportQuery): Promise<CollectedDataset> {
  const index = await readDocumentIndex(directory);
  const includeFiles = query.includeDocumentFiles === 'true';
  const files: Array<{ documentId: string; fileName: string; mediaType: string; base64: string }> = [];
  let total = 0;
  for (const record of includeFiles ? index.documents : []) {
    const contents = await readDocumentFile(directory, record);
    total += contents.length;
    if (total > MAX_DOCUMENT_EXPORT_BYTES) throw new PortableExportTooLargeError();
    files.push({ documentId: record.id, fileName: record.fileName, mediaType: record.mediaType, base64: contents.toString('base64') });
  }
  return local(
    'documents', { metadata: index, ...(includeFiles ? { files } : {}) }, index.documents.length,
    includeFiles ? [] : ['Se exportan los metadatos y vínculos; el contenido binario de los justificantes queda fuera.'],
    'personal-budget-local-files',
  );
}

function absoluteOrNull(value: number | null | undefined): number | null {
  return value === undefined || value === null ? null : Math.abs(value);
}

function budgetCategoryState(explicit: number | undefined, allocationsKnown: boolean): string {
  if (!allocationsKnown) return 'allocation-detail-unavailable';
  if (explicit === undefined) return 'unbudgeted';
  return explicit === 0 ? 'zero' : 'budgeted';
}

function snapshotBudgetMonth(
  budget: BudgetMonthRow,
  allocations: readonly { readonly categoryId: string; readonly amountMinor: number }[] | null,
  categoriesById: ReadonlyMap<string, BudgetCategory>,
) {
  const allocationByCategory = new Map((allocations ?? []).map((item) => [item.categoryId, item.amountMinor]));
  let recordCount = 0;
  const groups = budget.categoryGroups.map((group) => ({
    id: group.id, name: group.name, isIncome: group.is_income ?? false,
    categories: (group.categories ?? []).map((category) => {
      recordCount += 1;
      const explicit = allocationByCategory.get(category.id);
      return {
        id: category.id, name: categoriesById.get(category.id)?.name ?? category.name,
        budgetedMinor: allocations !== null ? (explicit ?? 0) : (category.budgeted ?? null),
        spentMinor: absoluteOrNull(category.spent),
        availableMinor: category.balance ?? null,
        hidden: effectiveBudgetCategoryHidden(category, group),
        categoryGroup: group.name, state: budgetCategoryState(explicit, allocations !== null),
      };
    }),
  }));
  const snapshot = {
    month: budget.month,
    totals: {
      totalBudgetedMinor: budget.totalBudgeted ?? null, totalSpentMinor: absoluteOrNull(budget.totalSpent),
      totalBalanceMinor: budget.totalBalance ?? null, totalIncomeMinor: budget.totalIncome ?? null,
      incomeAvailableMinor: budget.incomeAvailable ?? null, toBudgetMinor: budget.toBudget ?? null,
    },
    groups,
    source: 'actual-budget-api',
  };
  return { snapshot, recordCount };
}

async function collectBudgets(deps: ExportDeps, query: ExportQuery): Promise<CollectedDataset> {
  const requestedMonths = [...new Set(z.array(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)).min(1).max(12).parse(requestedBudgetMonthList(query)))];
  const budgetRepository = deps.repository as BudgetExportRepository;
  const { getBudgetMonth, getBudgetAllocations } = budgetRepository;
  if (typeof getBudgetMonth !== 'function') {
    return {
      manifest: {
        id: 'budgets', schemaVersion: 1, source: 'actual-budget-api', recordCount: 0, included: false,
        limitations: ['El adaptador conectado no expone la consulta mensual de presupuestos; no se ha generado un conjunto vacío engañoso.'],
      },
    };
  }
  const categoriesById = new Map((await deps.repository.listCategories()).map((category) => [category.id, category]));
  const snapshots = [];
  let recordCount = 0;
  let explicitAllocationAvailable = true;
  for (const month of requestedMonths) {
    const [budget, allocations] = await Promise.all([
      getBudgetMonth.call(budgetRepository, month),
      typeof getBudgetAllocations === 'function' ? getBudgetAllocations.call(budgetRepository, month) : Promise.resolve(null),
    ]);
    if (allocations === null) explicitAllocationAvailable = false;
    const monthSnapshot = snapshotBudgetMonth(budget, allocations, categoriesById);
    snapshots.push(monthSnapshot.snapshot);
    recordCount += monthSnapshot.recordCount;
  }
  return local(
    'budgets', { months: snapshots }, recordCount,
    explicitAllocationAvailable ? [] : ['El adaptador no expone asignaciones de presupuesto explícitas; no se puede distinguir un cero guardado de una categoría sin asignación.'],
    'actual-budget-api',
  );
}

async function collectDataset(dataset: ExportDataset, deps: ExportDeps, query: ExportQuery): Promise<CollectedDataset> {
  const { directory } = deps;
  switch (dataset) {
    case 'planning': {
      const value = await readPlanningData(directory);
      return local(dataset, value, value.goals.length + value.commitments.length + value.debts.length);
    }
    case 'preferences': return collectPreferences(deps);
    case 'financial-actions': return collectFinancialActions(directory);
    case 'periodic-reviews': {
      const value = await readPeriodicReviewState(directory);
      return local(dataset, value, value.reviews.length);
    }
    case 'wealth': {
      const value = await readWealthData(directory);
      return local(dataset, value, value.assets.length + value.accountClassifications.length, [], 'personal-budget-manual-valuations');
    }
    case 'budgets': return collectBudgets(deps, query);
    case 'documents': return collectDocuments(directory, query);
  }
}

async function resolveAccountCount(deps: ExportDeps, scope: Awaited<ReturnType<typeof readAccountScope>>) {
  try {
    const accounts = await deps.repository.listAccounts();
    return { accountCount: resolveAccountScope(accounts, scope).accounts.length, warning: null };
  } catch {
    return {
      accountCount: null,
      warning: 'Se han exportado los conjuntos seleccionados. No se pudo verificar el número de cuentas del presupuesto.',
    };
  }
}

export async function buildPortableExport(datasets: readonly ExportDataset[], deps: ExportDeps, query: ExportQuery) {
  const data: Record<string, unknown> = {};
  const manifest: ManifestEntry[] = [];
  for (const dataset of datasets) {
    const collected = await collectDataset(dataset, deps, query);
    manifest.push(collected.manifest);
    if (collected.manifest.included) data[dataset] = collected.value;
  }
  const [currency, scope] = await Promise.all([
    readCurrencyPreferences(deps.directory, deps.budgetCurrency), readAccountScope(deps.directory),
  ]);
  const { accountCount, warning } = await resolveAccountCount(deps, scope);
  return {
    format: 'personal-budget-portable-export',
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    context: {
      asOfDate: today(), currency: currency.displayCurrency,
      accountScope: { mode: scope.mode, accountCount },
      budgetMonths: datasets.includes('budgets') ? requestedBudgetMonthList(query) : [],
    },
    manifest,
    data,
    warnings: [...manifest.flatMap((entry) => entry.limitations), ...(warning ? [warning] : [])],
    exclusions: [
      'Budget transactions and financial reports: export them using the existing Movements and Reports export flows.',
      'Secrets, credentials, encryption keys, environment variables, logs and private filesystem paths are never included.',
      'This human-readable snapshot is not a restorable backup and does not replace the encrypted backup/restore workflow.',
      'Saved hypothetical scenarios retain their own planning provenance and are separate from recorded transactions.',
    ],
  };
}
