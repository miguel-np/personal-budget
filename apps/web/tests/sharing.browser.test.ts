import { createElement, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { ExternalGuidance } from '../src/AssistantExternalGuidance.js';
import { PersonalSharing } from '../src/PersonalSharing.js';
import { SharingStatus } from '../src/SharingStatus.js';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

const question = () => page.getByRole('textbox', { name: 'Texto de la consulta personal' });
const reviewButton = () => page.getByRole('button', { name: 'Revisar en local' });
const authorize = () => page.getByRole('button', { name: 'Autorizar y enviar una vez' });
const panelTitle = 'Compartir mis datos con Destino';
const sharingUrl = '/api/v1/assistant/sharing';
const discardUrl = sharingUrl + '/discard';
const statusTitle = 'Privacidad y actividad de IA y MCP';

function showSharing() {
  flushSync(() =>
    root.render(
      createElement(PersonalSharing, {
        accounts: [{ id: 'account-1', name: 'Cuenta de prueba' }],
        destination: 'Destino',
        provider: 'openai',
        model: 'modelo-demo',
      }),
    ),
  );
}

function preview(confirmationId: string, input = '<img src=x>', total = 0, delivered = 0) {
  return Response.json({
    confirmationId,
    destination: 'https://provider.test/v1/responses',
    instructions: 'Instrucciones del sistema de prueba',
    input,
    total,
    delivered,
  });
}

function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

it('shows the request and its destination before authorizing a paginated selection', async () => {
  const fetcher = vi.fn<typeof fetch>();
  fetcher.mockResolvedValueOnce(preview('demo-authorization', undefined, 26, 2));
  fetcher.mockResolvedValueOnce(Response.json({ answer: 'Respuesta visible' }));
  fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);

  showSharing();
  expect(container.querySelector('details')?.open).toBe(false);
  await page.getByText(panelTitle, { exact: true }).click();
  await page.getByRole('combobox', { name: 'Datos que quieres compartir' }).selectOptions('reduced');
  await page.getByRole('checkbox', { name: 'Cuenta de prueba' }).click();
  await page.getByRole('spinbutton', { name: 'Primer movimiento' }).fill('3');
  await page.getByRole('spinbutton', { name: 'Cantidad máxima' }).fill('2');
  await question().fill('Compara dos movimientos');
  await expect.element(authorize()).not.toBeInTheDocument();
  await reviewButton().click();

  await expect.element(page.getByRole('heading', { name: 'Revisa el envío a https://provider.test/v1/responses' })).toBeVisible();
  await expect.element(page.getByText('Modelo modelo-demo · 2 de 26 movimientos incluidos.')).toBeVisible();
  await expect.element(page.getByLabelText('Mensaje completo')).toHaveTextContent('<img src=x>');
  expect(container.querySelector('img')).toBeNull();
  await page.getByText('Instrucciones del sistema', { exact: true }).click();
  await expect.element(page.getByText('Instrucciones del sistema de prueba')).toBeVisible();

  const selection = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
  expect(fetcher.mock.calls[0]?.[0]).toBe(sharingUrl);
  expect(selection).toMatchObject({
    model: 'modelo-demo',
    mode: 'reduced',
    accountIds: ['account-1'],
    fields: [],
    offset: 2,
    limit: 2,
  });
  expect(selection).not.toHaveProperty('confirmed');
  expect(fetcher).toHaveBeenCalledOnce();
  await authorize().click();
  await expect.element(page.getByText('Respuesta visible', { exact: true })).toBeVisible();
  expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
    ...selection,
    confirmed: true,
    confirmationId: 'demo-authorization',
  });
});

it('discards the authorization on cancellation and ignores a late answer', async () => {
  const pending = pendingResponse();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(preview('demo-authorization'));
  fetcher.mockReturnValueOnce(pending.promise);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);

  showSharing();
  await page.getByText(panelTitle, { exact: true }).click();
  await question().fill('Consulta de prueba');
  await reviewButton().click();
  await authorize().click();
  await expect.element(page.getByRole('status')).toHaveTextContent('Enviando la consulta…');
  await expect.element(question()).toBeDisabled();
  await page.getByRole('button', { name: 'Cancelar operación' }).click();
  await expect.element(page.getByRole('alert')).toHaveTextContent(
    'Consulta interrumpida. El proveedor puede haber recibido los datos.',
  );
  expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  await vi.waitFor(() => expect(fetcher.mock.calls[2]?.[0]).toBe(discardUrl));
  expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body))).toEqual({ confirmationId: 'demo-authorization' });
  pending.resolve(Response.json({ answer: 'Respuesta tardía' }));
  await pending.promise;
  await expect.element(reviewButton()).toBeEnabled();
  await expect.element(page.getByText('Respuesta tardía')).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('shows expired authorization errors and requires a fresh review', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(preview('expired'));
  fetcher.mockResolvedValueOnce(Response.json({ error: 'La autorización caducó' }, { status: 409 }));
  fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
  fetcher.mockResolvedValueOnce(preview('fresh'));
  fetcher.mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);

  showSharing();
  await page.getByText(panelTitle, { exact: true }).click();
  await question().fill('Consulta de prueba');
  await reviewButton().click();
  await authorize().click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('La autorización caducó');
  await expect.element(authorize()).not.toBeInTheDocument();
  await reviewButton().click();
  await expect.element(authorize()).toBeVisible();
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
});

it('shows a recoverable status error and reports the active fields of each MCP client', async () => {
  const fetcher = vi.fn<typeof fetch>();
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  fetcher.mockResolvedValueOnce(
    Response.json({
      recent: [{ at: '2026-01-01T10:00:00Z', action: 'Selección personal', provider: 'openai', status: 200 }],
      profiles: [
        {
          alias: 'escritorio',
          permissions: ['get_recurring_candidates', 'get_net_worth_summary'],
          fields: { get_recurring_candidates: ['candidates.occurrenceCount'] },
          last: { at: '2026-01-01T10:00:00Z', tool: 'get_recurring_candidates', result: 'ok' },
        },
        { alias: 'sin-herramientas', permissions: [], fields: {}, last: null },
        { alias: 'perfil-danado', invalid: true },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetcher);

  flushSync(() => root.render(createElement(SharingStatus)));
  expect(fetcher).not.toHaveBeenCalled();
  await page.getByText(statusTitle, { exact: true }).click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('No se pudo leer la actividad local.');
  await page.getByRole('button', { name: 'Actualizar actividad' }).click();
  await expect.element(page.getByText(/Selección personal · openai · HTTP 200/)).toBeVisible();
  await expect.element(page.getByText('get_recurring_candidates · candidates.occurrenceCount')).toBeVisible();
  await expect.element(page.getByText('get_net_worth_summary · Todos los campos de la herramienta')).toBeVisible();
  await expect.element(page.getByText(/Última llamada.*get_recurring_candidates · ok/)).toBeVisible();
  await expect.element(page.getByText('Sin permisos financieros.')).toBeVisible();
  await expect.element(page.getByText('Perfil ilegible.')).toBeVisible();
  await expect.element(page.getByText('npm run mcp:clients -- revoke escritorio')).toBeVisible();
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
});

it('keeps the previous status request from replacing a newer response', async () => {
  const pending = pendingResponse();
  const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(pending.promise);
  fetcher.mockResolvedValueOnce(Response.json({ recent: [], profiles: [] }));
  vi.stubGlobal('fetch', fetcher);

  flushSync(() => root.render(createElement(SharingStatus)));
  await page.getByText(statusTitle, { exact: true }).click();
  await expect.element(page.getByRole('status')).toHaveTextContent('Cargando actividad local…');
  await page.getByRole('button', { name: 'Actualizar actividad' }).click();
  await expect.element(page.getByText('Sin perfiles gestionados activos.')).toBeVisible();

  pending.resolve(Response.json({ recent: [], profiles: null }));
  await pending.promise;
  await expect.element(page.getByText('Sin perfiles gestionados activos.')).toBeVisible();
  await expect.element(page.getByText('No se pudieron leer los perfiles.')).not.toBeInTheDocument();
});

it('requires a separate confirmation for the public question', async () => {
  function PublicQuestion() {
    const [confirmed, setConfirmed] = useState(false);
    return createElement(ExternalGuidance, {
      destination: 'Destino',
      model: 'modelo-demo',
      effort: 'low',
      question: ' ¿Qué es un presupuesto? ',
      confirmed,
      status: { openAiRequestLimitPerMinute: 4, openAiMaxConcurrentRequests: 1 },
      onConfirm: setConfirmed,
    });
  }
  flushSync(() => root.render(createElement(PublicQuestion)));
  const confirm = page.getByRole('checkbox', { name: /este texto es público o sintético/ });
  await expect.element(confirm).not.toBeChecked();
  await expect.element(page.getByText('¿Qué es un presupuesto?', { exact: true })).toBeVisible();
  await confirm.click();
  await expect.element(confirm).toBeChecked();
  await page.getByText('Límites de consulta', { exact: true }).click();
  await expect.element(page.getByText(/4 consultas por minuto y 1 simultáneas/)).toBeVisible();
});
