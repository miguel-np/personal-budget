export type HistoryMonths = 3 | 6 | 12 | 24 | 60;

export interface SetupAccount {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
  readonly currencyCode?: string | null;
  readonly nativeCurrencyCode?: string | null;
}

export interface SetupScope {
  readonly mode: 'all' | 'selected';
  readonly accountIds: string[];
}

export interface SetupCurrencyPreferences {
  readonly displayCurrency: string;
  readonly accountCurrencyOverrides: Record<string, string>;
  readonly exchangeRates: {
    readonly fromCurrency: string;
    readonly toCurrency: string;
    readonly rate: string;
    readonly effectiveDate: string;
    readonly source: string;
  }[];
}

export interface SetupMetadata {
  readonly activeBudgetName: string | null;
  readonly budgetNameAvailable: boolean;
  readonly actualDefaultCurrencyCode: string | null;
  readonly serverVersion: string | null;
  readonly lastSuccessfulSyncAt: string | null;
  readonly importHistoryStatus: 'not_recorded';
}

export interface SetupCoverage {
  readonly period: {
    readonly startDate: string;
    readonly endDate: string;
    readonly temporalStatus: 'open' | 'ended';
    readonly completeness: 'not_verified';
  };
  readonly accounts: {
    readonly totalCount: number;
    readonly openCount: number;
    readonly closedCount: number;
    readonly includedCount: number;
    readonly excludedOpenCount: number;
    readonly unknownCurrencyCount: number;
  };
  readonly transactions: {
    readonly observedCount: number;
    readonly oldestObservedDate: string | null;
    readonly newestObservedDate: string | null;
    readonly uncategorizedCount: number;
    readonly unknownCurrencyCount: number;
    readonly unconvertedCount: number;
    readonly excludedTransferCount: number;
  };
  readonly importHistoryStatus: 'not_recorded';
}

export interface SetupAppPreferences {
  readonly theme: 'system' | 'dark' | 'light';
  readonly locale: 'es-ES' | 'en-GB';
  readonly setupCompleted: boolean;
  readonly analysisHistoryMonths: HistoryMonths;
}

export function coveragePeriod(months: HistoryMonths, now = new Date()): {
  readonly startDate: string;
  readonly endDate: string;
} {
  const endDate = now.toISOString().slice(0, 10);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months + 1, 1));
  return { startDate: start.toISOString().slice(0, 10), endDate };
}

export function historyPeriod(months: HistoryMonths, today = new Date().toISOString().slice(0, 10)): {
  readonly startDate: string;
  readonly endDate: string;
} {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return {
    startDate: new Date(Date.UTC(year, month - months + 1, 1)).toISOString().slice(0, 10),
    endDate: today,
  };
}
