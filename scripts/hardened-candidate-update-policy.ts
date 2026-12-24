export const NO_ACTIVE_UPDATE = 'No supported Actual runtime update or rollback is available. Preserve existing data and backups; use only the approved hardened 26.12 runtime.';

export function rejectActualUpdate(): never {
  throw new Error(NO_ACTIVE_UPDATE);
}
