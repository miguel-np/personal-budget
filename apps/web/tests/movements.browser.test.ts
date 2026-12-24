import { createElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ConfirmDialogProvider, useConfirm } from '../src/ConfirmDialog.js';
import { MovementManager } from '../src/MovementManager.js';
import type { MovementManagerProps, MovementTransaction } from '../src/movement-data.js';

let root: Root;
let container: HTMLDivElement;

const expense: MovementTransaction = {
  id: 'expense-1',
  account: 'account-1',
  date: '2026-03-04',
  amount: -3456,
  currencyCode: 'EUR',
  displayCurrency: 'EUR',
  displayAmountMinor: -3456,
  imported_payee: 'Compra de prueba',
  category: 'food',
};
const secondExpense = { ...expense, id: 'expense-2', imported_payee: 'Segundo gasto' };
const transfer = { ...expense, id: 'transfer-1', transfer_id: 'other-leg', category: null, imported_payee: 'Traspaso' };

const edit = () => page.getByRole('button', { name: 'Editar', exact: true });
const reviewEdit = () => page.getByRole('button', { name: 'Previsualizar cambios' });
const confirmEdit = () => page.getByRole('button', { name: 'Confirmar y guardar', exact: true });
const prepareExport = () => page.getByRole('button', { name: 'Preparar exportación', exact: true });

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(node: ReactNode) {
  flushSync(() => root.render(node));
}

function props(overrides: Partial<MovementManagerProps> = {}): MovementManagerProps {
  return {
    transactions: [expense],
    accounts: [{ id: 'account-1', name: 'Cuenta de prueba', closed: false }],
    categories: [
      { id: 'food', name: 'Alimentación', isIncome: false },
      { id: 'home', name: 'Casa', isIncome: false },
      { id: 'salary', name: 'Nómina', isIncome: true },
    ],
    total: 1,
    currency: 'EUR',
    locale: 'es-ES',
    startDate: '2026-03-01',
    endDate: '2026-03-31',
    accountFilter: 'account-1',
    categoryFilter: 'all',
    searchText: '',
    uncategorizedOnly: false,
    sortKey: 'date',
    sortAscending: false,
    filterKey: 'march',
    accountScopeLabel: 'Solo cuenta de prueba',
    onSort: vi.fn(),
    onUpdated: vi.fn(),
    confirm: vi.fn(async () => true),
    ...overrides,
  };
}

it('requires a new review after editing and saves large amounts without rounding', async () => {
  let respond!: (result: Response) => void;
  const fetcher = vi.fn<typeof fetch>(
    () => new Promise<Response>((resolve) => { respond = resolve; }),
  );
  vi.stubGlobal('fetch', fetcher);
  const manager = props();
  render(createElement(MovementManager, manager));
  await edit().click();
  await reviewEdit().click();
  await expect.element(page.getByText('No hay cambios que guardar.')).toBeVisible();
  const amount = page.getByRole('textbox', { name: /Importe \(unidades principales\)/ });
  await amount.fill('-90071992547409,91');
  await reviewEdit().click();
  await expect.element(page.getByRole('heading', { name: 'Previsualización — todavía sin guardar' })).toHaveFocus();
  await expect.element(page.getByText(/90\.071\.992\.547\.409,91/)).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
  const notes = page.getByRole('textbox', { name: 'Notas' });
  await notes.fill('Nota de prueba');
  await expect.element(confirmEdit()).not.toBeInTheDocument();
  await reviewEdit().click();
  await confirmEdit().click();
  await expect.element(amount).toBeDisabled();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[0]).toBe('/api/v1/transactions/expense-1');
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).changes).toEqual({
    amount: -Number.MAX_SAFE_INTEGER,
    notes: 'Nota de prueba',
  });
  respond(Response.json({ data: { transactionId: 'expense-1', updatedFields: ['amount', 'notes'], persisted: true } }));
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
  await expect.element(edit()).toHaveFocus();
  expect(manager.onUpdated).toHaveBeenCalledOnce();
});

it('warns about a partial transfer update and never retries the write by itself', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({ data: { transactionId: transfer.id, partial: true, persisted: false } }),
  );
  vi.stubGlobal('fetch', fetcher);
  const manager = props({ transactions: [transfer] });
  render(createElement(MovementManager, manager));
  await edit().click();
  const amount = page.getByRole('textbox', { name: /Importe \(unidades principales\)/ });
  await amount.fill('12');
  await reviewEdit().click();
  await expect.element(page.getByText(/No se puede invertir la dirección/)).toBeVisible();
  await amount.fill('-12');
  await page.getByLabelText('Fecha', { exact: true }).fill('2026-03-05');
  await page.getByRole('checkbox', { name: /Sincronizar también la fecha/ }).click();
  await reviewEdit().click();
  await expect.element(page.getByText('La nueva fecha se aplicará a ambas cuentas.')).toBeVisible();
  await confirmEdit().click();
  await expect.element(page.getByText(/Se ha confirmado una parte de la transferencia/)).toBeVisible();
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
    syncTransferDate: true,
    changes: { amount: -1200, date: '2026-03-05' },
  });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(manager.onUpdated).toHaveBeenCalledOnce();
});

it('rejects a stale category preview and leaves only pending rows selected after a partial write', async () => {
  const fetcher = vi.fn<typeof fetch>();
  const baseline = [expense, secondExpense].map(({ id }) => ({ transactionId: id, expectedCategoryId: 'food' }));
  fetcher.mockResolvedValueOnce(Response.json({ data: { changes: 2, baseline: baseline.slice(1) } }));
  fetcher.mockResolvedValueOnce(Response.json({ data: { changes: 2, baseline } }));
  fetcher.mockResolvedValueOnce(Response.json({
    data: { requested: 2, applied: 1, changes: 1, appliedTransactionIds: [expense.id], partial: true, persisted: true },
  }));
  vi.stubGlobal('fetch', fetcher);
  const manager = props({ transactions: [expense, secondExpense], total: 2 });
  render(createElement(MovementManager, manager));
  await page.getByRole('checkbox', { name: 'Seleccionar todos los gastos ordinarios de esta página' }).click();
  await page.getByRole('combobox', { name: 'Nueva categoría' }).selectOptions('home');
  const review = page.getByRole('button', { name: 'Revisar cambio' });
  const confirm = page.getByRole('button', { name: 'Confirmar cambio' });
  await review.click();
  await expect.element(page.getByText(/no devolvió una referencia de categoría verificable/)).toBeVisible();
  await expect.element(confirm).toBeDisabled();
  await review.click();
  await confirm.click();
  await expect.element(page.getByText(/Resultado parcial: 1 de 2/)).toBeVisible();
  await expect.element(page.getByText('1 gasto seleccionado de esta página')).toBeVisible();
  await expect.element(confirm).toBeDisabled();
  expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body))).toMatchObject({
    commit: true,
    transactions: baseline.map((item) => ({ ...item, categoryId: 'home' })),
  });
  expect(manager.onUpdated).toHaveBeenCalledWith(expect.stringContaining('Resultado parcial'), false);
});

it('cancels a stale export when the account filter changes and exports only the new preview', async () => {
  let respond!: (result: Response) => void;
  const fetcher = vi.fn<typeof fetch>();
  fetcher.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
  fetcher.mockResolvedValueOnce(Response.json({ data: [secondExpense] }));
  vi.stubGlobal('fetch', fetcher);
  const createFile = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const manager = props();
  render(createElement(MovementManager, manager));
  await prepareExport().click();
  render(createElement(MovementManager, { ...manager, filterKey: 'other', searchText: 'segundo' }));
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  respond(Response.json({ data: [expense] }));
  await prepareExport().click();
  await expect.element(page.getByText('segundo', { exact: true })).toBeVisible();
  expect(createFile).not.toHaveBeenCalled();
  expect(String(fetcher.mock.calls[1]?.[0])).toContain('search=segundo');
  await page.getByRole('button', { name: 'Descargar JSON', exact: true }).click();
  expect(createFile).toHaveBeenCalledOnce();
  const file = createFile.mock.calls[0]?.[0];
  if (!(file instanceof Blob)) throw new TypeError('Expected a local Blob download');
  expect(JSON.parse(await file.text())).toMatchObject({
    recordCount: 1,
    filters: { accountId: 'account-1', search: 'segundo' },
    transactions: [{ id: secondExpense.id, amountMinor: secondExpense.amount, nativeCurrency: 'EUR' }],
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('keeps focus in the confirmation dialog and restores it after Escape and confirmation', async () => {
  const result = vi.fn();
  function Action() {
    const { confirm } = useConfirm();
    return createElement('button', {
      onClick: () => { void confirm('Aplicar cambios', 'Revisa el alcance', 'Aplicar').then(result); },
    }, 'Revisar cambios');
  }
  render(createElement(ConfirmDialogProvider, { children: createElement(Action) }));
  const trigger = page.getByRole('button', { name: 'Revisar cambios' });
  await trigger.click();
  await expect.element(page.getByRole('alertdialog', { name: 'Aplicar cambios' })).toBeVisible();
  const cancel = page.getByRole('button', { name: 'Cancelar' });
  const apply = page.getByRole('button', { name: 'Aplicar', exact: true });
  await expect.element(cancel).toHaveFocus();
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
  await expect.element(apply).toHaveFocus();
  await userEvent.keyboard('{Escape}');
  await expect.element(trigger).toHaveFocus();
  expect(result).toHaveBeenNthCalledWith(1, false);
  await trigger.click();
  await apply.click();
  await expect.element(trigger).toHaveFocus();
  expect(result).toHaveBeenNthCalledWith(2, true);
});
