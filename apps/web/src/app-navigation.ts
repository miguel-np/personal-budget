export const NAV_ITEMS = [
  { href: '/', label: 'Resumen', icon: 'overview' },
  { href: '/movements', label: 'Movimientos', icon: 'movements' },
  { href: '/accounts', label: 'Cuentas', icon: 'accounts' },
  { href: '/patrimony', label: 'Patrimonio y documentos', icon: 'patrimony' },
  { href: '/reports', label: 'Informes', icon: 'reports' },
  { href: '/budgets', label: 'Presupuestos', icon: 'budgets' },
  { href: '/planning', label: 'Planificación', icon: 'planning' },
  { href: '/intelligence', label: 'Inteligencia financiera', icon: 'intelligence' },
  { href: '/review', label: 'Revisión financiera', icon: 'review' },
  { href: '/goals', label: 'Objetivos', icon: 'goals' },
  { href: '/assistant', label: 'Asistente', icon: 'assistant' },
  { href: '/settings', label: 'Configuración', icon: 'settings' },
] as const;

const PAGE_HEADER_TITLES = new Map([
  ['/', 'Resumen financiero'], ['/assistant', 'Asistente financiero'],
]);

const PAGE_HEADER_SUBTITLES = new Map([
  ['/budgets', 'Consulta las asignaciones y los gastos de todo el presupuesto de Actual Budget, sin filtro por cuenta.'],
  ['/assistant', 'Compara gastos sin IA o consulta un modelo. Los envíos externos requieren tu autorización.'],
  ['/intelligence', 'Filtra y revisa hallazgos de tus cuentas sin cambiar movimientos ni presupuestos en Actual.'],
  ['/review', 'Compara una semana o un mes sin modificar los movimientos ni presupuestos en Actual.'],
]);

export function pageHeader(route: string, navLabel?: string) {
  return {
    title: PAGE_HEADER_TITLES.get(route) ?? navLabel ?? 'Resumen',
    subtitle: PAGE_HEADER_SUBTITLES.get(route) ?? 'Tus finanzas, con cálculos verificables y privacidad por consulta.',
  };
}
