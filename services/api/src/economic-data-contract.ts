export interface EconomicSeries {
  readonly id: string;
  readonly agency: string;
  readonly dataset: string;
  readonly operation: string;
  readonly table: string;
  readonly seriesCode: string;
  readonly officialTableUrl: string;
  readonly methodologyUrl: string;
  readonly dimensions: Readonly<Record<string, string>>;
  readonly unit: 'index' | 'annual-percent';
  readonly frequency: 'monthly';
  readonly indexBase: number | null;
  readonly adjustment: string | null;
  readonly attribution: string;
  readonly reuseTermsUrl: string;
}

export interface EconomicObservation {
  readonly period: string;
  readonly value: number | null;
  readonly publicationDate: string | null;
  readonly revision: 'unknown' | 'provisional' | 'revised' | 'final';
}

export interface EconomicDownload {
  readonly observations: readonly EconomicObservation[];
  readonly coverage: 'complete' | 'incomplete';
  readonly warnings: readonly string[];
}

export interface EconomicSource {
  readonly catalogue: readonly EconomicSeries[];
  readonly ttlMs: number;
  requestUrl(series: EconomicSeries): string;
  decode(series: EconomicSeries, data: unknown): EconomicDownload;
}
