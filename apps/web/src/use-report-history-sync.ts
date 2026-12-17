import { useEffect } from 'react';
import { urlPeriod } from './finance-format.js';
import type { PeriodMode } from './PeriodPanel.js';

export function useReportHistorySync(
  setRoute: (route: string) => void,
  setMode: (mode: PeriodMode) => void,
  setStart: (start: string) => void,
  setEnd: (end: string) => void,
): void {
  useEffect(() => {
    const syncRoute = () => {
      const route = window.location.pathname.replace(/\/+$/, '') || '/';
      if (route === '/reports') {
        const period = urlPeriod();
        if (period.mode === 'custom') {
          setMode(period.mode);
          setStart(period.startDate);
          setEnd(period.endDate);
        }
      }
      setRoute(route);
    };
    window.addEventListener('popstate', syncRoute);
    return () => window.removeEventListener('popstate', syncRoute);
  }, [setRoute, setMode, setStart, setEnd]);
}
