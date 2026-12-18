import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { countries, eurostatHicp } from './economic-data-eurostat.js';
import { EconomicDataGateway } from './economic-data-gateway.js';

const selection = z.object({
  confirmed: z.literal(true), month: z.string().regex(/^202[345]-(0[1-9]|1[0-2])$/u),
  countries: z.array(z.enum(countries)).min(2).max(3).refine(items => new Set(items).size === items.length),
}).strict();

export function registerHicpRoute(app: FastifyInstance, fetcher: typeof fetch = fetch) {
  const gateway = new EconomicDataGateway({ enabled: true, source: eurostatHicp, fetch: fetcher });
  app.post('/api/v1/reports/hicp', async (request, reply) => {
    const input = selection.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Selección no válida.' });
    const { countries, month } = input.data;
    const rows = [];
    for (const country of countries) {
      const result = await gateway.getSeries('hicp-' + country);
      if (result.status !== 'fresh') {
        rows.push({ country, status: result.status, value: null });
        continue;
      }
      const observation = result.observations.find(row => row.period === month);
      rows.push({ country, status: observation?.value == null ? 'missing' : 'available',
        value: observation?.value ?? null, revision: observation?.revision,
        latest: result.observations.findLast(row => row.value !== null)?.period ?? null,
        downloadedAt: result.downloadedAt, series: result.series, request: result.request, warnings: result.warnings });
    }
    return { data: { month, rows, comparable: rows.every(row => row.value !== null) } };
  });
}
