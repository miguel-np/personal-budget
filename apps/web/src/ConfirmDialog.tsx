import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface ConfirmOptions {
  title: string;
  /** Explains the consequence: what changes and what is left untouched. */
  description: string;
  /** Names the action itself (e.g. «Eliminar objetivo»), never a generic «Aceptar». */
  confirmLabel: string;
  cancelLabel?: string;
  /** Destructive or irreversible actions use the danger tone. */
  tone?: 'default' | 'danger';
}

interface DialogProps extends ConfirmOptions {
  onSettle: (confirmed: boolean) => void;
}

function ConfirmDialog({ title, description, confirmLabel, cancelLabel = 'Cancelar', tone = 'default', onSettle }: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    // The safe choice receives initial focus so Enter never confirms by accident.
    cancelRef.current?.focus();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); onSettle(false); }}
      onClick={(event) => { if (event.target === event.currentTarget) onSettle(false); }}
    >
      <div className="confirm-dialog-body">
        <h2 id={titleId}>{title}</h2>
        <p id={descriptionId}>{description}</p>
        <div className="button-row confirm-dialog-actions">
          <button ref={cancelRef} type="button" className="button secondary" onClick={() => onSettle(false)}>{cancelLabel}</button>
          <button type="button" className={tone === 'danger' ? 'button danger' : 'button'} onClick={() => onSettle(true)}>{confirmLabel}</button>
        </div>
      </div>
    </dialog>
  );
}

/**
 * Promise-based replacement for window.confirm. Render `confirmDialog` once in the host
 * component and `await confirm({...})` before any destructive or irreversible action.
 * Focus returns to the control that opened the dialog when it is still in the document.
 */
export function useConfirm(): { confirm: (options: ConfirmOptions) => Promise<boolean>; confirmDialog: ReactNode } {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const confirm = useCallback((next: ConfirmOptions) => new Promise<boolean>((resolve) => {
    resolver.current?.(false);
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    resolver.current = resolve;
    setOptions(next);
  }), []);

  const settle = useCallback((confirmed: boolean) => {
    resolver.current?.(confirmed);
    resolver.current = null;
    setOptions(null);
    const target = opener.current;
    opener.current = null;
    if (target) window.setTimeout(() => { if (target.isConnected) target.focus(); }, 0);
  }, []);

  useEffect(() => () => { resolver.current?.(false); resolver.current = null; }, []);

  return { confirm, confirmDialog: options ? <ConfirmDialog {...options} onSettle={settle} /> : null };
}
