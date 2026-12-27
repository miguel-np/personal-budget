import { useEffect, useState } from 'react';
import { CompatibleProbe } from './CompatibleProbe.js';
import type { ObservationChange, ProviderModel, ProviderStatus } from './assistant-provider-types.js';
import { currentCapabilityObservation, evidenceProviderConfigured, readModelEvidence, type AdvancedModelCapability, type ModelEvidenceKind, type ModelEvidenceV1 } from './provider-model-evidence.js';

function capabilityLabel(model: ProviderModel, capability: AdvancedModelCapability, kind: ModelEvidenceKind, evidence: ModelEvidenceV1 | null): string {
  const support = model.capabilitySupport?.[capability];
  const implemented = model.capabilities?.[capability];
  if (kind === 'compatible' && support === 'supported' && implemented && evidence?.advanced[capability] === 'operator-declared' &&
      Array.isArray(model.observations) && model.observations.some(item => item?.capability === capability && currentCapabilityObservation(item))) return 'observado en una respuesta válida durante la última hora';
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

export function ModelCapabilities({ provider, model, onObservationChange }: {
  provider: ProviderStatus | undefined; model: ProviderModel | undefined; onObservationChange: ObservationChange;
}) {
  if (!provider || !model) return null;
  return <details className="assistant-model-details">
    <summary>Capacidades del modelo</summary>
    <CapabilityDetails key={JSON.stringify([provider.id, model.id])} provider={provider} model={model} onObservationChange={onObservationChange} />
  </details>;
}

function CapabilityDetails({ provider, model, onObservationChange }: {
  provider: ProviderStatus; model: ProviderModel; onObservationChange: ObservationChange;
}) {
  const [expiryTick, setExpiryTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const current = Array.isArray(model.observations) ? model.observations.filter(item => currentCapabilityObservation(item, now)) : [];
    if (!current.length) return;
    const wait = Math.min(...current.map(item => item.expiresAt)) - now;
    const timer = setTimeout(() => setExpiryTick(tick => tick + 1), wait);
    return () => clearTimeout(timer);
  }, [model.observations, expiryTick]);
  const kind: ModelEvidenceKind = provider.id === 'ollama' || provider.id === 'openai' ? provider.id : 'compatible';
  const evidence = evidenceProviderConfigured(provider) ? readModelEvidence(kind, model) : null;
  return (
    <>
      <p className="section-footnote">{textCapabilityLabel(provider, model, evidence)}</p>
      <p className="section-footnote">Streaming {capabilityLabel(model, 'streaming', kind, evidence)}; salida estructurada {capabilityLabel(model, 'structuredOutput', kind, evidence)}; herramientas {capabilityLabel(model, 'toolCalling', kind, evidence)}.</p>
      {kind === 'compatible' && evidence && <CompatibleProbe provider={provider} model={model.id} evidence={evidence}
        onFailure={() => onObservationChange(provider.id, model.id)}
        onObserved={item => onObservationChange(provider.id, model.id, item)} />}
    </>
  );
}
