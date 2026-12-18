import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as FastifyModule from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { AiProviderRegistry } from '../src/ai-provider-registry.js';
import { buildApp } from '../src/app.js';
import { OpenAiResponsesProvider } from '../src/openai-provider.js';
import { cleanupTestApps, config, createRepository, openApps, temporaryDirectories } from './app-test-fixtures.js';

const logs = vi.hoisted(() => [] as string[]);
vi.mock('fastify', async (importOriginal) => {
  const fastify = await importOriginal<typeof FastifyModule>();
  return {
    ...fastify,
    // Use the real server and its default logger configuration, changing only the destination.
    default: (options: FastifyModule.FastifyServerOptions) => typeof options.logger === 'object'
      ? fastify.default({ ...options, logger: { ...options.logger, stream: { write: (line: string) => { logs.push(line); } } } })
      : fastify.default(options),
  };
});

afterEach(cleanupTestApps);

it('logs a sanitized local analysis failure without sending it to the public provider', async () => {
  const privateMarker = 'synthetic-private-ledger-marker';
  const directory = await mkdtemp(join(tmpdir(), 'hybrid-analysis-logging-'));
  temporaryDirectories.push(directory);
  const listTransactions = vi.fn(async () => { throw new Error(privateMarker); });
  const fetcher = vi.fn<typeof fetch>();
  const provider = new OpenAiResponsesProvider({
    apiKey: 'synthetic-only', models: ['demo'], timeoutMs: 2000, maxContextChars: config.aiMaxContextChars,
  }, fetcher);
  const app = await buildApp({
    repository: createRepository({ listTransactions }),
    config: { ...config, actualDataDir: directory, actualCacheDir: directory, appStateDir: directory, logLevel: 'info' },
    aiProviderRegistry: new AiProviderRegistry([provider]),
  });
  openApps.push(app);
  const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/assistant/apply-plan', payload });
  const request = {
    plan: { version: 1, operations: ['spending'] }, startDate: '2026-10-01', endDate: '2026-10-31',
    previousStartDate: '2026-09-01', previousEndDate: '2026-09-30',
  };
  const preview = await post({ ...request, confirmed: false });
  expect(preview.statusCode).toBe(200);
  expect(listTransactions).not.toHaveBeenCalled();
  const response = await post({ ...request, confirmed: true, revision: preview.json().localPreview.revision });

  expect(listTransactions).toHaveBeenCalled();
  expect(response.statusCode).toBe(502);
  expect(response.json()).toEqual({
    error: { code: 'UPSTREAM_FAILURE', message: 'The local finance service could not complete this request.' },
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(logs.join('')).not.toContain(privateMarker);
  expect(logs.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
    level: 50, msg: 'Request failed.', errorType: 'Error',
  }));
});
