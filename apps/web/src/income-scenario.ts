export type IncomeDraft = Record<'price' | 'sales' | 'perSale' | 'monthly' | 'startup', string> & { hours?: string };
export type IncomeEstimate = {
  readonly revenue: number | null;
  readonly operatingCost: number | null;
  readonly operatingResult: number | null;
  readonly firstMonthResult: number | null;
  readonly hourlyResult: number | null;
};

export function parseEuros(raw: string): number | undefined {
  const match = /^(\d{1,7})(?:[,.](\d{1,2}))?$/u.exec(raw.trim());
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function parseSales(raw: string): number | undefined {
  return /^\d{1,6}$/u.test(raw.trim()) ? Number(raw.trim()) : undefined;
}

export const maxMonthlyHours = 744;

function parseHours(raw: string): number | undefined {
  const hours = raw.trim();
  return /^\d{1,3}$/u.test(hours) && Number(hours) <= maxMonthlyHours ? Number(hours) : undefined;
}

function resultPerHour(result: number | null, hours: number | undefined): number | null {
  if (result === null || !hours) return null;
  const divisor = BigInt(hours);
  const rounded = (2n * BigInt(Math.abs(result)) + divisor) / (2n * divisor);
  return Number(result < 0 ? -rounded : rounded);
}

export function estimateExtraIncome(draft: IncomeDraft):
  | { readonly state: 'invalid'; readonly fields: readonly (keyof IncomeDraft)[] }
  | { readonly state: 'ready'; readonly values: IncomeEstimate } {
  const parsed = {
    price: parseEuros(draft.price), sales: parseSales(draft.sales),
    perSale: parseEuros(draft.perSale), monthly: parseEuros(draft.monthly),
    startup: parseEuros(draft.startup), hours: parseHours(draft.hours ?? ''),
  };
  const invalid = (Object.keys(parsed) as (keyof IncomeDraft)[])
    .filter((key) => (draft[key] ?? '').trim() !== '' && parsed[key] === undefined);
  if (invalid.length) return { state: 'invalid', fields: invalid };

  const { price, sales, perSale, monthly, startup } = parsed;
  const revenue = price !== undefined && sales !== undefined ? price * sales : null;
  const operatingCost = perSale !== undefined && sales !== undefined && monthly !== undefined ? perSale * sales + monthly : null;
  const operatingResult = revenue !== null && operatingCost !== null ? revenue - operatingCost : null;
  const firstMonthResult = operatingResult !== null && startup !== undefined ? operatingResult - startup : null;
  const hourlyResult = resultPerHour(operatingResult, parsed.hours);
  return { state: 'ready', values: { revenue, operatingCost, operatingResult, firstMonthResult, hourlyResult } };
}

export const assessmentFields = {
  fit: 'Habilidades, experiencia y facilidad de inicio',
  time: 'Horas semanales disponibles y necesarias, plazo hasta validar la primera venta',
  resources: 'Capital disponible y restricciones',
  evidence: 'Evidencia observada de demanda y competencia',
  hypothesis: 'Hipótesis pendientes de validar',
  risk: 'Riesgos, dependencias y posibilidades de crecer',
} as const;

export type Assessment = Partial<Record<keyof typeof assessmentFields, string>>;

export function salesThresholds(draft: IncomeDraft) {
  const price = parseEuros(draft.price);
  const variable = parseEuros(draft.perSale);
  const fixed = parseEuros(draft.monthly);
  const startup = parseEuros(draft.startup);
  const margin = price === undefined || variable === undefined ? null : price - variable;
  function minimum(cost: number | undefined) {
    if (cost === 0) return 0;
    if (cost === undefined || margin === null) return null;
    return margin <= 0 ? 'impossible' : Math.ceil(cost / margin);
  }
  return {
    margin, monthlySales: minimum(fixed),
    initialSales: minimum(fixed === undefined || startup === undefined ? undefined : fixed + startup),
  };
}

export function exportIdeas(ideas: readonly { name: string; draft: IncomeDraft; assessment: Assessment }[]) {
  return JSON.stringify({
    aviso: 'Simulación privada en euros antes de impuestos. Resultados y margen en céntimos; resultado por hora en céntimos por hora. Sin garantía de ventas. null significa que la cifra no se pudo calcular; para el resultado por hora se necesitan horas positivas. impossible indica costes que las ventas no cubren.',
    formulas: 'Margen = precio − coste variable. Ventas mínimas = redondeo hacia arriba de costes fijos / margen, sumando el coste inicial al numerador el primer mes. Resultado = margen × ventas − costes fijos, menos coste inicial el primer mes. Resultado por hora = resultado de un mes típico / horas de dedicación de ese mismo mes; requiere horas positivas.',
    ideas: ideas.map(({ name, draft, assessment }) => {
      const estimate = estimateExtraIncome(draft);
      return { name, draft, assessment, estimate, thresholds: estimate.state === 'ready' ? salesThresholds(draft) : null };
    }),
  }, null, 2);
}
