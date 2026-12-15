import { useLayoutEffect, useRef } from 'react';

export function useDebtScheduleFocus(rows: readonly unknown[], rowSelector: string, disabled: boolean) {
  const editor = useRef<HTMLFieldSetElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const nextFocus = useRef<{ index: number; control: 'month' | 'remove' } | null>(null);

  useLayoutEffect(() => {
    const target = nextFocus.current;
    nextFocus.current = null;
    if (!target || disabled) return;
    const row = editor.current?.querySelectorAll(rowSelector).item(target.index);
    const selector = target.control === 'month' ? 'input[type="month"]' : 'button';
    const control = row?.querySelector<HTMLElement>(selector) ?? addButton.current;
    control?.focus();
  }, [rows, rowSelector, disabled]);

  return {
    editor,
    addButton,
    beforeAdd() {
      nextFocus.current = { index: rows.length, control: 'month' };
    },
    beforeRemove(index: number) {
      nextFocus.current = { index: Math.max(0, Math.min(index, rows.length - 2)), control: 'remove' };
    },
  };
}
