import { useState, type ReactNode } from 'react';

export function SummaryNavigation({ children }: { children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="summary-navigation">
      <button className="summary-menu-toggle" type="button" aria-controls="app-navigation"
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Cerrar menú' : 'Todas las secciones'}
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
          aria-hidden="true" focusable="false"><path d="m3 6 5 5 5-5" /></svg>
      </button>
      {children}
    </div>
  );
}
