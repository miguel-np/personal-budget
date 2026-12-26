import type { ProviderModel, ProviderStatus } from './assistant-provider-types.js';
import { evidenceProviderConfigured, readModelEvidence, type AdvancedModelCapability, type ModelEvidenceKind, type ModelEvidenceV1 } from './provider-model-evidence.js';

function capabilityLabel(model: ProviderModel, capability: AdvancedModelCapability, kind: ModelEvidenceKind, evidence: ModelEvidenceV1 | null): string {
  const support = model.capabilitySupport?.[capability];
  const implemented = model.capabilities?.[capability];
  if (support === 'supported' && implemented === true && evidence?.advanced[capability] === 'operator-declared') return 'con soporte declarado, sin comprobar aquí';
  if (support === 'unsupported' || implemented === false) return kind === 'compatible' ? 'sin habilitar para este modelo' : 'no disponible en el adaptador';
  return 'sin verificar para este modelo';
}

function textCapabilityLabel(provider: ProviderStatus, model: ProviderModel, evidence: ModelEvidenceV1 | null): string {
  const textGeneration = model.capabilities?.textGeneration;
  const support = textGeneration === true ? 'La integración admite texto.'
    : textGeneration === false ? 'La integración no admite texto.' : 'No hay información verificable sobre la generación de texto.';
  if (provider.configured === false || provider.status === 'not_configured' || provider.status === 'disabled') {
    return support + ' El proveedor no está configurado o está desactivado.';
  }
  if (!evidenceProviderConfigured(provider)) return support + ' No hay evidencia comprobable para esta conexión.';
  switch (model.status) {
    case 'available':
      if (evidence?.observation === 'accepted-text-response') return support + ' Se recibió una respuesta con texto para el modelo solicitado en esta instancia.';
      if (evidence?.observation === 'accepted-provider-response') return support + ' Se recibió una respuesta del proveedor para el modelo solicitado en esta instancia; puede ser una propuesta de herramienta sin texto.';
      if (evidence?.observation === 'local-model-detected') return support + ' El modelo está instalado; detectarlo no verifica que pueda responder.';
      return support + ' No hay evidencia de respuesta comprobable para este modelo.';
    case 'configured': return support + ' La generación se comprueba al consultar.';
    default: return support + ' El modelo no está disponible.';
  }
}

export function ModelCapabilities({ provider, model }: {
  provider: ProviderStatus | undefined; model: ProviderModel | undefined;
}) {
  if (!provider || !model) return null;
  const kind: ModelEvidenceKind = provider.id === 'ollama' || provider.id === 'openai' ? provider.id : 'compatible';
  const evidence = evidenceProviderConfigured(provider) ? readModelEvidence(kind, model) : null;
  return (
    <details className="assistant-model-details">
      <summary>Capacidades del modelo</summary>
      <p className="section-footnote">{textCapabilityLabel(provider, model, evidence)}</p>
      <p className="section-footnote">Streaming {capabilityLabel(model, 'streaming', kind, evidence)}; salida estructurada {capabilityLabel(model, 'structuredOutput', kind, evidence)}; herramientas {capabilityLabel(model, 'toolCalling', kind, evidence)}.</p>
    </details>
  );
}
