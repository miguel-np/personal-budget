import { z } from 'zod';
import type { EconomicSource, EconomicSeries, EconomicDownload } from './economic-data-contract.js';

export const countries = ['ES', 'PT', 'FR'] as const;
const dataset = 'prc_hicp_manr';
const filters = { freq: 'M', unit: 'RCH_A', coicop: 'CP00' };
const dimension = z.object({ category: z.object({ index: z.record(z.string(), z.number().int().nonnegative()) }) });
const cell = z.string().regex(/^(?:[0-9]|[12][0-9]|3[0-5])$/u);
const rate = z.number().finite().min(-100).nullable();
const flag = z.string().max(16).nullable();
const response = z.object({
  class: z.literal('dataset'), version: z.literal('2.0'), source: z.literal('ESTAT'),
  id: z.array(z.string()).length(5), size: z.array(z.number().int()).length(5),
  dimension: z.record(z.string(), dimension),
  value: z.union([z.record(cell, rate), z.array(rate).max(36)]),
  status: z.union([z.record(cell, flag), z.array(flag).max(36)]).optional(),
  extension: z.object({ id: z.string().optional() }).optional(),
});

function descriptor(geo: string): EconomicSeries {
  return {
    id: 'hicp-' + geo, agency: 'Eurostat', dataset, operation: 'HICP', table: dataset,
    seriesCode: 'M.RCH_A.CP00.' + geo, dimensions: { ...filters, geo },
    unit: 'annual-percent', frequency: 'monthly', indexBase: null, adjustment: null,
    officialTableUrl: 'https://ec.europa.eu/eurostat/databrowser/view/prc_hicp_manr/default/table',
    methodologyUrl: 'https://ec.europa.eu/eurostat/cache/metadata/en/prc_hicp_esms.htm',
    attribution: 'Eurostat, HICP, tasa de variación anual del índice general.',
    reuseTermsUrl: 'https://ec.europa.eu/eurostat/about-us/policies/copyright',
  };
}

function validateSelection(series: EconomicSeries, data: z.infer<typeof response>) {
  if (data.extension?.id !== undefined && data.extension.id.toLowerCase() !== dataset) {
    throw new Error('Unexpected Eurostat dataset');
  }
  const dimensions = [...Object.keys(series.dimensions), 'time'];
  if (Object.keys(data.dimension).length !== dimensions.length || new Set(data.id).size !== dimensions.length || data.id.some(id => !dimensions.includes(id))) {
    throw new Error('Unexpected axes');
  }
  for (const [axis, code] of Object.entries(series.dimensions)) {
    const index = data.dimension[axis]?.category.index;
    if (data.size[data.id.indexOf(axis)] !== 1 || !index || Object.keys(index).length !== 1 || index[code] !== 0) {
      throw new Error('Unexpected HICP selection');
    }
  }
}

function decode(series: EconomicSeries, raw: unknown): EconomicDownload {
  const data = response.parse(raw);
  validateSelection(series, data);
  // With every other axis fixed, JSON-stat cell offsets are the time offsets.
  const times = Object.entries(data.dimension.time!.category.index);
  if ([data.value, data.status].some(cells => Array.isArray(cells) && cells.length !== times.length) ||
      times.length > 36 || times.length !== data.size[data.id.indexOf('time')] ||
      new Set(times.map(([, i]) => i)).size !== times.length ||
      [...Object.keys(data.value), ...Object.keys(data.status ?? {})].some(key => Number(key) >= times.length)) {
    throw new Error('Invalid HICP offsets');
  }
  const observations = times.map(([period, i]) => {
    if (!/^202[345]-(0[1-9]|1[0-2])$/u.test(period) || i >= times.length) throw new Error('Invalid month');
    const flag = (Array.isArray(data.status) ? data.status[i] : data.status?.[i]) ?? '';
    const revision = flag === 'p' ? 'provisional' as const : flag === 'r' ? 'revised' as const : 'unknown' as const;
    const value = ['', 'p', 'r'].includes(flag) ? (Array.isArray(data.value) ? data.value[i] : data.value[String(i)]) ?? null : null;
    return { period, value, revision, publicationDate: null };
  }).sort((a, b) => a.period.localeCompare(b.period));
  const complete = observations.length === 36 && observations.every(row => row.value !== null);
  return { observations, coverage: complete ? 'complete' : 'incomplete',
    warnings: complete ? [] : ['Hay meses ausentes o con marcas estadísticas no comparables.'] };
}

export const eurostatHicp: EconomicSource = {
  catalogue: countries.map(descriptor), ttlMs: 86_400_000, decode,
  requestUrl(series) {
    const query = new URLSearchParams({ ...series.dimensions, sinceTimePeriod: '2023-01', untilTimePeriod: '2025-12' });
    return 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/' + dataset + '?' + query;
  },
};
