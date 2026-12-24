import type { ProviderModel, ProviderStatus } from './assistant-provider-types.js';

function capabilityLabel(
  support: 'supported' | 'unsupported' | 'unverified',
  implemented: boolean,
  declared: boolean,
): string {
  if (support === 'supported' && implemented) return declared ? 'con soporte declarado, sin comprobar aquí' : 'disponible y verificada';
  if (support === 'unsupported' || !implemented) return 'no disponible en el adaptador';
  return 'sin verificar para este modelo';
}

function textCapabilityLabel(provider: ProviderStatus, model: ProviderModel): string {
  if (!model.capabilities.textGeneration) return 'La integración no admite texto.';
  const support = 'La integración admite texto.';
  if (!provider.configured) return support + ' El proveedor no está configurado o está desactivado.';
  switch (model.status) {
    case 'available':
      return support + (provider.id !== 'ollama' ? ' El modelo ya respondió desde esta instancia de Personal Budget.'
        : ' El modelo está instalado; detectarlo no verifica que pueda responder.');
    case 'configured': return support + ' La generación se comprueba al consultar.';
    default: return support + ' El modelo no está disponible.';
  }
}

export function ModelCapabilities({ provider, model }: {
  provider: ProviderStatus | undefined; model: ProviderModel | undefined;
}) {
  if (!provider || !model) return null;
  const declared = provider.id.startsWith('custom-');
  return (
    <details className="assistant-model-details">
      <summary>Capacidades del modelo</summary>
      <p className="section-footnote">{textCapabilityLabel(provider, model)}</p>
      <p className="section-footnote">Streaming {capabilityLabel(model.capabilitySupport.streaming, model.capabilities.streaming, declared)}; salida estructurada {capabilityLabel(model.capabilitySupport.structuredOutput, model.capabilities.structuredOutput, declared)}; herramientas {capabilityLabel(model.capabilitySupport.toolCalling, model.capabilities.toolCalling, declared)}.</p>
    </details>
  );
}
