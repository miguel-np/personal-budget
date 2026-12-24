import { escapeHtml } from './export-utils.js';
import { formatReportLedgerAmount } from './report-export-amounts.js';
import type { ReportMovement } from './report-export-movements.js';

export function reportMovementAppendixHtml(
  movements: readonly ReportMovement[],
  labels: { accounts: ReadonlyMap<string, string>; categories: ReadonlyMap<string, string> },
  current: { startDate: string; endDate: string },
  locale: 'es-ES' | 'en-GB',
): string {
  const rows = movements.map((item) => {
    const currency = item.currencyCode ?? item.currency_code ?? null;
    const description = item.imported_payee?.trim() || item.payee_name?.trim() || item.notes?.trim() || 'Movimiento sin concepto';
    const native = currency ? (() => {
      try { return formatReportLedgerAmount(item.amount, currency, locale); }
      catch { return String(item.amount) + ' unidades menores; precisión desconocida'; }
    })() : String(item.amount) + ' unidades menores; divisa desconocida';
    const analysis = item.displayAmountMinor === null || item.displayAmountMinor === undefined
      ? 'No disponible'
      : (() => {
        try { return formatReportLedgerAmount(item.displayAmountMinor as number, item.displayCurrency ?? '', locale); }
        catch { return 'No disponible; importe original en unidades menores'; }
      })();
    return '<tr><td class="nowrap">' + escapeHtml(item.date) + '</td><th scope="row">' + escapeHtml(description) +
      '</th><td>' + escapeHtml(labels.accounts.get(item.account) ?? item.account) +
      '</td><td>' + escapeHtml(labels.categories.get(item.category ?? '') ?? item.category ?? 'Sin categoría') +
      '</td><td class="numeric">' + escapeHtml(native) + '</td><td>' + escapeHtml(currency ?? 'Desconocida') +
      '</td><td class="numeric">' + escapeHtml(analysis) + '</td><td>' +
      escapeHtml(item.cleared ? 'Conciliado' : 'Pendiente') + '</td></tr>';
  }).join('');
  return '<section class="appendix"><h2 id="report-annex-heading">Anexo de movimientos del periodo actual</h2>' +
    '<p class="muted">Movimientos incluidos: ' + movements.length + '. Periodo: ' +
    escapeHtml(current.startDate + ' — ' + current.endDate) +
    '. El anexo sigue el ámbito de cuentas del informe. Los importes nativos y de análisis se muestran por separado.</p>' +
    '<table aria-labelledby="report-annex-heading"><thead><tr><th scope="col">Fecha</th><th scope="col">Concepto</th><th scope="col">Cuenta</th><th scope="col">Categoría</th><th scope="col">Importe nativo</th><th scope="col">Divisa</th><th scope="col">Importe de análisis</th><th scope="col">Conciliación</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="8">No hay movimientos para el periodo y ámbito seleccionados.</td></tr>') +
    '</tbody></table><p class="footer">Los importes proceden de la API local. Las conversiones no disponibles se dejan como tales; no se crean tipos de cambio durante la exportación.</p></section>';
}
