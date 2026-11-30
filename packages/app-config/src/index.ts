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
