import { useState, useLayoutEffect, useRef } from 'react';
import { formatMoney } from './finance-format.js';
import {
  requestJson,
  transactionDescription,
  type MovementManagerProps,
  type MovementTransaction,
} from './movement-data.js';
import {
  downloadTextFile,
  downloadXlsxFile,
  exportDateStamp,
  escapeHtml,
  printHtmlDocument,
  serializeCsv,
  type XlsxCellValue,
  type XlsxSheet,
} from './export-utils.js';
interface MovementExportPreview {
  rows: readonly MovementTransaction[];
  generatedAt: string;
  filters: {
    startDate: string;
    endDate: string;
    account: string;
    accountId: string | null;
    category: string;
    categoryId: string | null;
    search: string;
    uncategorizedOnly: boolean;
    sortBy: MovementManagerProps['sortKey'];
    sortOrder: 'asc' | 'desc';
    accountScope: string;
  };
}
function excelDateValue(value: string): Date | string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : value;
}

function exportedMajorAmount(value: number | null | undefined, currency: string | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || !currency || !/^[A-Za-z]{3}$/.test(currency.trim())) return null;
  // Actual movements and their analysis conversions use two implied decimal places.
  return value / 100;
}

function exportedAmountText(
  value: number | null | undefined,
  currency: string | null | undefined,
  locale: 'es-ES' | 'en-GB',
): string {
  if (value === null || value === undefined) return 'No disponible';
  if (!currency) return String(value) + ' unidades menores; divisa no disponible';
  if (exportedMajorAmount(value, currency) === null) {
    return String(value) + ' unidades menores; importe principal no representable';
  }
  return formatMoney(value, currency, locale);
}

function exportMetadata(item: MovementTransaction): XlsxCellValue[] {
  return [
    item.conversion?.rate ?? null,
    item.conversion?.effectiveDate ? excelDateValue(item.conversion.effectiveDate) : null,
    item.conversion?.source ?? null,
    item.notes ?? null,
    Boolean(item.cleared),
    item.id,
    item.transfer_id ?? null,
    item.parent_id ?? null,
    item.parent_transaction_id ?? null,
    Boolean(item.is_parent),
    Boolean(item.is_child),
    Boolean(item.is_split_child),
  ];
}

function movementWorkbookSheets(
  preview: MovementExportPreview,
  accountNames: ReadonlyMap<string, string>,
  categoryNames: ReadonlyMap<string, string>,
): readonly XlsxSheet[] {
  const headings = [
    'Fecha',
    'Concepto',
    'Cuenta',
    'Categoría',
    'Importe nativo',
    'Divisa nativa',
    'Importe nativo (unidades menores)',
    'Importe de análisis',
    'Divisa de análisis',
    'Importe análisis (unidades menores)',
    'Tipo de cambio',
    'Fecha de conversión',
    'Fuente de conversión',
    'Notas',
    'Conciliado',
    'ID movimiento',
    'ID transferencia',
    'ID padre',
    'ID movimiento padre',
    'Es padre',
    'Es hijo',
    'Es parte de desglose',
  ];
  const rows: XlsxCellValue[][] = [headings];
  let missingNativeScale = 0;
  let missingAnalysisScale = 0;
  for (const item of preview.rows) {
    const nativeCurrency = item.currencyCode ?? item.currency_code ?? null;
    const analysisCurrency = item.displayCurrency ?? null;
    const nativeMajor = exportedMajorAmount(item.amount, nativeCurrency);
    const analysisMajor = exportedMajorAmount(item.displayAmountMinor, analysisCurrency);
    if (nativeMajor === null) missingNativeScale += 1;
    if (item.displayAmountMinor !== null && item.displayAmountMinor !== undefined && analysisMajor === null) {
      missingAnalysisScale += 1;
    }
    rows.push([
      excelDateValue(item.date),
      transactionDescription(item),
      accountNames.get(item.account) ?? 'Cuenta desconocida',
      categoryNames.get(item.category ?? '') ?? '',
      nativeMajor,
      nativeCurrency,
      item.amount,
      analysisMajor,
      analysisCurrency,
      item.displayAmountMinor ?? null,
      ...exportMetadata(item),
    ]);
  }
  const notesRows: XlsxCellValue[][] = [
    ['Criterio', 'Detalle'],
    ['Generado (UTC)', preview.generatedAt],
    ['Periodo', preview.filters.startDate + ' — ' + preview.filters.endDate],
    ['Ámbito de cuentas', preview.filters.accountScope],
    ['Cuenta', preview.filters.account],
    ['Categoría', preview.filters.category],
    ['Búsqueda', preview.filters.search || 'Sin búsqueda textual'],
    ['Filtro sin categoría', preview.filters.uncategorizedOnly ? 'Sí' : 'No'],
    ['Orden', preview.filters.sortBy + ' (' + preview.filters.sortOrder + ')'],
    ['Registros exportados', preview.rows.length],
    [
      'Importe nativo',
      'La columna Importe nativo usa los dos decimales implícitos de Actual cuando se conoce la divisa y el entero es seguro. Se conserva siempre el entero original en unidades menores.',
    ],
    [
      'Importe de análisis',
      'La columna Importe de análisis usa la misma escala de dos decimales cuando la API proporciona un importe convertido seguro y la divisa de análisis. No se crea ninguna conversión durante la exportación.',
    ],
    [
      'Importes nativos no representables',
      'Importes nativos sin divisa válida o entero seguro: ' +
        missingNativeScale +
        '. Sus unidades menores originales se conservan; el importe principal queda vacío.',
    ],
    [
      'Importes de análisis no representables',
      'Importes de análisis con conversión, pero sin divisa válida o entero seguro: ' +
        missingAnalysisScale +
        '. No se sustituyen por cero.',
    ],
    ['Seguridad de celdas', 'Todos los campos de texto se serializan como texto, nunca como fórmulas.'],
    [
      'Limitación',
      'Este archivo contiene los movimientos incluidos por los filtros; no constituye una copia de seguridad completa ni incluye toda la configuración del presupuesto o de la aplicación.',
    ],
  ];
  return [
    {
      name: 'Movimientos',
      rows,
      widths: [14, 34, 24, 24, 18, 14, 24, 18, 18, 25, 16, 18, 22, 36, 14, 38, 38, 38, 38, 12, 12, 18],
      headerRows: [1],
      filterHeaderRow: 1,
    },
    {
      name: 'Notas y criterios',
      rows: notesRows,
      widths: [30, 100],
      headerRows: [1],
    },
  ];
}

function movementPrintHtml(
  preview: MovementExportPreview,
  accountNames: ReadonlyMap<string, string>,
  categoryNames: ReadonlyMap<string, string>,
  locale: 'es-ES' | 'en-GB',
): string {
  const rows = preview.rows
    .map((item) => {
      const currency = item.currencyCode ?? item.currency_code ?? null;
      const analysis =
        item.displayAmountMinor === null || item.displayAmountMinor === undefined
          ? 'No disponible'
          : exportedAmountText(item.displayAmountMinor, item.displayCurrency, locale);
      const details = [
        accountNames.get(item.account) ?? 'Cuenta desconocida',
        categoryNames.get(item.category ?? '') ?? 'Sin categoría',
      ]
        .map(escapeHtml)
        .join(' · ');
      const notes = item.notes ? '<br><small>Notas: ' + escapeHtml(item.notes) + '</small>' : '';
      const conversion = item.conversion?.warning ? '<br><small>' + escapeHtml(item.conversion.warning) + '</small>' : '';
      return (
        '<tr><td class="nowrap">' +
        escapeHtml(item.date) +
        '</td><td><strong>' +
        escapeHtml(transactionDescription(item)) +
        '</strong><br><small>' +
        details +
        '</small>' +
        notes +
        conversion +
        '</td><td class="numeric">' +
        escapeHtml(exportedAmountText(item.amount, currency, locale)) +
        '</td><td class="numeric">' +
        escapeHtml(analysis) +
        '</td><td>' +
        escapeHtml(item.cleared ? 'Conciliado' : 'Pendiente') +
        '</td></tr>'
      );
    })
    .join('');
  return (
    '<header><h1>Movimientos financieros</h1><p class="muted">Exportación local de Personal Budget · Generado (UTC): ' +
    escapeHtml(preview.generatedAt) +
    '</p></header>' +
    '<section class="metadata">' +
    '<div><strong>Periodo:</strong> ' +
    escapeHtml(preview.filters.startDate + ' — ' + preview.filters.endDate) +
    '</div>' +
    '<div><strong>Ámbito de cuentas:</strong> ' +
    escapeHtml(preview.filters.accountScope) +
    '</div>' +
    '<div><strong>Cuenta:</strong> ' +
    escapeHtml(preview.filters.account) +
    '</div>' +
    '<div><strong>Categoría:</strong> ' +
    escapeHtml(preview.filters.category) +
    '</div>' +
    '<div><strong>Búsqueda:</strong> ' +
    escapeHtml(preview.filters.search || 'Sin búsqueda textual') +
    '</div>' +
    '<div><strong>Movimientos:</strong> ' +
    preview.rows.length +
    '</div>' +
    '</section><div class="notice">Se incluyen solo los filtros indicados. La divisa nativa y la conversión de análisis aparecen separadas; cuando no hay conversión válida se indica como no disponible. Los importes de análisis no se recalculan al exportar.</div>' +
    '<table><thead><tr><th>Fecha</th><th>Concepto, cuenta y categoría</th><th>Importe nativo</th><th>Importe de análisis</th><th>Conciliación</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="5">Sin movimientos.</td></tr>') +
    '</tbody></table>' +
    '<div class="footer">El documento contiene movimientos incluidos en los filtros; no es una copia de seguridad. La generación se realiza localmente y no envía los datos a terceros.</div>'
  );
}

const pageLimit = 200;

async function firstExportPage(filters: URLSearchParams, controller: AbortController) {
  const first = await requestJson<MovementTransaction[]>('/api/v1/transactions?' + filters.toString(), {
    signal: controller.signal,
  });
  if (!first.response.ok || !first.payload.data) {
    throw new Error(first.payload.error?.message ?? 'No se han podido consultar los movimientos para exportar.');
  }
  const expected = first.payload.pagination?.total ?? first.payload.data.length;
  if (!Number.isSafeInteger(expected) || expected < 0) {
    throw new Error('La API devolvió un total de movimientos no válido; no se ha creado ningún archivo.');
  }
  if (expected === 0) {
    throw new Error('No hay movimientos que coincidan con los filtros. No se ha creado ningún archivo.');
  }
  const maxExport = 10_000;
  if (expected > maxExport) {
    throw new Error(
      'El resultado incluye ' +
        expected +
        ' movimientos. Acota el periodo o los filtros a ' +
        maxExport +
        ' movimientos o menos para exportar de forma segura.',
    );
  }
  return { rows: first.payload.data, expected };
}

export async function exportRows(filters: URLSearchParams, controller: AbortController) {
  const { rows, expected } = await firstExportPage(filters, controller);
  const allRows = [...rows];
  for (let offset = pageLimit; offset < expected; offset += pageLimit) {
    filters.set('offset', String(offset));
    const { response, payload } = await requestJson<MovementTransaction[]>('/api/v1/transactions?' + filters.toString(), {
      signal: controller.signal,
    });
    if (
      !response.ok ||
      !payload.data ||
      payload.data.length === 0 ||
      (payload.pagination && payload.pagination.total !== expected)
    ) {
      throw new Error(
        payload.error?.message ?? 'La consulta exportable cambió o quedó incompleta; no se ha generado ningún archivo.',
      );
    }
    allRows.push(...payload.data);
  }
  const uniqueIds = new Set(allRows.map((item) => item.id));
  if (allRows.length !== expected || uniqueIds.size !== expected) {
    throw new Error(
      'El total o los IDs consultados cambiaron durante la exportación. Ajusta los filtros y vuelve a intentarlo.',
    );
  }
  return allRows;
}

export function useMovementExport(
  props: MovementManagerProps,
  accountNames: Map<string, string>,
  categoryNames: Map<string, string>,
) {
  const {
    locale,
    startDate,
    endDate,
    accountFilter,
    categoryFilter,
    searchText,
    uncategorizedOnly,
    sortKey,
    sortAscending,
    filterKey,
    accountScopeLabel,
  } = props;
  const active = useRef<AbortController | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [exportError, setExportError] = useState('');
  const [exportPreview, setExportPreview] = useState<MovementExportPreview | null>(null);

  useLayoutEffect(() => {
    setExportBusy(false);
    setExportMessage('');
    setExportError('');
    setExportPreview(null);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [filterKey]);

  async function prepareExport(): Promise<void> {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setExportBusy(true);
    setExportMessage('');
    setExportError('');
    setExportPreview(null);
    try {
      const filters = new URLSearchParams({
        startDate,
        endDate,
        limit: String(pageLimit),
        offset: '0',
        sortBy: sortKey,
        order: sortAscending ? 'asc' : 'desc',
      });
      if (accountFilter !== 'all') filters.set('accountId', accountFilter);
      if (categoryFilter !== 'all') filters.set('categoryId', categoryFilter);
      if (uncategorizedOnly) filters.set('uncategorized', 'true');
      if (searchText.trim()) filters.set('search', searchText.trim());
      const allRows = await exportRows(filters, controller);
      const filterSnapshot: MovementExportPreview['filters'] = {
        startDate,
        endDate,
        account:
          accountFilter === 'all'
            ? 'Todas las cuentas del ámbito (' + accountScopeLabel + ')'
            : (accountNames.get(accountFilter) ?? 'Cuenta seleccionada'),
        accountId: accountFilter === 'all' ? null : accountFilter,
        category:
          categoryFilter === 'all'
            ? 'Todas las categorías'
            : (categoryNames.get(categoryFilter) ?? 'Categoría seleccionada'),
        categoryId: categoryFilter === 'all' ? null : categoryFilter,
        search: searchText.trim(),
        uncategorizedOnly,
        sortBy: sortKey,
        sortOrder: sortAscending ? 'asc' : 'desc',
        accountScope: accountScopeLabel,
      };
      if (controller.signal.aborted) return;
      setExportPreview({ rows: allRows, generatedAt: new Date().toISOString(), filters: filterSnapshot });
      setExportMessage(
        'Previsualización preparada para ' +
          allRows.length +
          (allRows.length === 1 ? ' movimiento.' : ' movimientos.') +
          ' Todavía no se ha creado ningún archivo; confirma el formato para descargarlo.',
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      setExportPreview(null);
      setExportError(error instanceof Error ? error.message : 'No se ha podido preparar la exportación.');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setExportBusy(false);
      }
    }
  }

  async function downloadExport(format: 'csv' | 'json' | 'xlsx' | 'pdf'): Promise<void> {
    if (!exportPreview || active.current) return;
    const controller = format === 'pdf' ? new AbortController() : null;
    if (controller) { active.current = controller; setExportBusy(true); setExportMessage(''); }
    setExportError('');
    try {
      const filename = 'movimientos-filtrados-' + exportDateStamp(new Date(exportPreview.generatedAt));
      if (format === 'pdf') {
        const maxPdfRows = 1_000;
        if (exportPreview.rows.length > maxPdfRows) {
          throw new Error(
            'El PDF contiene ' +
              exportPreview.rows.length +
              ' movimientos. Acota los filtros a ' +
              maxPdfRows +
              ' movimientos o menos para evitar un documento excesivo. Excel admite hasta 10.000 movimientos por exportación.',
          );
        }
        await printHtmlDocument('Movimientos financieros', movementPrintHtml(exportPreview, accountNames, categoryNames, locale), undefined, controller?.signal);
        controller?.signal.throwIfAborted();
        setExportMessage(
          'Se ha abierto el listado imprimible. En el diálogo del navegador elige “Guardar como PDF”; los datos permanecen en este equipo.',
        );
        return;
      }
      if (format === 'xlsx') {
        downloadXlsxFile(filename + '.xlsx', movementWorkbookSheets(exportPreview, accountNames, categoryNames));
      } else if (format === 'csv') {
        const headers = [
          'fecha',
          'concepto',
          'cuenta',
          'categoria',
          'importe_minor',
          'divisa_nativa',
          'importe_analisis_minor',
          'divisa_analisis',
          'tipo_cambio',
          'fecha_conversion',
          'fuente_conversion',
          'notas',
          'conciliado',
          'id_movimiento',
          'id_transferencia',
          'id_padre',
          'id_movimiento_padre',
        ];
        const rows = exportPreview.rows.map((item) => [
          item.date,
          transactionDescription(item),
          accountNames.get(item.account) ?? 'Cuenta desconocida',
          categoryNames.get(item.category ?? '') ?? '',
          item.amount,
          item.currencyCode ?? item.currency_code ?? '',
          item.displayAmountMinor ?? '',
          item.displayCurrency ?? '',
          item.conversion?.rate ?? '',
          item.conversion?.effectiveDate ?? '',
          item.conversion?.source ?? '',
          item.notes ?? '',
          item.cleared ? 'sí' : 'no',
          item.id,
          item.transfer_id ?? '',
          item.parent_id ?? '',
          item.parent_transaction_id ?? '',
        ]);
        const formulaSafeColumns = [0, 1, 2, 3, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
        const csv = serializeCsv(headers, rows, formulaSafeColumns);
        downloadTextFile(filename + '.csv', csv, 'text/csv;charset=utf-8');
      } else {
        const payload = {
          schema: 'personal-budget.transactions-export.v1',
          generatedAt: exportPreview.generatedAt,
          filters: exportPreview.filters,
          recordCount: exportPreview.rows.length,
          amountConvention: {
            amountMinor:
              'Entero en unidades menores de la divisa nativa de cada movimiento; conserva la precisión y el signo originales.',
            analysisAmountMinor:
              'Importe convertido por la API a la divisa de análisis cuando existe conversión válida; null si no está disponible.',
            conversionRate: 'Tasa y metadatos de conversión informados por la API; no se recalculan durante la exportación.',
          },
          transactions: exportPreview.rows.map((item) => ({
            id: item.id,
            date: item.date,
            description: transactionDescription(item),
            accountId: item.account,
            accountName: accountNames.get(item.account) ?? null,
            categoryId: item.category ?? null,
            categoryName: categoryNames.get(item.category ?? '') ?? null,
            amountMinor: item.amount,
            nativeCurrency: item.currencyCode ?? item.currency_code ?? null,
            analysisAmountMinor: item.displayAmountMinor ?? null,
            analysisCurrency: item.displayCurrency ?? null,
            conversion: item.conversion ? { ...item.conversion } : null,
            notes: item.notes ?? null,
            cleared: Boolean(item.cleared),
            transferId: item.transfer_id ?? null,
            parentId: item.parent_id ?? null,
            parentTransactionId: item.parent_transaction_id ?? null,
            isParent: Boolean(item.is_parent),
            isChild: Boolean(item.is_child),
            isSplitChild: Boolean(item.is_split_child),
            subtransactionIds: item.subtransactions?.map((child) => child.id) ?? [],
          })),
          disclaimer:
            'Exportación de los movimientos consultados; no es una copia de seguridad completa y no incluye configuración, historial ni todos los datos privados del presupuesto.',
        };
        downloadTextFile(filename + '.json', JSON.stringify(payload, null, 2) + '\n', 'application/json;charset=utf-8');
      }
      setExportMessage('Descarga iniciada en el navegador. El archivo no se guarda en el servidor ni se envía a terceros.');
    } catch (error) {
      if (!controller?.signal.aborted) setExportError(error instanceof Error ? error.message : 'No se ha podido generar el archivo de exportación.');
    } finally {
      if (controller && active.current === controller) { active.current = null; setExportBusy(false); }
    }
  }

  function cancelExport(): void {
    active.current?.abort();
    active.current = null;
    setExportBusy(false);
    setExportPreview(null);
    setExportMessage('Previsualización cancelada; no se ha creado ningún archivo.');
    setExportError('');
  }

  return {
    exportBusy,
    exportMessage,
    exportError,
    exportPreview,
    prepareExport,
    downloadExport,
    cancelExport,
  };
}
