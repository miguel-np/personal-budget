import { isAbsolute, resolve } from 'node:path';
import { ActualBudgetAdapter, createActualApiContract } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from './budget-context.js';
import { buildApp, type TrustedApiRuntime } from './app.js';
import { loadConfig } from './config.js';
import { resolveRuntimeLaunch } from './runtime-launch.js';

/** Shared, internal API construction. No server listens until the caller does so. */
export async function createLocalApiRuntime(
  repositoryRoot: string,
  environment: NodeJS.ProcessEnv,
  trustedRuntime?: TrustedApiRuntime,
) {
  const launch = await resolveRuntimeLaunch(environment, repositoryRoot);
  if (trustedRuntime && (!launch.backupInventory || !trustedRuntime.serverFactory)) {
    throw new Error('Owned API transport requires a verified approved launcher.');
  }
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
    ...(trustedRuntime ? { trustedRuntime } : {}),
    activeBudgetMetadata: async () => {
      await budgetContext.refreshBudgets();
      return budgetContext.getSetupInfo();
    },
  });

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    // The app onClose hook drains and closes the statement inbox before the
    // SDK context (including its serialized context queue) can be released.
    closing ??= app.close().then(() => budgetContext.close());
    return closing;
  };
  return { app, config, budgetContext, close };
}
