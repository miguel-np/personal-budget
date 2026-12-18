import { z } from 'zod';
import { fetchEconomicJson } from '../services/api/src/economic-data-transport.js';

const label = z.string().trim().min(1).max(500);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/u);
const resource = z.object({
  id: z.string().uuid(), name: label.nullish(), format: label, datastore_active: z.boolean().optional(),
  last_modified: label.nullish(), url: z.string().url(),
});
const packages = z.object({
  success: z.literal(true),
  result: z.object({
    count: z.number().int().nonnegative(),
    results: z.array(z.object({
      name: id, title: label, metadata_modified: label, license_id: label.nullish(),
      resources: z.array(resource).max(100),
    })).max(2),
  }),
});
const tables = z.array(z.object({
  Id: z.number().int().positive(), Nombre: label, Codigo: label.optional(),
  Periodicidad: z.union([label, z.object({ Nombre: label.nullish() })]).nullish(), UltimaModificacion: z.union([z.number(), label]).nullish(),
})).max(500);
const topics = { electricity: 'electricidad', gas: 'gas', telecom: 'telecomunicaciones', households: 'panel de hogares' };
const selection = z.enum(['epf', 'electricity', 'gas', 'telecom', 'households']);

export async function readCatalogueJson(url: string, fetcher: typeof fetch) {
  const result = await fetchEconomicJson(fetcher, url, { 'user-agent': 'PersonalBudget-Catalogue/1.0' }, Date.now());
  if (result.kind !== 'updated') throw new Error('Empty catalogue');
  return result.body;
}

// Only metadata. Never dereference a distribution URL, even on an official host.
async function searchCnmc(topic: keyof typeof topics, fetcher: typeof fetch) {
  const datasets = new Set<string>();
  const resources = new Set<string>();
  const entries = [];
  let total: number | undefined;
  for (let page = 0; page < 3; page++) {
    const params = new URLSearchParams({ q: topics[topic], rows: '2', start: String(page * 2), sort: 'name asc' });
    const url = 'https://catalogodatos.cnmc.es/api/3/action/package_search?' + params;
    const { result } = packages.parse(await readCatalogueJson(url, fetcher));
    total ??= result.count;
    if (total !== result.count || result.results.length !== Math.min(2, total - datasets.size)) {
      throw new Error('Catalogue changed during pagination');
    }
    for (const item of result.results) {
      if (datasets.has(item.name)) throw new Error('Repeated dataset');
      datasets.add(item.name);
      const distributions = item.resources.map(entry => {
        if (resources.has(entry.id)) throw new Error('Repeated resource');
        resources.add(entry.id);
        const distribution = new URL(entry.url);
        if (!['https:', 'http:'].includes(distribution.protocol)) throw new Error('Invalid distribution');
        return {
          resource_id: entry.id, format: entry.format, name: entry.name ?? null,
          updated: entry.last_modified ?? null, datastore: entry.datastore_active ?? null,
          host: distribution.hostname,
        };
      });
      entries.push({ dataset: item.name, title: item.title, catalogueUrl: url,
        metadataModified: item.metadata_modified, license: item.license_id ?? null, distributions });
    }
    if (datasets.size === total) break;
  }
  return { entries, returned: entries.length, total, truncated: datasets.size !== total };
}

async function searchEpf(fetcher: typeof fetch) {
  const url = 'https://servicios.ine.es/wstempus/js/ES/TABLAS_OPERACION/EPF';
  const data = tables.parse(await readCatalogueJson(url, fetcher));
  if (new Set(data.map(row => row.Id)).size !== data.length) throw new Error('Repeated table');
  const entries = data.map(row => ({
    table: row.Id, title: row.Nombre, code: row.Codigo ?? null, frequency: typeof row.Periodicidad === 'string' ? row.Periodicidad : row.Periodicidad?.Nombre ?? null,
    metadataModified: row.UltimaModificacion ?? null, catalogueUrl: url,
    tableUrl: 'https://www.ine.es/jaxiT3/Tabla.htm?t=' + row.Id,
  }));
  return { entries, returned: entries.length, total: null, truncated: null };
}

export async function inspectCatalogue(input: string, fetcher: typeof fetch = fetch) {
  const topic = selection.parse(input);
  const result = topic === 'epf' ? await searchEpf(fetcher) : await searchCnmc(topic, fetcher);
  return { version: 1, topic, retrieved: new Date().toISOString(), status: 'unverified-candidates', ...result };
}
