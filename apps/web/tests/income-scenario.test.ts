import { describe, expect, it } from 'vitest';
import { estimateExtraIncome, exportIdeas, type IncomeDraft } from '../src/income-scenario.js';

const blank: IncomeDraft = { price: '', sales: '', perSale: '', monthly: '', startup: '' };

describe('local income scenario', () => {
  it('uses decimal cents and separates recurring costs from the initial outlay', () => {
    expect(estimateExtraIncome({ price: '12,50', sales: '4', perSale: '2.75', monthly: '2,5', startup: '50' })).toEqual({
      state: 'ready', values: { revenue: 5000, operatingCost: 1350, operatingResult: 3650, firstMonthResult: -1350, hourlyResult: null },
    });
  });
  it('keeps unknowns separate from known zero and allows a negative operating result', () => {
    expect(estimateExtraIncome({ ...blank, price: '0,00', sales: '10' })).toEqual({
      state: 'ready', values: { revenue: 0, operatingCost: null, operatingResult: null, firstMonthResult: null, hourlyResult: null },
    });
    expect(estimateExtraIncome({ price: '0,00', sales: '10', perSale: '0', monthly: '0,50', startup: '0' })).toEqual({
      state: 'ready', values: { revenue: 0, operatingCost: 50, operatingResult: -50, firstMonthResult: -50, hourlyResult: null },
    });
  });
  it('rejects invalid values instead of turning them into unknown or rounded amounts', () => {
    expect(estimateExtraIncome({ price: '12,004', sales: '2,5', perSale: '-2', monthly: '1e2', startup: '1.000,00' })).toMatchObject({
      state: 'invalid', fields: ['price', 'sales', 'perSale', 'monthly', 'startup'],
    });
    expect(estimateExtraIncome({ ...blank, price: '10000000', sales: '1000000' })).toMatchObject({ state: 'invalid', fields: ['price', 'sales'] });
  });
  it('uses the ordinary month and only estimates per hour with known positive hours', () => {
    const draft = { price: '12,50', sales: '4', perSale: '2,75', monthly: '2,50', startup: '50' };
    expect(estimateExtraIncome({ ...draft, hours: '5' })).toMatchObject({
      state: 'ready', values: { operatingResult: 3650, firstMonthResult: -1350, hourlyResult: 730 },
    });
    for (const hours of ['', '0']) {
      expect(estimateExtraIncome({ ...draft, hours })).toMatchObject({ state: 'ready', values: { hourlyResult: null } });
    }
    expect(estimateExtraIncome({ ...draft, monthly: '', hours: '5' })).toMatchObject({ state: 'ready', values: { hourlyResult: null } });
    for (const hours of ['-1', '1,5', '745', '1e2']) {
      expect(estimateExtraIncome({ ...draft, hours })).toEqual({ state: 'invalid', fields: ['hours'] });
    }
  });

  it('rounds half cents away from zero and never reports negative zero', () => {
    const draft = { price: '0,01', sales: '1', perSale: '0', monthly: '0', startup: '', hours: '2' };
    for (const [monthly, hours, hourlyResult] of [['0', '2', 1], ['0,01', '2', 0], ['0,02', '2', -1], ['0,02', '3', 0]] as const) {
      expect(estimateExtraIncome({ ...draft, monthly, hours })).toMatchObject({ state: 'ready', values: { hourlyResult } });
    }
  });

  it('exports the supplied hours and estimate without a comparison or ranking', () => {
    const file = JSON.parse(exportIdeas([{ name: 'Example', assessment: { time: '5 h semanales' },
      draft: { price: '60', sales: '4', perSale: '10', monthly: '0', startup: '300', hours: '10' } }]));
    expect(file.ideas).toMatchObject([{ draft: { hours: '10' }, estimate: { values: { hourlyResult: 2000 } } }]);
    expect(file.formulas).toContain('horas de dedicación de ese mismo mes');
    expect(file.aviso).toContain('null significa que la cifra no se pudo calcular');
    const withoutRate = JSON.parse(exportIdeas([{ name: 'Example', assessment: {},
      draft: { price: '60', sales: '4', perSale: '10', monthly: '0', startup: '', hours: '0' } }]));
    expect(withoutRate.ideas).toMatchObject([{ draft: { hours: '0' }, estimate: { values: { hourlyResult: null } } }]);
  });

  it('keeps cents within safe integer bounds even at the supported maximum', () => {
    const result = estimateExtraIncome({ price: '9999999,99', sales: '999999', perSale: '9999999,99', monthly: '9999999,99', startup: '9999999,99' });
    expect(result.state).toBe('ready');
    if (result.state !== 'ready') throw new Error('Expected calculable maximum');
    expect(Object.values(result.values).filter(amount => amount !== null).every(Number.isSafeInteger)).toBe(true);
    expect(result.values.operatingResult).toBe(-999999999);
  });
});
