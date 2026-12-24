import { formatMoney as sharedFormatMoney } from './finance-format.js';

export type Direction = 'expense' | 'income';
export type Frequency = 'once' | 'monthly' | 'quarterly' | 'yearly';
export type PlanningStatus = 'active' | 'paused';
interface AccountScope { mode: 'all' | 'selected'; accountIds: readonly string[]; }
interface ScopeMetadata { mode: AccountScope['mode']; label: string; accountIds: readonly string[]; accountNames?: readonly string[]; }
interface MonthlyProjectionRow {
  month: string;
  incomeMinor: number;
  expenseMinor: number;
  commitmentIncomeMinor: number;
  commitmentExpenseMinor: number;
  availableCashMinor: number;
  plannedContributionMinor: number;
  actualContributionMinor: number;
  projectedBalanceMinor: number;
}
export interface GoalProjection {
  isEstimate: true;
  currency: string;
  asOfDate: string;
  targetDate: string;
  targetAmountMinor: number;
  initialAmountMinor: number;
  monthlyContributionMinor: number;
  requiredMonthlyContributionMinor: number | null;
  progressPercent: number;
  projectedBalanceMinor: number;
  projectedProgressPercent: number;
  maximumAchievableBalanceMinor: number;
  achievableUnderCashFlow: boolean;
  goalReachedInitially: boolean;
  estimatedCompletionDate: string | null;
  months: number;
  monthlyProjection: readonly MonthlyProjectionRow[];
  assumptions: readonly string[];
  warnings: readonly string[];
}
export interface Goal {
  id: string;
  name: string;
  targetAmountMinor: number;
  initialAmountMinor: number;
  monthlyContributionMinor: number;
  targetDate: string;
  monthlyIncomeMinor: number | null;
  monthlyExpenseMinor: number | null;
  currency: string;
  scope: AccountScope;
  status: PlanningStatus;
  createdAt: string;
  updatedAt: string;
  scopeMatches: boolean;
  currencyMatches: boolean;
  projection: GoalProjection | null;
  planningWarnings: readonly string[];
}
export function comparableGoalProjection(goal: Goal, currency: string): GoalProjection | null {
  const projection = goal.projection;
  return goal.status === 'active' && goal.scopeMatches && goal.currencyMatches &&
    goal.currency === currency && projection?.currency === goal.currency && projection.isEstimate ? projection : null;
}

export function goalScenarioHeadingId(goalId: string): string {
  return 'scenario-heading-' + goalId;
}

export function goalScenarioHref(goalId: string): string {
  return '/goals#escenario-' + goalId;
}

export function linkedGoalScenarioId(hash: string): string | null {
  return /^#escenario-([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/iu.exec(hash)?.[1] ?? null;
}

export interface Commitment {
  id: string;
  title: string;
  amountMinor: number;
  date: string;
  direction: Direction;
  frequency: Frequency;
  notes?: string;
  currency: string;
  scope: AccountScope;
  status: PlanningStatus;
  createdAt: string;
  updatedAt: string;
  scopeMatches: boolean;
  currencyMatches: boolean;
}
export interface CalendarItem {
  id: string;
  source: 'manual_commitment' | 'actual_transaction' | 'recurring_candidate';
  title: string;
  date: string;
  amountMinor: number;
  direction: Direction;
  frequency: string;
  frequencyLabel?: string;
  currency: string | null;
  status: string;
  notes?: string;
}
export interface PlanningData {
  asOfDate: string;
  month: string;
  currency: string;
  accountScope: ScopeMetadata;
  history: {
    startDate: string;
    endDate: string;
    monthlyIncomeMinor: number;
    monthlyExpenseMinor: number;
    emptyMonths: number;
    assumptions: readonly string[];
    warnings: readonly string[];
  };
  goals: readonly Goal[];
  commitments: readonly Commitment[];
  calendarItems: readonly CalendarItem[];
  warnings: readonly string[];
  notes: readonly string[];
}
export interface ApiPayload<T> { data?: T; error?: { code?: string; message?: string }; }
export interface GoalDraft {
  name: string;
  targetAmount: string;
  initialAmount: string;
  monthlyContribution: string;
  targetDate: string;
  monthlyIncome: string;
  monthlyExpense: string;
}
export interface CommitmentDraft {
  title: string;
  amount: string;
  date: string;
  direction: Direction;
  frequency: Frequency;
  notes: string;
}

function localDate(date = new Date()): string {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
export function futureDate(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localDate(date);
}
export function monthNow(): string { return localDate().slice(0, 7); }
export function inputAmount(amountMinor: number | null | undefined): string {
  return amountMinor === null || amountMinor === undefined ? '' : (amountMinor / 100).toFixed(2);
}
export function toMinor(value: string, label: string, allowNegative = false, allowZero = true): number {
  const normalized = value.trim().replace(/\s/g, '').replace(',', '.');
  if (!normalized) throw new Error(label + ': introduce un importe.');
  if (!/^-?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(normalized)) {
    throw new Error(label + ': utiliza como máximo dos decimales y no incluyas separadores de miles.');
  }
  const amount = Number(normalized);
  const minor = Math.round(amount * 100);
  if (!Number.isFinite(amount) || !Number.isSafeInteger(minor) || (!allowNegative && minor < 0) || (!allowZero && minor === 0)) {
    throw new Error(label + ': introduce un importe válido en unidades monetarias.');
  }
  return minor;
}
export function money(amountMinor: number, currency: string): string {
  return sharedFormatMoney(amountMinor, currency);
}
export function calendarAmount(item: Pick<CalendarItem, 'amountMinor' | 'currency'>, sign = ''): string {
  return item.currency ? sign + money(item.amountMinor, item.currency) : 'Importe no disponible: divisa de origen desconocida';
}
export function civilDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(date + 'T12:00:00.000Z'));
}
export function monthTitle(month: string): string {
  return new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(month + '-01T12:00:00.000Z'));
}
export function emptyGoalDraft(): GoalDraft {
  return { name: '', targetAmount: '', initialAmount: '0.00', monthlyContribution: '100.00', targetDate: futureDate(180), monthlyIncome: '', monthlyExpense: '' };
}
export function emptyCommitmentDraft(): CommitmentDraft {
  return { title: '', amount: '', date: futureDate(1), direction: 'expense', frequency: 'once', notes: '' };
}
export class PlanningApiError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}
export async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { Accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}), ...(init?.headers ?? {}) },
  });
  const payload = await response.json() as ApiPayload<T>;
  if (!response.ok || payload.data === undefined) throw new PlanningApiError(payload.error?.message ?? 'La API local no pudo completar la operación.', payload.error?.code);
  return payload.data;
}

/** Use the submission rules for the localized preview, including optional negative income. */
export function goalAmountPreview(value: string, allowNegative = false, allowZero = true): number | null {
  try {
    return toMinor(value, '', allowNegative, allowZero);
  } catch {
    return null;
  }
}
