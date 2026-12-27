import type { FastifyInstance } from 'fastify';
import type { BackupRestoration } from './backup-restoration.js';
import type { BackupCreation } from './backup-creation.js';
import { BackupArchiveSelectionSchema, type BackupArchiveSelection } from './backup-archive-selection.js';
import { MovementContextSchema } from './movement-context.js';
import { z } from 'zod';
import { unavailableBackupInventory, type BackupInventoryReader, type BackupInventory } from './backup-inventory.js';

const DeleteRequest = BackupArchiveSelectionSchema.extend({ confirmed: z.literal(true), expectedMovementContext: MovementContextSchema });

function creationKey(data:BackupInventory):'existing'|'will_create'|null{
  if(data.key==='present_structurally')return 'existing';
  return data.key==='missing'&&data.complete&&data.totalRecognized===0&&data.otherCandidateCount===0?'will_create':null;
}

export async function registerBackupInventoryRoute(app: FastifyInstance, reader: BackupInventoryReader | undefined, active: () => Promise<boolean>,
  creation?: BackupCreation, remove?: (selection: BackupArchiveSelection) => Promise<boolean>, movementContext?: () => string | null,
  restoreEnabled = false, restoration?: BackupRestoration): Promise<void> {
  app.get('/api/v1/backups/status', {
    onRequest: async (_request, reply) => { reply.header('cache-control', 'no-store'); },
  }, async (request, reply) => {
    if (Object.keys(request.query as object).length || request.body !== undefined) {
      return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'No se admiten parámetros en esta consulta.' } });
    }
    if (!reader) return { data: unavailableBackupInventory() };
    if (!await active().catch(() => false)) return reply.code(503).send({ error: { code: 'NOT_CONFIGURED', message: 'Selecciona un presupuesto local antes de consultar las copias.' } });
    const data=await reader().catch(() => unavailableBackupInventory());
    if(!creation)return {data};
    const key=creationKey(data);
    const capability=data.availability!=='available'?{available:false,reason:'unsupported' as const}:
      key===null?{available:false,reason:'key_unavailable' as const}:await creation.capability(key);
    const restoreCapability=restoration?await restoration.capability(data):undefined;
    if(creation.pending())return {data:{...data,creation:{available:false,reason:'maintenance_pending'},
      ...(restoration?{restoration:{available:false,reason:'maintenance_pending',selections:[]}}:{})}};
    const ready=capability.available&&capability.reason==='ready';
    return {data:{...data,operation:ready?'create_available':data.operation,
      ...(remove && data.availability === 'available' ? { management: true } : {}),
      ...(restoreCapability ? { restoration: restoreCapability } : {}),
      ...(restoreEnabled && ready && key === 'existing' ? { restoration: true } : {}),
      creation:ready?capability:{available:false,reason:capability.available?'key_unavailable':capability.reason}}};
  });
  if (!reader || !remove || !movementContext) return;
  app.post('/api/v1/backups/delete', {
    onRequest: async (_request, reply) => { reply.header('cache-control', 'no-store'); },
  }, async (request, reply) => {
    const parsed = DeleteRequest.safeParse(request.body);
    if (!parsed.success || Object.keys(request.query as object).length) {
      return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'La solicitud de borrado no es válida.' } });
    }
    const { expectedMovementContext, label, modifiedAt, sizeBytes } = parsed.data;
    if (!await active().catch(() => false) || expectedMovementContext !== movementContext()) {
      return reply.code(409).send({ error: { code: 'MOVEMENT_CONTEXT_CHANGED', message: 'Comprueba el presupuesto activo antes de borrar una copia.' } });
    }
    if (!await remove({ label, modifiedAt, sizeBytes }).catch(() => false)) {
      return reply.code(503).send({ error: { code: 'BACKUP_DELETION_UNCONFIRMED', message: 'No se pudo confirmar el borrado. Vuelve a consultar las copias locales.' } });
    }
    return reply.code(204).send();
  });
}
