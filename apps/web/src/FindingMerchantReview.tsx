import { MERCHANT_REVIEW_LABELS, validMerchantSnapshot, type MerchantAction, type MerchantFinding, type MerchantReviewStatus } from './merchant-review-receipt.js';

export function FindingMerchantReview({ finding, busyMerchant, uncertainty, updateMerchantReview, checkMerchant }: {
  finding: MerchantFinding;
  busyMerchant: string;
  uncertainty: string;
  updateMerchantReview: (finding: MerchantFinding, action: MerchantAction, trigger: HTMLButtonElement, status?: MerchantReviewStatus) => Promise<void>;
  checkMerchant: (finding: MerchantFinding, trigger: HTMLButtonElement) => Promise<void>;
}) {
  const { merchantReview } = finding;
  if (!merchantReview) return null;
  if (!validMerchantSnapshot(merchantReview)) return <section className="intelligence-merchant-review" aria-label="Clasificación local del comercio">
    <p className="form-alert error" role="alert">No se puede confirmar el historial de clasificación. Vuelve a consultar los hallazgos antes de decidir.</p>
  </section>;
  const disabled = Boolean(busyMerchant || uncertainty);
  return (
    <section className="intelligence-merchant-review" aria-label="Clasificación local del comercio">
      <div><strong>Clasificación local: {MERCHANT_REVIEW_LABELS[merchantReview.status]}</strong>{uncertainty ? <p>Estado de la última consulta; pendiente de comprobar.</p> : null}
        <p>Esta decisión es reversible y no modifica ni borra movimientos. No reconocer un comercio no confirma fraude; verifica cualquier cargo con tu banco por sus canales oficiales.</p></div>
      {uncertainty ? <div className="form-alert warning" role="alert">{uncertainty}</div> : null}
      {uncertainty ? <button className="button secondary" type="button" data-merchant-check disabled={Boolean(busyMerchant)} onClick={(event) => {
        void checkMerchant(finding, event.currentTarget);
      }}>Comprobar clasificación</button> : null}
      <div className="intelligence-actions">
        <button className="button secondary" type="button" disabled={disabled} onClick={(event) => { void updateMerchantReview(finding, 'set', event.currentTarget, 'recognized'); }}>Lo reconozco</button>
        <button className="button secondary" type="button" disabled={disabled} onClick={(event) => { void updateMerchantReview(finding, 'set', event.currentTarget, 'unknown'); }}>No lo reconozco</button>
        <button className="button secondary" type="button" disabled={disabled} onClick={(event) => { void updateMerchantReview(finding, 'set', event.currentTarget, 'pending'); }}>Dejar pendiente</button>
        {merchantReview.canUndo ? <button className="button text-button" type="button" disabled={disabled} onClick={(event) => { void updateMerchantReview(finding, 'undo', event.currentTarget); }}>Deshacer</button> : null}
        {merchantReview.canRedo ? <button className="button text-button" type="button" disabled={disabled} onClick={(event) => { void updateMerchantReview(finding, 'redo', event.currentTarget); }}>Rehacer</button> : null}
        {busyMerchant === finding.id ? <span role="status" className="muted-label">{uncertainty ? 'Consultando clasificación…' : 'Guardando clasificación…'}</span> : null}
      </div>
      {merchantReview.history.length ? <details><summary>Historial de clasificación ({merchantReview.history.length})</summary><ol>{merchantReview.history.map((revision, index) => <li key={revision.updatedAt + '-' + index}>{MERCHANT_REVIEW_LABELS[revision.status]} · {new Date(revision.updatedAt).toLocaleString('es-ES')} · {index === merchantReview.currentIndex ? 'Actual' : index > (merchantReview.currentIndex) ? 'Por rehacer' : 'Anterior'}</li>)}</ol></details> : null}
    </section>
  );
}
