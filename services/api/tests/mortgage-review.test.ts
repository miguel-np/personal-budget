import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerDebtPlannerRoutes } from '../src/debt-planner-routes.js';

const first = { referenceMonth: '2021-01', published: '2021-02-02', review: '2021-03-01',
  euribor: '-0,505', nominal: '0,495', spread: '1', payment: '500.09' };
const last = { referenceMonth: '2023-01', published: '2023-02-02', review: '2023-03-01',
  euribor: '3.337', nominal: '4.137', spread: '0.8', payment: '611,10' };

it('compares supplied rates and payments independently without reading or storing debts', async () => {
  const app = Fastify();
  const dataDirectory = vi.fn();
  await registerDebtPlannerRoutes(app, { dataDirectory, sanitizedErrorResponse: vi.fn() });
  const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/planning/mortgage-reviews', payload });
  expect((await post({ first, last })).json()).toEqual({ data: {
    paymentDeltaMinor: 11101, euriborDelta: 3842, nominalDelta: 3642, spreadDelta: -200,
  } });
  const sameReference = { ...first, review: '2021-04-01', payment: '0' };
  const unchanged = await post({ first, last: { ...sameReference, payment: first.payment } });
  expect(unchanged.statusCode).toBe(200);
  expect(unchanged.json()).toEqual({ data: {
    paymentDeltaMinor: 0, euriborDelta: 0, nominalDelta: 0, spreadDelta: 0,
  } });
  const shared = await post({ first, last: sameReference });
  expect(shared.statusCode).toBe(200);
  expect(shared.json()).toEqual({ data: {
    paymentDeltaMinor: -50009, euriborDelta: 0, nominalDelta: 0, spreadDelta: 0,
  } });
  const earlierReference = { ...first, referenceMonth: '2020-12', published: '2021-01-04', review: '2021-04-01' };
  expect((await post({ first, last: earlierReference })).statusCode).toBe(200);
  for (const change of [{ published: '2023-01-31' }, { review: '2023-02-29' }, { spread: '' }, { euribor: '1.0001' },
    { payment: '' }, { payment: '-1' }, { payment: '1.004' }, { review: '2099-01-01' }, { account: 'private' }, first]) {
    expect((await post({ first, last: { ...last, ...change } })).statusCode).toBe(400);
  }
  expect((await post({ first: last, last: first })).statusCode).toBe(400);
  expect(dataDirectory).not.toHaveBeenCalled();
  await app.close();
});
