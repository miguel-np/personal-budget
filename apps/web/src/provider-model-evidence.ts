import type { CapabilityObservation } from './assistant-provider-types.js';

export type ModelEvidenceKind = 'ollama' | 'openai' | 'compatible';
export const advancedCapabilityKeys = ['streaming', 'structuredOutput', 'toolCalling'] as const;
export type AdvancedModelCapability = typeof advancedCapabilityKeys[number];
type Observation = 'none' | 'local-model-detected' | 'accepted-text-response' | 'accepted-provider-response';
type EvidenceSource = 'unknown' | 'operator-declared';

export interface ModelEvidenceV1 {
  readonly schemaVersion: 1;
  readonly observation: Observation;
  readonly advanced: Readonly<Record<AdvancedModelCapability, EvidenceSource>>;
}

export const advancedCapabilityLabels: Readonly<Record<AdvancedModelCapability, string>> = {
  streaming: 'streaming', structuredOutput: 'salida estructurada', toolCalling: 'herramientas',
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function source(value: unknown): value is EvidenceSource {
  return value === 'unknown' || value === 'operator-declared';
}

export function evidenceProviderConfigured(rawProvider: unknown): boolean {
  const provider = record(rawProvider);
  return provider?.configured === true && (provider.status === 'configured' || provider.status === 'available');
}

function supportStatus(value: unknown): boolean {
  return value === 'supported' || value === 'unsupported' || value === 'unverified';
}

function expectedObservation(kind: ModelEvidenceKind): Observation {
  if (kind === 'ollama') return 'local-model-detected';
  return kind === 'openai' ? 'accepted-text-response' : 'accepted-provider-response';
}

function validModelMetadata(
  kind: ModelEvidenceKind, model: Record<string, unknown>, observation: unknown,
  sources: Readonly<Record<AdvancedModelCapability, EvidenceSource>>,
): boolean {
  const capabilities = record(model.capabilities), support = record(model.capabilitySupport);
  if (!capabilities || !support || typeof capabilities.textGeneration !== 'boolean') return false;
  if (advancedCapabilityKeys.some(key => typeof capabilities[key] !== 'boolean' || !supportStatus(support[key]))) return false;
  if (observation === 'accepted-text-response' && !capabilities.textGeneration) return false;
  return !advancedCapabilityKeys.some(key => sources[key] === 'operator-declared' &&
    (kind !== 'compatible' || capabilities[key] !== true || support[key] !== 'supported' ||
     (model.status !== 'available' && model.status !== 'configured')));
}

/** The API status can remain operationally usable when its evidence shape is not recognised. */
export function readModelEvidence(kind: ModelEvidenceKind, rawModel: unknown): ModelEvidenceV1 | null {
  const model = record(rawModel);
  const evidence = record(model?.evidence);
  const advanced = record(evidence?.advanced);
  if (!model || !evidence || evidence.schemaVersion !== 1 || !advanced) return null;
  const observed = expectedObservation(kind);
  if (evidence.observation !== 'none' && (evidence.observation !== observed || model.status !== 'available')) return null;
  const { streaming, structuredOutput, toolCalling } = advanced;
  if (!source(streaming) || !source(structuredOutput) || !source(toolCalling)) return null;
  const sources = { streaming, structuredOutput, toolCalling };
  if (!validModelMetadata(kind, model, evidence.observation, sources)) return null;
  return { schemaVersion: 1, observation: evidence.observation === 'none' ? 'none' : observed, advanced: sources };
}

export function hasLocalModelDetection(provider: unknown, model: unknown): boolean {
  return evidenceProviderConfigured(provider) && readModelEvidence('ollama', model)?.observation === 'local-model-detected';
}

/** Only a current, exactly one-hour observation can support a positive claim. */
export function currentCapabilityObservation(value: unknown, now = Date.now()): value is CapabilityObservation {
  const item = record(value);
  return Boolean(item && typeof item.capability === 'string' &&
    typeof item.verifiedAt === 'number' && Number.isSafeInteger(item.verifiedAt) &&
    typeof item.expiresAt === 'number' && Number.isSafeInteger(item.expiresAt) &&
    item.expiresAt === item.verifiedAt + 3_600_000 && item.verifiedAt <= now && item.expiresAt > now);
}
