import { formatMoney as money } from './finance-format.js';

export type AnomalyKind = 'transaction-outlier' | 'total-expense-change' | 'category-change' | 'payee-change' | 'possible-duplicate' | 'income-change' | 'refund-change' | 'frequency-change' | 'new-payee' | 'repeated-small-charges';
const ANOMALY_KIND_LABELS: Record<AnomalyKind, string> = {
  'transaction-outlier': 'Importe individual inusual', 'total-expense-change': 'Cambio en gasto total',
  'category-change': 'Cambio por categoría', 'payee-change': 'Cambio por beneficiario',
  'possible-duplicate': 'Posibles duplicados', 'income-change': 'Cambio en ingresos',
  'refund-change': 'Cambio en reembolsos', 'frequency-change': 'Cambio en frecuencia',
  'new-payee': 'Comercio nuevo', 'repeated-small-charges': 'Cargos pequeños repetidos',
};
export const ANOMALY_KIND_DEFAULTS = Object.keys(ANOMALY_KIND_LABELS) as AnomalyKind[];
export function AnomalySettings({
  currency, referenceWindows, minimumAbsoluteChangeMinor, minimumRelativeChangePercent, enabledAnomalyKinds,
  setReferenceWindows, setMinimumAbsoluteChangeMinor, setMinimumRelativeChangePercent, onToggleKind,
}: {
  currency: string | undefined;
  referenceWindows: number;
  minimumAbsoluteChangeMinor: number;
  minimumRelativeChangePercent: number;
  enabledAnomalyKinds: readonly AnomalyKind[];
  setReferenceWindows: (value: number) => void;
  setMinimumAbsoluteChangeMinor: (value: number) => void;
  setMinimumRelativeChangePercent: (value: number) => void;
  onToggleKind: (kind: AnomalyKind, checked: boolean) => void;
}) {
  return (
    <details className="intelligence-method-note">
      <summary>Ajustar la detección de anomalías</summary>
      <p>Estos ajustes cambian qué se señala como anomalía, no tus datos. Mantén activado al menos un tipo de alerta.</p>
      <div className="filters-panel intelligence-anomaly-settings">
        <label className="field-label">Ventanas de referencia
          <select aria-label="Ventanas históricas de referencia" value={referenceWindows} onChange={(event) => setReferenceWindows(Number(event.currentTarget.value))}>
            <option value={3}>3 ventanas</option><option value={6}>6 ventanas</option><option value={12}>12 ventanas</option><option value={24}>24 ventanas (hasta 2 años)</option>
          </select>
        </label>
        <label className="field-label">Cambio absoluto mínimo
          <select aria-label="Cambio absoluto mínimo" value={minimumAbsoluteChangeMinor} onChange={(event) => setMinimumAbsoluteChangeMinor(Number(event.currentTarget.value))}>
            {[2_500, 5_000, 10_000, 25_000].map((value) => <option key={value} value={value}>{currency ? money(value, currency) : value.toLocaleString('es-ES') + ' unidades menores'}</option>)}
          </select>
        </label>
        <label className="field-label">Cambio relativo mínimo
          <select aria-label="Cambio relativo mínimo" value={minimumRelativeChangePercent} onChange={(event) => setMinimumRelativeChangePercent(Number(event.currentTarget.value))}>
            {[20, 30, 50, 75].map((value) => <option key={value} value={value}>{value} %</option>)}
          </select>
        </label>
        <div className="intelligence-anomaly-types" role="group" aria-label="Tipos de anomalía activados"><strong>Tipos de alerta</strong>
          {Object.entries(ANOMALY_KIND_LABELS).map(([kind, label]) => <label key={kind} className="field-label">
            <input type="checkbox" checked={enabledAnomalyKinds.includes(kind as AnomalyKind)} disabled={enabledAnomalyKinds.length === 1 && enabledAnomalyKinds.includes(kind as AnomalyKind)} onChange={(event) => {
              const checked = event.currentTarget.checked;
              onToggleKind(kind as AnomalyKind, checked);
            }} />{label}
          </label>)}
        </div>
      </div>
    </details>
  );
}
