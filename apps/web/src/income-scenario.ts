export type IncomeDraft = Record<'price' | 'sales' | 'perSale' | 'monthly' | 'startup', string>;
export type IncomeEstimate = {
  readonly revenue: number | null;
  readonly operatingCost: number | null;
  readonly operatingResult: number | null;
  readonly firstMonthResult: number | null;
};

export function parseEuros(raw: string): number | undefined {
  const match = /^(\d{1,7})(?:[,.](\d{1,2}))?$/u.exec(raw.trim());
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function parseSales(raw: string): number | undefined {
  return /^\d{1,6}$/u.test(raw.trim()) ? Number(raw.trim()) : undefined;
}

export function estimateExtraIncome(draft: IncomeDraft):
  | { readonly state: 'invalid'; readonly fields: readonly (keyof IncomeDraft)[] }
  | { readonly state: 'ready'; readonly values: IncomeEstimate } {
  const parsed = {
    price: parseEuros(draft.price), sales: parseSales(draft.sales),
    perSale: parseEuros(draft.perSale), monthly: parseEuros(draft.monthly),
    startup: parseEuros(draft.startup),
  };
  const invalid = (Object.keys(parsed) as (keyof IncomeDraft)[])
    .filter((key) => draft[key].trim() !== '' && parsed[key] === undefined);
  if (invalid.length) return { state: 'invalid', fields: invalid };

  const { price, sales, perSale, monthly, startup } = parsed;
  const revenue = price !== undefined && sales !== undefined ? price * sales : null;
  const operatingCost = perSale !== undefined && sales !== undefined && monthly !== undefined ? perSale * sales + monthly : null;
  const operatingResult = revenue !== null && operatingCost !== null ? revenue - operatingCost : null;
  const firstMonthResult = operatingResult !== null && startup !== undefined ? operatingResult - startup : null;
  return { state: 'ready', values: { revenue, operatingCost, operatingResult, firstMonthResult } };
}
