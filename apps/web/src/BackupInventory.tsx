import { useEffect, useRef, useState } from 'react';
import { BackupBudgetChanged, assertBudget, canCreateBackup, readBackupInventory, restoreSelections, type RestoreSelection, type BackupInventory as Inventory, type BackupEntry } from './backup-inventory.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { getFinanceLocale } from './finance-format.js';
import { useConfirm } from './ConfirmDialog.js';
import { trackReviewFocus } from './review-focus.js';
import { previewRestore } from './backup-restoration.js';
import { previewBackup } from './backup-creation.js';
import { BackupOperationStatus, takeBackupInventoryRefresh, useBackupOperation } from './BackupOperation.js';

const checksumLabels = { present: 'Comprobante presente', missing: 'Comprobante no encontrado', unsafe: 'Comprobante no apto para comprobar' };
const keyLabels = { present_structurally: 'Archivo de clave presente', missing: 'Archivo de clave no encontrado', unsafe: 'Archivo de clave no apto para comprobar', unknown: 'Presencia de la clave desconocida' };
function count(value: number) { return value.toLocaleString(getFinanceLocale()); }
function totalLabel(total: number) { return count(total) + (total === 1 ? ' copia reconocida' : ' copias reconocidas'); }
interface RestoreActions { selections:RestoreSelection[];used:ReadonlySet<string>;busy:boolean;review:(owner:HTMLButtonElement,selection:RestoreSelection,entry:BackupEntry)=>void }
function BackupRows({ entries,restores }: { entries: BackupEntry[];restores:RestoreActions }) {
  return <ul className="backup-inventory-list" aria-label="Archivos de copia reconocidos">{entries.map(entry => {
    const selection=restores.selections.find(row=>row.label===entry.label);
    return <li key={entry.label}>
    <strong className="backup-file-label"><bdi>{entry.label}</bdi></strong>
    <dl><div><dt>Tamaño</dt><dd>{count(entry.sizeBytes)} bytes</dd></div>
      <div><dt>Modificación</dt><dd><time dateTime={entry.modifiedAt}>{new Intl.DateTimeFormat(getFinanceLocale(), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(entry.modifiedAt))} UTC</time></dd></div>
      <div><dt>Comprobante</dt><dd>{checksumLabels[entry.checksum]}</dd></div>
      <div><dt>Contenido</dt><dd>Contenido sin verificar</dd></div></dl>
    {selection && <div className="button-row"><button type="button" className="button secondary"
      aria-label={'Revisar restauración de '+entry.label}
      aria-disabled={restores.busy||restores.used.has(selection.archiveSelectionId)}
      onClick={event=>restores.review(event.currentTarget,selection,entry)}>Revisar restauración</button></div>}
  </li>;})}</ul>;
}
function InventoryResult({ inventory,restores }: { inventory: Inventory;restores:RestoreActions }) {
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
    {entries.length > 0 && <BackupRows entries={entries} restores={restores} />}
  </>;
}
function inventoryHint(inventory: Inventory | null, creationAvailable: boolean, selectionCount: number): string {
  if (creationAvailable) return 'Esta instalación permite crear una copia cifrada.';
  if (inventory && !selectionCount) return 'Desde aquí no se crean ni restauran copias.';
  if (!inventory) return 'Comprueba si esta instalación permite crearlas desde aquí.';
  return '';
}
export function BackupInventory({ budget,autoRefreshReady }: { budget: MovementBudgetSnapshot | null;autoRefreshReady:boolean }) {
  const { confirm } = useConfirm();
  const operation = useBackupOperation();
  const [reviewing,setReviewing] = useState(false);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [reviewNotice,setReviewNotice]=useState('');
  const [usedSelections,setUsedSelections]=useState<ReadonlySet<string>>(()=>new Set());
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => { current.current?.abort(); current.current = null; }, []);
  const check = async (manual=false) => {
    if (current.current || !budget || operation.id) return;
    if (manual) takeBackupInventoryRefresh();
    const controller = new AbortController(); current.current = controller;
    setChecking(true); setInventory(null); setError('');
    try {
      const result = await readBackupInventory(budget, controller.signal);
      if (!controller.signal.aborted){
        setInventory(result);
        if(restoreSelections(result).some(row=>!usedSelections.has(row.archiveSelectionId)))setReviewNotice('');
      }
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof BackupBudgetChanged ? 'El presupuesto activo ha cambiado o no se puede comprobar. Recarga la aplicación.' : 'No se pudo comprobar el inventario.');
    } finally {
      if (current.current === controller) { current.current = null; setChecking(false); }
    }
  };
  const create = async (owner: HTMLButtonElement) => {
    if (current.current || !budget || operation.id || !canCreateBackup(inventory)) return;
    const controller = new AbortController(); current.current=controller;
    setReviewing(true); setError('');
    const started=performance.now();
    owner.focus();
    const focus=trackReviewFocus(owner);
    try {
      const review=await previewBackup(budget,controller.signal);
      if (controller.signal.aborted || !focus.finish()) return;
      if ((review.key==='will_create') !== (inventory?.key==='missing')) throw new Error();
      const keyNotice = review.key==='will_create' ? ' Se creará una clave local y se conservará separada de la copia.' : '';
      const confirmed=await confirm('Crear copia cifrada','Incluye todos los presupuestos de Actual y el estado de Personal Budget, incluidos los documentos inventariados. La aplicación se detendrá temporalmente. Guarda antes tus cambios pendientes. No incluye el archivo .env ni la clave de cifrado de las copias. Incluye los datos internos de Actual, también los de autenticación; conserva el archivo cifrado en un lugar seguro y la clave por separado.'+keyNotice,'Confirmar y crear copia');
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
  const restore=async(owner:HTMLButtonElement,selection:RestoreSelection,entry:BackupEntry)=>{
    if(current.current||!budget||operation.id||usedSelections.has(selection.archiveSelectionId)||
      !restoreSelections(inventory).some(row=>row.label===entry.label&&row.archiveSelectionId===selection.archiveSelectionId))return;
    const controller=new AbortController();current.current=controller;
    setUsedSelections(old=>new Set([...old,selection.archiveSelectionId]));
    setReviewing(true);setError('');setReviewNotice('');
    const started=performance.now();
    const cancelled=()=>setReviewNotice('La revisión se cerró sin confirmar. Comprueba las copias de nuevo; si todavía no está disponible, espera a que caduque la revisión (hasta dos minutos).');
    owner.focus();const focus=trackReviewFocus(owner);
    try{
      const review=await previewRestore(budget,selection,entry.sizeBytes,controller.signal);
      if(controller.signal.aborted)return;
      if(!focus.finish()){cancelled();return;}
      const date=new Intl.DateTimeFormat(getFinanceLocale(),{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}).format(new Date(review.source.createdAt));
      const confirmed=await confirm('Restaurar copia cifrada',
        'Copia del '+date+' UTC, '+count(review.source.sizeBytes)+' bytes. Copia v4 autenticada para la misma imagen y plataforma aprobadas. Se sustituirán todos los presupuestos de Actual y el estado local de Personal Budget, incluidos los documentos inventariados y los datos internos de Actual, también los de autenticación. No se sustituirán el archivo .env ni la clave de cifrado. Si no se puede comprobar el acceso a los datos restaurados, la aplicación seguirá detenida. Antes se creará y verificará una copia cifrada de tus datos actuales; si no se puede verificar, no se sustituirá nada. La aplicación se detendrá temporalmente. Guarda antes cualquier borrador y resuelve las operaciones inciertas. Conserva la clave original por separado.',
        'Confirmar y restaurar');
      if(controller.signal.aborted)return;
      if(!confirmed){cancelled();return;}
      await assertBudget(budget,controller.signal);
      if(controller.signal.aborted||performance.now()-started>=review.expiresInSeconds*1000||!operation.begin(budget,review))throw new Error();
    }catch(caught){
      if(!controller.signal.aborted)setError(caught instanceof BackupBudgetChanged?'El presupuesto activo ha cambiado o no se puede comprobar. Recarga la aplicación.':'No se pudo confirmar la revisión. Comprueba las copias locales antes de intentarlo de nuevo.');
    }finally{
      focus.dispose();if(current.current===controller){current.current=null;setReviewing(false);}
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
  const selections=restoreSelections(inventory);
  const controlsBusy = checking || reviewing || !budget || Boolean(operation.id);
  return <article className="panel settings-panel settings-backup" aria-labelledby="settings-backup">
    <div className="panel-heading"><h3 id="settings-backup" tabIndex={-1}>Copias de seguridad y restauración</h3>
      <button className="button secondary" type="button" aria-disabled={controlsBusy} onClick={() => { void check(true); }}>Comprobar copias locales</button></div>
    <p className="setting-hint">Consulta las copias cifradas locales. El inventario comprueba su presencia y metadatos, no el contenido, la validez de la clave ni la compatibilidad. {inventoryHint(inventory,creationAvailable,selections.length)} {selections.length>0&&'Puedes revisar una copia antes de decidir si restaurarla.'}</p>
    {!budget && <p role="status" className="setting-hint">Selecciona o comprueba el presupuesto activo y recarga para consultar las copias.</p>}
    {checking && <p role="status" className="setting-hint">Consultando copias locales…</p>}
    {error && <p role="alert" className="form-alert error">{error}</p>}
    {reviewNotice&&<p role="status" className="setting-hint">{reviewNotice}</p>}
    {creationAvailable && <div className="button-row backup-create-action"><button className="button primary" type="button" aria-disabled={reviewing || Boolean(operation.id)}
      onClick={event=>{void create(event.currentTarget);}}>Crear copia cifrada</button></div>}
    {reviewing && !operation.id && <p role="status" className="setting-hint">Comprobando la revisión de la copia…</p>}
    <BackupOperationStatus />
    {inventory && !operation.id && <InventoryResult inventory={inventory} restores={{selections,used:usedSelections,busy:controlsBusy,review:(owner,selection,entry)=>{void restore(owner,selection,entry);}}} />}
    <details className="settings-disclosure"><summary>Qué necesitas para recuperar los datos</summary>
      <p className="setting-hint">Conserva la copia cifrada, su comprobante y la clave original por separado. Un informe o un CSV no son copias restaurables.</p>
      <p className="setting-hint">La recuperación completa solo admite copias v4 de la misma imagen y plataforma aprobadas. La recuperación de solo el estado de Personal Budget admite copias autenticadas v3/v4 que coincidan con un presupuesto existente; no recupera los movimientos de Actual.</p>
      <p className="setting-hint">La restauración reemplaza datos. Solo se puede confirmar desde aquí cuando una instalación compatible permite revisar la copia; en caso contrario consulta la guía.</p>
      <div className="settings-link-row"><a className="button secondary" href="https://github.com/miguel-np/personal-budget/blob/main/docs/backup-restore.md" target="_blank" rel="noopener noreferrer">Abrir guía de copias de seguridad</a></div>
    </details>
  </article>;
}
