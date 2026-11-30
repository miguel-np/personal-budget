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
}
export interface ImportSourceOptions {
  readonly sourceFormat?: 'ofx';
  readonly sourceCurrencyCode?: string;
  readonly allowUnverifiedCurrency?: boolean;
}
export interface TransferRequestPayload {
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
