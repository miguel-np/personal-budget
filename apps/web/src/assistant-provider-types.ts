import type { ModelEvidenceV1 } from './provider-model-evidence.js';

export interface CapabilityObservation { capability: string; verifiedAt: number; expiresAt: number }
export type ObservationChange = (provider: ProviderId, model: string, observation?: CapabilityObservation) => void;

export type ProviderId = 'ollama' | 'openai' | `custom-${string}`;
export interface ProviderStatus {
  id: ProviderId;
  label: string;
  status: 'available' | 'configured' | 'disabled' | 'not_configured' | 'model_missing' | 'unavailable';
  configured: boolean;
  model?: string;
  models: readonly { id: string; observations?: readonly CapabilityObservation[]; evidence?: ModelEvidenceV1; status: 'available' | 'configured' | 'model_missing' | 'unavailable'; capabilities: { textGeneration: boolean; streaming: boolean; structuredOutput: boolean; toolCalling: boolean }; capabilitySupport: { streaming: 'supported' | 'unsupported' | 'unverified'; structuredOutput: 'supported' | 'unsupported' | 'unverified'; toolCalling: 'supported' | 'unsupported' | 'unverified' } }[];
  capabilities: {
    textGeneration: boolean;
    streaming: boolean;
    structuredOutput: boolean;
    toolCalling: boolean;
  };
}
export type ProviderModel = ProviderStatus['models'][number];
