import { channel } from 'node:diagnostics_channel';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateLocalAcceptanceOrigin } from './local-acceptance-origin.mjs';

// Observe Node's actual outgoing ClientRequests, without saving URLs or header values.
// The isolated API uses fetch for Ollama and HTTPS for official documents.
export function observeSearchRequests(origin, queries) {
  const events = channel('http.client.request.start');
  let observed = 0;
  let rejected = 0;
  const observe = ({ request }) => {
    if (request.protocol !== 'http:') return;
    const query = queries[observed++];
    const expected = new URLSearchParams({ q: query, format: 'json', safesearch: '2', pageno: '1' });
    const headers = request.getHeaders();
    if (!query || request.method !== 'GET' || request.path !== '/search?' + expected ||
        headers.host !== origin.host || headers.accept !== 'application/json' ||
        headers['user-agent'] !== 'PersonalBudget/0.1 local-web-research' ||
        Object.keys(headers).some(name => !['host', 'accept', 'user-agent'].includes(name))) {
      rejected += 1;
    }
  };
  events.subscribe(observe);
  return () => {
    events.unsubscribe(observe);
    return { expected: queries.length, observed, rejected, matched: observed === queries.length && rejected === 0 };
  };
}

export async function startIsolatedAcceptance(base, queries) {
  const { buildApp, loadConfig } = await import('../services/api/dist/index.js');
  const { checkLocalAiStatus } = await import('../services/api/dist/local-ai-status.js');
  const search = validateLocalAcceptanceOrigin(process.env.WEB_SEARCH_BASE_URL);
  const local = validateLocalAcceptanceOrigin(process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434');
  if (new Set([base.origin, search.origin, local.origin]).size !== 3) throw new Error('Use distinct loopback ports.');
  const model = process.env.OLLAMA_RESEARCH_MODEL || process.env.OLLAMA_MODEL;
  if (!model || process.env.AI_ENABLED !== 'true' || process.env.WEB_SEARCH_ENABLED !== 'true') {
    throw new Error('Explicit local configuration required.');
  }
  // No .env file, Actual adapter, API keys, remote models or user state directories.
  const config = loadConfig({
    APP_PORT: base.port, AI_ENABLED: 'true', WEB_SEARCH_ENABLED: 'true',
    OLLAMA_MODEL: model, OLLAMA_BASE_URL: local.origin, WEB_SEARCH_BASE_URL: search.origin,
    AI_MAX_CONTEXT_CHARS: process.env.AI_MAX_CONTEXT_CHARS,
    WEB_SEARCH_MAX_RESULTS: process.env.WEB_SEARCH_MAX_RESULTS,
    WEB_SEARCH_MAX_RESPONSE_KB: process.env.WEB_SEARCH_MAX_RESPONSE_KB,
    WEB_SEARCH_TIMEOUT_SECONDS: process.env.WEB_SEARCH_TIMEOUT_SECONDS,
    WEB_SEARCH_MAX_QUERY_CHARS: process.env.WEB_SEARCH_MAX_QUERY_CHARS,
  });
  const status = await checkLocalAiStatus({ model: config.ollamaModel, timeoutMs: 5000 }, local.origin, fetch);
  if (status.status !== 'available') throw new Error('Local model unavailable.');
  const state = await mkdtemp(join(tmpdir(), 'budget-search-'));
  let app;
  let logLines = 0;
  let queryMatches = 0;
  let budgetReads = 0;
  const forbidden = async () => { budgetReads += 1; throw new Error('No budget available.'); };
  async function close() {
    try { await app?.close(); } finally { await rm(state, { recursive: true, force: true }); }
  }
  try {
    app = await buildApp({
      config: { ...config, actualDataDir: state, appStateDir: state, actualCacheDir: state },
      repository: { isConfigured: false, listAccounts: forbidden, listCategories: forbidden, listTransactions: forbidden },
      logger: { level: 'debug', stream: { write(line) {
        logLines += 1;
        if (queries.some(query => line.includes(query) || line.includes(encodeURIComponent(query)) ||
            line.includes(new URLSearchParams({ q: query }).toString()))) queryMatches += 1;
      } } },
    });
    await app.listen({ host: '127.0.0.1', port: config.port });
    const finish = observeSearchRequests(search, queries);
    return async () => {
      await close();
      const outbound = finish();
      return { outbound, logLines, queryMatches, budgetReads, passed: outbound.matched && !queryMatches && !budgetReads };
    };
  } catch (error) {
    await close();
    throw error;
  }
}
