import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { executeAnalysisPlan } from './analysis-tools.js';

export function identifyAnalysisEvidence(evidence: ReturnType<typeof executeAnalysisPlan>) {
  return { ...evidence, metrics: evidence.metrics.map(metric => ({ ...metric, evidenceId: randomUUID() })) };
}

type Evidence = ReturnType<typeof identifyAnalysisEvidence>;
const references = z.array(z.uuidv4()).min(1).max(4)
  .refine(items => new Set(items).size === items.length);
const answerSchema = z.union([
  z.strictObject({ references }),
  z.strictObject({ abstain: z.literal(true) }),
]);
const noEvidence = { answer: 'No hay evidencia suficiente para responder a esta pregunta.', answerEvidenceIds: [] };
export const answerInstructions =
  'Devuelve únicamente JSON con "references": una lista de los valores evidenceId exactos de la evidencia que respondan a la pregunta. Si no basta, devuelve {"abstain":true}. No incluyas texto, importes ni otros campos. No elijas métricas sin datos.';

export function validatedAnalysisAnswer(text: string, evidence: Evidence) {
  if (Buffer.byteLength(text) > 512) return noEvidence;
  let parsed: z.infer<typeof answerSchema>;
  try {
    parsed = answerSchema.parse(JSON.parse(text));
  } catch {
    return noEvidence;
  }
  if ('abstain' in parsed) return noEvidence;
  const selected = parsed.references.map(id => evidence.metrics.find(metric => metric.evidenceId === id));
  if (selected.some(metric => !metric || metric.unavailable)) return noEvidence;

  const money = new Intl.NumberFormat('es-ES', { style: 'currency', currency: evidence.currency, maximumFractionDigits: 2 });
  const amount = (minor: number) => {
    const magnitude = BigInt(Math.abs(minor));
    const decimal = (minor < 0 ? '-' : '') + String(magnitude / 100n) + '.' + String(magnitude % 100n).padStart(2, '0');
    // Actual uses a fixed hundredths scale, including currencies with other ISO precision.
    return money.format(decimal as Intl.StringNumericLiteral);
  };
  const phrases = selected.map(metric => {
    if (!metric) return null;
    if ('incomeMinor' in metric && metric.incomeMinor !== undefined) {
      return 'Ingresos registrados: ' + amount(metric.incomeMinor) + '. Gasto neto registrado: ' +
        amount(metric.expenseMinor) + '. Ahorro neto: ' + amount(metric.savingsMinor) + '.';
    }
    if ('expenseMinor' in metric && metric.expenseMinor !== undefined) return 'Gasto neto registrado: ' + amount(metric.expenseMinor) + '.';
    if ('expenseChangeMinor' in metric && metric.expenseChangeMinor !== undefined) {
      return 'Gasto neto del periodo analizado: ' + amount(metric.currentExpenseMinor) +
        '. Gasto neto del periodo anterior: ' + amount(metric.priorExpenseMinor) +
        '. Diferencia entre los dos importes: ' + amount(metric.expenseChangeMinor) + '.';
    }
    if ('reductionMinor' in metric && metric.reductionMinor !== undefined) {
      return 'Simulación sin cambios guardados: con un gasto ' + amount(metric.reductionMinor) +
        ' menor, el ahorro neto habría sido de ' + amount(metric.simulatedSavingsMinor) + '.';
    }
    if ('categories' in metric && metric.categories) return metric.categories.length
      ? 'El detalle muestra el gasto de ' + metric.categories.length + ' categorías.'
      : 'No hay categorías de gasto para mostrar.';
    if ('candidateCount' in metric && metric.candidateCount !== undefined) return 'Patrones recurrentes candidatos: ' + metric.candidateCount + '. No son cargos confirmados.';
    if ('possibleFindingCount' in metric && metric.possibleFindingCount !== undefined) return 'Indicios de duplicados o pequeños cargos repetidos: ' + metric.possibleFindingCount + '.';
    if ('monthlyNetMinor' in metric && metric.monthlyNetMinor !== undefined) return 'Referencia mensual del periodo: ' + amount(metric.monthlyNetMinor) +
      '. Es la mediana de ingresos menos la mediana no negativa de gastos, no una previsión.';
    return null;
  });
  if (phrases.includes(null)) return noEvidence;
  return { answer: phrases.join(' '), answerEvidenceIds: parsed.references };
}
