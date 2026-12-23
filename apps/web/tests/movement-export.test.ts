import { afterEach, expect, it, vi } from 'vitest';
import { exportRows } from '../src/use-movement-export.js';

afterEach(() => vi.unstubAllGlobals());

it.each(['changed', 'repeated', 'valid'])('checks the %s second page before generating an export', async (scenario) => {
  const page = Array.from({ length: 200 }, (_, index) => ({ id: String(index) }));
  const fetchPage = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: page, pagination: { total: 201 } }))
    .mockResolvedValueOnce(
      Response.json({
        data: [{ id: scenario === 'repeated' ? '1' : '200' }],
        pagination: { total: scenario === 'changed' ? 202 : 201 },
      }),
    );
  vi.stubGlobal('fetch', fetchPage);
  const controller = new AbortController();
  const rows = exportRows(new URLSearchParams({ accountId: 'one', limit: '200', offset: '0' }), controller);
  if (scenario === 'valid') await expect(rows).resolves.toHaveLength(201);
  else await expect(rows).rejects.toThrow();
  expect(fetchPage).toHaveBeenLastCalledWith(
    '/api/v1/transactions?accountId=one&limit=200&offset=200',
    expect.objectContaining({ signal: controller.signal }),
  );
});
