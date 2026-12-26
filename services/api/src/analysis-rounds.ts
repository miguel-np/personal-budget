import { answerInstructions, identifyAnalysisEvidence, validatedAnalysisAnswer } from './analysis-answer.js';
import { executeAnalysisPlan, planSchema } from './analysis-tools.js';
import type { AnalysisSource } from './analysis-insights.js';
import type { FinancialSummary } from '@personal-budget/finance-core';

type Plan = ReturnType<typeof planSchema.parse>;
interface Snapshot { summary: FinancialSummary; source: AnalysisSource }
type Evidence = ReturnType<typeof identifyAnalysisEvidence>;
type Turn = (instructions: string, evidence: string) => Promise<string>;

function proposal(text: string) {
  try {
    if (Buffer.byteLength(text) <= 512) return planSchema.safeParse(JSON.parse(text)).data;
  } catch {
    // Invalid replies can only lead to abstention.
  }
  return undefined;
}

const extend = ' Si falta evidencia, puedes pedir solo operaciones nuevas en JSON {"operations":["trend"]}. Opciones restantes: ';

export async function collectEvidence(
  initial: Plan, current: Snapshot, comparison: () => Promise<FinancialSummary | undefined>,
  turn: Turn | undefined, maxTurns: number, operations: readonly Plan['operations'][number][],
) {
  const calculatedAt = new Date().toISOString();
  const used = new Set<Plan['operations'][number]>();
  let previous: FinancialSummary | undefined;
  let plan = planSchema.parse(initial);
  let evidence: Evidence | undefined;
  for (let round = 2; ; round++) {
    if (plan.operations.includes('trend')) previous = await comparison();
    const next = identifyAnalysisEvidence(executeAnalysisPlan(plan, current.summary, previous,
      calculatedAt.slice(0, 10), current.source));
    evidence = evidence ? { ...evidence, ...next, metrics: [...evidence.metrics, ...next.metrics] } : next;
    for (const operation of plan.operations) used.add(operation);
    const snapshot = { evidence, calculatedAt, previous };
    if (!turn) return { ...snapshot, validation: undefined };
    const remaining = 4 - used.size;
    const canExtend = round < maxTurns && remaining > 0;
    const instructions = canExtend ? answerInstructions + extend +
      operations.filter(id => !used.has(id)).join(', ') + '. Máximo: ' + remaining + '.' : answerInstructions;
    const text = await turn(instructions, JSON.stringify(evidence));
    const requested = proposal(text);
    if (!requested) return { ...snapshot, validation: { ...validatedAnalysisAnswer(text, evidence), rounds: round } };
    if (!canExtend || requested.operations.length > remaining || requested.operations.some(id => used.has(id))) {
      return { ...snapshot, validation: { rounds: round, partial: true,
        answer: 'Análisis parcial. Se alcanzó el límite de rondas u operaciones o se repitió un cálculo.', answerEvidenceIds: [] } };
    }
    plan = requested;
  }
}
