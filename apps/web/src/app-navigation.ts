export const NAV_ITEMS = [
  { href: '/', label: 'Resumen', icon: 'overview', group: 'daily' },
  { href: '/movements', label: 'Movimientos', icon: 'movements', group: 'daily' },
  { href: '/accounts', label: 'Cuentas', icon: 'accounts', group: 'money' },
  { href: '/patrimony', label: 'Patrimonio y documentos', icon: 'patrimony', group: 'money' },
  { href: '/reports', label: 'Informes', icon: 'reports', group: 'analysis' },
  { href: '/budgets', label: 'Presupuestos', icon: 'budgets', group: 'planning' },
  { href: '/planning', label: 'Planificación', icon: 'planning', group: 'planning' },
  { href: '/intelligence', label: 'Inteligencia financiera', icon: 'intelligence', group: 'analysis' },
  { href: '/review', label: 'Revisión financiera', icon: 'review', group: 'analysis' },
  { href: '/goals', label: 'Objetivos', icon: 'goals', group: 'planning' },
  { href: '/assistant', label: 'Asistente', icon: 'assistant', group: 'tools' },
  { href: '/settings', label: 'Configuración', icon: 'settings', group: 'tools' },
] as const;

export const NAV_GROUPS = [
  { id: 'daily', label: 'Día a día' },
  { id: 'money', label: 'Mi dinero' },
  { id: 'planning', label: 'Planificar' },
  { id: 'analysis', label: 'Analizar' },
  { id: 'tools', label: 'Herramientas' },
] as const;

const PAGE_HEADER_TITLES = new Map([
  ['/', 'Resumen financiero'], ['/assistant', 'Asistente financiero'],
]);

const PAGE_HEADER_SUBTITLES = new Map([
  ['/', 'Consulta ingresos, gastos y ahorro del periodo y revisa los próximos compromisos.'],
  ['/movements', 'Busca un cargo, registra una operación o importa un extracto.'],
  ['/accounts', 'Consulta el saldo de cada cuenta y elige cuáles incluir en el análisis.'],
  ['/patrimony', 'Revisa tus bienes, deudas y justificantes.'],
  ['/reports', 'Compara periodos y consulta dónde ha cambiado tu gasto.'],
  ['/planning', 'Anticipa pagos e ingresos y prueba escenarios sin guardar movimientos.'],
  ['/goals', 'Revisa el ahorro registrado, el estimado y el dinero que te falta.'],
  ['/settings', 'Personaliza la aplicación y revisa las conexiones locales.'],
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
