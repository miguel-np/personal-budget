import { describe, expect, it } from 'vitest';
import { estimateExtraIncome, type IncomeDraft } from '../src/income-scenario.js';

const blank: IncomeDraft = { price: '', sales: '', perSale: '', monthly: '', startup: '' };

describe('local income scenario', () => {
  it('uses decimal cents and separates recurring costs from the initial outlay', () => {
    expect(estimateExtraIncome({ price: '12,50', sales: '4', perSale: '2.75', monthly: '2,5', startup: '50' })).toEqual({
      state: 'ready', values: { revenue: 5000, operatingCost: 1350, operatingResult: 3650, firstMonthResult: -1350 },
    });
  });
  it('keeps unknowns separate from known zero and allows a negative operating result', () => {
    expect(estimateExtraIncome({ ...blank, price: '0,00', sales: '10' })).toEqual({
      state: 'ready', values: { revenue: 0, operatingCost: null, operatingResult: null, firstMonthResult: null },
    });
    expect(estimateExtraIncome({ price: '0,00', sales: '10', perSale: '0', monthly: '0,50', startup: '0' })).toEqual({
      state: 'ready', values: { revenue: 0, operatingCost: 50, operatingResult: -50, firstMonthResult: -50 },
    });
  });
  it('rejects invalid values instead of turning them into unknown or rounded amounts', () => {
    expect(estimateExtraIncome({ price: '12,004', sales: '2,5', perSale: '-2', monthly: '1e2', startup: '1.000,00' })).toMatchObject({
      state: 'invalid', fields: ['price', 'sales', 'perSale', 'monthly', 'startup'],
    });
    expect(estimateExtraIncome({ ...blank, price: '10000000', sales: '1000000' })).toMatchObject({ state: 'invalid', fields: ['price', 'sales'] });
  });
  it('keeps cents within safe integer bounds even at the supported maximum', () => {
    const result = estimateExtraIncome({ price: '9999999,99', sales: '999999', perSale: '9999999,99', monthly: '9999999,99', startup: '9999999,99' });
    expect(result.state).toBe('ready');
    if (result.state !== 'ready') throw new Error('Expected calculable maximum');
    expect(Object.values(result.values).every(Number.isSafeInteger)).toBe(true);
    expect(result.values.operatingResult).toBe(-999999999);
  });
});
