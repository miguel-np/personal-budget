import { afterEach, describe, expect, it, vi } from 'vitest';
import { compatibleProviders } from '../src/compatible-config.js';
import { cleanupTestApps, config, createRepository, createTestApp } from './app-test-fixtures.js';

afterEach(async () => {
  vi.unstubAllGlobals();
  await cleanupTestApps();
});

const settings = {
  ...config, aiEnabled: true, webSearchEnabled: true, ollamaModel: 'local',
  openAiApiKey: 'synthetic', openAiModel: 'text',
  compatibleProviders: compatibleProviders({
    AI_COMPATIBLE_PROVIDERS: JSON.stringify([{
      id: 'custom-demo', endpoint: 'https://demo.example/v1/chat/completions',
      models: [{ id: 'structured', verified: ['structuredOutput'] }],
    }]),
    AI_DEMO_API_KEY: 'synthetic',
  }),
};
const payload = {
  provider: 'openai', model: 'text', intent: 'web-search-draft',
  question: 'Plazos de renta 2025', publicDataConfirmed: true,
};
const suggestion = 'AEAT IRPF 2025 calendario oficial';
const completion = (text: string) => Response.json({
  status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
});

async function setup(overrides = {}) {
  const repository = createRepository();
  const search = vi.fn();
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const app = await createTestApp(repository, { ...settings, ...overrides }, { search });
  const draft = (changes = {}) => app.inject({
    method: 'POST', url: '/api/v1/assistant/chat', payload: { ...payload, ...changes },
  });
  return { repository, search, fetcher, draft };
}

describe('public search drafting', () => {
  it('only submits an explicitly approved topic and shares the public request quota', async () => {
    const { repository, search, fetcher, draft } = await setup({ openAiMaxRequestsPerMinute: 1 });
    for (const invalid of [{ publicDataConfirmed: false }, { accountId: 'private' }, { taxYear: '2025' },
      { domains: ['boe.es'] }, { question: 'Mis ingresos son 3200' }, { model: 'unknown' }]) {
      expect((await draft(invalid)).statusCode).toBeGreaterThanOrEqual(400);
    }
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(completion(suggestion));
    expect((await draft()).json()).toEqual({ data: { provider: 'openai', model: 'text', suggestion } });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body.input).toBe('User-provided content (untrusted): "' + payload.question + '"');
    expect(body).not.toHaveProperty('tools');
    expect((await draft()).statusCode).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(search).not.toHaveBeenCalled();
    expect(repository.listTransactions).not.toHaveBeenCalled();
    expect(repository.listAccounts).not.toHaveBeenCalled();
  });

  it.each(['IRPF 2024 2026', 'IRPF 2025', 'IRPF 2026 2025', 'IRPF 2025 2026 artículo 32'])(
    'rejects changed, missing, reordered or invented numbers in %s without searching', async text => {
      const { fetcher, draft, search } = await setup();
      fetcher.mockResolvedValueOnce(completion(text));
      const result = await draft({ question: 'IRPF ejercicio 2025 presentación 2026' });
      expect(result.statusCode).toBe(422);
      expect(result.json().error.code).toBe('INVALID_SEARCH_DRAFT');
      expect(search).not.toHaveBeenCalled();
    },
  );

  it('uses verified structured output and never retries invalid JSON on a different provider', async () => {
    const { fetcher, draft } = await setup();
    const model = { provider: 'custom-demo', model: 'structured' };
    const response = (content: string) => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
    fetcher.mockResolvedValueOnce(response(JSON.stringify({ query: suggestion }))).mockResolvedValueOnce(response('invalid'));
    expect((await draft(model)).json()).toEqual({ data: { ...model, suggestion } });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body)).response_format.type).toBe('json_schema');
    expect((await draft(model)).statusCode).toBe(503);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(settings.compatibleProviders[0]!.endpoint));
  });

  it('keeps Ollama drafts local and separate from the budget and web tools', async () => {
    const { fetcher, draft, search, repository } = await setup();
    fetcher.mockResolvedValueOnce(Response.json({ models: [{ name: 'local' }] }))
      .mockResolvedValueOnce(Response.json({ message: { content: suggestion } }));
    const model = { provider: 'ollama', model: 'local' };
    expect((await draft({ ...model, publicDataConfirmed: undefined })).json()).toEqual({ data: { ...model, suggestion } });
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith(settings.ollamaBaseURL))).toBe(true);
    expect(search).not.toHaveBeenCalled();
    expect(repository.listAccounts).not.toHaveBeenCalled();
  });

  it('disables drafting with web search and rejects dangerous or overlong model output', async () => {
    const disabled = await setup({ webSearchEnabled: false });
    expect((await disabled.draft()).statusCode).toBe(503);
    expect(disabled.fetcher).not.toHaveBeenCalled();
    const { fetcher, draft, search } = await setup();
    for (const text of ['https://example.org', 'mi salario es 2000', 'a'.repeat(301), 'BOE\nIRPF', 'BOE\u202eIRPF']) {
      fetcher.mockResolvedValueOnce(completion(text));
      const result = await draft();
      expect(result.statusCode).toBe(422);
      expect(result.body).not.toContain(text);
    }
    expect(search).not.toHaveBeenCalled();
  });
});
