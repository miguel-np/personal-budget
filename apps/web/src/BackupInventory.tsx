import { useEffect, useRef, useState } from 'react';
import { BackupBudgetChanged, readBackupInventory, type BackupInventory as Inventory, type BackupEntry } from './backup-inventory.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { getFinanceLocale } from './finance-format.js';

const checksumLabels = { present: 'Comprobante presente', missing: 'Comprobante no encontrado', unsafe: 'Comprobante no apto para comprobar' };
const keyLabels = { present_structurally: 'Archivo de clave presente', missing: 'Archivo de clave no encontrado', unsafe: 'Archivo de clave no apto para comprobar', unknown: 'Presencia de la clave desconocida' };
function count(value: number) { return value.toLocaleString(getFinanceLocale()); }
function totalLabel(total: number) { return count(total) + (total === 1 ? ' copia reconocida' : ' copias reconocidas'); }
function BackupRows({ entries }: { entries: BackupEntry[] }) {
  return <ul className="backup-inventory-list" aria-label="Archivos de copia reconocidos">{entries.map(entry => <li key={entry.label}>
    <strong className="backup-file-label"><bdi>{entry.label}</bdi></strong>
    <dl><div><dt>Tamaño</dt><dd>{count(entry.sizeBytes)} bytes</dd></div>
      <div><dt>Modificación</dt><dd><time dateTime={entry.modifiedAt}>{new Intl.DateTimeFormat(getFinanceLocale(), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(entry.modifiedAt))} UTC</time></dd></div>
      <div><dt>Comprobante</dt><dd>{checksumLabels[entry.checksum]}</dd></div>
      <div><dt>Contenido</dt><dd>Contenido sin verificar</dd></div></dl>
  </li>)}</ul>;
}
function InventoryResult({ inventory }: { inventory: Inventory }) {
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
    {entries.length > 0 && <BackupRows entries={entries} />}
  </>;
}
export function BackupInventory({ budget }: { budget: MovementBudgetSnapshot | null }) {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => { current.current?.abort(); current.current = null; }, []);
  const check = async () => {
    if (current.current || !budget) return;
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
  return <article className="panel settings-panel settings-backup" aria-labelledby="settings-backup">
    <div className="panel-heading"><h3 id="settings-backup" tabIndex={-1}>Copias de seguridad y restauración</h3>
      <button className="button secondary" type="button" aria-disabled={checking || !budget} onClick={() => { void check(); }}>Comprobar copias locales</button></div>
    <p className="setting-hint">Consulta qué copias cifradas y archivos auxiliares reconoce esta instalación. Solo se comprueban su presencia y metadatos, no el contenido, la validez de la clave ni la compatibilidad. Desde aquí no se crean ni restauran copias.</p>
    {!budget && <p role="status" className="setting-hint">Selecciona o comprueba el presupuesto activo y recarga para consultar las copias.</p>}
    {checking && <p role="status" className="setting-hint">Consultando copias locales…</p>}
    {error && <p role="alert" className="form-alert error">{error}</p>}
    {inventory && <InventoryResult inventory={inventory} />}
    <details className="settings-disclosure"><summary>Qué necesitas para recuperar los datos</summary>
      <p className="setting-hint">Conserva la copia cifrada, su comprobante y la clave original por separado. Un informe o un CSV no son copias restaurables.</p>
      <p className="setting-hint">La recuperación completa solo admite copias v4 de la misma imagen y plataforma aprobadas. La recuperación de solo el estado de Personal Budget admite copias autenticadas v3/v4 que coincidan con un presupuesto existente; no recupera los movimientos de Actual.</p>
      <p className="setting-hint">La restauración reemplaza datos y exige una confirmación fuera de la aplicación web.</p>
      <div className="settings-link-row"><a className="button secondary" href="https://github.com/miguel-np/personal-budget/blob/main/docs/backup-restore.md" target="_blank" rel="noopener noreferrer">Abrir guía de copias de seguridad</a></div>
    </details>
  </article>;
}
