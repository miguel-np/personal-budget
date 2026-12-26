import { convertAmountMinor, normalizeCurrencyCode, type BudgetTransaction } from '@personal-budget/finance-core';
import type { CurrencyPreferences } from './currency-preferences.js';

export function convertTransactionsForAnalysis(
  transactions: readonly BudgetTransaction[],
  preferences: CurrencyPreferences,
): { readonly transactions: readonly BudgetTransaction[]; readonly warnings: readonly string[] } {
  const converted: BudgetTransaction[] = [];
  let unconvertedCount = 0;
  let firstWarning: string | undefined;
  const convertOne = (transaction: BudgetTransaction): BudgetTransaction | null => {
    if (transaction.starting_balance_flag === true) return null;
    const sourceCurrency = normalizeCurrencyCode(transaction.currencyCode) ??
      normalizeCurrencyCode(transaction.currency_code);
    if (transaction.subtransactions && transaction.subtransactions.length > 0) {
      const children = transaction.subtransactions.map(convertOne).filter((child): child is BudgetTransaction => child !== null);
      if (children.length === 0) return null;
      return { ...transaction, amount: children.reduce((sum, child) => sum + child.amount, 0), currencyCode: preferences.displayCurrency, subtransactions: children };
    }
    const conversion = convertAmountMinor(
      transaction.amount,
      sourceCurrency,
      preferences.displayCurrency,
      transaction.date,
      preferences.exchangeRates,
    );
    if (conversion.amountMinor === null) {
      unconvertedCount += 1;
      if (!firstWarning && conversion.warning) firstWarning = conversion.warning;
      return null;
    }
    return { ...transaction, amount: conversion.amountMinor, currencyCode: preferences.displayCurrency, currency_code: preferences.displayCurrency };
  };
  for (const transaction of transactions) {
    if (transaction.is_child === true || transaction.parent_id) continue;
    const item = convertOne(transaction);
    if (item) converted.push(item);
  }
  return {
    transactions: converted,
    warnings: unconvertedCount === 0 ? [] : [
      unconvertedCount + ' movimiento(s) no se consolidaron por falta de divisa nativa o tipo de cambio válido.',
      ...(firstWarning ? [firstWarning] : []),
    ],
  };
}
