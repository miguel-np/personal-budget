import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { LedgerManagement } from '../src/LedgerManagement.js';

test('movement deletion requires a separate review and explicit confirmation', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const onSaved = vi.fn();
  const budget = { key: 'a'.repeat(64), movementContext: 'b'.repeat(64) };
  const request = vi.fn().mockResolvedValueOnce(Response.json({ data: { summary: 'Eliminar definitivamente el gasto.', reviewToken: crypto.randomUUID() } }))
    .mockResolvedValueOnce(Response.json({ data: { verified: true } }));
  vi.stubGlobal('fetch', request);
  try {
    flushSync(() => root.render(createElement(LedgerManagement, {
      budget, accounts: [{ id: 'a', name: 'Banco', closed: false }],
      transactions: [{ id: 't', account: 'a', amount: -300, currencyCode: 'EUR', date: '2026-01-02', notes: 'Gasto' }], onSaved,
    })));
    await page.getByText(/Corregir movimientos y gestionar beneficiarios/).click();
    await page.getByRole('combobox', { name: 'Operación' }).selectOptions('delete-entry');
    await page.getByRole('combobox', { name: 'Movimiento' }).selectOptions('t');
    await page.getByRole('button', { name: 'Revisar operación' }).click();
    await expect.element(page.getByText('Eliminar definitivamente el gasto.')).toBeVisible();
    expect(request).toHaveBeenCalledOnce();
    expect(onSaved).not.toHaveBeenCalled();
    await page.getByRole('button', { name: 'Confirmar cambio' }).click();
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(JSON.parse(request.mock.calls[1]![1].body)).toMatchObject({
      input: { action: 'delete-entry', id: 't', account: 'a', amount: -300 }, expectedMovementContext: budget.movementContext, confirmed: true,
    });
  } finally { root.unmount(); container.remove(); vi.unstubAllGlobals(); }
});

test('manual bank formats preserve signs, quotes and currency and reject unsupported structures', async () => {
  const { readQif, readCamt } = await import('../src/bank-statement.js');
  const { parseCsv } = await import('../src/csv-import.js');
  const qif = readQif('!Type:Bank\nD02/03/2026\nT-1,200.40\nPCafé "A";B\n^');
  expect(parseCsv(qif.text, ';')[1]).toEqual(['02/03/2026','Café "A";B','-1200.40','']);
  expect(() => readQif('!Type:Bank\nD02/03/2026\nT-20\nSPart\n^')).toThrow();
  const xml = '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Acct><Ccy>EUR</Ccy></Acct><Ntry><Amt Ccy="EUR">123.45</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-03-02</Dt></BookgDt><AddtlNtryInf>Café</AddtlNtryInf></Ntry></Stmt></BkToCstmrStmt></Document>';
  expect(readCamt(xml).currency).toBe('EUR');
  expect(parseCsv(readCamt(xml).text, ';')[1]).toEqual(['2026-03-02','Café','-123.45','']);
  for (const bad of [xml.replace('BOOK','PDNG'), xml.replace('Ccy="EUR"', 'Ccy="GBP"'), '<!DOCTYPE test>' + xml]) expect(() => readCamt(bad)).toThrow();
});

test('a repeated imported concept proposes an editable exact rule and requires confirmation', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const reviewToken = crypto.randomUUID();
  const request = vi.fn().mockResolvedValueOnce(Response.json({ data: { summary: 'Asignar Comida a Café.', reviewToken } }))
    .mockResolvedValueOnce(Response.json({ data: { verified: true } }));
  vi.stubGlobal('fetch', request);
  try {
    flushSync(() => root.render(createElement(LedgerManagement, {
      budget: { key: 'a'.repeat(64), movementContext: 'b'.repeat(64) },
      categories: [{ id: 'food', name: 'Comida', isIncome: false }],
      transactions: ['one', 'two'].map(id => ({
        id, account: 'a', amount: -300, date: '2026-01-02', imported_payee: 'Café', category: 'food',
      })),
    })));
    await page.getByText(/Corregir movimientos y gestionar beneficiarios/).click();
    await page.getByRole('combobox', { name: 'Operación' }).selectOptions('create-rule');
    await page.getByRole('combobox', { name: /Sugerencias/ }).selectOptions('Café');
    expect(request).not.toHaveBeenCalled();
    await page.getByRole('button', { name: 'Revisar operación' }).click();
    await expect.element(page.getByText('Asignar Comida a Café.')).toBeVisible();
    expect(request).toHaveBeenCalledOnce();
    await page.getByRole('button', { name: 'Confirmar cambio' }).click();
    await expect.element(page.getByText('Cambio guardado y comprobado.')).toBeVisible();
    expect(JSON.parse(request.mock.calls[1]![1].body)).toMatchObject({
      input: { action: 'create-rule', name: 'Café', destination: 'food', exact: true }, confirmed: true, reviewToken,
    });
  } finally { root.unmount(); container.remove(); vi.unstubAllGlobals(); }
});
