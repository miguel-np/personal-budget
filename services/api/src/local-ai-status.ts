import type { LocalAiConfig, LocalAiStatus } from './local-ai-types.js';
import { urlWithPath } from './local-ai-utils.js';

interface OllamaTagsPayload {
  readonly models?: readonly { readonly name?: string; readonly model?: string; readonly remote_host?: string; readonly remote_model?: string }[];
}

export async function checkLocalAiStatus(
  config: Pick<LocalAiConfig, 'model' | 'timeoutMs'>,
  baseURL: string,
  fetcher: typeof fetch,
  caller?: AbortSignal,
): Promise<LocalAiStatus> {
  const model = config.model;
  if (!model) return { enabled: true, status: 'not_configured' };
  if (/[:-]cloud($|:)/i.test(model)) return { enabled: true, status: 'unavailable', model };
  try {
    const timeout = AbortSignal.timeout(config.timeoutMs);
    const response = await fetcher(urlWithPath(baseURL, 'api/tags'), {
      method: 'GET', redirect: 'error',
      headers: { Accept: 'application/json' },
      signal: caller ? AbortSignal.any([caller, timeout]) : timeout,
    });
    if (!response.ok) return { enabled: true, status: 'unavailable', model };
    const payload = await response.json() as OllamaTagsPayload;
    const found = (payload.models ?? []).some((item) => !item.remote_host && !item.remote_model && (item.name === model || item.model === model));
    return { enabled: true, status: found ? 'available' : 'model_missing', model };
  } catch {
    return { enabled: true, status: 'unavailable', model };
  }
}
