import { AiProviderRegistry, OllamaProviderAdapter } from './ai-provider-registry.js';
import type { AiProviderRegistry as AiProviderRegistryType } from './ai-provider-registry.js';
import { OpenAiResponsesProvider } from './openai-provider.js';
import type { AppConfig } from './config.js';
import type { LocalAiClient } from './local-ai.js';

type OpenAiAdmission =
  | { readonly allowed: false; readonly retryAfterSeconds: number }
  | { readonly allowed: true; readonly release: () => void };

export function createAiProviderRuntime(
  config: AppConfig,
  localAi: LocalAiClient,
  override?: AiProviderRegistryType,
): {
  readonly aiProviderRegistry: AiProviderRegistryType;
  readonly reserveOpenAiRequest: () => OpenAiAdmission;
} {
  const aiProviderRegistry = override ?? new AiProviderRegistry([
    new OllamaProviderAdapter(localAi),
    new OpenAiResponsesProvider({
      ...(config.openAiApiKey ? { apiKey: config.openAiApiKey } : {}),
      ...(config.openAiModel ? { model: config.openAiModel } : {}),
      ...(config.openAiModels ? { models: config.openAiModels } : {}),
      timeoutMs: config.openAiTimeoutMs ?? 45_000,
      maxContextChars: config.aiMaxContextChars,
    }),
  ]);

  const requestTimes: number[] = [];
  let requestsInFlight = 0;
  const reserveOpenAiRequest = (): OpenAiAdmission => {
    const now = Date.now();
    while (requestTimes.length > 0 && requestTimes[0]! <= now - 60_000) requestTimes.shift();
    if (requestsInFlight >= 2) return { allowed: false, retryAfterSeconds: 1 };
    const maximum = config.openAiMaxRequestsPerMinute ?? 10;
    if (requestTimes.length >= maximum) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((requestTimes[0]! + 60_000 - now) / 1_000)),
      };
    }
    requestTimes.push(now);
    requestsInFlight += 1;
    let released = false;
    return {
      allowed: true,
      release: () => {
        if (released) return;
        released = true;
        requestsInFlight = Math.max(0, requestsInFlight - 1);
      },
    };
  };
  return { aiProviderRegistry, reserveOpenAiRequest };
}
