export const BACKUP_RETENTION_DAYS = 15;
const archivePattern = /^personal-budget-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tar\.gz\.enc$/u;

export function backupCreatedAt(name: string): number | null {
  const match = archivePattern.exec(name);
  if (!match) return null;
  const stamp = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`;
  const time = Date.parse(stamp);
  return Number.isFinite(time) && new Date(time).toISOString() === stamp ? time : null;
}

export function backupExpiresAt(name: string): number | null {
  const created = backupCreatedAt(name);
  return created === null ? null : created + BACKUP_RETENTION_DAYS * 86_400_000;
}

export function parseMagicDnsOrigin(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('APP_MAGICDNS_ORIGIN must be an exact HTTPS MagicDNS origin.');
  }
  const labels = url.hostname.split('.');
  const validLabels = labels.every((label) =>
    label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  );
  if (
    url.protocol !== 'https:' || url.origin !== value ||
    labels.length < 4 || labels.at(-2) !== 'ts' || labels.at(-1) !== 'net' ||
    !validLabels || url.hostname.length > 253
  ) {
    throw new Error('APP_MAGICDNS_ORIGIN must be an exact HTTPS MagicDNS origin.');
  }
  return value;
}
