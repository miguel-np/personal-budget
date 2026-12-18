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
    aviso: 'Simulación privada en euros antes de impuestos. Resultados y margen en céntimos. Sin garantía de ventas. null indica datos ausentes e impossible indica costes que las ventas no cubren.',
    formulas: 'Margen = precio − coste variable. Ventas mínimas = redondeo hacia arriba de costes fijos / margen, sumando el coste inicial al numerador el primer mes. Resultado = margen × ventas − costes fijos, menos coste inicial el primer mes.',
    ideas: ideas.map(({ name, draft, assessment }) => {
      const estimate = estimateExtraIncome(draft);
      return { name, draft, assessment, estimate, thresholds: estimate.state === 'ready' ? salesThresholds(draft) : null };
    }),
  }, null, 2);
}
