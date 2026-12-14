const MAX_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 4_000;

export class EconomicTransportError extends Error {
  public constructor(public readonly retryable: boolean, public readonly retryAfterMs = 0) {
    super('Official statistics request failed.');
  }
}

function retryAfter(value: string | null, now: number): number {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1_000, Number.MAX_SAFE_INTEGER - now);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : 0;
}

async function readJson(response: Response): Promise<unknown> {
  const size = Number(response.headers.get('content-length'));
  if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
      size > MAX_BYTES || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new EconomicTransportError(false);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let count = 0;
  let json = '';
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      count += item.value.byteLength;
      if (count > MAX_BYTES) throw new EconomicTransportError(false);
      json += decoder.decode(item.value, { stream: true });
    }
    try { return JSON.parse(json + decoder.decode()) as unknown; }
    catch { throw new EconomicTransportError(false); }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally { reader.releaseLock(); }
}

export async function fetchEconomicJson(
  fetcher: typeof fetch, url: string, validators: Readonly<Record<string, string>>, now: number,
): Promise<{ readonly kind: 'unchanged' } | { readonly kind: 'updated'; readonly body: unknown; readonly validators: Readonly<Record<string, string>> }> {
  const response = await fetcher(url, {
    method: 'GET', headers: { accept: 'application/json', ...validators }, redirect: 'error',
    credentials: 'omit', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 304 && Object.keys(validators).length) return { kind: 'unchanged' };
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new EconomicTransportError(response.status === 429 || response.status >= 500, retryAfter(response.headers.get('retry-after'), now));
  }
  const etag = response.headers.get('etag');
  const modified = response.headers.get('last-modified');
  return {
    kind: 'updated', body: await readJson(response),
    validators: {
      ...(etag && etag.length <= 256 ? { 'if-none-match': etag } : {}),
      ...(modified && Number.isFinite(Date.parse(modified)) ? { 'if-modified-since': modified } : {}),
    },
  };
}
