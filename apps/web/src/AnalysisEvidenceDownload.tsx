import { useId, useState } from 'react';
import { type Evidence } from './analysis-evidence.js';
import { buildCitedEvidenceCsv } from './analysis-evidence-export.js';
import { downloadTextFile } from './export-utils.js';

export function AnalysisEvidenceDownload({ evidence, ids }: { evidence: Evidence; ids?: readonly string[] | undefined }) {
  const [notice, setNotice] = useState('');
  const privacyHint = useId();
  const report = buildCitedEvidenceCsv(evidence, ids);
  if (!report) return null;
  return <details className="assistant-model-details">
    <summary>Descargar cifras citadas</summary>
    <p>El CSV incluye {report.rowCount} {report.rowCount === 1 ? 'fila' : 'filas'} de los cálculos citados, con sus fechas y la cobertura disponible. Puede incluir nombres de categorías,
      pero no nombres de cuentas, movimientos ni el texto de la pregunta.</p>
    <p id={privacyHint} className="section-footnote">La aplicación no envía el archivo. Contiene cifras privadas: revisa con quién lo compartes.</p>
    <button className="button secondary" type="button" aria-describedby={privacyHint} onClick={() => {
      try {
        downloadTextFile(report.filename, report.csv, 'text/csv;charset=utf-8');
        setNotice('Descarga solicitada.');
      } catch {
        setNotice('No se pudo iniciar la descarga.');
      }
    }}>Descargar CSV de evidencia</button>
    <p role="status">{notice}</p>
  </details>;
}
