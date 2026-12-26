import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isIsoDate } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import type { AssistantRoutesDependencies } from './assistant-routes.js';
import { AiProviderUnavailableError, type ProviderGenerationRequest } from './ai-provider.js';
import { AnalysisScopeChangedError, planInstructions, previewAnalysis, runAnalysis } from './analysis-runtime.js';
import { planSchema } from './analysis-tools.js';
import { compatibleProviderId } from './compatible-config.js';
import { compatibleRequestBody } from './compatible-provider.js';
import { prepareRemoteInput } from './remote-ai.js';
import { OPENAI_RESPONSES_URL, openAiResponsesBody } from './openai-provider.js';
import { createHybridPlanConfirmations } from './hybrid-plan-confirmations.js';

const goals = {
  spending: 'Prepare a generic spending analysis.',
  trend: 'Compare spending across two periods.',
  'reduce-spending-10': 'Simulate reducing spending by ten percent.',
} as const;
const publicSelection = z.strictObject({
  provider: z.union([z.literal('openai'), compatibleProviderId]), model: z.string().min(1).max(128), goal: z.enum(['spending', 'trend', 'reduce-spending-10']),
});
const publicExecution = z.discriminatedUnion('confirmed', [
  publicSelection.extend({ confirmed: z.literal(false) }),
  publicSelection.extend({ confirmed: z.literal(true), confirmationId: z.uuid().optional() }),
]);
const recipe = planSchema.extend({ version: z.literal(1) });
const date = z.string().refine(isIsoDate);
const localFields = {
  plan: recipe, startDate: date, endDate: date, previousStartDate: date, previousEndDate: date,
};
const localExecution = z.discriminatedUnion('confirmed', [
  z.strictObject({ ...localFields, confirmed: z.literal(false) }),
  z.strictObject({ ...localFields, confirmed: z.literal(true), revision: z.string().regex(/^[0-9a-f]{64}$/u) }),
]).refine(value => value.previousEndDate < value.startDate);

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
  const confirmations = createHybridPlanConfirmations();
  const reviewInstance = randomUUID();
  app.post('/api/v1/assistant/plan', async (request, reply) => {
    const selection = publicExecution.parse(request.body);
    const provider = deps.aiProviderRegistry.getForTask('public-assistant', selection.provider);
    const message = proposal(selection);
    const signal = AbortSignal.timeout(45_000);
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    reply.raw.once('close', () => controller.abort());
    const status = await provider.status(combined);
    if (!status.configured || !status.models.some(m => m.id === message.model &&
      (m.status === 'configured' || m.status === 'available'))) return reply.code(400).send({});
    const destination = selection.provider === 'openai' ? OPENAI_RESPONSES_URL
      : deps.config.compatibleProviders?.find(item => item.id === selection.provider)?.endpoint;
    if (!destination || status.id !== selection.provider) return reply.code(400).send({});
    const input = prepareRemoteInput(message, deps.config.aiMaxContextChars);
    const preview = selection.provider === 'openai' ? openAiResponsesBody(message, input) : compatibleRequestBody(message, input);
    const binding = ['hybrid-plan-preview-v1', selection.provider, selection.goal, message.purpose, destination, preview];
    if (!selection.confirmed) {
      const confirmationId = confirmations.issue(binding);
      if (!confirmationId) return reply.code(503).send({ error: { code: 'PLAN_PREVIEW_CAPACITY' } });
      return reply.header('cache-control', 'no-store').send({ preview, confirmationId, destination });
    }
    if (!confirmations.consume(selection.confirmationId, binding)) {
      return reply.code(409).send({ error: { code: 'PLAN_PREVIEW_REQUIRED' } });
    }
    const admission = deps.reserveRemoteRequest();
    if (!admission.allowed) return reply.code(429).send({});
    try {
      combined.throwIfAborted();
      const result = await provider.generateText(message, combined);
      combined.throwIfAborted();
      if (result.model !== message.model || result.provider !== selection.provider) throw new AiProviderUnavailableError();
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
    const analysis = { ...query, model: 'local-calculation', question: '' };
    const plan = { operations: query.plan.operations };
    if (!query.confirmed) return { localPreview: await previewAnalysis(analysis, deps, plan, reviewInstance) };
    const controller = new AbortController();
    reply.raw.once('close', () => controller.abort());
    try {
      return await runAnalysis(analysis, deps, controller.signal, { plan, revision: query.revision, reviewInstance });
    } catch (error) {
      if (error instanceof AnalysisScopeChangedError) {
        return reply.code(409).send({ error: { code: 'ANALYSIS_SCOPE_CHANGED' } });
      }
      throw error;
    }
  });
}
