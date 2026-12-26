import type { DateFormat, Delimiter } from './csv-import.js';
import type { CsvColumns, CsvDuplicatePolicy } from './movement-csv.js';

export interface MovementAccount {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
  readonly currencyCode?: string | null;
  readonly nativeCurrencyCode?: string | null;
  readonly offBudget?: boolean;
}
export interface MovementCategory {
  readonly id: string;
  readonly name: string;
  readonly isIncome: boolean;
}
export interface ImportRecord {
  date: string;
  amount: number;
  payee_name: string;
  imported_payee?: string;
  category?: string;
  notes?: string;
  imported_id: string;
}
export interface ImportResult {
  added: number;
  updated: number;
  errors: number;
  submitted: number;
  dryRun: boolean;
  manualReviewToken?: string;
}
export interface ImportSourceOptions {
  readonly expectedBudgetKey?: string;
  readonly expectedMovementContext?: string;
  readonly sourceFormat?: 'ofx';
  readonly sourceCurrencyCode?: string;
  readonly allowUnverifiedCurrency?: boolean;
  readonly inboxId?: string;
  readonly manualStatement?: boolean;
  readonly manualReviewToken?: string;
  readonly reviewAcknowledged?: boolean;
  readonly inboxOptions?: InboxImportOptions;
}
export type InboxImportOptions =
  | {
    readonly format: 'csv';
    readonly delimiter: Delimiter;
    readonly decimalSeparator: ',' | '.';
    readonly dateFormat: DateFormat;
    readonly invertSign: boolean;
    readonly columns: CsvColumns;
    readonly duplicatePolicy: CsvDuplicatePolicy | null;
    readonly validOnlyAcknowledged: boolean;
  }
  | { readonly format: 'ofx'; readonly rejectedAcknowledged: boolean };
export interface TransferRequestPayload {
  readonly expectedMovementContext: string;
  readonly sourceAccountId: string;
  readonly destinationAccountId: string;
  readonly date: string;
  readonly amountMinor: number;
  readonly notes?: string;
  readonly importedId: string;
}
export interface TransferResult extends ImportResult {
  readonly sourceAccountId: string;
  readonly destinationAccountId: string;
  readonly linkedTransfer: boolean;
}
export type MovementCommandType = 'open' | 'close' | 'toggle' | 'quick';
export interface MovementCommand {
  readonly id: number;
  readonly type: MovementCommandType;
}
