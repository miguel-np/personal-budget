export interface ModelEvidence {
  readonly name: string;
  readonly evidence: string;
}

type ProviderKind = 'ollama' | 'openai' | 'compatible';

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function evidenceLabel(kind: ProviderKind, provider: Record<string, unknown>, status: unknown): string {
  if (provider.status === 'disabled') return 'Desactivado';
  if (provider.configured === false || provider.status === 'not_configured') return 'Conexión sin configurar';
  if (status === 'model_missing' && kind === 'ollama') return 'No detectado por Ollama';
  if (status === 'unavailable') return 'No disponible';
  if (kind === 'ollama' && provider.status === 'available' && status === 'available') return 'Detectado por Ollama';
  if (kind !== 'ollama' && (provider.status === 'configured' || provider.status === 'available') && status === 'available') {
    return kind === 'openai' ? 'Respondió con texto en esta instancia' : 'Se recibió una respuesta del proveedor en esta instancia';
  }
  return status === 'configured' ? 'Configurado, sin verificar' : 'Sin verificar';
}

export function settingsModelEvidence(kind: ProviderKind, rawProvider: unknown): ModelEvidence[] {
  const provider = record(rawProvider);
  if (!provider || !Array.isArray(provider.models)) return [];
  const models = new Map<string, ModelEvidence>();
  for (const value of provider.models) {
    const model = record(value);
    if (!model || typeof model.id !== 'string' || !model.id.trim()) continue;
    const name = model.id;
    models.set(name, { name, evidence: models.has(name) ? 'Sin verificar' : evidenceLabel(kind, provider, model.status) });
  }
  return [...models.values()];
}
