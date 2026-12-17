import { z } from 'zod';
import { isIsoDate } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import type { AssistantRoutesDependencies } from './assistant-routes.js';
import { AiProviderUnavailableError, type ProviderGenerationRequest } from './ai-provider.js';
import { planInstructions, runAnalysis } from './analysis-runtime.js';
import { planSchema } from './analysis-tools.js';
import { prepareRemoteInput } from './remote-ai.js';

const goals = {
  spending: 'Prepare a generic spending analysis.',
  trend: 'Compare spending across two periods.',
  'reduce-spending-10': 'Simulate reducing spending by ten percent.',
} as const;
const publicSelection = z.strictObject({
  provider: z.literal('openai'), model: z.string().min(1).max(128), goal: z.enum(['spending', 'trend', 'reduce-spending-10']),
});
const recipe = planSchema.extend({ version: z.literal(1) });
const date = z.string().refine(isIsoDate);
const localExecution = z.strictObject({
  plan: recipe, confirmed: z.literal(true), startDate: date, endDate: date,
  previousStartDate: date, previousEndDate: date,
}).refine(value => value.previousEndDate < value.startDate);

function proposal(selection: z.infer<typeof publicSelection>): ProviderGenerationRequest {
  return {
    model: selection.model, purpose: 'public-general-assistant', maxOutputTokens: 256,
    instructions: planInstructions.replace('{"operations"', '{"version":1,"operations"'),
    segments: [{ content: goals[selection.goal], classification: 'public', source: 'user-input', trust: 'untrusted' }],
    privacyAuthorization: 'user-confirmed-public',
  };
}

function validRecipe(text: string, goal: keyof typeof goals) {
  try {
    if (Buffer.byteLength(text) <= 512) {
      const plan = recipe.parse(JSON.parse(text));
      if (plan.operations.includes(goal)) return plan;
    }
  } catch {
    // Never echo model output.
  }
  throw new AiProviderUnavailableError();
}

export function registerHybrid(app: FastifyInstance, deps: AssistantRoutesDependencies) {
  app.post('/api/v1/assistant/plan', async (request, reply) => {
    const selection = publicSelection.extend({ confirmed: z.boolean() }).parse(request.body);
    const provider = deps.aiProviderRegistry.getForTask('public-assistant', selection.provider);
    const message = proposal(selection);
    const signal = AbortSignal.timeout(45_000);
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    reply.raw.once('close', () => controller.abort());
    const status = await provider.status(combined);
    if (!status.configured || !status.models.some(m => m.id === message.model &&
      (m.status === 'configured' || m.status === 'available'))) return reply.code(400).send({});
    const input = prepareRemoteInput(message, deps.config.aiMaxContextChars);
    if (!selection.confirmed) return { preview: {
      model: message.model, instructions: message.instructions, input, max_output_tokens: message.maxOutputTokens,
      stream: false, store: false,
    } };
    const admission = deps.reserveRemoteRequest();
    if (!admission.allowed) return reply.code(429).send({});
    try {
      combined.throwIfAborted();
      const result = await provider.generateText(message, combined);
      combined.throwIfAborted();
      if (result.model !== message.model || result.provider !== 'openai') throw new AiProviderUnavailableError();
      return { plan: validRecipe(result.text, selection.goal) };
    } catch {
      return reply.code(422).send({});
    } finally {
      admission.release();
    }
  });
  app.post('/api/v1/assistant/apply-plan', async (request, reply) => {
    const query = localExecution.parse(request.body);
    deps.assertPeriod(query.startDate, query.endDate);
    deps.assertPeriod(query.previousStartDate, query.previousEndDate);
    const controller = new AbortController();
    reply.raw.once('close', () => controller.abort());
    return runAnalysis({ ...query, model: 'local-calculation', question: '' }, deps, controller.signal, { operations: query.plan.operations });
  });
}
