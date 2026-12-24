import { useLayoutEffect } from 'react';
import './movements-editorial.css';

interface MovementHistoryActionsProps {
  selectedCount: number;
  hasEligibleExpenses: boolean;
  expenseCategories: readonly { id: string; name: string }[];
  categoryId: string;
  previewReady: boolean;
  batchBusy: boolean;
  exportBusy: boolean;
  onExport: () => void;
  onSelectCategory: (id: string) => void;
  onReview: () => void;
  onConfirm: (trigger: HTMLButtonElement) => void;
}

export function MovementHistoryActions({
  selectedCount, hasEligibleExpenses, expenseCategories, categoryId, previewReady, batchBusy, exportBusy,
  onExport, onSelectCategory, onReview, onConfirm,
}: MovementHistoryActionsProps) {
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLInputElement) || focused.type !== 'checkbox' || !focused.closest('.transactions-table')) return;
    const frame = window.requestAnimationFrame(() => {
      if (document.activeElement !== focused) return;
      const { top, bottom } = focused.getBoundingClientRect();
      if (top < 0 || bottom > window.innerHeight) {
        window.scrollBy({ top: top < 0 ? top - 8 : bottom - window.innerHeight + 8, behavior: 'instant' });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedCount]);
  return (
    <>
      <div className="movement-actions-entry">
        <details className="movement-batch-help">
          <summary>Cambiar de categoría varios gastos</summary>
          <p className="setting-hint">{hasEligibleExpenses
            ? 'Marca los gastos de esta página y revisa el cambio antes de guardarlo. No se incluyen ingresos, transferencias ni gastos divididos.'
            : 'No hay gastos de esta página que se puedan cambiar en grupo.'}</p>
        </details>
        <button className="button secondary" type="button" aria-busy={exportBusy} disabled={exportBusy} onClick={onExport}>{exportBusy ? 'Preparando…' : 'Preparar exportación'}</button>
      </div>
      <p className={'setting-hint movement-selection-count' + (selectedCount === 0 ? ' sr-only' : '')} aria-live="polite" aria-atomic="true">
        {selectedCount === 0 ? 'Ningún gasto seleccionado' : selectedCount === 1 ? '1 gasto seleccionado de esta página' : selectedCount + ' gastos seleccionados de esta página'}
      </p>
      {selectedCount > 0 ? (
        <div className="movement-actions-controls">
          <label className="field-label">Nueva categoría
            <select value={categoryId} onChange={(event) => onSelectCategory(event.currentTarget.value)}>
              <option value="">Selecciona categoría…</option>
              {expenseCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
          </label>
          <div className="button-row">
            <button className="button secondary" type="button" disabled={!categoryId || batchBusy} onClick={onReview}>Revisar cambio</button>
            <button className="button primary" type="button" aria-busy={batchBusy} disabled={!previewReady || !categoryId} aria-disabled={batchBusy || undefined}
              onClick={(event) => { if (!batchBusy) onConfirm(event.currentTarget); }}>{batchBusy ? 'Procesando…' : 'Confirmar cambio'}</button>
          </div>
        </div>
      ) : null}
    </>
  );
}
