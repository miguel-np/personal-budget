import { useCallback, useEffect, useState } from 'react';
import { FeedbackMessage, LoadingState } from './AsyncStates.js';
import { useConfirm } from './ConfirmDialog.js';
import { getInboxScanErrors, getStatementInbox, inboxNeedsReview, updateInboxFolder, type InboxScanError, type InboxStatement, type StatementInbox as InboxData } from './statement-inbox-api.js';

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    new: 'nuevo',
    validating: 'en validación',
    prepared: 'preparado',
    review: 'en revisión',
    partial: 'parcial',
    unknown: 'incierto',
    confirmed: 'confirmado',
    imported: 'importado',
    ready: 'listo',
  };
  return labels[status.toLowerCase()] ?? status;
}

export function StatementInbox({ disabled, refreshKey, onSelect }: {
  disabled: boolean;
  refreshKey: number;
  onSelect: (statement: InboxStatement) => Promise<void>;
}) {
  const { confirm } = useConfirm();
  const [data, setData] = useState<InboxData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [scanErrors, setScanErrors] = useState<InboxScanError[]>([]);
  const [scanErrorsUnavailable, setScanErrorsUnavailable] = useState(false);

  const refreshScanErrors = useCallback(async () => {
    try {
      setScanErrors(await getInboxScanErrors());
      setScanErrorsUnavailable(false);
    } catch {
      setScanErrors([]);
      setScanErrorsUnavailable(true);
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    void refreshScanErrors();
    try { setData(await getStatementInbox()); return true; }
    catch (caught) {
      setData(null);
      setError(caught instanceof Error ? caught.message : 'No se ha podido cargar la bandeja.');
      return false;
    } finally { setLoading(false); }
  }, [refreshScanErrors]);

  useEffect(() => { void refresh(); }, [refresh, refreshKey]);

  async function act(id: string, label: string, action: 'enable' | 'pause' | 'revoke' | 'scan') {
    if (action === 'revoke' && !await confirm('Revocar carpeta', 'Se revocará el acceso a «' + label + '». Confirma solo si deseas dejar de usar esta carpeta.', 'Revocar carpeta', 'danger')) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      await updateInboxFolder(id, action);
      if (await refresh()) setNotice(action === 'scan' ? 'Exploración solicitada. Consulta los extractos actualizados.' : 'Carpeta actualizada.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se ha podido actualizar la carpeta.');
      setLoading(false);
      // The server may have applied the action even if its response was lost.
      setData(null);
    }
  }

  return (
    <section className="statement-inbox" aria-labelledby="statement-inbox-heading">
      <div className="panel-heading"><h5 id="statement-inbox-heading">Bandeja de extractos</h5></div>
      <p className="tool-hint">Elige un extracto de una carpeta autorizada o selecciona un archivo manualmente abajo. Explorar no importa movimientos.</p>
      {loading ? <LoadingState message="Actualizando bandeja…" compact /> : null}
      {error ? <FeedbackMessage tone="error" action={<button className="button secondary" type="button" disabled={loading} onClick={() => void refresh()}>Reintentar</button>}>{error}</FeedbackMessage> : null}
      {scanErrorsUnavailable ? <FeedbackMessage tone="warning" action={<button className="button secondary" type="button" onClick={() => void refreshScanErrors()}>Reintentar avisos</button>}>No se han podido consultar los avisos de exploración. La selección manual sigue disponible.</FeedbackMessage> : null}
      {scanErrors.map((item, index) => <FeedbackMessage key={item.folderId + ':' + item.code + ':' + index} tone="warning" title={data?.folders.find((folder) => folder.id === item.folderId)?.label ?? 'Carpeta no disponible'}>{item.message} ({item.code})</FeedbackMessage>)}
      {notice ? <FeedbackMessage tone="success">{notice}</FeedbackMessage> : null}
      {data ? <>
        {data.folders.length === 0 ? <p className="tool-hint">No hay carpetas autorizadas. Puedes seguir seleccionando un archivo manualmente.</p> : (
          <ul className="inbox-list" aria-label="Carpetas de extractos">
            {data.folders.map((folder) => <li key={folder.id}>
              <div><strong>{folder.label}</strong><p className="tool-hint">{folder.enabled ? 'Activa' : 'Pausada'}</p></div>
              <div className="tool-actions">
                <button type="button" className="button secondary" disabled={disabled || loading} onClick={() => void act(folder.id, folder.label, folder.enabled ? 'pause' : 'enable')}>{folder.enabled ? 'Pausar' : 'Activar'} <span className="sr-only">{folder.label}</span></button>
                <button type="button" className="button secondary" disabled={disabled || loading || !folder.enabled} onClick={() => void act(folder.id, folder.label, 'scan')}>Explorar <span className="sr-only">{folder.label}</span></button>
                <button type="button" className="button secondary" disabled={disabled || loading} onClick={() => void act(folder.id, folder.label, 'revoke')}>Revocar <span className="sr-only">{folder.label}</span></button>
              </div>
            </li>)}
          </ul>
        )}
        {data.statements.length === 0 ? <p className="tool-hint">No hay extractos en la bandeja. Explora una carpeta activa o selecciona un archivo manualmente.</p> : (
          <ul className="inbox-list" aria-label="Extractos disponibles">
            {data.statements.map((item) => <li key={item.id}>
              <div><strong>{item.name}</strong><p className="tool-hint">{data.folders.find((folder) => folder.id === item.folderId)?.label ?? 'Carpeta no disponible'} · {item.format.toUpperCase()} · {item.size.toLocaleString('es-ES')} bytes · Estado: {statusLabel(item.status)}{inboxNeedsReview(item) ? ' · Requiere revisión' : ''}</p></div>
              <button type="button" className="button secondary" disabled={disabled || loading} onClick={() => void onSelect(item)}>Seleccionar <span className="sr-only">{item.name}</span></button>
            </li>)}
          </ul>
        )}
        <button type="button" className="button secondary" disabled={disabled || loading} onClick={() => void refresh()}>Actualizar bandeja</button>
      </> : null}
    </section>
  );
}
