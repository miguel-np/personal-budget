import { z } from 'zod';
import { projectLocalSummaryEvidence, type LocalSummaryEvidence } from './local-summary-evidence.js';

const summaryTool = Object.freeze({
  id: 'financial.summary.observed',
  version: 1,
  label: 'Resumen financiero observado',
  operation: 'read-only',
  input: 'precomputed-server-summary',
  classification: 'financial',
  distribution: 'internal-only',
  maxEvidenceItems: 1,
} as const);

export const localFinancialToolCatalog = Object.freeze([summaryTool] as const);

const toolSelectionSchema = z.strictObject({
  id: z.literal(summaryTool.id),
  version: z.literal(summaryTool.version),
});

type PrecomputedSummary = Parameters<typeof projectLocalSummaryEvidence>[0] & {
  readonly coverage: { readonly period: Parameters<typeof projectLocalSummaryEvidence>[1] };
};

type SummaryToolResult =
  | { readonly status: 'ok'; readonly tool: typeof summaryTool; readonly evidence: LocalSummaryEvidence }
  | { readonly status: 'invalid-tool-selection' | 'incoherent-evidence' };

/** Pure internal dispatch over a server-computed summary. It cannot resolve scope or acquire data. */
export function projectLocalFinancialToolResult(
  selection: unknown, serverSummary: PrecomputedSummary,
): SummaryToolResult {
  if (!toolSelectionSchema.safeParse(selection).success) return { status: 'invalid-tool-selection' };
  const evidence = projectLocalSummaryEvidence(serverSummary, serverSummary.coverage.period);
  return evidence ? { status: 'ok', tool: summaryTool, evidence } : { status: 'incoherent-evidence' };
}
