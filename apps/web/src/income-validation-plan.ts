import { formatMoney } from './finance-format.js';
import { parseEuros } from './income-scenario.js';

export const validationFields = [
  { id: 'idea', label: 'Idea que quieres validar', limit: 90, help: '' },
  { id: 'budget', label: 'Gasto máximo (€)', limit: 10, help: 'Escribe 0 si no vas a gastar nada.' },
  { id: 'actions', label: 'Qué harás en 30 días', limit: 900, help: 'Anota pasos concretos y en qué orden los harás.' },
  { id: 'signal', label: 'Qué señal de demanda observarás', limit: 350, help: 'Elige algo comprobable, como solicitudes de presupuesto o pedidos.' },
  { id: 'decision', label: 'Cuándo seguirás o descartarás la idea', limit: 350, help: 'Decide antes qué resultado te haría seguir y qué harás si no lo alcanzas.' },
] as const;

export type ValidationField = typeof validationFields[number]['id'];
export type ValidationDraft = Record<ValidationField, string>;

export function prepareIncomeValidationPlan(draft: ValidationDraft):
  | { errors: Partial<Record<ValidationField, string>>; text?: never }
  | { errors?: never; text: string } {
  const errors: Partial<Record<ValidationField, string>> = {};
  const budget = parseEuros(draft.budget);
  for (const { id, limit } of validationFields) {
    if (!draft[id].trim()) errors[id] = 'Campo obligatorio.';
    else if (draft[id].length > limit) errors[id] = 'Acorta el texto para descargar el plan.';
  }
  if (draft.budget.trim() && budget === undefined) {
    errors.budget = 'Introduce hasta siete cifras enteras y dos decimales, sin separador de miles.';
  }
  if (Object.keys(errors).length || budget === undefined) return { errors };
  const lines = validationFields.flatMap(({ id, label }) => [
    label, id === 'budget' ? formatMoney(budget, 'EUR') : draft[id].trim(), '',
  ]);
  return { text: ['Plan de 30 días para validar una idea', 'Borrador personal. No registra gastos ni ingresos en el presupuesto.', '', ...lines].join('\n') };
}
