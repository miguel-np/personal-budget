import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
import type { BackupInventory } from '../services/api/src/backup-inventory.js';

async function prompt(message: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Abre una terminal interactiva.');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  terminal.once('SIGINT', cancel);
  terminal.once('close', cancel);
  const timeout = setTimeout(cancel, 120_000);
  try {
    return await terminal.question(message, { signal: controller.signal });
  } catch {
    return '';
  } finally {
    clearTimeout(timeout);
    terminal.close();
  }
}

export async function chooseRecovery(inventory: BackupInventory, ask = prompt) {
  if (inventory.availability !== 'available' || inventory.key !== 'present_structurally') {
    throw new Error('Revisa la carpeta de copias y conserva la clave original. Consulta docs/backup-restore.md.');
  }
  const copies = inventory.entries.filter(entry => entry.checksum === 'present');
  if (!copies.length) throw new Error('No hay copias con archivo de comprobación disponible.');
  const list = copies.map(({ label, sizeBytes }, index) => (index + 1) + '. ' + label + ' (' + sizeBytes + ' bytes)');
  const choice = await ask([
    'Cierra Personal Budget y conserva una copia reciente verificada antes de seguir.',
    'Copias locales pendientes de verificar.' + (inventory.complete ? '' : ' La lista es parcial.'),
    ...list, 'Elige el número de la copia o pulsa Intro para cancelar. ',
  ].join('\n'));
  const selected = copies.find((_, index) => String(index + 1) === choice);
  if (!selected) throw new Error('Selección cancelada.');
  return {
    archive: join('.local', 'hardened', 'backups', selected.label),
    async confirm(createdAt: string) {
      const phrase = 'RESTAURAR ' + choice;
      const answer = await ask([
        'Copia autenticada ' + selected.label,
        'Fecha de creación ' + new Date(createdAt).toISOString(),
        'Se reemplazarán TODOS los presupuestos y el estado local de Personal Budget.',
        'Se restaurarán también los documentos incluidos y la autenticación del servidor.',
        'Los cambios posteriores dejarán de estar disponibles en la aplicación.',
        'Este proceso no crea una copia cifrada previa. Conserva una copia actual verificada.',
        'Escribe ' + phrase + ' para continuar o pulsa Intro para cancelar. ',
      ].join('\n'));
      if (answer !== phrase) throw new Error('Restauración cancelada.');
    },
  };
}
