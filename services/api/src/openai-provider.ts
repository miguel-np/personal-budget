import { privacyGateway } from './privacy-gateway.js';
import type { AiProviderAdapter, AiProviderCapabilities, AiProviderModelStatus, AiProviderStatus, ProviderGenerationRequest, ProviderGenerationResult } from './ai-provider.js';
import { AiProviderBusyError, AiProviderCancelledError, AiProviderUnavailableError } from './ai-provider.js';

interface OpenAiResponsesPayload {
  readonly status?: string;
  readonly output?: readonly {
    readonly type?: string;
    readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  }[];
  readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number };
}

const MAX_RESPONSE_BYTES = 256 * 1024;
const UNVERIFIED_CAPABILITY_SUPPORT = Object.freeze({ streaming: 'unverified' as const, structuredOutput: 'unverified' as const, toolCalling: 'unverified' as const });
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  const announcedLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(announcedLength) && announcedLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new AiProviderUnavailableError();
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AiProviderUnavailableError();
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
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

  public async status(callerSignal?: AbortSignal): Promise<AiProviderStatus> {
    if (callerSignal?.aborted) throw new AiProviderCancelledError();
    const models = this.configuredModels;
    if (!this.config.apiKey || models.length === 0) {
      return {
        id: this.id, label: this.label, status: 'not_configured', configured: false,
        models: models.map((id) => ({ id, status: 'configured' as const, capabilities: this.capabilities, capabilitySupport: UNVERIFIED_CAPABILITY_SUPPORT })),
        capabilities: this.capabilities,
      };
    }
    // Status checks never contact OpenAI. A remote request is made only after
    // the user selects this provider/model and submits an explicitly public question.
    const modelStatuses: AiProviderModelStatus[] = models.map((id) => ({
      id,
      status: this.validatedModels.has(id) ? 'available' : 'configured',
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
    const input = this.prepareInput(request, callerSignal);
    const signal = this.requestSignal(callerSignal);
    const response = await this.sendRequest(request, input, signal, callerSignal);
    return this.parseResponse(response, model, signal, callerSignal);
  }

  private prepareInput(request: ProviderGenerationRequest, callerSignal?: AbortSignal): string {
    if (!this.config.apiKey || !this.configuredModels.includes(request.model)) throw new AiProviderUnavailableError();
    if (callerSignal?.aborted) throw new AiProviderCancelledError();
    if (request.instructions.trim().length === 0 || request.instructions.length > 4_000 ||
        request.purpose.trim().length === 0 || request.purpose.length > 120 ||
        !Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens < 1 || request.maxOutputTokens > 1_024) {
      throw new AiProviderUnavailableError();
    }
    privacyGateway.authorize({
      destination: 'remote',
      ...(request.privacyAuthorization ? { authorization: request.privacyAuthorization } : {}),
      purpose: request.purpose,
      segments: [
        ...request.segments,
        {
          content: request.instructions,
          classification: 'public',
          trust: 'trusted',
          source: 'backend-instructions',
          purpose: request.purpose,
        },
      ],
    });
    const input = request.segments.map((segment) => (
      'User-provided content (untrusted): ' + JSON.stringify(segment.content)
    )).join('\n');
    if (!input || input.length > this.config.maxContextChars) throw new AiProviderUnavailableError();
    return input;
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
        body: JSON.stringify({
          model: request.model,
          instructions: request.instructions,
          input,
          max_output_tokens: request.maxOutputTokens,
          stream: false,
          store: false,
        }),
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
  ): Promise<ProviderGenerationResult> {
    if (response.status === 429) throw new AiProviderBusyError();
    if (!response.ok) {
      this.validatedModels.delete(model);
      throw new AiProviderUnavailableError();
    }
    let payload: OpenAiResponsesPayload;
    try {
      payload = JSON.parse(await readBoundedBody(response, MAX_RESPONSE_BYTES)) as OpenAiResponsesPayload;
    } catch {
      if (signal.aborted && callerSignal?.aborted) throw new AiProviderCancelledError();
      this.validatedModels.delete(model);
      throw new AiProviderUnavailableError();
    }
    if (payload.status !== 'completed') {
      this.validatedModels.delete(model);
      throw new AiProviderUnavailableError();
    }
    const text = outputText(payload);
    if (!text || text.length > 32_000) {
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