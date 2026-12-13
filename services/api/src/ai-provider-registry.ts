import type { AiProviderAdapter, AiProviderCapabilities, AiProviderId, AiProviderStatus, ProviderGenerationRequest, ProviderGenerationResult } from './ai-provider.js';
import { AiProviderCancelledError, AiProviderCapabilityUnavailableError, AiProviderTaskUnavailableError, AiProviderUnavailableError } from './ai-provider.js';
import type { AiProviderTaskRequest, AiProviderTaskResult } from './ai-provider-tasks.js';
import type { LocalAiClient } from './local-ai.js';
import { generateLocalProviderText } from './local-ai-provider.js';

export type AiTaskId =
  | 'public-assistant'
  | 'financial-assistant'
  | 'savings-planning'
  | 'category-classification'
  | 'web-research';

const TASK_PROVIDER_ALLOWLIST: Readonly<Record<AiTaskId, readonly AiProviderId[]>> = Object.freeze({
  'public-assistant': ['ollama', 'openai'],
  'financial-assistant': ['ollama'],
  'savings-planning': ['ollama'],
  'category-classification': ['ollama'],
  'web-research': ['ollama'],
});

const LOCAL_CAPABILITY_SUPPORT = Object.freeze({ streaming: 'unverified' as const, structuredOutput: 'unverified' as const, toolCalling: 'unverified' as const });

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
        capabilitySupport: LOCAL_CAPABILITY_SUPPORT,
      }] : [],
      capabilities: this.capabilities,
    };
  }

  public generateText(request: ProviderGenerationRequest, signal?: AbortSignal): Promise<ProviderGenerationResult> {
    return generateLocalProviderText(this.client, request, signal);
  }

  public async executeTask(request: AiProviderTaskRequest, signal?: AbortSignal): Promise<AiProviderTaskResult> {
    switch (request.task) {
      case 'financial-assistant': return { task: request.task, text: await this.client.explain(request.context, signal) };
      case 'savings-planning': return { task: request.task, draft: await this.client.extractPlanningIntent(request.question, request.context, signal) };
      case 'category-classification': return { task: request.task, raw: await this.client.classifyCategories(request.context, signal) };
      case 'web-research': return {
        task: request.task,
        result: await this.client.researchWithWebSearch(request.request, request.searchProvider, request.domains, signal),
      };
      default: throw new AiProviderTaskUnavailableError();
    }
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

  public getForTask(task: AiTaskId, provider: AiProviderId): AiProviderAdapter {
    if (!TASK_PROVIDER_ALLOWLIST[task].includes(provider)) throw new AiProviderUnavailableError();
    return this.get(provider);
  }

  public async runTask<T extends AiProviderTaskRequest>(
    provider: AiProviderId,
    request: T,
    signal?: AbortSignal,
  ): Promise<Extract<AiProviderTaskResult, { task: T['task'] }>> {
    const adapter = this.getForTask(request.task, provider);
    if (!adapter.executeTask) throw new AiProviderTaskUnavailableError();
    if (signal?.aborted) throw new AiProviderCancelledError();
    const result = await adapter.executeTask(request, signal);
    if (result.task !== request.task) throw new AiProviderUnavailableError();
    return result as Extract<AiProviderTaskResult, { task: T['task'] }>;
  }

  public async requireCapability(
    task: AiTaskId,
    provider: AiProviderId,
    model: string,
    capability: 'streaming' | 'structuredOutput' | 'toolCalling',
    signal?: AbortSignal,
  ): Promise<AiProviderAdapter> {
    const adapter = this.getForTask(task, provider);
    const status = await adapter.status(signal);
    const modelStatus = status.models.find((candidate) => candidate.id === model);
    const method = capability === 'streaming' ? adapter.streamText
      : capability === 'structuredOutput' ? adapter.generateStructured
        : adapter.requestToolCalls;
    if (!modelStatus || modelStatus.capabilitySupport[capability] !== 'supported' || !modelStatus.capabilities[capability] || !method) {
      throw new AiProviderCapabilityUnavailableError(capability);
    }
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
