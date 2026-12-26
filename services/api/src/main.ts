import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActualBudgetAdapter, createActualApiContract } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from './budget-context.js';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { nodeRuntimeFailure } from './node-runtime.js';
import { safeStartupFailure } from './startup-diagnostics.js';
import { resolveRuntimeLaunch } from './runtime-launch.js';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(moduleDirectory, '../../..');

async function main(): Promise<void> {
  const blocked = nodeRuntimeFailure(process.versions.node);
  if (blocked) {
    process.stderr.write(blocked + '\n');
    process.exitCode = 1;
    return;
  }
  const launch = await resolveRuntimeLaunch(process.env, repositoryRoot);
  const parsedConfig = loadConfig(launch.environment);
  const configPaths = {
    ...parsedConfig,
    actualDataDir: isAbsolute(parsedConfig.appStateDir ?? parsedConfig.actualDataDir) ? (parsedConfig.appStateDir ?? parsedConfig.actualDataDir) : resolve(repositoryRoot, parsedConfig.appStateDir ?? parsedConfig.actualDataDir),
    appStateDir: isAbsolute(parsedConfig.appStateDir ?? parsedConfig.actualDataDir) ? (parsedConfig.appStateDir ?? parsedConfig.actualDataDir) : resolve(repositoryRoot, parsedConfig.appStateDir ?? parsedConfig.actualDataDir),
    actualCacheDir: isAbsolute(parsedConfig.actualCacheDir ?? './.local/actual-api') ? (parsedConfig.actualCacheDir ?? './.local/actual-api') : resolve(repositoryRoot, parsedConfig.actualCacheDir ?? './.local/actual-api'),
  };
  const budgetContext = new BudgetContextManager({
    serverURL: configPaths.actualServerURL,
    cacheDirectory: configPaths.actualCacheDir,
    stateDirectory: configPaths.appStateDir,
    legacyStateDirectory: configPaths.actualCacheDir,
    ...(configPaths.actualServerPassword ? { password: configPaths.actualServerPassword } : {}),
    ...(configPaths.actualBudgetId ? { initialBudgetId: configPaths.actualBudgetId } : {}),
    createAdapter: (budgetId, cacheDirectory = configPaths.actualCacheDir) => new ActualBudgetAdapter({
      serverURL: configPaths.actualServerURL,
      dataDir: cacheDirectory,
      ...(budgetId ? { budgetId } : {}),
      ...(configPaths.actualServerPassword ? { password: configPaths.actualServerPassword } : {}),
    }, createActualApiContract()),
  });
  await budgetContext.initialize();
  const config = Object.create(configPaths, {
    actualDataDir: { enumerable: true, get: () => budgetContext.getStateDirectory() },
  }) as typeof configPaths;
  const repository = budgetContext.repository;
  const app = await buildApp({
    repository,
    config,
    budgetContext,
    ...(launch.backupInventory ? { backupInventory: launch.backupInventory } : {}),
    activeBudgetMetadata: async () => {
      await budgetContext.refreshBudgets();
      return budgetContext.getSetupInfo();
    },
  });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Stopping local API.');
    try {
      await app.close();
      await budgetContext.close();
      process.exitCode = 0;
    } catch {
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });

  await app.listen({ host: config.host, port: config.port });
  app.log.info({ host: config.host, port: config.port }, 'Local API is listening.');
}

main().catch((error: unknown) => {
  process.stderr.write('personal-budget API failed to start; ' + safeStartupFailure(error) + '. Verify local configuration.\n');
  process.exitCode = 1;
});
