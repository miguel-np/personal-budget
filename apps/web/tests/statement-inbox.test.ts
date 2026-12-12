import { afterEach, describe, expect, it, vi } from 'vitest';
import { getInboxFile, getInboxScanErrors, getStatementInbox, inboxNeedsReview, updateInboxFolder } from '../src/statement-inbox-api.js';
import { sendImport } from '../src/movement-api.js';

afterEach(() => vi.unstubAllGlobals());

const statement = { id: 'id 1', folderId: 'folder', name: 'sintetico.csv', format: 'csv', size: 3, status: 'ready', needsReview: false };

describe('bandeja de extractos', () => {
  it('valida la respuesta y detecta estados que requieren revisión', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { folders: [], statements: [statement] } }))));
    expect((await getStatementInbox()).statements).toEqual([statement]);
    for (const status of ['validating', 'review', 'unknown', 'partial', 'confirmed', 'imported', 'futuro']) {
      expect(inboxNeedsReview({ ...statement, status })).toBe(true);
    }
    for (const status of ['new', 'prepared', 'ready']) expect(inboxNeedsReview({ ...statement, status })).toBe(false);
    expect(inboxNeedsReview({ ...statement, needsReview: true })).toBe(true);
    expect(inboxNeedsReview(statement)).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { folders: [], statements: [{}] } }))));
    await expect(getStatementInbox()).rejects.toThrow('bandeja válida');
  });

  it('limita el archivo y solo construye rutas a partir de identificadores seguros', async () => {
    const fetch = vi.fn(async () => new Response('abc'));
    vi.stubGlobal('fetch', fetch);
    expect((await getInboxFile(statement, 3)).name).toBe('sintetico.csv');
    expect(fetch).toHaveBeenCalledWith('/api/v1/statement-inbox/statements/id%201/file');
    await expect(getInboxFile({ ...statement, id: '..' }, 3)).rejects.toThrow('Identificador');
    await expect(updateInboxFolder('../carpeta', 'scan')).rejects.toThrow('Identificador');
    await expect(getInboxFile(statement, 2)).rejects.toThrow('límite');
  });

  it('valida los avisos periódicos sin interpretar respuestas malformadas', async () => {
    const errors = [{ folderId: 'f1', code: 'SCAN_FAILED', message: 'No se pudo explorar.' }];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { errors } }))));
    expect(await getInboxScanErrors()).toEqual(errors);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { errors: [{}] } }))));
    await expect(getInboxScanErrors()).rejects.toThrow('avisos de exploración válidos');
  });

  it('incluye opcionalmente el identificador y la aceptación en preview y commit', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ data: { added: 1, updated: 0, errors: 0, submitted: 1, dryRun: true } })));
    vi.stubGlobal('fetch', fetch);
    await sendImport('/api/v1/import/preview', 'a', [], { inboxId: 's' });
    await sendImport('/api/v1/import/commit', 'a', [], { inboxId: 's', reviewAcknowledged: true });
    const calls = fetch.mock.calls as unknown as [string, RequestInit][];
    expect(JSON.parse(String(calls[0]![1].body))).toEqual({ accountId: 'a', records: [], inboxId: 's' });
    expect(JSON.parse(String(calls[1]![1].body))).toEqual({ accountId: 'a', records: [], inboxId: 's', reviewAcknowledged: true });
  });
});
