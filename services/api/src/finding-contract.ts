import { isIsoDate } from '@personal-budget/finance-core';
import { z } from 'zod';

export const FinancialFindingContractSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1).max(200),
  identityKey: z.string().regex(/^[0-9a-f]{16}$/),
  evidenceFingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  type: z.enum(['expense-change', 'income-change', 'budget-overspend', 'pending-categorization', 'commitment-upcoming', 'recurring-candidate-upcoming', 'goal-at-risk', 'goal-progress', 'financial-anomaly']),
  title: z.string().min(1).max(200),
  explanation: z.string().min(1).max(2_000),
  period: z.object({
    startDate: z.string().refine(isIsoDate),
    endDate: z.string().refine(isIsoDate),
  }).strict().superRefine((period, context) => {
    if (period.startDate > period.endDate) context.addIssue({ code: 'custom', path: ['endDate'], message: 'Finding period is inverted.' });
  }),
  accountScope: z.object({
    mode: z.enum(['all', 'selected']),
    accountIds: z.array(z.string().min(1).max(128)).max(2_000),
    label: z.string().min(1).max(500),
  }).strict(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  confidence: z.enum(['observed', 'estimated', 'candidate', 'suggestion']),
  priority: z.enum(['low', 'medium', 'high']),
  priorityReason: z.string().min(1).max(500),
  impactMinor: z.number().int().nonnegative().refine(Number.isSafeInteger).nullable(),
  metrics: z.record(z.string().max(100), z.union([z.number().finite(), z.string().max(1_000), z.boolean(), z.null()])),
  evidence: z.array(z.object({
    label: z.string().min(1).max(200),
    value: z.union([z.number().finite(), z.string().max(1_000)]),
    source: z.string().min(1).max(200),
    rule: z.string().min(1).max(1_000),
  }).strict()).max(100),
  relatedTransactions: z.array(z.object({
    transactionId: z.string().trim().min(1).max(128),
    accountId: z.string().trim().min(1).max(128),
    accountName: z.string().trim().min(1).max(200).optional(),
    date: z.string().refine(isIsoDate),
    amountMinor: z.number().int().refine(Number.isSafeInteger),
    currencyCode: z.string().regex(/^[A-Z]{3}$/),
    payeeLabel: z.string().max(200),
    categoryName: z.string().max(200).nullable(),
  }).strict()).max(50).optional(),
  limitations: z.array(z.string().min(1).max(1_000)).max(100),
  calculatedAt: z.string().datetime(),
  reviewStatus: z.enum(['new', 'reviewed', 'expected', 'dismissed', 'snoozed']),
  snoozedUntil: z.string().refine(isIsoDate).optional(),
  merchantReview: z.object({
    status: z.enum(['recognized', 'unknown', 'pending']),
    history: z.array(z.object({
      status: z.enum(['recognized', 'unknown', 'pending']),
      updatedAt: z.string().datetime(),
    }).strict()).max(50),
    currentIndex: z.number().int().min(-1).max(49),
    canUndo: z.boolean(),
    canRedo: z.boolean(),
  }).strict().optional(),
  navigationTarget: z.enum(['/reports', '/movements', '/budgets', '/planning', '/goals']),
}).strict().superRefine((finding, context) => {
  if (finding.reviewStatus === 'snoozed' && !finding.snoozedUntil) {
    context.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'Snoozed findings require an expiry date.' });
  }
  if (finding.reviewStatus !== 'snoozed' && finding.snoozedUntil !== undefined) {
    context.addIssue({ code: 'custom', path: ['snoozedUntil'], message: 'Only snoozed findings may have an expiry date.' });
  }
});
