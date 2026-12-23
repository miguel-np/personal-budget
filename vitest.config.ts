import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      { find: '@personal-budget/app-config/local-access', replacement: fileURLToPath(new URL('./packages/app-config/src/local-access.ts', import.meta.url)) },
      { find: '@personal-budget/app-config', replacement: fileURLToPath(new URL('./packages/app-config/src/index.ts', import.meta.url)) },
      { find: '@personal-budget/finance-core', replacement: fileURLToPath(new URL('./packages/finance-core/src/index.ts', import.meta.url)) },
      { find: '@personal-budget/statement-import', replacement: fileURLToPath(new URL('./packages/statement-import/src/index.ts', import.meta.url)) },
      { find: '@personal-budget/actual-adapter', replacement: fileURLToPath(new URL('./services/actual-adapter/src/index.ts', import.meta.url)) },
    ],
  },
  test: {
    include: ['**/tests/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.browser.test.ts'],
    environment: 'node',
    clearMocks: true,
    restoreMocks: true,
    mockReset: true,
    coverage: {
      provider: 'v8',
      include: [
        'packages/app-config/src/**/*.ts',
        'packages/finance-core/src/**/*.ts',
        'packages/statement-import/src/**/*.ts',
        'services/actual-adapter/src/**/*.ts',
        'services/api/src/**/*.ts',
        'services/mcp/server.mjs',
        'services/mcp/external*.ts',
        'services/mcp/runtime-config.mjs',
        'services/mcp/tool-definitions.mjs',
        'services/mcp/tool-executors.mjs',
        'services/mcp/api-reader.mjs',
        'services/mcp/finding-fields.mjs',
        'services/mcp/field-permissions.mjs',
        'apps/web/src/csv-import.ts',
        'apps/web/src/export-utils.ts',
        'apps/web/src/debt-planner-export.ts',
        'apps/web/src/finance-format.ts',
        'apps/web/src/financial-signals.ts',
        'apps/web/src/ofx-import.ts',
        'scripts/runtime-checks.ts',
        'scripts/dev-supervisor.mjs',
      ],
      exclude: ['**/index.ts', '**/main.ts'],
      reporter: ['text', 'text-summary', 'lcov', 'html', 'json-summary'],
      thresholds: {
        statements: 80,
        branches: 75,
        functions: 80,
        lines: 80,
        'services/mcp/**': { branches: 75 },
      },
    },
  },
});
