import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
}

export type ConfirmFunction = (title: string, description: string, confirmLabel: string, tone?: ConfirmOptions['tone']) => Promise<boolean>;

interface DialogProps extends ConfirmOptions {
  onSettle: (confirmed: boolean) => void;
}

const ConfirmationContext = createContext<ConfirmFunction | null>(null);

export function useConfirm(): { confirm: ConfirmFunction } {
  const confirm = useContext(ConfirmationContext);
  if (!confirm) throw new Error('ConfirmDialogProvider is required.');
  return { confirm };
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
    } else dialog.setAttribute('open', '');
    cancelRef.current?.focus();
  }, []);

  return (
    <dialog ref={dialogRef} className="confirm-dialog" role="alertdialog" aria-labelledby={titleId} aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); onSettle(false); }}
      onClick={(event) => { if (event.target === event.currentTarget) onSettle(false); }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}>
      <div className="confirm-dialog-body">
        <h2 id={titleId}>{title}</h2>
        <p id={descriptionId}>{description}</p>
        <div className="button-row confirm-dialog-actions">
          <button ref={cancelRef} type="button" className="button secondary" onClick={() => onSettle(false)}>{cancelLabel}</button>
          <button type="button" className={tone === 'danger' ? 'button danger' : 'button primary'} onClick={() => onSettle(true)}>{confirmLabel}</button>
        </div>
      </div>
    </dialog>
  );
}

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const confirm = useCallback<ConfirmFunction>((title, description, confirmLabel, tone = 'default') => new Promise((resolve) => {
    resolver.current?.(false);
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    resolver.current = resolve;
    setOptions({ title, description, confirmLabel, tone });
  }), []);
  const settle = useCallback((confirmed: boolean) => {
    resolver.current?.(confirmed);
    resolver.current = null;
    setOptions(null);
    const target = opener.current;
    opener.current = null;
    if (target) window.setTimeout(() => { if (target.isConnected) target.focus(); }, 0);
  }, []);
  const contextValue = useMemo(() => confirm, [confirm]);
  useEffect(() => () => { resolver.current?.(false); resolver.current = null; }, []);
  return <ConfirmationContext.Provider value={contextValue}>{children}{options ? <ConfirmDialog {...options} onSettle={settle} /> : null}</ConfirmationContext.Provider>;
}
