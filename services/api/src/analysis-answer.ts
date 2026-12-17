import { z } from 'zod';
import { analysisOperations, type executeAnalysisPlan } from './analysis-tools.js';

type Evidence = ReturnType<typeof executeAnalysisPlan>;
const references = z.array(z.enum(analysisOperations)).min(1).max(4)
  .refine(items => new Set(items).size === items.length);
const answerSchema = z.union([
  z.strictObject({ references }),
  z.strictObject({ abstain: z.literal(true) }),
]);
const abstention = 'No hay evidencia suficiente para responder a esta pregunta.';
export const answerInstructions =
  'Devuelve únicamente JSON: {"references":["spending"]} con operaciones de la evidencia que respondan a la pregunta, o {"abstain":true}. No incluyas texto, importes ni otros campos. No elijas operaciones sin datos.';

export function validatedAnalysisAnswer(text: string, evidence: Evidence): string {
  if (Buffer.byteLength(text) > 512) return abstention;
  let parsed: z.infer<typeof answerSchema>;
  try {
    parsed = answerSchema.parse(JSON.parse(text));
  } catch {
    return abstention;
  }
  if ('abstain' in parsed) return abstention;
  const selected = parsed.references.map(operation => evidence.metrics.find(metric => metric.operation === operation));
  if (selected.some(metric => !metric || metric.unavailable)) return abstention;

  const money = new Intl.NumberFormat('es-ES', { style: 'currency', currency: evidence.currency, maximumFractionDigits: 2 });
  const amount = (minor: number) => money.format(minor / 100);
  return selected.map(metric => {
    if (metric?.incomeMinor !== undefined && metric.savingsMinor !== undefined && metric.expenseMinor !== undefined) {
      return 'Ingresos registrados: ' + amount(metric.incomeMinor) + '. Gasto neto registrado: ' +
        amount(metric.expenseMinor) + '. Ahorro neto: ' + amount(metric.savingsMinor) + '.';
    }
    if (metric?.expenseMinor !== undefined) return 'Gasto neto registrado: ' + amount(metric.expenseMinor) + '.';
    if (metric?.expenseChangeMinor !== undefined) return 'Diferencia de gasto neto entre las fechas analizadas: ' + amount(metric.expenseChangeMinor) + '.';
    if (metric?.reductionMinor !== undefined && metric.simulatedSavingsMinor !== undefined) {
      return 'Simulación sin cambios guardados: con un gasto ' + amount(metric.reductionMinor) +
        ' menor, el ahorro neto habría sido de ' + amount(metric.simulatedSavingsMinor) + '.';
    }
    return abstention;
  }).join(' ');
}
