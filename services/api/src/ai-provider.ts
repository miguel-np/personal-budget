import type { PrivacySegment } from './privacy-policy.js';
import type { PrivacyAuthorization } from './privacy-gateway.js';
import type { AiProviderTaskRequest, AiProviderTaskResult } from './ai-provider-tasks.js';

export type AiProviderId = 'ollama' | 'openai' | `custom-${string}`;
export type AiProviderAvailability = 'available' | 'configured' | 'disabled' | 'not_configured' | 'model_missing' | 'unavailable';

export interface AiProviderCapabilities {
  readonly textGeneration: boolean;
  readonly streaming: boolean;
  readonly structuredOutput: boolean;
  readonly toolCalling: boolean;
}

export type AiCapabilitySupport = 'supported' | 'unsupported' | 'unverified';
export type AiAdvancedCapability = 'streaming' | 'structuredOutput' | 'toolCalling';
export interface AiCapabilityVerification {
  readonly streaming: AiCapabilitySupport;
  readonly structuredOutput: AiCapabilitySupport;
  readonly toolCalling: AiCapabilitySupport;
}

export type ReasoningEffort = 'low' | 'medium' | 'high';
export interface GenerationOptions { readonly effort: ReasoningEffort }

export interface AiProviderModelStatus {
  readonly reasoning?: readonly { effort: ReasoningEffort; verifiedAt: number; expiresAt: number }[];
  readonly id: string;
  readonly status: 'available' | 'configured' | 'model_missing' | 'unavailable';
  /** True only after a capability has been verified for this model. */
  readonly capabilities: AiProviderCapabilities;
  readonly capabilitySupport: AiCapabilityVerification;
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
  readonly options?: GenerationOptions;
  /** Stable internal purpose identifier, not arbitrary instructions from the user. */
  readonly purpose: string;
  /** Explicitly selected model from the provider's configured allowlist. */
  readonly model: string;
  /** Backend-owned instructions. User text must only appear inside segments. */
  readonly instructions: string;
  readonly segments: readonly PrivacySegment[];
  /** Required by Privacy Gateway for every remote provider request. */
  readonly privacyAuthorization?: PrivacyAuthorization;
  readonly maxOutputTokens: number;
}

export interface ProviderStructuredGenerationRequest extends ProviderGenerationRequest {
  readonly schemaName: string;
  readonly jsonSchema: Readonly<Record<string, unknown>>;
}

export interface ProviderStructuredGenerationResult extends ProviderGenerationResult {
  readonly structured: unknown;
}

export interface ProviderToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface ProviderToolCall {
  readonly callId: string;
  readonly name: string;
  /** Untrusted JSON-like arguments; the backend validates them before execution. */
  readonly arguments: unknown;
}

export interface ProviderToolRequest extends ProviderGenerationRequest {
  readonly tools: readonly ProviderToolDefinition[];
  readonly toolChoice: 'auto' | 'none' | 'required';
}

export interface ProviderToolCallResult {
  readonly provider: AiProviderId;
  readonly model: string;
  readonly calls: readonly ProviderToolCall[];
}

export type ProviderStreamEvent =
  | { readonly type: 'text_delta'; readonly delta: string }
  | { readonly type: 'completed' };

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
  probeEffort?(model: string, effort: ReasoningEffort, signal: AbortSignal): Promise<void>;
  status(signal?: AbortSignal): Promise<AiProviderStatus>;
  generateText(request: ProviderGenerationRequest, signal?: AbortSignal): Promise<ProviderGenerationResult>;
  /** Typed backend task port; adapters must not expose arbitrary tools or ambient access. */
  executeTask?(request: AiProviderTaskRequest, signal?: AbortSignal): Promise<AiProviderTaskResult>;
  generateStructured?(
    request: ProviderStructuredGenerationRequest,
    signal?: AbortSignal,
  ): Promise<ProviderStructuredGenerationResult>;
  streamText?(
    request: ProviderGenerationRequest,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderStreamEvent>;
  requestToolCalls?(
    request: ProviderToolRequest,
    signal?: AbortSignal,
  ): Promise<ProviderToolCallResult>;
}

export class AiProviderCapabilityUnavailableError extends Error {
  public constructor(capability: 'streaming' | 'structuredOutput' | 'toolCalling') {
    super('The selected AI model does not support the requested capability: ' + capability + '.');
    this.name = 'AiProviderCapabilityUnavailableError';
  }
}

export class AiProviderTaskUnavailableError extends Error {
  public constructor() {
    super('The selected AI provider does not implement this task.');
    this.name = 'AiProviderTaskUnavailableError';
  }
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
