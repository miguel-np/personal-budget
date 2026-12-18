import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerHicpRoute } from '../src/hicp-route.js';
import { eurostatHicp } from '../src/economic-data-eurostat.js';

function axis(code: string) { return { category: { index: { [code]: 0 } } }; }
function fixture(geo = 'ES') {
  return {
    class: 'dataset', version: '2.0', source: 'ESTAT',
    id: ['freq', 'unit', 'coicop', 'geo', 'time'], size: [1, 1, 1, 1, 2],
    dimension: { freq: axis('M'), unit: axis('RCH_A'), coicop: axis('CP00'), geo: axis(geo),
      time: { category: { index: { '2025-02': 1, '2025-01': 0 } } } },
    value: { 0: -1, 1: geo === 'ES' ? 0 : null }, status: { 0: 'r', 1: 'p' },
  };
}

const decode = (body: unknown) => eurostatHicp.decode(eurostatHicp.catalogue[0]!, body);
it('uses time offsets, preserves revisions, and excludes breaks', () => {
  expect(decode(fixture()).observations).toMatchObject([
    { period: '2025-01', value: -1, revision: 'revised' }, { period: '2025-02', value: 0, revision: 'provisional' },
  ]);
  expect(decode({ ...fixture(), status: { 0: 'b' }, value: { 0: 4 } }).observations.map(r => r.value)).toEqual([null, null]);
});
it('rejects metadata drift and malformed cubes', () => {
  const data = fixture();
  for (const invalid of [fixture('PT'), { ...data, size: [1, 1, 2, 1, 2] }, { ...data, source: undefined },
    { ...data, dimension: { ...data.dimension, unit: axis('I15') } },
    { ...data, value: { 3: 1 } }, { ...data, dimension: { ...data.dimension, time: axis('2026-01') } }]) {
    expect(() => decode(invalid)).toThrow();
  }
});
it('requires explicit consent and matching periods, caches fixed public slices', async () => {
  const app = Fastify();
  const fetcher = vi.fn(async (url: string | URL | Request) =>
    Response.json(fixture(new URL(String(url)).searchParams.get('geo')!)));
  registerHicpRoute(app, fetcher);
  const payload = { confirmed: true, countries: ['ES', 'PT'], month: '2025-02' };
  const post = (body: object) => app.inject({ method: 'POST', url: '/api/v1/reports/hicp', payload: body });
  for (const changes of [{ confirmed: false }, { countries: ['ES', 'ES'] }, { countries: ['ES', 'XX'] },
    { month: '2026-01' }, { amount: 1 }]) expect((await post({ ...payload, ...changes })).statusCode).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
  expect((await post(payload)).json().data).toMatchObject({ comparable: false,
    rows: [{ value: 0, latest: '2025-02' }, { value: null, latest: '2025-01' }] });
  expect((await post({ ...payload, month: '2025-01' })).json().data.comparable).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0]![0]).toBe('https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_manr?freq=M&unit=RCH_A&coicop=CP00&geo=ES&sinceTimePeriod=2023-01&untilTimePeriod=2025-12');
  await app.close();
});

it('accepts dense JSON-stat cells only at the declared size and checks the archive identity', () => {
  const dense = { ...fixture(), extension: { id: 'PRC_HICP_MANR' }, value: [null, 1.5], status: [null, 'r'] };
  expect(decode(dense).observations).toMatchObject([{ value: null }, { value: 1.5, revision: 'revised' }]);
  for (const change of [{ value: [-101, 2] }, { value: [0] }, { status: ['p'] }, { extension: { id: 'other' } },
    { dimension: { ...dense.dimension, other: axis('X') } }]) expect(() => decode({ ...dense, ...change })).toThrow();
});

it('limits partial failures to the affected country', async () => {
  const app = Fastify();
  registerHicpRoute(app, async url => Response.json(fixture(new URL(String(url)).searchParams.get('geo') === 'PT' ? 'FR' : 'ES')));
  try {
    const response = await app.inject({ method: 'POST', url: '/api/v1/reports/hicp',
      payload: { month: '2025-01', confirmed: true, countries: ['PT', 'ES'] } });
    expect(response.json().data).toMatchObject({ comparable: false, rows: [
      { country: 'PT', status: 'unavailable', value: null }, { country: 'ES', value: -1 },
    ] });
  } finally { await app.close(); }
});

it.skipIf(process.env.PERSONAL_BUDGET_RUN_HICP_ACCEPTANCE !== '1')('checks the public archive across all three countries', async () => {
  const app = Fastify();
  registerHicpRoute(app);
  try {
    const response = await app.inject({ method: 'POST', url: '/api/v1/reports/hicp',
      payload: { month: '2025-12', confirmed: true, countries: ['ES', 'FR', 'PT'] } });
    expect(response.json().data).toMatchObject({ comparable: true, rows: ['ES', 'FR', 'PT'].map(country => ({
      country, latest: '2025-12', value: expect.any(Number), series: { dataset: 'prc_hicp_manr', dimensions: { geo: country } },
    })) });
  } finally { await app.close(); }
}, 35000);
