import type { FastifyInstance } from 'fastify';
import type { AppDependencies } from './app.js';
import type { MovementContext } from './movement-context.js';
import { BackupCreation } from './backup-creation.js';
import { BackupRestoration, OwnedBackupRestoration } from './backup-restoration.js';
import { registerBackupInventoryRoute } from './backup-inventory-route.js';
import { registerBackupCreationRoutes } from './backup-creation-routes.js';
import { registerBackupRestorationRoutes } from './backup-restoration-routes.js';

export async function registerBackupMaintenanceRoutes(app:FastifyInstance,dependencies:AppDependencies,movementContext:MovementContext):Promise<void>{
  dependencies.trustedRuntime?.onMovementContext?.(movementContext);
  const activeBudgetReady = async () => movementContext() !== null && Boolean(dependencies.budgetContext) && !await dependencies.budgetContext!.firstBudgetCreationPending();
  const creation = dependencies.trustedRuntime?.backupCreation && dependencies.backupInventory ? new BackupCreation(
    dependencies.trustedRuntime.backupCreation, async () => await activeBudgetReady() ?
      { key: dependencies.budgetContext!.getActiveBudgetKey(), movementContext: movementContext() } : null,
  ) : undefined;
  const ownedRestore = dependencies.trustedRuntime?.ownedBackupRestoration;
  const syntheticRestore = dependencies.trustedRuntime?.syntheticBackupRestoration;
  if (ownedRestore && (!creation || syntheticRestore)) throw Error('Exact owned restore runtime unavailable.');
  const restoration = ownedRestore && creation ? new OwnedBackupRestoration(creation, ownedRestore) :
    process.env.NODE_ENV === 'test' && creation && syntheticRestore ? new BackupRestoration(creation, syntheticRestore) : undefined;
  await registerBackupInventoryRoute(app, dependencies.backupInventory, activeBudgetReady, creation, restoration);
  if (creation) await registerBackupCreationRoutes(app, creation);
  if (restoration) await registerBackupRestorationRoutes(app, restoration);
}
