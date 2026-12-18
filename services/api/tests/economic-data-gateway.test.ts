import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { EconomicDataGateway } from '../src/economic-data-gateway.js';

const DAY = 86_400_000;
const epoch = Date.parse('2026-12-14T00:00:00Z');
const fixture = JSON.parse(readFileSync(new URL('./fixtures/ine-cpi-base-2025.json', import.meta.url), 'utf8')) as unknown;
const general = 'ine-cpi-general';

function data() { return Response.json(fixture, { headers: { etag: '"fixture"' } }); }

function harness() {
  let now = epoch;
  const fetcher = vi.fn<typeof fetch>();
  const delays: number[] = [];
  const gateway = new EconomicDataGateway({
    enabled: true, fetch: fetcher, now: () => now, random: () => 0.5,
    sleep: async (delay) => { delays.push(delay); now += delay; },
  });
  return { gateway, fetcher, delays, advance: (delta: number) => { now += delta; } };
}

describe('EconomicDataGateway', () => {
  it('is off by default and rejects unrelated inputs without making a request', async () => {
    const { gateway, fetcher } = harness();
    expect(await new EconomicDataGateway({ fetch: fetcher }).getSeries(general)).toEqual({ status: 'disabled' });
    expect(await gateway.getSeries('private-category')).toEqual({ status: 'unknown-series' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('only sends the fixed general series URL and keeps source provenance and missing months', async () => {
    const { gateway, fetcher } = harness();
    fetcher.mockImplementationOnce(async () => data());
    const result = await gateway.getSeries(general);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/IPC290751?nult=36',
      { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', credentials: 'omit', signal: expect.any(AbortSignal) },
    );
    expect(result).toMatchObject({
      status: 'fresh', coverage: 'incomplete', ageMs: 0,
      series: { indexBase: 2025, frequency: 'monthly', table: '76125', agency: expect.stringContaining('INE') },
      observations: expect.arrayContaining([
        { period: '2026-10', value: 105.651, publicationDate: null, revision: 'unknown' },
        { period: '2026-06', value: null, publicationDate: null, revision: 'unknown' },
      ]),
    });
    expect(await gateway.getSeries(general)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ine-cpi-electricity', 'IPC291023', '76127', '0451', 115.283],
    ['ine-cpi-natural-gas', 'IPC291843', '79184', '04521', 106.589],
    ['ine-cpi-water-supply', 'IPC291827', '79184', '04411', 105.22],
  ] as const)('pins %s to the national monthly index and its own table', async (id, seriesCode, table, group, value) => {
    const { gateway, fetcher } = harness();
    fetcher.mockResolvedValueOnce(Response.json({
      COD: seriesCode, FK_Unidad: 133, FK_Escala: 1,
      Data: [{ Anyo: 2026, FK_Periodo: 10, FK_TipoDato: 1, Valor: value, Secreto: false }],
    }));
    expect(await gateway.getSeries(id)).toMatchObject({
      status: 'fresh', coverage: 'incomplete',
      series: { table, seriesCode, indexBase: 2025, frequency: 'monthly', dimensions: { group },
        officialTableUrl: 'https://www.ine.es/jaxiT3/Tabla.htm?t=' + table, attribution: expect.stringContaining(table) },
      observations: expect.arrayContaining([expect.objectContaining({ period: '2026-10', value })]),
    });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/' + seriesCode + '?nult=36',
      { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', credentials: 'omit', signal: expect.any(AbortSignal) },
    );
  });

  it('honors conditional requests without resetting actual download time', async () => {
    const { gateway, fetcher, advance } = harness();
    fetcher.mockResolvedValueOnce(data()).mockResolvedValueOnce(new Response(null, { status: 304 }));
    await gateway.getSeries(general);
    advance(DAY);
    expect(await gateway.getSeries(general)).toMatchObject({
      status: 'fresh', downloadedAt: '2026-12-14T00:00:00.000Z', checkedAt: '2026-12-15T00:00:00.000Z',
    });
    expect(fetcher.mock.calls[1]?.[1]?.headers).toHaveProperty('if-none-match', '"fixture"');
  });

  it('retries transient errors once with jitter and exposes cache age when offline', async () => {
    const { gateway, fetcher, advance, delays } = harness();
    fetcher.mockResolvedValueOnce(data()).mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    await gateway.getSeries(general);
    advance(DAY);
    expect(await gateway.getSeries(general)).toMatchObject({ status: 'stale', ageMs: DAY + 250, reason: 'offline' });
    expect(delays).toEqual([250]);
    advance(32 * DAY);
    expect(await gateway.getSeries(general)).toEqual({ status: 'unavailable', reason: 'offline' });
  });

  it('honors a longer Retry-After without blocking financial work', async () => {
    const { gateway, fetcher, advance, delays } = harness();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '120' } }));
    expect(await gateway.getSeries(general)).toMatchObject({ status: 'unavailable', reason: 'offline' });
    advance(DAY / 1000);
    await gateway.getSeries(general);
    expect(delays).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('opens the circuit after repeated failures and limits the rate per source', async () => {
    const { gateway, fetcher, advance } = harness();
    fetcher.mockImplementation(async () => new Response(null, { status: 503 }));
    for (let i = 0; i < 3; i += 1) await gateway.getSeries(general);
    expect(fetcher).toHaveBeenCalledTimes(6);
    await gateway.getSeries(general);
    expect(fetcher).toHaveBeenCalledTimes(6);
    advance(60_000);
    await gateway.getSeries(general);
    expect(fetcher).toHaveBeenCalledTimes(8);
  });

  it('rejects invalid metadata and oversized bodies without retrying', async () => {
    const { gateway, fetcher } = harness();
    fetcher.mockResolvedValueOnce(Response.json({ COD: 'different-source', Data: [] }));
    fetcher.mockResolvedValueOnce(new Response(' '.repeat(65_537), { headers: { 'content-type': 'application/json' } }));
    for (let i = 0; i < 2; i += 1) expect(await gateway.getSeries(general)).toEqual({ status: 'unavailable', reason: 'invalid-response' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps only one in-flight source lookup', async () => {
    const { gateway, fetcher } = harness();
    let resolveResponse!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { resolveResponse = resolve; });
    fetcher.mockReturnValueOnce(pending);
    const first = gateway.getSeries(general);
    expect(await gateway.getSeries('ine-cpi-food')).toMatchObject({ status: 'unavailable', reason: 'busy' });
    resolveResponse(data());
    expect(await first).toMatchObject({ status: 'fresh' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

it.skipIf(process.env.PERSONAL_BUDGET_RUN_INE_ACCEPTANCE !== '1').each([
  [general, 'IPC290751'],
  ['ine-cpi-electricity', 'IPC291023'],
])('validates the public live INE series %s', async (id, seriesCode) => {
  const result = await new EconomicDataGateway({ enabled: true }).getSeries(id);
  expect(result).toMatchObject({
    status: 'fresh', series: { seriesCode },
    observations: expect.arrayContaining([expect.objectContaining({ value: expect.any(Number) })]),
  });
}, 12_000);
