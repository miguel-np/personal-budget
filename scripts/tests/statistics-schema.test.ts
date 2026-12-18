import { expect, it, vi } from 'vitest';
import { inspectSchema } from '../statistics-schema.js';

const id = '01333040-b05b-41fd-bcee-0c33d15c8230';
const replacement = '01333040-b05b-41fd-bcee-0c33d15c8231';
function catalogue(active = true) {
  return Response.json({ success: true, result: { count: 1, results: [{
    name: 'electricity', title: 'Synthetic', metadata_modified: '2025-01-01',
    resources: [{ id, format: 'CSV', datastore_active: active, url: 'https://example.org/avoid' }],
  }] } });
}
function data(offset: number, patch: object = {}) {
  return Response.json({ success: true, result: {
    resource_id: id, fields: [{ id: '_id', type: 'int' }, { id: 'value', type: 'text' }], total: 99,
    records: [1, 2].map(n => ({ _id: offset + n, value: 'sample-marker' })), ...patch,
  } });
}

it('reads two small pages of metadata without retaining record values or following distributions', async () => {
  const calls: URL[] = [];
  const result = await inspectSchema('electricity', id, async url => {
    const target = new URL(String(url));
    calls.push(target);
    if (calls.length === 1) return catalogue();
    return data(Number(target.searchParams.get('offset')));
  });
  expect(result).toMatchObject({ sampled: 4, total: 99, truncated: true, resource: { resource_id: id } });
  expect(JSON.stringify(result)).not.toContain('sample-marker');
  expect(calls.slice(1).map(url => url.href)).toEqual([0, 2].map(offset =>
    'https://catalogodatos.cnmc.es/api/3/action/datastore_search?resource_id=' + id + '&limit=2&offset=' + offset + '&sort=_id+asc'));
});

it('stops when the candidate, schema, pagination or revision changes', async () => {
  for (const patch of [{ resource_id: replacement }, { total: 98 }, { records: [] },
    { fields: [{ id: '_id', type: 'text' }] }, { records: [{ _id: 2 }, { _id: 3 }] }]) {
    const fetcher = vi.fn().mockResolvedValueOnce(catalogue()).mockResolvedValueOnce(data(0)).mockResolvedValueOnce(data(2, patch));
    await expect(inspectSchema('gas', id, fetcher)).rejects.toThrow();
  }
  for (const candidate of [id, replacement]) {
    const fetcher = vi.fn().mockResolvedValueOnce(catalogue(candidate === replacement));
    await expect(inspectSchema('telecom', candidate, fetcher)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
});

it('distinguishes an empty datastore from missing records and refuses arbitrary URLs', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(catalogue()).mockResolvedValueOnce(data(0, { total: 0, records: [] }));
  await expect(inspectSchema('gas', 'https://example.org', fetcher)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  expect(await inspectSchema('gas', id, fetcher)).toMatchObject({ total: 0, sampled: 0, truncated: false });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('requests only the dimensions of a listed EPF table and rejects repeated axes', async () => {
  const axis = { Id: 2, Nombre: 'Grupo' };
  const lookup = () => vi.fn().mockResolvedValueOnce(Response.json([{ Id: 123, Nombre: 'Synthetic' }]));
  const fetcher = lookup().mockResolvedValueOnce(Response.json([axis]));
  expect(await inspectSchema('epf', '123', fetcher)).toMatchObject({ axes: [axis], table: 123 });
  expect(fetcher.mock.calls[1]![0]).toBe('https://servicios.ine.es/wstempus/js/ES/VARIABLES_TABLA/123');
  await expect(inspectSchema('epf', '321', lookup())).rejects.toThrow();
  await expect(inspectSchema('epf', '123', lookup().mockResolvedValueOnce(Response.json([axis, axis])))).rejects.toThrow();
});
