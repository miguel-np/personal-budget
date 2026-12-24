import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FeedbackMessage, type FeedbackTone } from '../src/AsyncStates.js';

describe('shared feedback tone', () => {
  for (const tone of ['success', 'error', 'warning', 'info'] as const satisfies readonly FeedbackTone[]) {
    it('keeps the explicit ' + tone + ' tone distinct and preserves the announcement role', () => {
      const html = renderToStaticMarkup(createElement(FeedbackMessage, { tone, title: 'Mensaje', children: 'Detalle' }));
      expect(html).toContain('class="form-alert ' + tone + '"');
      expect(html).toContain('role="' + (tone === 'error' ? 'alert' : 'status') + '"');
      expect(html).toContain('aria-atomic="true"');
      expect(html).toContain('Detalle');
    });
  }
});
