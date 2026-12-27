import { useEffect, useRef, useState } from 'react';
import { BACKUP_RETENTION_DAYS, backupExpiresAt } from '@personal-budget/app-config';
import { BackupBudgetChanged, assertBudget, canCreateBackup, deleteBackup, readBackupInventory, type BackupInventory as Inventory, type BackupEntry } from './backup-inventory.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { getFinanceLocale } from './finance-format.js';
import { useConfirm } from './ConfirmDialog.js';
import { trackReviewFocus } from './review-focus.js';
import { previewBackup } from './backup-creation.js';
import { BackupOperationStatus, takeBackupInventoryRefresh, useBackupOperation } from './BackupOperation.js';

const checksumLabels = { present: 'Comprobante presente', missing: 'Comprobante no encontrado', unsafe: 'Comprobante no apto para comprobar' };
const keyLabels = { present_structurally: 'Archivo de clave presente', missing: 'Archivo de clave no encontrado', unsafe: 'Archivo de clave no apto para comprobar', unknown: 'Presencia de la clave desconocida' };
function count(value: number) { return value.toLocaleString(getFinanceLocale()); }
function totalLabel(total: number) { return count(total) + (total === 1 ? ' copia reconocida' : ' copias reconocidas'); }
function BackupRows({ entries, onDelete, onRestore, busy }: { entries: BackupEntry[]; onDelete?: (entry: BackupEntry) => void;
  onRestore?: (entry: BackupEntry, owner: HTMLButtonElement) => void; busy: boolean }) {
  const date = new Intl.DateTimeFormat(getFinanceLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  return <ul className="backup-inventory-list" aria-label="Archivos de copia reconocidos">{entries.map(entry => {
    const expiresAt = onDelete ? backupExpiresAt(entry.label) : null;
    return <li key={entry.label}>
    <strong className="backup-file-label"><bdi>{entry.label}</bdi></strong>
    <dl><div><dt>Tamaño</dt><dd>{count(entry.sizeBytes)} bytes</dd></div>
      <div><dt>Modificación</dt><dd><time dateTime={entry.modifiedAt}>{new Intl.DateTimeFormat(getFinanceLocale(), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(entry.modifiedAt))} UTC</time></dd></div>
      <div><dt>Comprobante</dt><dd>{checksumLabels[entry.checksum]}</dd></div>
      <div><dt>Contenido</dt><dd>Contenido sin verificar</dd></div>
      {expiresAt !== null && <div><dt>Borrado automático</dt><dd><time dateTime={new Date(expiresAt).toISOString()}>{date.format(expiresAt)}</time></dd></div>}
    </dl>
    <div className="button-row">
      {onRestore && entry.checksum === 'present' && expiresAt !== null && expiresAt > Date.now() &&
        <button className="button secondary" type="button" aria-disabled={busy} aria-label={'Restaurar copia ' + entry.label}
          onClick={event => onRestore(entry,event.currentTarget)}>Restaurar copia</button>}
      {onDelete && entry.checksum !== 'unsafe' && <button className="button secondary" type="button" disabled={busy}
        aria-label={'Borrar copia ' + entry.label} onClick={() => onDelete(entry)}>Borrar copia</button>}
    </div>
  </li>;})}</ul>;
}
function InventoryResult({ inventory, busy, onDelete, onRestore }: { inventory: Inventory; busy: boolean;
  onDelete: (entry: BackupEntry) => void; onRestore: (entry: BackupEntry, owner: HTMLButtonElement) => void }) {
  if (inventory.availability === 'unavailable') return <div role="status"><strong>Inventario no disponible</strong><p className="setting-hint">La aplicación no puede consultar las copias de esta instalación. Esto no significa que no haya copias.</p></div>;
  const { complete, totalRecognized, otherCandidateCount, entries, key } = inventory;
  return <>
    <div role="status" className="backup-inventory-summary">
      <strong>{complete && totalRecognized !== null ? totalLabel(totalRecognized) : 'Inventario parcial'}</strong>
      {!complete && <p className="setting-hint">{totalRecognized === null ? 'No se pudo determinar el número total de copias.' : totalLabel(totalRecognized) + '. Se muestran ' + count(entries.length) + '.'} La lista puede estar incompleta.</p>}
      {complete && totalRecognized === 0 && <p className="setting-hint">No se encontraron copias reconocidas.</p>}
      {otherCandidateCount !== null && otherCandidateCount > 0 && <p className="setting-hint">Otros archivos candidatos no reconocidos: {count(otherCandidateCount)}.</p>}
      <p className="setting-hint">{keyLabels[key]}</p>
    </div>
    {inventory.management && <p className="setting-hint">Cada copia local se borra al cumplir {BACKUP_RETENTION_DAYS} días. Si la aplicación está cerrada, se borra al volver a iniciarla. Guarda la copia y su comprobante fuera de la carpeta de copias si los necesitas durante más tiempo.</p>}
    {entries.length > 0 && <BackupRows entries={entries} busy={busy} {...(inventory.management ? { onDelete } : {})}
      {...(inventory.restoration ? { onRestore } : {})} />}
  </>;
}
export function BackupInventory({ budget,autoRefreshReady }: { budget: MovementBudgetSnapshot | null;autoRefreshReady:boolean }) {
  const { confirm } = useConfirm();
  const operation = useBackupOperation();
  const [reviewing,setReviewing] = useState(false);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [checking, setChecking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => { current.current?.abort(); current.current = null; }, []);
  const check = async (manual=false) => {
    if (current.current || !budget || !autoRefreshReady || operation.id) return;
    if (manual) takeBackupInventoryRefresh();
    const controller = new AbortController(); current.current = controller;
    setChecking(true); setInventory(null); setError('');
    try {
      const result = await readBackupInventory(budget, controller.signal);
      if (!controller.signal.aborted) setInventory(result);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof BackupBudgetChanged ? 'El presupuesto activo ha cambiado o no se puede comprobar. Recarga la aplicación.' : 'No se pudo comprobar el inventario.');
    } finally {
      if (current.current === controller) { current.current = null; setChecking(false); }
    }
  };
  const reviewOperation = async (owner: HTMLButtonElement, entry?: BackupEntry) => {
    if (current.current || !budget || operation.id || !canCreateBackup(inventory) || (entry && !inventory?.restoration)) return;
    const controller = new AbortController(); current.current=controller;
    setReviewing(true); setError('');
    const started=performance.now();
    owner.focus();
    const focus=trackReviewFocus(owner);
    try {
      const review=await previewBackup(budget,controller.signal,entry);
      if (controller.signal.aborted || !focus.finish()) return;
      if ((review.key==='will_create') !== (inventory?.key==='missing')) throw new Error();
      const keyNotice = review.key==='will_create' ? ' Se creará una clave local y se conservará separada de la copia.' : '';
      const confirmed=entry ? await confirm('Restaurar copia cifrada', 'Se sustituirán todos los presupuestos de Actual y el estado de Personal Budget por los datos de ' +
        entry.label + '. Antes se creará y verificará una copia cifrada de los datos actuales. La aplicación se detendrá temporalmente. Guarda tus cambios pendientes antes de continuar.',
        'Confirmar y restaurar') : await confirm('Crear copia cifrada','Incluye todos los presupuestos de Actual y el estado de Personal Budget, incluidos los documentos inventariados. La aplicación se detendrá temporalmente. Guarda antes tus cambios pendientes. No incluye el archivo .env ni la clave de cifrado de las copias. Incluye los datos internos de Actual, también los de autenticación; conserva el archivo cifrado en un lugar seguro y la clave por separado.'+keyNotice,'Confirmar y crear copia');
      if (!confirmed || controller.signal.aborted) return;
      await assertBudget(budget,controller.signal);
      if (controller.signal.aborted || performance.now()-started>=review.expiresInSeconds*1000) throw new Error();
      if (!operation.begin(budget,review)) throw new Error();
    } catch (caught) {
      if (!controller.signal.aborted) {
        setInventory(null);
        setError(caught instanceof BackupBudgetChanged ? 'El presupuesto activo ha cambiado o no se puede comprobar. Recarga la aplicación.' : 'No se pudo confirmar la revisión. Comprueba las copias locales antes de intentarlo de nuevo.');
      }
    } finally {
      focus.dispose();
      if(current.current===controller){current.current=null;setReviewing(false);}
    }
  };
  const remove = async (entry: BackupEntry) => {
    if (current.current || !budget || operation.id || !inventory?.management) return;
    const controller = new AbortController();
    current.current = controller;
    setDeleting(true); setError(''); setNotice('');
    let deleted = false;
    try {
      const confirmed = await confirm('Borrar copia cifrada', 'Se borrará de forma permanente la copia ' + entry.label +
        ' y su comprobante si está presente. La clave de cifrado se conserva.', 'Borrar copia');
      if (!confirmed || controller.signal.aborted) return;
      await deleteBackup(entry, budget, controller.signal);
      deleted = true;
      if (controller.signal.aborted) return;
      setInventory(null);
      setNotice('Copia cifrada borrada.');
      const result = await readBackupInventory(budget, controller.signal);
      if (!controller.signal.aborted) setInventory(result);
    } catch (caught) {
      if (!controller.signal.aborted) {
        setInventory(null);
        setError(caught instanceof BackupBudgetChanged ? 'El presupuesto activo ha cambiado o no se puede comprobar. Recarga la aplicación.' :
          deleted ? 'No se pudo actualizar el inventario. Vuelve a consultar las copias locales.' :
            'No se pudo confirmar el borrado. Vuelve a consultar las copias locales.');
      }
    } finally {
      if (current.current === controller) { current.current = null; setDeleting(false); }
    }
  };
  const checkRef=useRef(check);
  checkRef.current=check;
  useEffect(()=>{
    // The Settings budget selector issues an exclusive budget-list read.
    // Wait for that read to settle before the automatic recovery inventory
    // check performs its own fresh context checks. Manual checks stay explicit.
    if (!autoRefreshReady) return;
    const timer=setTimeout(()=>{if(takeBackupInventoryRefresh())void checkRef.current();},0);
    return ()=>clearTimeout(timer);
  },[autoRefreshReady]);
  const creationAvailable=Boolean(budget && canCreateBackup(inventory));
  return <article className="panel settings-panel settings-backup" aria-labelledby="settings-backup">
    <div className="panel-heading"><h3 id="settings-backup" tabIndex={-1}>Copias de seguridad y restauración</h3>
      <button className="button secondary" type="button" aria-disabled={checking || reviewing || deleting || !budget || !autoRefreshReady || Boolean(operation.id)} onClick={() => { void check(true); }}>Comprobar copias locales</button></div>
    <p className="setting-hint">Consulta las copias cifradas locales. El inventario comprueba su presencia y metadatos, no el contenido, la validez de la clave ni la compatibilidad. {creationAvailable ? 'Esta instalación permite crear una copia cifrada.' : inventory && !inventory.management ? 'Desde aquí no se crean ni restauran copias.' : !inventory ? 'Comprueba si esta instalación permite crearlas desde aquí.' : ''}</p>
    {!budget && <p role="status" className="setting-hint">Selecciona o comprueba el presupuesto activo y recarga para consultar las copias.</p>}
    {checking && <p role="status" className="setting-hint">Consultando copias locales…</p>}
    {error && <p role="alert" className="form-alert error">{error}</p>}
    {notice && <p role="status" className="setting-hint">{notice}</p>}
    {creationAvailable && <div className="button-row backup-create-action"><button className="button primary" type="button" aria-disabled={reviewing || deleting || Boolean(operation.id)}
      onClick={event=>{void reviewOperation(event.currentTarget);}}>Crear copia cifrada</button></div>}
    {reviewing && !operation.id && <p role="status" className="setting-hint">Comprobando la revisión de la copia…</p>}
    <BackupOperationStatus />
    {inventory && !operation.id && <InventoryResult inventory={inventory} busy={checking || reviewing || deleting}
      onDelete={entry => { void remove(entry); }} onRestore={(entry, owner) => { void reviewOperation(owner,entry); }} />}
    <details className="settings-disclosure"><summary>Qué necesitas para recuperar los datos</summary>
      <p className="setting-hint">Conserva la copia cifrada, su comprobante y la clave original por separado. Un informe o un CSV no son copias restaurables.</p>
      <p className="setting-hint">La recuperación completa solo admite copias v4 de la misma imagen y plataforma aprobadas. La recuperación de solo el estado de Personal Budget admite copias autenticadas v3/v4 que coincidan con un presupuesto existente; no recupera los movimientos de Actual.</p>
      <p className="setting-hint">{inventory?.restoration ? 'Para restaurar desde aquí, la copia debe contener el presupuesto activo. Antes de reemplazar los datos se crea una copia cifrada del estado actual.' : 'La restauración reemplaza datos y exige una confirmación fuera de la aplicación web.'}</p>
      <div className="settings-link-row"><a className="button secondary" href="https://github.com/miguel-np/personal-budget/blob/main/docs/backup-restore.md" target="_blank" rel="noopener noreferrer">Abrir guía de copias de seguridad</a></div>
    </details>
  </article>;
}
