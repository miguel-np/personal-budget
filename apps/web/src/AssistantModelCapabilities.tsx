import { useEffect, useState } from 'react';
import { CompatibleProbe } from './CompatibleProbe.js';
import type { ProviderModel, ProviderStatus } from './assistant-provider-types.js';
import { evidenceProviderConfigured, readModelEvidence, type AdvancedModelCapability, type ModelEvidenceKind, type ModelEvidenceV1 } from './provider-model-evidence.js';

function capabilityLabel(model: ProviderModel, capability: AdvancedModelCapability, kind: ModelEvidenceKind, evidence: ModelEvidenceV1 | null): string {
  const support = model.capabilitySupport?.[capability];
  const implemented = model.capabilities?.[capability];
  if (kind === 'compatible' && support === 'supported' && implemented && evidence?.advanced[capability] === 'operator-declared' &&
      Array.isArray(model.observations) && model.observations.some(item => item?.capability === capability &&
        Number.isSafeInteger(item.verifiedAt) && item.expiresAt === item.verifiedAt + 3_600_000 && item.expiresAt > Date.now() &&
        item.verifiedAt <= Date.now())) return 'observado en una respuesta válida durante la última hora';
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
  return <details className="assistant-model-details">
    <summary>Capacidades del modelo</summary>
    <CapabilityDetails key={JSON.stringify([provider.id, model.id])} provider={provider} model={model} />
  </details>;
}

function CapabilityDetails({ provider, model }: { provider: ProviderStatus; model: ProviderModel }) {
  const [observed, setObserved] = useState<NonNullable<ProviderModel['observations']>>(() =>
    Array.isArray(model.observations) ? model.observations.filter(item => Number.isSafeInteger(item?.expiresAt)) : []);
  useEffect(() => {
    if (!observed.length) return;
    const wait = Math.min(...observed.map(item => item.expiresAt)) - Date.now();
    const timer = setTimeout(() => setObserved(items => items.filter(item => item.expiresAt > Date.now())), Math.max(0, Math.min(wait, 3_600_000)));
    return () => clearTimeout(timer);
  }, [observed]);
  const kind: ModelEvidenceKind = provider.id === 'ollama' || provider.id === 'openai' ? provider.id : 'compatible';
  const evidence = evidenceProviderConfigured(provider) ? readModelEvidence(kind, model) : null;
  const current = { ...model, observations: observed };
  return (
    <>
      <p className="section-footnote">{textCapabilityLabel(provider, model, evidence)}</p>
      <p className="section-footnote">Streaming {capabilityLabel(current, 'streaming', kind, evidence)}; salida estructurada {capabilityLabel(current, 'structuredOutput', kind, evidence)}; herramientas {capabilityLabel(current, 'toolCalling', kind, evidence)}.</p>
      {kind === 'compatible' && evidence && <CompatibleProbe provider={provider} model={model.id} evidence={evidence}
        onFailure={() => setObserved([])} onObserved={item => setObserved(items => [...items.filter(old => old.capability !== item.capability), item])} />}
    </>
  );
}
