import type { FastifyInstance } from 'fastify';
import { unavailableBackupInventory, type BackupInventoryReader } from './backup-inventory.js';

export async function registerBackupInventoryRoute(app: FastifyInstance, reader: BackupInventoryReader | undefined, active: () => Promise<boolean>): Promise<void> {
  app.get('/api/v1/backups/status', {
    onRequest: async (_request, reply) => { reply.header('cache-control', 'no-store'); },
  }, async (request, reply) => {
    if (Object.keys(request.query as object).length || request.body !== undefined) {
      return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'No se admiten parámetros en esta consulta.' } });
    }
    if (!reader) return { data: unavailableBackupInventory() };
    if (!await active().catch(() => false)) return reply.code(503).send({ error: { code: 'NOT_CONFIGURED', message: 'Selecciona un presupuesto local antes de consultar las copias.' } });
    return { data: await reader().catch(() => unavailableBackupInventory()) };
  });
}
