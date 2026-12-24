import { DebtAmountInput } from './DebtAmountInput.js';
import { DateField } from './DateField.js';
import type { FormEvent } from 'react';

interface DebtSimulationOption {
  id: string;
  name: string;
}

interface DebtSimulationFormProps {
  currencies: readonly string[];
  selectedCurrency: string;
  selectedDebts: readonly DebtSimulationOption[];
  monthlyExtra: string;
  startMonth: string;
  horizonMonths: string;
  hybridFirstDebtId: string;
  busy: boolean;
  onCurrencyChange: (value: string) => void;
  onExtraChange: (value: string) => void;
  onStartMonthChange: (value: string) => void;
  onHorizonChange: (value: string) => void;
  onHybridDebtChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function DebtSimulationForm({
  currencies, selectedCurrency, selectedDebts, monthlyExtra, startMonth,
  horizonMonths, hybridFirstDebtId, busy, onCurrencyChange, onExtraChange,
  onStartMonthChange, onHorizonChange, onHybridDebtChange, onSubmit,
}: DebtSimulationFormProps) {
  return (
    <article className="panel debt-simulation-panel" aria-labelledby="debt-simulation-heading">
      <div className="panel-heading">
        <div><p className="eyebrow">COMPARADOR</p><h4 id="debt-simulation-heading">Comparar estrategias de amortización</h4></div>
      </div>
      <form className="form-grid debt-simulation-form" onSubmit={onSubmit}>
        <label className="field-label">
          Divisa de la simulación
          <select value={selectedCurrency} required disabled={currencies.length === 0} onChange={(event) => onCurrencyChange(event.currentTarget.value)}>
            {currencies.map((code) => <option value={code} key={code}>{code}</option>)}
          </select>
        </label>
        <label className="field-label">
          Importe adicional mensual
          <DebtAmountInput currency={selectedCurrency} value={monthlyExtra} required onChange={(event) => onExtraChange(event.currentTarget.value)} />
        </label>
        <label className="field-label">
          Primer mes simulado
          <DateField type="month" value={startMonth} required onValueChange={next => onStartMonthChange(next)} />
        </label>
        <label className="field-label">
          Horizonte (meses, máximo 600)
          <input type="number" min={1} max={600} step={1} value={horizonMonths} required onChange={(event) => onHorizonChange(event.currentTarget.value)} />
        </label>
        <label className="field-label">
          Deuda inicial para la estrategia híbrida
          <select value={hybridFirstDebtId} onChange={(event) => onHybridDebtChange(event.currentTarget.value)}>
            <option value="">Selecciona una deuda explícitamente…</option>
            {selectedDebts.map((debt) => <option value={debt.id} key={debt.id}>{debt.name}</option>)}
          </select>
        </label>
        <div className="button-row debt-simulation-actions">
          <button className="button primary" type="submit" disabled={busy || selectedDebts.length === 0}>{busy ? 'Calculando…' : hybridFirstDebtId ? 'Comparar las tres estrategias' : 'Comparar bola de nieve y avalancha'}</button>
        </div>
      </form>
      <p className="section-footnote">El importe adicional es una decisión explícita del usuario; no se deduce del saldo de las cuentas ni del flujo de caja. La comparación solo incluye deudas activas de la divisa elegida.</p>
    </article>
  );
}
