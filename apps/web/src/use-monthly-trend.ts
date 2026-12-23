import { useState, useEffect } from 'react';
import type { TrendWindow } from './app-period.js';
import type { Summary } from './summary-response.js';
import { apiData, queryFor } from './app-api.js';

interface TrendPoint extends TrendWindow {
  summary: Summary;
}

export function useMonthlyTrend(enabled: boolean, refreshKey: number, trendWindows: readonly TrendWindow[]) {
  const [trendPoints, setTrendPoints] = useState<TrendPoint[]>([]);
  const [trendLoading, setTrendLoading] = useState(false);
  const [trendError, setTrendError] = useState('');
  useEffect(() => {
    if (!enabled) {
      setTrendPoints([]);
      setTrendError('');
      setTrendLoading(false);
      return;
    }
    const controller = new AbortController();
    setTrendLoading(true);
    setTrendError('');
    void Promise.all(
      trendWindows.map(async (window) => ({
        ...window,
        summary: await apiData<Summary>('/api/v1/reports/summary' + queryFor(window), controller.signal),
      })),
    )
      .then((results) => {
        if (!controller.signal.aborted) setTrendPoints(results);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setTrendError(error instanceof Error ? error.message : 'No se ha podido cargar la tendencia mensual.');
          setTrendPoints([]);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setTrendLoading(false);
      });
    return () => controller.abort();
  }, [enabled, refreshKey, trendWindows]);
  return { trendPoints, trendLoading, trendError };
}
