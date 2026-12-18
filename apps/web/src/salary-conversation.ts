export const salaryGuideId = 'planning-salary-prep';
export const salaryGuideHash = '#' + salaryGuideId;

export const salaryScenarios = [
  { id: 'review', label: 'Pedir una revisión salarial' },
  { id: 'offer', label: 'Responder a una oferta' },
  { id: 'objection', label: 'Responder a un límite de presupuesto' },
] as const;

export type SalaryScenario = typeof salaryScenarios[number]['id'];
export const salaryFields = [
  { id: 'role', label: 'Puesto o función (opcional)', limit: 90 },
  { id: 'fact', label: 'Hecho que puedes explicar', limit: 300 },
  { id: 'goal', label: 'Qué quieres pedir', limit: 180 },
  { id: 'alternative', label: 'Alternativa que quieres proponer (opcional)', limit: 180 },
] as const;
export type SalaryField = typeof salaryFields[number]['id'];
export type SalaryDraft = Record<SalaryField, string>;

const openings: Record<SalaryScenario, string> = {
  review: 'Quisiera revisar mis condiciones y explicar en qué fundamento mi petición.',
  offer: 'Gracias por la oferta. Antes de decidir, me gustaría hablar de las condiciones.',
  objection: 'Entiendo que haya un límite de presupuesto. ¿Podemos revisar qué opciones hay?',
};

export type SalaryConversation = { values: SalaryDraft; text: string };

export function prepareSalaryConversation(
  draft: SalaryDraft, scenario: SalaryScenario,
): SalaryConversation | { error: 'fact' | 'goal' } {
  const values = { role: '', fact: '', goal: '', alternative: '' };
  for (const { id, limit } of salaryFields) {
    values[id] = draft[id].trim().replace(/\s+/gu, ' ').slice(0, limit);
  }
  if (!values.fact) return { error: 'fact' };
  if (!values.goal) return { error: 'goal' };

  const opening = openings[scenario];
  const closing = scenario === 'objection'
    ? 'Si no es posible ahora, ¿qué tendría que pasar para volver a hablarlo y en qué fecha?'
    : '¿Podemos acordar el siguiente paso y una fecha para retomarlo?';
  const lines = [
    opening,
    values.role ? 'Puesto o función: ' + values.role : '',
    'Hecho que aporto: ' + values.fact,
    'Mi petición: ' + values.goal,
    values.alternative ? 'Si no fuera posible, me gustaría valorar esta alternativa: ' + values.alternative : '',
    closing,
  ];
  return { values, text: lines.filter(Boolean).join('\n\n') };
}
