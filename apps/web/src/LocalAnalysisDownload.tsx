import { useId, useState } from 'react';
import { type Evidence } from './analysis-evidence.js';
import { buildLocalAnalysisCsv } from './analysis-evidence-export.js';
import { downloadTextFile } from './export-utils.js';

export function LocalAnalysisDownload({ evidence, scopeMode }: { evidence: Evidence; scopeMode: unknown }) {
  const contentsId = useId();
  const [notice, setNotice] = useState('');
  const report = buildLocalAnalysisCsv(evidence, scopeMode);
  if (!report) return null;

  return <details className="assistant-model-details">
    <summary>Descargar cálculos del análisis local</summary>
    <p id={contentsId}>Ámbito: {report.scope}. El CSV incluye los cálculos completos, sus referencias, periodos y cobertura. Puede incluir nombres de categorías.
      Excluye las cifras aisladas de comparaciones incompletas, los nombres e identificadores de cuentas, el detalle de movimientos, tu pregunta y el plan.
      El archivo contiene cifras privadas y la aplicación no lo envía.</p>
    <button className="button secondary" type="button" aria-describedby={contentsId} onClick={() => {
      try {
        downloadTextFile(report.filename, report.csv, 'text/csv;charset=utf-8');
        setNotice('Descarga solicitada.');
      } catch {
        setNotice('No se pudo iniciar la descarga.');
      }
    }}>Descargar CSV de cálculos</button>
    <p role="status">{notice}</p>
  </details>;
}
