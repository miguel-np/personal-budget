export type LedgerAction =
  | { action: 'undo-split'; account: string; date: string; id: string; parent: string; amount: number; destination?: never }
  | { action: 'reverse-transfer' | 'redirect-transfer'; account: string; date: string; id: string; amount: number; destination?: string }
  | { action: 'delete-payee' | 'delete-category' | 'delete-account-group' | 'delete-group'; id: string }
  | { action: 'bank-sync'; id: string; destination?: never }
  | { action: 'reserve'; month: string; amount: number }
  | { action: 'template'; month: string; id: string }
  | { action: 'create-rule'; name: string; destination: string; exact?: boolean | undefined }
  | { action: 'create-schedule'; name: string; id: string; destination: string; amount: number; date: string; automatic: boolean }
  | { action: 'delete-rule' | 'delete-schedule'; id: string }
  | { action: 'close-account' | 'remove-empty-account'; id: string; destination?: string | undefined }
  | { action: 'split-entry'; id: string; account: string; date: string; amount: number; parts: { amount: number; category: string }[]; destination?: never }
  | { action: 'delete-entry' | 'merge-entries' | 'move-entry'; id: string; account: string; date: string; amount: number; destination?: string | undefined }
  | { action: 'hide-category' | 'show-category' | 'move-category' | 'hide-group' | 'show-group'; id: string; destination?: string | undefined }
  | { action: 'carryover'; id: string; month: string; enabled: boolean }
  | { action: 'create-payee' | 'create-account-group'; name: string }
  | { action: 'rename-payee' | 'rename-account-group'; id: string; name: string }
  | { action: 'merge-payees' | 'assign-account-group'; id: string; destination: string };

export interface LedgerReview { affectedIds?: string[]; relatedAccount?: string; snapshot: string; summary: string; currency?: string }
export interface LedgerDirectory {
  rules: { id: string; name: string }[];
  schedules: { id: string; name: string }[];
  payees: { id: string; name: string }[];
  accountGroups: { id: string; name: string }[];
}
