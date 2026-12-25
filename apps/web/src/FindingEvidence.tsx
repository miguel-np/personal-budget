import { formatEvidence, type EvidenceFinding } from './intelligence-evidence-format.js';

interface FindingEvidenceProps extends EvidenceFinding {
  readonly evidence: readonly { label: string; value: string | number; source: string; rule: string }[];
  readonly priorityReason: string;
  readonly limitations: readonly string[];
}

export function FindingEvidence({ finding }: { finding: FindingEvidenceProps }) {
  return <>
    <details className="intelligence-evidence">
      <summary>Ver evidencia y criterio</summary>
      <dl>
        {finding.evidence.map((item, index) => (
          <div key={item.label + '-' + index}>
            <dt>{item.label}</dt><dd>{formatEvidence(item.value, item.label, finding)}</dd>
            <small>{item.rule} · Fuente: {item.source}</small>
          </div>
        ))}
      </dl>
      <p className="intelligence-priority-reason"><strong>Por qué esta prioridad:</strong> {finding.priorityReason}</p>
    </details>
    {finding.limitations.length ? (
      <details className="intelligence-limitations">
        <summary>Limitaciones ({finding.limitations.length})</summary>
        <ul>{finding.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul>
      </details>
    ) : null}
  </>;
}
