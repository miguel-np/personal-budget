import { formatMoney as money, getFinanceLocale } from './finance-format.js';

export interface EvidenceFinding {
  readonly type: string;
  readonly currency: string;
  readonly metrics: Readonly<Record<string, string | number | boolean | null>>;
}

type EvidenceValueKey = 'count' | 'impactMinor' | 'percentageChange';

function valueText(key: EvidenceValueKey, value: number, currency: string): string {
  if (key === 'impactMinor') return money(value, currency);
  const number = new Intl.NumberFormat(getFinanceLocale(), { maximumFractionDigits: 2 }).format(value);
  return key === 'percentageChange' ? number + ' %' : number;
}

const MONETARY_AGGREGATE_KINDS = new Set([
  'total-expense-change', 'category-change', 'payee-change', 'income-change', 'refund-change',
]);

function explicitEvidenceKey(label: string, finding: EvidenceFinding): 'count' | 'impactMinor' | null {
  const { anomalyKind } = finding.metrics;
  if (finding.type === 'financial-anomaly') {
    // The same threshold label is used for different units by the producers.
    if (anomalyKind === 'frequency-change' && label === 'Umbral de activación') return 'count';
    if (label === 'Valor observado en el periodo' && typeof anomalyKind === 'string' && MONETARY_AGGREGATE_KINDS.has(anomalyKind)) {
      return 'impactMinor';
    }
    if (anomalyKind === 'repeated-small-charges' && label === 'Límite por cargo') return 'impactMinor';
  }
  if (finding.type === 'pending-categorization' && label === 'Entrada sin categoría') return 'impactMinor';
  return null;
}

export function formatEvidence(value: string | number, label: string, finding: EvidenceFinding): string {
  const { currency } = finding;
  if (typeof value === 'string') {
    if (label.toLocaleLowerCase('es').includes('serie histórica')) {
      try {
        const series: unknown = JSON.parse(value);
        if (Array.isArray(series)) return series.flatMap((point: unknown) => {
          if (!point || typeof point !== 'object') return [];
          const item = point as { date?: unknown; amountMinor?: unknown };
          return typeof item.date === 'string' && typeof item.amountMinor === 'number' && Number.isFinite(item.amountMinor)
            ? [item.date + ': ' + money(item.amountMinor, currency)] : [];
        }).join(' · ');
      } catch { return value; }
    }
    return value;
  }
  const explicitKey = explicitEvidenceKey(label, finding);
  if (explicitKey) return valueText(explicitKey, value, currency);
  const key = /valor del periodo|variación absoluta|umbral de activación|importe|gasto|ingreso|presupuesto|saldo|exceso|brecha estimada|mediana de importes|mediana de referencia/i.test(label) ? 'impactMinor' : label.toLowerCase().includes('%') ? 'percentageChange' : 'count';
  return valueText(key, value, currency);
}
