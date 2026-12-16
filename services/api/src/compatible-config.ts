import { z } from 'zod';

export const compatibleProviderId = z.templateLiteral(['custom-', z.string().regex(/[a-z][a-z0-9-]{0,39}/)]);

const model = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/),
  verified: z.array(z.enum(['streaming', 'structuredOutput', 'toolCalling'])).max(3).default([]),
}).strict();

const providers = z.array(z.object({
  id: compatibleProviderId,
  endpoint: z.string().max(512).refine((value) => {
    if (!URL.canParse(value) || !/^https:\/\/[a-z0-9.-]+(:\d+)?\/[A-Za-z0-9._/-]+$/i.test(value)) return false;
    const url = new URL(value);
    return url.pathname.endsWith('/chat/completions') && url.href === value;
  }),
  models: z.array(model).min(1).max(32).refine((items) => new Set(items.map(item => item.id)).size === items.length),
}).strict()).max(16).refine((items) => new Set(items.map(item => item.id)).size === items.length);

export function compatibleProviders(env: NodeJS.ProcessEnv) {
  try {
    const raw = env.AI_COMPATIBLE_PROVIDERS?.trim() || '[]';
    if (raw.length > 65536) throw new Error();
    return providers.parse(JSON.parse(raw)).map((provider) => {
      const keyName = 'AI_' + provider.id.slice('custom-'.length).toUpperCase().replaceAll('-', '_') + '_API_KEY';
      const apiKey = env[keyName]?.trim();
      if (apiKey && !/^[!-~]{1,2048}$/.test(apiKey)) throw new Error();
      return { ...provider, apiKey };
    });
  } catch {
    throw new Error('Invalid AI_COMPATIBLE_PROVIDERS configuration or API key.');
  }
}

export type CompatibleProviderConfig = ReturnType<typeof compatibleProviders>[number];
