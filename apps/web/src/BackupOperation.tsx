import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { commitBackup, isBackupOperationId, proveNewBackupAvailable, readBackupStatus, type BackupReview, type BackupStatus, type RestoreStatus } from './backup-creation.js';
import { commitRestore, type RestoreReview } from './backup-restoration.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { BrandMark } from './BrandMark.js';
import { useRootTheme } from './use-root-theme.js';
import './setup.css';
import './backup-operation.css';

const operationKey = 'pb-backup-operation';
const refreshKey = 'pb-backup-refresh-inventory';
function savedOperation() {
  try { const id = sessionStorage.getItem(operationKey); return isBackupOperationId(id) ? id : null; }
  catch { return null; }
}
export function takeBackupInventoryRefresh(): boolean {
  try { if (sessionStorage.getItem(refreshKey) !== 'true') return false; sessionStorage.removeItem(refreshKey); return true; }
  catch { return false; }
}
function persistOperation(id: string): boolean {
  try { sessionStorage.setItem(operationKey,id); return sessionStorage.getItem(operationKey)===id; }
  catch { return false; }
}
function returnToSettings(refresh: boolean) {
  try { if (refresh) sessionStorage.setItem(refreshKey,'true'); sessionStorage.removeItem(operationKey); }
  catch { return; }
  window.location.assign('/settings');
}
interface Operation {
  id: string | null; recovered: boolean; status: BackupStatus | null; checking: boolean; uncertain: boolean;
  begin(budget: MovementBudgetSnapshot, review: BackupReview | RestoreReview): boolean;
  observeMaintenance(status: BackupStatus | null | undefined): void;
  check(): void; recover(): void; recoveryFailed: boolean; recovering: boolean;
}
const OperationContext = createContext<Operation | null>(null);
export function useBackupOperation(): Operation {
  const operation = useContext(OperationContext);
  if (!operation) throw new Error('Backup operation provider is required.');
  return operation;
}
export function BackupOperationProvider({ children }: { children: ReactNode }) {
  const [id,setId] = useState(savedOperation);
  const [recovered,setRecovered] = useState(()=>id!==null);
  const current = useRef(id);
  const expectedKind=useRef<'backup'|'restore-full'|null>(null);
  const [status,setStatus] = useState<BackupStatus|null>(null);
  const [checking,setChecking] = useState(false);
  const [uncertain,setUncertain] = useState(false);
  const [generation,setGeneration] = useState(0);
  const [recovering,setRecovering] = useState(false);
  const [recoveryFailed,setRecoveryFailed] = useState(false);
  const recovery = useRef<AbortController|null>(null);

  useEffect(()=>{
    if (!id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts=0, empty=0;
    setChecking(true); setUncertain(false);
    const poll=async()=>{
      try {
        const observed=await readBackupStatus(AbortSignal.any([controller.signal,AbortSignal.timeout(8_000)]));
        if (controller.signal.aborted) return;
        if (observed?.operationId===id && (!expectedKind.current || expectedKind.current===('kind' in observed?'restore-full':'backup'))) {
          setStatus(observed); setChecking(false); setUncertain(false); empty=0;
          if (observed.phase==='complete'||observed.phase==='failed') return;
        } else if (observed===null && ++empty<=5) {
          // A submitted request may finish its HTTP lease before the parent starts.
          setStatus(null); setChecking(true);
        } else { throw new Error(); }
        if (++attempts>=150) throw new Error();
        timer=setTimeout(()=>{void poll();},2_000);
      } catch {
        if (!controller.signal.aborted) { setStatus(null); setChecking(false); setUncertain(true); }
      }
    };
    void poll();
    return ()=>{ controller.abort(); clearTimeout(timer); };
  },[id,generation]);
  useEffect(()=>()=>{recovery.current?.abort();},[]);

  function begin(budget: MovementBudgetSnapshot, review: BackupReview | RestoreReview): boolean {
    if (current.current || !persistOperation(review.operationId)) return false;
    expectedKind.current=review.scope==='replace_all_actual_and_personal_budget'?'restore-full':'backup';
    current.current=review.operationId; setId(review.operationId);
    // Never abort/replay this confirmed submission on navigation. Receipt is
    // admission only; the parent status is the sole source of operation outcome.
    void (review.scope==='replace_all_actual_and_personal_budget'?commitRestore(budget,review):commitBackup(budget,review)).catch(()=>false);
    return true;
  }
  function observeMaintenance(observed: BackupStatus | null | undefined) {
    if (current.current) return;
    setRecovered(true);
    if (observed) {
      // Read-only recovery in a fresh tab. An unavailable session store does
      // not prevent observing the exact parent's current operation.
      persistOperation(observed.operationId);
      current.current=observed.operationId;setId(observed.operationId);setStatus(observed);setUncertain(false);
    } else { setStatus(null);setUncertain(true); }
  }
  function check() {
    if (checking || recovering || recovery.current) return;
    setRecoveryFailed(false);
    if (current.current) {setGeneration(value=>value+1);return;}
    if (!recovered) return;
    const controller=new AbortController();recovery.current=controller;setChecking(true);setUncertain(false);
    void readBackupStatus(AbortSignal.any([controller.signal,AbortSignal.timeout(8_000)])).then(observed=>{
      if(!controller.signal.aborted)observeMaintenance(observed);
    }).catch(()=>{if(!controller.signal.aborted)observeMaintenance(undefined);}).finally(()=>{
      if(recovery.current===controller){recovery.current=null;setChecking(false);}
    });
  }
  function recover() {
    if (recovery.current || checking) return;
    const controller=new AbortController(); recovery.current=controller;
    setRecovering(true);setRecoveryFailed(false);
    void proveNewBackupAvailable(AbortSignal.any([controller.signal,AbortSignal.timeout(15_000)])).then(available=>{
      if (!controller.signal.aborted) {
        if (available) returnToSettings(true);
        else setRecoveryFailed(true);
      }
    }).catch(()=>{if(!controller.signal.aborted)setRecoveryFailed(true);}).finally(()=>{
      if(recovery.current===controller){recovery.current=null;setRecovering(false);}
    });
  }
  return <OperationContext.Provider value={{id,recovered,status,checking,uncertain,begin,observeMaintenance,check,recover,recovering,recoveryFailed}}>{children}</OperationContext.Provider>;
}

const phaseText = {
  locking:'Preparando la operación…',pausing:'Pausando el acceso a la aplicación…',draining:'Terminando las operaciones en curso…',
  stopping:'Deteniendo los servicios locales…',archiving:'Creando la copia cifrada…',restarting:'Reiniciando los servicios locales…',
  resuming:'Comprobando que la aplicación vuelva a estar disponible…',complete:'Copia cifrada creada. La aplicación vuelve a estar disponible.',
};
function statusText(status: BackupStatus | null, uncertain: boolean): string {
  if(status&&'kind' in status){
    if(status.phase==='complete')return status.runtime==='selection_required'?
      'Restauración verificada. Selecciona un presupuesto para continuar.':'Restauración verificada. La aplicación vuelve a estar disponible.';
    if(status.phase==='failed')return status.restoredData==='installed_verified'?
      'Se verificaron los datos instalados, pero no se pudo comprobar la recuperación de la aplicación. Conserva las copias.':
      status.restoredData==='unknown'?'No se ha podido confirmar qué datos quedaron instalados. Conserva las copias y consulta la guía.':
      'No se inició la sustitución de los datos. No se pudo confirmar la recuperación de la aplicación.';
    if(status.phase==='safety-archiving')return 'Creando y verificando una copia de seguridad de tus datos actuales…';
    if(status.phase==='verifying-source')return 'Comprobando la copia seleccionada…';
    if(status.phase==='installing')return 'Sustituyendo los datos locales…';
    return phaseText[status.phase];
  }
  if (!status) return uncertain ? 'No se ha podido confirmar si se inició o terminó. Comprueba el estado antes de iniciar otra operación.' : 'Comprobando el estado de la solicitud…';
  if (status.phase!=='failed') return phaseText[status.phase];
  if (status.archive==='verified') return 'La copia está creada y verificada. No se ha podido confirmar la recuperación de la aplicación.';
  if (status.archive==='unknown') return 'No se ha podido comprobar el resultado. Conserva los archivos e inspecciona el estado.';
  return 'No se inició la creación de la copia. No se ha podido confirmar la recuperación de la aplicación.';
}
function operationDetail(status: BackupStatus | null): string | null {
  if (!status || status.phase === 'complete') return null;
  if ('kind' in status) return status.safetyArchive === 'verified' ? 'La copia cifrada de seguridad está verificada.' : null;
  if (status.phase !== 'failed' && status.archive === 'verified') return 'La copia está verificada; falta comprobar que la aplicación vuelva a estar disponible.';
  return null;
}
function OperationActions({ operation, restore, complete, failed }: {
  operation: Operation; restore: RestoreStatus | null; complete: boolean; failed: boolean;
}) {
  const busy = operation.checking || operation.recovering;
  return <div className="button-row">
      {complete ? <button className="button primary" type="button" onClick={()=>returnToSettings(true)}>{restore?.runtime==='selection_required'?'Seleccionar presupuesto':'Volver a la aplicación'}</button> :
        <button className="button secondary" type="button" aria-disabled={busy} onClick={operation.check}>Comprobar estado</button>}
      {(operation.uncertain||failed) && <button className="button secondary" type="button" aria-disabled={busy}
        onClick={operation.recover}>{operation.recovering?'Comprobando disponibilidad…':'Comprobar si se puede iniciar una nueva copia'}</button>}
    </div>;
}
export function BackupOperationStatus() {
  const operation=useBackupOperation();
  if (!operation.id && !operation.recovered) return null;
  const restore=operation.status&&'kind' in operation.status?operation.status:null;
  const complete=operation.status?.phase==='complete';
  const failed=operation.status?.phase==='failed';
  const detail=operationDetail(operation.status);
  return <section className="backup-operation" aria-label={restore?'Estado de la restauración':operation.status?'Estado de la copia cifrada':'Estado del mantenimiento local'}>
    <div role="status" aria-live="polite">
      <strong>{statusText(operation.status,operation.uncertain)}</strong>
      {detail && <p className="setting-hint">{detail}</p>}
      {!complete && <p className="setting-hint">No vuelvas a enviar la solicitud. Cerrar esta pantalla no cancela una operación ya iniciada.</p>}
    </div>
    <OperationActions operation={operation} restore={restore} complete={complete} failed={failed} />
    {operation.recoveryFailed && <p role="alert" className="form-alert error">No se ha confirmado que sea seguro iniciar otra copia. Conserva los archivos y consulta la guía de recuperación.</p>}
  </section>;
}
export function BackupRecoveryScreen() {
  const operation=useBackupOperation();
  useRootTheme('system');
  const headingRef=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(document.activeElement===document.body)headingRef.current?.focus();},[]);
  const restore=operation.status&&'kind' in operation.status;
  const heading=operation.status?.phase==='complete' ? (restore?'Restauración completada':'Copia de seguridad completada') :
    !operation.status || operation.uncertain || operation.status.phase==='failed' ? 'Estado del mantenimiento local' : (restore?'Restauración en curso':'Copia de seguridad en curso');
  return <main className="app-shell setup-shell" id="main-content"><section className="content-section setup-wizard" aria-labelledby="backup-recovery-heading">
    <BrandMark /><h1 id="backup-recovery-heading" ref={headingRef} tabIndex={-1}>{heading}</h1>
    <p className="setting-hint">La aplicación puede estar temporalmente detenida. El estado se consulta en el servicio local de mantenimiento.</p>
    <BackupOperationStatus />
    <div className="button-row"><a className="button secondary" href="https://github.com/miguel-np/personal-budget/blob/main/docs/backup-restore.md" target="_blank" rel="noopener noreferrer">Abrir guía de copias de seguridad</a></div>
  </section></main>;
}
