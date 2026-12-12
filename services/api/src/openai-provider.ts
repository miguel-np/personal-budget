import { assertPrivacyPolicyAllows } from './privacy-policy.js';
import type { AiProviderAdapter, AiProviderCapabilities, AiProviderStatus, ProviderGenerationRequest, ProviderGenerationResult } from './ai-provider.js';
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
const STATUS_CACHE_TTL_MS = 15_000;
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models/';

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
  private cachedStatus: { readonly value: AiProviderStatus; readonly expiresAt: number } | undefined;
  private statusInFlight: Promise<AiProviderStatus> | undefined;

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
    if (!this.config.apiKey || !this.config.model) {
      return { id: this.id, label: this.label, status: 'not_configured', configured: false, capabilities: this.capabilities };
    }
    if (this.cachedStatus && this.cachedStatus.expiresAt > Date.now()) return this.cachedStatus.value;
    if (!this.statusInFlight) {
      const pending = this.checkStatus().then((value) => {
        this.cachedStatus = { value, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
        return value;
      });
      this.statusInFlight = pending;
      void pending.finally(() => {
        if (this.statusInFlight === pending) this.statusInFlight = undefined;
      });
    }
    return this.waitForCaller(this.statusInFlight, callerSignal);
  }

  public async generateText(
    request: ProviderGenerationRequest,
    callerSignal?: AbortSignal,
  ): Promise<ProviderGenerationResult> {
    if (!this.config.apiKey || !this.config.model) throw new AiProviderUnavailableError();
    if (callerSignal?.aborted) throw new AiProviderCancelledError();
    if (request.instructions.trim().length === 0 || request.instructions.length > 4_000 ||
        request.purpose.trim().length === 0 || request.purpose.length > 120 ||
        !Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens < 1 || request.maxOutputTokens > 1_024) {
      throw new AiProviderUnavailableError();
    }

    assertPrivacyPolicyAllows({
      destination: 'remote',
      purpose: request.purpose,
      segments: request.segments,
    });
    const input = request.segments.map((segment) => (
      'User-provided content (untrusted): ' + JSON.stringify(segment.content)
    )).join('\n');
    if (!input || input.length > this.config.maxContextChars) throw new AiProviderUnavailableError();

    const configuredStatus = await this.status(callerSignal);
    if (configuredStatus.status !== 'available') throw new AiProviderUnavailableError();
    const signals = [AbortSignal.timeout(this.config.timeoutMs)];
    if (callerSignal) signals.push(callerSignal);
    const signal = AbortSignal.any(signals);
    let response: Response;
    try {
      response = await this.fetcher(OPENAI_RESPONSES_URL, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + this.config.apiKey,
          'content-type': 'application/json',
          Accept: 'application/json',
        },
        redirect: 'error',
        signal,
        body: JSON.stringify({
          model: this.config.model,
          instructions: request.instructions,
          input,
          max_output_tokens: request.maxOutputTokens,
          stream: false,
          store: false,
        }),
      });
    } catch {
      if (signal.aborted && callerSignal?.aborted) throw new AiProviderCancelledError();
      throw new AiProviderUnavailableError();
    }
    if (response.status === 429) throw new AiProviderBusyError();
    if (!response.ok) {
      this.cachedStatus = undefined;
      throw new AiProviderUnavailableError();
    }

    let payload: OpenAiResponsesPayload;
    try {
      const body = await readBoundedBody(response, MAX_RESPONSE_BYTES);
      payload = JSON.parse(body) as OpenAiResponsesPayload;
    } catch {
      throw new AiProviderUnavailableError();
    }
    if (payload.status !== 'completed') throw new AiProviderUnavailableError();
    const text = outputText(payload);
    if (!text || text.length > 32_000) throw new AiProviderUnavailableError();
    const usage = safeUsage(payload);
    return {
      provider: this.id,
      model: this.config.model,
      text,
      ...(usage ? { usage } : {}),
    };
  }

  private async checkStatus(): Promise<AiProviderStatus> {
    const model = this.config.model;
    const apiKey = this.config.apiKey;
    if (!model || !apiKey) {
      return { id: this.id, label: this.label, status: 'not_configured', configured: false, capabilities: this.capabilities };
    }
    try {
      const response = await this.fetcher(OPENAI_MODELS_URL + encodeURIComponent(model), {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      return {
        id: this.id,
        label: this.label,
        status: response.ok ? 'available' : 'unavailable',
        configured: true,
        model,
        capabilities: this.capabilities,
      };
    } catch {
      return {
        id: this.id,
        label: this.label,
        status: 'unavailable',
        configured: true,
        model,
        capabilities: this.capabilities,
      };
    }
  }

  private waitForCaller<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(new AiProviderCancelledError());
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => signal.removeEventListener('abort', onAbort);
      const onAbort = () => { cleanup(); reject(new AiProviderCancelledError()); };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then((value) => { cleanup(); resolve(value); }, (error: unknown) => { cleanup(); reject(error); });
    });
  }
}
