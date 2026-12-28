import { isAbsolute, resolve,join } from 'node:path';
import { ActualBudgetAdapter, createActualApiContract } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from './budget-context.js';
import { buildApp, type TrustedApiRuntime } from './app.js';
import { loadConfig } from './config.js';
import { resolveRuntimeLaunch,resolveRestoredRuntimeLaunch,resolveRestoredPolicyRuntimeLaunch } from './runtime-launch.js';

/** Shared, internal API construction. No server listens until the caller does so. */
export async function createLocalApiRuntime(
  repositoryRoot: string,
  environment: NodeJS.ProcessEnv,
  trustedRuntime?: TrustedApiRuntime,
) {
  const launch = await resolveRuntimeLaunch(environment, repositoryRoot);
  return createRuntimeFromLaunch(repositoryRoot,launch,trustedRuntime);
}
export async function createRestoredLocalApiRuntime(repositoryRoot:string,environment:NodeJS.ProcessEnv,trustedRuntime:TrustedApiRuntime,permit:unknown){
  const launch=await resolveRestoredRuntimeLaunch(environment,repositoryRoot,permit);return createRuntimeFromLaunch(repositoryRoot,launch,trustedRuntime,{permit});
}
export async function createRestoredPolicyLocalApiRuntime(repositoryRoot:string,environment:NodeJS.ProcessEnv,trustedRuntime:TrustedApiRuntime,permit:unknown){
  const launch=await resolveRestoredPolicyRuntimeLaunch(environment,repositoryRoot,permit);return createRuntimeFromLaunch(repositoryRoot,launch,trustedRuntime);
}
function resolveConfigPaths(repositoryRoot:string,parsedConfig:ReturnType<typeof loadConfig>){
  return {
    ...parsedConfig,
    actualDataDir: isAbsolute(parsedConfig.appStateDir ?? parsedConfig.actualDataDir) ? (parsedConfig.appStateDir ?? parsedConfig.actualDataDir) : resolve(repositoryRoot, parsedConfig.appStateDir ?? parsedConfig.actualDataDir),
    appStateDir: isAbsolute(parsedConfig.appStateDir ?? parsedConfig.actualDataDir) ? (parsedConfig.appStateDir ?? parsedConfig.actualDataDir) : resolve(repositoryRoot, parsedConfig.appStateDir ?? parsedConfig.actualDataDir),
    actualCacheDir: isAbsolute(parsedConfig.actualCacheDir ?? './.local/actual-api') ? (parsedConfig.actualCacheDir ?? './.local/actual-api') : resolve(repositoryRoot, parsedConfig.actualCacheDir ?? './.local/actual-api'),
  };
}
async function createRuntimeFromLaunch(repositoryRoot:string,launch:Awaited<ReturnType<typeof resolveRuntimeLaunch>>,trustedRuntime?:TrustedApiRuntime,restored?:{permit:unknown}){
  if (trustedRuntime && (!launch.backupInventory || !trustedRuntime.serverFactory)) {
    throw new Error('Owned API transport requires a verified approved launcher.');
  }
  const parsedConfig = loadConfig(launch.environment);
  const configPaths=resolveConfigPaths(repositoryRoot,parsedConfig);
  const splitCache=Boolean(restored||launch.restoredCachePolicy),sdkCache=splitCache?join(configPaths.actualCacheDir,'sdk-cache-v1'):configPaths.actualCacheDir;
  const budgetContext = new BudgetContextManager({
    serverURL: configPaths.actualServerURL,
    cacheDirectory: sdkCache,
    ...(launch.restoredCachePolicy?{explicitSelectionOnly:true}:{}),
    stateDirectory: configPaths.appStateDir,
    legacyStateDirectory: configPaths.actualCacheDir,
    ...(configPaths.actualServerPassword ? { password: configPaths.actualServerPassword } : {}),
    ...(configPaths.actualBudgetId ? { initialBudgetId: configPaths.actualBudgetId } : {}),
    createAdapter: (budgetId, cacheDirectory = sdkCache) => new ActualBudgetAdapter({
      serverURL: configPaths.actualServerURL,
      dataDir: cacheDirectory,
      ...(budgetId ? { budgetId } : {}),
      ...(configPaths.actualServerPassword ? { password: configPaths.actualServerPassword } : {}),
    }, createActualApiContract()),
  });
  try{
  const restoredReadiness=restored?await budgetContext.prepareRestoredSdkStartup(restored.permit):undefined;
  if(!restored)await budgetContext.initialize();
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
  return { app, config, budgetContext, close,...(restoredReadiness?{restoredReadiness}:{}) };
  }catch(error){if(restored)await budgetContext.close();throw error;}
}
