import { z } from 'zod';
import type {
  AiAdvancedCapability, AiProviderAdapter, AiProviderModelStatus, AiProviderStatus,
  ProviderGenerationRequest, ProviderGenerationResult, ProviderStreamEvent,
  ProviderStructuredGenerationRequest, ProviderToolRequest,
} from './ai-provider.js';
import {
  AiProviderBusyError, AiProviderCancelledError, AiProviderCapabilityUnavailableError, AiProviderUnavailableError, modelEvidence,
} from './ai-provider.js';
import type { CompatibleProviderConfig } from './compatible-config.js';
import { prepareRemoteInput, readBoundedBody } from './remote-ai.js';

const MAX_BYTES = 256 * 1024;
const usage = z.object({ prompt_tokens: z.int().nonnegative(), completion_tokens: z.int().nonnegative() });
const completion = z.object({
  choices: z.array(z.object({
    finish_reason: z.enum(['stop', 'tool_calls']),
    message: z.object({
      content: z.string().max(32000).nullish(),
      tool_calls: z.array(z.object({
        type: z.literal('function'), id: z.string().min(1).max(128),
        function: z.object({ name: z.string(), arguments: z.string().max(16000) }),
      })).max(8).optional(),
    }),
  })).length(1),
  usage: usage.nullish(),
});
const chunk = z.object({
  choices: z.array(z.object({
    delta: z.object({ content: z.string().nullish(), tool_calls: z.never().optional() }),
    finish_reason: z.literal('stop').nullish(),
  })).length(1),
});

function modelStatus(model: CompatibleProviderConfig['models'][number], available: boolean): AiProviderModelStatus {
  const support = (name: AiAdvancedCapability) => model.verified.includes(name) ? 'supported' : 'unverified';
  return {
    id: model.id, status: available ? 'available' : 'configured',
    evidence: modelEvidence(available ? 'accepted-provider-response' : 'none', model.verified),
    capabilities: {
      textGeneration: true, streaming: model.verified.includes('streaming'),
      structuredOutput: model.verified.includes('structuredOutput'), toolCalling: model.verified.includes('toolCalling'),
    },
    capabilitySupport: {
      streaming: support('streaming'), structuredOutput: support('structuredOutput'), toolCalling: support('toolCalling'),
    },
  };
}

export function compatibleRequestBody(request: ProviderGenerationRequest, input: string, stream = false) {
  return {
    model: request.model, max_tokens: request.maxOutputTokens, stream,
    messages: [{ role: 'system', content: request.instructions }, { role: 'user', content: input }],
  };
}

/** HTTPS Chat Completions. Only the server configuration supplies the address and credentials. */
export class CompatibleProvider implements AiProviderAdapter {
  public readonly id;
  public readonly label;
  public readonly capabilities;
  private readonly observations = new Map<string, Map<AiAdvancedCapability, number>>();

  private observe(model: string, capability: AiAdvancedCapability) {
    const history = this.observations.get(model) ?? new Map<AiAdvancedCapability, number>();
    history.set(capability, Date.now());
    this.observations.set(model, history);
  }

  private readonly available = new Set<string>();

  constructor(
    private readonly config: CompatibleProviderConfig,
    private readonly maxContextChars: number,
    private readonly timeoutMs: number,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.id = config.id;
    this.label = config.id.slice('custom-'.length) + ' (' + new URL(config.endpoint).host + ')';
    const supports = (name: AiAdvancedCapability) => config.models.some(model => model.verified.includes(name));
    this.capabilities = {
      textGeneration: true, streaming: supports('streaming'),
      structuredOutput: supports('structuredOutput'), toolCalling: supports('toolCalling'),
    };
  }

  async status(signal?: AbortSignal): Promise<AiProviderStatus> {
    if (signal?.aborted) throw new AiProviderCancelledError();
    const models = this.config.models.map(model => {
      const status = modelStatus(model, this.available.has(model.id));
      const now = Date.now();
      const observations = [...(this.observations.get(model.id) ?? [])]
        .map(([capability, verifiedAt]) => ({ capability, verifiedAt, expiresAt: verifiedAt + 3_600_000 }))
        .filter(item => item.verifiedAt <= now && now < item.expiresAt);
      return observations.length ? { ...status, observations } : status;
    });
    return {
      id: this.id, label: this.label, configured: Boolean(this.config.apiKey), models, capabilities: this.capabilities,
      status: !this.config.apiKey ? 'not_configured' : models.every(m => m.status === 'available') ? 'available' : 'configured',
    };
  }

  private async send(request: ProviderGenerationRequest, signal?: AbortSignal, capability?: AiAdvancedCapability, extra = {}) {
    if (signal?.aborted) throw new AiProviderCancelledError();
    const model = this.config.models.find(m => m.id === request.model);
    if (request.options !== undefined || !model || !this.config.apiKey) throw new AiProviderUnavailableError();
    if (capability && !model.verified.includes(capability)) throw new AiProviderCapabilityUnavailableError(capability);
    const input = prepareRemoteInput(request, this.maxContextChars, capability ? JSON.stringify(extra) : undefined);
    const timeout = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await this.fetcher(this.config.endpoint, {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { Authorization: 'Bearer ' + this.config.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...compatibleRequestBody(request, input, capability === 'streaming'),
          ...extra,
        }),
      });
      if (!response.ok || signal?.aborted) {
        await response.body?.cancel();
        if (response.status === 429) throw new AiProviderBusyError();
        throw new AiProviderUnavailableError();
      }
      return response;
    } catch (error) {
      if (error instanceof AiProviderBusyError) throw error;
      this.fail(model.id, signal);
    }
  }

  private fail(model: string, signal?: AbortSignal): never {
    if (signal?.aborted) throw new AiProviderCancelledError();
    this.observations.delete(model);
    this.available.delete(model);
    throw new AiProviderUnavailableError();
  }

  private async complete<T>(request: ProviderGenerationRequest, signal: AbortSignal | undefined,
    parse: (choice: z.infer<typeof completion>['choices'][number], result: ProviderGenerationResult) => T,
    capability?: AiAdvancedCapability, extra?: Record<string, unknown>) {
    const response = await this.send(request, signal, capability, extra);
    try {
      const payload = completion.parse(JSON.parse(await readBoundedBody(response, MAX_BYTES)));
      const choice = payload.choices[0]!;
      const text = choice.message.content?.trim() ?? '';
      if (signal?.aborted || (capability !== 'toolCalling' &&
          (!text || choice.finish_reason !== 'stop' || choice.message.tool_calls?.length))) throw new AiProviderUnavailableError();
      const result = parse(choice, {
        provider: this.id, model: request.model, text,
        ...(payload.usage ? { usage: { inputTokens: payload.usage.prompt_tokens, outputTokens: payload.usage.completion_tokens } } : {}),
      });
      if (capability && (capability !== 'toolCalling' || choice.message.tool_calls?.length)) {
        this.observe(request.model, capability);
      }
      this.available.add(request.model);
      return result;
    } catch {
      return this.fail(request.model, signal);
    }
  }

  generateText(request: ProviderGenerationRequest, signal?: AbortSignal) {
    return this.complete(request, signal, (_, result) => result);
  }

  generateStructured(request: ProviderStructuredGenerationRequest, signal?: AbortSignal) {
    return this.complete(request, signal, (_, result) => ({
      ...result, structured: z.fromJSONSchema(request.jsonSchema).parse(JSON.parse(result.text)),
    }), 'structuredOutput', {
      response_format: { type: 'json_schema', json_schema: { name: request.schemaName, strict: true, schema: request.jsonSchema } },
    });
  }

  requestToolCalls(request: ProviderToolRequest, signal?: AbortSignal) {
    const tools = request.tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
    return this.complete(request, signal, (choice) => {
      const calls = (choice.message.tool_calls ?? []).map(call => {
        const tool = request.tools.find(t => t.name === call.function.name);
        if (!tool || request.toolChoice === 'none') throw new AiProviderUnavailableError();
        const args = z.fromJSONSchema(tool.parameters).parse(JSON.parse(call.function.arguments));
        return { callId: call.id, name: tool.name, arguments: args };
      });
      if ((choice.finish_reason === 'tool_calls') !== Boolean(calls.length) ||
          (!calls.length && request.toolChoice === 'required') || new Set(calls.map(c => c.callId)).size !== calls.length) {
        throw new AiProviderUnavailableError();
      }
      return { provider: this.id, model: request.model, calls };
    }, 'toolCalling', { tools, tool_choice: request.toolChoice });
  }

  async *streamText(request: ProviderGenerationRequest, signal?: AbortSignal): AsyncIterable<ProviderStreamEvent> {
    const response = await this.send(request, signal, 'streaming');
    const reader = response.body?.getReader();
    if (!reader) return this.fail(request.model, signal);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    let bytes = 0;
    let chars = 0;
    let stopped = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done || signal?.aborted) return this.fail(request.model, signal);
        bytes += value.byteLength;
        if (bytes > MAX_BYTES) return this.fail(request.model, signal);
        const lines = (buffer + decoder.decode(value, { stream: true })).split('\n');
        buffer = lines.pop()!;
        for (const line of lines) {
          if (signal?.aborted) return this.fail(request.model, signal);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]' && stopped && chars) {
            this.available.add(request.model);
            this.observe(request.model, 'streaming');
            yield { type: 'completed' };
            return;
          }
          if (stopped) return this.fail(request.model, signal);
          const part = chunk.parse(JSON.parse(data)).choices[0]!;
          stopped = part.finish_reason === 'stop';
          if (!part.delta.content) continue;
          chars += part.delta.content.length;
          if (chars > 32000) return this.fail(request.model, signal);
          yield { type: 'text_delta', delta: part.delta.content };
        }
      }
    } catch {
      this.fail(request.model, signal);
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}
