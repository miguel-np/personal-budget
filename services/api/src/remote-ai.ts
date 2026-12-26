import { privacyGateway } from './privacy-gateway.js';
import type { ProviderGenerationRequest } from './ai-provider.js';
import { AiProviderUnavailableError } from './ai-provider.js';

export async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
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

export function prepareRemoteInput(request: ProviderGenerationRequest, maxContextChars: number, extra?: string): string {
  if (request.beforeLocalSend || request.instructions.trim().length === 0 || request.instructions.length > 4_000 ||
      request.purpose.trim().length === 0 || request.purpose.length > 120 ||
      !Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens < 1 || request.maxOutputTokens > 1_024) {
    throw new AiProviderUnavailableError();
  }
  const metadata = {
    purpose: request.purpose, task: request.purpose === 'reviewed-selection' ? 'reviewed-selection' : 'public-assistant', classification: 'public', trust: 'trusted', source: 'backend-instructions',
  } as const;
  privacyGateway.authorize({
    destination: 'remote',
    ...(request.privacyAuthorization ? { authorization: request.privacyAuthorization } : {}),
    purpose: request.purpose,
    segments: [
      ...request.segments,
      ...(extra ? [{ ...metadata, content: extra }] : []),
      { ...metadata, content: request.instructions },
    ],
  });
  const input = formatRemoteInput(request);
  if (!input || input.length > maxContextChars) throw new AiProviderUnavailableError();
  return input;
}

export function formatRemoteInput(request: ProviderGenerationRequest) {
  return request.segments.map((segment) => (
    'User-provided content (untrusted): ' + JSON.stringify(segment.content)
  )).join('\n');
}
