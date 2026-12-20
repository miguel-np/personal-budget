import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { NAV_GROUPS, NAV_ITEMS } from './app-navigation.js';

type NavItem = (typeof NAV_ITEMS)[number];

const NAV_ICON_MARKS: Record<NavItem['icon'], ReactNode> = {
  overview: <><rect x="3.5" y="3.5" width="7" height="7" rx="1" /><rect x="13.5" y="3.5" width="7" height="5" rx="1" /><rect x="13.5" y="11.5" width="7" height="9" rx="1" /><rect x="3.5" y="13.5" width="7" height="7" rx="1" /></>,
  movements: <><path d="M7 4v15m0 0-3-3m3 3 3-3" /><path d="M17 20V5m0 0 3 3m-3-3-3 3" /></>,
  accounts: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 9h18m-5 5h2" /><path d="M6 5V3h12v2" /></>,
  patrimony: <><path d="M3 20h18M5 20V9l7-5 7 5v11" /><path d="M9 20v-7h6v7M8 10h.01M16 10h.01" /></>,
  reports: <><path d="M4 20V4m0 16h17" /><path d="m7 15 4-4 3 2 5-6" /><path d="M16 7h3v3" /></>,
  budgets: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 7h8M8 11h2m4 0h2M8 15h2m4 0h2M8 18h8" /></>,
  planning: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4m10-4v4M3 10h18" /><path d="M8 14h3m-3 3h6" /></>,
  intelligence: <><path d="M9 18h6m-5 3h4" /><path d="M8.5 14.5a7 7 0 1 1 7 0c-.9.7-1.5 1.5-1.5 2.5h-4c0-1-.6-1.8-1.5-2.5Z" /><path d="M12 7v4m-2-2h4" /></>,
  review: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1M8 11h3m-3 4h2m3-1 1.5 1.5L18 12" /></>,
  goals: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><path d="m12 12 7-7m-3 0h3v3" /></>,
  assistant: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6.5A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8 11h.01M12 11h.01M16 11h.01" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1 1.7-1.8 1.8-1.7-1-.2-.1a7.6 7.6 0 0 1-1.3.5l-.3.1-.5 2h-2.5l-.5-2-.3-.1a7.6 7.6 0 0 1-1.3-.5l-.2.1-1.7 1-1.8-1.8 1-1.7.1-.2a7.6 7.6 0 0 1-.5-1.3l-.1-.3-2-.5v-2.5l2-.5.1-.3a7.6 7.6 0 0 1 .5-1.3l-.1-.2-1-1.7 1.8-1.8 1.7 1 .2.1a7.6 7.6 0 0 1 1.3-.5l.3-.1.5-2h2.5l.5 2 .3.1a7.6 7.6 0 0 1 1.3.5l.2-.1 1.7-1 1.8 1.8-1 1.7-.1.2a7.6 7.6 0 0 1 .5 1.3l.1.3 2 .5v2.5l-2 .5-.1.3a7.6 7.6 0 0 1-.5 1.3Z" /></>,
};

function NavigationIcon({ name }: { name: NavItem['icon'] }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="18" height="18"
      fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {NAV_ICON_MARKS[name]}
    </svg>
  );
}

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

export function SummaryNavigation({ route, navigate }: {
  route: string;
  navigate: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 901px)').matches);
  const grouped = desktop || expanded;
  const navigation = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const stripOffset = useRef<number | null>(null);
  const restoreHref = useRef<string | null>(null);
  const strip = () => navigation.current?.querySelector<HTMLElement>('.nav-list');

  useLayoutEffect(() => {
    if (!expanded && stripOffset.current !== null) {
      strip()?.scrollTo({ left: stripOffset.current, behavior: 'instant' });
      stripOffset.current = null;
    }
    if (!expanded && restoreHref.current !== null) {
      const links = Array.from(navigation.current?.querySelectorAll<HTMLAnchorElement>('.nav-item') ?? []);
      links.find(link => link.getAttribute('href') === restoreHref.current)?.focus();
      restoreHref.current = null;
    }
  }, [expanded]);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 901px)');
    function updateDesktop() { setDesktop(media.matches); }
    updateDesktop();
    media.addEventListener('change', updateDesktop);
    return () => media.removeEventListener('change', updateDesktop);
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const mobile = window.matchMedia('(max-width: 900px)');
    function closeOnDesktop(): void {
      if (mobile.matches) return;
      const active = document.activeElement;
      if (active instanceof HTMLAnchorElement && active.matches('.nav-item') && navigation.current?.contains(active)) {
        restoreHref.current = active.getAttribute('href');
      }
      setExpanded(false);
    }
    closeOnDesktop();
    mobile.addEventListener('change', closeOnDesktop);
    return () => mobile.removeEventListener('change', closeOnDesktop);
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

  function renderLink(item: NavItem) {
    return (
      <a className={'nav-item' + (item.href === route ? ' active' : '')} href={item.href}
        onClick={(event) => navigate(event, item.href)} aria-current={item.href === route ? 'page' : undefined} key={item.href}>
        <span className="nav-icon"><NavigationIcon name={item.icon} /></span><span>{item.label}</span>
      </a>
    );
  }

  return (
    <div className="summary-navigation" ref={navigation} data-expanded={expanded}
      onFocus={revealFocusedLink} onKeyDown={closeOnEscape} onClick={closeCurrentSection}>
      <div className="app-navigation-header">
        <a className="brand" href="/" onClick={(event) => navigate(event, '/')} aria-label="personal-budget, ir al resumen">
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
      <nav id="app-navigation" className="nav-list" aria-label="Secciones de la aplicación">
        {NAV_GROUPS.map(({ id, label }) => (
          <div className="nav-group" key={id} role={grouped ? 'group' : undefined} aria-labelledby={grouped ? 'nav-group-' + id : undefined}>
            <h2 className="nav-group-label" id={'nav-group-' + id} hidden={!grouped}>{label}</h2>
            <div className="nav-group-links">{NAV_ITEMS.filter(item => item.group === id).map(renderLink)}</div>
          </div>
        ))}
      </nav>
    </div>
  );
}
