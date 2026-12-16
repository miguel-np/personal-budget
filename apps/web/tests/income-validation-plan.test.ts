import { describe, expect, it } from 'vitest';
import { prepareIncomeValidationPlan, type ValidationDraft } from '../src/income-validation-plan.js';

const draft: ValidationDraft = {
  idea: 'Clases de dibujo',
  actions: 'Hablar con familias\nOfrecer una sesión de prueba',
  budget: '0',
  signal: 'Reservas confirmadas',
  decision: 'Continuar si hay tres reservas; si no, parar.',
};

describe('prepareIncomeValidationPlan', () => {
  it('exports only the written plan and keeps a zero cap explicit', () => {
    const plan = prepareIncomeValidationPlan(draft);
    expect(plan.errors).toBeUndefined();
    expect(plan.text).toContain('Gasto máximo (€)\n0,00');
    expect(plan.text).toContain(draft.actions);
    expect(plan.text).toContain(draft.decision);
  });

  it('keeps missing and invalid entries out of downloads', () => {
    expect(prepareIncomeValidationPlan({ ...draft, budget: '', signal: '  ' })).toEqual({
      errors: { budget: expect.any(String), signal: expect.any(String) },
    });
    for (const budget of ['-2', '1,234', '1.000,00', '1e3']) {
      expect(prepareIncomeValidationPlan({ ...draft, budget })).toEqual({ errors: { budget: expect.any(String) } });
    }
  });

  it('formats the user-supplied euro cap with both decimal digits', () => {
    expect(prepareIncomeValidationPlan({ ...draft, budget: '12.3' }).text).toContain('Gasto máximo (€)\n12,30');
  });
});
