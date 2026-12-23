import { base, TIMEOUT } from './runtime-config.mjs';
import { MAX_OUTPUT } from './tool-definitions.mjs';

async function boundedBody(response, maxBytes) {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw Error('Local API response exceeds size limit.');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw Error('Local API response exceeds size limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}
export async function api(path, options = {}) {
  const url = new URL(path, base);
  const method = options.method ?? 'GET';
  const headers = { Accept: 'application/json' };
  if (process.env.APP_ACCESS_TOKEN) headers.Authorization = 'Bearer ' + process.env.APP_ACCESS_TOKEN;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    method,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT),
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw Error('Local finance API request failed.');
  }
  const raw = await boundedBody(response, MAX_OUTPUT);
  const payload = JSON.parse(raw);
  if (!payload || typeof payload !== 'object' || payload.error) throw Error('Local API returned invalid data.');
  return payload;
}
