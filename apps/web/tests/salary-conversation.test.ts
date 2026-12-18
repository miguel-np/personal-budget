import { expect, it } from 'vitest';
import { prepareSalaryConversation, type SalaryDraft } from '../src/salary-conversation.js';

const draft: SalaryDraft = {
  role: 'Analista',
  fact: 'Preparé un informe de ejemplo',
  goal: 'Revisar el complemento de responsabilidad',
  alternative: 'Acordar una fecha de revisión',
};

it('requires a fact and a goal without asking for a salary or outside data', () => {
  expect(prepareSalaryConversation({ ...draft, fact: '  ' }, 'review')).toEqual({ error: 'fact' });
  expect(prepareSalaryConversation({ ...draft, goal: '' }, 'offer')).toEqual({ error: 'goal' });
  const result = prepareSalaryConversation({ ...draft, role: '', alternative: '' }, 'review');
  expect(result).toMatchObject({ values: { fact: draft.fact, goal: draft.goal } });
  if ('text' in result) {
    expect(result.text).not.toContain('Puesto');
    expect(result.text).not.toContain('alternativa');
    expect(result.text).not.toMatch(/\d|€|%|mercado/u);
  }
});

it('adapts the opening and closing without changing the user’s facts', () => {
  const review = prepareSalaryConversation(draft, 'review');
  const offer = prepareSalaryConversation(draft, 'offer');
  const objection = prepareSalaryConversation(draft, 'objection');
  expect(review).toMatchObject({ values: draft, text: expect.stringContaining('Quisiera revisar mis condiciones') });
  expect(offer).toMatchObject({ values: draft, text: expect.stringContaining('Gracias por la oferta') });
  expect(objection).toMatchObject({ values: draft, text: expect.stringContaining('en qué fecha') });
});
