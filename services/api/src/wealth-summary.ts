import { convertAmountMinor, normalizeCurrencyCode } from '@personal-budget/finance-core';
import type { BudgetAccount } from '@personal-budget/finance-core';
import type { AccountScopePreference } from './account-scope.js';
import { resolveAccountScope } from './account-scope.js';
import type { CurrencyPreferences } from './currency-preferences.js';
import type { ExternalAsset, WealthData, WealthKind } from './wealth-store.js';

function isLiability(kind: WealthKind): boolean {
  return kind === 'loan' || kind === 'mortgage' || kind === 'other_liability';
}
function latestValuation(asset: ExternalAsset) {
  return [...asset.valuations].sort((a, b) => b.valuedAt.localeCompare(a.valuedAt) || b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}
function dayAge(from: string, to: string): number {
  return Math.floor((Date.parse(to + 'T00:00:00.000Z') - Date.parse(from + 'T00:00:00.000Z')) / 86_400_000);
}
function accountCurrency(account: BudgetAccount, overrides: Readonly<Record<string, string>>): string | null {
  return normalizeCurrencyCode(account.currencyCode) ?? normalizeCurrencyCode(overrides[account.id]);
}
function isFreshValuation(valuedAt: string, todayDate: string, staleAfterDays: number): boolean {
  const age = dayAge(valuedAt, todayDate);
  return age >= 0 && age <= staleAfterDays;
}

export interface WealthSummaryInput {
  readonly wealth: WealthData;
  readonly accounts: readonly BudgetAccount[];
  readonly preferences: CurrencyPreferences;
  readonly scopePreference: AccountScopePreference;
  readonly todayDate: string;
}

interface Totals {
  complete: boolean;
  assetsMinor: number;
  liabilitiesMinor: number;
  netMinor: number;
}
interface ActualTotals extends Totals {
  readonly unclassifiedAccountIds: string[];
  readonly unconvertibleAccountIds: string[];
}
interface ExternalTotals extends Totals {
  readonly staleAssets: string[];
  readonly missingValuations: string[];
  readonly excludedAsDuplicates: string[];
}

function sumActualAccounts(input: WealthSummaryInput, includedAccounts: readonly BudgetAccount[]): ActualTotals {
  const { wealth, preferences, todayDate } = input;
  const classifications = new Map(wealth.accountClassifications.map((item) => [item.accountId, item.classification]));
  const totals: ActualTotals = {
    complete: true, assetsMinor: 0, liabilitiesMinor: 0, netMinor: 0, unclassifiedAccountIds: [], unconvertibleAccountIds: [],
  };
  for (const account of includedAccounts) {
    const classification = classifications.get(account.id);
    if (!classification) { totals.complete = false; totals.unclassifiedAccountIds.push(account.id); continue; }
    const conversion = account.currentBalanceMinor === null ? null : convertAmountMinor(
      account.currentBalanceMinor, accountCurrency(account, preferences.accountCurrencyOverrides),
      preferences.displayCurrency, todayDate, preferences.exchangeRates,
    );
    if (conversion === null || conversion.amountMinor === null) { totals.complete = false; totals.unconvertibleAccountIds.push(account.id); continue; }
    totals.netMinor += classification === 'liability' ? -Math.abs(conversion.amountMinor) : conversion.amountMinor;
    if (classification === 'liability') totals.liabilitiesMinor += Math.abs(conversion.amountMinor);
    else totals.assetsMinor += conversion.amountMinor;
  }
  return totals;
}

function sumExternalItems(input: WealthSummaryInput, externalItems: readonly ExternalAsset[]): ExternalTotals {
  const { wealth, preferences, todayDate } = input;
  const totals: ExternalTotals = {
    complete: true, assetsMinor: 0, liabilitiesMinor: 0, netMinor: 0, staleAssets: [], missingValuations: [], excludedAsDuplicates: [],
  };
  for (const item of externalItems) {
    if (!item.includeInNetWorth || item.actualAccountId) { totals.excludedAsDuplicates.push(item.id); continue; }
    const valuation = latestValuation(item);
    if (!valuation) { totals.complete = false; totals.missingValuations.push(item.id); continue; }
    const conversion = isFreshValuation(valuation.valuedAt, todayDate, wealth.settings.staleAfterDays)
      ? convertAmountMinor(valuation.amountMinor, valuation.currency, preferences.displayCurrency, valuation.valuedAt, preferences.exchangeRates)
      : null;
    if (conversion === null || conversion.amountMinor === null) { totals.complete = false; totals.staleAssets.push(item.id); continue; }
    totals.netMinor += isLiability(item.kind) ? -Math.abs(conversion.amountMinor) : conversion.amountMinor;
    if (isLiability(item.kind)) totals.liabilitiesMinor += conversion.amountMinor;
    else totals.assetsMinor += conversion.amountMinor;
  }
  return totals;
}

function sumCashLikeExternal(input: WealthSummaryInput, externalItems: readonly ExternalAsset[]): number {
  const { wealth, preferences, todayDate } = input;
  return externalItems
    .filter((item) => item.kind === 'cash_external' && item.includeInNetWorth && !item.actualAccountId)
    .reduce((sum, item) => {
      const value = latestValuation(item);
      if (!value || !isFreshValuation(value.valuedAt, todayDate, wealth.settings.staleAfterDays)) return sum;
      const conversion = convertAmountMinor(value.amountMinor, value.currency, preferences.displayCurrency, value.valuedAt, preferences.exchangeRates);
      return conversion.amountMinor === null ? sum : sum + conversion.amountMinor;
    }, 0);
}

function buildWealthWarnings(
  actual: ActualTotals, external: ExternalTotals, includedAccountCount: number, overflow: boolean,
): string[] {
  const warnings: string[] = [];
  if (overflow) warnings.push('El total excede el rango entero seguro; no se publica una cifra consolidada.');
  if (actual.unclassifiedAccountIds.length) warnings.push('Hay ' + actual.unclassifiedAccountIds.length + ' cuenta(s) de Actual sin clasificación explícita de activo/pasivo.');
  if (actual.unconvertibleAccountIds.length) warnings.push('Hay ' + actual.unconvertibleAccountIds.length + ' cuenta(s) con saldo o conversión no disponible.');
  if (external.staleAssets.length) warnings.push('Hay ' + external.staleAssets.length + ' elemento(s) externo(s) sin valoración reciente o conversión fechada válida.');
  if (external.missingValuations.length) warnings.push('Hay ' + external.missingValuations.length + ' elemento(s) externo(s) sin valoración.');
  if (external.excludedAsDuplicates.length) warnings.push('Se excluyen ' + external.excludedAsDuplicates.length + ' elemento(s) ya representado(s) por cuentas de Actual o excluidos expresamente.');
  if (includedAccountCount === 0) warnings.push('No hay cuentas dentro del ámbito patrimonial seleccionado.');
  return warnings;
}

export function buildWealthSummary(input: WealthSummaryInput) {
  const { wealth, accounts, preferences, scopePreference, todayDate } = input;
  const scopedAccountIds = new Set(resolveAccountScope(accounts, scopePreference).accounts.map((account) => account.id));
  const includedAccounts = accounts.filter((account) => scopedAccountIds.has(account.id) && (wealth.settings.includeOffBudgetAccounts || !account.offBudget));
  const externalItems = wealth.assets.filter((item) => item.status === 'active');
  const actual = sumActualAccounts(input, includedAccounts);
  const external = sumExternalItems(input, externalItems);
  const totalMinor = actual.netMinor + external.netMinor;
  const safe = [actual.netMinor, external.netMinor, totalMinor, actual.assetsMinor, actual.liabilitiesMinor, external.assetsMinor, external.liabilitiesMinor]
    .every(Number.isSafeInteger);
  const actualComplete = includedAccounts.length > 0 && actual.complete
    && [actual.netMinor, actual.assetsMinor, actual.liabilitiesMinor].every(Number.isSafeInteger);
  const complete = (includedAccounts.length > 0 || externalItems.some((item) => item.includeInNetWorth && !item.actualAccountId))
    && actual.complete && external.complete && safe;
  return {
    asOfDate: todayDate, currency: preferences.displayCurrency, status: complete ? 'available' : 'incomplete',
    netWorthMinor: complete && Number.isSafeInteger(totalMinor) ? totalMinor : null,
    actual: { netWorthMinor: actualComplete ? actual.netMinor : null, assetsMinor: actual.assetsMinor, liabilitiesMinor: actual.liabilitiesMinor, accountCount: includedAccounts.length },
    external: { netWorthMinor: Number.isSafeInteger(external.netMinor) ? external.netMinor : null, assetsMinor: external.assetsMinor, liabilitiesMinor: external.liabilitiesMinor, itemCount: externalItems.length },
    liquidity: { cashLikeExternalMinor: sumCashLikeExternal(input, externalItems) },
    coverage: {
      includedActualAccounts: includedAccounts.length, unclassifiedAccountIds: actual.unclassifiedAccountIds,
      unconvertibleAccountIds: actual.unconvertibleAccountIds, staleAssetIds: external.staleAssets,
      missingValuationIds: external.missingValuations, excludedDuplicateOrOptOutIds: external.excludedAsDuplicates,
    },
    settings: wealth.settings,
    warnings: buildWealthWarnings(actual, external, includedAccounts.length, !safe),
  };
}
