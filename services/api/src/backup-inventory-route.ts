import type { FastifyInstance } from 'fastify';
import type { BackupCreation } from './backup-creation.js';
import { unavailableBackupInventory, type BackupInventoryReader } from './backup-inventory.js';

export async function registerBackupInventoryRoute(app: FastifyInstance, reader: BackupInventoryReader | undefined, active: () => Promise<boolean>, creation?: BackupCreation): Promise<void> {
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
    const key=data.key==='present_structurally'?'existing':data.key==='missing'&&data.complete&&data.totalRecognized===0&&data.otherCandidateCount===0?'will_create':null;
    const capability=data.availability!=='available'?{available:false,reason:'unsupported' as const}:
      key===null?{available:false,reason:'key_unavailable' as const}:await creation.capability(key);
    const ready=capability.available&&capability.reason==='ready';
    return {data:{...data,operation:ready?'create_available':data.operation,
      creation:ready?capability:{available:false,reason:capability.available?'key_unavailable':capability.reason}}};
  });
}
