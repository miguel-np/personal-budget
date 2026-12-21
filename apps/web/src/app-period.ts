import type { PeriodMode } from './PeriodPanel.js';

export interface Period {
  startDate: string;
  endDate: string;
}
export interface TrendWindow extends Period {
  month: string;
}
function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
export function currentDate(): string {
  const now = new Date();
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}
export function periodFor(mode: PeriodMode, anchor: string, customStart: string, customEnd: string): Period {
  if (mode === 'custom') return { startDate: customStart, endDate: customEnd };
  if (mode === 'day') return { startDate: anchor, endDate: anchor };
  const parts = anchor.split('-').map(Number);
  const year = parts[0] ?? new Date().getUTCFullYear();
  const month = parts[1] ?? 1;
  if (mode === 'year') return { startDate: String(year).padStart(4, '0') + '-01-01', endDate: String(year).padStart(4, '0') + '-12-31' };
  const first = new Date(Date.UTC(year, month - 1, 1));
  const last = new Date(Date.UTC(year, month, 0));
  return { startDate: isoDate(first), endDate: isoDate(last) };
}
function monthPeriod(month: string): Period {
  const [yearText, monthText] = month.split('-');
  const year = Number(yearText);
  const monthNumber = Number(monthText);
  return {
    startDate: month + '-01',
    endDate: isoDate(new Date(Date.UTC(year, monthNumber, 0))),
  };
}
export function monthlyTrendWindows(mode: PeriodMode, period: Period, anchor: string): TrendWindow[] {
  const lastMonth = (mode === 'year' ? period.endDate : mode === 'custom' ? period.endDate : anchor).slice(0, 7);
  const count = mode === 'year' ? 12 : 6;
  const [yearText, monthText] = lastMonth.split('-');
  const endYear = Number(yearText);
  const endMonth = Number(monthText);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(endYear, endMonth - count + index, 1));
    const month = isoDate(date).slice(0, 7);
    return { month, ...monthPeriod(month) };
  });
}
export function previousPeriod(mode: PeriodMode, period: Period): Period {
  if (mode === 'month') {
    const start = new Date(period.startDate + 'T00:00:00Z');
    const previous = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 1, 1));
    return periodFor('month', isoDate(previous), '', '');
  }
  if (mode === 'year') {
    const year = Number(period.startDate.slice(0, 4)) - 1;
    return { startDate: String(year).padStart(4, '0') + '-01-01', endDate: String(year).padStart(4, '0') + '-12-31' };
  }
  const startMs = Date.parse(period.startDate + 'T00:00:00Z');
  const endMs = Date.parse(period.endDate + 'T00:00:00Z');
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return period;
  const days = Math.round((endMs - startMs) / 86_400_000) + 1;
  const end = new Date(startMs - 86_400_000);
  const start = new Date(startMs - days * 86_400_000);
  return { startDate: isoDate(start), endDate: isoDate(end) };
}
