import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { inspectCatalogue, readCatalogueJson } from './statistics-catalogue.js';

const label = z.string().trim().min(1).max(200);
const variables = z.array(z.object({ Id: z.number().int().positive(), Nombre: label })).min(1).max(100);
const field = z.object({ id: label, type: label });
const page = z.object({
  success: z.literal(true),
  result: z.object({
    resource_id: z.string().uuid(), total: z.number().int().nonnegative(),
    fields: z.array(field).min(1).max(100),
    records: z.array(z.object({ _id: z.number().int().positive() })).max(2),
  }),
});

// The destination and the candidate have to come from a fresh fixed-topic lookup.
// Arbitrary IDs, data URLs and filters from the caller are never sent.
export async function inspectSchema(topic: string, candidate: string, fetcher: typeof fetch = fetch) {
  if (topic === 'epf') z.string().regex(/^[1-9][0-9]{0,8}$/u).parse(candidate);
  else z.string().uuid().parse(candidate);
  const catalogue = await inspectCatalogue(topic, fetcher);
  const base = { status: 'unverified-schema', topic, retrieved: catalogue.retrieved };
  for (const entry of catalogue.entries) {
    if ('table' in entry) {
      if (String(entry.table) !== candidate) continue;
      const url = 'https://servicios.ine.es/wstempus/js/ES/VARIABLES_TABLA/' + entry.table;
      const axes = variables.parse(await readCatalogueJson(url, fetcher));
      if (new Set(axes.map(axis => axis.Id)).size !== axes.length) throw Error('Repeated dimension');
      return { ...base, table: entry.table, frequency: entry.frequency, url, axes };
    }
    const resource = entry.distributions.find(item => item.resource_id === candidate);
    if (!resource?.datastore) continue;
    const sample = await inspectDatastore(resource.resource_id, fetcher);
    return { ...base, dataset: entry.dataset, license: entry.license, resource, ...sample };
  }
  throw Error('Unknown or inactive candidate');
}

async function inspectDatastore(resourceId: string, fetcher: typeof fetch) {
  let first: { total: number; fields: z.infer<typeof field>[] } | undefined;
  let previous = 0;
  let seen = 0;
  for (const offset of [0, 2]) {
    const params = new URLSearchParams({ resource_id: resourceId, limit: '2', offset: String(offset), sort: '_id asc' });
    const url = 'https://catalogodatos.cnmc.es/api/3/action/datastore_search?' + params;
    const { result } = page.parse(await readCatalogueJson(url, fetcher));
    const { total, fields, records } = result;
    if (result.resource_id !== resourceId || records.length !== Math.min(2, total - offset) ||
        !fields.some(item => item.id === '_id') || new Set(fields.map(item => item.id)).size !== fields.length ||
        (first && !isDeepStrictEqual(first, { total, fields }))) throw Error('Inconsistent DataStore page');
    first ??= { total, fields };
    for (const row of records) {
      if (row._id <= previous) throw Error('Unstable DataStore order');
      previous = row._id;
      seen++;
    }
    if (seen === total) break;
  }
  if (!first) throw Error('Missing schema');
  return { fields: first.fields, total: first.total, sampled: seen, truncated: seen < first.total };
}
