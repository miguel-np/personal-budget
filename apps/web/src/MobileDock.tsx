import { useEffect, useState, type MouseEvent } from 'react';
import { InterfaceIcon } from './InterfaceIcon.js';

const links = [['/', 'Inicio'], ['/movements', 'Registro'], ['/planning', 'Planificar'], ['/assistant', 'Asistente']] as const;

export function MobileDock({ route, navigate }: {
  route: string;
  navigate: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const header = document.querySelector('.sidebar');
    if (!header) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry && entry.boundingClientRect.bottom < 1)));
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  const index = links.findIndex(([href]) => href === route);
  return <nav className="mobile-dock" hidden={!visible} aria-label="Accesos rápidos">
    <span aria-hidden="true" style={{ transform: 'translateX(' + (index < 0 ? links.length : index) * 100 + '%)' }} />
    {links.map(([href, label]) => <a key={href} href={href} aria-current={route === href ? 'page' : undefined}
      onClick={event => navigate(event, href)}><InterfaceIcon name={href} />{label}</a>)}
    <button type="button" onClick={() => {
      const menu = document.querySelector<HTMLButtonElement>('.summary-menu-toggle');
      if (menu?.getAttribute('aria-expanded') === 'false') menu.click();
      menu?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }}><InterfaceIcon name="menu" />Más</button>
  </nav>;
}
