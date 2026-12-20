import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

function revealFocusedLink(event: FocusEvent<HTMLDivElement>): void {
  const link = event.target;
  if (!link.matches('.nav-item:focus-visible')) return;
  const strip = link.closest<HTMLElement>('.nav-list');
  if (!strip || strip.scrollWidth <= strip.clientWidth) return;
  const item = link.getBoundingClientRect();
  const viewport = strip.getBoundingClientRect();
  if (item.left < viewport.left) {
    strip.scrollBy({ left: Math.floor(item.left - viewport.left), behavior: 'instant' });
  } else if (item.right > viewport.right) {
    strip.scrollBy({ left: Math.ceil(item.right - viewport.right), behavior: 'instant' });
  }
}

export function SummaryNavigation({ children, onHome }: { children: ReactNode; onHome: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  const [expanded, setExpanded] = useState(false);
  const navigation = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const stripOffset = useRef<number | null>(null);
  const strip = () => navigation.current?.querySelector<HTMLElement>('.nav-list');

  useLayoutEffect(() => {
    if (!expanded && stripOffset.current !== null) {
      strip()?.scrollTo({ left: stripOffset.current, behavior: 'instant' });
      stripOffset.current = null;
    }
  }, [expanded]);

  function toggleSections(): void {
    if (!expanded) stripOffset.current = strip()?.scrollLeft ?? null;
    setExpanded(!expanded);
  }

  function closeOnEscape(event: KeyboardEvent<HTMLDivElement>): void {
    if (!expanded || event.defaultPrevented || event.key !== 'Escape' || !toggle.current?.getClientRects().length) return;
    event.preventDefault();
    setExpanded(false);
    toggle.current.focus();
  }

  function closeCurrentSection(event: MouseEvent<HTMLDivElement>): void {
    if (!expanded || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(event.target instanceof Element) || !event.target.closest('.nav-item[aria-current="page"]')) return;
    setExpanded(false);
    // When the route doesn't change, a regular page transition won't move focus.
    if (toggle.current?.getClientRects().length) toggle.current.focus();
  }

  return (
    <div className="summary-navigation" ref={navigation} data-expanded={expanded}
      onFocus={revealFocusedLink} onKeyDown={closeOnEscape} onClick={closeCurrentSection}>
      <div className="app-navigation-header">
        <a className="brand" href="/" onClick={onHome} aria-label="personal-budget, ir al resumen">
          <span className="brand-mark" aria-hidden="true">pb</span>
          <span><strong>personal-budget</strong><small>FINANZAS LOCALES</small></span>
        </a>
        <button className="summary-menu-toggle" type="button" ref={toggle} aria-controls="app-navigation"
          aria-expanded={expanded} onClick={toggleSections}>
          <span>{expanded ? 'Cerrar menú' : 'Todas las secciones'}</span>
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
            aria-hidden="true" focusable="false"><path d="m3 6 5 5 5-5" /></svg>
        </button>
      </div>
      {children}
    </div>
  );
}
