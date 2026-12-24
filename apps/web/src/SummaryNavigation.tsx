import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { NAV_GROUPS, NAV_ITEMS } from './app-navigation.js';
import { InterfaceIcon } from './InterfaceIcon.js';
import { SectionGuide } from './SectionGuide.js';
import { BrandMark } from './BrandMark.js';

type NavItem = (typeof NAV_ITEMS)[number];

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

  function moveNavigationFocus(event: KeyboardEvent<HTMLDivElement>): void {
    const previous = grouped ? 'ArrowUp' : 'ArrowLeft';
    const next = grouped ? 'ArrowDown' : 'ArrowRight';
    if (['Home', 'End', previous, next].includes(event.key)) {
      if (!(event.target instanceof HTMLAnchorElement) || !event.target.matches('.nav-item')) return;
      const links = navigation.current?.querySelectorAll<HTMLAnchorElement>('.nav-item');
      if (!links?.length) return;
      event.preventDefault();
      const index = Array.from(links).indexOf(event.target);
      if (event.key === 'Home') links[0]?.focus();
      else if (event.key === 'End') links[links.length - 1]?.focus();
      else links[index + (event.key === previous ? -1 : 1)]?.focus();

    }
  }

  function handleNavigationKey(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'Escape') {
      moveNavigationFocus(event);
      return;
    }
    if (!expanded || !toggle.current?.getClientRects().length) return;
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
        <InterfaceIcon name={item.href} />
        <span>{item.label}</span>
      </a>
    );
  }

  return (
    <div className="summary-navigation" ref={navigation} data-expanded={expanded}
      onFocus={revealFocusedLink} onKeyDown={handleNavigationKey} onClick={closeCurrentSection}>
      <div className="app-navigation-header">
        <a className="brand" href="/" onClick={(event) => navigate(event, '/')} aria-label="Personal Budget, ir al resumen">
          <BrandMark />
          <strong>Personal Budget</strong>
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
      <SectionGuide route={route} navigate={navigate} />
    </div>
  );
}
