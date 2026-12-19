import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('uses loopback-only defaults and EUR', () => {
    const config = loadConfig({});
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3000);
    expect(config.apiMaxInFlightRequests).toBe(96);
    expect(config.actualServerURL).toBe('http://127.0.0.1:5006');
    expect(config.budgetCurrency).toBe('EUR');
    expect(config.actualDataDir).toBe('./.local/personal-budget-state');
    expect(config.actualCacheDir).toBe('./.local/actual-api');
    expect(config.appStateDir).toBe('./.local/personal-budget-state');
    expect(config.allowedOrigins).toContain('http://127.0.0.1:5173');
  });
  it('validates the bounded global API in-flight request limit', () => {
    expect(loadConfig({ API_MAX_INFLIGHT_REQUESTS: '1' }).apiMaxInFlightRequests).toBe(1);
    expect(loadConfig({ API_MAX_INFLIGHT_REQUESTS: '128' }).apiMaxInFlightRequests).toBe(128);
    for (const value of ['0', '-1', '1.5', '129', 'NaN', 'Infinity']) {
      expect(() => loadConfig({ API_MAX_INFLIGHT_REQUESTS: value })).toThrow();
    }
  });

  it('rejects binding to a non-loopback interface', () => {
    expect(() => loadConfig({ APP_HOST: '0.0.0.0' })).toThrow();
  });
  it('keeps Ollama disabled and loopback-only by default', () => {
    const config = loadConfig({});
    expect(config.aiEnabled).toBe(false);
    expect(config.ollamaBaseURL).toBe('http://127.0.0.1:11434');
    expect(config.ollamaTimeoutMs).toBe(120_000);
  });
  it('configures a bounded OpenAI request ceiling independently from the account spending limit', () => {
    expect(loadConfig({}).openAiMaxRequestsPerMinute).toBe(10);
    expect(loadConfig({ OPENAI_MAX_REQUESTS_PER_MINUTE: '1' }).openAiMaxRequestsPerMinute).toBe(1);
    expect(loadConfig({ OPENAI_MAX_REQUESTS_PER_MINUTE: '120' }).openAiMaxRequestsPerMinute).toBe(120);
    for (const value of ['0', '-1', '1.5', '121', 'NaN']) {
      expect(() => loadConfig({ OPENAI_MAX_REQUESTS_PER_MINUTE: value })).toThrow();
    }
  });

  it('keeps hybrid category classification opt-in and allows disabling payee names', () => {
    expect(loadConfig({})).toMatchObject({
      aiCategoryClassificationEnabled: false,
      aiCategoryClassificationIncludePayee: true,
    });
    expect(loadConfig({
      AI_ENABLED: 'true',
      AI_CATEGORY_CLASSIFICATION_ENABLED: 'true',
      AI_CATEGORY_CLASSIFICATION_INCLUDE_PAYEE: 'false',
    })).toMatchObject({
      aiEnabled: true,
      aiCategoryClassificationEnabled: true,
      aiCategoryClassificationIncludePayee: false,
    });
    expect(() => loadConfig({ AI_CATEGORY_CLASSIFICATION_ENABLED: 'yes' })).toThrow();
  });

  it('keeps OpenAI unconfigured by default and validates optional backend credentials', () => {
    const defaults = loadConfig({});
    expect(defaults).not.toHaveProperty('openAiApiKey');
    expect(defaults).not.toHaveProperty('openAiModel');
    expect(defaults.openAiModels).toEqual([]);
    expect(defaults.openAiTimeoutMs).toBe(45_000);
    expect(loadConfig({
      OPENAI_API_KEY: '  synthetic-api-key  ',
      OPENAI_MODEL: '  synthetic-model  ',
      OPENAI_MODELS: 'synthetic-model-2, synthetic-model-3',
      OPENAI_REQUEST_TIMEOUT_SECONDS: '60',
    })).toMatchObject({
      openAiApiKey: 'synthetic-api-key',
      openAiModel: 'synthetic-model',
      openAiModels: ['synthetic-model-2', 'synthetic-model-3', 'synthetic-model'],
      openAiTimeoutMs: 60_000,
    });
    const emptyCredentials = loadConfig({ OPENAI_API_KEY: '', OPENAI_MODEL: '' });
    expect(emptyCredentials.openAiApiKey).toBeUndefined();
    expect(emptyCredentials.openAiModel).toBeUndefined();
    for (const value of ['0', '121', '1.5', 'NaN']) {
      expect(() => loadConfig({ OPENAI_REQUEST_TIMEOUT_SECONDS: value })).toThrow();
    }
    expect(() => loadConfig({ OPENAI_API_KEY: ['synthetic-key', 'header: injected'].join(String.fromCharCode(10)) })).toThrow();
    expect(() => loadConfig({ OPENAI_MODELS: 'model-a,model-a' })).toThrow();
    expect(() => loadConfig({ OPENAI_MODELS: Array.from({ length: 13 }, (_, index) => 'model-' + index).join(',') })).toThrow();
    expect(() => loadConfig({ OPENAI_MODELS: 'model-a,model with spaces' })).toThrow();
    expect(() => loadConfig({ OPENAI_MODEL: 'model with spaces' })).toThrow();
    expect(() => loadConfig({ OPENAI_MODEL: 'model' + String.fromCharCode(10) + 'injected' })).toThrow();
  });

  it('rejects remote Ollama endpoints and invalid timeout values', () => {
    expect(() => loadConfig({ OLLAMA_BASE_URL: 'https://ollama.example.com' })).toThrow();
    expect(() => loadConfig({ OLLAMA_REQUEST_TIMEOUT_SECONDS: '0' })).toThrow();
    expect(() => loadConfig({ AI_MAX_CONTEXT_CHARS: '9000' })).toThrow();
  });

  it('rejects non-canonical numeric loopback aliases for local service URLs', () => {
    expect(() => loadConfig({ ACTUAL_SERVER_URL: 'http://127.1:5006' })).toThrow();
    expect(() => loadConfig({ OLLAMA_BASE_URL: 'http://2130706433:11434' })).toThrow();
  });
  it('trims and validates an explicitly configured Ollama model', () => {
    expect(loadConfig({ AI_ENABLED: 'true', OLLAMA_MODEL: ' llama3.2 ' })).toMatchObject({ aiEnabled: true, ollamaModel: 'llama3.2' });
    expect(() => loadConfig({ AI_ENABLED: 'yes' })).toThrow();
  });
  it('treats an empty Ollama model from the .env template as unset', () => {
    const config = loadConfig({ OLLAMA_MODEL: '' });
    expect(config.ollamaModel).toBeUndefined();
  });
  it('keeps web search disabled by default and validates its bounded provider settings', () => {
    expect(loadConfig({})).toMatchObject({
      webSearchEnabled: false,
      webSearchBaseURL: 'http://127.0.0.1:8080',
      webSearchTimeoutMs: 8_000,
      webSearchMaxResults: 5,
      webSearchMaxQueryChars: 300,
      webSearchMaxResponseBytes: 131_072,
    });
    expect(loadConfig({
      WEB_SEARCH_ENABLED: 'true',
      WEB_SEARCH_BASE_URL: 'https://search.example.org',
      WEB_SEARCH_TIMEOUT_SECONDS: '12',
      WEB_SEARCH_MAX_RESULTS: '8',
    })).toMatchObject({ webSearchEnabled: true, webSearchTimeoutMs: 12_000, webSearchMaxResults: 8 });
    expect(() => loadConfig({ WEB_SEARCH_ENABLED: 'yes' })).toThrow();
    expect(() => loadConfig({ WEB_SEARCH_BASE_URL: 'http://search.example.org' })).toThrow();
    expect(() => loadConfig({ WEB_SEARCH_BASE_URL: 'http://169.254.169.254' })).toThrow();
    expect(() => loadConfig({ WEB_SEARCH_TIMEOUT_SECONDS: '31' })).toThrow();
    expect(() => loadConfig({ WEB_SEARCH_MAX_RESULTS: '9' })).toThrow();
    expect(() => loadConfig({ WEB_SEARCH_MAX_QUERY_CHARS: '10' })).toThrow();
  });

  it('rejects remote Actual server URLs', () => {
    expect(() => loadConfig({ ACTUAL_SERVER_URL: 'https://actual.example.com' })).toThrow();
  });
  it('rejects non-loopback browser origins and URL paths', () => {
    expect(() => loadConfig({ APP_ALLOWED_ORIGINS: 'https://attacker.example' })).toThrow();
    expect(() => loadConfig({ APP_ALLOWED_ORIGINS: 'http://localhost:5173/path' })).toThrow();
  });

  it('opts in to one exact HTTPS MagicDNS origin without relaxing local service or origin rules', () => {
    const origin = 'https://budget.example-tailnet.ts.net';
    const APP_ACCESS_TOKEN = 'a'.repeat(64);
    expect(() => loadConfig({ APP_MAGICDNS_ORIGIN: origin })).toThrow(/APP_ACCESS_TOKEN/);
    expect(() => loadConfig({ APP_ACCESS_TOKEN: 'short' })).toThrow(/APP_ACCESS_TOKEN/);
    expect(loadConfig({ APP_MAGICDNS_ORIGIN: origin, APP_ACCESS_TOKEN }).allowedOrigins).toContain(origin);
    expect(loadConfig({ APP_MAGICDNS_ORIGIN: origin + ':8443', APP_ACCESS_TOKEN }).allowedOrigins).toContain(origin + ':8443');
    expect(loadConfig({ APP_MAGICDNS_ORIGIN: '' }).allowedOrigins).not.toContain(origin);
    for (const invalid of [
      'http://budget.example-tailnet.ts.net', 'https://example.com',
      'https://ts.net', 'https://budget.example-tailnet.ts.net.evil.example',
      'https://budget.example-tailnet.ts.net/', 'https://user@budget.example-tailnet.ts.net',
      'https://budget.example-tailnet.ts.net:443', 'https://Budget.example-tailnet.ts.net',
      'https://-budget.example-tailnet.ts.net', 'https://budget.example-tailnet.ts.net?x=1',
    ]) {
      expect(() => loadConfig({ APP_MAGICDNS_ORIGIN: invalid }), invalid).toThrow();
    }
    expect(() => loadConfig({ APP_MAGICDNS_ORIGIN: origin, APP_ACCESS_TOKEN, APP_ALLOWED_ORIGINS: 'https://attacker.example' })).toThrow();
    expect(() => loadConfig({ APP_MAGICDNS_ORIGIN: origin, APP_ACCESS_TOKEN, APP_HOST: '0.0.0.0' })).toThrow();
  });

  it('rejects non-canonical numeric loopback aliases in browser origin configuration', () => {
    for (const origin of [
      'http://127.1:5173',
      'http://2130706433:5173',
      'http://0x7f000001:5173',
      'http://127.0.0.2:5173',
    ]) {
      expect(() => loadConfig({ APP_ALLOWED_ORIGINS: origin })).toThrow();
    }
  });
  it('ignores empty optional password and budget identifiers', () => {
    const config = loadConfig({ ACTUAL_SERVER_PASSWORD: '', ACTUAL_BUDGET_ID: '   ' });
    expect(config.actualServerPassword).toBeUndefined();
    expect(config.actualBudgetId).toBeUndefined();
  });
  it('rejects currencies that are not three uppercase letters', () => {
    expect(() => loadConfig({ BUDGET_CURRENCY: 'eur' })).toThrow();
  });
});
