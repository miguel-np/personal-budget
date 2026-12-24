import type { ConfirmFunction } from './ConfirmDialog.js';
export type { ConfirmFunction } from './ConfirmDialog.js';

export function confirmDeleteAllPlanning(confirm: ConfirmFunction): Promise<boolean> {
  return confirm('¿Eliminar toda la planificación local?', 'Se eliminarán objetivos, compromisos y deudas locales; no cambiarán movimientos ni presupuestos.', 'Eliminar todo', 'danger');
}

export function confirmGoalDeletion(confirm: ConfirmFunction, name: string, action: () => void | Promise<unknown>): void {
  void confirm('¿Eliminar el objetivo «' + name + '»?', 'Los movimientos y las asignaciones del presupuesto se conservan.', 'Eliminar objetivo', 'danger').then((accepted) => { if (accepted) void action(); });
}

export function confirmCommitmentDeletion(confirm: ConfirmFunction, name: string, action: () => void | Promise<unknown>): void {
  void confirm('¿Eliminar el compromiso «' + name + '»?', 'Los movimientos y las asignaciones del presupuesto se conservan.', 'Eliminar compromiso', 'danger').then((accepted) => { if (accepted) void action(); });
}
