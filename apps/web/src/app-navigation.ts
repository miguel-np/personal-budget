export const NAV_ITEMS = [
  { href: '/', label: 'Resumen', group: 'money' },
  { href: '/movements', label: 'Movimientos', group: 'money' },
  { href: '/accounts', label: 'Cuentas', group: 'money' },
  { href: '/patrimony', label: 'Patrimonio y documentos', group: 'money' },
  { href: '/reports', label: 'Informes', group: 'analysis' },
  { href: '/budgets', label: 'Presupuestos', group: 'planning' },
  { href: '/planning', label: 'Planificación', group: 'planning' },
  { href: '/intelligence', label: 'Inteligencia financiera', group: 'analysis' },
  { href: '/review', label: 'Revisión financiera', group: 'analysis' },
  { href: '/goals', label: 'Objetivos', group: 'planning' },
  { href: '/assistant', label: 'Asistente', group: 'tools' },
  { href: '/settings', label: 'Configuración', group: 'tools' },
] as const;

export const NAV_GROUPS = [
  { id: 'money', label: 'Mi dinero' },
  { id: 'planning', label: 'Planificar' },
  { id: 'analysis', label: 'Analizar' },
  { id: 'tools', label: 'Herramientas' },
] as const;

const PAGE_HEADER_TITLES = new Map([
  ['/', 'Resumen financiero'], ['/assistant', 'Asistente financiero'],
]);

const PAGE_HEADER_SUBTITLES = new Map([
  ['/', 'Ingresos, gastos y próximos compromisos.'],
  ['/movements', 'Busca un cargo, registra una operación o importa un extracto.'],
  ['/accounts', 'Consulta el saldo de cada cuenta y elige cuáles incluir en el análisis.'],
  ['/patrimony', 'Revisa tus bienes, deudas y justificantes.'],
  ['/reports', 'Compara dos periodos y consulta el gasto por categoría.'],
  ['/planning', 'Anticipa pagos e ingresos y prueba escenarios sin guardar movimientos.'],
  ['/goals', 'Compara el ahorro que has anotado con lo que podrías alcanzar.'],
  ['/settings', 'Gestiona tu presupuesto, tus preferencias y las conexiones locales.'],
  ['/budgets', 'Consulta las asignaciones y los gastos del presupuesto completo, sin el filtro de cuentas.'],
  ['/assistant', 'Compara gastos sin IA o consulta un modelo. Los envíos externos requieren tu autorización.'],
  ['/intelligence', 'Revisa los avisos por prioridad sin cambiar tus movimientos ni presupuestos.'],
  ['/review', 'Revisa la semana o el mes sin modificar tus movimientos ni presupuestos.'],
]);

function navigationLabel(route: string): string | undefined {
  return NAV_ITEMS.find((item) => item.href === route)?.label;
}

export function documentTitle(label?: string): string {
  return label ? label + ' · Personal Budget' : 'Personal Budget';
}

export function pageTitle(route: string): string {
  return documentTitle(navigationLabel(route) ?? 'Sección no encontrada');
}

export function pageHeader(route: string) {
  const navLabel = navigationLabel(route);
  return {
    knownSection: navLabel !== undefined,
    title: PAGE_HEADER_TITLES.get(route) ?? navLabel ?? 'Resumen',
    subtitle: PAGE_HEADER_SUBTITLES.get(route) ?? 'Tus finanzas, con cálculos verificables y privacidad por consulta.',
  };
}
