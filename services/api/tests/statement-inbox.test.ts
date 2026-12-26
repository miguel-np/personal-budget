import { createHash, randomUUID } from 'node:crypto';
import { access, chmod, copyFile, mkdir, readFile, rename, rm, truncate, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCsvRecords, decodeOfxBytes, parseOfx, parseQfx } from '@personal-budget/statement-import';
import type { BudgetRepository, ImportRecord, ImportResult } from '@personal-budget/finance-core';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { BudgetContextManager } from '../src/budget-context.js';
import { validateInboxStatement } from '../src/statement-validation.js';

const fixtures: string[] = [];
const apps: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(fixtures.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const emptyResult: ImportResult = { added: [], updated: [], errors: [] };
const id = createHash('sha256').update(JSON.stringify(['account', 'content', '2026-01-02', -100, 'shop'])).digest('hex');
const record: ImportRecord = { date: '2026-01-02', amount: -100, payee_name: 'Shop', imported_payee: 'Shop', imported_id: 'personal-budget-csv:' + id + ':copy:1' };
const csvOptions = {
  format: 'csv' as const, delimiter: ';' as const, decimalSeparator: '.' as const, dateFormat: 'iso' as const, invertSign: false,
  columns: { date: '0', description: '1', amount: '2', debit: '', credit: '', category: '', sourceId: '' },
  duplicatePolicy: null, validOnlyAcknowledged: false,
};

type ImportOperation = (account: string, records: readonly ImportRecord[], options: { dryRun: boolean }) => Promise<ImportResult>;
async function fixture(importTransactions = vi.fn<ImportOperation>(async () => emptyResult)) {
  const root = join(process.cwd(), '.inbox-test-' + randomUUID());
  fixtures.push(root);
  const folder = join(root, 'folder'), state = join(root, 'state');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'synthetic.csv'), 'date;description;amount\n2026-01-02;Shop;-1.00\n');
  const repository = {
    isConfigured: true,
    listAccounts: async () => [{ id: 'account', name: 'Test', closed: false, offBudget: false, currencyCode: 'EUR', currentBalanceMinor: 0 }],
    listCategories: async () => [],
    listTransactions: async () => [],
    importTransactions,
  } as unknown as BudgetRepository;
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', APP_STATE_DIR: state, STATEMENT_INBOX_FOLDERS: JSON.stringify([folder]) });
  const start = async () => {
    const app = await buildApp({ repository, config, logger: false });
    apps.push(app);
    return app;
  };
  const app = await start();
  const list = async () => (await app.inject({ method: 'GET', url: '/api/v1/statement-inbox' })).json().data;
  const folderId = (await list()).folders[0].id as string;
  expect((await list()).folders[0]).toEqual({ id: folderId, label: 'Carpeta 1', enabled: false });
  await app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${folderId}/enable` });
  await app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${folderId}/scan` });
  const statementId = (await list()).statements[0].id as string;
  expect((await list()).statements[0]).toEqual({ id: statementId, folderId, name: 'synthetic.csv', format: 'csv', size: 46, status: 'new', needsReview: false });
  const body = { accountId: 'account', inboxId: statementId, inboxOptions: csvOptions, records: [record] };
  const preview = (value: object = body) => app.inject({ method: 'POST', url: '/api/v1/import/preview', payload: value });
  const commit = (value: object = body) => app.inject({ method: 'POST', url: '/api/v1/import/commit', payload: value });
  return { app, start, list, folder, state, folderId, statementId, body, preview, commit, importTransactions, repository };
}

describe.skipIf(process.platform !== 'linux')('statement inbox', () => {
  it('requires an exact successful preview and consumes it before competing commits', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const run = vi.fn(async (_account: string, _records: readonly ImportRecord[], options: { dryRun: boolean }) => {
      if (!options.dryRun) await barrier;
      return emptyResult;
    });
    const f = await fixture(run);
    expect((await f.commit()).statusCode).toBe(409);
    expect((await f.preview({ ...f.body, records: [{ ...record, amount: -200 }] })).statusCode).toBe(422);
    expect((await f.preview()).statusCode).toBe(200);
    expect((await f.commit({ ...f.body, records: [{ ...record, notes: 'changed' }] })).statusCode).toBe(422);
    const first = f.commit();
    const second = f.commit();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    release();
    expect((await first).statusCode).toBe(200);
    expect((await second).statusCode).toBe(409);
    expect(run).toHaveBeenCalledTimes(2);
    expect((await f.list()).statements[0].status).toBe('imported');
  });

  it('preserves review after a partial result until an acknowledged fresh preview is committed', async () => {
    const partial = { ...emptyResult, errors: [{ message: 'synthetic' }] } as unknown as ImportResult;
    const run = vi.fn().mockResolvedValueOnce(emptyResult).mockResolvedValueOnce(partial).mockResolvedValue(emptyResult);
    const f = await fixture(run);
    expect((await f.preview()).statusCode).toBe(200);
    expect((await f.commit()).statusCode).toBe(409);
    expect((await f.list()).statements[0]).toMatchObject({ status: 'partial', needsReview: true });
    expect((await f.preview()).statusCode).toBe(200);
    expect((await f.list()).statements[0]).toMatchObject({ status: 'prepared', needsReview: true });
    expect((await f.commit()).statusCode).toBe(409);
    expect((await f.commit({ ...f.body, reviewAcknowledged: true })).statusCode).toBe(200);
  });

  it('blocks matching manual imports after an uncertain inbox write, including after restart', async () => {
    const run = vi.fn<ImportOperation>(async (_account, _records, options) => {
      if (!options.dryRun) throw new Error('uncertain write');
      return emptyResult;
    });
    const f = await fixture(run);
    expect((await f.preview()).statusCode).toBe(200);
    expect((await f.commit()).statusCode).toBe(502);
    await f.app.close();
    const restarted = await f.start();
    const manual = { accountId: 'account', records: [{ ...record, imported_id: 'changed-id' }] };
    const response = await restarted.inject({ method: 'POST', url: '/api/v1/import/commit', payload: manual });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('INBOX_REVIEW_REQUIRED');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('recovers confirmed as unknown after interruption and starts paused', async () => {
    let snapshot = '';
    let state = '';
    const run = vi.fn(async (_account: string, _records: readonly ImportRecord[], options: { dryRun: boolean }) => {
      if (!options.dryRun) {
        snapshot = await readFile(join(state, 'statement-inbox.json'), 'utf8');
        throw new Error('simulated interruption');
      }
      return emptyResult;
    });
    const f = await fixture(run);
    state = f.state;
    expect((await f.preview()).statusCode).toBe(200);
    expect((await f.commit()).statusCode).toBe(502);
    expect(JSON.parse(snapshot).entries[0].status).toBe('confirmed');
    await f.app.close();
    await writeFile(join(state, 'statement-inbox.json'), snapshot);
    const restarted = await f.start();
    const data = (await restarted.inject({ method: 'GET', url: '/api/v1/statement-inbox' })).json().data;
    expect(data.folders[0].enabled).toBe(false);
    expect(data.statements[0]).toMatchObject({ status: 'unknown', needsReview: true });
    expect((await restarted.inject({ method: 'POST', url: '/api/v1/import/commit', payload: f.body })).statusCode).toBe(409);
    await restarted.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/enable` });
    expect((await restarted.inject({ method: 'POST', url: '/api/v1/import/preview', payload: f.body })).statusCode).toBe(200);
    expect((await restarted.inject({ method: 'POST', url: '/api/v1/import/commit', payload: f.body })).statusCode).toBe(409);
  });

  it('blocks changed files and immediately revokes access', async () => {
    const f = await fixture();
    const file = await f.app.inject({ method: 'GET', url: `/api/v1/statement-inbox/statements/${f.statementId}/file` });
    expect(file.statusCode).toBe(200);
    expect(file.body).toBe('date;description;amount\n2026-01-02;Shop;-1.00\n');
    expect(file.headers['cache-control']).toBe('no-store');
    expect((await f.preview()).statusCode).toBe(200);
    await writeFile(join(f.folder, 'synthetic.csv'), 'date;description;amount\n2026-01-02;Shop;-2.00\n');
    expect((await f.commit()).statusCode).toBe(409);
    expect((await f.app.inject({ method: 'GET', url: `/api/v1/statement-inbox/statements/${f.statementId}/file` })).statusCode).toBe(409);
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/revoke` });
    expect((await f.app.inject({ method: 'GET', url: `/api/v1/statement-inbox/statements/${f.statementId}/file` })).statusCode).toBe(409);
    expect(f.importTransactions).toHaveBeenCalledTimes(1);
  });

  it('cancels a queued write when revocation happens during validation', async () => {
    const f = await fixture();
    expect((await f.preview()).statusCode).toBe(200);
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const original = f.repository.listAccounts;
    const blocked = vi.fn(async () => { await barrier; return original(); });
    f.repository.listAccounts = blocked;
    const commit = f.commit();
    await vi.waitFor(() => expect(blocked).toHaveBeenCalledOnce());
    const revoke = f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/revoke` });
    await vi.waitFor(async () => {
      const current = await f.app.inject({ method: 'GET', url: '/api/v1/statement-inbox/errors' });
      expect(current.statusCode).toBe(200);
    });
    release();
    expect((await commit).statusCode).toBe(409);
    expect((await revoke).statusCode).toBe(200);
    expect(f.importTransactions).toHaveBeenCalledTimes(1);
  });

  it('validates identity, duplicates and CSV integrity', async () => {
    const bytes = Buffer.from('date;description;amount\n2026-01-02;Shop;-1.00\n2026-01-02;Shop;-1.00\n');
    const validate = (contents: Buffer, records: ImportRecord[]) =>
      validateInboxStatement(contents, 'csv', { ...csvOptions, duplicatePolicy: 'omit' }, 'account', records, [], undefined, undefined, 'synthetic.csv');
    await expect(validate(bytes, [record])).resolves.toBeUndefined();
    await expect(validate(bytes, [record, record])).rejects.toThrow();
    await expect(validate(bytes, [{ ...record, amount: -200 }])).rejects.toThrow();
    await expect(validate(Buffer.from('invalid'), [record])).rejects.toThrow();
  });

  it('retains the partial review requirement across copies and renames', async () => {
    const partial = { ...emptyResult, errors: ['synthetic'] };
    const f = await fixture(vi.fn().mockResolvedValueOnce(emptyResult).mockResolvedValueOnce(partial).mockResolvedValue(emptyResult));
    await f.preview();
    await f.commit();
    await copyFile(join(f.folder, 'synthetic.csv'), join(f.folder, 'copy.csv'));
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    expect((await f.list()).statements).toHaveLength(1);
    await rename(join(f.folder, 'synthetic.csv'), join(f.folder, 'renamed.csv'));
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    expect((await f.list()).statements[0]).toMatchObject({ id: f.statementId, status: 'partial', needsReview: true });
    expect((await f.preview()).statusCode).toBe(200);
    expect((await f.commit()).statusCode).toBe(409);
  });

  it('recomputes OFX records and currency on the server', async () => {
    const f = await fixture();
    const text = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n\n<OFX><CURDEF>EUR<BANKACCTFROM><ACCTID>synthetic</BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20260102<TRNAMT>-1.00<FITID>one<NAME>Shop</STMTTRN></BANKTRANLIST></OFX>';
    await writeFile(join(f.folder, 'synthetic.ofx'), text);
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    const statement = (await f.list()).statements.find((item: { format: string }) => item.format === 'ofx');
    const body = { accountId: 'account', inboxId: statement.id, sourceFormat: 'ofx', sourceCurrencyCode: 'EUR', allowUnverifiedCurrency: false,
      inboxOptions: { format: 'ofx', rejectedAcknowledged: false }, records: parseOfx(text).records };
    expect((await f.preview(body)).statusCode).toBe(200);
    expect((await f.commit({ ...body, records: [{ ...body.records[0], amount: -200 }] })).statusCode).toBe(422);
    expect((await f.commit({ ...body, inboxOptions: { format: 'ofx', rejectedAcknowledged: true } })).statusCode).toBe(409);
    expect((await f.commit(body)).statusCode).toBe(200);
  });

  it('validates compatible QFX using the authoritative inbox filename and preserves OFX-family identity across a rename', async () => {
    const f = await fixture();
    const text = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR<BANKACCTFROM><BANKID>synthetic-bank<ACCTID>synthetic-account</BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20260102<TRNAMT>-1.00<FITID>one<NAME>Shop</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
    await writeFile(join(f.folder, 'synthetic.QFX'), text);
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    const statement = (await f.list()).statements.find((item: { name: string }) => item.name === 'synthetic.QFX');
    expect(statement).toMatchObject({ format: 'ofx', status: 'new' });
    const body = { accountId: 'account', inboxId: statement.id, sourceFormat: 'ofx', sourceCurrencyCode: 'EUR', allowUnverifiedCurrency: false,
      inboxOptions: { format: 'ofx', rejectedAcknowledged: false }, records: parseQfx(text).records };
    expect(body.records).toEqual(parseOfx(text).records);
    expect((await f.preview({ ...body, records: [{ ...body.records[0], amount: -200 }] })).statusCode).toBe(422);
    expect((await f.preview(body)).statusCode).toBe(200);
    expect((await f.commit(body)).statusCode).toBe(200);
    await rename(join(f.folder, 'synthetic.QFX'), join(f.folder, 'synthetic.ofx'));
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    expect((await f.list()).statements.find((item: { id: string }) => item.id === statement.id)).toMatchObject({ name: 'synthetic.ofx', format: 'ofx', status: 'imported' });
    expect((await f.commit(body)).statusCode).toBe(409);
    expect(f.importTransactions).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed or proprietary QFX even if caller submits matching loose OFX records', async () => {
    const f = await fixture();
    const text = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR<BANKACCTFROM><BANKID>synthetic-bank<ACCTID>synthetic-account</BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20260102<TRNAMT>-1.00<FITID>one<CORRECTFITID>previous<NAME>Shop</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
    await writeFile(join(f.folder, 'unsupported.qfx'), text);
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    const statement = (await f.list()).statements.find((item: { name: string }) => item.name === 'unsupported.qfx');
    const body = { accountId: 'account', inboxId: statement.id, sourceFormat: 'ofx', sourceCurrencyCode: 'EUR', allowUnverifiedCurrency: false,
      inboxOptions: { format: 'ofx', rejectedAcknowledged: false }, records: parseOfx(text).records };
    expect(body.records).toHaveLength(1);
    expect((await f.preview(body)).statusCode).toBe(422);
    expect((await f.commit(body)).statusCode).toBe(422);
    const lateHeader = 'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\nOLDFILEUID:' + 'A'.repeat(4100) + '\nCHARSET:1252\n\n';
    const markup = text.slice(text.indexOf('<OFX>')).replace('<CORRECTFITID>previous', '').replace('Shop', 'Tienda é');
    const bytes = Buffer.from(lateHeader + markup, 'utf8');
    await writeFile(join(f.folder, 'late-charset.qfx'), bytes);
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    const late = (await f.list()).statements.find((item: { name: string }) => item.name === 'late-charset.qfx');
    const lateRecords = parseOfx(decodeOfxBytes(bytes)).records;
    expect(lateRecords[0]?.payee_name).toBe('Tienda é');
    const lateBody = { ...body, inboxId: late.id, records: lateRecords };
    expect((await f.preview(lateBody)).statusCode).toBe(422);
    expect((await f.commit(lateBody)).statusCode).toBe(422);
    expect(f.importTransactions).not.toHaveBeenCalled();
  });

  it('recomputes manual CSV mappings, split amounts and explicit rejected-row decisions', async () => {
    const f = await fixture();
    const text = 'when;who;debit;credit;ref\n02/01/2026;Shop;1,00;;synthetic-ref\ninvalid;Shop;2,00;;invalid-ref\n';
    await writeFile(join(f.folder, 'mapped.csv'), text);
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    const statement = (await f.list()).statements.find((item: { name: string }) => item.name === 'mapped.csv');
    const options = { ...csvOptions, dateFormat: 'dmy' as const, decimalSeparator: ',' as const,
      columns: { date: '0', description: '1', amount: '', debit: '2', credit: '3', category: '', sourceId: '4' },
      validOnlyAcknowledged: true };
    const parsed = await buildCsvRecords([['02/01/2026', 'Shop', '1,00', '', 'synthetic-ref'], ['invalid', 'Shop', '2,00', '', 'invalid-ref']], [],
      { accountId: 'account', expectedColumns: 5, columns: options.columns, dateFormat: 'dmy', decimalSeparator: ',', invertSign: false }, 'omit');
    const body = { accountId: 'account', inboxId: statement.id, inboxOptions: options, records: parsed.records };
    expect((await f.preview({ ...body, inboxOptions: { ...options, validOnlyAcknowledged: false } })).statusCode).toBe(422);
    expect((await f.preview(body)).statusCode).toBe(200);
    expect((await f.commit({ ...body, inboxOptions: { ...options, invertSign: true } })).statusCode).toBe(409);
    expect((await f.commit(body)).statusCode).toBe(200);
  });

  it('accepts a CSV payee whose truncation ends in whitespace', async () => {
    const name = 'a'.repeat(199) + ' more';
    const text = `date;description;amount\n2026-01-02;${name};-1.00\n`;
    const result = await buildCsvRecords([['2026-01-02', name, '-1.00']], [], {
      accountId: 'account', expectedColumns: 3, columns: csvOptions.columns,
      dateFormat: 'iso', decimalSeparator: '.', invertSign: false,
    }, null);
    const parsedRecords = result.records.map((item) => {
      if (!item.payee_name) throw new Error('Expected parsed payee');
      return { ...item, payee_name: item.payee_name.trim() };
    });
    await expect(validateInboxStatement(Buffer.from(text), 'csv', csvOptions, 'account', parsedRecords, [], undefined, undefined, 'synthetic.csv')).resolves.toBeUndefined();
  });

  it('exposes safe actionable scan errors and clears them on a successful scan', async () => {
    const f = await fixture();
    const filename = 'private-statement-name-marker\\invalid.csv';
    const bad = join(f.folder, filename);
    await writeFile(bad, 'test');
    expect((await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` })).statusCode).toBe(502);
    const response = await f.app.inject({ method: 'GET', url: '/api/v1/statement-inbox/errors' });
    expect(response.json().data.errors).toMatchObject([{ folderId: f.folderId, code: 'INBOX_SCAN_FAILED' }]);
    expect(response.body).not.toContain(f.folder);
    expect(response.body).not.toContain('private-statement-name-marker');
    await unlink(bad);
    await f.app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${f.folderId}/scan` });
    expect((await f.app.inject({ method: 'GET', url: '/api/v1/statement-inbox/errors' })).json().data.errors).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)('blocks writes and reports persistence failure when confirmed cannot be saved', async () => {
    const f = await fixture();
    expect((await f.preview()).statusCode).toBe(200);
    await chmod(f.state, 0o500);
    try { expect((await f.commit()).statusCode).toBe(503); }
    finally { await chmod(f.state, 0o700); }
    expect(f.importTransactions).toHaveBeenCalledTimes(1);
    expect((await f.app.inject({ method: 'GET', url: '/api/v1/statement-inbox/errors' })).json().data.errors)
      .toMatchObject([{ code: 'INBOX_PERSISTENCE_FAILED' }]);
    expect((await f.commit()).statusCode).toBe(503);
  });

  it('refuses inbox operations before selecting a budget without creating state', async () => {
    const root = join(process.cwd(), '.inbox-test-' + randomUUID());
    fixtures.push(root);
    const unselected = join(root, '.unselected');
    const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', APP_STATE_DIR: unselected, STATEMENT_INBOX_FOLDERS: JSON.stringify([root]) });
    const repository = { isConfigured: false } as BudgetRepository;
    const budgetContext = { hasActiveBudget: false, getStateDirectory: () => unselected } as BudgetContextManager;
    const app = await buildApp({ repository, config, budgetContext, logger: false });
    apps.push(app);
    const response = await app.inject({ method: 'GET', url: '/api/v1/statement-inbox' });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('BUDGET_NOT_SELECTED');
    expect((await app.inject({ method: 'POST', url: '/api/v1/statement-inbox/folders/' + 'a'.repeat(64) + '/enable' })).statusCode).toBe(503);
    await expect(access(unselected)).rejects.toThrow();
  });

  it('partitions state and revokes folder authorizations across budget changes', async () => {
    const root = join(process.cwd(), '.inbox-test-' + randomUUID());
    fixtures.push(root);
    const folder = join(root, 'folder');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'synthetic.csv'), 'date;description;amount\n2026-01-02;Shop;-1.00\n');
    let active = join(root, 'a');
    const a = 'a'.repeat(64), b = 'b'.repeat(64);
    const budgetContext = {
      hasActiveBudget: true,
      firstBudgetCreationPending: async () => false,
      switchBudget: async (key: string) => {
        active = join(root, key === a ? 'a' : 'b');
        return { key, name: 'Synthetic', active: true };
      },
    } as unknown as BudgetContextManager;
    const base = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', STATEMENT_INBOX_FOLDERS: JSON.stringify([folder]) });
    const config = Object.create(base, { actualDataDir: { enumerable: true, get: () => active } }) as typeof base;
    const repository = { isConfigured: true, listAccounts: async () => [], listCategories: async () => [], listTransactions: async () => [] } as BudgetRepository;
    const app = await buildApp({ repository, config, budgetContext, logger: false });
    apps.push(app);
    const list = async () => (await app.inject({ method: 'GET', url: '/api/v1/statement-inbox' })).json().data;
    const folderA = (await list()).folders[0].id as string;
    await app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${folderA}/enable` });
    await app.inject({ method: 'POST', url: `/api/v1/statement-inbox/folders/${folderA}/scan` });
    const statement = (await list()).statements[0];
    expect((await app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key: b } })).statusCode).toBe(200);
    const other = await list();
    expect(other.folders[0]).toMatchObject({ enabled: false });
    expect(other.folders[0].id).not.toBe(folderA);
    expect(other.statements).toEqual([]);
    await app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key: a } });
    expect((await list()).folders[0].enabled).toBe(false);
    expect((await app.inject({ method: 'GET', url: `/api/v1/statement-inbox/statements/${statement.id}/file` })).statusCode).toBe(409);
  });

  it('rejects duplicate IDs and oversized persisted indexes without overwriting them', async () => {
    const f = await fixture();
    const path = join(f.state, 'statement-inbox.json');
    const state = JSON.parse(await readFile(path, 'utf8'));
    state.entries.push({ ...state.entries[0] });
    await writeFile(path, JSON.stringify(state));
    expect((await f.app.inject({ method: 'GET', url: '/api/v1/statement-inbox' })).statusCode).toBe(503);
    await truncate(path, 16 * 1024 * 1024 + 1);
    expect((await f.app.inject({ method: 'GET', url: '/api/v1/statement-inbox' })).statusCode).toBe(503);
  });

  it('stores no file paths or financial records in the index', async () => {
    const f = await fixture();
    expect((await f.preview()).statusCode).toBe(200);
    const serialized = await readFile(join(f.state, 'statement-inbox.json'), 'utf8');
    expect(serialized).not.toContain(f.folder);
    expect(serialized).not.toContain(record.payee_name);
    expect(serialized).not.toContain(record.date);
    expect(serialized).not.toContain(record.imported_id);
  });
});
