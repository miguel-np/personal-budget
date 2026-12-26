import type { ModelEvidenceV1 } from './provider-model-evidence.js';

export type ProviderId = 'ollama' | 'openai' | `custom-${string}`;
export interface ProviderStatus {
  id: ProviderId;
  label: string;
  status: 'available' | 'configured' | 'disabled' | 'not_configured' | 'model_missing' | 'unavailable';
  configured: boolean;
  model?: string;
  models: readonly { id: string; observations?: readonly { capability: string; verifiedAt: number; expiresAt: number }[]; evidence?: ModelEvidenceV1; status: 'available' | 'configured' | 'model_missing' | 'unavailable'; capabilities: { textGeneration: boolean; streaming: boolean; structuredOutput: boolean; toolCalling: boolean }; capabilitySupport: { streaming: 'supported' | 'unsupported' | 'unverified'; structuredOutput: 'supported' | 'unsupported' | 'unverified'; toolCalling: 'supported' | 'unsupported' | 'unverified' } }[];
  capabilities: {
    textGeneration: boolean;
    streaming: boolean;
    structuredOutput: boolean;
    toolCalling: boolean;
  };
}
export type ProviderModel = ProviderStatus['models'][number];
