import type { LocalAiConfig, LocalAiStatus } from './local-ai-types.js';
import { urlWithPath } from './local-ai-utils.js';

interface OllamaTagsPayload {
  readonly models?: readonly { readonly name?: string; readonly model?: string }[];
}

export async function checkLocalAiStatus(
  config: Pick<LocalAiConfig, 'model' | 'timeoutMs'>,
  baseURL: string,
  fetcher: typeof fetch,
): Promise<LocalAiStatus> {
  const model = config.model;
  if (!model) return { enabled: true, status: 'not_configured' };
  try {
    const response = await fetcher(urlWithPath(baseURL, 'api/tags'), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!response.ok) return { enabled: true, status: 'unavailable', model };
    const payload = await response.json() as OllamaTagsPayload;
    const found = (payload.models ?? []).some((item) => item.name === model || item.model === model);
    return { enabled: true, status: found ? 'available' : 'model_missing', model };
  } catch {
    return { enabled: true, status: 'unavailable', model };
  }
}
