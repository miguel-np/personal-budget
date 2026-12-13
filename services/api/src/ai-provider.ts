import type { PrivacySegment } from './privacy-policy.js';

export type AiProviderId = 'ollama' | 'openai';
export type AiProviderAvailability = 'available' | 'configured' | 'disabled' | 'not_configured' | 'model_missing' | 'unavailable';

export interface AiProviderCapabilities {
  readonly textGeneration: boolean;
  readonly streaming: boolean;
  readonly structuredOutput: boolean;
  readonly toolCalling: boolean;
}

export interface AiProviderModelStatus {
  readonly id: string;
  readonly status: 'available' | 'configured' | 'model_missing' | 'unavailable';
  readonly capabilities: AiProviderCapabilities;
}

export interface AiProviderStatus {
  readonly id: AiProviderId;
  readonly label: string;
  readonly status: AiProviderAvailability;
  readonly configured: boolean;
  readonly model?: string;
  readonly models: readonly AiProviderModelStatus[];
  readonly capabilities: AiProviderCapabilities;
}

export interface ProviderGenerationRequest {
  /** Stable internal purpose identifier, not arbitrary instructions from the user. */
  readonly purpose: string;
  /** Explicitly selected model from the provider's configured allowlist. */
  readonly model: string;
  /** Backend-owned instructions. User text must only appear inside segments. */
  readonly instructions: string;
  readonly segments: readonly PrivacySegment[];
  readonly maxOutputTokens: number;
}


export type ProviderJsonSchema = Readonly<Record<string, unknown>>;

export interface ProviderStreamEvent {
  readonly type: 'text_delta' | 'completed';
  readonly text?: string;
  readonly usage?: ProviderUsage;
}

export interface ProviderStructuredRequest extends ProviderGenerationRequest {
  readonly schemaName: string;
  readonly schema: ProviderJsonSchema;
}

export interface ProviderStructuredResult extends ProviderGenerationResult {
  readonly value: unknown;
}

export interface ProviderToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: ProviderJsonSchema;
}

export interface ProviderToolRequest extends ProviderGenerationRequest {
  /** Tool definitions are backend-owned allowlisted capabilities, never user supplied. */
  readonly tools: readonly ProviderToolDefinition[];
}

export interface ProviderToolCall {
  readonly id: string;
  readonly name: string;
  /** Parsed, untrusted JSON; the backend must validate it against its own operation schema. */
  readonly arguments: unknown;
}

export interface ProviderToolCallResult extends ProviderGenerationResult {
  readonly toolCalls: readonly ProviderToolCall[];
}

export interface ProviderUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ProviderGenerationResult {
  readonly provider: AiProviderId;
  readonly model: string;
  readonly text: string;
  /** Providers may not expose usage; absence is explicit. */
  readonly usage?: ProviderUsage;
}

export interface AiProviderAdapter {
  readonly id: AiProviderId;
  readonly label: string;
  readonly capabilities: AiProviderCapabilities;
  status(signal?: AbortSignal): Promise<AiProviderStatus>;
  generateText(request: ProviderGenerationRequest, signal?: AbortSignal): Promise<ProviderGenerationResult>;
  streamText?(request: ProviderGenerationRequest, signal?: AbortSignal): AsyncIterable<ProviderStreamEvent>;
  generateStructured?(request: ProviderStructuredRequest, signal?: AbortSignal): Promise<ProviderStructuredResult>;
  requestToolCalls?(request: ProviderToolRequest, signal?: AbortSignal): Promise<ProviderToolCallResult>;
}

export class AiProviderUnavailableError extends Error {
  public constructor() {
    super('The selected AI provider is unavailable.');
    this.name = 'AiProviderUnavailableError';
  }
}

export class AiProviderBusyError extends Error {
  public constructor() {
    super('The selected AI provider is busy.');
    this.name = 'AiProviderBusyError';
  }
}

export class AiProviderCancelledError extends Error {
  public constructor() {
    super('The AI request was cancelled.');
    this.name = 'AiProviderCancelledError';
  }
}

export class AiProviderCapabilityUnavailableError extends Error {
  public constructor() {
    super('The selected model does not advertise this capability.');
    this.name = 'AiProviderCapabilityUnavailableError';
  }
}

export class AiProviderInvalidOutputError extends Error {
  public constructor() {
    super('The selected model returned output outside the required contract.');
    this.name = 'AiProviderInvalidOutputError';
  }
}
