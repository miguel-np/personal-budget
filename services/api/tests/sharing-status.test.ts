import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { managedProfiles, registerSharingStatus } from '../src/sharing-status.js';

const generation = '6b3c70a9-df3c-470a-8bb4-7060d450c578';
const previous = 'a38058d5-74e6-40ea-810c-a9ae4a696e22';
const tool = 'get_recurring_candidates';
const at = '2026-01-01T10:00:00Z';

it('keeps only recent request metadata and skips unconfirmed previews', async () => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'sharing-status-'));
  const app = Fastify();
  registerSharingStatus(app, directory.path);
  const sharingPath = '/api/v1/assistant/sharing';
  app.post(sharingPath, async (_request, reply) => reply.code(202).send({ answer: 'Respuesta sintética' }));
  app.post('/api/v1/assistant/chat', async (_request, reply) => reply.code(200).send({ answer: 'Respuesta sintética' }));
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const status = () => app.inject({ method: 'GET', url: sharingPath + '/status' });
  try {
    const selection = { provider: 'openai', question: 'Pregunta sintética', confirmationId: generation };
    await post(sharingPath, selection);
    expect((await status()).json()).toEqual({ recent: [], profiles: [] });
    for (let index = 0; index < 21; index++) {
      await post('/api/v1/assistant/chat', { provider: 'ollama', input: 'Consulta sintética' });
    }
    await post(sharingPath, { ...selection, confirmed: true });

    const response = await status();
    expect(response.headers['cache-control']).toBe('no-store');
    const recent = response.json().recent;
    expect(recent).toHaveLength(20);
    expect(recent[0]).toEqual({ action: 'Selección personal', provider: 'openai', at: expect.any(String), status: 202 });
    expect(recent.slice(1)).toEqual(
      Array.from({ length: 19 }, () => ({ action: 'Consulta', provider: 'ollama', at: expect.any(String), status: 200 })),
    );
  } finally {
    await app.close();
  }
});

it('returns only active MCP permissions and activity for the current configuration', async () => {
  await using directory = await mkdtempDisposable(join(tmpdir(), 'sharing-profiles-'));
  const fields = { [tool]: ['candidates.occurrenceCount'] };
  const profile = { permissions: [tool], fields, generation, unused: 'Sintético y privado' };
  const activity = { generation, at, tool, result: 'ok', content: 'Contenido sintético' };
  const write = (filename: string, value: object) => writeFile(join(directory.path, filename), JSON.stringify(value));
  await Promise.all([
    write('activo.json', profile),
    write('activo.activity', activity),
    write('anterior.json', profile),
    write('anterior.activity', { ...activity, generation: previous }),
    write('revocado.json', { permissions: [] }),
    write('invalido.json', { permissions: 'incorrectas' }),
  ]);
  expect((await managedProfiles(directory.path)).sort((a, b) => a.alias.localeCompare(b.alias))).toEqual([
    { alias: 'activo', permissions: [tool], fields, last: { at, tool, result: 'ok' } },
    { alias: 'anterior', permissions: [tool], fields, last: null },
    { alias: 'invalido', invalid: true },
  ]);
});
