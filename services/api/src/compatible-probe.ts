import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { AssistantRoutesDependencies } from './assistant-routes.js';
import type { AiProviderAdapter, ProviderGenerationRequest } from './ai-provider.js';
import { compatibleProviderId } from './compatible-config.js';

const selection = z.strictObject({
  provider: compatibleProviderId, model: z.string().min(1).max(128),
  capability: z.enum(['structuredOutput', 'streaming', 'toolCalling']), confirmed: z.literal(true),
});
const schema = {
  type: 'object', properties: { ok: { type: 'boolean', const: true } }, required: ['ok'], additionalProperties: false,
};

async function check(adapter: AiProviderAdapter, { model, capability }: z.infer<typeof selection>, signal: AbortSignal) {
  const request: ProviderGenerationRequest = {
    purpose: 'public-general-assistant', privacyAuthorization: 'user-confirmed-public', model, maxOutputTokens: 128,
    instructions: 'Return {"ok":true} using the requested format or function.',
    segments: [{ content: 'Synthetic capability check', classification: 'synthetic', trust: 'untrusted', source: 'user-input' }],
  };
  if (capability === 'streaming') {
    for await (const event of adapter.streamText!(request, signal)) {
      if (event.type === 'completed') return true;
    }
    return false;
  }
  if (capability === 'structuredOutput') {
    const result = await adapter.generateStructured!({ ...request, schemaName: 'check', jsonSchema: schema }, signal);
    return z.strictObject({ ok: z.literal(true) }).safeParse(result.structured).success;
  }
  const result = await adapter.requestToolCalls!({ ...request, toolChoice: 'required',
    tools: [{ name: 'check', description: 'Synthetic check only', parameters: schema }] }, signal);
  return result.calls.length > 0 && result.calls.every(call => call.name === 'check' &&
    z.strictObject({ ok: z.literal(true) }).safeParse(call.arguments).success);
}

export function registerCompatibleProbe(app: FastifyInstance, deps: AssistantRoutesDependencies) {
  app.post('/api/v1/assistant/check-capability', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const query = selection.parse(request.body);
    const controller = new AbortController();
    reply.raw.once('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]);
    try {
      const adapter = await deps.aiProviderRegistry.requireCapability('public-assistant', query.provider, query.model, query.capability, signal);
      const admission = deps.reserveRemoteRequest();
      if (!admission.allowed) return reply.code(429).send({});
      try {
        const accepted = await check(adapter, query, signal);
        const status = await adapter.status(signal);
        const observation = status.models.find(model => model.id === query.model)?.observations?.find(item => item.capability === query.capability);
        if (!accepted || !observation || signal.aborted) return reply.code(422).send({});
        return { observation };
      } finally {
        admission.release();
      }
    } catch {
      return reply.code(422).send({});
    }
  });
}
