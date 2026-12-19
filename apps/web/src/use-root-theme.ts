import { useLayoutEffect } from 'react';

type ThemePreference = 'system' | 'light' | 'dark';

export function useRootTheme(preference: ThemePreference | undefined): void {
  useLayoutEffect(() => {
    if (preference === undefined) return;
    const root = document.documentElement;
    if (preference !== 'system') {
      root.dataset.theme = preference;
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => { root.dataset.theme = media.matches ? 'dark' : 'light'; };
    applyTheme();
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [preference]);
}
