interface EditNoticeChanges {
  readonly amount?: number;
  readonly notes?: string;
  readonly date?: string;
  readonly cleared?: boolean;
}

export function movementEditSuccessNotice(editing: {
  readonly transfer_id?: string | null;
  readonly is_split_child?: boolean;
}, changes: EditNoticeChanges, syncTransferDate: boolean): string {
  const transferNotice = [
    ...(changes.amount !== undefined ? ['El importe se ha sincronizado y verificado en ambas cuentas.'] : []),
    ...(changes.notes !== undefined ? ['Las notas se han sincronizado y verificado en ambas partes.'] : []),
    ...(changes.date !== undefined ? [syncTransferDate
      ? 'La fecha se ha sincronizado en ambas cuentas.'
      : 'La fecha solo se ha cambiado en esta cuenta; la otra conserva su fecha.'] : []),
    ...(changes.cleared !== undefined ? ['La conciliación solo se ha cambiado en esta cuenta.'] : []),
  ].join(' ');
  return editing.transfer_id
    ? 'Transferencia actualizada y verificada. ' + transferNotice
    : editing.is_split_child
      ? 'Parte del desglose actualizada; el conjunto completo se ha conservado y verificado en Actual Budget.'
      : 'Cambios validados y verificados en Actual Budget.';
}
