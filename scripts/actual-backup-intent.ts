export type ActualBackupIntent =
  | { readonly kind: 'backup' }
  | { readonly kind: 'verify'; readonly archive: string }
  | { readonly kind: 'full-restore'; readonly archive: string }
  | { readonly kind: 'selected-restore'; readonly archive: string; readonly budgetKey: string; readonly keyFile?: string };

function parseRestoreOptions(args: readonly string[]): { confirmed: boolean; budgetKey: string | undefined; keyFile: string | undefined } {
  const values = new Map<string, string>();
  let confirmed = false;
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index]!;
    if (option === '--confirm-data-restore') {
      if (confirmed) throw new Error('Specify restore confirmation only once.');
      confirmed = true;
      continue;
    }
    const value = args[index + 1];
    if (!['--budget-key', '--key-file'].includes(option) || values.has(option) || !value?.trim() || value.startsWith('--')) {
      throw new Error('Unknown, repeated or incomplete restore option.');
    }
    values.set(option, value);
    index += 1;
  }
  return { confirmed, budgetKey: values.get('--budget-key'), keyFile: values.get('--key-file') };
}

export function parseActualBackupIntent(args: readonly string[]): ActualBackupIntent {
  if (args.length === 1 && args[0] === 'backup') return { kind: 'backup' };
  const [action, archive, ...options] = args;
  if ((action !== 'restore' && action !== 'verify') || !archive?.endsWith('.tar.gz.enc') || archive.startsWith('--')) {
    throw new Error('Choose backup, verify or restore with an encrypted .tar.gz.enc archive.');
  }
  if (action === 'verify') {
    if (options.length) throw new Error('Verification accepts only an archive path.');
    return { kind: 'verify', archive };
  }
  const { confirmed, budgetKey, keyFile } = parseRestoreOptions(options);
  if (!confirmed) throw new Error('Restoration replaces data and/or app-owned state. Pass --confirm-data-restore explicitly after reviewing the backup.');
  if (keyFile !== undefined && budgetKey === undefined) throw new Error('--key-file is supported only for selected app-state recovery.');
  if (budgetKey === undefined) return { kind: 'full-restore', archive };
  if (!/^[a-f0-9]{64}$/.test(budgetKey)) throw new Error('The selected budget key must be a 64-character lowercase hexadecimal value.');
  return { kind: 'selected-restore', archive, budgetKey, ...(keyFile !== undefined ? { keyFile } : {}) };
}
