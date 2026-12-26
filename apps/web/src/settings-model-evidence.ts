import { advancedCapabilityKeys, evidenceProviderConfigured, readModelEvidence, type AdvancedModelCapability, type ModelEvidenceKind } from './provider-model-evidence.js';

export interface ModelEvidence {
  readonly name: string;
  readonly evidence: string;
  readonly declaredCapabilities?: readonly AdvancedModelCapability[];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function observed(kind: ModelEvidenceKind, provider: Record<string, unknown>, model: Record<string, unknown>): boolean {
  if (!evidenceProviderConfigured(provider) || model.status !== 'available') return false;
  const evidence = readModelEvidence(kind, model);
  return evidence !== null && evidence.observation !== 'none';
}

function evidenceLabel(kind: ModelEvidenceKind, provider: Record<string, unknown>, model: Record<string, unknown>): string {
  const status = model.status;
  if (provider.status === 'disabled') return 'Desactivado';
  if (provider.configured === false || provider.status === 'not_configured') return 'Conexión sin configurar';
  if (status === 'model_missing' && kind === 'ollama') return 'No detectado por Ollama';
  if (status === 'unavailable') return 'No disponible';
  if (observed(kind, provider, model)) {
    if (kind === 'ollama') return 'Detectado por Ollama';
    return kind === 'openai' ? 'Respondió con texto en esta instancia' : 'Se recibió una respuesta del proveedor en esta instancia';
  }
  return status === 'configured' ? 'Configurado, sin verificar' : 'Sin verificar';
}

export function hasModelObservation(kind: ModelEvidenceKind, rawProvider: unknown, all = true): boolean {
  const provider = record(rawProvider);
  if (!provider || !Array.isArray(provider.models) || provider.models.length === 0) return false;
  const ids = new Set<string>();
  const models: Record<string, unknown>[] = [];
  for (const value of provider.models) {
    const model = record(value);
    if (!model || typeof model.id !== 'string' || !model.id.trim() || ids.has(model.id)) return false;
    ids.add(model.id);
    models.push(model);
  }
  return all ? models.every(model => observed(kind, provider, model)) : models.some(model => observed(kind, provider, model));
}

export function settingsModelEvidence(kind: ModelEvidenceKind, rawProvider: unknown): ModelEvidence[] {
  const provider = record(rawProvider);
  if (!provider || !Array.isArray(provider.models)) return [];
  const models = new Map<string, ModelEvidence>();
  for (const value of provider.models) {
    const model = record(value);
    if (!model || typeof model.id !== 'string' || !model.id.trim()) continue;
    const name = model.id;
    if (models.has(name)) { models.set(name, { name, evidence: 'Sin verificar' }); continue; }
    const proof = evidenceProviderConfigured(provider) ? readModelEvidence(kind, model) : null;
    const declaredCapabilities = advancedCapabilityKeys.filter(key => proof?.advanced[key] === 'operator-declared');
    models.set(name, { name, evidence: evidenceLabel(kind, provider, model),
      ...(declaredCapabilities.length ? { declaredCapabilities } : {}) });
  }
  return [...models.values()];
}
