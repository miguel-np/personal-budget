import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PersonalSharing, SelectionReview } from '../src/PersonalSharing.js';
import { SharingStatus } from '../src/SharingStatus.js';
import { ExternalGuidance } from '../src/AssistantExternalGuidance.js';

it('keeps personal sharing opt-in and does not render private names by default', () => {
  const html = renderToStaticMarkup(
    createElement(PersonalSharing, {
      accounts: [{ id: 'secret-id', name: 'secret-name' }],
      model: 'demo',
      destination: 'Destino',
      provider: 'openai',
    }),
  );
  expect(html).toContain('Revisar en local');
  expect(html).not.toContain('secret');
  expect(html).not.toContain('Autorizar y enviar');
  expect(renderToStaticMarkup(createElement(SharingStatus))).toContain('Privacidad y actividad');
});

it('displays the exact destination and escaped text without exposing the authorization', () => {
  const html = renderToStaticMarkup(
    createElement(SelectionReview, {
      review: {
        confirmationId: 'token-demo',
        input: '<img src=x>',
        destination: 'provider.test',
        instructions: 'Fixed',
        total: 25,
        delivered: 10,
      },
      model: 'test-model',
      onSend: () => undefined,
      onDiscard: () => undefined,
    }),
  );
  expect(html).toContain('10 de 25');
  expect(html).toContain('provider.test');
  expect(html).toContain('&lt;img src=x&gt;');
  expect(html).not.toContain('token-demo');
});

it.each(['OpenAI', 'otro.test'])('keeps public confirmation separate for %s', (destination) => {
  const html = renderToStaticMarkup(
    createElement(ExternalGuidance, {
      destination,
      model: 'test-model',
      question: 'Pregunta',
      confirmed: false,
      status: null,
      onConfirm: () => undefined,
    }),
  );
  expect(html).toContain('público o sintético');
  expect(html).not.toContain('checked=""');
});
