import { useLayoutEffect, useId, useRef, useState } from 'react';
import { type Evidence } from './analysis-evidence.js';
import { buildCitedEvidenceCsv, buildCitedEvidencePrint } from './analysis-evidence-export.js';
import { downloadTextFile, printHtmlDocument } from './export-utils.js';

export function AnalysisEvidenceDownload({ evidence, ids, effectiveMode }: { evidence: Evidence; ids?: readonly string[] | undefined; effectiveMode?: unknown }) {
  const [notice, setNotice] = useState('');
  const [printing, setPrinting] = useState(false);
  const printController = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => { printController.current?.abort(); }, []);
  const privacyHint = useId();
  const report = buildCitedEvidenceCsv(evidence, ids, effectiveMode);
  if (!report) return null;
  async function print() {
    if (printController.current) return;
    const printable = buildCitedEvidencePrint(evidence, ids, effectiveMode);
    if (!printable) return;
    const controller = new AbortController();
    printController.current = controller;
    setPrinting(true);
    setNotice('Preparando la vista de impresión…');
    try {
      await printHtmlDocument(printable.title, printable.body, undefined, controller.signal);
      controller.signal.throwIfAborted();
      setNotice('Elige Guardar como PDF en el cuadro de impresión del navegador.');
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : 'No se pudo abrir la vista de impresión.');
    } finally {
      printController.current = null;
      if (!controller.signal.aborted) setPrinting(false);
    }
  }

  return <details className="assistant-model-details">
    <summary>Descargar o imprimir cifras citadas</summary>
    <p>La descarga o impresión incluye {report.rowCount} {report.rowCount === 1 ? 'fila' : 'filas'} de los cálculos citados, con sus fechas y la cobertura disponible. Puede incluir nombres de categorías,
      pero no nombres ni identificadores de cuentas, movimientos ni el texto de la pregunta.</p>
    <p className="section-footnote">Ámbito de cuentas: {report.scope}</p>
    <p id={privacyHint} className="section-footnote">La aplicación no envía el archivo. Contiene cifras privadas: revisa con quién lo compartes.</p>
    <div className="assistant-evidence-links">
      <button className="button secondary" type="button" aria-describedby={privacyHint} aria-disabled={printing} onClick={() => {
      if (printController.current) return;
      try {
        downloadTextFile(report.filename, report.csv, 'text/csv;charset=utf-8');
        setNotice('Descarga solicitada.');
      } catch {
        setNotice('No se pudo iniciar la descarga.');
      }
      }}>Descargar CSV de evidencia</button>
      <button className="button secondary" type="button" aria-describedby={privacyHint} aria-disabled={printing} onClick={() => { void print(); }}>Imprimir / Guardar como PDF</button>
    </div>
    <p role="status">{notice}</p>
  </details>;
}
