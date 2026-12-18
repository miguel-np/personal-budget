import { expect, it } from 'vitest';
import { salesThresholds, exportIdeas } from '../src/income-scenario.js';

const draft = { price: '1,02', perSale: '0,99', monthly: '0.10', startup: '0.02', sales: '' };
it('rounds up in cents and includes setup only once, without assuming demand', () => {
  expect(salesThresholds(draft)).toEqual({ margin: 3, monthlySales: 4, initialSales: 4 });
  expect(salesThresholds({ ...draft, startup: '0.03' }).initialSales).toBe(5);
  expect(salesThresholds({ ...draft, startup: '' }).initialSales).toBeNull();
  expect(salesThresholds({ ...draft, price: '' }).monthlySales).toBeNull();
});
it('distinguishes no fixed costs from unreachable break-even', () => {
  expect(salesThresholds({ ...draft, price: '0.99' }).monthlySales).toBe('impossible');
  expect(salesThresholds({ ...draft, price: '', perSale: '', monthly: '0', startup: '0' }))
    .toEqual({ margin: null, monthlySales: 0, initialSales: 0 });
  expect(salesThresholds({ ...draft, price: '', perSale: '', monthly: '0', startup: '' }))
    .toEqual({ margin: null, monthlySales: 0, initialSales: null });
  expect(salesThresholds({ ...draft, price: '0', monthly: '0' }))
    .toEqual({ margin: -99, monthlySales: 0, initialSales: 'impossible' });
});
it('exports scenarios with separate notes and never reuses outdated estimates', () => {
  const idea = { name: 'A', draft, assessment: { hypothesis: 'H', evidence: 'E' } };
  const file = JSON.parse(exportIdeas([idea, { ...idea, draft: { ...draft, sales: '-1' } }]));
  expect(file.ideas[0]).toMatchObject({ ...idea, estimate: { values: { revenue: null } } });
  expect(file.ideas[1]).toMatchObject({ thresholds: null, estimate: { state: 'invalid' } });
});
