import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'financial-decision.spec.ts',
  workers: 1,
  outputDir: '/tmp/personal-budget-decision-playwright-' + process.pid,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
});
