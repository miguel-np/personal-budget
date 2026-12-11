import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '../../tests/e2e',
  testMatch: 'statement-inbox.spec.ts',
  workers: 1,
  outputDir: '/tmp/personal-budget-inbox-playwright-' + process.pid,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
});
