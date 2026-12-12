export function fractionDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('es-ES', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

export function parseMinor(value: string, currency: string, label: string): number {
  const digits = fractionDigits(currency);
  const normalized = value.trim().replace(/\s/g, '').replace(',', '.');
  const match = /^(\d+)(?:\.(\d+))?$/.exec(normalized);
  if (!match || (match[2]?.length ?? 0) > digits) {
    throw new Error(label + ': introduce un importe válido con hasta ' + digits + ' decimales y sin separadores de miles.');
  }
  const scale = 10n ** BigInt(digits);
  const fraction = (match[2] ?? '').padEnd(digits, '0');
  const amount = BigInt(match[1]!) * scale + BigInt(fraction || '0');
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(label + ': el importe supera el rango seguro.');
  return Number(amount);
}

export function amountInput(amountMinor: number, currency: string): string {
  const digits = fractionDigits(currency);
  const scale = 10n ** BigInt(digits);
  const amount = BigInt(amountMinor);
  const whole = (amount / scale).toString();
  if (digits === 0) return whole;
  return whole + '.' + (amount % scale).toString().padStart(digits, '0');
}

export function parseAprBps(value: string): number {
  const normalized = value.trim().replace(',', '.');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error('TAE/APR: introduce un porcentaje con hasta dos decimales.');
  const bps = BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0') || '0');
  if (bps > 100_000n) throw new Error('TAE/APR: el máximo permitido es 1000 %.');
  return Number(bps);
}

export function aprInput(annualAprBps: number): string {
  return (annualAprBps / 100).toFixed(2);
}

export function money(amountMinor: number, currency: string): string {
  const digits = fractionDigits(currency);
  const scale = 10n ** BigInt(digits);
  const amount = BigInt(amountMinor);
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(digits, '0');
  try {
    const formatter = new Intl.NumberFormat('es-ES', {
      style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits,
    });
    return formatter.formatToParts(whole)
      .map((part) => part.type === 'fraction' ? fraction : part.value).join('');
  } catch {
    const grouped = new Intl.NumberFormat('es-ES').format(whole);
    const decimal = digits
      ? new Intl.NumberFormat('es-ES', { minimumFractionDigits: 1 }).formatToParts(0).find((part) => part.type === 'decimal')?.value ?? ','
      : '';
    return grouped + (digits ? decimal + fraction : '') + ' ' + currency;
  }
}
