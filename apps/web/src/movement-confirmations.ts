import type { ConfirmFunction } from './ConfirmDialog.js';
export type { ConfirmFunction } from './ConfirmDialog.js';

export function confirmBatchCategoryChange(confirm: ConfirmFunction, count: number, categoryName: string): Promise<boolean> {
  const movementLabel = count === 1 ? 'movimiento' : 'movimientos';
  const expenseLabel = count === 1 ? 'gasto' : 'gastos';
  return confirm(
    '¿Cambiar la categoría de ' + count + ' ' + movementLabel + '?',
    'Se aplicará «' + categoryName + '» a ' + count + ' ' + expenseLabel + '. Se verificará la categoría previa; si falla, los pendientes seguirán seleccionados y no habrá reversión automática.',
    'Cambiar categoría',
  );
}
