import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { commitBackup, isBackupOperationId, proveNewBackupAvailable, readBackupStatus, type BackupReview, type BackupStatus } from './backup-creation.js';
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
  begin(budget: MovementBudgetSnapshot, review: BackupReview): boolean;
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
  const submission = useRef<'pending' | 'accepted' | 'unknown'>('unknown');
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
        if (observed?.operationId===id) {
          setStatus(observed); setChecking(false); setUncertain(false); empty=0;
          if (observed.phase==='complete'||observed.phase==='failed') return;
        } else if ((observed===null || (observed?.phase==='complete' && submission.current!=='unknown')) &&
          (submission.current==='pending' || ++empty<=5)) {
          // The parent can still report the last completed operation while
          // the new submission finishes its admission and reaches the parent.
          setStatus(null); setChecking(true);
        } else { throw new Error(); }
        if (++attempts>=300) throw new Error();
        timer=setTimeout(()=>{void poll();},2_000);
      } catch {
        if (!controller.signal.aborted) { setStatus(null); setChecking(false); setUncertain(true); }
      }
    };
    void poll();
    return ()=>{ controller.abort(); clearTimeout(timer); };
  },[id,generation]);
  useEffect(()=>()=>{recovery.current?.abort();},[]);

  function begin(budget: MovementBudgetSnapshot, review: BackupReview): boolean {
    if (current.current || !persistOperation(review.operationId)) return false;
    current.current=review.operationId; setId(review.operationId);
    // Never abort/replay this confirmed submission on navigation. Receipt is
    // admission only; the parent status is the sole source of operation outcome.
    submission.current='pending';
    void commitBackup(budget,review).catch(()=>false).then(accepted=>{
      submission.current=accepted?'accepted':'unknown';
    });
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
  restoring:'Restaurando los datos de la copia seleccionada…',
  resuming:'Comprobando que la aplicación vuelva a estar disponible…',complete:'Copia cifrada creada. La aplicación vuelve a estar disponible.',
};
function statusText(status: BackupStatus | null, uncertain: boolean): string {
  if (!status) return uncertain ? 'No se ha podido confirmar si se inició o terminó. Comprueba el estado antes de intentar otra copia.' : 'Comprobando el estado de la solicitud…';
  if (status.restore === 'verified') return 'Copia restaurada. La copia cifrada previa está disponible en Ajustes.';
  if (status.restore === 'skipped') return 'La copia seleccionada no se pudo validar para la restauración. Se ha conservado el estado anterior y se ha creado una copia cifrada.';
  if (status.restore === 'pending') {
    if (status.phase === 'failed') return status.archive === 'verified' ?
      'No se pudo confirmar la restauración. La copia cifrada previa está verificada y se ha conservado.' :
      'No se pudo confirmar la restauración ni la copia cifrada previa.';
    if (status.phase === 'archiving') return 'Creando y verificando la copia cifrada previa…';
    if (status.phase === 'restarting') return 'Comprobando la copia seleccionada…';
  }
  if (status.phase!=='failed') return phaseText[status.phase];
  if (status.archive==='verified') return 'La copia está creada y verificada. No se ha podido confirmar la recuperación de la aplicación.';
  if (status.archive==='unknown') return 'No se ha podido comprobar el resultado. Conserva los archivos e inspecciona el estado.';
  return 'No se inició la creación de la copia. No se ha podido confirmar la recuperación de la aplicación.';
}
export function BackupOperationStatus() {
  const operation=useBackupOperation();
  if (!operation.id && !operation.recovered) return null;
  const complete=operation.status?.phase==='complete';
  const failed=operation.status?.phase==='failed';
  return <section className="backup-operation" aria-label="Estado de la copia cifrada">
    <div role="status" aria-live="polite">
      <strong>{statusText(operation.status,operation.uncertain)}</strong>
      {!complete && !failed && operation.status?.archive==='verified' && <p className="setting-hint">La copia está verificada; falta comprobar que la aplicación vuelva a estar disponible.</p>}
      {!complete && <p className="setting-hint">No vuelvas a enviar la solicitud. Cerrar esta pantalla no cancela una operación ya iniciada.</p>}
    </div>
    <div className="button-row">
      {complete ? <button className="button primary" type="button" onClick={()=>returnToSettings(true)}>Volver a la aplicación</button> :
        <button className="button secondary" type="button" aria-disabled={operation.checking||operation.recovering} onClick={operation.check}>Comprobar estado</button>}
      {(operation.uncertain||failed) && <button className="button secondary" type="button" aria-disabled={operation.recovering||operation.checking}
        onClick={operation.recover}>{operation.recovering?'Comprobando disponibilidad…':'Comprobar si se puede iniciar una nueva copia'}</button>}
    </div>
    {operation.recoveryFailed && <p role="alert" className="form-alert error">No se ha confirmado que sea seguro iniciar otra copia. Conserva los archivos y consulta la guía de recuperación.</p>}
  </section>;
}
export function BackupRecoveryScreen() {
  const operation=useBackupOperation();
  useRootTheme('system');
  const headingRef=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(document.activeElement===document.body)headingRef.current?.focus();},[]);
  const heading=operation.status?.restore ? 'Estado de la restauración' :
    operation.status?.phase==='complete' ? 'Copia de seguridad completada' :
    !operation.status || operation.uncertain || operation.status.phase==='failed' ? 'Estado de la copia de seguridad' : 'Copia de seguridad en curso';
  return <main className="app-shell setup-shell" id="main-content"><section className="content-section setup-wizard" aria-labelledby="backup-recovery-heading">
    <BrandMark /><h1 id="backup-recovery-heading" ref={headingRef} tabIndex={-1}>{heading}</h1>
    <p className="setting-hint">La aplicación puede estar temporalmente detenida. El estado se consulta en el servicio local de mantenimiento.</p>
    <BackupOperationStatus />
    <div className="button-row"><a className="button secondary" href="https://github.com/miguel-np/personal-budget/blob/main/docs/backup-restore.md" target="_blank" rel="noopener noreferrer">Abrir guía de copias de seguridad</a></div>
  </section></main>;
}
