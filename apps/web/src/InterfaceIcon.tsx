const paths = {
  menu: 'M3 6h18 M3 12h18 M3 18h18',
  check: 'M4 12l5 5L20 6',
  '/': 'M3 3h7v10H3z M14 3h7v6h-7z M3 17h7v4H3z M14 13h7v8h-7z',
  '/movements': 'M3 7h17l-4-4 M21 17H4l4 4',
  '/accounts': 'M3 8h18L12 3z M6 11v6 M12 11v6 M18 11v6 M3 21h18',
  '/patrimony': 'M3 19V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z M3 11h18',
  '/budgets': 'M10 3a9 9 0 1 0 11 11H10z M14 3v7h7a9 9 0 0 0-7-7z',
  '/planning': 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2z M7 3v4 M17 3v4 M3 10h18 M8 15h3',
  '/goals': 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 12h.1',
  '/reports': 'M4 3v17h17 M9 15v-4 M14 15V5 M19 15V8',
  '/intelligence': 'M2 13h5l3-9 4 16 3-10 2 3h3',
  '/review': 'M8 5H5v16h14V5h-3 M8 3h8v4H8z M8 14l3 3 5-6',
  '/assistant': 'M3 20V6q0-2 2-2h14q2 0 2 2v9q0 2-2 2H8z M8 9h8 M8 13h5',
  '/settings': 'M3 7h4m4 0h10 M3 17h10m4 0h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  appearance: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18 M12 3v18 M16 7v10 M19 10v4',
  currency: 'M19 6a8 9 0 1 0 0 12 M3 10h12 M3 14h10',
  services: 'M8 3v5 M16 3v5 M5 8h14v3a7 7 0 0 1-14 0z M12 18v4',
  privacy: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5z M8 12l3 3 5-6',
  backup: 'M5 8a8.5 8.5 0 1 1-1 7 M4 3v6h6 M12 8v5l3 2',
  repeat: 'M5 8q0-3 3-3h11l-3-3 M19 16q0 3-3 3H5l3 3 M19 5l-3 3 M5 19l3-3',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  down: 'M5 9l7 7 7-7',
  close: 'M6 6l12 12M6 18 18 6',
  filter: 'M3 4h18l-7 9v6l-4 2v-8z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
  tasks: 'M3 6l2 2 4-5 M12 6h9 M3 16l2 2 4-5 M12 16h9',
  debt: 'M3 5h18v14H3z M3 10h18 M7 15h3',
  income: 'M3 18l7-7 4 4 7-9 M15 6h6v6',
};

export type IconName = keyof typeof paths;

export function InterfaceIcon({ name }: { name: IconName }) {
  return <svg className="section-icon" viewBox="0 0 24 24" width="18" height="18" fill="none"
    stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}
