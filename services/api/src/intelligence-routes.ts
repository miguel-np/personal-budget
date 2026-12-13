import { isIsoDate } from '@personal-budget/finance-core';
import type { BudgetAccount, BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AccountScopePreference } from './account-scope.js';
import type { AppConfig } from './config.js';
import type { CurrencyPreferences } from './currency-preferences.js';
import type { AssistantContext } from './local-ai-types.js';
import type { AiProviderRegistry } from './ai-provider-registry.js';
import {
  LocalAiBusyError,
  LocalAiCancelledError,
  LocalAiContextBudgetError,
  LocalAiUnavailableError,
  PrivacyPolicyViolationError,
} from './local-ai.js';
import { createPeriodicReviewReport } from './periodic-review-service.js';
import { readPeriodicReviewState, updatePeriodicReviewItem } from './periodic-review-store.js';
import { redoMerchantReview, setMerchantReview, undoMerchantReview, updateFindingReviewState } from './intelligence-store.js';
import type { IntelligenceResult } from './intelligence-service.js';

const IntelligenceDatesSchema = z.object({
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
}).strict();
const AnomalyKindSchema = z.enum(['transaction-outlier', 'total-expense-change', 'category-change', 'payee-change', 'possible-duplicate', 'income-change', 'refund-change', 'frequency-change', 'new-payee', 'repeated-small-charges']);
const IntelligenceAnomalyOptionsSchema = z.object({
  referenceWindows: z.coerce.number().int().min(3).max(24).default(6),
  minimumAbsoluteChangeMinor: z.coerce.number().int().min(1).max(1_000_000_000).default(5_000),
  minimumRelativeChangePercent: z.coerce.number().finite().min(1).max(1_000).default(30),
  enabledAnomalyKinds: z.preprocess(
    (value) => typeof value === 'string' ? [value] : value,
    z.array(AnomalyKindSchema).max(10).refine((kinds) => new Set(kinds).size === kinds.length, 'Anomaly kinds must be unique.')
      .default(['transaction-outlier', 'total-expense-change', 'category-change', 'payee-change', 'possible-duplicate', 'income-change', 'refund-change', 'frequency-change', 'new-payee', 'repeated-small-charges']),
  ),
}).strict();
type IntelligenceAnomalyOptions = z.infer<typeof IntelligenceAnomalyOptionsSchema>;
const IntelligenceFindingsQuerySchema = IntelligenceDatesSchema.extend(IntelligenceAnomalyOptionsSchema.shape).extend({
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  reviewStatus: z.enum(['new', 'reviewed', 'expected', 'dismissed', 'snoozed']).optional(),
  findingType: z.enum(['expense-change', 'income-change', 'budget-overspend', 'pending-categorization',
    'commitment-upcoming', 'recurring-candidate-upcoming', 'goal-at-risk', 'goal-progress', 'financial-anomaly']).optional(),
}).strict();
const OptionalTimeZoneSchema = z.string().trim().min(1).max(100).optional().refine((value) => {
  if (!value) return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, 'timeZone must be a valid IANA time zone.');
const PeriodicReviewStartSchema = z.object({
  periodType: z.enum(['weekly', 'monthly']),
  anchorDate: z.string().refine(isIsoDate, 'anchorDate must be a valid YYYY-MM-DD date.'),
  timeZone: OptionalTimeZoneSchema,
}).strict();
const PeriodicReviewItemUpdateSchema = z.object({
  findingId: z.string().trim().min(1).max(200),
  status: z.enum(['reviewed', 'postponed']),
  postponedUntil: z.string().refine(isIsoDate, 'postponedUntil must be a valid YYYY-MM-DD date.').optional(),
  timeZone: OptionalTimeZoneSchema,
}).strict().superRefine((value, context) => {
  if (value.status === 'postponed' && !value.postponedUntil) {
    context.addIssue({ code: 'custom', path: ['postponedUntil'], message: 'Choose an expiry date to postpone a review item.' });
  }
  if (value.status !== 'postponed' && value.postponedUntil !== undefined) {
    context.addIssue({ code: 'custom', path: ['postponedUntil'], message: 'Only postponed items may include an expiry date.' });
  }
});
const IntelligenceReviewRequestSchema = IntelligenceDatesSchema.extend(IntelligenceAnomalyOptionsSchema.shape).extend({
  findingId: z.string().trim().min(1).max(200),
  status: z.enum(['reviewed', 'expected', 'dismissed', 'snoozed']),
  snoozedUntil: z.string().refine(isIsoDate, 'snoozedUntil must be a valid YYYY-MM-DD date.').optional(),
}).strict().superRefine((value, context) => {
  if (value.status === 'snoozed' && !value.snoozedUntil) {
    context.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'Choose an expiry date to postpone a finding.' });
  }
  if (value.status !== 'snoozed' && value.snoozedUntil !== undefined) {
    context.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'Only snoozed findings may have an expiry date.' });
  }
});
const IntelligenceExplainRequestSchema = IntelligenceDatesSchema.extend(IntelligenceAnomalyOptionsSchema.shape).extend({
  findingId: z.string().trim().min(1).max(200),
}).strict();
const MerchantReviewRequestSchema = IntelligenceDatesSchema.extend(IntelligenceAnomalyOptionsSchema.shape).extend({
  findingId: z.string().trim().min(1).max(200),
  action: z.enum(['set', 'undo', 'redo']),
  status: z.enum(['recognized', 'unknown', 'pending']).optional(),
}).strict().superRefine((value, context) => {
  if (value.action === 'set' && !value.status) {
    context.addIssue({ code: 'custom', path: ['status'], message: 'Choose a merchant classification.' });
  }
  if (value.action !== 'set' && value.status !== undefined) {
    context.addIssue({ code: 'custom', path: ['status'], message: 'Only a classification action may include status.' });
  }
});

type SanitizedErrorResponse = {
  readonly statusCode: number;
  readonly body: { readonly error: { readonly code: string; readonly message: string } };
};
type GenerateIntelligenceData = (
  startDate: string,
  endDate: string,
  anomalyOptions: IntelligenceAnomalyOptions,
  asOfDateOverride?: string,
) => Promise<IntelligenceResult>;

export interface IntelligenceRoutesDependencies {
  readonly config: Pick<AppConfig, 'actualDataDir' | 'aiEnabled' | 'budgetCurrency'>;
  readonly repository: BudgetRepository;
  readonly currencyPreferences: () => Promise<CurrencyPreferences>;
  readonly accountScopePreference: () => Promise<AccountScopePreference>;
  readonly transactionsForAccounts: (
    accounts: readonly BudgetAccount[],
    startDate: string,
    endDate: string,
    preferences: CurrencyPreferences,
  ) => Promise<readonly BudgetTransaction[]>;
  readonly assertPeriod: (startDate: string, endDate: string) => void;
  readonly generateIntelligenceData: GenerateIntelligenceData;
  readonly aiProviderRegistry: AiProviderRegistry;
  readonly civilDateInTimeZone: (timeZone: string) => string;
  readonly sanitizedErrorResponse: (error: unknown) => SanitizedErrorResponse;
}

function addIntelligenceDays(date: string, offset: number): string {
  const shifted = new Date(date + 'T00:00:00.000Z');
  shifted.setUTCDate(shifted.getUTCDate() + offset);
  return shifted.toISOString().slice(0, 10);
}

export async function registerIntelligenceRoutes(
  app: FastifyInstance,
  dependencies: IntelligenceRoutesDependencies,
): Promise<void> {
  const {
    config,
    repository,
    currencyPreferences,
    accountScopePreference,
    transactionsForAccounts,
    assertPeriod,
    generateIntelligenceData: intelligenceData,
    aiProviderRegistry,
    civilDateInTimeZone,
    sanitizedErrorResponse,
  } = dependencies;

  app.get('/api/v1/intelligence/findings', async (request, reply) => {
    try {
      const query = IntelligenceFindingsQuerySchema.parse(request.query);
      const result = await intelligenceData(query.startDate, query.endDate, query);
      const feedback = result.findings.filter((finding) =>
        finding.reviewStatus === 'reviewed' || finding.reviewStatus === 'expected' || finding.reviewStatus === 'dismissed');
      const dismissedCount = feedback.filter((finding) => finding.reviewStatus === 'dismissed').length;
      const usefulCount = feedback.filter((finding) => finding.reviewStatus === 'reviewed').length;
      const expectedCount = feedback.filter((finding) => finding.reviewStatus === 'expected').length;
      const filtered = result.findings.filter((finding) =>
        (!query.reviewStatus || finding.reviewStatus === query.reviewStatus) &&
        (!query.findingType || finding.type === query.findingType));
      return {
        data: {
          schemaVersion: 1,
          findings: filtered.slice(query.offset, query.offset + query.limit),
          pagination: { offset: query.offset, limit: query.limit, total: filtered.length },
          warnings: result.warnings,
          period: { startDate: query.startDate, endDate: query.endDate },
          accountScope: result.accountScope,
          currency: result.currency,
          calculatedAt: result.calculatedAt,
          aiEnabled: config.aiEnabled,
          qualityMetrics: {
            feedbackCount: feedback.length,
            usefulCount,
            expectedCount,
            dismissedCount,
            dismissalRatePercent: feedback.length > 0 ? dismissedCount / feedback.length * 100 : null,
            note: 'Los hallazgos esperados son feedback explícito, no confirman por sí solos la precisión del detector. La tasa de descarte no equivale a la tasa real de falsos positivos.',
          },
        },
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/intelligence/review', async (request, reply) => {
    try {
      const parsed = IntelligenceReviewRequestSchema.parse(request.body);
      assertPeriod(parsed.startDate, parsed.endDate);
      const today = new Date().toISOString().slice(0, 10);
      if (parsed.status === 'snoozed') {
        if (!parsed.snoozedUntil || parsed.snoozedUntil < today ||
            parsed.snoozedUntil > addIntelligenceDays(today, 90)) {
          return reply.code(400).send({ error: { code: 'INVALID_SNOOZE_WINDOW', message: 'El aplazamiento debe vencer entre hoy y los próximos 90 días.' } });
        }
      }
      const result = await intelligenceData(parsed.startDate, parsed.endDate, parsed);
      const finding = result.findings.find((item) => item.id === parsed.findingId);
      if (!finding) return reply.code(404).send({ error: { code: 'FINDING_NOT_FOUND', message: 'El hallazgo ya no existe en el periodo y ámbito actuales.' } });
      const record = {
        findingId: finding.id,
        fingerprint: finding.fingerprint,
        status: parsed.status,
        ...(parsed.status === 'snoozed' && parsed.snoozedUntil ? { snoozedUntil: parsed.snoozedUntil } : {}),
        updatedAt: new Date().toISOString(),
      };
      await updateFindingReviewState(config.actualDataDir, record);
      return { data: { findingId: finding.id, status: parsed.status, ...(parsed.status === 'snoozed' ? { snoozedUntil: parsed.snoozedUntil } : {}) } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/intelligence/merchant-review', async (request, reply) => {
    try {
      const parsed = MerchantReviewRequestSchema.parse(request.body);
      assertPeriod(parsed.startDate, parsed.endDate);
      const result = await intelligenceData(parsed.startDate, parsed.endDate, parsed);
      const finding = result.findings.find((item) =>
        item.id === parsed.findingId && item.type === 'financial-anomaly' && item.metrics.anomalyKind === 'new-payee');
      if (!finding) {
        return reply.code(404).send({ error: { code: 'MERCHANT_SIGNAL_NOT_FOUND', message: 'La señal de comercio nuevo ya no existe en el periodo y ámbito actuales.' } });
      }
      const review = parsed.action === 'set'
        ? await setMerchantReview(config.actualDataDir, finding.identityKey, parsed.status!, new Date().toISOString())
        : parsed.action === 'undo'
          ? await undoMerchantReview(config.actualDataDir, finding.identityKey)
          : await redoMerchantReview(config.actualDataDir, finding.identityKey);
      return { data: { findingId: finding.id, action: parsed.action, merchantReview: review } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/intelligence/explain', async (request, reply) => {
    const requestAbort = new AbortController();
    const abortRequest = () => requestAbort.abort();
    const abortResponse = () => { if (!reply.raw.writableEnded) requestAbort.abort(); };
    request.raw.once('aborted', abortRequest);
    reply.raw.once('close', abortResponse);
    try {
      const parsed = IntelligenceExplainRequestSchema.parse(request.body);
      assertPeriod(parsed.startDate, parsed.endDate);
      if (!config.aiEnabled) {
        return reply.code(503).send({ error: { code: 'AI_DISABLED', message: 'La explicación con IA local está desactivada; los hallazgos deterministas siguen disponibles.' } });
      }
      const result = await intelligenceData(parsed.startDate, parsed.endDate, parsed);
      const finding = result.findings.find((item) => item.id === parsed.findingId);
      if (!finding) return reply.code(404).send({ error: { code: 'FINDING_NOT_FOUND', message: 'El hallazgo ya no existe en el periodo y ámbito actuales.' } });
      const context: AssistantContext = {
        question: [
          'Redacta una explicación cualitativa breve del siguiente tipo de hallazgo financiero.',
          'Tipo de regla: ' + finding.type + '.',
          'Explicación calculada: ' + finding.explanation,
          'Reglas de evidencia: ' + finding.evidence.map((item) => item.rule).join(' '),
          'Limitaciones: ' + finding.limitations.join(' '),
          'No uses nombres de cuentas, beneficiarios, objetivos ni compromisos, y no afirmes causas que no se hayan medido.',
        ].join(' '),
        deduplicationKey: 'financial-intelligence:' + finding.id + ':' + finding.fingerprint,
        summary: {
          currency: result.currentSummary.currency,
          startDate: result.currentSummary.startDate,
          endDate: result.currentSummary.endDate,
          incomeMinor: result.currentSummary.incomeMinor,
          expenseMinor: result.currentSummary.expenseMinor,
          savingsMinor: result.currentSummary.savingsMinor,
          savingsRatePercent: result.currentSummary.savingsRatePercent,
          transactionCount: result.currentSummary.transactionCount,
          excludedTransferCount: result.currentSummary.excludedTransferCount,
          unconvertedTransactionCount: result.currentSummary.unconvertedTransactionCount,
          warnings: [...result.currentSummary.warnings, ...finding.limitations],
        },
        expensesByCategory: [],
      };
      const execution = await aiProviderRegistry.runTask('ollama', { task: 'financial-assistant', context }, requestAbort.signal);
      const explanation = execution.text;
      return { data: { findingId: finding.id, explanation, kind: 'qualitative_explanation', source: 'local' } };
    } catch (error) {
      if (error instanceof LocalAiCancelledError) {
        if (request.raw.aborted || reply.raw.destroyed) return;
        return reply.code(499).send({ error: { code: 'AI_CANCELLED', message: 'La explicación local se ha cancelado.' } });
      }
      if (error instanceof PrivacyPolicyViolationError) {
        return reply.code(422).send({ error: { code: 'AI_CONTEXT_BLOCKED', message: 'El contenido incluye información restringida que no se puede enviar al modelo. El hallazgo determinista sigue disponible.' } });
      }
      if (error instanceof LocalAiBusyError) {
        return reply.code(503).header('retry-after', '1').send({ error: { code: 'AI_BUSY', message: 'El asistente local está ocupado; vuelve a intentarlo en unos segundos.' } });
      }
      if (error instanceof LocalAiContextBudgetError) {
        return reply.code(413).send({ error: { code: 'AI_CONTEXT_TOO_LARGE', message: 'El contexto de la explicación supera el límite local permitido.' } });
      }
      if (error instanceof LocalAiUnavailableError) {
        return reply.code(503).send({ error: { code: 'AI_UNAVAILABLE', message: 'Ollama no ha podido completar la explicación; el hallazgo determinista sigue disponible.' } });
      }
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    } finally {
      request.raw.removeListener('aborted', abortRequest);
      reply.raw.removeListener('close', abortResponse);
    }
  });

  app.get('/api/v1/reviews/periodic', async (_request, reply) => {
    try {
      const state = await readPeriodicReviewState(config.actualDataDir);
      return { data: state };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/reviews/periodic', async (request, reply) => {
    try {
      const parsed = PeriodicReviewStartSchema.parse(request.body);
      const result = await createPeriodicReviewReport(parsed, {
        config,
        repository,
        currencyPreferences,
        accountScopePreference,
        transactionsForAccounts,
        assertPeriod,
        defaultAnomalyOptions: IntelligenceAnomalyOptionsSchema.parse({}),
        generateIntelligenceData: intelligenceData,
      });
      return reply.code(201).send({ data: result });
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.patch('/api/v1/reviews/periodic/:reviewId/items', async (request, reply) => {
    try {
      const params = z.object({ reviewId: z.string().uuid() }).strict().parse(request.params);
      const parsed = PeriodicReviewItemUpdateSchema.parse(request.body);
      const today = civilDateInTimeZone(parsed.timeZone ?? 'UTC');
      if (parsed.status === 'postponed') {
        if (!parsed.postponedUntil || parsed.postponedUntil < today ||
            parsed.postponedUntil > addIntelligenceDays(today, 90)) {
          return reply.code(400).send({ error: { code: 'INVALID_POSTPONE_WINDOW', message: 'El aplazamiento debe vencer entre hoy y los próximos 90 días.' } });
        }
      }
      const updated = await updatePeriodicReviewItem(
        config.actualDataDir, params.reviewId, parsed.findingId, parsed.status,
        parsed.status === 'postponed' ? parsed.postponedUntil : undefined,
      );
      if (!updated) return reply.code(404).send({ error: { code: 'REVIEW_ITEM_NOT_FOUND', message: 'La revisión o el hallazgo ya no existe.' } });
      return { data: updated };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}
