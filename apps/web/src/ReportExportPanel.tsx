import { useLayoutEffect, useRef, useState } from 'react';
import { fetchReportMovements, type ReportMovement } from './report-export-movements.js';
import { canCompareReportMetric, reportComparison, reportMetrics, reportWarnings } from './report-comparison.js';
import { ReportExportControls } from './ReportExportControls.js';
import { downloadTextFile, downloadXlsxFile, exportDateStamp, escapeHtml, formatMinorAmount, minorUnitsToMajor, printHtmlDocument, serializeCsv, type XlsxCellValue, type XlsxSheet } from './export-utils.js';

interface ReportCategory {
  categoryId: string | null;
  categoryName: string;
  amountMinor: number;
  transactionCount: number;
}
interface ExchangeRateUsed {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  effectiveDate: string;
  source: string;
  inverseRate: boolean;
  transactionCount: number;
}
interface ReportSummary {
  currency: string;
  accountScope?: {
    mode: 'all' | 'selected';
    accountIds: readonly string[];
    accountNames: readonly string[];
    label: string;
  };
  startDate: string;
  endDate: string;
  incomeMinor: number;
  expenseMinor: number;
  savingsMinor: number;
  savingsRatePercent: number | null;
  uncategorizedOutflowMinor: number;
  unclassifiedInflowMinor: number;
  excludedTransferCount: number;
  transactionCount: number;
  unconvertedTransactionCount?: number;
  exchangeRatesUsed?: readonly ExchangeRateUsed[];
  expensesByCategory: readonly ReportCategory[];
  incomeByCategory: readonly ReportCategory[];
  warnings: readonly string[];
}
interface Period {
  startDate: string;
  endDate: string;
}
export interface ReportExportPanelProps {
  current: ReportSummary;
  previous: ReportSummary;
  period: Period;
  comparisonPeriod: Period;
  periodNotice: string | null;
}
type MetricUnit = 'minor' | 'porcentaje' | 'movimientos';
interface MetricRow {
  label: string;
  value: number | null;
  previousValue: number | null;
  unit: MetricUnit;
  category?: string;
}

function ratesDescription(summary: ReportSummary): string {
  const rates = summary.exchangeRatesUsed ?? [];
  if (rates.length === 0) return 'Sin tipos de cambio aplicados o declarados por la API.';
  return rates.map((rate) =>
    rate.fromCurrency + '/' + rate.toCurrency + '=' + rate.rate +
    ' (' + rate.effectiveDate + '; ' + rate.source + '; ' +
    rate.transactionCount + ' movimientos' + (rate.inverseRate ? '; tasa inversa' : '') + ')',
  ).join(' | ');
}

function reportSnapshot(summary: ReportSummary): Record<string, unknown> {
  return {
    period: { startDate: summary.startDate, endDate: summary.endDate },
    analysisCurrency: summary.currency,
    accountScope: summary.accountScope ? {
      mode: summary.accountScope.mode,
      label: summary.accountScope.label,
      accountNames: [...summary.accountScope.accountNames],
    } : null,
    metrics: {
      incomeMinor: summary.incomeMinor,
      expenseMinor: summary.expenseMinor,
      savingsMinor: summary.savingsMinor,
      savingsRatePercent: summary.savingsRatePercent,
      uncategorizedOutflowMinor: summary.uncategorizedOutflowMinor,
      unclassifiedInflowMinor: summary.unclassifiedInflowMinor,
      transactionCount: summary.transactionCount,
      unconvertedTransactionCount: summary.unconvertedTransactionCount ?? null,
      excludedTransferCount: summary.excludedTransferCount,
    },
    expensesByCategory: summary.expensesByCategory.map((item) => ({ ...item })),
    incomeByCategory: summary.incomeByCategory.map((item) => ({ ...item })),
    exchangeRatesUsed: [...(summary.exchangeRatesUsed ?? [])],
    warnings: [...summary.warnings],
  };
}


function reportExportSnapshot(summary: ReportSummary) {
  return [reportSnapshot(summary), summary.accountScope?.accountIds ?? []];
}



function reportMovementLabels(
  current: ReportSummary,
  previous: ReportSummary,
): { accounts: ReadonlyMap<string, string>; categories: ReadonlyMap<string, string> } {
  const accounts = new Map<string, string>();
  current.accountScope?.accountIds.forEach((id, index) => {
    accounts.set(id, current.accountScope?.accountNames[index] ?? id);
  });
  const categories = new Map<string, string>();
  for (const item of [
    ...current.expensesByCategory, ...current.incomeByCategory,
    ...previous.expensesByCategory, ...previous.incomeByCategory,
  ]) if (item.categoryId) categories.set(item.categoryId, item.categoryName);
  return { accounts, categories };
}

function reportMovementSheet(
  movements: readonly ReportMovement[],
  labels: { accounts: ReadonlyMap<string, string>; categories: ReadonlyMap<string, string> },
): XlsxSheet {
  const rows: XlsxCellValue[][] = [[
    'Fecha', 'Concepto', 'Cuenta', 'Categoría', 'Importe nativo', 'Divisa nativa',
    'Importe nativo (unidades menores)', 'Importe de análisis', 'Divisa de análisis',
    'Importe análisis (unidades menores)', 'Tipo de cambio', 'Fecha de conversión',
    'Fuente de conversión', 'Notas', 'Conciliado', 'ID movimiento', 'ID transferencia',
    'ID padre', 'ID movimiento padre', 'Es padre', 'Es hijo', 'Es parte de desglose',
  ]];
  const major = (minor: number | null | undefined, currency: string | null | undefined): number | null => {
    if (minor === null || minor === undefined || !currency) return null;
    try { return minorUnitsToMajor(minor, currency); } catch { return null; }
  };
  const date = (value: string): Date | string => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const parsed = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? parsed : value;
  };
  for (const item of movements) {
    const nativeCurrency = item.currencyCode ?? item.currency_code ?? null;
    rows.push([
      date(item.date),
      item.imported_payee?.trim() || item.payee_name?.trim() || item.notes?.trim() || 'Movimiento sin concepto',
      labels.accounts.get(item.account) ?? item.account,
      labels.categories.get(item.category ?? '') ?? item.category ?? 'Sin categoría',
      major(item.amount, nativeCurrency), nativeCurrency, item.amount,
      major(item.displayAmountMinor, item.displayCurrency), item.displayCurrency ?? null, item.displayAmountMinor ?? null,
      item.conversion?.rate ?? null,
      item.conversion?.effectiveDate ? date(item.conversion.effectiveDate) : null,
      item.conversion?.source ?? null, item.notes ?? null, Boolean(item.cleared), item.id,
      item.transfer_id ?? null, item.parent_id ?? null, item.parent_transaction_id ?? null,
      Boolean(item.is_parent), Boolean(item.is_child), Boolean(item.is_split_child),
    ]);
  }
  if (movements.length === 0) rows.push(['Sin movimientos en el periodo y ámbito seleccionados.']);
  return {
    name: 'Movimientos', rows,
    widths: [14, 34, 24, 24, 18, 14, 24, 18, 18, 25, 16, 18, 22, 36, 14, 38, 38, 38, 38, 12, 12, 18],
    headerRows: [1],
    ...(movements.length ? { filterHeaderRow: 1 } : {}),
  };
}

function reportMovementAppendixHtml(
  movements: readonly ReportMovement[],
  labels: { accounts: ReadonlyMap<string, string>; categories: ReadonlyMap<string, string> },
  current: ReportSummary,
  locale: 'es-ES' | 'en-GB' = 'es-ES',
): string {
  const rows = movements.map((item) => {
    const currency = item.currencyCode ?? item.currency_code ?? null;
    const description = item.imported_payee?.trim() || item.payee_name?.trim() || item.notes?.trim() || 'Movimiento sin concepto';
    const native = currency ? (() => {
      try { return formatMinorAmount(item.amount, currency, locale); }
      catch { return String(item.amount) + ' unidades menores; precisión desconocida'; }
    })() : String(item.amount) + ' unidades menores; divisa desconocida';
    const analysis = item.displayAmountMinor === null || item.displayAmountMinor === undefined
      ? 'No disponible'
      : (() => {
        try { return formatMinorAmount(item.displayAmountMinor as number, item.displayCurrency ?? '', locale); }
        catch { return 'No disponible; importe original en unidades menores'; }
      })();
    return '<tr><td class="nowrap">' + escapeHtml(item.date) + '</td><td>' + escapeHtml(description) +
      '</td><td>' + escapeHtml(labels.accounts.get(item.account) ?? item.account) +
      '</td><td>' + escapeHtml(labels.categories.get(item.category ?? '') ?? item.category ?? 'Sin categoría') +
      '</td><td class="numeric">' + escapeHtml(native) + '</td><td>' + escapeHtml(currency ?? 'Desconocida') +
      '</td><td class="numeric">' + escapeHtml(analysis) + '</td><td>' +
      escapeHtml(item.cleared ? 'Conciliado' : 'Pendiente') + '</td></tr>';
  }).join('');
  return '<section class="appendix"><h2>Anexo de movimientos del periodo actual</h2>' +
    '<p class="muted">Movimientos incluidos: ' + movements.length + '. Periodo: ' +
    escapeHtml(current.startDate + ' — ' + current.endDate) +
    '. El anexo sigue el ámbito de cuentas del informe. Los importes nativos y de análisis se muestran por separado.</p>' +
    '<table><thead><tr><th>Fecha</th><th>Concepto</th><th>Cuenta</th><th>Categoría</th><th>Importe nativo</th><th>Divisa</th><th>Importe de análisis</th><th>Conciliación</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="8">No hay movimientos para el periodo y ámbito seleccionados.</td></tr>') +
    '</tbody></table><p class="footer">Los importes proceden de la API local. Las conversiones no disponibles se dejan como tales; no se crean tipos de cambio durante la exportación.</p></section>';
}

function amountAsMajor(value: number | null, currency: string): number | null {
  if (value === null) return null;
  try { return minorUnitsToMajor(value, currency); } catch { return null; }
}

function formatReportAmount(value: number | null, currency: string): string {
  if (value === null) return 'No disponible';
  try { return formatMinorAmount(value, currency, 'es-ES'); }
  catch { return String(value) + ' unidades menores; precisión de ' + currency + ' desconocida'; }
}

function categoryUnion(current: readonly ReportCategory[], previous: readonly ReportCategory[]): {
  key: string; name: string; current?: ReportCategory; previous?: ReportCategory;
}[] {
  const items = new Map<string, { key: string; name: string; current?: ReportCategory; previous?: ReportCategory }>();
  for (const item of current) {
    const key = item.categoryId ?? item.categoryName;
    items.set(key, { key, name: item.categoryName, current: item });
  }
  for (const item of previous) {
    const key = item.categoryId ?? item.categoryName;
    const found = items.get(key);
    if (found) {
      if (!found.current) found.name = item.categoryName;
      found.previous = item;
    } else {
      items.set(key, { key, name: item.categoryName, previous: item });
    }
  }
  return [...items.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

function reportWorkbookSheets(
  current: ReportSummary,
  previous: ReportSummary,
  period: Period,
  comparisonPeriod: Period,
  scopeLabel: string,
  accountNames: string,
  comparison: ReturnType<typeof reportComparison>,
  warningsText: string,
  ratesText: string,
  generatedAt: string,
): readonly XlsxSheet[] {
  const metricSpecs = reportMetrics(current, previous);
  const summaryRows: XlsxCellValue[][] = [[
    'Métrica', 'Valor actual', 'Unidad actual', 'Valor comparado', 'Unidad comparada',
    'Variación', 'Variación (%)',
  ]];
  for (const metric of metricSpecs) {
    const currentValue = metric.unit === 'amount'
      ? amountAsMajor(metric.current, current.currency)
      : metric.current;
    const previousValue = metric.unit === 'amount'
      ? amountAsMajor(metric.previous, previous.currency)
      : metric.previous;
    const canCompare = canCompareReportMetric(comparison, metric.unit === 'count');
    const comparable = canCompare && currentValue !== null && currentValue !== undefined &&
      previousValue !== null && previousValue !== undefined;
    const delta = comparable ? (currentValue as number) - (previousValue as number) : null;
    const deltaPercent = metric.unit === 'amount' && comparable && previousValue !== 0
      ? (delta as number) / Math.abs(previousValue as number) * 100
      : null;
    const currentUnit = metric.unit === 'amount' ? current.currency + ' (unidades principales)'
      : metric.unit === 'percent' ? '%'
      : 'movimientos';
    const previousUnit = metric.unit === 'amount' ? previous.currency + ' (unidades principales)'
      : metric.unit === 'percent' ? '%'
      : 'movimientos';
    summaryRows.push([
      metric.label, currentValue ?? null, currentUnit, previousValue ?? null, previousUnit,
      delta, deltaPercent,
    ]);
  }
  summaryRows.push([]);
  summaryRows.push(['Metadato', 'Valor']);
  summaryRows.push(['Periodo actual', period.startDate + ' — ' + period.endDate]);
  summaryRows.push(['Periodo comparado', comparisonPeriod.startDate + ' — ' + comparisonPeriod.endDate]);
  summaryRows.push(['Ámbito de cuentas', scopeLabel]);
  summaryRows.push(['Cuentas', accountNames]);
  summaryRows.push(['Divisa de análisis actual', current.currency]);
  summaryRows.push(['Divisa de análisis comparada', previous.currency]);
  summaryRows.push(['Divisas monetarias comparables', comparison.sameCurrency ? 'Sí' : 'No; las variaciones monetarias se omiten']);
  summaryRows.push(['Generado en (UTC)', generatedAt]);
  summaryRows.push(['Tipos de cambio declarados', ratesText]);
  summaryRows.push(['Advertencias', warningsText]);
  const summaryHeaderRows = [1, metricSpecs.length + 3];

  function categorySheet(
    name: string,
    currentItems: readonly ReportCategory[],
    previousItems: readonly ReportCategory[],
  ): XlsxSheet {
    const rows: XlsxCellValue[][] = [[
      'Categoría',
      'Importe actual (' + period.startDate + ' a ' + period.endDate + ')',
      'Divisa actual',
      'Movimientos actuales',
      'Importe comparado (' + comparisonPeriod.startDate + ' a ' + comparisonPeriod.endDate + ')',
      'Divisa comparada',
      'Movimientos comparados',
      'Variación',
    ]];
    for (const item of categoryUnion(currentItems, previousItems)) {
      const currentMinor = item.current?.amountMinor;
      const previousMinor = item.previous?.amountMinor;
      const currentMajor = currentMinor === undefined ? null : amountAsMajor(currentMinor, current.currency);
      const previousMajor = previousMinor === undefined ? null : amountAsMajor(previousMinor, previous.currency);
      const delta = !comparison.reason && currentMajor !== null && currentMajor !== undefined &&
        previousMajor !== null && previousMajor !== undefined
        ? currentMajor - previousMajor
        : null;
      rows.push([
        item.name,
        currentMajor,
        item.current ? current.currency : null,
        item.current?.transactionCount ?? null,
        previousMajor,
        item.previous ? previous.currency : null,
        item.previous?.transactionCount ?? null,
        delta,
      ]);
    }
    return {
      name,
      rows,
      widths: [30, 22, 14, 18, 25, 16, 22, 18],
      headerRows: [1],
      filterHeaderRow: 1,
    };
  }

  return [
    {
      name: 'Resumen',
      rows: summaryRows,
      widths: [30, 20, 25, 22, 25, 18, 18],
      headerRows: summaryHeaderRows,
    },
    categorySheet('Gastos por categoría', current.expensesByCategory, previous.expensesByCategory),
    categorySheet('Ingresos por categoría', current.incomeByCategory, previous.incomeByCategory),
  ];
}

function reportPrintHtml(
  current: ReportSummary,
  previous: ReportSummary,
  period: Period,
  comparisonPeriod: Period,
  scopeLabel: string,
  accountNames: string,
  comparison: ReturnType<typeof reportComparison>,
  warnings: readonly string[],
  ratesText: string,
  generatedAt: string,
  movementAppendixHtml = '',
): string {
  const metrics = reportMetrics(current, previous);
  const metricRows = metrics.map((metric) => {
    const currentText = metric.current === null ? 'No disponible'
      : metric.unit === 'amount' ? formatReportAmount(metric.current, current.currency)
      : metric.unit === 'percent' ? String(metric.current) + ' %'
      : String(metric.current);
    const previousText = metric.previous === null ? 'No disponible'
      : metric.unit === 'amount' ? formatReportAmount(metric.previous, previous.currency)
      : metric.unit === 'percent' ? String(metric.previous) + ' %'
      : String(metric.previous);
    let deltaText = 'No disponible';
    if (metric.current !== null && metric.previous !== null && canCompareReportMetric(comparison, metric.unit === 'count')) {
      if (metric.unit === 'amount') deltaText = formatReportAmount(metric.current - metric.previous, current.currency);
      else if (metric.unit === 'percent') deltaText = String(Number((metric.current - metric.previous).toFixed(2))) + ' puntos porcentuales';
      else deltaText = String(metric.current - metric.previous);
    } else if (!canCompareReportMetric(comparison, metric.unit === 'count')) {
      deltaText = 'Variación omitida';
    }
    return '<tr><th>' + escapeHtml(metric.label) + '</th><td>' + escapeHtml(currentText) +
      '</td><td>' + escapeHtml(previousText) + '</td><td>' + escapeHtml(deltaText) + '</td></tr>';
  }).join('');
  const categoryTable = (label: string, currentItems: readonly ReportCategory[], previousItems: readonly ReportCategory[]): string => {
    const rows = categoryUnion(currentItems, previousItems).map((item) => {
      const currentAmount = item.current ? formatReportAmount(item.current.amountMinor, current.currency) : 'Sin valor en el periodo';
      const previousAmount = item.previous ? formatReportAmount(item.previous.amountMinor, previous.currency) : 'Sin valor en el periodo comparado';
      const delta = !comparison.reason && item.current && item.previous
        ? formatReportAmount(item.current.amountMinor - item.previous.amountMinor, current.currency)
        : comparison.reason ? 'Variación omitida' : 'No comparable';
      return '<tr><td>' + escapeHtml(item.name) + '</td><td>' + escapeHtml(currentAmount) +
        '</td><td>' + escapeHtml(previousAmount) + '</td><td>' + escapeHtml(delta) + '</td></tr>';
    }).join('');
    return '<h2>' + escapeHtml(label) + '</h2><table><thead><tr><th>Categoría</th><th>Actual</th><th>Periodo comparado</th><th>Variación</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="4">Sin categorías para los periodos consultados.</td></tr>') + '</tbody></table>';
  };
  return '<header><h1>Informe financiero</h1><p class="muted">Exportación local de Personal Budget · Generado (UTC): ' +
    escapeHtml(generatedAt) + '</p></header>' +
    '<section class="metadata">' + (comparison.notice ? '<p>' + escapeHtml(comparison.notice) + '</p>' : '') +
    '<div><strong>Periodo actual:</strong> ' + escapeHtml(period.startDate + ' — ' + period.endDate) + '</div>' +
    '<div><strong>Periodo comparado:</strong> ' + escapeHtml(comparisonPeriod.startDate + ' — ' + comparisonPeriod.endDate) + '</div>' +
    '<div><strong>Ámbito de cuentas:</strong> ' + escapeHtml(scopeLabel) + '</div>' +
    '<div><strong>Cuentas:</strong> ' + escapeHtml(accountNames) + '</div>' +
    '<div><strong>Divisa actual:</strong> ' + escapeHtml(current.currency) + '</div>' +
    '<div><strong>Divisa comparada:</strong> ' + escapeHtml(previous.currency) + '</div>' +
    '</section><h2>Resumen comparativo</h2>' +
    '<table><thead><tr><th>Métrica</th><th>Actual</th><th>Periodo comparado</th><th>Variación</th></tr></thead><tbody>' + metricRows + '</tbody></table>' +
    categoryTable('Gastos por categoría', current.expensesByCategory, previous.expensesByCategory) +
    categoryTable('Ingresos por categoría', current.incomeByCategory, previous.incomeByCategory) +
    '<h2>Criterios y advertencias</h2><p>' + escapeHtml(ratesText) + '</p>' +
    (warnings.length ? '<ul>' + warnings.map((item) => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>' : '<p>Sin advertencias registradas.</p>') +
    '<div class="footer">Los importes proceden de finance-core/API y se exportan sin recalcular. No se inventan conversiones de divisa. Este documento es un informe, no una copia de seguridad ni asesoramiento financiero profesional.</div>' +
    movementAppendixHtml;
}

type PendingAnnex = { controller: AbortController; printWindow: Window | null };

function discardAnnex(annex: PendingAnnex | null): boolean {
  if (!annex) return false;
  annex.controller.abort();
  annex.printWindow?.close();
  return true;
}

function reservePrintWindow(): Window {
  const popup = window.open('', '_blank');
  if (!popup) {
    throw new Error('El navegador ha bloqueado la ventana de impresión. Permite ventanas emergentes para esta aplicación y vuelve a intentarlo.');
  }
  popup.document.write('<!doctype html><html lang="es"><meta charset="utf-8"><title>Preparando informe</title><body>Preparando el anexo de movimientos localmente…</body></html>');
  popup.document.close();
  return popup;
}

export function ReportExportPanel({ current, previous, period, comparisonPeriod, periodNotice }: ReportExportPanelProps) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [includeMovements, setIncludeMovements] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [exportError, setExportError] = useState('');
  const pendingAnnex = useRef<PendingAnnex | null>(null);
  const comparison = reportComparison(current, previous);
  const scopeLabel = current.accountScope?.label ??
    (current.accountScope?.mode === 'selected' ? 'Cuentas seleccionadas' : 'Todas las cuentas del ámbito');
  const accountNames = current.accountScope?.accountNames.join(', ') || 'No disponibles';
  const displayScope = comparison.reason === 'different-accounts' ? 'Periodo actual: ' + scopeLabel : scopeLabel;
  const exportContext = JSON.stringify([
    period.startDate, period.endDate, comparisonPeriod.startDate, comparisonPeriod.endDate, periodNotice,
    reportExportSnapshot(current), reportExportSnapshot(previous),
  ]);
  const ratesText = ratesDescription(current);
  const warnings = reportWarnings(current.warnings, previous.warnings, comparison, periodNotice);
  const warningsText = warnings.join(' | ') || 'Sin advertencias registradas.';
  const conversionCriteria = 'Importes agregados calculados por la API/finance-core en la divisa de análisis; se exportan en unidades menores sin recálculo. Los movimientos sin conversión se identifican por separado; no se inventa una equivalencia.';

  useLayoutEffect(() => {
    setPreviewOpen(false);
    setIncludeMovements(false);
    setExportMessage('');
    setExportError('');
    setExportBusy(false);
    return () => {
      discardAnnex(pendingAnnex.current);
      pendingAnnex.current = null;
    };
  }, [exportContext]);

  function closePreview(): void {
    const cancelled = discardAnnex(pendingAnnex.current);
    pendingAnnex.current = null;
    setExportBusy(false);
    setPreviewOpen(false);
    setIncludeMovements(false);
    setExportMessage(cancelled ? 'Exportación cancelada. No se ha creado ningún archivo.' : '');
    setExportError('');
  }

  function buildRows(): readonly (readonly unknown[])[] {
    const rows: (readonly unknown[])[] = [];
    const metrics = reportMetrics(current, previous).map<MetricRow>((metric) => ({
      label: metric.label, value: metric.current, previousValue: metric.previous,
      unit: metric.unit === 'amount' ? 'minor' : metric.unit === 'percent' ? 'porcentaje' : 'movimientos',
    }));
    const toRow = (type: string, metric: MetricRow): readonly unknown[] => {
      const canCompare = canCompareReportMetric(comparison, metric.unit === 'movimientos');
      const value = metric.value;
      const previousValue = comparison.sameCurrency || metric.unit !== 'minor' ? metric.previousValue : null;
      const delta = canCompare && value !== null && previousValue !== null ? value - previousValue : null;
      const deltaPercent = delta !== null && previousValue !== 0
        ? Number((delta / Math.abs(previousValue as number) * 100).toFixed(4))
        : null;
      return [
        type, period.startDate, period.endDate, comparisonPeriod.startDate, comparisonPeriod.endDate,
        displayScope, accountNames, metric.label, metric.category ?? '',
        value === null ? '' : value, metric.unit === 'minor' ? 'unidades menores (minor units)' : metric.unit,
        current.currency, 'No desglosada en informe agregado; consulta exportación de movimientos para ver divisa nativa', previousValue === null ? '' : previousValue, delta === null ? '' : delta,
        deltaPercent === null ? '' : deltaPercent, current.transactionCount,
        current.unconvertedTransactionCount ?? '', current.excludedTransferCount,
        conversionCriteria, ratesText, warningsText,
      ];
    };
    for (const metric of metrics) rows.push(toRow('resumen', metric));
    const previousCategories = new Map(previous.expensesByCategory.map((item) => [
      item.categoryId ?? item.categoryName, item,
    ]));
    for (const item of current.expensesByCategory) {
      const prior = previousCategories.get(item.categoryId ?? item.categoryName);
      rows.push(toRow('categoria', {
        label: 'Gasto por categoría',
        category: item.categoryName,
        value: item.amountMinor,
        previousValue: prior?.amountMinor ?? null,
        unit: 'minor',
      }));
    }
    return rows;
  }

  function writePdf(movements: readonly ReportMovement[], generatedAt: string, pending: PendingAnnex | null): void {
    const labels = reportMovementLabels(current, previous);
    const appendix = pending
      ? reportMovementAppendixHtml(movements, labels, current)
      : '';
    if (pending?.printWindow?.closed) throw new Error('Se cerró la ventana de impresión. Vuelve a preparar la exportación.');
    printHtmlDocument('Informe financiero', reportPrintHtml(
      current, previous, period, comparisonPeriod, displayScope, accountNames,
      comparison, warnings.filter((item) => item !== comparison.notice), ratesText, generatedAt, appendix,
    ), pending?.printWindow);
    if (pending) pending.printWindow = null;
    setExportMessage(pending
      ? 'Se ha abierto el informe imprimible con anexo. En el diálogo del navegador elige “Guardar como PDF”; los datos permanecen en este equipo.'
      : 'Se ha abierto el informe imprimible. En el diálogo del navegador elige “Guardar como PDF”; los datos permanecen en este equipo.');
  }

  function writeFile(format: 'csv' | 'json' | 'xlsx', filename: string, generatedAt: string, movements: readonly ReportMovement[], withAnnex: boolean): void {
    if (format === 'xlsx') {
      const baseSheets = reportWorkbookSheets(current, previous, period, comparisonPeriod, displayScope, accountNames, comparison, warningsText, ratesText, generatedAt);
      const sheets = withAnnex
        ? [...baseSheets, reportMovementSheet(movements, reportMovementLabels(current, previous))]
        : baseSheets;
      downloadXlsxFile(filename + '.xlsx', sheets);
    } else if (format === 'csv') {
      const headers = [
        'tipo', 'periodo_inicio', 'periodo_fin', 'comparacion_inicio', 'comparacion_fin',
        'ambito_cuentas', 'cuentas', 'metrica', 'categoria', 'valor_actual', 'unidad',
        'divisa_analisis_actual', 'divisas_nativas_por_movimiento', 'valor_periodo_anterior', 'variacion', 'variacion_pct',
        'cantidad_movimientos', 'movimientos_sin_conversion', 'traspasos_excluidos',
        'criterio_conversion', 'tipos_cambio_aplicados', 'advertencias',
      ];
      const formulaSafeColumns = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 19, 20, 21];
      const csv = serializeCsv(headers, buildRows(), formulaSafeColumns);
      downloadTextFile(filename + '.csv', csv, 'text/csv;charset=utf-8');
    } else {
      const payload = {
        schema: 'personal-budget.report-export.v1',
        generatedAt,
        period: { startDate: period.startDate, endDate: period.endDate },
        comparisonPeriod: { startDate: comparisonPeriod.startDate, endDate: comparisonPeriod.endDate },
        accountScope: current.accountScope ? {
          mode: current.accountScope.mode,
          label: scopeLabel,
          accountNames: [...current.accountScope.accountNames],
        } : { label: scopeLabel, accountNames },
        analysisCurrency: current.currency,
        comparisonCurrency: previous.currency,
        currenciesComparable: comparison.sameCurrency,
        comparisonAvailability: comparison.reason ?? 'comparable',
        conversion: {
          nativeCurrencyScope: 'El resumen agregado no desglosa los movimientos por moneda nativa; consulta la exportación de movimientos para ese detalle.',
          criteria: conversionCriteria,
          exchangeRatesUsed: [...(current.exchangeRatesUsed ?? [])],
          unconvertedTransactionCount: current.unconvertedTransactionCount ?? null,
          warnings,
        },
        current: reportSnapshot(current),
        comparison: reportSnapshot(previous),
        disclaimer: 'Exportación del resumen visible; no es una copia de seguridad ni incluye todos los datos, preferencias o el historial de Actual Budget.',
      };
      downloadTextFile(filename + '.json', JSON.stringify(payload, null, 2) + '\n', 'application/json;charset=utf-8');
    }
  }

  async function download(format: 'csv' | 'json' | 'xlsx' | 'pdf'): Promise<void> {
    if (exportBusy) return;
    setExportBusy(true);
    setExportError('');
    setExportMessage('');
    const wantsAnnex = includeMovements && (format === 'pdf' || format === 'xlsx');
    const pending: PendingAnnex | null = wantsAnnex ? { controller: new AbortController(), printWindow: null } : null;
    pendingAnnex.current = pending;
    try {
      const generatedAt = new Date().toISOString();
      const filename = 'informe-financiero-' + exportDateStamp(new Date(generatedAt));
      let movements: readonly ReportMovement[] = [];
      if (pending) {
        // Reserve synchronously before the optional asynchronous local request.
        if (format === 'pdf') pending.printWindow = reservePrintWindow();
        const limit = format === 'pdf' ? 1_000 : 10_000;
        setExportMessage('Consultando los movimientos del periodo y verificando que el conjunto esté completo…');
        movements = await fetchReportMovements(current.accountScope, period, limit, pending.controller.signal);
        pending.controller.signal.throwIfAborted();
      }
      if (format === 'pdf') {
        writePdf(movements, generatedAt, pending);
        return;
      }
      writeFile(format, filename, generatedAt, movements, Boolean(pending));
      setExportMessage('Descarga iniciada en el navegador. El archivo no se guarda en el servidor ni se envía a terceros.');
    } catch (error) {
      if (!pending?.controller.signal.aborted) {
        pending?.printWindow?.close();
        setExportError(error instanceof Error ? error.message : 'No se ha podido generar la exportación del informe.');
      }
    } finally {
      if (!pending?.controller.signal.aborted) {
        pendingAnnex.current = null;
        setExportBusy(false);
      }
    }
  }

  return <ReportExportControls current={current} period={period} comparisonPeriod={comparisonPeriod} periodNotice={periodNotice}
    previewOpen={previewOpen} exportBusy={exportBusy} includeMovements={includeMovements}
    exportMessage={exportMessage} exportError={exportError} comparisonNotice={comparison.notice} scopeLabel={displayScope}
    accountNames={accountNames} ratesText={ratesText} warningsText={warningsText}
    onOpen={() => setPreviewOpen(true)} onClose={closePreview} onDownload={(format) => { void download(format); }}
    onAnnexChange={(value) => { setIncludeMovements(value); setExportError(''); setExportMessage(''); }} />;
}
