import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { compatibleProviderId } from './compatible-config.js';

const tool = z.string().regex(/^[a-z][a-z_]{1,60}$/);
const profile = z.object({
  generation: z.uuid().optional(),
  permissions: z.array(tool).max(100),
  fields: z.record(tool, z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9.]{0,150}$/)).max(100)).optional(),
});
const activity = z.object({
  generation: z.uuid(),
  at: z.iso.datetime(),
  tool,
  result: z.enum(['ok', 'error']),
});

export async function managedProfiles(directory: string) {
  const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const result = [];
  for (const file of files) {
    if (!file.isFile() || !/^[a-z][a-z0-9_-]{0,39}\.json$/.test(file.name)) continue;
    const alias = file.name.slice(0, -5);
    try {
      const current = profile.parse(JSON.parse(await readFile(join(directory, file.name), 'utf8')));
      if (!current.generation) continue;
      const recent = await readFile(join(directory, alias + '.activity'), 'utf8')
        .then((raw) => activity.parse(JSON.parse(raw)))
        .catch(() => undefined);
      const last =
        recent?.generation === current.generation ? { at: recent.at, tool: recent.tool, result: recent.result } : null;
      result.push({ alias, permissions: current.permissions, fields: current.fields ?? {}, last });
    } catch {
      result.push({ alias, invalid: true });
    }
  }
  return result;
}

const actions = new Map([
  ['/api/v1/assistant/sharing', 'Selección personal'],
  ['/api/v1/assistant/chat', 'Consulta'],
  ['/api/v1/assistant/plan', 'Plan público'],
  ['/api/v1/assistant/web-search', 'Búsqueda web'],
]);
const target = z.object({ provider: z.union([z.literal('openai'), z.literal('ollama'), compatibleProviderId]) });

export function registerSharingStatus(
  app: FastifyInstance,
  profilesDirectory = join(homedir(), '.personal-budget', 'mcp-clients'),
) {
  const recent: { action: string; provider: string; at: string; status: number }[] = [];
  app.addHook('onResponse', async (request, reply) => {
    const path = request.routeOptions.url ?? '';
    const action = actions.get(path);
    if (!action || request.method !== 'POST') return;
    if (
      (path.endsWith('/sharing') || path.endsWith('/plan')) &&
      !z.object({ confirmed: z.literal(true) }).safeParse(request.body).success
    )
      return;
    const parsed = target.safeParse(request.body);
    const provider = path.endsWith('/web-search') ? 'SearXNG' : parsed.data?.provider;
    if (!provider) return;
    recent.unshift({ action, provider, at: new Date().toISOString(), status: reply.statusCode });
    recent.length = Math.min(recent.length, 20);
  });
  app.get('/api/v1/assistant/sharing/status', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const profiles = await managedProfiles(profilesDirectory).catch(() => null);
    return { recent, profiles };
  });
}
