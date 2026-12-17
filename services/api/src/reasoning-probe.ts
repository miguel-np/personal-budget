import { z } from 'zod';
import { AiProviderBusyError } from './ai-provider.js';
import type { FastifyInstance } from 'fastify';
import type { AssistantRoutesDependencies } from './assistant-routes.js';

export const effortSchema = z.enum(['low', 'medium', 'high']);

export function registerEffortProbe(app: FastifyInstance, deps: AssistantRoutesDependencies) {
  app.post('/api/v1/assistant/check-effort', async (request, reply) => {
    const { model, effort } = z.strictObject({
      provider: z.literal('openai'), model: z.string().min(1).max(128), effort: effortSchema, confirmed: z.literal(true),
    }).parse(request.body);
    const provider = deps.aiProviderRegistry.getForTask('public-assistant', 'openai');
    if (!provider.probeEffort) return reply.code(422).send({});
    const admission = deps.reserveRemoteRequest();
    if (!admission.allowed) return reply.code(429).send({});
    const controller = new AbortController();
    reply.raw.once('close', () => controller.abort());
    try {
      await provider.probeEffort(model, effort, controller.signal);
      const status = await provider.status(controller.signal);
      return { levels: status.models.find(item => item.id === model)?.reasoning ?? [] };
    } catch (error) {
      return reply.code(error instanceof AiProviderBusyError ? 429 : 422).send({});
    } finally {
      admission.release();
    }
  });
}
