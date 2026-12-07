import type { ConfirmFunction } from './ConfirmDialog.js';
export type { ConfirmFunction } from './ConfirmDialog.js';

export function confirmDeleteAllPlanning(confirm: ConfirmFunction): Promise<boolean> {
  return confirm('¿Eliminar todos los objetivos y compromisos?', 'Se eliminarán objetivos y compromisos locales; no cambiarán movimientos ni presupuestos.', 'Eliminar todo', 'danger');
}

export function confirmGoalDeletion(confirm: ConfirmFunction, name: string, action: () => void | Promise<unknown>): void {
  void confirm('¿Eliminar el objetivo «' + name + '»?', 'No se modificará Actual Budget.', 'Eliminar objetivo', 'danger').then((accepted) => { if (accepted) void action(); });
}

export function confirmCommitmentDeletion(confirm: ConfirmFunction, name: string, action: () => void | Promise<unknown>): void {
  void confirm('¿Eliminar el compromiso «' + name + '»?', 'No se modificará Actual Budget.', 'Eliminar compromiso', 'danger').then((accepted) => { if (accepted) void action(); });
}
