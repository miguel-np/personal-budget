import type { AiProviderAdapter, AiProviderCapabilities, AiProviderId, AiProviderStatus, ProviderGenerationRequest, ProviderGenerationResult } from './ai-provider.js';
import { AiProviderCancelledError, AiProviderUnavailableError } from './ai-provider.js';
import type { LocalAiClient } from './local-ai.js';
import { generateLocalProviderText } from './local-ai-provider.js';

const LOCAL_CAPABILITIES: AiProviderCapabilities = {
  textGeneration: true,
  streaming: false,
  structuredOutput: false,
  toolCalling: false,
};

export class OllamaProviderAdapter implements AiProviderAdapter {
  public readonly id = 'ollama' as const;
  public readonly label = 'Ollama local';
  public readonly capabilities = LOCAL_CAPABILITIES;

  public constructor(private readonly client: LocalAiClient) {}

  public async status(signal?: AbortSignal): Promise<AiProviderStatus> {
    const status = await this.client.status(signal);
    return {
      id: this.id,
      label: this.label,
      status: status.status,
      configured: status.enabled && status.status !== 'not_configured',
      ...(status.model ? { model: status.model } : {}),
      models: status.model ? [{
        id: status.model,
        status: status.status === 'model_missing' || status.status === 'unavailable'
          ? status.status
          : status.status === 'available' ? 'available' : 'configured',
        capabilities: this.capabilities,
      }] : [],
      capabilities: this.capabilities,
    };
  }

  public generateText(request: ProviderGenerationRequest, signal?: AbortSignal): Promise<ProviderGenerationResult> {
    return generateLocalProviderText(this.client, request, signal);
  }
}

export interface AiProviderRegistryStatus {
  readonly defaultProvider: null;
  readonly selectionRequired: true;
  readonly providers: readonly AiProviderStatus[];
}

export class AiProviderRegistry {
  private readonly providers: ReadonlyMap<AiProviderId, AiProviderAdapter>;

  public constructor(adapters: readonly AiProviderAdapter[]) {
    const registry = new Map<AiProviderId, AiProviderAdapter>();
    for (const adapter of adapters) {
      if (registry.has(adapter.id)) throw new Error('Duplicate AI provider adapter.');
      registry.set(adapter.id, adapter);
    }
    this.providers = registry;
  }

  public get(provider: AiProviderId): AiProviderAdapter {
    const adapter = this.providers.get(provider);
    if (!adapter) throw new AiProviderUnavailableError();
    return adapter;
  }

  public async status(signal?: AbortSignal): Promise<AiProviderRegistryStatus> {
    const providers = await Promise.all([...this.providers.values()].map(async (provider) => {
      try {
        return await provider.status(signal);
      } catch {
        if (signal?.aborted) throw new AiProviderCancelledError();
        return {
          id: provider.id,
          label: provider.label,
          status: 'unavailable' as const,
          configured: false,
          models: [],
          capabilities: provider.capabilities,
        };
      }
    }));
    return { defaultProvider: null, selectionRequired: true, providers };
  }
}
