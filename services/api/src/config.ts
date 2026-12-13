import { z } from 'zod';
import { parseMagicDnsOrigin } from '@personal-budget/app-config';
import { isAbsolute, resolve } from 'node:path';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
const DEFAULT_ALLOWED_ORIGINS = [
  'http://127.0.0.1:5173',
  'http://localhost:5173',
  'http://127.0.0.1:4173',
  'http://localhost:4173',
  'http://127.0.0.1:3000',
  'http://localhost:3000',
];

function parseAuthority(authorityText: string): { hostname: string; portText: string | undefined } | undefined {
  if (authorityText.startsWith('[')) {
    const closingBracket = authorityText.indexOf(']');
    if (closingBracket < 0) return undefined;
    const hostname = authorityText.slice(1, closingBracket).toLowerCase();
    if (!/^[0-9a-f:]+$/i.test(hostname)) return undefined;
    const suffix = authorityText.slice(closingBracket + 1);
    if (suffix === '') return { hostname, portText: undefined };
    if (!suffix.startsWith(':')) return undefined;
    const portText = suffix.slice(1);
    return /^[0-9]{1,5}$/.test(portText) ? { hostname, portText } : undefined;
  }
  const authority = /^([a-z0-9.-]+)(?::([0-9]{1,5}))?$/i.exec(authorityText);
  if (!authority?.[1]) return undefined;
  return { hostname: authority[1].toLowerCase(), portText: authority[2] };
}

function isValidPort(portText: string | undefined): boolean {
  if (portText === undefined) return true;
  const port = Number(portText);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 && String(port) === portText;
}

function isLoopbackUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    const separator = value.indexOf('://');
    if (separator < 0) return false;
    const authority = parseAuthority(value.slice(separator + 3).split(/[/?#]/, 1)[0]!);
    return Boolean(
      authority &&
      LOCAL_HOSTS.has(authority.hostname) &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      isValidPort(authority.portText),
    );
  } catch {
    return false;
  }
}


function isAllowedWebSearchURL(value: string): boolean {
  try {
    const parsed = new URL(value);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const loopback = hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.');
    return (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopback)) &&
      !parsed.username && !parsed.password && !parsed.search && !parsed.hash &&
      (parsed.pathname === '/' || parsed.pathname === '') &&
      !hostname.endsWith('.local') && !hostname.endsWith('.internal') &&
      (loopback || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) && !hostname.includes(':'));
  } catch {
    return false;
  }
}

function parseModelNames(value: string, context: z.RefinementCtx): string[] {
  const models = value.split(',').map((model) => model.trim()).filter(Boolean);
  const valid = models.length <= 12 &&
    new Set(models).size === models.length &&
    models.every((model) => /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model));
  if (!valid) {
    context.addIssue({ code: 'custom', message: 'OPENAI_MODELS must contain at most 12 unique model identifiers.' });
    return z.NEVER;
  }
  return models;
}

function parseAllowedOrigins(value: string): readonly string[] {
  const origins = value.split(',').map((origin) => origin.trim()).filter(Boolean);
  if (origins.length === 0) throw new Error('APP_ALLOWED_ORIGINS must contain at least one localhost origin.');
  for (const origin of origins) {
    if (!isLoopbackUrl(origin)) throw new Error('APP_ALLOWED_ORIGINS may contain localhost origins only.');
    const parsed = new URL(origin);
    if (parsed.origin !== origin) throw new Error('APP_ALLOWED_ORIGINS entries must be exact origins without paths.');
  }
  return [...new Set(origins)];
}

const EnvironmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_HOST: z.string().default('127.0.0.1').refine((host) => LOCAL_HOSTS.has(host), {
    message: 'APP_HOST must be localhost, 127.0.0.1 or ::1.',
  }),
  APP_PORT: z.coerce.number().int().min(1024).max(65535).default(3000),
  API_MAX_INFLIGHT_REQUESTS: z.coerce.number().int().min(1).max(128).default(96),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ACTUAL_SERVER_URL: z.string().url().default('http://127.0.0.1:5006').refine(isLoopbackUrl, {
    message: 'ACTUAL_SERVER_URL must target a loopback host for local-only deployments.',
  }),
  ACTUAL_SERVER_PASSWORD: z.string().optional(),
  OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434').refine(isLoopbackUrl, { message: 'OLLAMA_BASE_URL must target a loopback host for local-only deployments.' }),
  OLLAMA_MODEL: z.preprocess((value) => (value === '' ? undefined : value), z.string().trim().min(1).max(128).optional()),
  AI_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  AI_CATEGORY_CLASSIFICATION_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  AI_CATEGORY_CLASSIFICATION_INCLUDE_PAYEE: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  OLLAMA_REQUEST_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(180).default(120),
  OPENAI_API_KEY: z.preprocess((value) => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().trim().min(1).max(4_096).refine((value) => !hasControlCharacters(value), 'OPENAI_API_KEY must not contain control characters.').optional()),
  OPENAI_MODEL: z.preprocess((value) => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/).optional()),
  OPENAI_MODELS: z.string().max(2_048).default('').transform(parseModelNames),
  OPENAI_STREAMING_MODELS: z.string().max(2_048).default('').transform(parseModelNames),
  OPENAI_STRUCTURED_OUTPUT_MODELS: z.string().max(2_048).default('').transform(parseModelNames),
  OPENAI_TOOL_CALLING_MODELS: z.string().max(2_048).default('').transform(parseModelNames),
  OLLAMA_STRUCTURED_OUTPUT_MODELS: z.string().max(2_048).default('').transform(parseModelNames),
  OPENAI_REQUEST_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(120).default(45),
  OPENAI_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(10),
  AI_MAX_CONTEXT_CHARS: z.coerce.number().int().min(512).max(8_000).default(4_000),
  WEB_SEARCH_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  WEB_SEARCH_BASE_URL: z.string().url().default('http://127.0.0.1:8080').refine(isAllowedWebSearchURL, {
    message: 'WEB_SEARCH_BASE_URL must use HTTPS, or HTTP on loopback for a local SearXNG instance.',
  }),
  WEB_SEARCH_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(30).default(8),
  WEB_SEARCH_MAX_RESULTS: z.coerce.number().int().min(1).max(8).default(5),
  WEB_SEARCH_MAX_QUERY_CHARS: z.coerce.number().int().min(20).max(500).default(300),
  WEB_SEARCH_MAX_RESPONSE_KB: z.coerce.number().int().min(8).max(256).default(128),
  ACTUAL_BUDGET_ID: z.string().trim().max(128).optional(),
  ACTUAL_DATA_DIR: z.string().trim().min(1).max(1024).default('./.local/actual-api'),
  APP_STATE_DIR: z.string().trim().min(1).max(1024).default('./.local/personal-budget-state'),
  STATEMENT_INBOX_FOLDERS: z.string().max(16_384).default('[]').transform((value, context): string[] => {
    try {
      const paths: unknown = JSON.parse(value);
      if (!Array.isArray(paths) || paths.length > 10 || paths.some((path) =>
        typeof path !== 'string' || path.length > 1024 || path.includes('\0') || !isAbsolute(path))) throw new Error();
      const normalized = (paths as string[]).map((path) => resolve(path));
      if (new Set(normalized).size !== normalized.length) throw new Error();
      return normalized;
    } catch {
      context.addIssue({ code: 'custom', message: 'STATEMENT_INBOX_FOLDERS must be a JSON array of at most 10 distinct absolute paths.' });
      return z.NEVER;
    }
  }),
  BUDGET_CURRENCY: z.string().regex(/^[A-Z]{3}$/).default('EUR'),
  APP_ALLOWED_ORIGINS: z.string().default(DEFAULT_ALLOWED_ORIGINS.join(',')),
  APP_MAGICDNS_ORIGIN: z.string().optional(),
}).superRefine((value, context) => {
  const configuredOpenAiModels = new Set([
    ...value.OPENAI_MODELS,
    ...(value.OPENAI_MODEL ? [value.OPENAI_MODEL] : []),
  ]);
  const openAiCapabilityLists = [
    value.OPENAI_STREAMING_MODELS,
    value.OPENAI_STRUCTURED_OUTPUT_MODELS,
    value.OPENAI_TOOL_CALLING_MODELS,
  ];
  for (const models of openAiCapabilityLists) {
    for (const model of models) {
      if (!configuredOpenAiModels.has(model)) {
        context.addIssue({
          code: 'custom',
          message: 'OpenAI capability models must be included in OPENAI_MODEL or OPENAI_MODELS.',
        });
      }
    }
  }
  for (const model of value.OLLAMA_STRUCTURED_OUTPUT_MODELS) {
    if (model !== value.OLLAMA_MODEL) {
      context.addIssue({
        code: 'custom',
        message: 'OLLAMA_STRUCTURED_OUTPUT_MODELS must contain only the configured OLLAMA_MODEL.',
      });
    }
  }
});

export interface AppConfig {
  readonly environment: 'development' | 'test' | 'production';
  readonly host: string;
  readonly port: number;
  readonly apiMaxInFlightRequests: number;
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  readonly actualServerURL: string;
  readonly actualServerPassword?: string;
  readonly ollamaBaseURL: string;
  readonly ollamaModel?: string;
  readonly aiEnabled: boolean;
  readonly aiCategoryClassificationEnabled: boolean;
  readonly aiCategoryClassificationIncludePayee: boolean;
  readonly ollamaTimeoutMs: number;
  readonly ollamaStructuredOutputModels: readonly string[];
  readonly openAiApiKey?: string;
  readonly openAiModel?: string;
  readonly openAiModels?: readonly string[];
  readonly openAiStreamingModels: readonly string[];
  readonly openAiStructuredOutputModels: readonly string[];
  readonly openAiToolCallingModels: readonly string[];
  readonly openAiTimeoutMs?: number;
  readonly openAiMaxRequestsPerMinute?: number;
  readonly aiMaxContextChars: number;
  readonly webSearchEnabled: boolean;
  readonly webSearchBaseURL: string;
  readonly webSearchTimeoutMs: number;
  readonly webSearchMaxResults: number;
  readonly webSearchMaxQueryChars: number;
  readonly webSearchMaxResponseBytes: number;
  readonly actualBudgetId?: string;
  /** Active budget's Personal Budget state directory (resolved dynamically by the runtime). */
  readonly actualDataDir: string;
  readonly actualCacheDir?: string;
  readonly appStateDir?: string;
  readonly budgetCurrency: string;
  readonly allowedOrigins: readonly string[];
  readonly statementInboxFolders?: readonly string[];
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvironmentSchema.parse(environment);
  const normalizedBudgetId = parsed.ACTUAL_BUDGET_ID?.trim();
  const normalizedPassword = parsed.ACTUAL_SERVER_PASSWORD;
  const normalizedModel = parsed.OLLAMA_MODEL?.trim();
  const normalizedOpenAiApiKey = parsed.OPENAI_API_KEY?.trim();
  const normalizedOpenAiModel = parsed.OPENAI_MODEL?.trim();
  const magicDnsOrigin = parseMagicDnsOrigin(parsed.APP_MAGICDNS_ORIGIN);

  return {
    environment: parsed.NODE_ENV,
    host: parsed.APP_HOST,
    port: parsed.APP_PORT,
    apiMaxInFlightRequests: parsed.API_MAX_INFLIGHT_REQUESTS,
    logLevel: parsed.LOG_LEVEL,
    actualServerURL: parsed.ACTUAL_SERVER_URL,
    ...(normalizedPassword ? { actualServerPassword: normalizedPassword } : {}),
    ollamaBaseURL: parsed.OLLAMA_BASE_URL,
    ...(normalizedModel ? { ollamaModel: normalizedModel } : {}),
    aiEnabled: parsed.AI_ENABLED,
    aiCategoryClassificationEnabled: parsed.AI_CATEGORY_CLASSIFICATION_ENABLED,
    aiCategoryClassificationIncludePayee: parsed.AI_CATEGORY_CLASSIFICATION_INCLUDE_PAYEE,
    ollamaTimeoutMs: parsed.OLLAMA_REQUEST_TIMEOUT_SECONDS * 1_000,
    ollamaStructuredOutputModels: parsed.OLLAMA_STRUCTURED_OUTPUT_MODELS,
    ...(normalizedOpenAiApiKey ? { openAiApiKey: normalizedOpenAiApiKey } : {}),
    ...(normalizedOpenAiModel ? { openAiModel: normalizedOpenAiModel } : {}),
    openAiModels: [...new Set([...(parsed.OPENAI_MODELS ?? []), ...(normalizedOpenAiModel ? [normalizedOpenAiModel] : [])])],
    openAiStreamingModels: parsed.OPENAI_STREAMING_MODELS,
    openAiStructuredOutputModels: parsed.OPENAI_STRUCTURED_OUTPUT_MODELS,
    openAiToolCallingModels: parsed.OPENAI_TOOL_CALLING_MODELS,
    openAiTimeoutMs: parsed.OPENAI_REQUEST_TIMEOUT_SECONDS * 1_000,
    openAiMaxRequestsPerMinute: parsed.OPENAI_MAX_REQUESTS_PER_MINUTE,
    aiMaxContextChars: parsed.AI_MAX_CONTEXT_CHARS,
    webSearchEnabled: parsed.WEB_SEARCH_ENABLED,
    webSearchBaseURL: parsed.WEB_SEARCH_BASE_URL,
    webSearchTimeoutMs: parsed.WEB_SEARCH_TIMEOUT_SECONDS * 1_000,
    webSearchMaxResults: parsed.WEB_SEARCH_MAX_RESULTS,
    webSearchMaxQueryChars: parsed.WEB_SEARCH_MAX_QUERY_CHARS,
    webSearchMaxResponseBytes: parsed.WEB_SEARCH_MAX_RESPONSE_KB * 1_024,
    ...(normalizedBudgetId ? { actualBudgetId: normalizedBudgetId } : {}),
    actualDataDir: parsed.APP_STATE_DIR,
    actualCacheDir: parsed.ACTUAL_DATA_DIR,
    appStateDir: parsed.APP_STATE_DIR,
    budgetCurrency: parsed.BUDGET_CURRENCY,
    statementInboxFolders: parsed.STATEMENT_INBOX_FOLDERS,
    allowedOrigins: [...new Set([...parseAllowedOrigins(parsed.APP_ALLOWED_ORIGINS), ...(magicDnsOrigin ? [magicDnsOrigin] : [])])],
  };
}
