import type { AiProviderAdapter, AiProviderCapabilities, AiProviderId, AiProviderStatus, ProviderGenerationRequest, ProviderGenerationResult } from './ai-provider.js';
import { AiProviderCancelledError, AiProviderCapabilityUnavailableError, AiProviderTaskUnavailableError, AiProviderUnavailableError, modelEvidence } from './ai-provider.js';
import type { AiProviderTaskRequest, AiProviderTaskResult, AiTaskId } from './ai-provider-tasks.js';
import type { LocalAiClient } from './local-ai.js';
import { generateLocalProviderText } from './local-ai-provider.js';

export type { AiTaskId } from './ai-provider-tasks.js';

const TASK_PROVIDER_ALLOWLIST: Readonly<Record<AiTaskId, readonly AiProviderId[]>> = Object.freeze({
  'reviewed-selection': ['openai'],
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

  private readonly alternatives = new Map<string, LocalAiClient>();
  private readonly taskClients = new Map<string, LocalAiClient>();

  public constructor(private readonly client: LocalAiClient, models: Partial<Record<AiProviderTaskRequest['task'], string>> = {}, additional: readonly string[] = []) {
    for (const id of new Set(additional)) {
      if (id !== client.providerGenerationSettings.model) this.alternatives.set(id, client.forModel(id));
    }
    const clients = new Map<string, LocalAiClient>();
    for (const [task, model] of Object.entries(models)) {
      const selected = clients.get(model) ?? client.forModel(model);
      clients.set(model, selected);
      this.taskClients.set(task, selected);
    }
  }

  public async status(signal?: AbortSignal): Promise<AiProviderStatus> {
    const primary = await this.client.status(signal);
    const statuses = [primary, ...await Promise.all([...this.alternatives.values()].map(item => item.status(signal)))];
    const active = statuses.find(item => item.status === 'available') ?? primary;
    return {
      id: this.id,
      label: this.label,
      status: active.status,
      configured: active.enabled && active.status !== 'not_configured',
      ...(primary.model ? { model: primary.model } : {}),
      models: statuses.flatMap((status): AiProviderStatus['models'] => status.model ? [{
        id: status.model,
        status: status.status === 'model_missing' || status.status === 'unavailable'
          ? status.status
          : status.status === 'available' ? 'available' : 'configured',
        capabilities: this.capabilities,
        capabilitySupport: LOCAL_CAPABILITY_SUPPORT,
        evidence: modelEvidence(status.status === 'available' ? 'local-model-detected' : 'none'),
      }] : []),
      capabilities: this.capabilities,
    };
  }

  private selected(model: string) {
    if (model === this.client.providerGenerationSettings.model) return this.client;
    const client = this.alternatives.get(model);
    if (!client) throw new AiProviderUnavailableError();
    return client;
  }

  public generateText(request: ProviderGenerationRequest, signal?: AbortSignal): Promise<ProviderGenerationResult> {
    return generateLocalProviderText(this.selected(request.model), request, signal);
  }

  public async executeTask(request: AiProviderTaskRequest, signal?: AbortSignal): Promise<AiProviderTaskResult> {
    const client = this.taskClients.get(request.task) ?? this.client;
    switch (request.task) {
      case 'financial-assistant': return { task: request.task, text: await (request.model ? this.selected(request.model) : client).explain(request.context, signal) };
      case 'savings-planning': return { task: request.task, draft: await client.extractPlanningIntent(request.question, request.context, signal) };
      case 'category-classification': return { task: request.task, raw: await client.classifyCategories(request.context, signal) };
      case 'web-research': return {
        task: request.task,
        result: await client.researchWithWebSearch(request.request, request.searchProvider, request.domains, signal),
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
    if (!((task === 'public-assistant' || task === 'reviewed-selection') && provider.startsWith('custom-')) &&
        !TASK_PROVIDER_ALLOWLIST[task].includes(provider)) throw new AiProviderUnavailableError();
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
    if (!status.configured || !modelStatus || !['available', 'configured'].includes(modelStatus.status) ||
        modelStatus.capabilitySupport[capability] !== 'supported' || !modelStatus.capabilities[capability] || !method) {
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
