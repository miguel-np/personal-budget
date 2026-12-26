import { readBoundedBody, prepareRemoteInput } from './remote-ai.js';
import type { ReasoningEffort, AiProviderAdapter, AiProviderCapabilities, AiProviderModelStatus, AiProviderStatus, ProviderGenerationRequest, ProviderGenerationResult } from './ai-provider.js';
import { AiProviderBusyError, AiProviderCancelledError, AiProviderUnavailableError, modelEvidence } from './ai-provider.js';

interface OpenAiResponsesPayload {
  readonly reasoning?: { effort?: string };
  readonly status?: string;
  readonly output?: readonly {
    readonly type?: string;
    readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  }[];
  readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number };
}

const MAX_RESPONSE_BYTES = 256 * 1024;
const UNVERIFIED_CAPABILITY_SUPPORT = Object.freeze({ streaming: 'unverified' as const, structuredOutput: 'unverified' as const, toolCalling: 'unverified' as const });
export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

export function openAiResponsesBody(request: ProviderGenerationRequest, input: string) {
  return {
    model: request.model,
    ...(request.options ? { reasoning: { effort: request.options.effort } } : {}),
    instructions: request.instructions,
    input,
    max_output_tokens: request.maxOutputTokens,
    stream: false,
    store: false,
  };
}

function outputText(payload: OpenAiResponsesPayload): string {
  return (payload.output ?? [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === 'output_text' && typeof part.text === 'string')
    .map((part) => part.text!)
    .join('\n')
    .trim();
}

function safeUsage(payload: OpenAiResponsesPayload): { inputTokens: number; outputTokens: number } | undefined {
  const inputTokens = payload.usage?.input_tokens;
  const outputTokens = payload.usage?.output_tokens;
  if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(outputTokens) ||
      inputTokens! < 0 || outputTokens! < 0) return undefined;
  return { inputTokens: inputTokens!, outputTokens: outputTokens! };
}

export interface OpenAiProviderConfig {
  readonly apiKey?: string;
  readonly model?: string;
  readonly models?: readonly string[];
  readonly timeoutMs: number;
  readonly maxContextChars: number;
}

export class OpenAiResponsesProvider implements AiProviderAdapter {
  public readonly id = 'openai' as const;
  public readonly label = 'OpenAI API';
  public readonly capabilities: AiProviderCapabilities = {
    textGeneration: true,
    streaming: false,
    structuredOutput: false,
    toolCalling: false,
  };

  private readonly fetcher: typeof fetch;
  private readonly verified = new Map<string, Map<ReasoningEffort, number>>();
  private readonly validatedModels = new Set<string>();

  private get configuredModels(): readonly string[] {
    return [...new Set([...(this.config.models ?? []), ...(this.config.model ? [this.config.model] : [])])];
  }

  public constructor(private readonly config: OpenAiProviderConfig, fetcher: typeof fetch = fetch) {
    this.fetcher = fetcher;
    if (!Number.isSafeInteger(config.timeoutMs) || config.timeoutMs < 1) {
      throw new Error('OpenAI timeout must be a positive integer.');
    }
    if (!Number.isSafeInteger(config.maxContextChars) || config.maxContextChars < 256) {
      throw new Error('OpenAI context budget must be an integer of at least 256 characters.');
    }
  }

  private verifiedEfforts(model: string) {
    return [...(this.verified.get(model) ?? [])].map(([effort, verifiedAt]) =>
      ({ effort, verifiedAt, expiresAt: verifiedAt + 3_600_000 })).filter(item => item.expiresAt > Date.now());
  }

  public async probeEffort(model: string, effort: ReasoningEffort, callerSignal: AbortSignal) {
    const request: ProviderGenerationRequest = {
      model, purpose: 'public-general-assistant', privacyAuthorization: 'user-confirmed-public',
      instructions: 'Reply with OK.', maxOutputTokens: 512, options: { effort },
      segments: [{ content: 'Synthetic capability check', classification: 'synthetic', source: 'user-input', trust: 'untrusted' }],
    };
    this.verified.get(model)?.delete(effort);
    if (!['low', 'medium', 'high'].includes(effort)) throw new AiProviderUnavailableError();
    const input = this.prepareInput(request, callerSignal);
    const signal = this.requestSignal(callerSignal);
    const response = await this.sendRequest(request, input, signal, callerSignal);
    await this.parseResponse(response, model, signal, callerSignal, effort);
    callerSignal.throwIfAborted();
    const levels = this.verified.get(model) ?? new Map<ReasoningEffort, number>();
    levels.set(effort, Date.now());
    this.verified.set(model, levels);
  }

  public async status(callerSignal?: AbortSignal): Promise<AiProviderStatus> {
    if (callerSignal?.aborted) throw new AiProviderCancelledError();
    const models = this.configuredModels;
    if (!this.config.apiKey || models.length === 0) {
      return {
        id: this.id, label: this.label, status: 'not_configured', configured: false,
        models: models.map((id) => ({ id, status: 'configured' as const, capabilities: this.capabilities,
          capabilitySupport: UNVERIFIED_CAPABILITY_SUPPORT, evidence: modelEvidence('none') })),
        capabilities: this.capabilities,
      };
    }
    // Status checks never contact OpenAI. A remote request is made only after
    // the user selects this provider/model and confirms the corresponding operation.
    const modelStatuses: AiProviderModelStatus[] = models.map((id) => ({
      id,
      ...(this.verifiedEfforts(id).length ? { reasoning: this.verifiedEfforts(id) } : {}),
      status: this.validatedModels.has(id) ? 'available' : 'configured',
      evidence: modelEvidence(this.validatedModels.has(id) ? 'accepted-text-response' : 'none'),
      capabilities: this.capabilities,
      capabilitySupport: UNVERIFIED_CAPABILITY_SUPPORT,
    }));
    return {
      id: this.id,
      label: this.label,
      status: modelStatuses.every((model) => model.status === 'available') ? 'available' : 'configured',
      configured: true,
      ...(models.length === 1 ? { model: models[0] } : {}),
      models: modelStatuses,
      capabilities: this.capabilities,
    };
  }

  public async generateText(
    request: ProviderGenerationRequest,
    callerSignal?: AbortSignal,
  ): Promise<ProviderGenerationResult> {
    const model = request.model;
    if (request.options && (Object.keys(request.options).length !== 1 || !this.verifiedEfforts(model).some(item => item.effort === request.options?.effort))) {
      throw new AiProviderUnavailableError();
    }
    const input = this.prepareInput(request, callerSignal);
    const signal = this.requestSignal(callerSignal);
    const response = await this.sendRequest(request, input, signal, callerSignal);
    return this.parseResponse(response, model, signal, callerSignal, request.options?.effort);
  }

  private prepareInput(request: ProviderGenerationRequest, callerSignal?: AbortSignal): string {
    if (!this.config.apiKey || !this.configuredModels.includes(request.model)) throw new AiProviderUnavailableError();
    if (callerSignal?.aborted) throw new AiProviderCancelledError();
    return prepareRemoteInput(request, this.config.maxContextChars);
  }

  private requestSignal(callerSignal?: AbortSignal): AbortSignal {
    const signals = [AbortSignal.timeout(this.config.timeoutMs)];
    if (callerSignal) signals.push(callerSignal);
    return AbortSignal.any(signals);
  }

  private async sendRequest(
    request: ProviderGenerationRequest,
    input: string,
    signal: AbortSignal,
    callerSignal?: AbortSignal,
  ): Promise<Response> {
    try {
      return await this.fetcher(OPENAI_RESPONSES_URL, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + this.config.apiKey,
          'content-type': 'application/json',
          Accept: 'application/json',
        },
        redirect: 'error',
        signal,
        body: JSON.stringify(openAiResponsesBody(request, input)),
      });
    } catch {
      if (signal.aborted && callerSignal?.aborted) throw new AiProviderCancelledError();
      this.validatedModels.delete(request.model);
      throw new AiProviderUnavailableError();
    }
  }

  private async parseResponse(
    response: Response,
    model: string,
    signal: AbortSignal,
    callerSignal?: AbortSignal,
    effort?: ReasoningEffort,
  ): Promise<ProviderGenerationResult> {
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 429) throw new AiProviderBusyError();
      this.verified.delete(model);
      this.validatedModels.delete(model);
      throw new AiProviderUnavailableError();
    }
    let payload: OpenAiResponsesPayload;
    let text: string;
    try {
      payload = JSON.parse(await readBoundedBody(response, MAX_RESPONSE_BYTES)) as OpenAiResponsesPayload;
      if (signal.aborted || payload.status !== 'completed') throw new AiProviderUnavailableError();
      if (effort && payload.reasoning?.effort !== effort) throw new AiProviderUnavailableError();
      text = outputText(payload);
    } catch {
      if (signal.aborted && callerSignal?.aborted) throw new AiProviderCancelledError();
      this.verified.delete(model);
      this.validatedModels.delete(model);
      throw new AiProviderUnavailableError();
    }
    if (!text || text.length > 32_000) {
      this.verified.delete(model);
      this.validatedModels.delete(model);
      throw new AiProviderUnavailableError();
    }
    const usage = safeUsage(payload);
    this.validatedModels.add(model);
    return {
      provider: this.id,
      model,
      text,
      ...(usage ? { usage } : {}),
    };
  }

}