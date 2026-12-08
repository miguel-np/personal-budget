import type { ConfirmFunction } from './ConfirmDialog.js';
export type { ConfirmFunction } from './ConfirmDialog.js';

export function confirmPreferencesReset(confirm: ConfirmFunction): Promise<boolean> {
  return confirm(
    '¿Restablecer las preferencias?',
    'Se restablecerán únicamente las preferencias locales; los datos financieros no se modificarán.',
    'Restablecer preferencias',
  );
}
