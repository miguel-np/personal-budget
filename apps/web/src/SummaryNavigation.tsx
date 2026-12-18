import { useState, type FocusEvent, type ReactNode } from 'react';

function revealFocusedLink(event: FocusEvent<HTMLDivElement>): void {
  const link = event.target;
  if (!link.matches('.nav-item:focus-visible')) return;
  const strip = link.closest<HTMLElement>('.nav-list');
  if (!strip || strip.closest('.summary-shell') || strip.scrollWidth <= strip.clientWidth) return;
  const item = link.getBoundingClientRect();
  const viewport = strip.getBoundingClientRect();
  if (item.left < viewport.left) {
    strip.scrollBy({ left: Math.floor(item.left - viewport.left), behavior: 'instant' });
  } else if (item.right > viewport.right) {
    strip.scrollBy({ left: Math.ceil(item.right - viewport.right), behavior: 'instant' });
  }
}

export function SummaryNavigation({ children }: { children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="summary-navigation" onFocus={revealFocusedLink}>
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
