import type { Period } from './app-period.js';
import type { SortKey } from './movement-data.js';
export interface ApiPayload<T> {
  data?: T;
  error?: { code?: string; message?: string };
  pagination?: { total: number; limit: number; offset: number; sortBy?: SortKey; order?: 'asc' | 'desc' };
}
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// The offset affects only the coverage label, never the transactions or date range.
export function summaryHeaders() {
  return { Accept: 'application/json', 'X-Budget-UTC-Offset': String(-new Date().getTimezoneOffset()) };
}

export async function apiResponse<T>(url: string, signal?: AbortSignal): Promise<ApiPayload<T>> {
  const response = await fetch(url, { ...(signal ? { signal } : {}), headers: url.startsWith('/api/v1/reports/summary?') ? summaryHeaders() : { Accept: 'application/json' } });
  const payload = (await response.json().catch(() => ({}))) as ApiPayload<T> & { status?: string };
  if (!response.ok) {
    const code =
      payload.error?.code ?? (response.status === 503 && payload.status === 'not_configured' ? 'NOT_CONFIGURED' : undefined);
    throw new ApiError(payload.error?.message ?? 'La API local no ha podido completar la consulta.', code);
  }
  return payload;
}
export async function apiData<T>(url: string, signal?: AbortSignal): Promise<T> {
  const payload = await apiResponse<T>(url, signal);
  return payload.data === undefined ? (payload as T) : payload.data;
}
export function queryFor(period: Period): string {
  return '?startDate=' + encodeURIComponent(period.startDate) + '&endDate=' + encodeURIComponent(period.endDate);
}
