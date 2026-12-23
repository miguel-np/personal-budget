import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

const chromiumPath = process.env.PERSONAL_BUDGET_CHROMIUM_PATH;

// Keep TSX coverage visible independently of the domain and server thresholds.
export default defineConfig({
  test: {
    include: ['apps/web/tests/**/*.browser.test.ts'],
    attachmentsDir: 'test-results/vitest',
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: chromiumPath ? { executablePath: chromiumPath } : {},
      }),
      instances: [{ browser: 'chromium' }],
    },
    coverage: {
      provider: 'v8',
      include: ['apps/web/src/**/*.tsx'],
      reportsDirectory: 'coverage/react',
      reporter: ['text-summary', 'html', 'json-summary'],
    },
  },
});
