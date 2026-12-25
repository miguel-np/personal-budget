import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import type { ReportExportPanelProps } from './ReportExportPanel.js';

interface ExportControlsProps extends Omit<ReportExportPanelProps, 'previous'> {
  previewOpen: boolean; exportBusy: boolean; includeMovements: boolean; exportMessage: string; exportError: string;
  comparisonNotice: string | null; scopeLabel: string; accountNames: string; ratesText: string; warningsText: string;
  onOpen: () => void; onClose: () => void; onDownload: (format: 'csv' | 'json' | 'xlsx' | 'pdf') => void;
  onAnnexChange: (value: boolean) => void;
}

export function ReportExportControls({
  current, period, comparisonPeriod, periodNotice, previewOpen, exportBusy, includeMovements, exportMessage, exportError,
  comparisonNotice, scopeLabel, accountNames, ratesText, warningsText, onOpen, onClose, onDownload, onAnnexChange,
}: ExportControlsProps) {
  const previewId = useId();
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const prepareButton = useRef<HTMLButtonElement>(null);
  const restorePrepareFocus = useRef(false);
  useEffect(() => {
    if (previewOpen) previewHeading.current?.focus();
  }, [previewOpen]);

  useLayoutEffect(() => {
    if (!previewOpen && restorePrepareFocus.current) {
      restorePrepareFocus.current = false;
      prepareButton.current?.focus();
    }
  }, [previewOpen]);

  function closePreview(): void {
    restorePrepareFocus.current = true;
    onClose();
  }

  return (
    <section className="panel report-export-panel" aria-label="Exportación de informes">
      <div className="panel-heading">
        <h3 id="reports-export-heading" tabIndex={-1}>Exportar informe</h3>
        <button ref={prepareButton} className="button secondary" type="button" aria-expanded={previewOpen} aria-controls={previewId}
          disabled={exportBusy} onClick={() => { if (previewOpen) closePreview(); else onOpen(); }}>
          {previewOpen ? 'Ocultar previsualización' : 'Preparar exportación del informe'}
        </button>
      </div>
      <p className="setting-hint">Exporta el resumen comparativo y el gasto por categoría que aparecen en esta pantalla. Los datos se preparan en este navegador; no se envían a servicios externos.</p>
      <div id={previewId} hidden={!previewOpen}>
        {previewOpen ? (
          <section className="confirmation-panel export-preview" aria-label="Previsualización de exportación del informe">
            <h4 ref={previewHeading} tabIndex={-1}>Previsualización: aún no se ha creado ningún archivo</h4>
            <dl className="export-preview-metadata">
              <div><dt>Periodo actual</dt><dd>{period.startDate} — {period.endDate}</dd></div>
              <div><dt>Periodo comparado</dt><dd>{comparisonPeriod.startDate} — {comparisonPeriod.endDate}</dd></div>
              <div><dt>Ámbito de cuentas</dt><dd>{scopeLabel}</dd></div>
              <div><dt>Cuentas</dt><dd>{accountNames}</dd></div>
              <div><dt>Divisa de análisis</dt><dd>{current.currency}</dd></div>
            </dl>
            <details className="report-export-criteria"><summary>Contenido, conversiones y avisos</summary>
            <dl className="export-preview-metadata">
              <div><dt>Divisas nativas por movimiento</dt><dd>No se desglosan en el resumen agregado; exporta los movimientos para consultar la moneda original; este informe agregado expresa los importes en la divisa de análisis.</dd></div>
              <div><dt>Contenido</dt><dd>9 indicadores, {current.expensesByCategory.length} {current.expensesByCategory.length === 1 ? 'categoría' : 'categorías'} de gasto y {current.incomeByCategory.length} {current.incomeByCategory.length === 1 ? 'categoría' : 'categorías'} de ingreso; CSV y JSON conservan los enteros originales (dos decimales implícitos en cualquier divisa). Excel y la vista imprimible muestran los importes como en pantalla.</dd></div>
              <div><dt>Conversión</dt><dd>{ratesText}</dd></div>
              <div><dt>Advertencias</dt><dd>{warningsText}</dd></div>
            </dl>
            </details>
            {comparisonNotice ? <p className="form-alert warning" role="status">{comparisonNotice}</p> : null}
            {periodNotice ? <p className="form-alert">{periodNotice}</p> : null}
            <label className="check-field"><input type="checkbox" checked={includeMovements} disabled={exportBusy} onChange={(event) => onAnnexChange(event.currentTarget.checked)} /> Incluir anexo con movimientos del periodo actual en PDF/XLSX</label>
            <p className="setting-hint">El anexo respeta el ámbito de cuentas: hasta 1.000 movimientos en PDF y 10.000 en Excel. CSV y JSON conservan solo el informe agregado.</p>
            <div className="button-row">
              <button className="button primary" type="button" disabled={exportBusy} onClick={() => onDownload('pdf')}>{exportBusy ? 'Preparando…' : 'Imprimir / Guardar como PDF'}</button>
              <button className="button secondary" type="button" disabled={exportBusy} onClick={() => onDownload('xlsx')}>{exportBusy ? 'Preparando…' : 'Descargar libro Excel (XLSX)'}</button>
              <button className="button secondary" type="button" disabled={exportBusy} onClick={() => onDownload('csv')}>Descargar informe CSV</button>
              <button className="button secondary" type="button" disabled={exportBusy} onClick={() => onDownload('json')}>Descargar informe JSON</button>
              <button className="button secondary" type="button" onClick={closePreview}>Cancelar</button>
            </div>
          </section>
        ) : null}
      </div>
      {exportError ? <p className="form-alert error" role="alert">{exportError}</p> : null}
      {exportMessage ? <p className="form-alert" role="status">{exportMessage}</p> : null}
    </section>
  );
}
