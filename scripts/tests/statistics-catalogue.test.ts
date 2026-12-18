import { expect, it, vi } from 'vitest';
import { inspectCatalogue } from '../statistics-catalogue.js';

function page(start: number, count = 8) {
  return { success: true, result: { count, results: Array.from({ length: Math.min(2, count - start) }, (_, index) => ({
    name: 'dataset-' + (start + index), title: 'Test', metadata_modified: '2025-01-01',
    resources: [{ id: '01333040-b05b-41fd-bcee-0c33d15c823' + (start + index), name: 'Test', format: 'CSV',
      url: 'https://example.org/file?private=test' }],
  })) } };
}

it('bounds CKAN pagination, excludes query strings and never follows resource URLs', async () => {
  const fetcher = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
    const target = new URL(String(url));
    expect(target.origin).toBe('https://catalogodatos.cnmc.es');
    expect(target.pathname).toBe('/api/3/action/package_search');
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' });
    expect(target.searchParams.get('q')).toBe('panel de hogares');
    return Response.json(page(Number(target.searchParams.get('start'))));
  });
  const result = await inspectCatalogue('households', fetcher);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(result.entries).toHaveLength(6);
  expect(result).toMatchObject({ returned: 6, total: 8, truncated: true });
  expect(JSON.stringify(result)).not.toContain('private');
});
it('rejects repeats, malformed resources, changed totals and oversized responses', async () => {
  const invalid = page(0);
  invalid.result.results[0]!.resources[0]!.id = 'bad';
  for (const next of [page(0), invalid, page(2, 5), { success: false }, 'x'.repeat(65537)]) {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(page(0))).mockResolvedValueOnce(Response.json(next));
    await expect(inspectCatalogue('gas', fetcher)).rejects.toThrow();
  }
});
it('requires a fixed selection and keeps missing metadata unknown', async () => {
  const fetcher = vi.fn(async () => Response.json([{ Id: 123, Nombre: 'Synthetic' }]));
  await expect(inspectCatalogue('https://example.org', fetcher)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  expect(await inspectCatalogue('epf', fetcher)).toMatchObject({
    status: 'unverified-candidates', returned: 1, total: null, truncated: null,
    entries: [{ table: 123, frequency: null, metadataModified: null }],
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('fails closed on timeout or a duplicate INE table', async () => {
  await expect(inspectCatalogue('gas', async () => { throw new Error('timeout'); })).rejects.toThrow();
  const row = { Id: 1, Nombre: 'Synthetic' };
  await expect(inspectCatalogue('epf', async () => Response.json([row, row]))).rejects.toThrow();
});

it('retains the INE periodicity name without reporting catalogue coverage', async () => {
  const fetcher = vi.fn(async () => Response.json([
    { Id: 2, Nombre: 'Con nombre sintético', Periodicidad: { Id: 12, Nombre: 'Anual' } },
    { Id: 3, Nombre: 'Sin nombre sintético', Periodicidad: { Id: 12 } },
  ]));
  expect(await inspectCatalogue('epf', fetcher)).toMatchObject({
    returned: 2, total: null, truncated: null,
    entries: [{ table: 2, frequency: 'Anual' }, { table: 3, frequency: null }],
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
