export interface MovementCategory {
  readonly id: string;
  readonly name: string;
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
export interface ImportSourceOptions {
  readonly sourceFormat?: 'ofx';
  readonly sourceCurrencyCode?: string;
  readonly allowUnverifiedCurrency?: boolean;
}
