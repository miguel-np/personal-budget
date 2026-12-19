export type WealthKind = 'cash_external' | 'investment_portfolio' | 'security' | 'crypto' | 'real_estate' | 'vehicle' | 'loan_receivable' | 'other_asset' | 'loan' | 'mortgage' | 'other_liability';
type Classification = 'asset' | 'liability';
export interface Account {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
  readonly offBudget: boolean;
  readonly classification?: Classification | null;
}
export interface Valuation {
  readonly id: string;
  readonly valuedAt: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly source: 'manual' | 'statement' | 'document';
  readonly notes?: string;
  readonly quantity?: string;
  readonly unitPriceMinor?: number;
  readonly createdAt: string;
}
export interface WealthAsset {
  readonly id: string;
  readonly name: string;
  readonly kind: WealthKind;
  readonly description?: string;
  readonly owner?: string;
  readonly currency: string;
  readonly acquiredAt?: string;
  readonly status: 'active' | 'archived';
  readonly includeInNetWorth: boolean;
  readonly actualAccountId?: string;
  readonly valuations: readonly Valuation[];
}
export interface WealthData {
  readonly version: 1;
  readonly settings: { readonly staleAfterDays: number; readonly includeOffBudgetAccounts: boolean };
  readonly accountClassifications: readonly { readonly accountId: string; readonly classification: Classification; readonly updatedAt: string }[];
  readonly assets: readonly WealthAsset[];
}
export interface WealthSummary {
  readonly asOfDate: string;
  readonly currency: string;
  readonly status: 'available' | 'incomplete';
  readonly netWorthMinor: number | null;
  readonly actual: { readonly netWorthMinor: number | null; readonly assetsMinor: number; readonly liabilitiesMinor: number; readonly accountCount: number };
  readonly external: { readonly netWorthMinor: number | null; readonly assetsMinor: number; readonly liabilitiesMinor: number; readonly itemCount: number };
  readonly liquidity: { readonly cashLikeExternalMinor: number };
  readonly coverage: { readonly includedActualAccounts: number; readonly unclassifiedAccountIds: readonly string[]; readonly unconvertibleAccountIds: readonly string[]; readonly staleAssetIds: readonly string[]; readonly missingValuationIds: readonly string[]; readonly excludedDuplicateOrOptOutIds: readonly string[] };
  readonly settings: WealthData['settings'];
  readonly warnings: readonly string[];
}
export interface LocalDocument {
  readonly id: string;
  readonly fileName: string;
  readonly displayName: string;
  readonly mediaType: 'application/pdf' | 'image/jpeg' | 'image/png';
  readonly sizeBytes: number;
  readonly documentDate?: string;
  readonly issuer?: string;
  readonly amountMinor?: number;
  readonly currency?: string;
  readonly tags: readonly string[];
  readonly notes?: string;
  readonly fiscalYear?: number;
  readonly classification: 'invoice_received' | 'invoice_issued' | 'expense' | 'income' | 'asset' | 'contract' | 'receipt' | 'other';
  readonly reviewStatus: 'pending' | 'reviewed' | 'incomplete';
  readonly addedAt: string;
  readonly archivedAt?: string;
  readonly links: readonly { readonly transactionId: string; readonly accountId: string; readonly transactionDate: string }[];
}
