import { get } from 'node:http';
import { Readable } from 'node:stream';
import { z } from 'zod';

export const FirstBudgetServerURL = 'http://127.0.0.1:5006';
const bootstrapURL = FirstBudgetServerURL + '/account/needs-bootstrap';
const maxStatusBytes = 8192;
export type BootstrapStatusFetcher = (url: string, init: RequestInit) => Promise<Response>;

/** One direct loopback request; no ambient proxy, credential, or redirect handling. */
export const fetchLocalBootstrapStatus: BootstrapStatusFetcher = (url, init) => new Promise((resolve, reject) => {
  if (url !== bootstrapURL) { reject(new Error('Invalid bootstrap endpoint.')); return; }
  const request = get(bootstrapURL, {
    agent: false, headers: { accept: 'application/json' },
    ...(init.signal ? { signal: init.signal } : {}),
  }, response => {
    if (response.statusCode !== 200) {
      response.destroy();
      reject(new Error('Actual bootstrap status is unavailable.'));
      return;
    }
    const contentType = response.headers['content-type'] ?? '';
    resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, {
      headers: { 'content-type': contentType },
    }));
  });
  request.once('error', reject);
});
const BootstrapSchema = z.object({
  status: z.literal('ok'),
  data: z.object({
    bootstrapped: z.literal(true),
    loginMethod: z.literal('password'),
    multiuser: z.literal(false),
    availableLoginMethods: z.tuple([z.object({
      method: z.literal('password'),
      // The pinned 26.12 sync server maps the SQLite integer directly.
      active: z.literal(1),
    })]),
  }),
});

const AdminSchema = z.object({
  offline: z.literal(false),
  tokenExpired: z.literal(false),
  loginMethod: z.literal('password'),
  permission: z.literal('ADMIN'),
  userId: z.string().uuid(),
});

async function boundedStatus(response: Response): Promise<unknown> {
  if (!response.ok || response.redirected || !response.body ||
      !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    await response.body?.cancel();
    throw new Error('Actual bootstrap status is unavailable.');
  }
  const reader = response.body.getReader();
  const buffer = new Uint8Array(maxStatusBytes);
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (length + part.value.byteLength > maxStatusBytes) throw new Error('Actual bootstrap status exceeds its allowed size.');
      buffer.set(part.value, length);
      length += part.value.byteLength;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length))) as unknown;
}

/** Raw authoritative status: pinned SDK's normalized status substitutes defaults for missing fields. */
export async function assertPasswordMode(fetchStatus: BootstrapStatusFetcher): Promise<void> {
  const response = await fetchStatus(bootstrapURL, {
    method: 'GET', redirect: 'error', credentials: 'omit',
    signal: AbortSignal.timeout(3000), headers: { accept: 'application/json' },
  });
  BootstrapSchema.parse(await boundedStatus(response));
}

export function assertPasswordAdministrator(identity: unknown): void {
  AdminSchema.parse(identity);
}
