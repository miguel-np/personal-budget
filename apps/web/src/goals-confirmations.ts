import { useConfirm } from './ConfirmDialog.js';

export function useGoalConfirmations() {
  const { confirm } = useConfirm();
  return {
    confirmDeleteAllPlanning: () => confirm('¿Eliminar todos los objetivos y compromisos?', 'Se eliminarán objetivos y compromisos locales; no cambiarán movimientos ni presupuestos.', 'Eliminar todo', 'danger'),
    confirmGoalDeletion: (name: string, action: () => void | Promise<void>) => {
      void confirm('¿Eliminar el objetivo «' + name + '»?', 'No se modificará Actual Budget.', 'Eliminar objetivo', 'danger').then((accepted) => { if (accepted) void action(); });
    },
    confirmCommitmentDeletion: (name: string, action: () => void | Promise<void>) => {
      void confirm('¿Eliminar el compromiso «' + name + '»?', 'No se modificará Actual Budget.', 'Eliminar compromiso', 'danger').then((accepted) => { if (accepted) void action(); });
    },
  };
}
