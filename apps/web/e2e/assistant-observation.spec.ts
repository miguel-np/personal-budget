import { expect, test } from '@playwright/test';

const capability = 'streaming';
const providerId = 'custom-test';
const capabilities = { textGeneration: true, streaming: true, structuredOutput: false, toolCalling: false };
const advanced = { streaming: 'operator-declared', structuredOutput: 'unknown', toolCalling: 'unknown' };
const capabilitySupport = { streaming: 'supported', structuredOutput: 'unverified', toolCalling: 'unverified' };
const observation = () => {
  const verifiedAt = Date.now() - 1000;
  return { capability, verifiedAt, expiresAt: verifiedAt + 3_600_000 };
};

for (const outcome of ['failure', 'success', 'malformed', 'expiry'] as const) {
  test(`retains a model's ${outcome} observation across model changes until a real status refresh`, async ({ page }) => {
    let statusReads = 0;
    const calls: unknown[] = [];
    const otherPosts: string[] = [];
    const successful = outcome === 'success' || outcome === 'expiry';
    const initialObserved = !successful;
    const mobile = outcome === 'failure' || outcome === 'expiry';
    await page.setViewportSize({ width: mobile ? 320 : 1280, height: 900 });
    await page.emulateMedia({ colorScheme: mobile ? 'dark' : 'light', reducedMotion: 'reduce' });
    if (outcome === 'expiry') await page.clock.install();
    const observed = /Streaming observado en una respuesta válida/;
    const declared = /Streaming con soporte declarado, sin comprobar aquí/;
    await page.route('**/api/v1/assistant/**', route => {
      if (route.request().method() === 'POST') {
        otherPosts.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    await page.route('**/api/v1/assistant/status', route => {
      statusReads++;
      const models = ['a', 'b'].map(id => ({
        id, status: 'configured', capabilities, capabilitySupport,
        evidence: { schemaVersion: 1, observation: 'none', advanced },
        observations: initialObserved && statusReads === 1 && id === 'a' ? [observation()] : [],
      }));
      return route.fulfill({ json: { providers: [
        { id: providerId, label: 'Test', configured: true, status: 'configured', capabilities, models },
        { id: 'ollama', label: 'Ollama local', status: 'model_missing', configured: true, capabilities,
          models: [{ id: 'local', status: 'model_missing', capabilities, capabilitySupport }] },
      ] } });
    });
    await page.route('**/api/v1/assistant/check-capability', route => {
      calls.push(route.request().postDataJSON());
      if (outcome === 'failure') return route.fulfill({ status: 422, json: { error: { message: 'Comprobación fallida' } } });
      const value = observation();
      return route.fulfill({ json: { observation: outcome === 'malformed' ? { ...value, expiresAt: value.verifiedAt + 1000 } : value } });
    });
    await page.goto('/assistant');
    await expect(page.locator('html')).toHaveAttribute('data-theme', mobile ? 'dark' : 'light');
    const composer = page.locator('.assistant-composer');
    const provider = composer.getByLabel('Proveedor de IA');
    const model = composer.locator('select').nth(1);
    const question = composer.getByRole('textbox', { name: 'Pregunta', exact: true });
    const details = composer.locator('.assistant-model-details').filter({ has: page.getByText('Capacidades del modelo', { exact: true }) });
    async function openDetails() {
      if (!(await details.evaluate(element => (element as HTMLDetailsElement).open))) {
        await details.getByText('Capacidades del modelo', { exact: true }).press('Enter');
      }
    }
    await provider.selectOption(providerId);
    await model.selectOption('a');
    await question.fill('Texto local sintético');
    await openDetails();
    await expect(details.getByText(initialObserved ? observed : declared)).toBeVisible();
    await details.getByRole('button', { name: 'Enviar prueba de streaming' }).press('Enter');
    await expect(details.getByRole('status')).toContainText(successful ? 'Comprobación correcta' : 'No se pudo comprobar');
    await expect(details.getByText(successful ? observed : declared)).toBeVisible();
    await model.selectOption('b');
    await openDetails();
    await expect(details.getByText(declared)).toBeVisible();
    await model.selectOption('a');
    await openDetails();
    await expect(details.getByText(successful ? observed : declared)).toBeVisible();
    await expect(question).toHaveValue('Texto local sintético');
    expect(statusReads).toBe(1);
    expect(calls).toEqual([{ provider: providerId, model: 'a', capability, confirmed: true }]);

    if (outcome === 'expiry') {
      await page.clock.fastForward(3_600_000);
      await expect(details.getByText(declared)).toBeVisible();
      await model.selectOption('b');
      await model.selectOption('a');
      await openDetails();
      await expect(details.getByText(declared)).toBeVisible();
      expect(statusReads).toBe(1);
      expect(calls).toHaveLength(1);
    }
    await provider.selectOption('ollama');
    await model.selectOption('local');
    await composer.getByRole('button', { name: 'Volver a comprobar Ollama' }).press('Enter');
    await expect.poll(() => statusReads).toBe(2);
    await provider.selectOption(providerId);
    await model.selectOption('a');
    await openDetails();
    await expect(details.getByText(declared)).toBeVisible();
    await expect(question).toHaveValue('Texto local sintético');
    expect(calls).toHaveLength(1);
    expect(otherPosts).toEqual([]);
  });
}
