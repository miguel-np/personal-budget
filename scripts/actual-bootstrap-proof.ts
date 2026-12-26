import { request as httpRequest } from 'node:http';
import { z } from 'zod';

type AccountPath = '/needs-bootstrap' | '/bootstrap' | '/login' | '/validate' | '/logout';
type Reply = { readonly status: number; readonly body: unknown };
export type BootstrapRequest = (
  method: 'GET' | 'POST', path: AccountPath, payload?: Readonly<Record<string, string>>, session?: string,
) => Promise<Reply>;

// No ambient proxy, URL override, redirects, automatic retry or response logging.
export const requestBootstrapAccount: BootstrapRequest = (method, path, payload, session) => new Promise((resolve, reject) => {
  const serialized = payload === undefined ? undefined : JSON.stringify(payload);
  const req = httpRequest({
    protocol: 'http:', hostname: '127.0.0.1', port: 5006, path: '/account' + path,
    method, agent: false, signal: AbortSignal.timeout(10_000),
    headers: {
      accept: 'application/json',
      ...(serialized === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(serialized) }),
      ...(session === undefined ? {} : { 'X-Actual-Token': session }),
    },
  }, response => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 16 * 1024) response.destroy(new Error('Account response too large.'));
      else chunks.push(chunk);
    });
    response.on('error', () => reject(new Error('Account response unavailable.')));
    response.on('end', () => {
      if (!response.complete || !/^application\/json(?:;|$)/iu.test(response.headers['content-type'] ?? '')) {
        reject(new Error('Account response could not be verified.'));
        return;
      }
      try { resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown }); }
      catch { reject(new Error('Account response could not be verified.')); }
    });
  });
  req.on('error', () => reject(new Error('Account request unavailable.')));
  req.end(serialized);
});

const statusSchema = z.object({
  status: z.literal('ok'),
  data: z.object({
    bootstrapped: z.boolean(), loginMethod: z.literal('password'), multiuser: z.literal(false),
    availableLoginMethods: z.array(z.object({ method: z.literal('password'), active: z.literal(1), displayName: z.literal('Password') }).strict()),
  }).strict(),
}).strict();
const tokenSchema = z.object({ status: z.literal('ok'), data: z.object({ token: z.uuid() }).strict() }).strict();
const adminSchema = z.object({
  status: z.literal('ok'),
  data: z.object({
    validated: z.literal(true), loginMethod: z.literal('password'), permission: z.literal('ADMIN'), userId: z.uuid(),
    userName: z.literal(''), displayName: z.literal(''), prefs: z.record(z.string(), z.unknown()),
  }).strict(),
}).strict();
const logoutSchema = z.object({ status: z.literal('ok'), data: z.object({}).strict() }).strict();
const rejectedSchema = z.object({ status: z.literal('error'), reason: z.literal('already-bootstrapped') }).strict();

async function requireStatus(request: BootstrapRequest, bootstrapped: boolean): Promise<void> {
  const response = await request('GET', '/needs-bootstrap');
  const parsed = statusSchema.safeParse(response.body);
  if (response.status !== 200 || !parsed.success || parsed.data.data.bootstrapped !== bootstrapped ||
      parsed.data.data.availableLoginMethods.length !== (bootstrapped ? 1 : 0)) throw new Error('Unexpected canonical bootstrap status.');
}
function readToken(response: Reply): string {
  const parsed = tokenSchema.safeParse(response.body);
  if (response.status !== 200 || !parsed.success) throw new Error('Authentication receipt could not be verified.');
  return parsed.data.data.token;
}
async function validateAdmin(request: BootstrapRequest, token: string): Promise<string> {
  const response = await request('GET', '/validate', undefined, token);
  const parsed = adminSchema.safeParse(response.body);
  if (response.status !== 200 || !parsed.success) throw new Error('Synthetic administrator could not be verified.');
  return parsed.data.data.userId;
}
async function login(request: BootstrapRequest, password: string, sessions: Set<string>): Promise<string> {
  const token = readToken(await request('POST', '/login', { password, loginMethod: 'password' }));
  sessions.add(token);
  return validateAdmin(request, token);
}
async function logoutAll(request: BootstrapRequest, sessions: ReadonlySet<string>): Promise<void> {
  let failed = false;
  for (const token of sessions) {
    try {
      const result = await request('POST', '/logout', { token });
      if (result.status !== 200 || !logoutSchema.safeParse(result.body).success) failed = true;
    } catch { failed = true; }
  }
  if (failed) throw new Error('Synthetic sessions could not all be closed.');
}

// The second POST is deliberately a NEGATIVE test, only after the positive
// fresh-only proof succeeded. Never invoke this from a production launcher.
export async function proveSyntheticBootstrap(request: BootstrapRequest, original: string, distinct: string): Promise<void> {
  if (!original || !distinct || original === distinct) throw new Error('Synthetic credentials must be distinct.');
  const sessions = new Set<string>();
  try {
    await requireStatus(request, false);
    const bootstrapped = readToken(await request('POST', '/bootstrap', { password: original }));
    sessions.add(bootstrapped);
    await requireStatus(request, true);
    const initialUser = await validateAdmin(request, bootstrapped);
    if (await login(request, original, sessions) !== initialUser) throw new Error('Synthetic administrator changed.');
    const denied = await request('POST', '/bootstrap', { password: distinct });
    if (denied.status !== 400 || !rejectedSchema.safeParse(denied.body).success) throw new Error('Second bootstrap was not rejected by the expected guard.');
    await requireStatus(request, true);
    if (await login(request, original, sessions) !== initialUser) throw new Error('Original synthetic administrator changed.');
  } finally { await logoutAll(request, sessions); }
}
